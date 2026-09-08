import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import DirPicker from './DirPicker.jsx';
import Lightbox from './Lightbox.jsx';
import ThumbImg from './ThumbImg.jsx';

/** 方向选项 */
const ORIENTS = [
  { key: '', name: '全部' },
  { key: 'landscape', name: '横图' },
  { key: 'portrait', name: '竖图' },
  { key: 'square', name: '方图' },
];

/** 预设分辨率 */
const RES_PRESETS = [
  { key: '', name: '不限' },
  { key: '1080p', name: '≥ 1080p' },
  { key: '2k', name: '≥ 2K' },
  { key: '4k', name: '≥ 4K' },
];

/** 时间窗（天） */
const TIME_WINDOWS = [
  { key: 0, name: '不限' },
  { key: 1, name: '24 小时' },
  { key: 7, name: '7 天' },
  { key: 30, name: '30 天' },
  { key: 365, name: '一年内' },
];

/** 排序（客户端排序，元数据已在结果里） */
const SORTS = [
  { key: 'name', name: '按文件名' },
  { key: 'mtime-desc', name: '按时间（新在前）' },
  { key: 'size-desc', name: '按体积（大在前）' },
  { key: 'rating-desc', name: '按评分' },
];

/**
 * 迷你 chip 按钮
 */
function Chip({ on, children, onClick, title }) {
  return <button className={`chip ${on ? 'on' : ''}`} onClick={onClick} title={title}><span>{children}</span></button>;
}

/**
 * 灯箱里的标签 / 评分编辑器
 * 修改后通过 onChanged 回写结果列表，保证翻页回来状态还在
 */
function TagEditor({ hit, onChanged }) {
  const [input, setInput] = useState('');

  const add = async () => {
    const t = input.trim();
    if (!t) return;
    try {
      const r = await api.setMeta({ path: hit.p, addTags: [t] });
      setInput('');
      onChanged(r.rec);
    } catch (e) { /* 后端会提示文件不在索引等情况 */ }
  };
  const remove = async (t) => {
    const r = await api.setMeta({ path: hit.p, removeTags: [t] });
    onChanged(r.rec);
  };
  const rate = async (v) => {
    const r = await api.setMeta({ path: hit.p, rating: hit.r === v ? 0 : v });
    onChanged(r.rec);
  };

  return (
    <div className="tag-edit">
      {hit.cap && <div className="cap-line">{hit.cap}</div>}
      <span className="stars">
        {[1, 2, 3, 4, 5].map((v) => (
          <button key={v} className={hit.r >= v ? 'star on' : 'star'} title={`${v} 星`} onClick={() => rate(v)}>★</button>
        ))}
      </span>
      {(hit.t || []).map((t) => (
        <span key={t} className="tag-chip">{t}<i title="移除" onClick={() => remove(t)}>×</i></span>
      ))}
      <input className="tag-input" value={input} placeholder="+标签 回车"
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
    </div>
  );
}

/**
 * 智能视图：给图库建立属性索引，然后按规则组合筛选
 *
 * 索引以 dev:ino 为键 —— 硬链接的扁平条目和源图是同一个文件，
 * 重建视图改了名，标签评分也不会丢。
 *
 * @param {Object} props
 * @param {Object} props.cfg 当前配置（默认目录）
 * @param {(msg:string)=>void} props.notify 提示回调
 * @returns {JSX.Element}
 */
