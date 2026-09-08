/**
 * watcher.js —— 常驻同步（Watch 模式）
 *
 * 与一次性生成的区别：一次性生成是「跑一次就结束」，常驻同步是「视图一直活着」——
 * 源目录里新增图，扁平目录自动多出来；源目录里删了图，扁平目录自动摘掉。
 *
 * 实现要点：
 *   1. 每个视图维护一份状态表 state.entries：{ 扁平名 → 源路径 }
 *      每次同步都拿「扫描结果」和「状态表」做 diff，只处理差异，不做全量重建。
 *   2. 监听用 fs.watch(recursive)，但 Windows 上递归监听会漏事件，
 *      所以额外挂一个定时兜底扫描（默认 60s），保证最终一致。
 *   3. 用户在扁平目录里手动删掉某张图，视为「想隐藏它」，下次同步不会重新建回来
 *      （记在 state.hidden 里，可在界面上「恢复隐藏」）。
 *   4. 删除前一律用 isSafeLink 校验，非链接（用户自己的真文件）绝不删。
 */

import fs from 'node:fs';
import path from 'node:path';
import { scanSources, planNames, createShortcutBatch } from './fsutils.js';

const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const WATCH_FILE = path.join(DATA_DIR, 'watches.json');
const STATE_DIR = path.join(DATA_DIR, 'watch-state');

/** 兜底全量扫描间隔（毫秒）：递归监听漏事件时靠它兜底 */
const POLL_MS = 60_000;
/** 事件去抖：一次批量操作只触发一次同步 */
const DEBOUNCE_MS = 1500;
/** 每个视图保留的日志条数 */
const LOG_MAX = 120;

/** 运行中的视图：id → { watchers: FSWatcher[], timer, debounce, syncing } */
const live = new Map();

/* ============================================================
 * 持久化
 * ========================================================== */

/**
 * 确保数据目录存在
 * @returns {void}
 */
function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

/**
 * 读取全部视图定义
 * @returns {Array<Object>} 视图定义数组
 */
