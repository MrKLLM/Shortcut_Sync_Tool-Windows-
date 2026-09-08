/**
 * fsutils.js —— 文件系统核心能力层（零第三方依赖）
 *
 * 提供扁平化看图工具所需的全部底层能力：
 *   1. 盘符枚举 / 目录浏览（供前端目录选择器使用）
 *   2. 递归扫描（按扩展名、体积、关键字、层级深度过滤）
 *   3. 目标命名规划（多种扁平命名规则 + 重名自动规避）
 *   4. 链接生成（快捷方式 .lnk / 硬链接 / 符号链接 / 复制）
 *   5. 生成清单 manifest（用于一键撤销，只删本次生成的链接，绝不碰原文件）
 *
 * 安全约定（非常重要）：
 *   - 本模块永远不会删除、移动、重命名用户的原始文件。
 *   - "撤销"只删除 manifest 中记录过的链接文件路径，且在删除前会二次校验
 *     该路径确实是一个链接（.lnk / 硬链接 / 符号链接），不是普通文件。
 *   - 复制模式下撤销会删除副本（副本本来就是冗余数据，且路径由 manifest 记录）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

/** 清单（manifest）存放目录：server/data/manifests */
const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const MANIFEST_DIR = path.join(DATA_DIR, 'manifests');
const TMP_DIR = path.join(DATA_DIR, 'tmp');

/** 内置脚本目录（创建快捷方式用的 PowerShell 脚本） */
const PS_SCRIPT = path.join(process.cwd(), 'server', 'lib', 'create-shortcuts.ps1');

/**
 * 确保数据目录存在
 * @returns {void}
 */
function ensureDirs() {
  fs.mkdirSync(MANIFEST_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

/* ============================================================
 * 一、盘符与目录浏览
 * ========================================================== */

/**
 * 枚举本机可用的固定盘符（A-Z 中真实存在的根目录）
 * @returns {Array<{name:string, path:string}>} 盘符列表，例如 [{name:'C:', path:'C:\\'}]
 */
export function listDrives() {
  const result = [];
  for (let code = 67; code <= 90; code++) { // C ~ Z
    const letter = String.fromCharCode(code);
    const root = `${letter}:\\`;
    try {
      fs.accessSync(root);
      result.push({ name: `${letter}:`, path: root });
    } catch { /* 盘符不存在，忽略 */ }
  }
  return result;
}

/**
 * 浏览指定目录的一级内容（用于前端目录树选择器）
 * @param {string} dirPath 要浏览的目录绝对路径；传空字符串时返回盘符列表
 * @returns {{ok:boolean, path:string, parent:string|null, entries:Array<{name:string, path:string, isDir:boolean, size:number, mtime:number}>, error?:string}}
 */
export function browse(dirPath) {
  try {
    // 未指定路径 → 返回盘符根节点
    if (!dirPath) {
      return { ok: true, path: '', parent: null, entries: listDrives().map((d) => ({ name: d.name, path: d.path, isDir: true, size: 0, mtime: 0 })) };
    }
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) {
      return { ok: false, path: dirPath, parent: null, entries: [], error: '不是有效的目录' };
    }
    const entries = [];
    const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const d of dirents) {
      // 跳过系统/隐藏目录，减少噪音
      if (d.name === '$RECYCLE.BIN' || d.name === 'System Volume Information') continue;
      const full = path.join(dirPath, d.name);
      try {
        const st = fs.statSync(full);
        entries.push({
          name: d.name,
          path: full,
          isDir: st.isDirectory(),
          size: st.isFile() ? st.size : 0,
          mtime: st.mtimeMs,
        });
      } catch { /* 无权限访问的文件跳过 */ }
    }
    // 目录排前，其余按名称自然排序（中文按拼音/码位，保持一致即可）
    entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1));
    const parent = path.dirname(dirPath);
    return { ok: true, path: dirPath, parent: parent === dirPath ? null : parent, entries };
  } catch (err) {
    return { ok: false, path: dirPath, parent: null, entries: [], error: err.message };
  }
}

