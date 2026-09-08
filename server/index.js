/**
 * server/index.js —— 扁平化看图工具的本地后端（零第三方依赖）
 *
 * 职责：
 *   1. 提供 REST API 给 React 前端（扫描 / 生成 / 撤销 / 目录浏览 / 配置持久化）
 *   2. 生产模式下静态托管 vite 构建产物（dist 目录）
 *   3. 生成任务以「作业（job）」形式异步执行，前端轮询进度
 *
 * 端口：默认 8787，可用环境变量 PORT 覆盖。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  browse,
  scanSources,
  planNames,
  createLinks,
  listManifests,
  undoManifest,
  clearShortcuts,
  openInExplorer,
} from './lib/fsutils.js';
import {
  listWatches,
  createWatch,
  deleteWatch,
  startWatch,
  stopWatch,
  syncWatch,
  setEnabled,
  getLog,
  purgeOrphans,
  bootWatches,
} from './lib/watcher.js';
import { hashStats, buildHashIndexAsync, findDupes, removeFromView } from './lib/phash.js';
import { indexStats, buildIndex, queryIndex, setMeta } from './lib/imgidx.js';
import { aiConfig, saveAiConfig, aiStats, tagAsync, requestStop } from './lib/aitag.js';
import { thumbStats, buildThumbsAsync, ensureThumb, isThumbable } from './lib/thumbs.js';
import { getMetaByPath } from './lib/imgidx.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CONFIG_FILE = path.join(ROOT, 'server', 'data', 'config.json');
const PORT = Number(process.env.PORT) || 8787;

/** 内存中的作业表：jobId → 进度信息 */
const jobs = new Map();

/** 看图器支持的扩展名 → MIME */
const FILE_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm',
};
/** 看图器列目录时认哪些扩展名 */
const VIEW_EXTS = new Set(Object.keys(FILE_MIME).map((e) => e.slice(1)));

/* ============================================================
 * 工具函数
 * ========================================================== */

/**
 * 读取请求体并解析为 JSON
 * @param {import('node:http').IncomingMessage} req 请求对象
 * @returns {Promise<Object>}
 */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 5e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

/**
 * 发送 JSON 响应
 * @param {import('node:http').ServerResponse} res 响应对象
 * @param {number} code HTTP 状态码
 * @param {Object} data 响应数据
 * @returns {void}
 */
function sendJson(res, code, data) {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(buf);
}

/** 静态资源 MIME 类型映射表 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * 静态文件托管（生产模式：dist 目录；找不到时回退 index.html 以支持前端路由）
 * @param {import('node:http').IncomingMessage} req 请求对象
 * @param {import('node:http').ServerResponse} res 响应对象
 * @param {string} urlPath 请求路径
 * @returns {void}
 */
function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  let file = path.join(DIST, path.normalize(rel).replace(/^(\.\.[\/\\])+/, ''));
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h3>前端尚未构建</h3><p>请先在项目根目录执行 <code>npm run build</code>，或用 <code>npm run dev</code> 启动开发服务器。</p>');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

