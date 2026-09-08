/**
 * imgidx.js —— 图片索引与规则查询（零依赖，JSON 存储）
 *
 * 为什么不用 SQLite（2026-09-08 修订，此前判断有误）：
 *   智能视图的查询本质是「内存里过滤 N 条记录」。按 dev:ino 键存 JSON，
 *   一万张也就 ~1.5MB、启动解析 ~20ms、过滤亚毫秒。SQLite 的价值在复杂索引与
 *   分页并发，这里用不上；反而原生模块要拖编译链，破坏「start.bat 双击即用」。
 *   真正需要 SQLite 的节点：方向 D 在十万级图片上跑 pHash 汉明检索时。
 *
 * 索引键的设计（关键）：
 *   以 `${dev}:${ino}`（NTFS 文件标识）为键，而不是路径。硬链接的扁平视图条目
 *   和源图是同一个 inode → 天然去重只存一份；用户重建扁平视图改了文件名，
 *   标签和评分依然跟着文件走，不会丢。
 *
 * 增量策略：size + mtime 都没变的文件跳过头解析，只有新增/变化才 probeImage。
 */

import fs from 'node:fs';
import path from 'node:path';
import { probeImage } from './imgmeta.js';

const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const IDX_FILE = path.join(DATA_DIR, 'img-index.json');

/** 参与索引的扩展名（图片为主，视频只记录名字不解析尺寸） */
const IDX_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'mp4', 'webm']);

/** 模块级缓存：进程内共享一份索引 */
let cache = null;

/* ============================================================
 * 存取
 * ========================================================== */

/**
 * 载入索引（带进程内缓存）
 *
 * 首次载入时做一次 v1→v2 迁移：旧索引以 number 型 ino 为键，而这台机器的
 * NTFS file ID 已达 1.8e16，超过 2^53 的 number 会舍入，两个不同文件可能
 * 舍成同一个键（thumbs-e2e 实测撞过一次；真实图库 886 张实测 0 碰撞，
 * 所以迁移是无损的）。v2 起用 { bigint: true } 的精确 ino 字符串做键。
 *
 * @returns {{version:number, v:number, builtAt:string|null, dirs:string[], files:Object}} 索引
 */
function loadIdx() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(IDX_FILE, 'utf8'));
  } catch {
    cache = { version: 1, v: 2, builtAt: null, dirs: [], files: {} };
  }
  if (!cache.files) cache.files = {};
  if (!cache.dirs) cache.dirs = [];

  if (cache.v !== 2 && Object.keys(cache.files).length) {
    const files = {};
    for (const rec of Object.values(cache.files)) {
      let s;
      try { s = fs.statSync(rec.p, { bigint: true }); } catch {
        files[rec.p] = rec;   // 路径已失效的死条目保留，交给 buildIndex 的清理逻辑删
        continue;
      }
      files[`${s.dev}:${s.ino}`] = rec;
    }
    cache.files = files;
  }
  cache.v = 2;
  return cache;
}

/**
 * 写回索引
 * @returns {void}
 */
function saveIdx() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(IDX_FILE, JSON.stringify(cache));
}

/**
 * 由 stat 结果生成索引键
 *
 * stat 必须用 { bigint: true }（见 loadIdx 的迁移注释）：number 型 ino 超
 * 2^53 会舍入撞键。size / mtimeMs 量级远小于 2^53，取值处用 Number() 收敛，
 * 保证 store 里的字段可 JSON 序列化、可与旧值严格相等比较。
 *
 * @param {fs.BigIntStats} s stat 结果（bigint 版）
 * @returns {string} 键
 */
const keyOf = (s) => `${s.dev}:${s.ino}`;

/* ============================================================
 * 统计
 * ========================================================== */

/**
 * 索引统计：总数、标签清单（带计数）、扩展名分布
 * @returns {Object} 统计
 */
export function indexStats() {
  const idx = loadIdx();
  const tags = {};
  const exts = {};
  let n = 0;
  for (const rec of Object.values(idx.files)) {
    n++;
    for (const t of rec.t || []) tags[t] = (tags[t] || 0) + 1;
    const dot = rec.n.lastIndexOf('.');
    const ext = dot >= 0 ? rec.n.slice(dot + 1).toLowerCase() : '?';
    exts[ext] = (exts[ext] || 0) + 1;
  }
  const toArr = (obj) => Object.entries(obj).map(([k, count]) => ({ k, count })).sort((a, b) => b.count - a.count);
  return { total: n, builtAt: idx.builtAt, dirs: idx.dirs, tags: toArr(tags), exts: toArr(exts) };
}

/* ============================================================
 * 建索引（增量）
 * ========================================================== */