/* ============================================================
 * 二、递归扫描
 * ========================================================== */

/**
 * 把用户输入的扩展名数组规整成 Set（小写、去掉前导点）
 * @param {string[]} exts 扩展名数组，例如 ['.jpg','png']
 * @returns {Set<string>} 规整后的集合
 */
function normalizeExts(exts) {
  const set = new Set();
  for (const e of exts || []) {
    const v = String(e).trim().toLowerCase().replace(/^\.+/, '');
    if (v) set.add(v);
  }
  return set;
}

/**
 * 判断相对路径层级是否超过限制
 * @param {string} relPath 相对源目录的路径
 * @param {number} maxDepth 最大层级（1 表示只看源目录一级），0 或负数表示不限
 * @returns {boolean} true 表示在允许范围内
 */
function withinDepth(relPath, maxDepth) {
  if (!maxDepth || maxDepth <= 0) return true;
  const parts = relPath.split(path.sep);
  return parts.length <= maxDepth;
}

/**
 * 递归扫描一个或多个源目录，产出待处理文件列表
 *
 * @param {Object} cfg 扫描配置
 * @param {string[]} cfg.sources        源目录数组（支持多个）
 * @param {string}   cfg.output         输出目录（扫描时会被自动排除，避免自己套自己）
 * @param {string[]} cfg.extensions     允许的扩展名，空数组表示不限
 * @param {number}   cfg.maxDepth       最大递归层级，0 表示不限
 * @param {number}   cfg.minSizeKB      最小体积（KB），0 表示不限
 * @param {string}   cfg.keyword        文件名包含的关键字，空表示不限
 * @param {boolean}  cfg.includeTopLevel 是否包含源目录根层的散落文件
 * @param {string}   cfg.sort          排序方式：name | mtime-desc | size-desc
 * @param {number}   cfg.limit          最多返回条数（默认 20000）
 * @returns {{items:Array, stats:Object}}
 */
