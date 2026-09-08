import React, { useEffect, useRef } from 'react';

/**
 * SwissFX —— 瑞士极简风格的交互底层（全屏 canvas，不拦截任何鼠标事件）
 *
 * 同时绘制两层内容，两者共用同一套「散开 → 聚合」物理：
 *
 *   1. 点阵网格（背景）：全屏 34px 间距的灰点。光标附近被推开，离开后弹性归位。
 *      位移越大，灰点越红越大——像磁场扫过铁粉。
 *   2. 标题粒子：把标题文字采样成粒子，光标附近被强力推开后缓慢聚合。
 *
 * 物理模型：斥力 + 弹簧回归 + 阻尼。标题粒子的弹簧系数刻意调低（0.012）、
 * 阻尼调高（0.9），让粒子被推开后要"飘"一会儿才慢慢聚合回来。
 *
 * 视觉：粒子位移量映射为黑 → 瑞士红的渐变，静止时是纯黑方点，散开瞬间泛红。
 *
 * 手感调节（都可以通过 props 覆盖）：
 *   titleRadius 标题粒子的受影响半径，默认 180
 *   gridRadius  背景网格的触发半径；传 0 或负数 = 自动取「半屏对角线」，几乎整页可触发
 *
 * 位移策略（2026-09-08 调整）：
 *   触发范围大、位移范围小——鼠标在全页任何位置都能引起反应，
 *   但粒子被软夹紧在很小的位移上限内（网格 ≤9px、标题 ≤24px），
 *   所以是"整页轻微呼吸"，而不是"半个屏幕都在炸"。
 *   夹紧只在鼠标进入页面后生效，开场粒子从四周飞入聚合的动画不受影响。
 *
 * @param {Object} props 组件属性
 * @param {string} [props.text='FLAT VIEW'] 要粒子化的标题文字
 * @param {React.RefObject<HTMLElement>} [props.anchorRef] 标题锚点元素，粒子按它的位置排布
 * @param {number} [props.titleRadius=180] 标题粒子的受影响半径（px）
 * @param {number} [props.gridRadius=0] 网格触发半径（px），0 = 自动全页
 * @returns {JSX.Element} 全屏 canvas
 */
