// Browser side of the graph: graphology holds the data, ForceAtlas2 + noverlap place it, Sigma draws it.
// Needs the vendored globals `graphology`, `GraphologyLayouts` and `Sigma` (see index.html).
// All data and colour decisions live in graph-data.js.
import { buildGraphData, neighborsOf, routeStyle } from './graph-data.js';

const SURFACE = '#0e1116';
const MIN_RATIO = 0.03;
const MAX_RATIO = 4;

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
/** `hex` mixed towards the surface colour by t (0 = unchanged, 1 = invisible): the dark theme's way to fade. */
function fade(hex, t) {
  const [r, g, b] = rgb(hex);
  const [sr, sg, sb] = rgb(SURFACE);
  return `#${hex2(r + (sr - r) * t)}${hex2(g + (sg - g) * t)}${hex2(b + (sb - b) * t)}`;
}

/**
 * mountGraph(container, {onSelect, onHover, onError}) → {setGraph, setActiveRoute, setHiddenGroups, select,
 * neighbors, zoomBy, fit, resize, destroy}. Callbacks receive {id, name, desc, hub, depth, degree, context}
 * (id is the API id) or null. onError(err) fires if Sigma cannot start (no WebGL).
 */
export function mountGraph(container, { onSelect = () => {}, onHover = () => {}, onError = () => {} } = {}) {
  let renderer = null;
  let graph = null;
  let data = null;
  let selected = null; // key of the selected node
  let around = new Set();
  let hidden = new Set(); // relationship groups switched off
  let activeRoute = null;
  let destroyed = false;

  container.tabIndex = 0;
  container.setAttribute('aria-keyshortcuts', '+ - 0');

  const person = (key) => {
    const a = graph.getNodeAttributes(key);
    return { id: a.id, name: a.label, desc: a.desc, hub: a.hub, depth: a.depth, degree: a.degree, context: a.context };
  };

  /** Recolour everything for the current selection, route and filter. Fading = blending with the surface. */
  function applyLook() {
    if (!graph || !renderer) return;
    const live = new Set();
    for (const e of data.edges) {
      if (e.route === undefined && hidden.has(e.group)) continue;
      live.add(e.source); live.add(e.target);
    }
    const onRoute = new Set();
    if (activeRoute !== null) for (const e of data.edges) if (e.route === activeRoute) { onRoute.add(e.source); onRoute.add(e.target); }
    for (const p of data.nodes) {
      const faded = (selected !== null && !around.has(p.key) && !(p.depth === 0 && !p.hub))
        || (p.depth > 0 && !live.has(p.key))
        || (activeRoute !== null && p.depth > 0 && !onRoute.has(p.key));
      graph.setNodeAttribute(p.key, 'color', faded ? fade(p.color, 0.8) : p.color);
      graph.setNodeAttribute(p.key, 'faded', faded);
      graph.setNodeAttribute(p.key, 'forceLabel', p.key === selected || (selected !== null && around.has(p.key)) || (p.depth === 0 && !p.hub));
    }
    for (const e of data.edges) {
      let t;
      if (e.route !== undefined) {
        const st = routeStyle(e.route, activeRoute === null || activeRoute === e.route);
        t = 1 - st.opacity;
      } else if (hidden.has(e.group)) t = 1;
      else if (selected !== null) t = e.source === selected || e.target === selected ? 0.05 : 0.9;
      else t = 0.62;
      graph.setEdgeAttribute(e.key, 'color', t >= 1 ? SURFACE : fade(e.color, t));
    }
    renderer.refresh({ skipIndexation: true });
  }

  function setSelected(key) {
    selected = key;
    around = new Set();
    if (key !== null) {
      around.add(key);
      for (const nb of neighborsOf(data, key)) around.add(nb.key);
    }
    applyLook();
  }

  function layout() {
    const { forceAtlas2, noverlap } = GraphologyLayouts;
    if (graph.order > 1) {
      forceAtlas2.assign(graph, { iterations: 300, settings: { ...forceAtlas2.inferSettings(graph), barnesHutOptimize: true } });
      // Spread to a size where Sigma's pixel-sized circles fit, so noverlap (which works in the same
      // units as x/y) can use each circle's pixel size directly.
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      graph.forEachNode((k, a) => { minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y); });
      const extent = Math.max(maxX - minX, maxY - minY, 1e-6);
      const k = (34 * Math.sqrt(graph.order)) / extent;
      graph.forEachNode((key, a) => { graph.mergeNodeAttributes(key, { x: a.x * k, y: a.y * k }); });
      noverlap.assign(graph, { maxIterations: 300, settings: { margin: 3, ratio: 1.05 } });
    }
    if (data.single) { // keep the selected person at the middle of the picture
      const c = data.nodes.find((p) => p.depth === 0 && !p.hub);
      if (c) {
        const { x, y } = graph.getNodeAttributes(c.key);
        graph.forEachNode((key, a) => { graph.mergeNodeAttributes(key, { x: a.x - x, y: a.y - y }); });
      }
    }
  }

  /** Camera state that frames `keys` (default: everyone with a link; unlinked people drift to the edge). */
  function frame(keys) {
    const pts = keys.map((k) => renderer.getNodeDisplayData(k)).filter(Boolean);
    if (!pts.length) return { x: 0.5, y: 0.5, ratio: 1 };
    const xs = pts.map((p) => p.x).sort((a, b) => a - b);
    const ys = pts.map((p) => p.y).sort((a, b) => a - b);
    const lo = (v) => v[Math.floor(v.length * 0.03)];
    const hi = (v) => v[Math.min(v.length - 1, Math.floor(v.length * 0.97))];
    const span = Math.max(hi(xs) - lo(xs), hi(ys) - lo(ys), 0.02);
    return { x: (lo(xs) + hi(xs)) / 2, y: (lo(ys) + hi(ys)) / 2, ratio: Math.min(MAX_RATIO, span * 1.15) };
  }

  function fitState() {
    const linked = data.nodes.filter((p) => p.degree > 0).map((p) => p.key);
    return frame(linked.length ? linked : data.nodes.map((p) => p.key));
  }

  const api = {
    setGraph(g) {
      renderer?.kill();
      renderer = null;
      selected = null;
      around = new Set();
      activeRoute = null;
      hidden = new Set();
      data = buildGraphData(g, { seed: 1 });
      graph = new graphology.Graph({ multi: true });
      for (const p of data.nodes) {
        graph.addNode(p.key, { x: p.x, y: p.y, size: p.size, color: p.color, label: p.label, id: p.id, desc: p.desc, hub: p.hub, depth: p.depth, context: p.context, degree: p.degree, forceLabel: p.depth === 0 && !p.hub });
      }
      for (const e of data.edges) graph.addEdgeWithKey(e.key, e.source, e.target, { size: e.size, color: e.color, type: e.type, group: e.group, route: e.route });
      layout();
      try {
        const { sdfCircle, sdfDiamond } = Sigma.rendering;
        renderer = new Sigma(graph, container, {
          primitives: { nodes: { shapes: [sdfCircle(), sdfDiamond()] } },
          styles: {
            stage: { background: SURFACE },
            nodes: [
              Sigma.DEFAULT_STYLES.nodes,
              { color: { attribute: 'color' }, size: { attribute: 'size' }, labelColor: '#e8ebf2' },
              { matchData: 'hub', cases: { true: { shape: 'diamond' } } },
              { matchData: 'forceLabel', cases: { true: { labelVisibility: 'visible' } } },
              { matchData: 'faded', cases: { true: { labelVisibility: 'hidden' } } }, // a faded node has no name competing with the highlighted ones
              { when: (_a, st) => st.isHovered, then: { labelVisibility: 'visible' } },
            ],
            edges: [Sigma.DEFAULT_STYLES.edges, { color: { attribute: 'color' }, size: { attribute: 'size' } }],
          },
          settings: { labelDensity: 0.6, labelRenderedSizeThreshold: 9, allowInvalidContainer: true }, // the List view hides the container; resizing the window then must not throw
        });
      } catch (err) {
        renderer = null;
        onError(err);
        return;
      }
      if (destroyed) { renderer.kill(); return; }
      renderer.on('clickNode', ({ node }) => { setSelected(node); onSelect(person(node)); });
      renderer.on('clickStage', () => { if (selected !== null) { setSelected(null); onSelect(null); } });
      renderer.on('enterNode', ({ node }) => onHover(person(node)));
      renderer.on('leaveNode', () => onHover(null));
      applyLook();
      renderer.getCamera().setState(fitState());
    },
    setActiveRoute(i) {
      activeRoute = i === null || i === undefined ? null : i;
      applyLook();
    },
    setHiddenGroups(groups) {
      hidden = new Set(groups);
      applyLook();
    },
    neighbors(p) {
      if (!data) return [];
      return neighborsOf(data, String(p.id)).map((n) => ({ other: person(n.key), type: n.type, label: n.label, group: n.group }));
    },
    /** Select a person by API id (or clear with null) and bring them to the middle of the view. */
    select(id) {
      if (!renderer) return;
      const key = id === null || id === undefined ? null : String(id);
      if (key !== null && !graph.hasNode(key)) return;
      setSelected(key);
      if (key !== null) {
        const d = renderer.getNodeDisplayData(key);
        const cam = renderer.getCamera();
        cam.animate({ x: d.x, y: d.y, ratio: Math.min(cam.getState().ratio, 0.5) }, { duration: 350 });
      }
      onSelect(key === null ? null : person(key));
    },
    zoomBy(f) {
      if (!renderer) return;
      const cam = renderer.getCamera();
      cam.animate({ ratio: Math.min(MAX_RATIO, Math.max(MIN_RATIO, cam.getState().ratio / f)) }, { duration: 200 });
    },
    fit() {
      if (renderer) renderer.getCamera().animate(fitState(), { duration: 300 });
    },
    resize() {
      if (!renderer) return;
      renderer.resize();
      renderer.refresh();
    },
    destroy() {
      destroyed = true;
      renderer?.kill();
      renderer = null;
      container.removeEventListener('keydown', onKey);
    },
  };

  function onKey(ev) {
    if (ev.key === '+' || ev.key === '=') api.zoomBy(1.4);
    else if (ev.key === '-' || ev.key === '_') api.zoomBy(1 / 1.4);
    else if (ev.key === '0') api.fit();
    else if (ev.key === 'Escape' && selected !== null) { setSelected(null); onSelect(null); }
    else return;
    ev.preventDefault();
  }
  container.addEventListener('keydown', onKey);
  return api;
}