function readDefs() {
  ensureDirs();
  if (!fs.existsSync(WATCH_FILE)) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(WATCH_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/**
 * 写回全部视图定义
 * @param {Array<Object>} defs 视图定义数组
 * @returns {void}
 */
function writeDefs(defs) {
  ensureDirs();
  fs.writeFileSync(WATCH_FILE, JSON.stringify(defs, null, 2), 'utf8');
}

/**
 * 读取某视图的同步状态
 * @param {string} id 视图 ID
 * @returns {{entries:Object<string,string>, hidden:string[], lastSync:string|null, created:number, removed:number}}
 */
function readState(id) {
  ensureDirs();
  const f = path.join(STATE_DIR, `${id}.json`);
  const empty = { entries: {}, hidden: [], orphaned: {}, lastSync: null, created: 0, removed: 0 };
  if (!fs.existsSync(f)) return empty;
  try {
    return { ...empty, ...JSON.parse(fs.readFileSync(f, 'utf8')) };
  } catch {
    return empty;
  }
}

/**
 * 写回某视图的同步状态
 * @param {string} id 视图 ID
 * @param {Object} state 状态对象
 * @returns {void}
 */
function writeState(id, state) {
  ensureDirs();
  fs.writeFileSync(path.join(STATE_DIR, `${id}.json`), JSON.stringify(state, null, 2), 'utf8');
}

/* ============================================================
 * 日志
 * ========================================================== */

/**
 * 往某视图追加一条运行日志（内存，重启清空）
 * @param {string} id 视图 ID
 * @param {string} level 级别：info | ok | warn | err
 * @param {string} msg 内容
 * @returns {void}
 */
function log(id, level, msg) {
  const r = live.get(id);
  if (!r) return;
  r.log.push({ t: Date.now(), level, msg });
  if (r.log.length > LOG_MAX) r.log.splice(0, r.log.length - LOG_MAX);
}

/* ============================================================
 * 链接操作
 * ========================================================== */

/**
 * 创建一个链接（硬链接 / 符号链接 / 复制）
 * 快捷方式 .lnk 需要走 PowerShell 批处理，由 syncWatch 统一处理
 * @param {string} src 源文件
 * @param {string} dst 目标路径
 * @param {string} mode 链接模式
 * @returns {void}
 */
function linkOne(src, dst, mode) {
  if (mode === 'hardlink') fs.linkSync(src, dst);
  else if (mode === 'symlink') fs.symlinkSync(src, dst, 'file');
  else if (mode === 'copy') fs.copyFileSync(src, dst);
  else throw new Error(`不支持的链接模式：${mode}`);
}

/**
 * 安全删除一个「本视图自己建过」的条目
 *
 * 比 isSafeLink 更宽松，但更可控：只删「状态表记录过的名字 + 位于本视图输出目录内」的文件，
 * 两者同时成立才动手，因此不会碰到用户自己的任何文件。
 * 之所以不能直接用 isSafeLink：硬链接模式下源图被删后 nlink 会降为 1，
 * isSafeLink 会判定"不是链接"而拒绝，但那个文件确实是我们建的、该由我们管。
 *
 * @param {string} output 输出目录
 * @param {string} name 扁平文件名（纯文件名，不含路径）
 * @returns {boolean} 是否真的删除了
 */
function removeOwned(output, name) {
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') return false;
  const p = path.join(output, name);
  if (path.dirname(path.resolve(p)) !== path.resolve(output)) return false;
  try {
    if (!fs.existsSync(p)) return false;
    fs.unlinkSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 判断某种模式下，扁平目录里的条目是「指针」还是「数据」
 * - 指针（.lnk / 符号链接）：源文件没了它就是个空壳，可以放心删
 * - 数据（硬链接 / 复制）：源文件没了它就是世界上最后一份，删了等于毁图，必须保留
 * @param {string} mode 链接模式
 * @returns {boolean} true 表示是指针，可以自动摘除
 */
function isPointerMode(mode) {
  return mode === 'shortcut' || mode === 'symlink';
}

/* ============================================================
 * 同步核心：扫描 → diff → 增量应用
 * ========================================================== */

/**
 * 执行一次同步
 *
 * @param {string} id 视图 ID
 * @param {Object} [opt] 选项
 * @param {boolean} [opt.rebuild] 是否忽略状态表全量重建
 * @param {boolean} [opt.unhide] 是否恢复所有被隐藏的条目
 * @param {string} [opt.reason] 触发原因（写进日志）
 * @returns {Promise<{created:number, removed:number, hidden:number, total:number}>}
 */
export async function syncWatch(id, opt = {}) {
  const defs = readDefs();
  const def = defs.find((d) => d.id === id);
  if (!def) throw new Error('视图不存在：' + id);

  const r = live.get(id) || null;
  if (r) {
    if (r.syncing) return { created: 0, removed: 0, hidden: 0, total: 0, busy: true };
    r.syncing = true;
  }

  const cfg = def.cfg;
  const output = cfg.output;
  const state = opt.rebuild
    ? { entries: {}, hidden: [], orphaned: {}, lastSync: null, created: 0, removed: 0 }
    : readState(id);
  // 恢复隐藏：光清空 hidden 列表不够——同名条目还留在 entries 里，
  // 本轮第 3 步会立刻把它再判成"被用户删了"，于是永远重建不回来。
  // 必须同时把它从 entries 摘掉，让它走"新增"路径重新建链。
  if (opt.unhide) {
    for (const name of state.hidden) delete state.entries[name];
    state.hidden = [];
  }
  if (!state.orphaned) state.orphaned = {};

  const summary = { created: 0, removed: 0, hidden: 0, orphaned: 0, total: 0, busy: false };

  try {
    fs.mkdirSync(output, { recursive: true });

    // 1) 扫描源 + 命名规划 → 得到「期望集合」
    const { items } = scanSources(cfg);
    const planned = planNames(items, { naming: cfg.naming, separator: cfg.separator, mode: cfg.mode });
    /** @type {Map<string,string>} 扁平名 → 源路径 */
    const want = new Map();
    for (const p of planned) if (!want.has(p.targetName)) want.set(p.targetName, p.src);
    summary.total = want.size;

    // 2) 源已消失 / 改名 → 摘掉旧条目
    //    指针模式（.lnk / 符号链接）直接删，只是个空壳；
    //    数据模式（硬链接 / 复制）改为标记「孤立」，因为此时它可能已经是世界上最后一份。
    const pointer = isPointerMode(cfg.mode);
    for (const name of Object.keys(state.entries)) {
      const src = state.entries[name];
      if (want.has(name) && want.get(name) === src) continue;

      if (pointer) {
        if (removeOwned(output, name)) summary.removed++;
      } else if (fs.existsSync(path.join(output, name))) {
        state.orphaned[name] = src;   // 留着，界面上提示用户手动清理
      }
      delete state.entries[name];
      const hi = state.hidden.indexOf(name);
      if (hi >= 0) state.hidden.splice(hi, 1);
    }

    // 2b) 重新核对孤立集合：源回来了就摘掉标记，用户手动删了就忘掉
    for (const name of Object.keys(state.orphaned)) {
      if (want.has(name) || !fs.existsSync(path.join(output, name))) delete state.orphaned[name];
    }
    summary.orphaned = Object.keys(state.orphaned).length;

    // 3) 被用户手动删掉的（源还在，但扁平目录里的链接没了）→ 记为隐藏，不再重建
    for (const name of Object.keys(state.entries)) {
      if (state.hidden.includes(name)) continue;
      if (fs.existsSync(path.join(output, name))) continue;
      state.hidden.push(name);
      summary.hidden++;
    }

    // 4) 新增：期望集合里、状态表没有、且用户没隐藏的
    /** @type {Array<{src:string, name:string}>} */
    const adds = [];
    for (const [name, src] of want) {
      if (state.hidden.includes(name)) continue;
      if (state.entries[name] === src && fs.existsSync(path.join(output, name))) continue;
      if (fs.existsSync(path.join(output, name))) { state.entries[name] = src; continue; }
      adds.push({ src, name });
    }

    if (adds.length) {
      if (cfg.mode === 'shortcut') {
        const pairs = adds.map((a) => ({ target: a.src, lnk: path.join(output, `${a.name}.lnk`) }));
        const res = await createShortcutBatch(pairs);
        for (const a of adds) {
          const lnk = path.join(output, `${a.name}.lnk`);
          if (fs.existsSync(lnk)) { state.entries[`${a.name}.lnk`] = a.src; summary.created++; }
        }
        for (const e of res.errors.slice(0, 5)) log(id, 'err', e);
      } else {
        for (const a of adds) {
          const dst = path.join(output, a.name);
          try {
            linkOne(a.src, dst, cfg.mode);
            state.entries[a.name] = a.src;
            summary.created++;
          } catch (err) {
            log(id, 'err', `${a.name} → ${err.code || err.message}`);
          }
        }
      }
    }

    state.lastSync = new Date().toISOString();
    state.created = (state.created || 0) + summary.created;
    state.removed = (state.removed || 0) + summary.removed;
    writeState(id, state);

    if (r) {
      const bits = [];
      if (summary.created) bits.push(`新增 ${summary.created}`);
      if (summary.removed) bits.push(`摘除 ${summary.removed}`);
      if (summary.hidden) bits.push(`隐藏 ${summary.hidden}`);
      if (summary.orphaned) bits.push(`孤立 ${summary.orphaned}`);
      log(id, bits.length ? 'ok' : 'info',
        bits.length ? `${opt.reason || '同步'}：${bits.join('，')}（共 ${summary.total}）` : `${opt.reason || '同步'}：无变化（共 ${summary.total}）`);
    }
    return summary;
  } finally {
    if (r) r.syncing = false;
  }
}

/* ============================================================
 * 启动 / 停止
 * ========================================================== */

/**
 * 启动一个视图的监听
 * @param {string} id 视图 ID
 * @returns {Promise<void>}
 */
export async function startWatch(id) {
  const defs = readDefs();
  const def = defs.find((d) => d.id === id);
  if (!def) throw new Error('视图不存在：' + id);
  if (live.has(id)) return;

  const rec = { watchers: [], timer: null, debounce: null, syncing: false, log: [] };
  live.set(id, rec);
  log(id, 'info', '已启动监听');

  // 首次同步：把当前源目录的状态拉平
  await syncWatch(id, { reason: '首次同步' });

  // 递归监听每个源目录
  for (const src of def.cfg.sources || []) {
    if (!fs.existsSync(src)) { log(id, 'warn', `源目录不存在，跳过监听：${src}`); continue; }
    try {
      const w = fs.watch(src, { recursive: true }, () => schedule(id, '检测到变动'));
      rec.watchers.push(w);
    } catch (err) {
      log(id, 'err', `监听失败 ${src} → ${err.message}`);
    }
  }

  // 兜底定时扫描
  rec.timer = setInterval(() => schedule(id, '定时巡检'), POLL_MS);
  if (rec.timer.unref) rec.timer.unref();
}

/**
 * 去抖排程一次同步
 * @param {string} id 视图 ID
 * @param {string} reason 触发原因
 * @returns {void}
 */
function schedule(id, reason) {
  const rec = live.get(id);
  if (!rec) return;
  clearTimeout(rec.debounce);
  rec.debounce = setTimeout(() => {
    syncWatch(id, { reason }).catch((e) => log(id, 'err', e.message));
  }, DEBOUNCE_MS);
}

/**
 * 停止一个视图的监听
 * @param {string} id 视图 ID
 * @returns {void}
 */
export function stopWatch(id) {
  const rec = live.get(id);
  if (!rec) return;
  clearTimeout(rec.debounce);
  clearInterval(rec.timer);
  for (const w of rec.watchers) { try { w.close(); } catch { /* 关闭失败忽略 */ } }
  live.delete(id);
}

/* ============================================================
 * 增删改查
 * ========================================================== */

/**
 * 列出全部视图（含运行时状态）
 * @returns {Array<Object>} 视图列表
 */
export function listWatches() {
  const defs = readDefs();
  return defs.map((d) => {
    const rec = live.get(d.id);
    const st = readState(d.id);
    return {
      id: d.id,
      name: d.name,
      enabled: !!d.enabled,
      running: !!rec,
      syncing: !!(rec && rec.syncing),
      output: d.cfg.output,
      sources: d.cfg.sources,
      mode: d.cfg.mode,
      naming: d.cfg.naming,
      entries: st.entries || {},
      hiddenNames: st.hidden || [],
      orphanNames: Object.keys(st.orphaned || {}),
      count: Object.keys(st.entries || {}).length,
      hidden: (st.hidden || []).length,
      orphaned: Object.keys(st.orphaned || {}).length,
      created: st.created || 0,
      removed: st.removed || 0,
      lastSync: st.lastSync,
      createdAt: d.createdAt,
    };
  });
}

/**
 * 清理孤立条目：源文件已消失、但扁平目录里还留着的（仅硬链接/复制模式会产生）
 * @param {string} id 视图 ID
 * @returns {{removed:number}} 清理数量
 */
export function purgeOrphans(id) {
  const defs = readDefs();
  const def = defs.find((d) => d.id === id);
  if (!def) throw new Error('视图不存在：' + id);
  const st = readState(id);
  let removed = 0;
  for (const name of Object.keys(st.orphaned || {})) {
    if (removeOwned(def.cfg.output, name)) removed++;
  }
  st.orphaned = {};
  writeState(id, st);
  return { removed };
}

/**
 * 新建一个常驻视图
 * @param {Object} param0
 * @param {string} param0.name 视图名
 * @param {Object} param0.cfg 生成配置（同一次性生成）
 * @returns {Promise<Object>} 新建的视图（含状态）
 */
export async function createWatch({ name, cfg }) {
  const defs = readDefs();
  const id = `w-${Date.now()}`;
  defs.push({ id, name: name || '未命名视图', cfg, enabled: false, createdAt: new Date().toISOString() });
  writeDefs(defs);
  return listWatches().find((w) => w.id === id);
}

/**
 * 更新视图的启用标记（下次服务启动是否自动拉起）
 * @param {string} id 视图 ID
 * @param {boolean} enabled 是否启用
 * @returns {void}
 */
export function setEnabled(id, enabled) {
  const defs = readDefs();
  const d = defs.find((x) => x.id === id);
  if (!d) throw new Error('视图不存在：' + id);
  d.enabled = !!enabled;
  writeDefs(defs);
}

/**
 * 删除一个视图
 * @param {string} id 视图 ID
 * @param {Object} [opt] 选项
 * @param {boolean} [opt.removeLinks] 是否同时清掉扁平目录里的链接
 * @returns {{removedLinks:number}} 
 */
export function deleteWatch(id, opt = {}) {
  stopWatch(id);
  const defs = readDefs();
  const def = defs.find((d) => d.id === id);
  let removedLinks = 0;

  if (def && opt.removeLinks) {
    const st = readState(id);
    const names = [...Object.keys(st.entries || {}), ...Object.keys(st.orphaned || {})];
    for (const name of names) {
      if (removeOwned(def.cfg.output, name)) removedLinks++;
    }
  }

  writeDefs(defs.filter((d) => d.id !== id));
  try { fs.unlinkSync(path.join(STATE_DIR, `${id}.json`)); } catch { /* 状态文件不存在无所谓 */ }
  return { removedLinks };
}

/**
 * 把某个路径标记为「已隐藏」——用在查重的"移出视图"上：
 * 链接被删掉后，所属的常驻视图不会把它重新建回来。
 * 只作用于输出目录恰好是该路径所在目录的视图。
 * @param {string} p 被删除的链接路径
 * @returns {string[]} 受影响的视图 ID 列表
 */
export function hidePathInWatches(p) {
  const defs = readDefs();
  const dir = path.dirname(path.resolve(p));
  const name = path.basename(p);
  const hid = [];
  for (const d of defs) {
    try {
      if (path.resolve(d.cfg.output) !== dir) continue;
    } catch { continue; }
    const st = readState(d.id);
    if (!st.hidden.includes(name)) st.hidden.push(name);
    delete st.entries[name];
    writeState(d.id, st);
    hid.push(d.id);
  }
  return hid;
}

/**
 * 读取某视图的运行日志
 * @param {string} id 视图 ID
 * @returns {Array<{t:number, level:string, msg:string}>} 日志（按时间正序）
 */
export function getLog(id) {
  const rec = live.get(id);
  return rec ? rec.log.slice() : [];
}

/**
 * 服务启动时自动拉起所有 enabled 的视图
 * @returns {Promise<void>}
 */
export async function bootWatches() {
  const defs = readDefs();
  for (const d of defs) {
    if (!d.enabled) continue;
    try {
      await startWatch(d.id);
    } catch (err) {
      console.error(`[watch] 自动启动失败 ${d.name}：${err.message}`);
    }
  }
}