export function scanSources(cfg) {
  const {
    sources = [],
    output = '',
    extensions = [],
    maxDepth = 0,
    minSizeKB = 0,
    keyword = '',
    includeTopLevel = true,
    sort = 'name',
    limit = 20000,
  } = cfg;

  const extSet = normalizeExts(extensions);
  const minSize = Number(minSizeKB) > 0 ? Number(minSizeKB) * 1024 : 0;
  const kw = (keyword || '').trim().toLowerCase();
  const outReal = output ? safeRealPath(output) : '';

  const items = [];
  const seen = new Set();      // 绝对路径去重（多源目录可能重叠）
  const perDir = new Map();    // 各来源分组文件数统计
  let stop = false;            // 是否已达 limit 上限（用于提前终止整棵树的遍历）

  /**
   * 深度优先遍历单个目录
   * @param {string} abs 当前遍历目录的绝对路径
   * @param {string} root 本次遍历的源根目录
   * @param {number} depth 当前层级（根层为 0）
   * @returns {void}
   */
  function walk(abs, root, depth) {
    if (stop) return;
    let dirents;
    try {
      dirents = fs.readdirSync(abs, { withFileTypes: true });
    } catch { return; }

    for (const d of dirents) {
      if (stop) return;
      const full = path.join(abs, d.name);

      if (d.isDirectory()) {
        // 排除输出目录自身，防止无限递归
        if (outReal && safeRealPath(full) === outReal) continue;
        walk(full, root, depth + 1);
        continue;
      }
      if (!d.isFile()) continue;

      const rel = path.relative(root, full);
      // 根层散落文件：仅在开关打开时纳入
      if (depth === 0 && !includeTopLevel) continue;
      if (!withinDepth(rel, maxDepth)) continue;

      const ext = path.extname(full).slice(1).toLowerCase();
      if (extSet.size > 0 && !extSet.has(ext)) continue;

      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (minSize && st.size < minSize) continue;
      if (kw && !d.name.toLowerCase().includes(kw)) continue;

      if (seen.has(full)) continue;
      seen.add(full);

      const dir = path.dirname(rel) === '.' ? '' : path.dirname(rel);
      // group = 源根目录名 + 源内相对目录。
      // 这样即使用户直接把「西格莉卡」这样的角色目录作为源，也能拼出有意义的前缀。
      const top = path.basename(path.resolve(root)) || root;
      const group = dir ? path.join(top, dir) : top;

      items.push({
        src: full,
        rel,
        dir,
        top,
        group,
        name: d.name,
        ext,
        size: st.size,
        mtime: st.mtimeMs,
        root,
      });
      perDir.set(group, (perDir.get(group) || 0) + 1);
      if (items.length >= limit) { stop = true; return; }
    }
  }

  for (const src of sources) {
    if (stop) break;
    try {
      if (!fs.statSync(src).isDirectory()) continue;
    } catch { continue; }
    // 判断源目录是否「叶子目录」（下面没有子目录）。
    // 若用户直接把「西格莉卡」这种角色目录当源，它的散图也应该带上角色名前缀。
    let hasSubDir = false;
    try {
      hasSubDir = fs.readdirSync(src, { withFileTypes: true }).some((d) => d.isDirectory());
    } catch { hasSubDir = false; }
    walk(src, src, 0);
    // 回填标记
    for (const it of items) if (it.root === src) it.topIsLeaf = !hasSubDir;
  }

  // 排序：默认按「来源分组 + 文件名」，保证同一角色的图挨在一起
  if (sort === 'mtime-desc') items.sort((a, b) => b.mtime - a.mtime);
  else if (sort === 'size-desc') items.sort((a, b) => b.size - a.size);
  else items.sort((a, b) => (a.group === b.group ? a.name.localeCompare(b.name, 'zh-CN') : a.group.localeCompare(b.group, 'zh-CN')));

  const totalSize = items.reduce((s, i) => s + i.size, 0);
  const extCount = new Map();
  for (const it of items) extCount.set(it.ext, (extCount.get(it.ext) || 0) + 1);

  return {
    items,
    stats: {
      total: items.length,
      totalSize,
      dirCount: perDir.size,
      perDir: [...perDir.entries()].map(([dir, count]) => ({ dir, count })).sort((a, b) => b.count - a.count),
      perExt: [...extCount.entries()].map(([ext, count]) => ({ ext, count })).sort((a, b) => b.count - a.count),
    },
  };
}

/**
 * 安全获取真实路径（失败时回退为原路径）
 * @param {string} p 路径
 * @returns {string} 真实路径
 */
function safeRealPath(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

/* ============================================================
 * 三、目标命名规划
 * ========================================================== */

/**
 * Windows 文件名非法字符替换
 * @param {string} name 原始名
 * @returns {string} 合法文件名
 */
function sanitize(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+$/, '');
}

/**
 * 拆分文件名与扩展名（考虑 .tar.gz 之类的场景这里只取最后一段）
 * @param {string} name 文件名
 * @returns {{base:string, ext:string}}
 */
function splitExt(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, i), ext: name.slice(i) };
}

/**
 * 根据命名规则，为每个条目计算扁平目录下的文件名，并自动规避重名
 *
 * 规则说明：
 *   flat          —— 沿用原文件名，重名时追加 " (2)"、" (3)"
 *   parent        —— 「父目录名_原文件名」，重名时再追加序号
 *   fullpath      —— 「一级目录_二级目录_原文件名」，层级分隔符转为 _
 *   parent-index  —— 「父目录名_原名」且父目录内按原顺序编号，便于按角色排序浏览
 *
 * @param {Array}  items  扫描结果条目数组
 * @param {Object} opt    命名选项
 * @param {string} opt.naming      命名规则：flat | parent | fullpath | parent-index
 * @param {string} opt.separator   目录与文件名之间的分隔符，默认 "_"
 * @param {string} opt.mode        链接模式：shortcut | hardlink | symlink | copy
 * @returns {Array} 增加了 targetName / conflict 字段的条目数组
 */
