/**
 * api.js —— 前端与本地后端的通信封装
 * 所有请求都走同源 /api 前缀（开发环境由 vite 代理到 8787，生产由 Node 服务直接提供）
 */

/**
 * 统一的 JSON 请求方法
 * @param {string} url 请求路径
 * @param {Object} [options] fetch 选项
 * @param {string} [options.method] 请求方法，默认 GET
 * @param {Object} [options.body] 请求体（会被序列化为 JSON）
 * @returns {Promise<Object>} 服务端返回的 JSON
 */
async function request(url, options = {}) {
  const { method = 'GET', body } = options;
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || '请求失败');
  return data;
}

export const api = {
  /** 健康检查：确认后端是否在线 */
  ping: () => request('/api/ping'),

  /** 浏览目录（传空 path 返回盘符列表） */
  browse: (p) => request(`/api/browse?path=${encodeURIComponent(p || '')}`),

  /** 扫描预览（不写盘） */
  scan: (cfg) => request('/api/scan', { method: 'POST', body: cfg }),

  /** 启动生成作业，返回 jobId */
  create: (cfg) => request('/api/create', { method: 'POST', body: cfg }),

  /** 查询作业进度 */
  job: (id) => request(`/api/job/${id}`),

  /** 历史生成清单 */
  manifests: () => request('/api/manifests'),

  /** 撤销某次生成 */
  undo: (manifestId) => request('/api/undo', { method: 'POST', body: { manifestId } }),

  /** 清空输出目录中的 .lnk */
  clear: (output) => request('/api/clear', { method: 'POST', body: { output } }),

  /** 在资源管理器中打开目录；select=true 时打开所在文件夹并选中该文件 */
  open: (target, select = false) => request('/api/open', { method: 'POST', body: { path: target, select } }),

  /** 查重：哈希库状态（前端轮询建库进度） */
  hashStats: () => request('/api/hash/stats'),

  /** 查重：启动建库（后台执行） */
  hashBuild: (dirs) => request('/api/hash/build', { method: 'POST', body: { dirs } }),

  /** 查重：按汉明距离阈值找相似组 */
  hashDupes: (threshold, dirs) => request('/api/hash/dupes', { method: 'POST', body: { threshold, dirs } }),

  /** 查重：移出视图（只删链接，原图不动，常驻视图不再重建） */
  hashRemove: (target) => request('/api/hash/remove', { method: 'POST', body: { path: target } }),

  /** 打开项目 README（用系统默认编辑器/浏览器） */
  readme: () => request('/api/readme', { method: 'POST' }),

  /** 常驻同步：视图列表 */
  watchList: () => request('/api/watch/list'),

  /** 常驻同步：用当前配置新建视图 */
  watchCreate: (name, cfg) => request('/api/watch/create', { method: 'POST', body: { name, cfg } }),

  /** 常驻同步：启动监听 */
  watchStart: (id) => request('/api/watch/start', { method: 'POST', body: { id } }),

  /** 常驻同步：停止监听 */
  watchStop: (id) => request('/api/watch/stop', { method: 'POST', body: { id } }),

  /** 常驻同步：立即同步（rebuild=全量重建，unhide=恢复隐藏项） */
  watchSync: (id, opt = {}) => request('/api/watch/sync', { method: 'POST', body: { id, ...opt } }),

  /** 常驻同步：清理孤立条目（源已消失但扁平目录里还在） */
  watchPurge: (id) => request('/api/watch/purge', { method: 'POST', body: { id } }),

  /** 常驻同步：删除视图 */
  watchDelete: (id, removeLinks) => request('/api/watch/delete', { method: 'POST', body: { id, removeLinks } }),

  /** 常驻同步：运行日志 */
  watchLog: (id) => request(`/api/watch/log?id=${encodeURIComponent(id)}`),

  /** 看图器：列出目录里的图片/视频（顶层，带宽高与视频标记） */
  listImages: (dir) => request(`/api/images?dir=${encodeURIComponent(dir || '')}`),

  /* ---------- 缩略图 ---------- */

  /**
   * 目录 + 文件名 → 完整路径（容忍目录尾部的分隔符，用户手输 D:\dir\ 也不出双斜杠）
   * @param {string} dir 目录
   * @param {string} name 文件名
   * @returns {string} 完整路径
   */
  joinName: (dir, name) => {
    const d = String(dir || '').replace(/[\\/]+$/, '');
    return d ? `${d}\\${name || ''}` : String(name || '');
  },

  /**
   * 缩略图：拼出访问地址（不是请求，直接给 img src 用；缺失时后端 404，前端回退原图）
   * @param {string} p 文件完整路径
   * @returns {string} URL
   */
  thumbUrl: (p) => `/api/thumb?path=${encodeURIComponent(p || '')}`,

  /** 缩略图：状态（building/done/total/cached） */
  thumbStats: () => request('/api/thumb/stats'),

  /** 缩略图：后台建库（幂等，新鲜的自动跳过） */
  thumbBuild: (dirs) => request('/api/thumb/build', { method: 'POST', body: { dirs } }),

  /**
   * 看图器：拼出单个文件的访问地址（不是请求，直接给 img src 用）
   * @param {string} dir 目录
   * @param {string} name 文件名
   * @returns {string} URL
   */
  fileUrl: (dir, name) => `/api/file?dir=${encodeURIComponent(dir || '')}&name=${encodeURIComponent(name || '')}`,

  /** 智能视图：索引统计 */
  indexStats: () => request('/api/index/stats'),

  /** 智能视图：建立 / 更新索引 */
  indexBuild: (dirs) => request('/api/index/build', { method: 'POST', body: { dirs } }),

  /** 智能视图：规则查询 */
  query: (rules) => request('/api/query', { method: 'POST', body: rules }),

  /** 智能视图：写标签 / 评分 */
  setMeta: (payload) => request('/api/meta', { method: 'POST', body: payload }),

  /** AI 打标：读配置（key 只回尾号，不回全文） */
  aiConfig: () => request('/api/ai/config'),

  /** AI 打标：保存配置（apiKey 留空 = 保持原值） */
  aiSaveConfig: (cfg) => request('/api/ai/config', { method: 'POST', body: cfg }),

  /** AI 打标：进度状态（前端轮询） */
  aiStats: () => request('/api/ai/stats'),

  /** AI 打标：启动（dirs 复用索引区的目录勾选） */
  aiTag: (dirs, overwrite) => request('/api/ai/tag', { method: 'POST', body: { dirs, overwrite } }),

  /** AI 打标：停止（当前这张跑完即停） */
  aiStop: () => request('/api/ai/stop', { method: 'POST' }),

  /** 读取持久化配置 */
  getConfig: () => request('/api/config'),

  /** 保存持久化配置 */
  saveConfig: (cfg) => request('/api/config', { method: 'POST', body: cfg }),
};

/**
 * 把字节数格式化为可读体积
 * @param {number} bytes 字节数
 * @returns {string} 例如 "128.4 MB"
 */
export function formatSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