/**
 * 建立 / 更新索引
 *
 * @param {string[]} dirs 要索引的目录列表（只扫顶层，与看图器口径一致）
 * @returns {{scanned:number, added:number, updated:number, kept:number, removed:number, failed:number, total:number, ms:number}}
 */
export function buildIndex(dirs) {
  const t0 = Date.now();
  const idx = loadIdx();
  const seen = new Set();
  const stat = { scanned: 0, added: 0, updated: 0, kept: 0, removed: 0, failed: 0 };

  for (const dir of dirs || []) {
    if (!dir || !fs.existsSync(dir)) continue;
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }

    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot < 0 || !IDX_EXTS.has(name.slice(dot + 1).toLowerCase())) continue;
      const full = path.join(dir, name);
      let s;
      try { s = fs.statSync(full, { bigint: true }); } catch { continue; }
      if (!s.isFile()) continue;
      stat.scanned++;

      const key = keyOf(s);
      const size = Number(s.size);
      const mtimeMs = Number(s.mtimeMs);
      const old = idx.files[key];
      seen.add(key);

      if (old && old.s === size && old.m === mtimeMs) {
        // 没变：只同步路径（文件可能被改名 / 重建了扁平视图）
        if (old.p !== full) old.p = full;
        stat.kept++;
        continue;
      }

      const meta = /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(name) ? probeImage(full) : null;
      if (old) {
        old.p = full; old.n = name; old.s = size; old.m = mtimeMs;
        old.w = meta ? meta.w : null; old.h = meta ? meta.h : null;
        stat.updated++;
      } else {
        idx.files[key] = {
          p: full, n: name, s: size, m: mtimeMs,
          w: meta ? meta.w : null, h: meta ? meta.h : null,
          t: [], r: 0,
        };
        stat.added++;
      }
      if (!meta && /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(name)) stat.failed++;
    }
  }

  // 清理：本轮没见到、且路径也不存在的条目视为已删除
  for (const key of Object.keys(idx.files)) {
    if (seen.has(key)) continue;
    if (!fs.existsSync(idx.files[key].p)) {
      delete idx.files[key];
      stat.removed++;
    }
  }

  idx.builtAt = new Date().toISOString();
  idx.dirs = dirs || [];
  saveIdx();
  return { ...stat, total: Object.keys(idx.files).length, ms: Date.now() - t0 };
}

/* ============================================================
 * 规则查询
 * ========================================================== */

/**
 * 按规则过滤索引
 *
 * @param {Object} q 查询规则（全部可选，空规则 = 全部）
 * @param {string[]} [q.dirs] 目录前缀限定
 * @param {string[]} [q.exts] 扩展名限定
 * @param {string} [q.kw] 关键字：文件名 / 描述 / 标签 任一包含（不区分大小写）
 * @param {string} [q.orient] landscape | portrait | square
 * @param {number} [q.minW] 最小宽
 * @param {number} [q.minH] 最小高
 * @param {string} [q.minRes] 预设分辨率：1080p | 2k | 4k
 * @param {number} [q.minKB] 最小体积 KB
 * @param {number} [q.days] 最近 N 天（0/空 = 不限）
 * @param {number} [q.minRating] 最低评分 0~5
 * @param {string[]} [q.tagsAll] 必须包含的全部标签
 * @param {number} [q.limit] 返回上限，默认 3000
 * @returns {{total:number, truncated:boolean, hits:Array<Object>}}
 */
