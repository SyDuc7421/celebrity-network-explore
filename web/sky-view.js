// Canvas drawing and interaction for the night-sky views (browser only; all
// layout and styling decisions live in sky.js).
import { buildSky, tick, settle, hitTest, nodeStyle, edgeStyle, routeStyle } from './sky.js';

const SURFACE = '#0b1020';
const INK = '#e8ecff';
const CENTRE_COLOR = '#ffe9a8';
const HUB_COLOR = '#c8b6ff';
const STAR_COUNT = 90;

function bgStars(count) { // deterministic faint background dots in unit coordinates
  let a = 12345;
  const r = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  return Array.from({ length: count }, () => ({ x: r(), y: r(), s: 0.4 + r() * 1.1, p: r() * 6.28 }));
}

/**
 * mountSky(canvas, {onSelect, onHover}) → {setGraph, setActiveRoute, destroy}.
 * The canvas parent should be position:relative (a tooltip is added to it).
 */
export function mountSky(canvas, { onSelect = () => {}, onHover = () => {} } = {}) {
  const ctx = canvas.getContext('2d');
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stars = bgStars(STAR_COUNT);
  const tip = document.createElement('div');
  tip.className = 'sky-tip';
  tip.hidden = true;
  canvas.parentElement.append(tip);

  let sky = null;
  let w = 0;
  let h = 0;
  let dpr = 1;
  let view = { scale: 1, tx: 0, ty: 0 };
  let userMoved = false;
  let hover = null;
  let active = null;
  let raf = 0;
  let drag = null;
  let destroyed = false;

  const toWorld = (sx, sy) => ({ x: (sx - view.tx) / view.scale, y: (sy - view.ty) / view.scale });
  const toScreen = (x, y) => ({ x: x * view.scale + view.tx, y: y * view.scale + view.ty });

  function resize() {
    dpr = window.devicePixelRatio || 1;
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    if (!userMoved) fit();
    draw(performance.now());
  }

  function fit() {
    if (!sky || !sky.nodes.length || !w || !h) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of sky.nodes) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const pad = 48;
    const bw = Math.max(maxX - minX, 40);
    const bh = Math.max(maxY - minY, 40);
    const scale = Math.min(2, (w - pad * 2) / bw, (h - pad * 2) / bh);
    view = { scale, tx: w / 2 - ((minX + maxX) / 2) * scale, ty: h / 2 - ((minY + maxY) / 2) * scale };
  }

  function drawNode(p, now) {
    const st = nodeStyle(p);
    const { x, y } = toScreen(p.x, p.y);
    const r = Math.max(2, st.radius * Math.min(1.4, Math.max(0.7, view.scale)));
    const faded = active !== null && p.depth > 0 && !p.onActive;
    const tw = reduced ? 1 : 0.85 + 0.15 * Math.sin(now / 700 + p.id * 1.7);
    const alpha = st.alpha * tw * (faded ? 0.45 : 1);
    const color = p.depth === 0 ? CENTRE_COLOR : p.hub ? HUB_COLOR : INK;
    if (st.glow > 0) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, st.glow);
      g.addColorStop(0, `rgba(255,240,200,${0.35 * alpha})`);
      g.addColorStop(1, 'rgba(255,240,200,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, st.glow, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = color;
    ctx.beginPath();
    if (st.shape === 'diamond') {
      ctx.moveTo(x, y - r * 1.2); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 1.2); ctx.lineTo(x - r, y); ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function label(text, x, y, bold) {
    ctx.font = `${bold ? '600 ' : ''}12px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = SURFACE;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = INK;
    ctx.fillText(text, x, y);
  }

  function draw(now) {
    if (!w || !h) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = SURFACE;
    ctx.fillRect(0, 0, w, h);
    for (const s of stars) {
      const tw = reduced ? 0.6 : 0.45 + 0.35 * Math.sin(now / 900 + s.p);
      ctx.globalAlpha = tw * 0.7;
      ctx.fillStyle = INK;
      ctx.fillRect(s.x * w, s.y * h, s.s, s.s);
    }
    ctx.globalAlpha = 1;
    if (!sky) return;

    for (const p of sky.nodes) p.onActive = false;
    for (const e of sky.edges) {
      if (e.route !== undefined && e.route === active) { e.a.onActive = true; e.b.onActive = true; }
    }
    ctx.lineCap = 'round';
    // context edges first, route edges on top
    const ordered = [...sky.edges].sort((a, b) => (a.route === undefined ? 0 : 1) - (b.route === undefined ? 0 : 1));
    for (const e of ordered) {
      const a = toScreen(e.a.x, e.a.y);
      const b = toScreen(e.b.x, e.b.y);
      let color; let width; let alpha; let dash;
      if (e.route !== undefined) {
        const rs = routeStyle(e.route, active === null || active === e.route);
        ({ color, width, alpha } = rs);
        dash = [];
      } else {
        const es = edgeStyle(e.type);
        color = es.color; dash = es.dash; width = 1;
        const touchesHover = hover && (e.a === hover || e.b === hover);
        alpha = touchesHover ? 0.95 : (e.a.context || e.b.context) ? 0.18 : 0.38;
        if (touchesHover) width = 1.8;
        if (active !== null) alpha *= 0.5;
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      if (hover && (e.a === hover || e.b === hover) && e.label) {
        ctx.globalAlpha = 1; ctx.setLineDash([]);
        label(e.label, (a.x + b.x) / 2, (a.y + b.y) / 2 - 3, false);
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    for (const p of sky.nodes) drawNode(p, now);

    const many = sky.nodes.length > 40;
    for (const p of sky.nodes) {
      const show = p === hover || p.depth === 0 || (!many && !p.context) || (p.onActive && !p.context);
      if (!show) continue;
      const { x, y } = toScreen(p.x, p.y);
      label(p.name, x, y - nodeStyle(p).radius - 7, p.depth === 0);
    }
  }

  function frame(now) {
    raf = 0;
    if (destroyed) return;
    if (sky && sky.alpha >= 0.01) {
      tick(sky, 2);
      if (!userMoved) fit();
    }
    draw(now);
    canvas.dataset.loop = 'running';
    raf = requestAnimationFrame(frame);
  }

  function showTip(p, sx, sy) {
    if (!p) { tip.hidden = true; return; }
    tip.replaceChildren();
    const name = document.createElement('strong');
    name.textContent = p.name;
    tip.append(name);
    if (p.desc) {
      const d = document.createElement('div');
      d.textContent = p.desc;
      tip.append(d);
    }
    tip.hidden = false;
    const pw = canvas.parentElement.clientWidth;
    tip.style.left = `${Math.min(Math.max(sx + 14, 4), Math.max(4, pw - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.max(4, sy + 14)}px`;
  }

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function onMove(ev) {
    const pt = localPoint(ev);
    if (drag) {
      if (Math.hypot(pt.x - drag.x0, pt.y - drag.y0) > 4) drag.moved = true;
      if (drag.moved) {
        view.tx = drag.tx + (pt.x - drag.x0);
        view.ty = drag.ty + (pt.y - drag.y0);
        userMoved = true;
        if (reduced) draw(performance.now());
      }
      return;
    }
    if (!sky) return;
    const wp = toWorld(pt.x, pt.y);
    const hit = hitTest(sky, wp.x, wp.y, 8 / view.scale);
    if (hit !== hover) {
      hover = hit;
      canvas.style.cursor = hit && !hit.hub ? 'pointer' : 'grab';
      onHover(hit);
      if (reduced) draw(performance.now());
    }
    showTip(hit, pt.x, pt.y);
  }
  function onDown(ev) {
    const pt = localPoint(ev);
    drag = { x0: pt.x, y0: pt.y, tx: view.tx, ty: view.ty, moved: false };
    canvas.setPointerCapture?.(ev.pointerId);
  }
  function onUp(ev) {
    const d = drag;
    drag = null;
    if (!d || d.moved || !sky) return;
    const pt = localPoint(ev);
    const wp = toWorld(pt.x, pt.y);
    const hit = hitTest(sky, wp.x, wp.y, 8 / view.scale);
    if (hit) onSelect(hit);
  }
  function onLeave() {
    if (drag) return;
    hover = null;
    tip.hidden = true;
    onHover(null);
    if (reduced) draw(performance.now());
  }
  function onWheel(ev) {
    ev.preventDefault();
    const pt = localPoint(ev);
    const factor = Math.exp(-ev.deltaY * 0.0015);
    const next = Math.min(4, Math.max(0.2, view.scale * factor));
    const k = next / view.scale;
    view = { scale: next, tx: pt.x - (pt.x - view.tx) * k, ty: pt.y - (pt.y - view.ty) * k };
    userMoved = true;
    if (reduced) draw(performance.now());
  }

  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  ro?.observe(canvas);
  resize();

  function startLoop() {
    if (reduced || raf || destroyed) return;
    raf = requestAnimationFrame(frame);
  }

  return {
    setGraph(graph) {
      sky = buildSky(graph, { seed: 1 });
      hover = null;
      active = null;
      userMoved = false;
      tip.hidden = true;
      canvas.dataset.nodes = String(sky.nodes.length);
      if (reduced) {
        settle(sky, 300);
        canvas.dataset.loop = 'idle';
      } else {
        sky.alpha = 1;
        startLoop();
      }
      fit();
      draw(performance.now());
    },
    setActiveRoute(i) {
      active = i === null || i === undefined ? null : i;
      if (reduced) draw(performance.now());
    },
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ro?.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      tip.remove();
    },
  };
}
