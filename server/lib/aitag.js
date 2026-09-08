/**
 * aitag.js —— AI 自动打标（方向 E，零 npm 依赖）
 *
 * 流程：勾选目录 → 确保在图片索引里（imgidx.buildIndex，幂等）→ 逐张
 *   ① PowerShell 缩到 ≤640px JPEG（标签不需要原始分辨率，7K 图原图上传太浪费）
 *   ② 发给 OpenAI 兼容视觉接口（默认 Agnes agnes-2.5-flash，可在界面换）
 *   ③ 解析 JSON 回答 → 标签并入 imgidx 现有标签体系（dev:ino 键，改名不丢），
 *      一句话描述写 rec.cap，智能视图关键字搜索直接能搜到
 *
 * 本模块自己留一份「AI 打标记录」ai-tags.json（dev:ino → {t, cap, m, at}）：
 *   - 增量打标靠它跳过已处理的图；
 *   - 覆盖重打时靠它先摘掉上一轮的 AI 标签（手动打的标签不受影响）。
 *
 * Key 安全：apiKey 明文只存本机 server/data/ai.json；任何接口都不回传全文，只回尾号。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildIndex, setMeta, setCaption } from './imgidx.js';

const DATA_DIR = path.join(process.cwd(), 'server', 'data');
const CFG_FILE = path.join(DATA_DIR, 'ai.json');
const TAGS_FILE = path.join(DATA_DIR, 'ai-tags.json');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const PS_SCRIPT = path.join(process.cwd(), 'server', 'lib', 'thumb-ps.ps1');

/** 默认配置（OpenAI 兼容接口，Agnes 的 agnes-2.5-flash 支持图片输入） */
const DEFAULT_CFG = {
  baseUrl: 'https://apihub.agnes-ai.com/v1',
  apiKey: '',
  model: 'agnes-2.5-flash',
  concurrency: 2,
};

/** 能被 System.Drawing 解码缩图的格式（webp/avif 解不了，视频不适用，都跳过） */
const TAGGABLE = new Set(['jpg', 'jpeg', 'png', 'bmp', 'gif', 'tif', 'tiff']);

/** 单次请求超时 */
const TIMEOUT_MS = 60_000;

/** 打标状态（内存，前端轮询） */
const state = {
  tagging: false, done: 0, total: 0, tagged: 0, failed: 0,
  stop: false, lastError: null,
};

/* ============================================================
 * 配置与记录存取
 * ========================================================== */

/**
 * 读配置（缺省合并）
 * @returns {{baseUrl:string, apiKey:string, model:string, concurrency:number}} 配置
 */
function loadCfg() {
  try {
    const s = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    return { ...DEFAULT_CFG, ...s };
  } catch {
    return { ...DEFAULT_CFG };
  }
}

/**
 * 写配置
 * @param {Object} cfg 配置
 * @returns {void}
 */