export default function SmartPanel({ cfg, notify }) {
  /** 索引统计 */
  const [stats, setStats] = useState(null);
  /** 待索引目录（chips 可勾选） */
  const [dirs, setDirs] = useState([]);
  /** 快速目录池 */
  const [pool, setPool] = useState([]);
  /** 正在构建索引 */
  const [building, setBuilding] = useState(false);
  /** 查询规则 */
  const [rules, setRules] = useState({
    orient: '', minRes: '', minKB: '', days: 0, minRating: 0,
    tagsAll: [], exts: [], kw: '',
  });
  /** 查询结果 */
  const [res, setRes] = useState(null);
  /** 结果排序（客户端） */
  const [sort, setSort] = useState('name');
  /** 灯箱下标 */
  const [lightbox, setLightbox] = useState(-1);
  /** 目录选择器 */
  const [pickerOpen, setPickerOpen] = useState(false);

  /* ---------- AI 打标状态 ---------- */
  const [aiCfg, setAiCfg] = useState({ configured: false, hasKey: false, keyTail: '', baseUrl: '', model: '', concurrency: 2 });
  const [ai, setAi] = useState({ tagging: false, done: 0, total: 0, tagged: 0, failed: 0, lastError: null, totalTagged: 0 });
  const [aiEditing, setAiEditing] = useState(false);
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const prevTagging = useRef(false);

  /* ---------- 缩略图：建完一轮让网格重新取图（看图器页签也会触发建库，这里只跟随） ---------- */
  const [thumbVersion, setThumbVersion] = useState(0);
  const prevThumbBuilding = useRef(false);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const s = await api.thumbStats();
        if (!alive) return;
        if (prevThumbBuilding.current && !s.building) setThumbVersion((v) => v + 1);
        prevThumbBuilding.current = s.building;
      } catch { /* 后端旧版本 */ }
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => { alive = false; clearInterval(t); };
  }, []);
  // 勾选目录变化时增量补一轮（幂等，全新鲜时后端零开销）
  useEffect(() => {
    if (dirs.length) api.thumbBuild(dirs).catch(() => { /* 409 = 已在跑 */ });
  }, [dirs]);

  const setR = (k, v) => setRules((r) => ({ ...r, [k]: v }));
  const toggleIn = (k, v) => setRules((r) => ({
    ...r,
    [k]: r[k].includes(v) ? r[k].filter((x) => x !== v) : [...r[k], v],
  }));

  /** 结果的客户端排序 */
  const list = useMemo(() => {
    if (!res) return [];
    const arr = res.hits.slice();
    if (sort === 'mtime-desc') arr.sort((a, b) => b.m - a.m);
    else if (sort === 'size-desc') arr.sort((a, b) => b.s - a.s);
    else if (sort === 'rating-desc') arr.sort((a, b) => (b.r || 0) - (a.r || 0));
    else arr.sort((a, b) => a.n.localeCompare(b.n, 'zh-CN'));
    return arr;
  }, [res, sort]);

  const refreshStats = useCallback(async () => {
    try {
      const s = await api.indexStats();
      setStats(s);
      return s;
    } catch { return null; }
  }, []);

  const runQuery = useCallback(async () => {
    try {
      const r = await api.query(rules);
      setRes(r);
      setLightbox(-1);
    } catch (e) {
      notify('查询失败：' + e.message);
    }
  }, [rules, notify]);

  // 启动：初始化目录池（输出目录 + 常驻视图输出） + 拉统计
  useEffect(() => {
    api.watchList().then((r) => {
      const dirs2 = [...new Set([cfg.output, ...(r.watches || []).map((w) => w.output)])].filter(Boolean);
      setPool(dirs2);
      setDirs((cur) => (cur.length ? cur : dirs2.slice(0, 1)));
    }).catch(() => {
      if (cfg.output) { setPool([cfg.output]); setDirs((cur) => (cur.length ? cur : [cfg.output])); }
    });
    refreshStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 规则变化 → 防抖自动查询（索引存在时）
  useEffect(() => {
    if (!stats || !stats.total) return undefined;
    const t = setTimeout(runQuery, 250);
    return () => clearTimeout(t);
  }, [rules, stats, runQuery]);

  /* ---------- AI 打标：拉配置 + 2 秒轮询进度；一轮跑完后刷新标签统计 ---------- */
  const loadAi = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([api.aiConfig(), api.aiStats()]);
      setAiCfg(c);
      setAi(s);
    } catch { /* 后端旧版本没有 AI 接口时静默 */ }
  }, []);
  useEffect(() => {
    loadAi();
    const t = setInterval(loadAi, 2000);
    return () => clearInterval(t);
  }, [loadAi]);
  useEffect(() => {
    if (prevTagging.current && !ai.tagging) refreshStats();
    prevTagging.current = ai.tagging;
  }, [ai.tagging, refreshStats]);

  /** 保存 AI 配置（key 留空 = 保持原值） */
  const saveAi = async () => {
    try {
      const payload = { baseUrl: aiCfg.baseUrl, model: aiCfg.model, concurrency: aiCfg.concurrency };
      if (aiKeyInput.trim()) payload.apiKey = aiKeyInput.trim();
      const r = await api.aiSaveConfig(payload);
      setAiCfg((cur) => ({ ...cur, ...r }));
      setAiKeyInput('');
      setAiEditing(false);
      notify('AI 配置已保存');
    } catch (e) {
      notify('保存失败：' + e.message);
    }
  };

  /** 启动 AI 打标（目录复用索引区的勾选） */
  const handleTag = async () => {
    if (!dirs.length) return notify('请先在上面勾选要打标的目录');
    try {
      await api.aiTag(dirs, overwrite);
      notify('AI 打标已启动');
    } catch (e) {
      notify('启动失败：' + e.message);
    }
  };

  /** 建立 / 更新索引 */
  const handleBuild = async () => {
    if (!dirs.length) return notify('请至少勾选一个要索引的目录');
    setBuilding(true);
    try {
      const r = await api.indexBuild(dirs);
      await refreshStats();
      notify(`索引完成：新增 ${r.added}，更新 ${r.updated}，未变 ${r.kept}，共 ${r.total} 张（${(r.ms / 1000).toFixed(1)}s）`);
    } catch (e) {
      notify('索引失败：' + e.message);
    } finally {
      setBuilding(false);
    }
  };

  /** 灯箱里改了标签/评分后回写结果列表 */
  const patchHit = (rec) => {
    setRes((cur) => cur && ({
      ...cur,
      hits: cur.hits.map((h) => (h.p === rec.p ? { ...h, t: rec.t || [], r: rec.r || 0 } : h)),
    }));
  };

  const nav = useCallback((step) => {
    setLightbox((i) => {
      if (!list.length) return -1;
      return (i + step + list.length) % list.length;
    });
  }, [list.length]);

  const srcOf = useCallback((item) => `/api/file?path=${encodeURIComponent(item.p)}`, []);
  const hasIndex = stats && stats.total > 0;

  return (
    <div className="smart">
      {/* ---------- 索引 ---------- */}
      <section className="s-block">
        <label className="block-title">图片索引 · Index</label>
        <div className="chips">
          {pool.map((d) => (
            <Chip key={d} title={d} on={dirs.includes(d)} onClick={() => toggleDir(d)}>
              {d.split('\\').filter(Boolean).pop()}
            </Chip>
          ))}
          <Chip on={false} onClick={() => setPickerOpen(true)}>+ 添加目录</Chip>
        </div>
        <div className="row inline s-stats">
          <span>{hasIndex ? `已索引 ${stats.total} 张` : '尚未建索引'}</span>
          {stats?.builtAt && <span>· 上次 {new Date(stats.builtAt).toLocaleTimeString('zh-CN')}</span>}
          {stats?.tags?.length ? <span>· {stats.tags.length} 个标签</span> : null}
        </div>
        <button className="btn primary" data-magnetic onClick={handleBuild} disabled={building || !dirs.length}>
          <span>{building ? '索引中…' : '建立 / 更新索引'}</span>
        </button>
      </section>

      {/* ---------- AI 打标 ---------- */}
      <section className="s-block">
        <label className="block-title">AI 打标 · Auto Tags</label>
        {aiEditing ? (
          <div className="ai-form">
            <div className="row inline">
              <span className="mini-label">接口</span>
              <input className="input grow" value={aiCfg.baseUrl} onChange={(e) => setAiCfg((c) => ({ ...c, baseUrl: e.target.value }))} />
            </div>
            <div className="row inline">
              <span className="mini-label">Key</span>
              <input className="input grow" type="password" placeholder={aiCfg.hasKey ? `已保存（尾号 ${aiCfg.keyTail}），留空保持不变` : '粘贴 API Key（只存本机）'}
                value={aiKeyInput} onChange={(e) => setAiKeyInput(e.target.value)} />
            </div>
            <div className="row inline">
              <span className="mini-label">模型</span>
              <input className="input grow" value={aiCfg.model} onChange={(e) => setAiCfg((c) => ({ ...c, model: e.target.value }))} />
              <span className="mini-label">并发</span>
              <input className="input tiny" type="number" min="1" max="4" value={aiCfg.concurrency}
                onChange={(e) => setAiCfg((c) => ({ ...c, concurrency: Number(e.target.value) || 2 }))} />
            </div>
            <div className="row inline">
              <button className="btn primary" onClick={saveAi}><span>保存配置</span></button>
              <button className="btn" onClick={() => setAiEditing(false)}><span>取消</span></button>
            </div>
          </div>
        ) : (
          <div className="row inline">
            <span className="s-stats">{aiCfg.configured ? `${aiCfg.model} · Key 尾号 ${aiCfg.keyTail}` : '未配置 API Key（OpenAI 兼容视觉接口）'}</span>
            <button className="btn" onClick={() => setAiEditing(true)}><span>{aiCfg.configured ? '修改' : '设置'}</span></button>
          </div>
        )}
        <div className="row inline">
          <button className="btn primary" data-magnetic onClick={handleTag} disabled={ai.tagging || !dirs.length || !aiCfg.configured}>
            <span>{ai.tagging ? `打标中 ${ai.done}/${ai.total}` : '给勾选目录打标'}</span>
          </button>
          {ai.tagging && <button className="btn" onClick={() => api.aiStop()}><span>停止</span></button>}
          <label className="chk">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> 覆盖已打标
          </label>
        </div>
        {(ai.tagging || ai.done > 0) && (
          <div className="ai-progress">
            <div className="ai-bar"><i style={{ width: ai.total ? `${Math.round((ai.done / ai.total) * 100)}%` : '0%' }} /></div>
            <span className="s-stats">
              本轮 已标 {ai.tagged} · 失败 {ai.failed}；库里累计 {ai.totalTagged} 张{ai.lastError ? ` · 最近：${ai.lastError}` : ''}
            </span>
          </div>
        )}
      </section>

      {/* ---------- 筛选 ---------- */}
      <section className="s-block">
        <label className="block-title">筛选规则 · Filters</label>
        {!hasIndex && <div className="hint">先建索引，再组合下面的规则。改动会自动查询。</div>}
        <div className="s-rows">
          <div className="row inline">
            <span className="mini-label">方向</span>
            {ORIENTS.map((o) => <Chip key={o.key} on={rules.orient === o.key} onClick={() => setR('orient', o.key)}>{o.name}</Chip>)}
          </div>
          <div className="row inline">
            <span className="mini-label">分辨率</span>
            {RES_PRESETS.map((r) => <Chip key={r.key} on={rules.minRes === r.key} onClick={() => setR('minRes', r.key)}>{r.name}</Chip>)}
            <span className="mini-label">最小体积</span>
            <input className="input tiny" type="number" min="0" value={rules.minKB} onChange={(e) => setR('minKB', Number(e.target.value) || '')} />
            <span className="unit">KB</span>
          </div>
          <div className="row inline">
            <span className="mini-label">时间</span>
            {TIME_WINDOWS.map((t) => <Chip key={t.key} on={rules.days === t.key} onClick={() => setR('days', t.key)}>{t.name}</Chip>)}
            <span className="mini-label">最低评分</span>
            {[0, 1, 2, 3, 4, 5].map((v) => <Chip key={v} on={rules.minRating === v} onClick={() => setR('minRating', v)}>{v === 0 ? '不限' : '★' + v}</Chip>)}
          </div>
          {stats?.tags?.length > 0 && (
            <div className="row inline">
              <span className="mini-label">标签</span>
              {stats.tags.slice(0, 24).map((t) => (
                <Chip key={t.k} on={rules.tagsAll.includes(t.k)} onClick={() => toggleIn('tagsAll', t.k)} title={`${t.count} 张`}>{t.k}</Chip>
              ))}
            </div>
          )}
          {stats?.exts?.length > 0 && (
            <div className="row inline">
              <span className="mini-label">类型</span>
              {stats.exts.map((e) => (
                <Chip key={e.k} on={rules.exts.includes(e.k)} onClick={() => toggleIn('exts', e.k)} title={`${e.count} 张`}>.{e.k}</Chip>
              ))}
            </div>
          )}
          <div className="row inline">
            <span className="mini-label">关键字</span>
            <input className="input" placeholder="文件名包含…" value={rules.kw} onChange={(e) => setR('kw', e.target.value)} />
            <span className="mini-label">排序</span>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORTS.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </div>
        </div>
      </section>

      {/* ---------- 结果 ---------- */}
      {res && (
        <section className="s-block">
          <label className="block-title">
            结果 · {res.total}{res.truncated ? '（只显示前 ' + res.hits.length + ' 张）' : ''}
          </label>
          {res.total === 0 && <div className="hint">没有符合条件的图。放宽一点规则试试。</div>}
          <div className="v-grid">
            {list.map((im, i) => (
              <figure className="v-item" key={im.p} title={im.n} onClick={() => setLightbox(i)}>
                <ThumbImg
                  path={im.p}
                  alt={im.n}
                  title={im.n}
                  version={thumbVersion}
                  style={{ aspectRatio: im.w && im.h ? `${im.w} / ${im.h}` : '4 / 3' }}
                />
              </figure>
            ))}
          </div>
        </section>
      )}

      {list.length > 0 && lightbox >= 0 && (
        <Lightbox
          list={list}
          index={lightbox}
          srcOf={srcOf}
          onNav={nav}
          onClose={() => setLightbox(-1)}
          onOpenDir={(item) => api.open(item.d)}
          nameOf={(item) => item.n}
          extra={<TagEditor hit={list[lightbox]} onChanged={patchHit} />}
        />
      )}

      <DirPicker
        open={pickerOpen}
        title="添加要索引的目录"
        initial={cfg.output}
        onSelect={(p) => { setPickerOpen(false); if (p) { setPool((cur) => [...new Set([...cur, p])]); setDirs((cur) => [...new Set([...cur, p])]); } }}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );

  /** 勾选/取消一个待索引目录 */
  function toggleDir(d) {
    setDirs((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]));
  }
}
