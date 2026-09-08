/**
 * thumbs.js —— 缩略图服务（零 npm 依赖）
 *
 * 为什么必须有：看图器/智能视图/查重的网格以前直接 <img> 原图，
 * 库里一半是 4K~7K 图（单张 2~5MB），浏览器边滚动边解码 → 全页卡顿、
 * 瀑布流看起来像一直在加载。缩略图（≤480px JPEG）解码开销是原图的百分之一量级。
 *
 * 存储：server/data/thumbs/<dev>-<ino>.jpg —— 与图片索引同键（NTFS 文件标识）：
 *   改名不失效、硬链接的扁平条目和源图共享同一张缩略图。
 * 新鲜度：thumb.mtime >= src.mtime 即复用，源图重存过才重做。
 *
 * 生成：PowerShell + System.Drawing 批量解码（100 张一批、批间新进程，
 * 防大图撑爆 PS——查重建库验证过的同款方案）。后台批量 + 按需单张兜底。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const PS_SCRIPT = path.join(process.cwd(), 'server', 'lib', 'thumb-batch-ps.ps1');

/** 单个 PowerShell 进程处理的图片数上限（4K 解码内存问题，同 phash 的教训） */
const BATCH = 100;

/** System.Drawing 能解的格式；webp/avif 解不了（接口会 404，前端回退原图） */
const THUMBABLE = new Set(['jpg', 'jpeg', 'png', 'bmp', 'gif', 'tif', 'tiff']);

/** 按需单张生成的并发上限（防止滚动时瞬间炸出几十个 PS 进程） */
const ONDEMAND_SLOTS = 2;

const state = {
  building: false,
  done: 0,
  total: 0,
  lastError: null,
};

/* ============================================================
 * 基础
 * ========================================================== */

/**
 * 由 stat 结果生成缩略图键（与 imgidx 的 dev:ino 同源，格式改为文件名安全）
 *
 * stat 必须用 { bigint: true }：这台机器的 NTFS file ID 已达 1.8e16，
 * 超过 2^53 的 number 会舍入，两个不同文件可能舍成同一个 key → 缩略图互相覆盖
 * （thumbs-e2e 实测撞过一次：3 张图只落 2 个 jpg）。BigInt 模板字符串化是精确的。
 *
 * @param {fs.BigIntStats} s stat 结果（bigint 版）
 * @returns {string} 键
 */
const keyOf = (s) => `${s.dev}-${s.ino}`;

/**
 * 某文件是否可以生成缩略图（按扩展名）
 * @param {string} name 文件名
 * @returns {boolean} 是否可缩
 */
export function isThumbable(name) {
  const dot = name.lastIndexOf('.');
  return dot >= 0 && THUMBABLE.has(name.slice(dot + 1).toLowerCase());
}

/**
 * 缩略图落盘路径
 * @param {string} key 文件键
 * @returns {string} 路径
 */
function thumbPathOf(key) {
  return path.join(THUMB_DIR, `${key}.jpg`);
}

/**
 * 缩略图统计（前端轮询进度）
 * @returns {{building:boolean, done:number, total:number, cached:number, lastError:string|null}}
 */
export function thumbStats() {
  let cached = 0;
  try { cached = fs.readdirSync(THUMB_DIR).filter((f) => f.endsWith('.jpg')).length; } catch { /* 目录还没建 */ }
  return { ...state, cached };
}

/* ============================================================
 * 批量建库
 * ========================================================== */

/**
 * 启动后台批量建缩略图（幂等：新鲜的直接跳过，几乎零开销可反复调）
 * @param {string[]} dirs 目录列表（顶层，与看图器同口径）
 * @returns {{started:boolean, reason?:string}}
 */
export function buildThumbsAsync(dirs) {
  if (building()) return { started: false, reason: '上一轮建缩略图还没跑完' };
  const list = (dirs || []).filter((d) => d && fs.existsSync(d));
  if (!list.length) return { started: false, reason: '没有可处理的目录' };
  state.building = true;
  state.done = 0; state.total = 0; state.lastError = null;
  buildThumbs(list)
    .catch((e) => { state.lastError = e.message; })
    .finally(() => { state.building = false; });
  return { started: true };
}

/** 是否正在建（含单张兜底占位） */
function building() {
  return state.building;
}

/**
 * 收集需要（重新）生成的缩略图
 * @param {string[]} dirs 目录列表
 * @returns {Array<{i:number, src:string, dst:string, key:string}>} 待生成队列
 */