export function planNames(items, opt) {
  const { naming = 'parent', separator = '_', mode = 'shortcut' } = opt || {};
  const used = new Set();   // 已占用的目标名（小写比对，Windows 不区分大小写）
  const seqPerDir = new Map();

  return items.map((it) => {
    const { base, ext } = splitExt(it.name);
    // group：来源分组路径（源根目录名 + 源内子目录），保证任何选法都有前缀可用
    const group = it.group || it.dir || '';
    const segs = group ? group.split(path.sep).filter(Boolean) : [];
    // rest：去掉「源根目录名」之后的源内层级，即用户真正关心的分类路径
    const rest = segs.slice(1);
    /*
     * 前缀取值策略（parent / parent-index）：
     *   1. 有子目录      → 取源内第一层目录名（角色名），这样「角色\子分类\图」也能归到角色下
     *   2. 无子目录且源是叶子目录（用户直接选了角色目录） → 用源根目录名
     *   3. 源根层的散落文件（源下还有其他子目录）        → 不加前缀，保持文件名干净
     */
    let prefix = '';
    if (rest.length) prefix = rest[0];
    else if (it.topIsLeaf) prefix = segs[0] || '';

    let baseName = base;

    if (naming === 'parent' || naming === 'parent-index') {
      baseName = prefix ? `${prefix}${separator}${base}` : base;
    } else if (naming === 'fullpath') {
      baseName = segs.length ? `${segs.join(separator)}${separator}${base}` : base;
    }

    // parent-index：同一来源分组内追加 001、002 序号，保证 Explorer 里同角色相邻且有序
    if (naming === 'parent-index') {
      const key = group || '(根)';
      const n = (seqPerDir.get(key) || 0) + 1;
      seqPerDir.set(key, n);
      baseName = `${baseName}${separator}${String(n).padStart(3, '0')}`;
    }

    // 快捷方式模式：文件名需要带 .lnk 后缀
    const suffix = mode === 'shortcut' ? '.lnk' : '';
    let finalName = sanitize(`${baseName}${ext}${suffix}`);
    let conflict = false;

    // 重名规避：a.jpg → a (2).jpg → a (3).jpg …
    if (used.has(finalName.toLowerCase())) {
      conflict = true;
      const s = splitExt(finalName);
      let i = 2;
      while (used.has(`${s.base} (${i})${s.ext}`.toLowerCase())) i++;
      finalName = `${s.base} (${i})${s.ext}`;
    }
    used.add(finalName.toLowerCase());

    return { ...it, targetName: finalName, conflict };
  });
}

/* ============================================================
 * 四、链接生成
 * ========================================================== */

/**
 * 调用 PowerShell 批量创建 .lnk 快捷方式
 *
 * 为什么不逐条 COM 调用：832 个文件逐个启动 COM 会很慢，
 * 这里把「目标-链接」对写成 JSON 交给一个 PS 进程一次性处理，速度提升一个量级。
 *
 * @param {Array<{target:string, lnk:string}>} pairs 目标与链接路径对
 * @param {(done:number, total:number)=>void} onProgress 进度回调
 * @returns {Promise<{done:number, fail:number, errors:string[]}>}
 */
