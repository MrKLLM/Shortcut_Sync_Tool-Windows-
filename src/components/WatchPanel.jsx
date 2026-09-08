import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import DirPicker from './DirPicker.jsx';

/** 日志级别 → 显示样式 */
const LEVEL_CLASS = { info: '', ok: 'ok', warn: 'warn', err: 'err' };

/**
 * 把 ISO 时间格式化为 HH:MM:SS
 * @param {string|number} t 时间
 * @returns {string} 格式化结果
 */
function hhmmss(t) {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toTimeString().slice(0, 8);
}

/**
 * 常驻同步面板
 *
 * 与一次性生成的区别：视图建好后就一直活着，源目录新增/删除会自动反映到扁平目录。
 *
 * @param {Object} props
 * @param {Object} props.cfg 当前的一次性生成配置（用来一键建视图）
 * @param {(msg:string)=>void} props.notify 提示回调
 * @returns {JSX.Element}
 */
export default function WatchPanel({ cfg, notify }) {
  /** 视图列表 */
  const [watches, setWatches] = useState([]);
  /** 新建表单：视图名 */
  const [name, setName] = useState('');
  /** 新建表单：输出目录 */
  const [output, setOutput] = useState(cfg.output || '');
  /** 展开日志的视图 ID */
  const [openLog, setOpenLog] = useState(null);
  /** 日志内容 */
  const [log, setLog] = useState([]);
  /** 正在操作的视图 ID */
  const [busy, setBusy] = useState('');
  /** 目录选择器 */
  const [picker, setPicker] = useState({ open: false, initial: '' });
  /** 轮询句柄 */
  const timerRef = useRef(null);
  /** 是否暂停轮询（打开目录选择器时） */
  const pausedRef = useRef(false);

  /**
   * 拉取视图列表
   * @returns {Promise<void>}
   */
  const refresh = useCallback(async () => {
    try {
      const r = await api.watchList();
      setWatches(r.watches || []);
    } catch { /* 后端离线时静默 */ }
  }, []);

  // 每 3 秒刷新一次状态（运行中的视图会持续变化）
  useEffect(() => {
    refresh();
    timerRef.current = setInterval(() => {
      if (!pausedRef.current) refresh();
      if (openLog && !pausedRef.current) {
        api.watchLog(openLog).then((r) => setLog(r.log || [])).catch(() => {});
      }
    }, 3000);
    return () => clearInterval(timerRef.current);
  }, [refresh, openLog]);

  /**
   * 包装一个异步操作，统一处理忙标记与错误提示
   * @param {string} id 视图 ID（用于忙标记）
   * @param {()=>Promise<any>} fn 实际动作
   * @returns {Promise<void>}
   */
  const run = async (id, fn) => {
    setBusy(id);
    try {
      await fn();
      await refresh();
    } catch (e) {
      notify('操作失败：' + e.message);
    } finally {
      setBusy('');
    }
  };

  /** 新建视图 */
  const handleCreate = () => {
    if (!output) return notify('请选择输出目录');
    run('new', async () => {
      await api.watchCreate(name.trim() || '未命名视图', { ...cfg, output });
      setName('');
      notify('视图已创建，点「启动」开始常驻同步');
    });
  };

  /** 展开/收起某个视图的日志 */
  const toggleLog = async (id) => {
    if (openLog === id) { setOpenLog(null); setLog([]); return; }
    setOpenLog(id);
    try {
      const r = await api.watchLog(id);
      setLog(r.log || []);
    } catch { setLog([]); }
  };

  return (
    <div className="watch">
      {/* ---------- 新建 ---------- */}
      <section className="w-block">
        <label className="block-title">新建常驻视图 · New view</label>
        <div className="row inline">
          <span className="mini-label">视图名</span>
          <input className="input" placeholder="例如：鸣潮全图库" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="row">
          <input className="input" value={output} onChange={(e) => setOutput(e.target.value)} placeholder="输出目录（扁平视图所在）" />
          <button className="btn ghost" onClick={() => { pausedRef.current = true; setPicker({ open: true, initial: output }); }}><span>浏览</span></button>
        </div>
        <div className="row inline w-summary">
          <span>沿用当前配置：</span>
          <b>{(cfg.sources || []).length} 个源目录</b>
          <span>·</span>
          <b>{cfg.mode}</b>
          <span>·</span>
          <b>{cfg.naming}</b>
          <span>·</span>
          <b>{(cfg.extensions || []).map((e) => '.' + e).join(' ')}</b>
        </div>
        <button className="btn primary" data-magnetic onClick={handleCreate} disabled={busy === 'new'}>
          <span>+ 创建视图</span>
        </button>
      </section>

      {/* ---------- 列表 ---------- */}
      <section className="w-block">
        <label className="block-title">视图列表 · Views（{watches.length}）</label>
        {watches.length === 0 && <div className="hint">还没有常驻视图。上面填好名字和输出目录，点「创建视图」。</div>}

        <div className="w-list">
          {watches.map((w) => (
            <div className={`w-card ${w.running ? 'running' : ''}`} key={w.id}>
              <div className="w-head">
                <div className="w-title">
                  <span className={`w-dot ${w.running ? 'on' : ''} ${w.syncing ? 'blink' : ''}`} />
                  <b>{w.name}</b>
                  <span className="w-state">{w.running ? (w.syncing ? '同步中' : '监听中') : '已停止'}</span>
                </div>
                <div className="w-ops">
                  {w.running ? (
                    <button className="mini-btn" disabled={busy === w.id} onClick={() => run(w.id, () => api.watchStop(w.id))}><span>停止</span></button>
                  ) : (
                    <button className="mini-btn" disabled={busy === w.id} onClick={() => run(w.id, () => api.watchStart(w.id))}><span>启动</span></button>
                  )}
                  <button className="mini-btn" disabled={busy === w.id} onClick={() => run(w.id, () => api.watchSync(w.id))}><span>立即同步</span></button>
                  <button className="mini-btn" disabled={busy === w.id} onClick={() => run(w.id, () => api.watchSync(w.id, { rebuild: true, unhide: true }))}><span>重建</span></button>
                  <button className="mini-btn" onClick={() => toggleLog(w.id)}><span>{openLog === w.id ? '收起日志' : '日志'}</span></button>
                  <button className="mini-btn danger" disabled={busy === w.id} onClick={() => {
                    if (!window.confirm(`删除视图「${w.name}」？\n\n只解除监听，不删除原图和已生成的链接。`)) return;
                    run(w.id, () => api.watchDelete(w.id, false));
                  }}><span>删除</span></button>
                </div>
              </div>

              <div className="w-meta">
                <span>输出 <b>{w.output}</b></span>
                <span>来源 <b>{(w.sources || []).length} 个目录</b></span>
                <span>模式 <b>{w.mode}</b></span>
                <span>命名 <b>{w.naming}</b></span>
              </div>

              <div className="w-nums">
                <div><b>{w.count}</b><span>当前条目</span></div>
                <div><b>{w.created}</b><span>累计新增</span></div>
                <div><b>{w.removed}</b><span>累计摘除</span></div>
                <div><b>{w.hidden}</b><span>已隐藏</span></div>
                {w.orphaned > 0 && <div className="orphan"><b>{w.orphaned}</b><span>孤立待清理</span></div>}
                <div><b>{w.lastSync ? hhmmss(w.lastSync) : '—'}</b><span>上次同步</span></div>
              </div>

              {w.orphaned > 0 && (
                <div className="w-note">
                  <span>
                    有 {w.orphaned} 项的源图已被删除。
                    {w.mode === 'hardlink' || w.mode === 'copy'
                      ? '硬链接 / 复制模式下，扁平目录里这份已经是最后一份，所以自动保留了。'
                      : ''}
                    确认不要了再清理，清理后无法恢复。
                  </span>
                  <button className="mini-btn danger" disabled={busy === w.id} onClick={() => {
                    if (!window.confirm(`将永久删除 ${w.orphaned} 个孤立文件。\n\n它们的源图已经不在了，删掉就找不回来了。确定继续？`)) return;
                    run(w.id, () => api.watchPurge(w.id));
                  }}><span>清理孤立</span></button>
                </div>
              )}

              {w.hidden > 0 && w.running && (
                <div className="w-note">
                  有 {w.hidden} 项被你在扁平目录里手动删掉，已记为隐藏、不会自动重建。
                  <button className="mini-btn" onClick={() => run(w.id, () => api.watchSync(w.id, { unhide: true }))}><span>恢复它们</span></button>
                </div>
              )}

              {openLog === w.id && (
                <div className="w-log">
                  {log.length === 0 && <div className="hint">暂无日志（停止监听后日志会清空）</div>}
                  {log.slice().reverse().map((l, i) => (
                    <div className={`w-line ${LEVEL_CLASS[l.level] || ''}`} key={i}>
                      <i>{hhmmss(l.t)}</i>{l.msg}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <DirPicker
        open={picker.open}
        title="选择输出目录"
        initial={picker.initial}
        onSelect={(p) => { pausedRef.current = false; if (p) setOutput(p); setPicker({ ...picker, open: false }); }}
        onClose={() => { pausedRef.current = false; setPicker({ ...picker, open: false }); }}
      />
    </div>
  );
}
