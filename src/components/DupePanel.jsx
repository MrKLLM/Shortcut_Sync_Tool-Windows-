import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSize } from '../api.js';
import DirPicker from './DirPicker.jsx';
import Lightbox from './Lightbox.jsx';
import ThumbImg from './ThumbImg.jsx';

/** 相似度档位：汉明距离阈值 */
const LEVELS = [
  { key: 0, name: '完全相同', desc: '距离 0 · 同一张图的另一个文件名' },
  { key: 5, name: '近似重复', desc: '距离 ≤5 · 缩放 / 重压缩' },
  { key: 8, name: '标准', desc: '距离 ≤8 · 推荐起点' },
  { key: 12, name: '宽松', desc: '距离 ≤12 · 带水印 / 调色版本' },
];

/**
 * DupePanel —— dHash 查重面板
 *
 * 流程：选目录 → 建哈希索引（增量，只解码新图）→ 按阈值分组 → 逐组处理。
 * 删除只有一种形态：「移出视图」——只删链接（.lnk/符号链接/nlink>1 的硬链接），
 * 原图不动，常驻视图也不会重建它；文件本体（nlink=1）后端直接拒绝。
 *
 * @param {Object} props
 * @param {boolean} props.online 后端是否在线
 * @param {(msg:string)=>void} props.notify 提示回调
 * @returns {JSX.Element}
 */