export default function SwissFX({ text = 'FLAT VIEW', anchorRef, titleRadius = 180, gridRadius = 0 }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    const mouse = { x: -9e3, y: -9e3 };

    let W = 0;
    let H = 0;
    let grid = [];
    let chars = [];
    /** 网格实际使用的触发半径（resize 时按窗口尺寸计算） */
    let R_GRID = 400;
    const R_TITLE = titleRadius;       // 标题受扰半径
    const PUSH_TITLE = 3.4;            // 标题斥力强度（配合位移夹紧，比原来温和）
    const PUSH_GRID = 1.3;             // 网格斥力强度
    const MAX_OFF_GRID = 9;            // 网格位移上限：范围大但只轻轻呼吸
    const MAX_OFF_TITLE = 24;          // 标题位移上限：散得开但不再飞半个屏幕

    /** 网格间距 */
    const GAP = 34;

    /** 构建全屏点阵 */
    function buildGrid() {
      grid = [];
      for (let y = GAP; y < H; y += GAP) {
        for (let x = GAP; x < W; x += GAP) grid.push({ hx: x, hy: y, x, y, vx: 0, vy: 0 });
      }
    }

    /**
     * 把标题文字采样成粒子坐标
     * @param {string} txt 文字
     * @param {number} size 字号
     * @param {number} left 左边缘
     * @param {number} cy 垂直中心
     * @returns {Array<[number,number]>} 坐标点数组
     */
    function textPoints(txt, size, left, cy) {
      const off = document.createElement('canvas');
      const o = off.getContext('2d');
      off.width = W; off.height = H;
      o.font = '900 ' + size + 'px "Helvetica Neue",Arial,sans-serif';
      o.textAlign = 'left';
      o.textBaseline = 'middle';
      o.fillStyle = '#000';
      o.fillText(txt, left, cy);
      const d = o.getImageData(0, 0, W, H).data;
      const pts = [];
      const step = Math.max(4, Math.round(size / 26));
      for (let y = 0; y < H; y += step) {
        for (let x = 0; x < W; x += step) if (d[(y * W + x) * 4 + 3] > 128) pts.push([x, y]);
      }
      return pts;
    }

    /** 构建标题粒子 */
    function buildTitle() {
      chars = [];
      let cy = 150;
      let left = 40;
      if (anchorRef?.current) {
        const r = anchorRef.current.getBoundingClientRect();
        cy = r.top + r.height / 2;
        left = r.left + 6;
      }
      const size = Math.min(132, Math.max(56, W / 11));
      let pts = textPoints(text, size, left, cy);
      const cap = 2800;
      if (pts.length > cap) {
        const st = pts.length / cap;
        pts = pts.filter((_, i) => i % Math.ceil(st) === 0);
      }
      for (const [hx, hy] of pts) {
        chars.push({
          hx, hy,
          x: hx + (Math.random() - 0.5) * 900,
          y: hy + (Math.random() - 0.5) * 600,
          vx: 0, vy: 0,
          s: 1.6 + Math.random() * 1.1,
        });
      }
    }

    function resize() {
      W = canvas.width = window.innerWidth;
      H = canvas.height = window.innerHeight;
      // 触发半径：默认取「屏幕对角线的一半再放大一档」，
      // 光标在页面任何角落都能波及几乎全部粒子（这就是"可触发范围≈整个网页"）
      R_GRID = gridRadius > 0 ? gridRadius : Math.hypot(W, H) * 0.55;
      buildGrid();
      buildTitle();
    }

    /**
     * 按位移量计算颜色：静止为近黑，散开时渐变为瑞士红
     * @param {number} off 距离原位的偏移
     * @param {number} max 颜色完全变红的位移阈值
     * @returns {string} rgba 颜色
     */
    function tint(off, max) {
      const t = Math.min(1, off / max);
      const r = Math.round(17 + (227 - 17) * t);
      const g = Math.round(17 + (38 - 17) * t);
      const b = Math.round(17 + (54 - 17) * t);
      const a = 0.55 + 0.45 * t;
      return `rgba(${r},${g},${b},${a})`;
    }

    let raf = 0;
    function frame() {
      ctx.clearRect(0, 0, W, H);
      let maxOff = 0;   // 全场最大位移：用来判断是否完全静止

      // ---- 层一：点阵网格（触发范围≈全页，位移被夹得很小 → 整页轻微呼吸）----
      for (const p of grid) {
        const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < R_GRID * R_GRID) {
          const d = Math.sqrt(d2) || 1;
          // 平方衰减：越近越明显，远处只剩一丝波动
          const f = Math.pow((R_GRID - d) / R_GRID, 1.8) * PUSH_GRID;
          p.vx += (dx / d) * f; p.vy += (dy / d) * f;
        }
        p.vx += (p.hx - p.x) * 0.05;
        p.vy += (p.hy - p.y) * 0.05;
        p.vx *= 0.86; p.vy *= 0.86;
        p.x += p.vx; p.y += p.vy;
        // 软夹紧：把越界的粒子拉回上限圈上，而不是硬停，手感仍是弹的
        {
          const ox = p.x - p.hx, oy = p.y - p.hy;
          const o = Math.hypot(ox, oy);
          if (o > MAX_OFF_GRID) {
            const k = MAX_OFF_GRID / o;
            p.x = p.hx + ox * k;
            p.y = p.hy + oy * k;
          }
        }
        const off = Math.abs(p.x - p.hx) + Math.abs(p.y - p.hy);
        if (off > maxOff) maxOff = off;
        // 位移上限小了，泛红阈值同步下调到 16，"被碰到就泛红"的反馈还在
        ctx.fillStyle = off > 1 ? tint(off, 16) : 'rgba(17,17,17,.13)';
        const s = off > 1 ? 2.4 : 1.6;
        ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
      }

      // ---- 层二：标题粒子（弹簧更软，聚合更慢；位移夹紧后只散开一小圈）----
      const mouseActive = mouse.x > -100;
      for (const p of chars) {
        const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < R_TITLE * R_TITLE) {
          const d = Math.sqrt(d2) || 1;
          // 距离越近推力增长越快（平方衰减），手感比线性更"跟手"
          const f = Math.pow((R_TITLE - d) / R_TITLE, 1.4) * PUSH_TITLE;
          p.vx += (dx / d) * f; p.vy += (dy / d) * f;
        }
        p.vx += (p.hx - p.x) * 0.012;
        p.vy += (p.hy - p.y) * 0.012;
        p.vx *= 0.9; p.vy *= 0.9;
        p.x += p.vx; p.y += p.vy;
        // 位移夹紧（鼠标进入页面后才生效，开场飞入动画不受影响）
        if (mouseActive) {
          const ox = p.x - p.hx, oy = p.y - p.hy;
          const o = Math.hypot(ox, oy);
          if (o > MAX_OFF_TITLE) {
            const k = MAX_OFF_TITLE / o;
            p.x = p.hx + ox * k;
            p.y = p.hy + oy * k;
          }
        }
        const off = Math.abs(p.x - p.hx) + Math.abs(p.y - p.hy);
        if (off > maxOff) maxOff = off;
        ctx.fillStyle = tint(off, 40);
        ctx.fillRect(p.x - p.s / 2, p.y - p.s / 2, p.s, p.s + (off > 8 ? 1 : 0));
      }

      // ---- 完全静止（鼠标不在页面上、所有粒子都归位）就停掉循环，
      //      鼠标一动 / resize / 回到前台再唤醒。滚动长列表时省掉无谓的整屏重画。----
      if (mouse.x < -100 && maxOff < 0.08) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(frame);
    }

    /** 从静止态唤醒动画循环（raf 守卫防重复） */
    function wake() {
      if (!raf) raf = requestAnimationFrame(frame);
    }
    function onMove(e) { mouse.x = e.clientX; mouse.y = e.clientY; wake(); }
    function onLeave() { mouse.x = -9e3; mouse.y = -9e3; }
    function onVisibility() {
      if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
      else wake();
    }

    resize();
    const resizeHandler = () => { resize(); wake(); };
    window.addEventListener('resize', resizeHandler);
    window.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', onLeave);
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resizeHandler);
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [text, anchorRef, titleRadius, gridRadius]);

  return <canvas ref={canvasRef} className="swiss-fx" aria-hidden="true" />;
}
