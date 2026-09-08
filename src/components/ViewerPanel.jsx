import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import DirPicker from './DirPicker.jsx';
import Lightbox from './Lightbox.jsx';

/** 排序选项（客户端排序，元数据已经在内存里） */
const SORTS = [
  { key: 'name', name: '按文件名' },
  { key: 'mtime-desc', name: '按时间（新在前）' },
  { key: 'size-desc', name: '按体积（大在前）' },
];

/**
 * 内置看图器
 *
 * 性能设计（血泪教训：以前直接 <img> 原图，4K~7K 图库滚动全程卡顿、
 * CSS columns 加载后反复重排像"一直在加载"）：
 * - 网格只加载服务端缩略图（≤480px JPEG，进面板自动增量建库），原图只在灯箱里看
 * - 布局用 JS 均衡列：按已知的宽高把图依次放进最矮的列，再用 aspect-ratio 占位
 *   —— 图片加载前后布局完全不变，零跳动、零重排
 * - 灯箱：←→ 翻页、Esc 关闭、点击切 1:1、预加载相邻两张（原图按需解码，一次只解一张）
 *
 * @param {Object} props
 * @param {Object} props.cfg 当前配置（取默认输出目录）
 * @param {(msg:string)=>void} props.notify 提示回调
 * @returns {JSX.Element}
 */