export default function DupePanel({ online, notify }) {
  /** 建库状态 */
  const [stats, setStats] = useState(null);
  /** 参与查重的目录 */
  const [dirs, setDirs] = useState([]);
  /** 相似度阈值 */
  const [threshold, setThreshold] = useState(8);
  /** 查重结果 */
  const [result, setResult] = useState(null);
  /** 展开的组 */
  const [openGroup, setOpenGroup] = useState(null);
  /** 灯箱状态 */
  const [lb, setLb] = useState(null);
  /** 忙标记 */
  const [busy, setBusy] = useState(false);
  /** 目录选择器 */
  const [picker, setPicker] = useState({ open: false, initial: '' });
  /** 轮询句柄 */
  const timerRef = useRef(null);

  /**
   * 拉取建库状态
   * @returns {Promise<void>}
   */
  const refreshStats = useCallback(async () => {
    try {
      const s = await api.hashStats();
      setStats(s);
      setDirs((d) => (d.length ? d : s.dirs || []));
    } catch { /* 后端离线时静默 */ }
  }, []);

  useEffect(() => {
    refreshStats();
    timerRef.current = setInterval(refreshStats, 2000);
    return () => clearInterval(timerRef.current);
  }, [refreshStats]);

  /** 启动建库（增量） */
  const build = async () => {
    if (!dirs.length) return notify('请先添加至少一个目录');
    try {
      await api.hashBuild(dirs);
      notify('已开始建索引，图多时需要一会儿（886 张约 1~2 分钟）');
    } catch (e) { notify(e.message); }
  };

  /** 执行查重 */
  const find = async () => {
    setBusy(true);
    try {
      const r = await api.hashDupes(threshold, dirs);
      setResult(r);
      setOpenGroup(null);
      if (!r.groups.length) notify('这个阈值下没有发现重复');
    } catch (e) { notify('查重失败：' + e.message); } finally { setBusy(false); }
  };

  /**
   * 移出视图（带确认）
   * @param {Object} item 条目
   * @returns {Promise<void>}
   */
  const removeOne = async (item) => {
    if (!window.confirm(`把这张图移出视图？\n\n${item.n}\n\n只删链接，原图不受影响；常驻视图也不会再建回来。`)) return;
    try {
      const r = await api.hashRemove(item.p);
      if (r.removed) { notify('已移出视图'); find(); } else { notify(r.reason || '无法移出'); }
    } catch (e) { notify(e.message); }
  };

  /**
   * 整组处理：保留第一张（面积/体积最大），其余全部移出
   * @param {Object} group 组
   * @returns {Promise<void>}
   */
  const keepLargest = async (group) => {
    const rest = group.items.slice(1);
    if (!rest.length) return;
    if (!window.confirm(`保留最大的 1 张，把其余 ${rest.length} 张移出视图？\n\n${rest.map((x) => x.n).join('\n')}\n\n只删链接，原图不受影响。`)) return;
    for (const it of rest) {
      try { await api.hashRemove(it.p); } catch (e) { notify(`${it.n}：${e.message}`); }
    }
    notify('已处理');
    find();
  };

  const building = stats && stats.building;

  return (
    <div className="watch">
      {/* ---------- 目录与建库 ---------- */}
      <section className="w-block">
        <label className="block-title">查重范围 · Dirs</label>
        {dirs.map((d, i) => (
          <div className="row" key={i}>
            <input className="input" value={d} onChange={(e) => setDirs(dirs.map((x, j) => (j === i ? e.target.value : x)))} />
            <button className="btn ghost danger" onClick={() => setDirs(dirs.filter((_, j) => j !== i))}><span>移除</span></button>
          </div>
        ))}
        <div className="row">
          <button className="btn ghost wide" onClick={() => setPicker({ open: true, initial: 'D:\\' })}><span>+ 添加目录</span></button>
        </div>

        <div className="row inline" style={{ marginTop: 12 }}>
          <button className="btn" data-magnetic onClick={build} disabled={building || !online}>
            <span>{building ? `建索引中 ${stats.done}/${stats.total}` : '① 建索引（增量）'}</span>
          </button>
          <button className="btn primary" data-magnetic onClick={find} disabled={busy || building || !online}>
            <span>{busy ? '比对中…' : '② 查找重复'}</span>
          </button>
        </div>

        {stats && (
          <div className="w-meta" style={{ marginTop: 10 }}>
            <span>库里 <b>{stats.totalFiles}</b> 张</span>
            {stats.builtAt && <span>上次建库 <b>{new Date(stats.builtAt).toLocaleString('zh-CN')}</b></span>}
            {stats.lastError && <span className="err-text">最近错误：{stats.lastError}</span>}
          </div>
        )}
      </section>

      {/* ---------- 阈值 ---------- */}
      <section className="w-block">
        <label className="block-title">相似标准 · Threshold</label>
        <div className="chips">
          {LEVELS.map((l) => (
            <button key={l.key} className={`chip ${threshold === l.key ? 'on' : ''}`} title={l.desc} onClick={() => setThreshold(l.key)}>
              <span>{l.name}</span>
            </button>
          ))}
        </div>
      </section>

      {/* ---------- 结果 ---------- */}
      {result && (
        <section className="w-block">
          <label className="block-title">
            重复组 · {result.groups.length} 组（比对 {result.total} 张，相似对 {result.pairs}）
          </label>

          {result.groups.length === 0 && <div className="hint">没有发现重复。放宽阈值再试试。</div>}

          <div className="w-list">
            {result.groups.map((g, gi) => (
              <div className="w-card" key={g.key}>
                <div className="w-head">
                  <div className="w-title">
                    <b>组 {gi + 1}</b>
                    <span className="w-state">{g.items.length} 张相似 · 最大 {g.items[0].w}×{g.items[0].h || '?'} · {formatSize(g.items[0].s)}</span>
                  </div>
                  <div className="w-ops">
                    <button className="mini-btn danger" onClick={() => keepLargest(g)}><span>保留最大，其余移出</span></button>
                    <button className="mini-btn" onClick={() => setOpenGroup(openGroup === g.key ? null : g.key)}>
                      <span>{openGroup === g.key ? '收起' : '展开'}</span>
                    </button>
                  </div>
                </div>

                {openGroup === g.key && (
                  <div className="dupe-grid">
                    {g.items.map((it, ii) => (
                      <div className="dupe-item" key={it.p}>
                        <ThumbImg
                          path={it.p}
                          alt={it.n}
                          onClick={() => setLb({ list: g.items, index: ii })}
                        />
                        <div className="dupe-name" title={it.p}>{it.n}</div>
                        <div className="dupe-info">
                          {it.w ? `${it.w}×${it.h}` : '—'} · {formatSize(it.s)}
                          {ii === 0 && <span className="keep-tag">最大</span>}
                        </div>
                        <div className="w-ops">
                          <button className="mini-btn" onClick={() => setLb({ list: g.items, index: ii })}><span>查看</span></button>
                          <button className="mini-btn" onClick={() => api.open(it.p, true)}><span>位置</span></button>
                          <button className="mini-btn danger" onClick={() => removeOne(it)}><span>移出</span></button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ---------- 灯箱 ---------- */}
      {lb && (
        <Lightbox
          list={lb.list}
          index={lb.index}
          srcOf={(it) => `/api/file?path=${encodeURIComponent(it.p)}`}
          onNav={(step) => setLb((s) => ({ ...s, index: (s.index + step + lb.list.length) % lb.list.length }))}
          onClose={() => setLb(null)}
          onOpenDir={(it) => api.open(it.p, true)}
        />
      )}

      <DirPicker
        open={picker.open}
        title="选择查重目录"
        initial={picker.initial}
        onSelect={(p) => { if (p && !dirs.includes(p)) setDirs([...dirs, p]); setPicker({ ...picker, open: false }); }}
        onClose={() => setPicker({ ...picker, open: false })}
      />
    </div>
  );
}
