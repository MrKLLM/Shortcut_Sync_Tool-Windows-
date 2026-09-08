import React, { useEffect, useState } from 'react';
import { api, formatSize } from '../api.js';

/**
 * Lightbox —— 共享大图灯箱
 *
 * 看图器与智能视图共用。自己不管数据从哪来：
 *   · srcOf(item) 由调用方给出图片地址（目录模式拼 dir+name，索引模式直接用完整路径）
 *   · onOpenDir(item) 决定「所在目录」按钮打开哪里
 *   · extra 插槽给调用方放额外的工具（比如智能视图的标签 / 评分编辑器）
 *
 * 键盘：← → 翻页（循环），Esc 关闭。点图片切 1:1 / 适应窗口。
 * 自动预加载左右相邻各一张，翻页不用等。
 *
 * @param {Object} props
 * @param {Array<Object>} props.list 条目列表（至少要有可展示的字段）
 * @param {number} props.index 当前下标
 * @param {(item:Object)=>string} props.srcOf 生成图片地址
 * @param {(step:number)=>void} props.onNav 翻页
 * @param {()=>void} props.onClose 关闭
 * @param {(item:Object)=>void} [props.onOpenDir] 「所在目录」按钮回调
 * @param {(item:Object)=>string} [props.nameOf] 取显示名，默认 item.name
 * @param {React.ReactNode} [props.extra] 工具栏额外内容
 * @returns {JSX.Element|null} index 越界时返回 null
 */
export default function Lightbox({ list, index, srcOf, onNav, onClose, onOpenDir, nameOf, extra }) {
  const [zoom, setZoom] = useState(false);
  const cur = list && list[index];

  // 换图时回到适应窗口
  useEffect(() => { setZoom(false); }, [index]);

  // 键盘：←→ 翻页、Esc 关闭
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') onNav(1);
      else if (e.key === 'ArrowLeft') onNav(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onNav, onClose]);

  // 预加载相邻两张
  useEffect(() => {
    if (!list || !list.length) return undefined;
    for (const s of [1, -1]) {
      const n = list[(index + s + list.length) % list.length];
      if (n) { const im = new Image(); im.src = srcOf(n); }
    }
    return undefined;
  }, [index, list, srcOf]);

  if (!cur) return null;
  const label = nameOf ? nameOf(cur) : cur.name;
  const sizeVal = cur.s != null ? cur.s : cur.size;

  return (
    <div className="lb-mask" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lb-bar">
        <b>{index + 1} / {list.length}</b>
        <span className="lb-name" title={label}>{label}</span>
        {cur.w ? <span className="lb-dim">{cur.w}×{cur.h}</span> : null}
        {sizeVal != null && <span className="lb-dim">{formatSize(sizeVal)}</span>}
        <span className="lb-gap" />
        {extra}
        <button className="mini-btn" onClick={() => setZoom(!zoom)}><span>{zoom ? '适应窗口' : '1:1'}</span></button>
        {onOpenDir && <button className="mini-btn" onClick={() => onOpenDir(cur)}><span>所在目录</span></button>}
        <button className="mini-btn danger" onClick={onClose}><span>关闭 Esc</span></button>
      </div>
      <div className={'lb-stage' + (zoom ? ' zoom' : '')}>
        <img
          key={label + index}
          className={'lb-img' + (zoom ? ' zoom' : '')}
          src={srcOf(cur)}
          alt={label}
          onClick={(e) => { e.stopPropagation(); setZoom(!zoom); }}
        />
      </div>
      {list.length > 1 && (
        <>
          <button className="lb-side left" onClick={(e) => { e.stopPropagation(); onNav(-1); }}>‹</button>
          <button className="lb-side right" onClick={(e) => { e.stopPropagation(); onNav(1); }}>›</button>
        </>
      )}
    </div>
  );
}

/** 便捷导出：默认的「按目录+文件名」地址生成器 */
export const fileSrcOf = (dir) => (item) => api.fileUrl(dir, item.name);

/** 便捷导出：默认的「打开所在目录」回调 */
export const openDirOf = (dir) => () => api.open(dir);
