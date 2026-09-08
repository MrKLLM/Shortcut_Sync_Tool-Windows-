import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatSize } from './api.js';
import DirPicker from './components/DirPicker.jsx';
import SwissFX from './components/SwissFX.jsx';
import InkCursor from './components/InkCursor.jsx';
import WatchPanel from './components/WatchPanel.jsx';
import DupePanel from './components/DupePanel.jsx';
import ViewerPanel from './components/ViewerPanel.jsx';
import SmartPanel from './components/SmartPanel.jsx';

/**
 * 可选的链接模式
 * 完整对比见 README.md「四种模式怎么选」
 */
const MODES = [
  { key: 'hardlink', icon: '🧷', name: '硬链接', desc: '同盘 · 缩略图与连翻正常' },
  { key: 'shortcut', icon: '🔗', name: '快捷方式', desc: '.lnk · 跨盘可用 · 无缩略图' },
  { key: 'symlink', icon: '🔀', name: '符号链接', desc: '跨盘 · 需管理员/开发者模式' },
  { key: 'copy', icon: '📄', name: '复制文件', desc: '真复制 · 占空间' },
];

/** 可选命名规则 */
const NAMINGS = [
  { key: 'flat', name: '原文件名', desc: 'a.jpg' },
  { key: 'parent', name: '父目录_文件名', desc: '西格莉卡_a.jpg' },
  { key: 'fullpath', name: '完整路径_文件名', desc: '西格莉卡_静态图_a.jpg' },
  { key: 'parent-index', name: '父目录_文件名_序号', desc: '西格莉卡_a_001.jpg' },
];

/** 常用图片/视频扩展名 */
const COMMON_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'mp4', 'webm'];

/** 默认配置 */
const DEFAULT_CFG = {
  sources: ['D:\\美图\\鸣潮\\官图和二创'],
  output: 'D:\\美图\\鸣潮\\官图和二创(扁平视图)',
  mode: 'hardlink',
  naming: 'parent',
  separator: '_',
  extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'],
  maxDepth: 0,
  minSizeKB: 0,
  keyword: '',
  includeTopLevel: true,
  sort: 'name',
  overwrite: false,
};

/**
 * CountUp —— 数字滚动增长（缓出动画）
 * @param {Object} props
 * @param {number} props.value 目标数值
 * @returns {JSX.Element} 数字文本
 */
