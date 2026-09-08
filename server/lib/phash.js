/**
 * phash.js —— dHash 图片查重（零 npm 依赖）
 *
 * 原理：把每张图缩成 9x8 灰度网格（PowerShell + .NET 解码，见 hash-ps.ps1），
 * 相邻像素亮暗比较得到 64 位 dHash；两张图的哈希汉明距离越小越相似。
 *   距离 0      ：同一张图（哪怕文件名不同）
 *   距离 ≤5    ：近似重复（缩放 / 轻微压缩 / 截边）
 *   距离 ≤8~12 ：同图不同版本（带水印 / 调过色）
 *
 * 存储：server/data/img-hash.json —— 路径 → { 名称, 体积, 修改时间, 灰度网格(base64) }
 * 保留原始灰度而不是只存 64 位哈希，以后换算法不用重新解码全库。
 * 886 张图整库约 100 KB，任何规模的个人图库都轮不到上数据库。
 *
 * 删除语义（与 watcher 的孤立项保护一脉相承）：
 * 「移出视图」只删链接（.lnk / 符号链接 / nlink>1 的硬链接），删完在所属常驻视图里标记隐藏防止重建；
 * 碰到 nlink=1 的文件本体一律拒绝——那是最后一份，工具不代删。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isSafeLink } from './fsutils.js';
import { hidePathInWatches } from './watcher.js';
import { queryIndex } from './imgidx.js';

const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const HASH_FILE = path.join(DATA_DIR, 'img-hash.json');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const PS_SCRIPT = path.join(process.cwd(), 'server', 'lib', 'hash-ps.ps1');

/** 可解码格式（System.Drawing 的能力范围；webp 不支持，会以失败跳过） */
const DECODABLE = new Set(['jpg', 'jpeg', 'png', 'bmp', 'gif', 'tif', 'tiff']);

/** 单个 PowerShell 进程处理的图片数上限。
 * 必须保守：.NET 解码 4K JPEG 一张就吃 ~33MB 位图内存，连解 300 张会把
 * PowerShell 静默撑爆（进程直接消失、一行输出都不留）。100 张一批，
 * 每批新进程 = 内存归零；886 张约 9 批，批间启动开销 ~1s，可接受。 */
const BATCH = 100;

/** 灰度网格尺寸：9 宽 x 8 高 → 64 位 dHash */
const GW = 9;
const GH = 8;

/** 建库状态（内存） */
let building = false;
let buildProgress = { done: 0, total: 0 };
let lastError = null;

/* ============================================================
 * 存取
 * ========================================================== */

/**
 * 读取哈希库
 * @returns {{builtAt:string|null, dirs:string[], files:Object<string,{n:string,s:number,m:number,g:string}>}}
 */
function loadStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(HASH_FILE)) return { builtAt: null, dirs: [], files: {} };
  try {
    const s = JSON.parse(fs.readFileSync(HASH_FILE, 'utf8'));
    return { builtAt: null, dirs: [], files: {}, ...s };
  } catch {
    return { builtAt: null, dirs: [], files: {} };
  }
}

/**
 * 写回哈希库
 * @param {Object} store 哈希库对象
 * @returns {void}
 */
function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(HASH_FILE, JSON.stringify(store), 'utf8');
}

/**
 * 建库状态（给前端轮询）
 * @returns {{building:boolean, done:number, total:number, builtAt:string|null, dirs:string[], lastError:string|null}}
 */
export function hashStats() {
  const store = loadStore();
  return {
    building,
    done: buildProgress.done,
    total: buildProgress.total,
    totalFiles: Object.keys(store.files).length,
    builtAt: store.builtAt,
    dirs: store.dirs || [],
    lastError,
  };
}

/* ============================================================
 * dHash
 * ========================================================== */

/**
 * 从 72 字节灰度网格算 64 位 dHash
 * 每行 9 个像素做 8 次水平比较：左比右亮记 1
 * @param {string} grayB64 灰度网格（base64）
 * @returns {Uint8Array} 8 字节位包
 */
function dHashBits(grayB64) {
  const g = Buffer.from(grayB64, 'base64');
  const out = new Uint8Array(8);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GH; x++) {
      const i = y * GW + x;
      if (g[i] > g[i + 1]) out[y] |= (1 << x);
    }
  }
  return out;
}

/** 8 位查表 popcount */
const POP = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) t[i] = (i & 1) + t[i >> 1];
  return t;
})();

/**
 * 两个 dHash 的汉明距离
 * @param {Uint8Array} a 位包
 * @param {Uint8Array} b 位包
 * @returns {number} 不同位数 0~64
 */
