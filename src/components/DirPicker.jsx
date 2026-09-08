import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * DirPicker —— 目录选择弹窗
 *
 * 浏览器无法直接选择本地目录，所以由后端提供目录枚举能力，
 * 前端做成一个简易文件树：盘符 → 逐级进入 → 选中。
 *
 * @param {Object} props
 * @param {boolean} props.open     是否显示
 * @param {string}  props.title    弹窗标题
 * @param {string}  props.initial  初始路径
 * @param {(path:string)=>void} props.onSelect 选中目录回调
 * @param {()=>void} props.onClose 关闭回调
 */
export default function DirPicker({ open, title, initial, onSelect, onClose }) {
  /** 当前浏览路径 */
  const [cur, setCur] = useState(initial || '');
  /** 当前路径下的一级条目 */
  const [entries, setEntries] = useState([]);
  /** 上级目录路径 */
  const [parent, setParent] = useState(null);
  /** 是否正在加载 */
  const [loading, setLoading] = useState(false);
  /** 错误信息 */
  const [error, setError] = useState('');
  /** 新建文件夹的输入值 */
  const [newName, setNewName] = useState('');

  /**
   * 加载指定路径的目录内容
   * @param {string} p 目录路径（空串表示盘符列表）
   * @returns {Promise<void>}
   */
  const load = useCallback(async (p) => {
    setLoading(true);
    setError('');
    try {
      const r = await api.browse(p);
      if (!r.ok) { setError(r.error || '无法读取该目录'); setEntries([]); }
      else { setEntries(r.entries); setParent(r.parent); setCur(r.path); }
    } catch (e) {
      setError(e.message);
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // 弹窗每次打开时，从初始路径开始浏览
  useEffect(() => {
    if (open) load(initial || '');
  }, [open, initial, load]);

  if (!open) return null;

  /** 面包屑分段（按 \ 拆分） */
  const crumbs = cur ? cur.split('\\').filter(Boolean) : [];

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{title || '选择目录'}</span>
          <button className="icon-btn" onClick={onClose} title="关闭">✕</button>
        </div>

        {/* 面包屑导航 */}
        <div className="crumbs">
          <button className="crumb" onClick={() => load('')}>此电脑</button>
          {crumbs.map((c, i) => (
            <span key={i}>
              <span className="crumb-sep">›</span>
              <button className="crumb" onClick={() => load(crumbs.slice(0, i + 1).join('\\') + (i === 0 ? '\\' : '\\'))}>
                {c}
              </button>
            </span>
          ))}
        </div>

        {/* 目录列表 */}
        <div className="dir-list">
          {loading && <div className="hint">加载中…</div>}
          {error && <div className="hint error">{error}</div>}
          {!loading && !error && entries.length === 0 && <div className="hint">（空目录）</div>}
          {entries.filter((e) => e.isDir).map((e) => (
            <div key={e.path} className="dir-row">
              <button className="dir-name" onDoubleClick={() => load(e.path)} onClick={() => load(e.path)}>
                📁 {e.name}
              </button>
              <button className="mini-btn" onClick={() => onSelect(e.path)}>选此目录</button>
            </div>
          ))}
        </div>

        {/* 底部：手动路径 + 新建目录 */}
        <div className="modal-foot">
          <input
            className="input"
            value={cur}
            onChange={(e) => setCur(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') load(cur); }}
            placeholder="或直接粘贴完整路径后回车"
          />
          <button className="btn ghost" onClick={() => load(cur)}>前往</button>
          <button className="btn primary" onClick={() => onSelect(cur)}>使用当前目录</button>
        </div>
      </div>
    </div>
  );
}
