// Canvas drawing and interaction for the 2D graph views (browser only; all
// layout and styling decisions live in sky.js).
import { buildSky, tick, settle, hitTest, nodeStyle, nodeColor, topPeople, placeLabels, edgeStyle, routeStyle } from './sky.js';

const SURFACE = '#0e1116';
const INK = '#e8ebf2';
const DIM = 0.16; // opacity of nodes outside the highlighted level

/**
 * mountSky(canvas, {onSelect, onHover}) → {setGraph, setActiveRoute, setActiveLevel, destroy}.
 * The canvas parent should be position:relative (a tooltip is added to it).
 */
export function mountSky(canvas, { onSelect = () => {}, onHover = () => {} } = {}) {
  const ctx = canvas.getContext('2d');
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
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
  let level = null; // highlighted level (depth), or null
  let landmarks = new Set(); // people that always get a label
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
    draw();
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

  function drawNode(p) {
    const st = nodeStyle(p);
    const { x, y } = toScreen(p.x, p.y);
    const r = Math.max(2.5, st.radius * Math.min(1.4, Math.max(0.7, view.scale)));
    const faded = (active !== null && p.depth > 0 && !p.onActive) || (level !== null && p.depth > 0 && p.depth !== level);
    ctx.globalAlpha = Math.min(1, st.alpha) * (faded ? (level !== null ? DIM : 0.45) : 1);
    ctx.beginPath();
    if (st.shape === 'diamond') {
      ctx.moveTo(x, y - r * 1.25); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 1.25); ctx.lineTo(x - r, y); ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = nodeColor(p);
    ctx.fill();
    ctx.lineWidth = 1.6; // dark rim keeps overlapping nodes apart
    ctx.strokeStyle = SURFACE;
    ctx.stroke();
    if (p.depth === 0 && !p.hub) { // target ring around the selected person (or each route end)
      ctx.beginPath();
      ctx.arc(x, y, r + 5, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }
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

  function draw() {
    if (!w || !h) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = SURFACE;
    ctx.fillRect(0, 0, w, h);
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
        if (level !== null && e.a.depth !== level && e.b.depth !== level) alpha *= 0.25;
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
    for (const p of sky.nodes) drawNode(p);

    // Labels in priority order (hovered, selected person, active route, best connected); skip any that overlap.
    const many = sky.nodes.length > 40;
    const cands = [];
    for (const p of sky.nodes) {
      const dim = level !== null && p.depth > 0 && p.depth !== level;
      const want = p === hover ? 0 : p.depth === 0 && !p.hub ? 1 : dim ? 9
        : (p.onActive && !p.context) ? 2 : (landmarks.has(p) || (!many && !p.context && !p.hub)) ? 3 : 9;
      if (want < 9) cands.push({ p, want });
    }
    cands.sort((a, b) => (a.want - b.want) || (b.p.degree - a.p.degree));
    ctx.font = '600 12px system-ui, sans-serif';
    const items = cands.map(({ p }) => {
      const { x, y } = toScreen(p.x, p.y);
      const r = nodeStyle(p).radius * (p.depth === 0 ? 1.4 : 1);
      return { x, y: y - r - 13, w: ctx.measureText(p.name).width + 6, h: 16, by: y - r - (p.depth === 0 ? 12 : 7) };
    });
    placeLabels(items).forEach((ok, i) => { if (ok) label(cands[i].p.name, items[i].x, items[i].by, cands[i].p.depth === 0); });
  }

  function frame() {
    raf = 0;
    if (destroyed) return;
    if (sky && sky.alpha >= 0.01) {
      tick(sky, 2);
      if (!userMoved) fit();
    }
    draw();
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
        if (reduced) draw();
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
      if (reduced) draw();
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
    if (reduced) draw();
  }
  function onWheel(ev) {
    ev.preventDefault();
    const pt = localPoint(ev);
    const factor = Math.exp(-ev.deltaY * 0.0015);
    const next = Math.min(4, Math.max(0.2, view.scale * factor));
    const k = next / view.scale;
    view = { scale: next, tx: pt.x - (pt.x - view.tx) * k, ty: pt.y - (pt.y - view.ty) * k };
    userMoved = true;
    if (reduced) draw();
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
      landmarks = topPeople(sky);
      hover = null;
      active = null;
      level = null;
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
      draw();
    },
    setActiveLevel(d) {
      level = d === null || d === undefined ? null : d;
      if (reduced) draw();
    },
    setActiveRoute(i) {
      active = i === null || i === undefined ? null : i;
      if (reduced) draw();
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