/* ============================================================
 * 路由
 * ========================================================== */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  // 允许本地前端跨域（vite dev 模式下端口不同）
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  try {
    /* ---------- 环境与健康检查 ---------- */
    if (p === '/api/ping') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString(), pid: process.pid });
    }

    /* ---------- 目录浏览（前端目录选择器） ---------- */
    if (p === '/api/browse') {
      const dir = url.searchParams.get('path') || '';
      return sendJson(res, 200, browse(dir));
    }

    /* ---------- 扫描预览（不写盘） ---------- */
    if (p === '/api/scan' && req.method === 'POST') {
      const cfg = await readJson(req);
      const { items, stats } = scanSources(cfg);
      const planned = planNames(items, { naming: cfg.naming, separator: cfg.separator, mode: cfg.mode });

      // 统计目标目录里已存在的同名条目数量（用于提示「将跳过 N 个」）
      let existCount = 0;
      if (cfg.output && fs.existsSync(cfg.output)) {
        const existing = new Set(fs.readdirSync(cfg.output).map((n) => n.toLowerCase()));
        existCount = planned.filter((i) => existing.has(i.targetName.toLowerCase())).length;
      }

      return sendJson(res, 200, {
        ok: true,
        stats,
        conflict: planned.filter((i) => i.conflict).length,
        existCount,
        preview: planned.slice(0, 300).map((i) => ({
          name: i.name,
          dir: i.group || i.dir,
          size: i.size,
          ext: i.ext,
          targetName: i.targetName,
          conflict: i.conflict,
        })),
      });
    }

    /* ---------- 启动生成作业 ---------- */
    if (p === '/api/create' && req.method === 'POST') {
      const cfg = await readJson(req);
      const jobId = `j-${Date.now()}`;
      jobs.set(jobId, { status: 'running', done: 0, total: 0, last: '', result: null, error: null });

      // 异步执行，前端通过 /api/job/:id 轮询
      (async () => {
        try {
          const result = await createLinks(cfg, (done, total, last) => {
            const j = jobs.get(jobId);
            if (j) { j.done = done; j.total = total; j.last = last || j.last; }
          });
          const j = jobs.get(jobId);
          if (j) { j.status = 'done'; j.result = result; }
        } catch (err) {
          const j = jobs.get(jobId);
          if (j) { j.status = 'error'; j.error = err.message; }
        }
      })();

      return sendJson(res, 200, { ok: true, jobId });
    }

    /* ---------- 查询作业进度 ---------- */
    if (p.startsWith('/api/job/')) {
      const id = p.slice('/api/job/'.length);
      const j = jobs.get(id);
      if (!j) return sendJson(res, 404, { ok: false, error: '作业不存在' });
      return sendJson(res, 200, { ok: true, ...j });
    }

    /* ---------- 历史清单 ---------- */
    if (p === '/api/manifests') {
      return sendJson(res, 200, { ok: true, manifests: listManifests() });
    }

    /* ---------- 撤销一次生成 ---------- */
    if (p === '/api/undo' && req.method === 'POST') {
      const { manifestId } = await readJson(req);
      const r = undoManifest(manifestId);
      return sendJson(res, 200, { ok: true, ...r });
    }

    /* ---------- 清空输出目录中的快捷方式 ---------- */
    if (p === '/api/clear' && req.method === 'POST') {
      const { output } = await readJson(req);
      const r = clearShortcuts(output);
      return sendJson(res, 200, { ok: true, ...r });
    }

    /* ---------- 在资源管理器中打开（可带 select 定位到文件） ---------- */
    if (p === '/api/open' && req.method === 'POST') {
      const { path: target, select } = await readJson(req);
      openInExplorer(target, !!select);
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- 查重：哈希库状态 ---------- */
    if (p === '/api/hash/stats') {
      return sendJson(res, 200, { ok: true, ...hashStats() });
    }
    if (p === '/api/hash/build' && req.method === 'POST') {
      const { dirs } = await readJson(req);
      const r = buildHashIndexAsync(dirs);
      if (!r.started) return sendJson(res, 409, { ok: false, error: r.reason });
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/hash/dupes' && req.method === 'POST') {
      const { threshold, dirs } = await readJson(req);
      return sendJson(res, 200, { ok: true, ...findDupes({ threshold, dirs }) });
    }
    if (p === '/api/hash/remove' && req.method === 'POST') {
      const { path: target } = await readJson(req);
      return sendJson(res, 200, { ok: true, ...removeFromView(target) });
    }

    /* ---------- AI 打标（方向 E） ---------- */
    if (p === '/api/ai/config' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, { ok: true, ...saveAiConfig(body) });
    }
    if (p === '/api/ai/config') {
      return sendJson(res, 200, { ok: true, ...aiConfig() });
    }
    if (p === '/api/ai/stats') {
      return sendJson(res, 200, { ok: true, ...aiStats() });
    }
    if (p === '/api/ai/tag' && req.method === 'POST') {
      const { dirs, overwrite } = await readJson(req);
      const r = tagAsync(dirs, { overwrite });
      if (!r.started) return sendJson(res, 409, { ok: false, error: r.reason });
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/ai/stop' && req.method === 'POST') {
      requestStop();
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- 常驻同步（Watch 模式） ---------- */
    if (p === '/api/watch/list') {
      return sendJson(res, 200, { ok: true, watches: listWatches() });
    }
    if (p === '/api/watch/create' && req.method === 'POST') {
      const { name, cfg } = await readJson(req);
      const w = await createWatch({ name, cfg });
      return sendJson(res, 200, { ok: true, watch: w });
    }
    if (p === '/api/watch/start' && req.method === 'POST') {
      const { id } = await readJson(req);
      await startWatch(id);
      setEnabled(id, true);
      return sendJson(res, 200, { ok: true, watches: listWatches() });
    }
    if (p === '/api/watch/stop' && req.method === 'POST') {
      const { id } = await readJson(req);
      stopWatch(id);
      setEnabled(id, false);
      return sendJson(res, 200, { ok: true, watches: listWatches() });
    }
    if (p === '/api/watch/sync' && req.method === 'POST') {
      const { id, rebuild, unhide } = await readJson(req);
      const s = await syncWatch(id, { rebuild, unhide, reason: rebuild ? '重建' : '手动同步' });
      return sendJson(res, 200, { ok: true, ...s, watches: listWatches() });
    }
    if (p === '/api/watch/purge' && req.method === 'POST') {
      const { id } = await readJson(req);
      const r = purgeOrphans(id);
      return sendJson(res, 200, { ok: true, ...r, watches: listWatches() });
    }
    if (p === '/api/watch/delete' && req.method === 'POST') {
      const { id, removeLinks } = await readJson(req);
      const r = deleteWatch(id, { removeLinks });
      return sendJson(res, 200, { ok: true, ...r, watches: listWatches() });
    }
    if (p === '/api/watch/log') {
      const id = url.searchParams.get('id') || '';
      return sendJson(res, 200, { ok: true, log: getLog(id) });
    }

    /* ---------- 看图器：列出目录里的图片/视频（顶层，不递归） ---------- */
    if (p === '/api/images') {
      const dir = url.searchParams.get('dir') || '';
      if (!dir || !fs.existsSync(dir)) return sendJson(res, 400, { ok: false, error: '目录不存在' });
      let st;
      try { st = fs.statSync(dir); } catch { return sendJson(res, 400, { ok: false, error: '目录不可读' }); }
      if (!st.isDirectory()) return sendJson(res, 400, { ok: false, error: '这不是一个目录' });

      const images = [];
      for (const name of fs.readdirSync(dir)) {
        const dot = name.lastIndexOf('.');
        if (dot < 0) continue;
        const ext = name.slice(dot + 1).toLowerCase();
        if (!VIEW_EXTS.has(ext)) continue;
        const full = path.join(dir, name);
        let s;
        try { s = fs.statSync(full); } catch { continue; }
        if (!s.isFile()) continue;
        // 带上索引里的宽高（前端用它预排瀑布流，图片未加载也零跳动）与视频标记
        const meta = getMetaByPath(full);
        images.push({
          name, size: s.size, mtime: s.mtimeMs,
          w: meta ? meta.w : null, h: meta ? meta.h : null,
          video: ext === 'mp4' || ext === 'webm',
        });
      }
      return sendJson(res, 200, { ok: true, total: images.length, images });
    }

    /* ---------- 缩略图：状态 / 后台建库 / 按需取一张 ---------- */
    if (p === '/api/thumb/stats') {
      return sendJson(res, 200, { ok: true, ...thumbStats() });
    }
    if (p === '/api/thumb/build' && req.method === 'POST') {
      const { dirs } = await readJson(req);
      const r = buildThumbsAsync(dirs);
      if (!r.started) return sendJson(res, 409, { ok: false, error: r.reason });
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/thumb') {
      const fp = url.searchParams.get('path') || '';
      if (!fp || !fs.existsSync(fp)) { res.writeHead(404); res.end('Not Found'); return; }
      let tp = null;
      try { tp = await ensureThumb(fp); } catch { tp = null; }
      if (!tp || !fs.existsSync(tp)) { res.writeHead(404); res.end('Not Found'); return; }
      const ts = fs.statSync(tp);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': ts.size,
        // 键是 dev:ino，内容不变；源图重存后由后端按 mtime 重新生成，浏览器缓存一天无妨
        'Cache-Control': 'private, max-age=86400',
      });
      fs.createReadStream(tp).pipe(res);
      return;
    }

    /* ---------- 看图器：按路径/目录+文件名返回文件内容（支持 Range，视频拖进度条用） ---------- */
    if (p === '/api/file') {
      let fp = url.searchParams.get('path') || '';
      const dir = url.searchParams.get('dir') || '';
      const name = url.searchParams.get('name') || '';
      if (!fp && dir && name) fp = path.join(dir, name);
      if (!fp || fp.endsWith(path.sep) || !fs.existsSync(fp)) { res.writeHead(404); res.end('Not Found'); return; }
      let s;
      try { s = fs.statSync(fp); } catch { res.writeHead(404); res.end('Not Found'); return; }
      if (!s.isFile()) { res.writeHead(404); res.end('Not Found'); return; }

      const type = FILE_MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
        const start = m[1] ? parseInt(m[1], 10) : 0;
        let end = m[2] ? parseInt(m[2], 10) : s.size - 1;
        if (start >= s.size) { res.writeHead(416); res.end(); return; }
        end = Math.min(end, s.size - 1);
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Range': `bytes ${start}-${end}/${s.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
        });
        fs.createReadStream(fp, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': s.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      fs.createReadStream(fp).pipe(res);
      return;
    }

    /* ---------- 智能视图：索引统计 ---------- */
    if (p === '/api/index/stats') {
      return sendJson(res, 200, { ok: true, ...indexStats() });
    }

    /* ---------- 智能视图：建立 / 更新索引（同步执行，886 张约 1~3s） ---------- */
    if (p === '/api/index/build' && req.method === 'POST') {
      const { dirs } = await readJson(req);
      if (!Array.isArray(dirs) || !dirs.length) return sendJson(res, 400, { ok: false, error: '未指定要索引的目录' });
      return sendJson(res, 200, { ok: true, ...buildIndex(dirs) });
    }

    /* ---------- 智能视图：规则查询 ---------- */
    if (p === '/api/query' && req.method === 'POST') {
      const rules = await readJson(req);
      return sendJson(res, 200, { ok: true, ...queryIndex(rules) });
    }

    /* ---------- 智能视图：写标签 / 评分 ---------- */
    if (p === '/api/meta' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const r = setMeta(body);
        return sendJson(res, 200, r);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    /* ---------- 打开项目 README ---------- */
    if (p === '/api/readme' && req.method === 'POST') {
      openInExplorer(path.join(ROOT, 'README.md'));
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- 配置持久化 ---------- */
    if (p === '/api/config' && req.method === 'GET') {
      if (!fs.existsSync(CONFIG_FILE)) return sendJson(res, 200, { ok: true, config: null });
      return sendJson(res, 200, { ok: true, config: JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) });
    }
    if (p === '/api/config' && req.method === 'POST') {
      const cfg = await readJson(req);
      fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- 静态资源 ---------- */
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);

    return sendJson(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\n  扁平化看图工具已启动`);
  console.log(`  本地访问： http://localhost:${PORT}\n`);
  // 自动拉起上次处于运行状态的常驻视图
  bootWatches().catch((e) => console.error('[watch] 启动失败：', e.message));
});