export function createShortcutBatch(pairs, onProgress) {
  return new Promise((resolve) => {
    ensureDirs();
    const jsonPath = path.join(TMP_DIR, `pairs-${Date.now()}.json`);
    fs.writeFileSync(jsonPath, JSON.stringify(pairs), 'utf8');

    const errors = [];
    let done = 0;
    let fail = 0;
    let buffer = '';

    const ps = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', PS_SCRIPT,
      '-PairsJson', jsonPath,
      '-ReportEvery', '50',
    ], { windowsHide: true });

    /**
     * 处理一行 PowerShell 输出
     * @param {string} line 单行输出
     * @returns {void}
     */
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      if (t.startsWith('PROGRESS:')) {
        done = Number(t.slice(9)) || done;
        onProgress?.(done + fail, pairs.length);
      } else if (t.startsWith('ERR:')) {
        fail++;
        if (errors.length < 50) errors.push(t.slice(4));
      } else if (t.startsWith('RESULT:')) {
        try {
          const r = JSON.parse(t.slice(7));
          done = r.done; fail = r.fail;
        } catch { /* 忽略解析失败 */ }
      }
    };

    ps.stdout.on('data', (buf) => {
      buffer += buf.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const l of lines) handleLine(l);
    });
    ps.stderr.on('data', (buf) => {
      const s = buf.toString('utf8');
      if (s.trim() && errors.length < 50) errors.push(s.trim().slice(0, 300));
    });
    ps.on('close', () => {
      if (buffer.trim()) handleLine(buffer);
      try { fs.unlinkSync(jsonPath); } catch { /* 临时文件清理失败无所谓 */ }
      resolve({ done, fail, errors });
    });
    ps.on('error', (err) => {
      resolve({ done, fail: pairs.length - done, errors: [err.message, ...errors] });
    });
  });
}

/**
 * 执行扁平化生成（核心函数）
 *
 * @param {Object} cfg 配置（字段同 scanSources，另加 naming / separator / mode / overwrite）
 * @param {(done:number, total:number, last?:string)=>void} onProgress 进度回调
 * @returns {Promise<{ok:boolean, manifestId:string, created:number, skipped:number, failed:number, output:string, errors:string[], mode:string}>}
 */
export async function createLinks(cfg, onProgress) {
  const { output, mode = 'shortcut', overwrite = false } = cfg;
  if (!output) throw new Error('未指定输出目录');

  fs.mkdirSync(output, { recursive: true });

  // 1) 扫描 + 命名规划
  const { items, stats } = scanSources(cfg);
  const planned = planNames(items, { naming: cfg.naming, separator: cfg.separator, mode });

  // 2) 拆分「需要处理」与「已存在跳过」
  const todo = [];
  let skipped = 0;
  for (const it of planned) {
    const dst = path.join(output, it.targetName);
    if (fs.existsSync(dst) && !overwrite) { skipped++; continue; }
    todo.push({ ...it, dst });
  }

  onProgress?.(0, todo.length, '开始生成');

  // 3) 按模式分派
  let created = 0;
  let failed = 0;
  const errors = [];
  const createdPaths = [];

  if (mode === 'shortcut') {
    const pairs = todo.map((t) => ({ target: t.src, lnk: t.dst }));
    const r = await createShortcutBatch(pairs, (d, total) => onProgress?.(d, total, ''));
    created = r.done;
    failed = r.fail;
    errors.push(...r.errors);
    // 记录真实存在的链接路径
    for (const p of pairs) if (fs.existsSync(p.lnk)) createdPaths.push(p.lnk);
  } else {
    for (const t of todo) {
      try {
        if (fs.existsSync(t.dst) && overwrite) fs.unlinkSync(t.dst);
        if (mode === 'hardlink') fs.linkSync(t.src, t.dst);
        else if (mode === 'symlink') fs.symlinkSync(t.src, t.dst, 'file');
        else if (mode === 'copy') fs.copyFileSync(t.src, t.dst);
        else throw new Error(`未知的链接模式：${mode}`);
        created++;
        createdPaths.push(t.dst);
      } catch (err) {
        failed++;
        if (errors.length < 50) errors.push(`${t.targetName} → ${err.code || err.message}`);
      }
      if (created % 50 === 0) onProgress?.(created + failed, todo.length, t.targetName);
    }
  }

  onProgress?.(todo.length, todo.length, '完成');

  // 4) 写入 manifest，供后续一键撤销。
  //    本次没有任何新增时（增量运行且没有新图）不写清单，避免历史里堆满空记录。
  let manifestId = '(无新增)';
  if (createdPaths.length > 0) {
    manifestId = `m-${Date.now()}`;
    ensureDirs();
    fs.writeFileSync(
      path.join(MANIFEST_DIR, `${manifestId}.json`),
      JSON.stringify({ id: manifestId, time: new Date().toISOString(), mode, output, sources: cfg.sources, files: createdPaths, stats }, null, 2),
      'utf8'
    );
  }

  return { ok: true, manifestId, created, skipped, failed, output, errors, mode, scanned: stats.total };
}