function saveCfg(cfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

/**
 * 读 AI 打标记录
 * @returns {Object} dev:ino → {t,cap,m,at}
 */
function loadTags() {
  try {
    const s = JSON.parse(fs.readFileSync(TAGS_FILE, 'utf8'));
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

/**
 * 写 AI 打标记录
 * @param {Object} tags 记录
 * @returns {void}
 */
function saveTags(tags) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(TAGS_FILE, JSON.stringify(tags), 'utf8');
}

/**
 * 对外暴露的配置视图（key 只回尾号）
 * @returns {Object} 配置视图
 */
export function aiConfig() {
  const cfg = loadCfg();
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    concurrency: cfg.concurrency,
    configured: Boolean(cfg.apiKey),
    hasKey: Boolean(cfg.apiKey),
    keyTail: cfg.apiKey ? cfg.apiKey.slice(-4) : '',
  };
}

/**
 * 保存配置；apiKey 传空/缺省 = 保持原值（前端改模型不用重填 key）
 * @param {Object} partial 要更新的字段
 * @returns {Object} 保存后的配置视图（同 aiConfig）
 */
export function saveAiConfig(partial = {}) {
  const cfg = loadCfg();
  if (typeof partial.baseUrl === 'string' && partial.baseUrl.trim()) cfg.baseUrl = partial.baseUrl.trim();
  if (typeof partial.model === 'string' && partial.model.trim()) cfg.model = partial.model.trim();
  if (partial.concurrency != null) cfg.concurrency = Math.max(1, Math.min(4, Number(partial.concurrency) || 2));
  if (typeof partial.apiKey === 'string' && partial.apiKey.trim()) cfg.apiKey = partial.apiKey.trim();
  saveCfg(cfg);
  return aiConfig();
}

/**
 * 打标进度（给前端轮询）
 * @returns {Object} 进度与统计
 */
export function aiStats() {
  const cfg = loadCfg();
  const tags = loadTags();
  return {
    tagging: state.tagging,
    done: state.done,
    total: state.total,
    tagged: state.tagged,
    failed: state.failed,
    lastError: state.lastError,
    totalTagged: Object.keys(tags).length,
    configured: Boolean(cfg.apiKey),
    hasKey: Boolean(cfg.apiKey),
    keyTail: cfg.apiKey ? cfg.apiKey.slice(-4) : '',
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    concurrency: cfg.concurrency,
  };
}

/**
 * 请求停止（当前这张跑完后停下）
 * @returns {void}
 */
export function requestStop() {
  state.stop = true;
}

/* ============================================================
 * 打标主流程
 * ========================================================== */

/**
 * 启动一轮打标（后台执行，前端轮询 aiStats）
 * @param {string[]} dirs 目录列表
 * @param {Object} [opt] 选项
 * @param {boolean} [opt.overwrite=false] true=已打标的也重新打（先摘旧 AI 标签）
 * @returns {{started:boolean, reason?:string}}
 */
export function tagAsync(dirs, opt = {}) {
  const cfg = loadCfg();
  if (!cfg.apiKey) return { started: false, reason: '先在设置里填 API Key' };
  if (state.tagging) return { started: false, reason: '上一轮打标还没跑完' };
  const list = (dirs || []).filter((d) => d && fs.existsSync(d));
  if (!list.length) return { started: false, reason: '没有可打标的目录' };

  state.tagging = true;
  state.done = 0; state.total = 0; state.tagged = 0; state.failed = 0;
  state.stop = false; state.lastError = null;
  tagLoop(list, Boolean(opt.overwrite), cfg)
    .catch((e) => { state.lastError = e.message; })
    .finally(() => { state.tagging = false; });
  return { started: true };
}

/**
 * 收集待打标文件（顶层，与索引同口径；dev:ino 去重——源目录和扁平视图是同一批 inode）
 * @param {string[]} dirs 目录列表
 * @param {boolean} overwrite 是否覆盖已打标
 * @returns {Array<{p:string, n:string, key:string}>} 待打标队列
 */
function collect(dirs, overwrite) {
  const tags = loadTags();
  const seen = new Set();
  const queue = [];
  for (const dir of dirs) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot < 0 || !TAGGABLE.has(name.slice(dot + 1).toLowerCase())) continue;
      const full = path.join(dir, name);
      let s;
      // { bigint: true }：number 型 ino 超 2^53 会舍入撞键（与 imgidx 同款修复）
      try { s = fs.statSync(full, { bigint: true }); } catch { continue; }
      if (!s.isFile()) continue;
      const key = `${s.dev}:${s.ino}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!overwrite && tags[key]) continue;
      queue.push({ p: full, n: name, key });
    }
  }
  return queue;
}

/**
 * 打标主体
 * @param {string[]} dirs 目录列表
 * @param {boolean} overwrite 覆盖模式
 * @param {Object} cfg 配置
 * @returns {Promise<void>}
 */
async function tagLoop(dirs, overwrite, cfg) {
  // 确保待打标文件都在索引里（setMeta/setCaption 的前提）；幂等，未变化的秒回
  buildIndex(dirs);
  const tags = loadTags();
  const queue = collect(dirs, overwrite);
  state.total = queue.length;

  const n = Math.max(1, Math.min(4, cfg.concurrency || 2));
  const workers = [];
  for (let i = 0; i < n; i++) workers.push(workerLoop(queue, tags, cfg, overwrite));
  await Promise.all(workers);

  saveTags(tags);
  if (state.stop && state.done < state.total) state.lastError = state.lastError || '已手动停止';
}

/**
 * 单打标工人：从队列取活，直到队列空或请求停止
 * @param {Array<{p:string, n:string, key:string}>} queue 队列（共享，shift 取活）
 * @param {Object} tags AI 记录
 * @param {Object} cfg 配置
 * @param {boolean} overwrite 覆盖模式
 * @returns {Promise<void>}
 */
async function workerLoop(queue, tags, cfg, overwrite) {
  while (queue.length && !state.stop) {
    const item = queue.shift();
    try {
      await tagOne(item, tags, cfg, overwrite);
      state.tagged++;
    } catch (e) {
      state.failed++;
      state.lastError = `${item.n}：${e.message}`;
      if (e.fatal) { state.stop = true; return; }  // key 无效之类，继续跑只会全失败
    }
    state.done++;
  }
}

/**
 * 打标一张图：缩图 → 视觉接口 → 写标签与描述
 * @param {{p:string, n:string, key:string}} item 文件
 * @param {Object} tags AI 记录
 * @param {Object} cfg 配置
 * @param {boolean} overwrite 覆盖模式
 * @returns {Promise<void>}
 */
async function tagOne(item, tags, cfg, overwrite) {
  const dataUrl = await makeThumbDataUrl(item.p);
  const answer = await callVision(cfg, dataUrl, item.n);
  const parsed = parseAnswer(answer);

  // 覆盖模式：先摘掉上一轮的 AI 标签（手动打的标签不动）
  const old = tags[item.key];
  if (overwrite && old && Array.isArray(old.t) && old.t.length) {
    try { setMeta({ path: item.p, removeTags: old.t }); } catch { /* 接下来 setMeta 会给出真实错误 */ }
  }
  setMeta({ path: item.p, addTags: parsed.tags });
  if (parsed.cap) setCaption({ path: item.p, cap: parsed.cap });
  tags[item.key] = { t: parsed.tags, cap: parsed.cap, m: cfg.model, at: Date.now() };
  saveTags(tags);
}

/**
 * PowerShell 缩图 → JPEG data URL（≤640px，质量 80）
 * @param {string} src 原图路径
 * @returns {Promise<string>} data:image/jpeg;base64,…
 */
function makeThumbDataUrl(src) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const dst = path.join(TMP_DIR, `thumb-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`);
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT, '-Src', src, '-Dst', dst,
    ], { windowsHide: true });
    let out = '';
    let errText = '';
    ps.stdout.on('data', (b) => { out += b.toString('utf8'); });
    ps.stderr.on('data', (b) => { errText += b.toString('utf8'); });
    ps.on('error', (e) => reject(e));
    ps.on('close', (code) => {
      try {
        if (code === 0 && fs.existsSync(dst)) {
          const buf = fs.readFileSync(dst);
          resolve(`data:image/jpeg;base64,${buf.toString('base64')}`);
        } else {
          reject(new Error((out.trim() || errText.trim() || `缩图失败（exit ${code}）`).slice(0, 200)));
        }
      } finally {
        try { fs.unlinkSync(dst); } catch { /* 清理失败无所谓 */ }
      }
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 调 OpenAI 兼容视觉接口（401/403 视为致命错误直接停；429/5xx/超时重试）
 * @param {Object} cfg 配置
 * @param {string} dataUrl 缩图 data URL
 * @param {string} fileName 文件名（放进提示词，帮模型对齐角色名）
 * @returns {Promise<string>} 模型回答文本
 */
async function callVision(cfg, dataUrl, fileName) {
  const prompt = [
    '你是看图助手。识别图片的可见内容，只输出一个 JSON 对象（不要 markdown 代码块）：',
    '{"tags":["标签1","标签2"],"cap":"一句话描述"}',
    '要求：',
    '- tags：4~8 个简短中文标签，覆盖人物特征（发色/服饰）、场景、构图、风格画质（例：白发、泳装、海边、俯拍、高清）',
    `- 文件名（可能含角色名提示，仅供角色名参考；不确定就绝对不要猜角色名）：${fileName}`,
    '- cap：不超过 30 字，描述画面主体与场景',
    '- 不确定的猜测不要输出；不要输出英文标签',
  ].join('\n');
  const body = {
    model: cfg.model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    }],
    temperature: 0.3,
  };

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (state.stop) throw new Error('已停止');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      if (res.status === 401 || res.status === 403) {
        const e = new Error(`API Key 无效或无权限（${res.status}）`);
        e.fatal = true;
        throw e;
      }
      if (res.status === 429) {
        lastErr = new Error('触发限流（429）');
        await sleep(4000);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        lastErr = new Error(`HTTP ${res.status} ${text.slice(0, 120)}`);
        if (res.status >= 500) { await sleep(2000); continue; }
        throw lastErr;
      }
      const data = await res.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content : null;
      if (!content) throw new Error('响应里没有 choices[0].message.content');
      return content;
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e.name === 'AbortError' ? new Error('请求超时（60s）') : e;
      if (attempt < 2) { await sleep(1500); continue; }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('请求失败');
}

/**
 * 解析模型回答为 {tags, cap}；容忍 markdown 围栏与前后杂文本
 * @param {string} content 回答文本
 * @returns {{tags:string[], cap:string}} 解析结果
 */
function parseAnswer(content) {
  let text = String(content).trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  let obj = null;
  try {
    obj = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { obj = JSON.parse(m[0]); } catch { /* 放弃 */ } }
  }
  if (!obj || !Array.isArray(obj.tags)) throw new Error(`模型没按 JSON 格式回答：${String(content).slice(0, 80)}`);
  const tags = [...new Set(obj.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 8);
  if (!tags.length) throw new Error('模型返回了空标签');
  const cap = String(obj.cap || '').trim().slice(0, 120);
  return { tags, cap };
}
