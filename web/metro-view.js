// Draws metroLayout() as SVG (browser only). People are stations you can open; the film, band or
// team between two people sits on the line as a small sign.
import { metroLayout } from './metro.js';

const NS = 'http://www.w3.org/2000/svg';
const MAX_HUB_CHARS = 26;

function svg(tag, attrs = {}, ...children) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) e.append(c);
  return e;
}
const titled = (text) => svg('title', {}, text);
const short = (s) => (s.length > MAX_HUB_CHARS ? `${s.slice(0, MAX_HUB_CHARS - 1)}…` : s);

/**
 * mountMetro(container, routes, {onOpen(person), onLane(i | null), label}) → {highlight(i | null), destroy()}.
 * onLane fires when the pointer enters or leaves a line, so the caller can keep its route list in step.
 */
export function mountMetro(container, routes, { onOpen = () => {}, onLane = () => {}, label = '' } = {}) {
  let lastWidth = -1;
  let active = null;
  let first = true;

  function station(x, y, node, color, end) {
    const g = svg('g', { class: end ? 'stop end' : 'stop person', tabindex: '0', role: 'button', 'aria-label': `Open the network of ${node.name}` });
    g.append(titled(node.desc ? `${node.name}: ${node.desc}` : node.name));
    if (end) {
      g.append(svg('circle', { cx: x, cy: y, r: 19, class: 'end-ring' }), svg('circle', { cx: x, cy: y, r: 12, class: 'end-dot' }));
    } else {
      g.append(svg('circle', { cx: x, cy: y, r: 7.5, class: 'dot', stroke: color }));
    }
    const off = end ? 34 : 22;
    g.append(svg('text', { x, y: y + off, 'text-anchor': 'middle' }, node.name));
    const open = () => onOpen(node);
    g.addEventListener('click', open);
    g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
    return g;
  }

  // Signs sit above the line and people's names below it, so the two never compete for space.
  function sign(x, y, stop, color) {
    const g = svg('g', { class: 'stop hub' });
    g.append(titled(stop.label));
    const text = svg('text', { x, y: y - 14, 'text-anchor': 'middle' }, short(stop.label));
    const box = svg('rect', { rx: 9, stroke: color });
    g.append(box, text);
    return { g, text, box };
  }

  function draw() {
    const w = container.clientWidth;
    if (!w || w === lastWidth) return;
    lastWidth = w;
    const m = metroLayout(routes, { width: w });
    const root = svg('svg', { viewBox: `0 0 ${m.width} ${m.height}`, width: m.width, height: m.height, role: 'img', 'aria-label': label, class: first ? 'intro' : '' });
    const signs = [];
    m.lanes.forEach((lane) => {
      const g = svg('g', { class: 'lane', 'data-route': String(lane.route) });
      g.style.setProperty('--i', lane.route);
      g.append(svg('path', { d: lane.d, stroke: lane.color, 'stroke-width': lane.width, pathLength: 1, class: 'line' }));
      for (const s of lane.stops) {
        if (s.kind === 'person') g.append(station(s.x, s.y, s.node, lane.color, false));
        else { const sg = sign(s.x, s.y, s, lane.color); g.append(sg.g); signs.push(sg); }
      }
      g.addEventListener('mouseenter', () => onLane(lane.route));
      g.addEventListener('mouseleave', () => onLane(null));
      root.append(g);
    });
    if (m.start) root.append(station(m.start.x, m.start.y, m.start.node, '', true), station(m.end.x, m.end.y, m.end.node, '', true));
    container.replaceChildren(root);
    for (const { text, box } of signs) { // size each sign to its text once it is in the page
      const b = text.getBBox();
      box.setAttribute('x', b.x - 8); box.setAttribute('y', b.y - 4);
      box.setAttribute('width', b.width + 16); box.setAttribute('height', b.height + 8);
    }
    first = false;
    api.highlight(active);
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => requestAnimationFrame(draw)) : null;
  ro?.observe(container);

  const api = {
    highlight(i) {
      active = i === null || i === undefined ? null : i;
      const root = container.querySelector('svg');
      if (!root) return;
      root.toggleAttribute('data-active', active !== null);
      root.querySelectorAll('.lane').forEach((g) => g.classList.toggle('on', Number(g.dataset.route) === active));
    },
    destroy() { ro?.disconnect(); },
  };
  draw();
  return api;
}