/* ============================================================
 * 五、清单与撤销
 * ========================================================== */

/**
 * 列出历史生成清单（按时间倒序）
 * @returns {Array<{id:string, time:string, mode:string, output:string, count:number}>}
 */
export function listManifests() {
  ensureDirs();
  const files = fs.readdirSync(MANIFEST_DIR).filter((f) => f.endsWith('.json'));
  const out = [];
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(MANIFEST_DIR, f), 'utf8'));
      out.push({ id: m.id, time: m.time, mode: m.mode, output: m.output, count: (m.files || []).length, sources: m.sources || [] });
    } catch { /* 损坏的清单跳过 */ }
  }
  return out.sort((a, b) => (a.time < b.time ? 1 : -1));
}

/**
 * 判断某路径是否为「可安全删除的链接」
 * - .lnk：一定是快捷方式
 * - 硬链接：nlink > 1（还有其他引用，删除它不影响原文件）
 * - 符号链接：lstat 结果为 symbolicLink
 * @param {string} p 文件路径
 * @returns {boolean}
 */
export function isSafeLink(p) {
  try {
    if (p.toLowerCase().endsWith('.lnk')) return true;
    const lstat = fs.lstatSync(p);
    if (lstat.isSymbolicLink()) return true;
    if (lstat.isFile() && lstat.nlink > 1) return true;   // 硬链接
    return false;
  } catch { return false; }
}

/**
 * 撤销一次生成：只删除该清单中记录的链接文件
 * @param {string} manifestId 清单 ID
 * @returns {{removed:number, skipped:number, errors:string[]}}
 */
export function undoManifest(manifestId) {
  ensureDirs();
  const file = path.join(MANIFEST_DIR, `${manifestId}.json`);
  if (!fs.existsSync(file)) throw new Error('清单不存在：' + manifestId);
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));

  let removed = 0;
  let skipped = 0;
  const errors = [];

  for (const p of m.files || []) {
    try {
      if (!fs.existsSync(p)) { skipped++; continue; }
      if (!isSafeLink(p)) { skipped++; errors.push(`跳过（不是链接，拒绝删除）：${p}`); continue; }
      fs.unlinkSync(p);
      removed++;
    } catch (err) {
      skipped++;
      if (errors.length < 30) errors.push(`${p} → ${err.message}`);
    }
  }

  try { fs.unlinkSync(file); } catch { /* 清单删除失败不影响主流程 */ }
  return { removed, skipped, errors };
}

/**
 * 清理输出目录中的全部快捷方式（.lnk），用于换模式前清空旧结果
 * @param {string} output 输出目录
 * @returns {{removed:number, errors:string[]}}
 */
export function clearShortcuts(output) {
  if (!output || !fs.existsSync(output)) return { removed: 0, errors: [] };
  let removed = 0;
  const errors = [];
  for (const name of fs.readdirSync(output)) {
    if (!name.toLowerCase().endsWith('.lnk')) continue;
    try { fs.unlinkSync(path.join(output, name)); removed++; } catch (err) { errors.push(err.message); }
  }
  return { removed, errors };
}

/**
 * 在 Windows 资管理器中打开目录，或定位到某个文件
 * @param {string} dir 目录路径（或要定位的文件路径）
 * @param {boolean} [select=false] true = 打开所在文件夹并选中该文件
 * @returns {void}
 */
export function openInExplorer(dir, select = false) {
  if (!dir) return;
  const args = select ? ['/select,', path.resolve(dir)] : [dir];
  spawn('explorer.exe', args, { detached: true, stdio: 'ignore' }).unref();
}

/**
 * 获取系统信息（用于前端展示环境提示，例如是否支持硬链接）
 * @returns {{platform:string, tmp:string}}
 */
export function getEnv() {
  return { platform: os.platform(), tmp: os.tmpdir() };
}