function CountUp({ value }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let raf = 0;
    let start = 0;
    const dur = 620;
    const step = (t) => {
      if (!start) start = t;
      const p = Math.min(1, (t - start) / dur);
      setN(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{n}</>;
}

export default function App() {
  /** 生成配置 */
  const [cfg, setCfg] = useState(DEFAULT_CFG);
  /** 后端是否在线 */
  const [online, setOnline] = useState(false);
  /** 扫描结果 */
  const [scan, setScan] = useState(null);
  /** 扫描中标记 */
  const [scanning, setScanning] = useState(false);
  /** 生成作业状态 */
  const [job, setJob] = useState(null);
  /** 轮询定时器引用 */
  const timerRef = useRef(null);
  /** 历史清单 */
  const [manifests, setManifests] = useState([]);
  /** 目录选择器状态 */
  const [picker, setPicker] = useState({ open: false, title: '', target: null, initial: '' });
  /** 全局提示信息 */
  const [toast, setToast] = useState('');
  /** 当前页签：once=一次性生成，view=看图，watch=常驻同步 */
  const [tab, setTab] = useState('once');
  /** 标题带引用：粒子标题按它的位置排布 */
  const bandRef = useRef(null);

  /**
   * 显示一条短暂提示
   * @param {string} msg 提示文本
   * @returns {void}
   */
  const notify = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2600);
  }, []);

  /**
   * 更新配置的某个字段
   * @param {string} key 字段名
   * @param {*} value 新值
   * @returns {void}
   */
  const setField = (key, value) => setCfg((c) => ({ ...c, [key]: value }));

  // 启动：检查后端 + 载入上次的持久化配置
  useEffect(() => {
    (async () => {
      try {
        await api.ping();
        setOnline(true);
        const c = await api.getConfig();
        if (c.config) setCfg({ ...DEFAULT_CFG, ...c.config });
        setManifests((await api.manifests()).manifests || []);
      } catch {
        setOnline(false);
      }
    })();
  }, []);

  // 配置变更时自动保存（防抖 600ms）
  useEffect(() => {
    const t = setTimeout(() => { api.saveConfig(cfg).catch(() => {}); }, 600);
    return () => clearTimeout(t);
  }, [cfg]);

  /**
   * 磁性元素：光标进入 140px 范围时，元素被轻微"吸"向光标
   * 给需要强调的按钮加 data-magnetic 属性即可生效
   * @returns {void}
   */
  useEffect(() => {
    /** @type {number} rAF 句柄 */
    let raf = 0;
    /** 最近一次鼠标坐标 */
    const pos = { x: -9e3, y: -9e3 };

    const apply = () => {
      raf = 0;
      document.querySelectorAll('[data-magnetic]').forEach((el) => {
        const r = el.getBoundingClientRect();
        const dx = pos.x - (r.left + r.width / 2);
        const dy = pos.y - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy);
        const range = 140;
        if (dist < range) {
          const k = (1 - dist / range) * 0.3; // 越近吸得越狠，最多偏移 30%
          el.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
        } else if (el.style.transform) {
          el.style.transform = '';
        }
      });
    };

    const onMove = (e) => {
      pos.x = e.clientX; pos.y = e.clientY;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  /**
   * 扫描预览
   * @returns {Promise<void>}
   */
  const handleScan = async () => {
    if (!cfg.sources.length) return notify('请先选择至少一个源目录');
    setScanning(true);
    try {
      const r = await api.scan(cfg);
      setScan(r);
      notify(`扫描完成：${r.stats.total} 个文件`);
    } catch (e) {
      notify('扫描失败：' + e.message);
    } finally {
      setScanning(false);
    }
  };

  /**
   * 执行生成，并轮询进度直到结束
   * @returns {Promise<void>}
   */
  const handleCreate = async () => {
    if (!cfg.output) return notify('请先选择输出目录');
    setJob({ status: 'running', done: 0, total: 1 });
    try {
      const { jobId } = await api.create(cfg);
      clearInterval(timerRef.current);
      timerRef.current = setInterval(async () => {
        try {
          const j = await api.job(jobId);
          setJob(j);
          if (j.status === 'done' || j.status === 'error') {
            clearInterval(timerRef.current);
            if (j.status === 'done') {
              notify(`生成完成：新建 ${j.result.created} 个，跳过 ${j.result.skipped} 个`);
              setManifests((await api.manifests()).manifests || []);
              setScan(null);
            } else {
              notify('生成出错：' + j.error);
            }
          }
        } catch (e) {
          clearInterval(timerRef.current);
          notify('进度查询失败：' + e.message);
        }
      }, 300);
    } catch (e) {
      setJob(null);
      notify('启动失败：' + e.message);
    }
  };

  /**
   * 撤销一次生成
   * @param {string} id 清单 ID
   * @returns {Promise<void>}
   */
  const handleUndo = async (id) => {
    if (!window.confirm('将删除这次生成的全部链接（原始图片不受影响）。确定继续？')) return;
    try {
      const r = await api.undo(id);
      notify(`已撤销：删除 ${r.removed} 个链接`);
      setManifests((await api.manifests()).manifests || []);
    } catch (e) { notify('撤销失败：' + e.message); }
  };

  /**
   * 清空输出目录中的全部 .lnk
   * @returns {Promise<void>}
   */
  const handleClear = async () => {
    if (!window.confirm(`确定清空输出目录中的全部快捷方式？\n\n${cfg.output}\n\n（只删 .lnk，原图不受影响）`)) return;
    try {
      const r = await api.clear(cfg.output);
      notify(`已清理 ${r.removed} 个快捷方式`);
    } catch (e) { notify('清理失败：' + e.message); }
  };

  /** 打开目录选择弹窗 */
  const openPicker = (target, initial) => setPicker({ open: true, target, initial, title: target === 'output' ? '选择输出目录' : '选择源目录' });

  /**
   * 目录选择回调
   * @param {string} p 选中的目录
   * @returns {void}
   */
  const onPick = (p) => {
    if (!p) return;
    if (picker.target === 'output') setField('output', p);
    else setCfg((c) => ({ ...c, sources: c.sources.includes(p) ? c.sources : [...c.sources, p] }));
    setPicker({ ...picker, open: false });
  };

  /** 扩展名勾选切换 */
  const toggleExt = (ext) => setCfg((c) => ({
    ...c,
    extensions: c.extensions.includes(ext) ? c.extensions.filter((e) => e !== ext) : [...c.extensions, ext],
  }));

  /** 生成进度百分比 */
  const percent = job ? Math.min(100, Math.round((job.done / Math.max(1, job.total)) * 100)) : 0;
  /** 进度方块总数 */
  const BLOCKS = 18;
  /** 已点亮的方块数 */
  const litBlocks = Math.round((percent / 100) * BLOCKS);

  return (
    <div className="app">
      {/* 交互底层：点阵网格 + 标题粒子。触发范围≈全页，位移被软夹紧（网格 9px / 标题 24px） */}
      {/* 想调手感：titleRadius 标题受扰半径；gridRadius 传具体数值可改回局部触发，0=自动全页 */}
      <SwissFX text="FLAT VIEW" anchorRef={bandRef} titleRadius={180} />
      {/* 反色墨点光标 */}
      <InkCursor />

      {/* 顶部栏 */}
      <header className="topbar">
        <div className="brand">
          <b><i />FLAT VIEW LINKER</b>
          <div className="tabs">
            <button className={tab === 'once' ? 'tab on' : 'tab'} onClick={() => setTab('once')}><span>生成</span></button>
            <button className={tab === 'view' ? 'tab on' : 'tab'} onClick={() => setTab('view')}><span>看图</span></button>
            <button className={tab === 'smart' ? 'tab on' : 'tab'} onClick={() => setTab('smart')}><span>智能视图</span></button>
            <button className={tab === 'dupe' ? 'tab on' : 'tab'} onClick={() => setTab('dupe')}><span>查重</span></button>
            <button className={tab === 'watch' ? 'tab on' : 'tab'} onClick={() => setTab('watch')}><span>常驻同步</span></button>
          </div>
        </div>
        <div className="status">
          <span className={online ? 'dot ok' : 'dot bad'} />
          {online ? '已连接' : '未启动 · start.bat'}
          <button className="doc-link" onClick={() => api.readme().catch(() => notify('README.md 不存在'))}>说明</button>
        </div>
      </header>

      {/* 标题带：左侧留给粒子标题，右侧是数据 */}
      <div className="band" ref={bandRef}>
        <div className="band-meta">
          源文件 <b>{scan ? <CountUp value={scan.stats.total} /> : '—'}</b> · 分组 <b>{scan ? scan.stats.dirCount : '—'}</b> · 复制 <b>0</b>
          <br />
          {MODES.find((m) => m.key === cfg.mode)?.name} · {cfg.naming}
        </div>
      </div>

      {tab === 'once' && (
      <main className="layout">
        {/* 左侧：配置区 */}
        <section className="panel config">
          <div className="block">
            <label className="block-title">源目录 · Sources</label>
            {cfg.sources.map((s, i) => (
              <div className="row" key={i}>
                <input className="input" value={s} onChange={(e) => {
                  const v = e.target.value;
                  setCfg((c) => ({ ...c, sources: c.sources.map((x, j) => (j === i ? v : x)) }));
                }} />
                <button className="btn ghost" onClick={() => openPicker(`src-${i}`, s)}><span>浏览</span></button>
                <button className="btn ghost danger" onClick={() => setCfg((c) => ({ ...c, sources: c.sources.filter((_, j) => j !== i) }))}><span>移除</span></button>
              </div>
            ))}
            <button className="btn ghost wide" onClick={() => openPicker('src-new', 'D:\\')}><span>+ 添加源目录</span></button>
          </div>

          <div className="block">
            <label className="block-title">输出目录 · Output</label>
            <div className="row">
              <input className="input" value={cfg.output} onChange={(e) => setField('output', e.target.value)} />
              <button className="btn ghost" onClick={() => openPicker('output', cfg.output)}><span>浏览</span></button>
            </div>
          </div>

          <div className="block">
            <label className="block-title">生成方式 · Mode</label>
            <div className="mode-grid">
              {MODES.map((m) => (
                <button
                  key={m.key}
                  className={`mode-card ${cfg.mode === m.key ? 'active' : ''}`}
                  onClick={() => setField('mode', m.key)}
                >
                  <div className="mode-name">{m.icon} {m.name}</div>
                  <div className="mode-desc">{m.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="block">
            <label className="block-title">命名规则 · Naming</label>
            <div className="naming-list">
              {NAMINGS.map((n) => (
                <label key={n.key} className={`radio ${cfg.naming === n.key ? 'active' : ''}`}>
                  <input type="radio" name="naming" checked={cfg.naming === n.key} onChange={() => setField('naming', n.key)} />
                  <div>
                    <div className="n-name">{n.name}</div>
                    <div className="n-desc">{n.desc}</div>
                  </div>
                </label>
              ))}
            </div>
            <div className="row inline">
              <span className="mini-label">分隔符</span>
              <input className="input tiny" value={cfg.separator} onChange={(e) => setField('separator', e.target.value)} />
            </div>
          </div>

          <div className="block">
            <label className="block-title">过滤条件 · Filter</label>
            <div className="chips">
              {COMMON_EXTS.map((e) => (
                <button key={e} className={`chip ${cfg.extensions.includes(e) ? 'on' : ''}`} onClick={() => toggleExt(e)}>
                  <span>.{e}</span>
                </button>
              ))}
            </div>
            <div className="row inline">
              <span className="mini-label">关键字</span>
              <input className="input" placeholder="文件名包含…（可空）" value={cfg.keyword} onChange={(e) => setField('keyword', e.target.value)} />
            </div>
            <div className="row inline">
              <span className="mini-label">最小体积</span>
              <input className="input tiny" type="number" min="0" value={cfg.minSizeKB} onChange={(e) => setField('minSizeKB', Number(e.target.value))} />
              <span className="unit">KB</span>
              <span className="mini-label">最大层级</span>
              <input className="input tiny" type="number" min="0" value={cfg.maxDepth} onChange={(e) => setField('maxDepth', Number(e.target.value))} />
              <span className="unit">0=不限</span>
            </div>
            <div className="row inline">
              <span className="mini-label">排序</span>
              <select className="input" value={cfg.sort} onChange={(e) => setField('sort', e.target.value)}>
                <option value="name">目录 + 文件名</option>
                <option value="mtime-desc">修改时间（新在前）</option>
                <option value="size-desc">体积（大在前）</option>
              </select>
            </div>
            <label className="check"><input type="checkbox" checked={cfg.includeTopLevel} onChange={(e) => setField('includeTopLevel', e.target.checked)} /> 包含源目录根层的散落文件</label>
            <label className="check"><input type="checkbox" checked={cfg.overwrite} onChange={(e) => setField('overwrite', e.target.checked)} /> 覆盖已存在的同名条目</label>
          </div>
        </section>

        {/* 右侧：结果区 */}
        <section className="panel result">
          <div className="actions">
            <button className="btn" data-magnetic onClick={handleScan} disabled={scanning || !online}>
              <span>{scanning ? '扫描中…' : '① 扫描预览'}</span>
            </button>
            <button className="btn primary" data-magnetic onClick={handleCreate} disabled={!online || (job && job.status === 'running')}>
              <span>{job && job.status === 'running' ? '生成中…' : '② 开始生成'}</span>
            </button>
            <button className="btn ghost" onClick={() => api.open(cfg.output)} disabled={!online}><span>打开输出目录</span></button>
            <button className="btn ghost danger" onClick={handleClear} disabled={!online}><span>清空 .lnk</span></button>
          </div>

          {/* 进度：瑞士式方块阵列 */}
          {job && job.status === 'running' && (
            <div className="progress">
              <div className="blocks">
                {Array.from({ length: BLOCKS }).map((_, i) => (
                  <i key={i} className={i < litBlocks ? (i === litBlocks - 1 ? 'cur' : 'on') : ''} />
                ))}
              </div>
              <div className="progress-text">{job.done} / {job.total}　{job.last}　{percent}%</div>
            </div>
          )}

          {/* 生成结果 */}
          {job && job.status === 'done' && job.result && (
            <div className="result-card">
              <div className="rc-title">✓ 生成完成</div>
              <div className="rc-grid">
                <div><b><CountUp value={job.result.created} /></b><span>新建</span></div>
                <div><b><CountUp value={job.result.skipped} /></b><span>已存在</span></div>
                <div><b><CountUp value={job.result.failed} /></b><span>失败</span></div>
                <div><b><CountUp value={job.result.scanned} /></b><span>扫描</span></div>
              </div>
              {job.result.errors?.length > 0 && (
                <details className="errs"><summary>查看 {job.result.errors.length} 条错误</summary>
                  <ul>{job.result.errors.slice(0, 20).map((e, i) => <li key={i}>{e}</li>)}</ul>
                </details>
              )}
            </div>
          )}

          {/* 扫描预览 */}
          {scan && (
            <>
              <div className="stats">
                <div className="stat"><b><CountUp value={scan.stats.total} /></b><span>匹配文件</span></div>
                <div className="stat"><b>{formatSize(scan.stats.totalSize)}</b><span>总体积</span></div>
                <div className="stat"><b><CountUp value={scan.stats.dirCount} /></b><span>来源子目录</span></div>
                <div className="stat"><b><CountUp value={scan.existCount} /></b><span>输出已存在</span></div>
                <div className="stat"><b><CountUp value={scan.conflict} /></b><span>自动改名</span></div>
              </div>

              {scan.stats.perDir?.length > 0 && (
                <div>
                  <div className="dist-title">来源分布 · Top 12</div>
                  <div className="dist">
                    {scan.stats.perDir.slice(0, 12).map((d) => (
                      <div className="dist-row" key={d.dir}>
                        <span className="d-name" title={d.dir}>{d.dir}</span>
                        <span className="d-bar"><i style={{ width: `${(d.count / scan.stats.perDir[0].count) * 100}%` }} /></span>
                        <span className="d-num">{d.count}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="preview">
                <div className="dist-title">目标文件名预览 · 前 300 条</div>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>来源目录</th><th>原文件名</th><th>扁平后的名字</th></tr></thead>
                    <tbody>
                      {scan.preview.map((p, i) => (
                        <tr key={i} className={p.conflict ? 'warn' : ''}>
                          <td className="dim">{p.dir || '(根目录)'}</td>
                          <td className="dim">{p.name}</td>
                          <td>{p.targetName}{p.conflict && <span className="tag">重名已改名</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {!scan && !job && (
            <div className="empty">
              <p>配置好后点「① 扫描预览」</p>
            </div>
          )}

          {/* 历史与撤销 */}
          <div>
            <div className="dist-title">生成历史 · 可一键撤销</div>
            <div className="history">
              {manifests.length === 0 && <div className="hint">暂无记录</div>}
              {manifests.map((m) => (
                <div className="hist-row" key={m.id}>
                  <div>
                    <div className="h-time">{new Date(m.time).toLocaleString('zh-CN')}</div>
                    <div className="h-meta">
                      {MODES.find((x) => x.key === m.mode)?.name || m.mode} · {m.count} 个 · {m.output}
                    </div>
                  </div>
                  <div className="h-ops">
                    <button className="mini-btn" onClick={() => api.open(m.output)}>打开</button>
                    <button className="mini-btn danger" onClick={() => handleUndo(m.id)}>撤销</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
      )}

      {tab === 'watch' && (
        <main className="layout single">
          <section className="panel">
            <WatchPanel cfg={cfg} notify={notify} />
          </section>
        </main>
      )}

      {tab === 'dupe' && (
        <main className="layout single">
          <section className="panel">
            <DupePanel online={online} notify={notify} />
          </section>
        </main>
      )}

      {tab === 'view' && (
        <main className="layout single">
          <section className="panel">
            <ViewerPanel cfg={cfg} notify={notify} />
          </section>
        </main>
      )}

      {tab === 'smart' && (
        <main className="layout single">
          <section className="panel">
            <SmartPanel cfg={cfg} notify={notify} />
          </section>
        </main>
      )}

      <DirPicker
        open={picker.open}
        title={picker.title}
        initial={picker.initial}
        onSelect={onPick}
        onClose={() => setPicker({ ...picker, open: false })}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