function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < 8; i++) d += POP[a[i] ^ b[i]];
  return d;
}

/* ============================================================
 * 建库
 * ========================================================== */

/**
 * 启动一次建库（后台执行，前端轮询 hashStats）
 * @param {string[]} dirs 目录列表
 * @returns {{started:boolean, reason?:string}}
 */
export function buildHashIndexAsync(dirs) {
  if (building) return { started: false, reason: '上一次建库还没跑完' };
  building = true;
  buildProgress = { done: 0, total: 0 };
  lastError = null;
  buildHash(dirs || []).catch((e) => { lastError = e.message; }).finally(() => { building = false; });
  return { started: true };
}

/**
 * 建库主体：扫描目录 → 找出需要解码的（新增/已变化）→ 分批喂给 PowerShell → 落盘
 * @param {string[]} dirs 目录列表
 * @returns {Promise<{added:number, updated:number, kept:number, removed:number, failed:number, total:number, ms:number}>}
 */
async function buildHash(dirs) {
  const t0 = Date.now();
  const store = loadStore();
  const stat = { added: 0, updated: 0, kept: 0, removed: 0, failed: 0 };

  /** @type {Array<{i:number, p:string}>} 需要解码的文件 */
  const pending = [];

  for (const dir of dirs || []) {
    if (!dir || !fs.existsSync(dir)) continue;
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }

    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot < 0 || !DECODABLE.has(name.slice(dot + 1).toLowerCase())) continue;
      const full = path.join(dir, name);
      let s;
      try { s = fs.statSync(full); } catch { continue; }
      if (!s.isFile()) continue;

      const old = store.files[full];
      if (old && old.s === s.size && old.m === s.mtimeMs && old.g) { stat.kept++; continue; }
      pending.push({ i: pending.length, p: full });
      if (old) stat.updated++; else stat.added++;
    }
  }

  // 清理：已不存在的路径直接出库
  for (const p of Object.keys(store.files)) {
    if (!fs.existsSync(p)) { delete store.files[p]; stat.removed++; }
  }

  buildProgress.total = pending.length;
  buildProgress.done = 0;

  // 分批跑 PowerShell 解码；进程中途崩掉时缺谁补谁（最多补跑一轮）
  for (let off = 0; off < pending.length; off += BATCH) {
    const chunk = pending.slice(off, off + BATCH);
    let results = await runPsBatch(chunk);

    const got = new Set(results.map((x) => x.i));
    const missing = chunk.filter((c) => !got.has(c.i));
    if (missing.length) {
      results = results.concat(await runPsBatch(missing.map((m) => ({ i: m.i, p: m.p }))));
    }

    // 注意：r.i 是全库 pending 的下标（发给 PS 前就定了），必须回 pending 查，
    // 不能用 chunk[r.i] —— 第二批起序号越界，结果会被静默丢光（每轮只进一批的经典症状）
    for (const r of results) {
      const item = pending[r.i];
      if (!item) continue;
      if (r.g) {
        let s;
        try { s = fs.statSync(item.p); } catch { continue; }
        store.files[item.p] = { n: path.basename(item.p), s: s.size, m: s.mtimeMs, g: r.g };
        buildProgress.done++;
      } else {
        stat.failed++;
        if (!lastError) lastError = `${path.basename(item.p)}：${r.e || '解码失败'}`;
      }
    }
  }

  store.builtAt = new Date().toISOString();
  store.dirs = dirs || [];
  saveStore(store);

  return { ...stat, total: Object.keys(store.files).length, ms: Date.now() - t0 };
}

/**
 * 跑一个 PowerShell 批次
 * @param {Array<{i:number, p:string}>} chunk 本批文件
 * @returns {Promise<Array<{i:number, g?:string, e?:string}>>} 结果（按行流式解析）
 */
function runPsBatch(chunk) {
  return new Promise((resolve) => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const listFile = path.join(TMP_DIR, `hash-list-${Date.now()}.json`);
    fs.writeFileSync(listFile, JSON.stringify(chunk), 'utf8');

    /** @type {Array<{i:number, g?:string, e?:string}>} */
    const results = [];
    let buffer = '';

    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', PS_SCRIPT, '-ListJson', listFile,
    ], { windowsHide: true });

    /**
     * 处理一行输出
     * @param {string} line 单行
     * @returns {void}
     */
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      if (t.startsWith('R ')) {
        const sp = t.indexOf(' ', 2);
        results.push({ i: Number(t.slice(2, sp)), g: t.slice(sp + 1) });
      } else if (t.startsWith('E ')) {
        const sp = t.indexOf(' ', 2);
        results.push({ i: Number(t.slice(2, sp)), e: t.slice(sp + 1) });
      }
    };

    ps.stdout.on('data', (buf) => {
      buffer += buf.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const l of lines) handleLine(l);
    });
    ps.stderr.on('data', () => { /* 诊断信息不进结果 */ });
    ps.on('close', () => {
      if (buffer.trim()) handleLine(buffer);
      try { fs.unlinkSync(listFile); } catch { /* 临时文件清理失败无所谓 */ }
      resolve(results);
    });
    ps.on('error', (err) => {
      lastError = err.message;
      resolve([]);
    });
  });
}

