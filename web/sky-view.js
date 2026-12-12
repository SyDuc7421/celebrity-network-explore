// Canvas drawing and interaction for the 2D graph views (browser only; all
// layout and styling decisions live in sky.js).
import { buildSky, tick, settle, hitTest, nodeStyle, nodeColor, topPeople, placeLabels, edgeStyle, edgeGroup, neighbors, routeStyle } from './sky.js';

const SURFACE = '#0e1116';
const INK = '#e8ebf2';
const ACCENT = '#9af5d4';
const DIM = 0.16; // opacity of nodes hidden by the relationship filter
const RIM = 'rgba(255, 255, 255, 0.22)';

const MIN_SCALE = 0.2;
const MAX_SCALE = 4;

/**
 * mountSky(canvas, {onSelect, onHover}) → {setGraph, setActiveRoute, setHiddenGroups,
 * select, neighbors, zoomBy, fit, destroy}. onSelect(node | null) fires when the user clicks a node
 * (or empty space, with null); select(id) does the same from code and centres the node.
 */
export function mountSky(canvas, { onSelect = () => {}, onHover = () => {} } = {}) {
  const ctx = canvas.getContext('2d');
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-keyshortcuts', '+ - 0');

  let sky = null;
  let w = 0;
  let h = 0;
  let dpr = 1;
  let view = { scale: 1, tx: 0, ty: 0 };
  let userMoved = false;
  let hover = null;
  let active = null;
  let selected = null;
  let around = new Set(); // the selected node and its direct neighbours
  let hidden = new Set(); // relationship groups switched off in the key
  let goal = null; // view the camera is easing towards
  const pointers = new Map();
  let pinch = null;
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

  // Fit the body of the graph: the furthest few percent of nodes (stragglers) may fall off screen,
  // so one far-flung person does not shrink everyone else.
  function fit() {
    if (!sky || !sky.nodes.length || !w || !h) return;
    const linked = sky.nodes.filter((p) => p.degree > 0); // unlinked people drift to the edge; they do not set the zoom
    const ns = linked.length ? linked : sky.nodes;
    const cx = ns.reduce((a, p) => a + p.x, 0) / ns.length;
    const cy = ns.reduce((a, p) => a + p.y, 0) / ns.length;
    const ds = ns.map((p) => Math.hypot(p.x - cx, p.y - cy)).sort((a, b) => a - b);
    const reach = Math.max(ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.95))], 30);
    const pad = 40;
    const scale = Math.min(2, (Math.min(w, h) / 2 - pad) / reach);
    view = { scale, tx: w / 2 - cx * scale, ty: h / 2 - cy * scale };
  }

  function zoomAt(sx, sy, factor) {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
    const k = next / view.scale;
    view = { scale: next, tx: sx - (sx - view.tx) * k, ty: sy - (sy - view.ty) * k };
    goal = null;
    userMoved = true;
    if (reduced) draw();
  }

  function centreOn(p) {
    const scale = Math.min(MAX_SCALE, Math.max(view.scale, 1.2));
    goal = { scale, tx: w / 2 - p.x * scale, ty: h / 2 - p.y * scale };
    userMoved = true;
    if (reduced) { view = goal; goal = null; draw(); }
  }

  function setSelected(p) {
    selected = p;
    around = new Set();
    if (p && sky) { around.add(p); for (const n of neighbors(sky, p)) around.add(n.other); }
    if (reduced) draw();
  }

  function drawNode(p) {
    const st = nodeStyle(p);
    const { x, y } = toScreen(p.x, p.y);
    const r = Math.max(2.5, st.radius * Math.min(1.4, Math.max(0.7, view.scale)));
    const faded = (active !== null && p.depth > 0 && !p.onActive) 
      || (selected !== null && !around.has(p)) || !p.vis;
    ctx.globalAlpha = Math.min(1, st.alpha) * (faded ? (!p.vis ? DIM : 0.45) : 1);
    ctx.beginPath();
    if (st.shape === 'diamond') {
      ctx.moveTo(x, y - r * 1.25); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 1.25); ctx.lineTo(x - r, y); ctx.closePath();
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = nodeColor(p);
    ctx.fill();
    p.sr = r; // on-screen radius, used to decide whether the name fits inside
    ctx.lineWidth = 1; // faint rim keeps neighbouring circles apart
    ctx.strokeStyle = RIM;
    ctx.stroke();
    if (p.depth === 0 && !p.hub) { // target ring around the selected person (or each route end)
      ctx.beginPath();
      ctx.arc(x, y, r + 5, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }
    if (p === selected) { // accent ring marks the node whose details are open
      ctx.beginPath();
      ctx.arc(x, y, r + 4, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = ACCENT;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Big circles carry their own name, wrapped to fit, in dark ink on the pale fill.
  const inside = (p) => !p.hub && p.sr >= 16 && p.vis && (selected === null || around.has(p)) && (active === null || p.onActive || p.depth === 0);
  function insideLabel(p) {
    const { x, y } = toScreen(p.x, p.y);
    const size = Math.min(13, Math.max(9, p.sr * 0.42));
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words = p.name.split(' ');
    const lines = [];
    let cur = '';
    for (const wd of words) {
      const t = cur ? `${cur} ${wd}` : wd;
      if (cur && ctx.measureText(t).width > p.sr * 1.7) { lines.push(cur); cur = wd; } else cur = t;
    }
    lines.push(cur);
    ctx.fillStyle = SURFACE;
    lines.forEach((ln, i) => ctx.fillText(ln, x, y + (i - (lines.length - 1) / 2) * size * 1.15));
    ctx.textBaseline = 'alphabetic';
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
    for (const p of sky.nodes) p.vis = p.depth === 0;
    for (const e of sky.edges) {
      if (e.route !== undefined && e.route === active) { e.a.onActive = true; e.b.onActive = true; }
      if (e.route !== undefined || !hidden.has(edgeGroup(e.type))) { e.a.vis = true; e.b.vis = true; }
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
        const focus = hover || selected;
        const touchesHover = focus && (e.a === focus || e.b === focus);
        alpha = touchesHover ? 0.95 : (e.a.context || e.b.context) ? 0.2 : 0.34;
        if (touchesHover) width = 1.8;
        if (active !== null) alpha *= 0.5;
        if (selected && !touchesHover) alpha *= 0.4;
        if (hidden.has(edgeGroup(e.type))) alpha *= 0.06;
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      if (hover && (e.a === hover || e.b === hover) && e.label && !hidden.has(edgeGroup(e.type))) {
        ctx.globalAlpha = 1; ctx.setLineDash([]);
        label(e.label, (a.x + b.x) / 2, (a.y + b.y) / 2 - 3, false);
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    // big circles first, small ones on top, the selected person last so it is never buried
    const order = [...sky.nodes].sort((a, b) => (a.depth === 0 && !a.hub) - (b.depth === 0 && !b.hub) || nodeStyle(b).radius - nodeStyle(a).radius);
    for (const p of order) drawNode(p);

    for (const p of sky.nodes) if (inside(p)) insideLabel(p);

    // Labels in priority order (hovered, selected person, active route, best connected); skip any that overlap.
    const many = sky.nodes.length > 40;
    const cands = [];
    for (const p of sky.nodes) {
      if (inside(p)) continue; // already named in its circle
      const want = p === hover || p === selected ? 0 : p.depth === 0 && !p.hub ? 1 : !p.vis ? 9
        : selected && around.has(p) ? 2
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
    if (goal) {
      view = {
        scale: view.scale + (goal.scale - view.scale) * 0.2,
        tx: view.tx + (goal.tx - view.tx) * 0.2,
        ty: view.ty + (goal.ty - view.ty) * 0.2,
      };
      if (Math.abs(goal.tx - view.tx) + Math.abs(goal.ty - view.ty) + Math.abs(goal.scale - view.scale) < 0.5) { view = goal; goal = null; }
    }
    draw();
    canvas.dataset.loop = 'running';
    raf = requestAnimationFrame(frame);
  }

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function onMove(ev) {
    const pt = localPoint(ev);
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, pt);
    if (pinch && pointers.size >= 2) {
      const [p1, p2] = [...pointers.values()];
      const dist = Math.max(Math.hypot(p1.x - p2.x, p1.y - p2.y), 1);
      zoomAt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, (dist / pinch.dist) * (pinch.scale / view.scale));
      return;
    }
    if (drag) {
      if (Math.hypot(pt.x - drag.x0, pt.y - drag.y0) > 4) drag.moved = true;
      if (drag.moved) {
        view.tx = drag.tx + (pt.x - drag.x0);
        view.ty = drag.ty + (pt.y - drag.y0);
        goal = null;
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
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      onHover(hit);
      if (reduced) draw();
    }
  }
  function onDown(ev) {
    const pt = localPoint(ev);
    pointers.set(ev.pointerId, pt);
    canvas.setPointerCapture?.(ev.pointerId);
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      pinch = { dist: Math.max(Math.hypot(p1.x - p2.x, p1.y - p2.y), 1), scale: view.scale };
      drag = null;
      return;
    }
    drag = { x0: pt.x, y0: pt.y, tx: view.tx, ty: view.ty, moved: false };
  }
  function onUp(ev) {
    pointers.delete(ev.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; drag = null; return; }
    const d = drag;
    drag = null;
    if (!d || d.moved || !sky) return;
    const pt = localPoint(ev);
    const wp = toWorld(pt.x, pt.y);
    const hit = hitTest(sky, wp.x, wp.y, 8 / view.scale);
    setSelected(hit);
    onSelect(hit);
  }
  function onLeave(ev) {
    if (ev && ev.pointerId !== undefined) pointers.delete(ev.pointerId);
    if (drag) return;
    hover = null;
    onHover(null);
    if (reduced) draw();
  }
  function onWheel(ev) {
    ev.preventDefault();
    const pt = localPoint(ev);
    zoomAt(pt.x, pt.y, Math.exp(-ev.deltaY * 0.0015));
  }
  function onKey(ev) {
    if (ev.key === '+' || ev.key === '=') zoomAt(w / 2, h / 2, 1.3);
    else if (ev.key === '-' || ev.key === '_') zoomAt(w / 2, h / 2, 1 / 1.3);
    else if (ev.key === '0') api.fit();
    else if (ev.key === 'Escape' && selected) { setSelected(null); onSelect(null); }
    else return;
    ev.preventDefault();
  }

  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('keydown', onKey);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  ro?.observe(canvas);
  resize();

  function startLoop() {
    if (reduced || raf || destroyed) return;
    raf = requestAnimationFrame(frame);
  }

  const api = {
    setGraph(graph) {
      sky = buildSky(graph, { seed: 1 });
      landmarks = topPeople(sky);
      hover = null;
      active = null;
      selected = null;
      around = new Set();
      goal = null;
      userMoved = false;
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
    setHiddenGroups(groups) {
      hidden = new Set(groups);
      if (reduced) draw();
    },
    neighbors: (p) => (sky ? neighbors(sky, p) : []),
    /** Select a person by id (or clear with null) and bring them to the middle of the view. */
    select(id) {
      const p = id === null || id === undefined || !sky ? null : sky.index.get(id) || null;
      setSelected(p);
      if (p) centreOn(p);
      onSelect(p);
    },
    zoomBy: (f) => zoomAt(w / 2, h / 2, f),
    fit() {
      userMoved = false;
      goal = null;
      fit();
      draw();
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
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('keydown', onKey);
    },
  };
  return api;
}