export default function ViewerPanel({ cfg, notify }) {
  /** 当前目录 */
  const [dir, setDir] = useState(cfg.output || '');
  /** 全量图片元数据（null = 还没载入过） */
  const [images, setImages] = useState(null);
  /** 载入中 */
  const [loading, setLoading] = useState(false);
  /** 客户端过滤：关键字 / 排序 */
  const [kw, setKw] = useState('');
  const [sort, setSort] = useState('name');
  /** 灯箱当前下标（-1 关闭，存的是过滤后列表的下标） */
  const [lightbox, setLightbox] = useState(-1);
  /** 快速入口目录（输出目录 + 常驻视图的输出） */
  const [quickDirs, setQuickDirs] = useState([]);
  /** 目录选择器 */
  const [pickerOpen, setPickerOpen] = useState(false);
  /** 缩略图建库状态 */
  const [thumbs, setThumbs] = useState({ building: false, done: 0, total: 0, cached: 0 });
  /** 缩略图版本号：建完一轮 +1，让网格重新取图 */
  const [thumbVersion, setThumbVersion] = useState(0);
  /** 列数（随容器宽度自适应） */
  const [cols, setCols] = useState(4);
  const gridRef = useRef(null);

  /** 过滤 + 排序后的展示列表 */
  const list = useMemo(() => {
    if (!images) return [];
    const k = kw.trim().toLowerCase();
    const arr = k ? images.filter((i) => i.name.toLowerCase().includes(k)) : images.slice();
    if (sort === 'mtime-desc') arr.sort((a, b) => b.mtime - a.mtime);
    else if (sort === 'size-desc') arr.sort((a, b) => b.size - a.size);
    else arr.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return arr;
  }, [images, kw, sort]);

  /**
   * 均衡列布局：依次把每张图放进"当前最矮"的列。
   * 布局只依赖元数据（宽高），不依赖图片是否加载完 —— 从根上消灭瀑布流加载中的跳动。
   */
  const columns = useMemo(() => {
    const n = Math.max(2, Math.min(8, cols));
    const heights = new Array(n).fill(0);
    const buckets = Array.from({ length: n }, () => []);
    for (let i = 0; i < list.length; i++) {
      const im = list[i];
      const ratio = im.w && im.h ? im.h / im.w : 1.4;   // 高/宽；未知按竖图估
      const k = heights.indexOf(Math.min(...heights));
      buckets[k].push({ im, i });
      heights[k] += ratio + 0.08;   // 行距折算进去
    }
    return buckets;
  }, [list, cols]);

  /** 列数随容器宽度自适应 */
  useEffect(() => {
    const onResize = () => {
      const w = gridRef.current ? gridRef.current.clientWidth : window.innerWidth;
      setCols(Math.round(w / 250));
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** 载入目录 */
  const load = useCallback(async (target) => {
    const d = target || dir;
    if (!d) return notify('请先选择目录');
    setLoading(true);
    try {
      const r = await api.listImages(d);
      setImages(r.images || []);
      setLightbox(-1);
    } catch (e) {
      notify('载入失败：' + e.message);
    } finally {
      setLoading(false);
    }
  }, [dir, notify]);

  // 启动：快速入口 + 载默认目录 + 触发一轮缩略图增量建库（已建好的秒回）
  useEffect(() => {
    api.watchList().then((r) => {
      const dirs = [...new Set([cfg.output, ...(r.watches || []).map((w) => w.output)])].filter(Boolean);
      setQuickDirs(dirs);
      if (cfg.output) load(cfg.output);
    }).catch(() => {
      if (cfg.output) load(cfg.output);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 缩略图：轮询进度；进面板/换目录时增量建一轮（幂等，全新鲜时后端零开销）
  useEffect(() => {
    let alive = true;
    if (dir) api.thumbBuild([dir]).catch(() => { /* 409 = 已在跑，无所谓 */ });
    const tick = async () => {
      try {
        const s = await api.thumbStats();
        if (alive) setThumbs(s);
      } catch { /* 后端旧版本 */ }
    };
    tick();
    const t = setInterval(tick, 1200);
    return () => { alive = false; clearInterval(t); };
  }, [dir]);

  // 建库从"进行中"变"完成" → 版本号 +1，网格重新取图（这时缩略图才齐）
  const prevBuilding = useRef(false);
  useEffect(() => {
    if (prevBuilding.current && !thumbs.building) setThumbVersion((v) => v + 1);
    prevBuilding.current = thumbs.building;
  }, [thumbs.building]);

  /** 灯箱翻页 */
  const nav = useCallback((step) => {
    setLightbox((i) => {
      if (!list.length) return -1;
      return (i + step + list.length) % list.length;
    });
  }, [list.length]);

  const cur = lightbox >= 0 ? list[lightbox] : null;
  /** 灯箱始终看原图 */
  const srcOf = useCallback((item) => api.fileUrl(dir, item.name), [dir]);

  return (
    <div className="viewer">
      {/* ---------- 工具行 ---------- */}
      <section className="v-block">
        <div className="row">
          <input className="input" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="要看图的目录（一般是扁平视图目录）" />
          <button className="btn ghost" onClick={() => setPickerOpen(true)}><span>浏览</span></button>
          <button className="btn" data-magnetic onClick={() => load()} disabled={loading}><span>{loading ? '载入中…' : '载入'}</span></button>
        </div>

        {quickDirs.length > 0 && (
          <div className="chips v-quick">
            {quickDirs.map((d) => (
              <button key={d} className={`chip ${d === dir ? 'on' : ''}`} title={d}
                onClick={() => { setDir(d); load(d); }}>
                <span>{d === cfg.output ? '默认输出' : d.split('\\').filter(Boolean).pop()}</span>
              </button>
            ))}
          </div>
        )}

        {images && (
          <div className="row inline v-toolbar">
            <span className="mini-label">共 {images.length} 张</span>
            <span className="mini-label">过滤</span>
            <input className="input tiny wide-tiny" placeholder="文件名包含…" value={kw} onChange={(e) => setKw(e.target.value)} />
            <span className="mini-label">命中 {list.length}</span>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORTS.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
            <span className="mini-label thumb-status">
              {thumbs.building
                ? `建缩略图 ${thumbs.done}/${thumbs.total}`
                : `缩略图 ${thumbs.cached} 张`}
            </span>
          </div>
        )}
      </section>

      {/* ---------- 缩略墙（均衡列，占位零跳动） ---------- */}
      {images && list.length === 0 && <div className="hint">没有匹配的图片。</div>}
      {images && list.length > 0 && (
        <div className="v-cols" ref={gridRef}>
          {columns.map((col, ci) => (
            <div className="v-col" key={ci}>
              {col.map(({ im, i }) => (
                <figure className="v-item" key={im.name} title={im.name} onClick={() => setLightbox(i)}>
                  {im.video ? (
                    <div className="v-video"><span>🎞</span><span className="v-video-name">{im.name}</span></div>
                  ) : (
                    <img
                      src={`${api.thumbUrl(api.joinName(dir, im.name))}${thumbVersion ? `&v=${thumbVersion}` : ''}`}
                      width={im.w || undefined}
                      height={im.h || undefined}
                      style={{ aspectRatio: im.w && im.h ? `${im.w} / ${im.h}` : '3 / 4' }}
                      alt={im.name}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        // 缩略图还没建好（404）→ 回退原图；只回退一次防循环
                        const img = e.currentTarget;
                        if (!img.dataset.fallback) {
                          img.dataset.fallback = '1';
                          img.src = api.fileUrl(dir, im.name);
                        }
                      }}
                    />
                  )}
                </figure>
              ))}
            </div>
          ))}
        </div>
      )}
      {!images && !loading && <div className="hint">选一个目录点「载入」开始看图。</div>}

      {/* ---------- 灯箱（共享组件，看原图） ---------- */}
      {cur && (
        <Lightbox
          list={list}
          index={lightbox}
          srcOf={srcOf}
          onNav={nav}
          onClose={() => setLightbox(-1)}
          onOpenDir={() => api.open(dir)}
        />
      )}

      <DirPicker
        open={pickerOpen}
        title="选择要看图的目录"
        initial={dir}
        onSelect={(p) => { setPickerOpen(false); if (p) { setDir(p); load(p); } }}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
}