/* ============================================================
 * 查重
 * ========================================================== */

/**
 * 并查集找相似组
 *
 * @param {Object} [opt] 选项
 * @param {number} [opt.threshold=8] 汉明距离 ≤ 该值视为相似（0=完全相同，5≈缩放重复，8~12≈带水印版本）
 * @param {string[]} [opt.dirs] 只在这些目录里找（空 = 全库）
 * @returns {{total:number, groups:Array<{key:string, items:Array<Object>}>, pairs:number}}
 */
export function findDupes(opt = {}) {
  const threshold = Math.max(0, Math.min(opt.threshold ?? 8, 32));
  const dirs = (opt.dirs || []).map((d) => path.normalize(d).toLowerCase());
  const store = loadStore();

  // 索引里有宽高，借来标注"保留最大"的依据
  /** @type {Map<string, {w:number,h:number}>} */
  const dims = new Map();
  try {
    for (const hit of queryIndex({ limit: 20000 }).hits) dims.set(hit.p, hit);
  } catch { /* 索引不可用就不标宽高 */ }

  /** @type {Array<{p:string,n:string,s:number,m:number,bits:Uint8Array,w?:number,h?:number}>} */
  const list = [];
  for (const [p, rec] of Object.entries(store.files)) {
    if (!fs.existsSync(p)) continue;
    if (dirs.length && !dirs.some((d) => p.toLowerCase().startsWith(d))) continue;
    const dim = dims.get(p);
    list.push({
      p, n: rec.n, s: rec.s, m: rec.m,
      bits: dHashBits(rec.g),
      w: dim ? dim.w : null, h: dim ? dim.h : null,
    });
  }

  // 并查集
  const parent = new Int32Array(list.length).map((_, i) => i);
  /**
   * 找根
   * @param {number} x 节点
   * @returns {number} 根节点
   */
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  let pairs = 0;

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (hamming(list[i].bits, list[j].bits) > threshold) continue;
      pairs++;
      const ri = find(i), rj = find(j);
      if (ri !== rj) parent[ri] = rj;
    }
  }

  /** @type {Map<number, number[]>} 根 → 成员下标 */
  const clusters = new Map();
  for (let i = 0; i < list.length; i++) {
    const r = find(i);
    if (!clusters.has(r)) clusters.set(r, []);
    clusters.get(r).push(i);
  }

  const groups = [];
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    const items = members
      .map((i) => list[i])
      .sort((a, b) => ((b.w || 0) * (b.h || 0) - (a.w || 0) * (a.h || 0)) || (b.s - a.s));
    groups.push({ key: items[0].p, items });
  }
  groups.sort((a, b) => b.items.length - a.items.length || b.items[0].s - a.items[0].s);

  return { total: list.length, groups: groups.slice(0, 300), pairs };
}

/* ============================================================
 * 移出视图（安全删除）
 * ========================================================== */

/**
 * 把一个条目"移出视图"：只删链接本体，原图不动，并防止常驻视图重建它
 *
 * @param {string} p 文件路径
 * @returns {{removed:boolean, reason?:string, hid?:string[]}} hid = 标记了隐藏的视图 ID
 */
export function removeFromView(p) {
  if (!p || !fs.existsSync(p)) return { removed: false, reason: '文件不存在' };

  // .lnk / 符号链接 / nlink>1 的硬链接才允许删；nlink=1 是文件本体，工具不代删
  if (!isSafeLink(p)) {
    return { removed: false, reason: '这是唯一的文件本体（原图），为防误删请手动处理' };
  }

  try { fs.unlinkSync(p); } catch (err) { return { removed: false, reason: err.message }; }

  // 所属常驻视图标记隐藏，避免下次同步又建回来
  let hid = [];
  try { hid = hidePathInWatches(p); } catch { /* 没有常驻视图时无所谓 */ }

  // 哈希库同步出库，查重列表保持新鲜
  const store = loadStore();
  if (store.files[p]) { delete store.files[p]; saveStore(store); }

  return { removed: true, hid };
}