export function queryIndex(q = {}) {
  const idx = loadIdx();
  const now = Date.now();

  const rPre = { '1080p': [1920, 1080], '2k': [2560, 1440], '4k': [3840, 2160] }[q.minRes] || null;
  const minW = Math.max(q.minW || 0, rPre ? rPre[0] : 0);
  const minH = Math.max(q.minH || 0, rPre ? rPre[1] : 0);
  const kw = (q.kw || '').trim().toLowerCase();
  const minKB = q.minKB || 0;
  const days = q.days || 0;
  const minRating = q.minRating || 0;
  const tagsAll = (q.tagsAll || []).filter(Boolean);
  // 统一成小写 + 原生分隔符再比较：用户手输正斜杠（D://美图）时也能命中
  const dirs = (q.dirs || []).filter(Boolean).map((d) => path.normalize(d).toLowerCase());
  const exts = (q.exts || []).filter(Boolean);
  const limit = Math.min(q.limit || 3000, 20000);

  const hits = [];
  let total = 0;

  for (const rec of Object.values(idx.files)) {
    if (exts.length) {
      const dot = rec.n.lastIndexOf('.');
      const ext = dot >= 0 ? rec.n.slice(dot + 1).toLowerCase() : '';
      if (!exts.includes(ext)) continue;
    }
    if (dirs.length && !dirs.some((d) => rec.p.toLowerCase().startsWith(d.toLowerCase()))) continue;
    if (kw) {
      // 关键字搜图（方向 E 扩展）：文件名 / AI 描述 / 标签 任一命中即可
      const inName = rec.n.toLowerCase().includes(kw);
      const inCap = rec.cap ? rec.cap.toLowerCase().includes(kw) : false;
      const inTags = (rec.t || []).some((t) => t.toLowerCase().includes(kw));
      if (!inName && !inCap && !inTags) continue;
    }
    if (minKB && rec.s < minKB * 1024) continue;
    if (days && now - rec.m > days * 86_400_000) continue;
    if (minRating && (rec.r || 0) < minRating) continue;
    if (tagsAll.length) {
      const own = rec.t || [];
      if (!tagsAll.every((t) => own.includes(t))) continue;
    }
    if (minW && (!rec.w || rec.w < minW)) continue;
    if (minH && (!rec.h || rec.h < minH)) continue;
    if (q.orient && rec.w && rec.h) {
      const ratio = rec.w / rec.h;
      if (q.orient === 'square' && Math.abs(ratio - 1) > 0.05) continue;
      if (q.orient === 'landscape' && rec.w <= rec.h) continue;
      if (q.orient === 'portrait' && rec.h <= rec.w) continue;
    }

    total++;
    hits.push({
      p: rec.p, n: rec.n, d: path.dirname(rec.p),
      s: rec.s, m: rec.m, w: rec.w, h: rec.h,
      t: rec.t || [], r: rec.r || 0,
      cap: rec.cap || '',
    });
  }

  return { total, truncated: total > hits.length && hits.length >= limit ? true : total > limit, hits: hits.slice(0, limit) };
}

/* ============================================================
 * 标签与评分
 * ========================================================== */

/**
 * 设置某文件的标签 / 评分（按路径定位，通过 inode 找到索引条目）
 *
 * @param {Object} opt 参数
 * @param {string} opt.path 文件路径
 * @param {string[]} [opt.addTags] 追加的标签
 * @param {string[]} [opt.removeTags] 移除的标签
 * @param {number} [opt.rating] 评分 0~5（0 = 清除）
 * @returns {{ok:boolean, rec:Object}} 更新后的条目
 */
export function setMeta({ path: file, addTags, removeTags, rating }) {
  const idx = loadIdx();
  let s;
  try { s = fs.statSync(file, { bigint: true }); } catch { throw new Error('文件不存在：' + file); }
  const rec = idx.files[keyOf(s)];
  if (!rec) throw new Error('该文件不在索引里，请先建立/更新索引');

  if (Array.isArray(addTags)) {
    for (const raw of addTags) {
      const t = String(raw).trim();
      if (t && !rec.t.includes(t)) rec.t.push(t);
    }
  }
  if (Array.isArray(removeTags)) {
    rec.t = rec.t.filter((t) => !removeTags.includes(t));
  }
  if (typeof rating === 'number') rec.r = Math.max(0, Math.min(5, Math.round(rating)));

  saveIdx();
  return { ok: true, rec };
}

/**
 * 设置某文件的一句话描述（AI 打标写入，关键字搜图会匹配到它）
 *
 * @param {Object} opt 参数
 * @param {string} opt.path 文件路径
 * @param {string} opt.cap 描述文字（超长截断到 120 字）
 * @returns {{ok:boolean}} 结果
 */
export function setCaption({ path: file, cap }) {
  const idx = loadIdx();
  let s;
  try { s = fs.statSync(file, { bigint: true }); } catch { throw new Error('文件不存在：' + file); }
  const rec = idx.files[keyOf(s)];
  if (!rec) throw new Error('该文件不在索引里，请先建立/更新索引');
  rec.cap = String(cap || '').trim().slice(0, 120);
  saveIdx();
  return { ok: true };
}

/**
 * 按路径取索引条目（/api/images 附带宽高、看图器预排布局用）
 * @param {string} file 文件路径
 * @returns {{w:number|null, h:number|null, t:string[], r:number, cap:string}|null} 不在索引返回 null
 */
export function getMetaByPath(file) {
  const idx = loadIdx();
  let s;
  try { s = fs.statSync(file, { bigint: true }); } catch { return null; }
  const rec = idx.files[keyOf(s)];
  if (!rec) return null;
  return { w: rec.w || null, h: rec.h || null, t: rec.t || [], r: rec.r || 0, cap: rec.cap || '' };
}