function collect(dirs) {
  fs.mkdirSync(THUMB_DIR, { recursive: true });
  const queue = [];
  for (const dir of dirs) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!isThumbable(name)) continue;
      const full = path.join(dir, name);
      let s;
      try { s = fs.statSync(full, { bigint: true }); } catch { continue; }
      if (!s.isFile()) continue;
      const key = keyOf(s);
      const dst = thumbPathOf(key);
      if (fs.existsSync(dst)) {
        let tm = 0;
        try { tm = fs.statSync(dst).mtimeMs; } catch { /* 当作不存在，重做 */ }
        if (tm >= Number(s.mtimeMs)) continue;   // 新鲜，复用
      }
      queue.push({ i: 0, src: full, dst, key });
    }
  }
  queue.forEach((q, i) => { q.i = i; });
  return queue;
}

/**
 * 建库主体：分批喂 PowerShell，缺谁补谁（最多补一轮）
 * @param {string[]} dirs 目录列表
 * @returns {Promise<{generated:number, failed:number, ms:number}>}
 */
async function buildThumbs(dirs) {
  const t0 = Date.now();
  const queue = collect(dirs);
  state.total = queue.length;
  state.done = 0;
  let failed = 0;

  for (let off = 0; off < queue.length; off += BATCH) {
    if (state.lastError && state.lastError.startsWith('已停止')) break;
    const chunk = queue.slice(off, off + BATCH);
    let results = await runPsBatch(chunk);
    const got = new Set(results.map((x) => x.i));
    const missing = chunk.filter((c) => !got.has(c.i));
    if (missing.length) results = results.concat(await runPsBatch(missing));

    for (const r of results) {
      if (r.ok) state.done++;
      else {
        failed++;
        if (!state.lastError) state.lastError = r.e;
      }
    }
  }

  return { generated: state.done, failed, ms: Date.now() - t0 };
}

/**
 * 跑一个 PowerShell 批次（与 phash 同款流式行协议：R i / E i msg / DONE）
 * @param {Array<{i:number, src:string, dst:string, key:string}>} chunk 本批任务
 * @returns {Promise<Array<{i:number, ok:boolean, e?:string}>>} 结果
 */
function runPsBatch(chunk) {
  return new Promise((resolve) => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const listFile = path.join(TMP_DIR, `thumb-list-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`);
    fs.writeFileSync(listFile, JSON.stringify(chunk), 'utf8');

    const results = [];
    let buffer = '';
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT, '-ListJson', listFile,
    ], { windowsHide: true });

    /**
     * 处理一行输出
     * @param {string} line 单行
     * @returns {void}
     */
    const handleLine = (line) => {
      const t = line.trim();
      if (t.startsWith('R ')) {
        results.push({ i: Number(t.slice(2)), ok: true });
      } else if (t.startsWith('E ')) {
        const sp = t.indexOf(' ', 2);
        results.push({ i: Number(t.slice(2, sp)), ok: false, e: t.slice(sp + 1) });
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
      try { fs.unlinkSync(listFile); } catch { /* 清理失败无所谓 */ }
      resolve(results);
    });
    ps.on('error', (err) => {
      state.lastError = err.message;
      resolve([]);
    });
  });
}

/* ============================================================
 * 按需单张兜底（滚动到还没建好的图时现场补一张）
 * ========================================================== */

/** 当前在跑的单张任务数 */
let activeOnDemand = 0;
/** 等待空位的排队回调 */
const slotWaiters = [];

/**
 * 占一个单张并发名额（超出的排队）
 * @returns {Promise<void>}
 */
async function acquireSlot() {
  if (activeOnDemand < ONDEMAND_SLOTS) {
    activeOnDemand++;
    return;
  }
  await new Promise((r) => slotWaiters.push(r));
  activeOnDemand++;
}

/**
 * 释放名额并唤醒排队者
 * @returns {void}
 */
function releaseSlot() {
  activeOnDemand--;
  const next = slotWaiters.shift();
  if (next) next();
}

/**
 * 确保某文件的缩略图存在（新鲜即返回；缺失/过期就现场生成一张）
 * @param {string} file 源图路径
 * @returns {Promise<string|null>} 缩略图路径；不可缩图/生成失败返回 null
 */
export async function ensureThumb(file) {
  if (!file || !isThumbable(file)) return null;
  let s;
  try { s = fs.statSync(file, { bigint: true }); } catch { return null; }
  if (!s.isFile()) return null;

  const key = keyOf(s);
  const dst = thumbPathOf(key);
  if (fs.existsSync(dst)) {
    let tm = 0;
    try { tm = fs.statSync(dst).mtimeMs; } catch { /* 重做 */ }
    if (tm >= Number(s.mtimeMs)) return dst;
  }

  // 批量建库进行中就不抢活（前端会对 404 回退原图，建完自然换上）
  if (state.building) return null;

  await acquireSlot();
  try {
    const item = { i: 0, src: file, dst, key };
    const [r] = await runPsBatch([item]);
    return r && r.ok ? dst : null;
  } finally {
    releaseSlot();
  }
}
