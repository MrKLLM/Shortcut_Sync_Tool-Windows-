import React, { useEffect, useRef } from 'react';

/**
 * Starfield —— 宇宙深空背景特效层（canvas 实现）
 *
 * 绘制内容：
 *   1. 三层视差星点：远层细密暗淡、近层大而明亮带光晕，随鼠标做轻微视差偏移
 *   2. 星点呼吸闪烁：每颗星有独立的闪烁频率与相位，避免整屏同步闪
 *   3. 随机流星：每隔数秒从随机方向划过，带渐变拖尾
 *
 * 性能与体验约束：
 *   - 星点数量按屏幕面积动态计算，大屏不会过度绘制
 *   - 页面切到后台时自动暂停 requestAnimationFrame，回到前台再恢复
 *   - 系统开启「减弱动效」(prefers-reduced-motion) 时降级为静态星空，不闪烁、无流星
 *   - 按 devicePixelRatio 缩放，高分屏不模糊；画布自身不接收鼠标事件
 *
 * @param {Object} props 组件属性
 * @param {number} [props.density=1] 星点密度倍率，1 为默认；调大更繁密，调小更清爽
 * @returns {JSX.Element} 铺满视口的 canvas 元素
 */
export default function Starfield({ density = 1 }) {
  /** canvas 元素引用 */
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    /** 是否开启了「减弱动效」 */
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /** 画布逻辑尺寸（CSS 像素） */
    let width = 0;
    let height = 0;
    /** 三层视差星点，索引 0 为最远层 */
    let layers = [];
    /** 当前在飞的流星 */
    let meteors = [];
    /** 下一颗流星的出现时间（秒） */
    let nextMeteorAt = 0;
    /** 鼠标视差归一化偏移，取值 -1 ~ 1 */
    const pointer = { x: 0, y: 0 };
    /** 鼠标视差的平滑值，避免抖动 */
    const smooth = { x: 0, y: 0 };
    /** rAF 句柄 */
    let rafId = 0;
    /** 动画起始时间戳（毫秒） */
    let startAt = 0;

    /* ---------------- 星点构造 ---------------- */

    /**
     * 生成一层星点
     * @param {Object} opt 图层参数
     * @param {number} opt.perPx    每平方像素的星点基数（最终数量 = 面积 / perPx * density）
     * @param {number} opt.minR     最小半径
     * @param {number} opt.maxR     最大半径
     * @param {number} opt.baseA    基础透明度
     * @param {number} opt.drift    每秒向下漂移的像素数
     * @param {number} opt.parallax 视差强度（像素）
     * @param {string[]} opt.tints  可选色调（rgb 三元组字符串）
     * @returns {Array<Object>} 星点数组
     */
    function makeLayer({ perPx, minR, maxR, baseA, drift, parallax, tints }) {
      const count = Math.max(8, Math.round(((width * height) / perPx) * density));
      const stars = [];
      for (let i = 0; i < count; i++) {
        const r = minR + Math.random() * (maxR - minR);
        stars.push({
          x: Math.random() * width,
          y: Math.random() * height,
          r,
          alpha: baseA * (0.55 + Math.random() * 0.45),
          drift: drift * (0.5 + Math.random()),
          parallax,
          // 闪烁：频率与相位都随机，避免整屏星星同步呼吸
          blinkSpeed: 0.4 + Math.random() * 1.6,
          blinkPhase: Math.random() * Math.PI * 2,
          color: tints[(Math.random() * tints.length) | 0],
        });
      }
      return stars;
    }

    /**
     * 按当前画布尺寸重建全部星点图层
     * @returns {void}
     */
    function buildLayers() {
      layers = [
        // 远层：细密、暗、几乎不动
        makeLayer({ perPx: 9000, minR: 0.3, maxR: 0.8, baseA: 0.5, drift: 1.2, parallax: 4, tints: ['255,255,255', '190,215,255'] }),
        // 中层：主要星场
        makeLayer({ perPx: 26000, minR: 0.7, maxR: 1.5, baseA: 0.78, drift: 3.2, parallax: 12, tints: ['255,255,255', '205,225,255', '255,235,215'] }),
        // 近层：少量亮星，带光晕
        makeLayer({ perPx: 90000, minR: 1.3, maxR: 2.4, baseA: 0.95, drift: 6.5, parallax: 26, tints: ['255,255,255', '165,243,252', '196,181,253'] }),
      ];
    }

    /* ---------------- 绘制 ---------------- */

    /**
     * 绘制单颗星点（含亮星光晕）
     * @param {Object} s 星点
     * @param {number} t 当前时间（秒）
     * @param {number} ox 该层 X 方向视差偏移
     * @param {number} oy 该层 Y 方向视差偏移
     * @returns {void}
     */
    function drawStar(s, t, ox, oy) {
      const twinkle = reduceMotion ? 1 : 0.62 + 0.38 * Math.sin(t * s.blinkSpeed + s.blinkPhase);
      const a = s.alpha * twinkle;
      if (a <= 0.01) return;
      const x = s.x + ox;
      const y = s.y + oy;

      ctx.fillStyle = `rgba(${s.color},${a})`;
      ctx.beginPath();
      ctx.arc(x, y, s.r, 0, Math.PI * 2);
      ctx.fill();

      // 近层亮星加一圈柔和光晕
      if (s.r > 1.15) {
        ctx.fillStyle = `rgba(${s.color},${a * 0.16})`;
        ctx.beginPath();
        ctx.arc(x, y, s.r * 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    /**
     * 生成一颗流星：从上方随机位置出发，朝左下或右下划过
     * @returns {{x:number, y:number, vx:number, vy:number, len:number, life:number}} 流星对象
     */
    function spawnMeteor() {
      const toRight = Math.random() < 0.5;
      const angle = (Math.PI / 180) * (26 + Math.random() * 16); // 与水平线夹角 26°~42°
      const speed = 420 + Math.random() * 320;                   // 像素/秒
      return {
        x: toRight ? -60 : width + 60,
        y: Math.random() * height * 0.45,
        vx: (toRight ? 1 : -1) * Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        len: 90 + Math.random() * 150,
        life: 1,
      };
    }

    /**
     * 绘制一颗流星的渐变拖尾
     * @param {Object} m 流星对象
     * @returns {void}
     */
    function drawMeteor(m) {
      const norm = Math.hypot(m.vx, m.vy) || 1;
      const tailX = m.x - (m.vx / norm) * m.len;
      const tailY = m.y - (m.vy / norm) * m.len;
      const grad = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
      grad.addColorStop(0, `rgba(255,255,255,${0.85 * m.life})`);
      grad.addColorStop(0.35, `rgba(165,243,252,${0.35 * m.life})`);
      grad.addColorStop(1, 'rgba(165,243,252,0)');

      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();
    }

    /**
     * 主绘制循环
     * @param {number} now 时间戳（毫秒）
     * @returns {void}
     */
    function frame(now) {
      if (!startAt) startAt = now;
      const t = (now - startAt) / 1000;

      ctx.clearRect(0, 0, width, height);

      // 鼠标视差平滑跟随
      smooth.x += (pointer.x - smooth.x) * 0.05;
      smooth.y += (pointer.y - smooth.y) * 0.05;

      for (const layer of layers) {
        if (!layer.length) continue;
        const ox = smooth.x * layer[0].parallax;
        const oy = smooth.y * layer[0].parallax;
        for (const s of layer) {
          // 星点缓慢向下漂移，落到底部后从顶部回卷
          if (!reduceMotion) {
            s.y += s.drift / 60;
            if (s.y - s.r > height) s.y = -s.r;
          }
          drawStar(s, t, ox, oy);
        }
      }

      // 流星逻辑：定时生成、推进、越界回收
      if (!reduceMotion) {
        if (t > nextMeteorAt && meteors.length < 3) {
          meteors.push(spawnMeteor());
          nextMeteorAt = t + 2.5 + Math.random() * 6;
        }
        meteors = meteors.filter((m) => {
          m.x += m.vx / 60;
          m.y += m.vy / 60;
          const outside = m.x < -260 || m.x > width + 260 || m.y > height + 160;
          if (!outside) drawMeteor(m);
          return !outside;
        });
      }

      rafId = requestAnimationFrame(frame);
    }

    /* ---------------- 尺寸与事件 ---------------- */

    /**
     * 按容器尺寸与设备像素比重置画布
     * @returns {void}
     */
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2); // 封顶 2，避免 4K 屏过度绘制
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buildLayers();
    }

    /**
     * 鼠标移动时更新视差目标值
     * @param {MouseEvent} e 鼠标事件
     * @returns {void}
     */
    function onMove(e) {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    }

    /**
     * 页面可见性变化时暂停/恢复动画，避免后台空转
     * @returns {void}
     */
    function onVisibility() {
      if (document.hidden) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!rafId) {
        startAt = 0; // 重新计时，避免切回来时时间跳变导致闪烁突变
        rafId = requestAnimationFrame(frame);
      }
    }

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', onMove);
    document.addEventListener('visibilitychange', onVisibility);
    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [density]);

  return <canvas ref={canvasRef} className="starfield" aria-hidden="true" />;
}
