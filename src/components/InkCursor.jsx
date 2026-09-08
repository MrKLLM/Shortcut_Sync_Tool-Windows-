import React, { useEffect, useRef } from 'react';

/**
 * InkCursor —— 反色墨点光标（市面上较少见的交互处理）
 *
 * 做了三件事：
 *   1. 隐藏系统光标，改由两个自绘圆点表示：实心小点 + 描边大环
 *   2. 两层不同的跟随速度（小点快 0.22、外环慢 0.1），移动时自然拉开距离，
 *      形成"墨水拖尾"的滞后感，静止时自动收拢
 *   3. 整层用 mix-blend-mode: difference —— 白底上呈黑色，扫过黑色文字时
 *      文字被反相成白色，等于光标本身就是一块"反色橡皮"
 *   4. 悬停可交互元素时外环放大；按下时外环收缩并加粗
 *
 * 可访问性：系统开启「减弱动效」时仍然可用，只是不再有滞后差值。
 *
 * @returns {JSX.Element} 两个跟随鼠标的 fixed 圆
 */
export default function InkCursor() {
  const dotRef = useRef(null);
  const ringRef = useRef(null);

  useEffect(() => {
    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) return undefined;

    /** 目标位置（真实鼠标） */
    let tx = window.innerWidth / 2;
    let ty = window.innerHeight / 2;
    /** 小点当前位置 */
    let dx = tx, dy = ty;
    /** 外环当前位置 */
    let rx = tx, ry = ty;
    let raf = 0;
    /** 是否已进入页面（未移动鼠标前先隐藏） */
    let entered = false;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const kDot = reduce ? 1 : 0.22;
    const kRing = reduce ? 1 : 0.1;

    function onMove(e) {
      tx = e.clientX; ty = e.clientY;
      if (!entered) { entered = true; dot.style.opacity = '1'; ring.style.opacity = '1'; }
      // 悬停可交互元素 → 外环放大
      const el = e.target;
      const hot = el instanceof Element && el.closest('button,a,input,select,label,[data-magnetic],tr');
      ring.classList.toggle('active', Boolean(hot));
    }

    function onDown() { ring.classList.add('press'); }
    function onUp() { ring.classList.remove('press'); }
    function onLeave() { dot.style.opacity = '0'; ring.style.opacity = '0'; entered = false; }
    function onEnter() { dot.style.opacity = '1'; ring.style.opacity = '1'; }

    function tick() {
      dx += (tx - dx) * kDot; dy += (ty - dy) * kDot;
      rx += (tx - rx) * kRing; ry += (ty - ry) * kRing;
      dot.style.transform = `translate3d(${dx}px,${dy}px,0)`;
      ring.style.transform = `translate3d(${rx}px,${ry}px,0)`;
      raf = requestAnimationFrame(tick);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    document.addEventListener('mouseleave', onLeave);
    document.addEventListener('mouseenter', onEnter);
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      document.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('mouseenter', onEnter);
    };
  }, []);

  return (
    <>
      <div className="ink-dot" ref={dotRef} aria-hidden="true" />
      <div className="ink-ring" ref={ringRef} aria-hidden="true" />
    </>
  );
}
