// WebGL (three.js) night sky: orbit, zoom, drag stars. Browser only; layout and
// styling decisions live in sky.js. Same API as sky-view.js's mountSky.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { buildSky, tick, reheat, nodeStyle, nodeColor, edgeStyle } from './sky.js';

const SURFACE = 0x0b1020;
const INK = 0xe8ecff;
const FOV = 55;
const STAR_COUNT = 500;
const NODE_SCALE = 0.9; // nodeStyle radii are canvas pixels; world units are a bit smaller
const FLARE_TOP = 0.9; // the brightest tenth of the people get a diffraction flare
const FLARE_MIN_DEGREE = 4;
const DRAG_PX = 4;

function texture(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  return new THREE.CanvasTexture(c);
}

// Tight halo: bright core falling off fast, so stars stay crisp instead of fuzzy discs.
const haloTexture = () => texture(64, (g, n) => {
  const grad = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.14)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, n, n);
});

// Four-point diffraction spikes, like a bright star in a telescope photo.
const flareTexture = () => texture(128, (g, n) => {
  g.translate(n / 2, n / 2);
  for (let i = 0; i < 2; i++) {
    const grad = g.createLinearGradient(-n / 2, 0, n / 2, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(-n / 2, -1.2, n, 2.4);
    g.rotate(Math.PI / 2);
  }
});

const ringTexture = () => texture(128, (g, n) => {
  g.strokeStyle = '#fff';
  g.lineWidth = 3.5;
  g.beginPath();
  g.arc(n / 2, n / 2, n / 2 - 6, 0, Math.PI * 2);
  g.stroke();
});

function starField() {
  let a = 12345; // deterministic, same LCG as the canvas sky
  const r = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const pos = new Float32Array(STAR_COUNT * 3);
  for (let i = 0; i < STAR_COUNT; i++) {
    const z = 2 * r() - 1;
    const th = r() * Math.PI * 2;
    const rad = 2600 * (0.8 + 0.4 * r());
    const k = Math.sqrt(1 - z * z);
    pos.set([rad * k * Math.cos(th), rad * k * Math.sin(th), rad * z], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: INK, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.55, fog: false });
  return new THREE.Points(geo, mat);
}

/**
 * mountSky3D(canvas, {onSelect, onHover, labels}) → {setGraph, setActiveRoute, destroy}.
 * The canvas parent should be position:relative (labels, tooltip and buttons are added to it).
 * Throws if WebGL is unavailable; the caller falls back to the 2D canvas.
 */
export function mountSky3D(canvas, { onSelect = () => {}, onHover = () => {}, labels = {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor(SURFACE);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(SURFACE, 100, 1000);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 8000);
  const parent = canvas.parentElement;

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'sky3d-labels';
  parent.append(labelRenderer.domElement);

  const tip = document.createElement('div');
  tip.className = 'sky-tip';
  tip.hidden = true;
  parent.append(tip);

  const halo = haloTexture();
  const flare = flareTexture();
  const ring = ringTexture();
  const sphereGeo = new THREE.SphereGeometry(1, 20, 14);
  const diamondGeo = new THREE.OctahedronGeometry(1.25, 0);
  scene.add(starField());

  // Registered before OrbitControls so a press on a star can switch the orbit off first.
  canvas.addEventListener('pointerdown', onDown);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.6;
  controls.minDistance = 40;
  controls.maxDistance = 4000;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.5;

  let sky = null;
  let objs = []; // per node: {node, mesh, core, size, halo, flare, ring, marker, label, phase}
  let objOf = new Map();
  let groups = []; // per line style: {style, lines, pos, col, edges}
  let neighbours = new Map();
  let hover = null;
  let drag = null;
  let userMoved = false;
  let w = 0;
  let h = 0;
  let destroyed = false;
  let graphGroup = null;

  controls.addEventListener('start', () => { userMoved = true; controls.autoRotate = false; });

  // ---- scene building -------------------------------------------------------

  function clearGraph() {
    if (!graphGroup) return;
    scene.remove(graphGroup);
    graphGroup.traverse((o) => {
      if (o.material) o.material.dispose();
      if (o.geometry && o.geometry !== sphereGeo && o.geometry !== diamondGeo) o.geometry.dispose();
      if (o.isCSS2DObject) o.element.remove();
    });
    graphGroup = null;
    objs = [];
    objOf = new Map();
    groups = [];
  }

  function buildGraph() {
    clearGraph();
    graphGroup = new THREE.Group();
    scene.add(graphGroup);
    const degrees = sky.nodes.filter((p) => !p.hub && !p.context).map((p) => p.degree).sort((x, y) => x - y);
    const flareMin = Math.max(FLARE_MIN_DEGREE, degrees[Math.floor(degrees.length * FLARE_TOP)] || 0);
    const sprite = (map, color, opacity, scale) => {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));
      sp.scale.setScalar(scale);
      graphGroup.add(sp);
      return sp;
    };
    for (const node of sky.nodes) {
      const st = nodeStyle(node);
      const color = new THREE.Color(nodeColor(node));
      const alpha = Math.min(1, st.alpha);
      const size = Math.max(1.6, st.radius * NODE_SCALE); // pick radius
      const core = node.hub ? size * 0.5 : size; // hubs are a small dot inside an orbit ring
      const mesh = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha }));
      mesh.scale.setScalar(core);
      graphGroup.add(mesh);
      const o = { node, mesh, core, size, marker: null, phase: node.id * 1.7 };
      if (node.hub) o.ring = sprite(ring, color, 0.5 * alpha, size * 2.6);
      else if (!node.context) { o.halo = sprite(halo, color, 0.5 * alpha, size * 5); o.haloBase = 0.5 * alpha; }
      if (!node.hub && !node.context && (node.depth === 0 || node.degree >= flareMin)) {
        o.flare = sprite(flare, color, 0.6, size * (node.depth === 0 ? 14 : 10));
      }
      const el = document.createElement('div');
      el.className = node.depth === 0 ? 'sky3d-label centre' : 'sky3d-label';
      const text = document.createElement('span');
      text.textContent = node.name;
      el.append(text);
      o.label = new CSS2DObject(el);
      graphGroup.add(o.label);
      objs.push(o);
      objOf.set(node, o);
    }

    const byStyle = new Map();
    for (const e of sky.edges) {
      const style = edgeStyle(e.type);
      if (!byStyle.has(style)) byStyle.set(style, []);
      byStyle.get(style).push(e);
    }
    for (const [style, edges] of byStyle) {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(edges.length * 6);
      const col = new Float32Array(edges.length * 6);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const dashed = style.dash.length > 0;
      const mat = dashed
        ? new THREE.LineDashedMaterial({ vertexColors: true, dashSize: style.dash[0] * 1.3, gapSize: style.dash[1] * 1.3 })
        : new THREE.LineBasicMaterial({ vertexColors: true });
      const lines = new THREE.LineSegments(geo, mat);
      lines.frustumCulled = false;
      graphGroup.add(lines);
      groups.push({ style, lines, pos, col, edges, base: new THREE.Color(style.color), dashed });
    }

    neighbours = new Map(sky.nodes.map((p) => [p, new Set()]));
    for (const e of sky.edges) { neighbours.get(e.a).add(e.b); neighbours.get(e.b).add(e.a); }
  }

  // ---- per-frame sync -------------------------------------------------------

  function syncScene() {
    const many = sky.nodes.length > 40;
    const t = performance.now();
    for (const o of objs) {
      const { node, mesh, label } = o;
      mesh.position.set(node.x, node.y, node.z);
      const hot = node === hover;
      mesh.scale.setScalar(o.core * (hot ? 1.25 : 1));
      for (const sp of [o.halo, o.flare, o.ring]) if (sp) sp.position.copy(mesh.position);
      if (o.halo) o.halo.material.opacity = o.haloBase * (0.9 + 0.1 * Math.sin(t / 900 + o.phase)); // slow shimmer
      // Reticle: white ring on hover, gold ring while a star is pinned in place.
      if (hot || node.pinned) {
        if (!o.marker) {
          o.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: ring, transparent: true, depthWrite: false }));
          graphGroup.add(o.marker);
        }
        o.marker.material.color.set(hot ? 0xffffff : 0xffe9a8);
        o.marker.material.opacity = hot ? 0.95 : 0.7;
        o.marker.scale.setScalar(o.size * (hot ? 3.8 : 3.2));
        o.marker.position.copy(mesh.position);
      }
      if (o.marker) o.marker.visible = hot || !!node.pinned;
      label.position.set(node.x, node.y, node.z);
      const near = hover && neighbours.get(hover).has(node);
      label.visible = hot || node.depth === 0 || near || (!many && !node.context);
    }
    for (const g of groups) {
      let k = 0;
      for (const e of g.edges) {
        const touches = hover && (e.a === hover || e.b === hover);
        let level = (e.a.context || e.b.context) ? 0.3 : 0.55;
        if (hover) level = touches ? 1 : level * 0.45;
        g.pos[k] = e.a.x; g.pos[k + 1] = e.a.y; g.pos[k + 2] = e.a.z;
        g.pos[k + 3] = e.b.x; g.pos[k + 4] = e.b.y; g.pos[k + 5] = e.b.z;
        for (const o of [0, 3]) {
          g.col[k + o] = g.base.r * level; g.col[k + o + 1] = g.base.g * level; g.col[k + o + 2] = g.base.b * level;
        }
        k += 6;
      }
      g.lines.geometry.attributes.position.needsUpdate = true;
      g.lines.geometry.attributes.color.needsUpdate = true;
      if (g.dashed) g.lines.computeLineDistances();
    }
  }

  const sphere = { center: new THREE.Vector3(), radius: 0 };
  const centre = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const want = new THREE.Vector3();

  function bounds() { // bounding sphere of every star, no allocation
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const p of sky.nodes) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    sphere.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    let r2 = 0;
    for (const p of sky.nodes) r2 = Math.max(r2, sphere.center.distanceToSquared(tmp.set(p.x, p.y, p.z)));
    sphere.radius = Math.sqrt(r2);
    return sphere;
  }

  function fitDistance(s) {
    return Math.max(150, (s.radius * 1.15) / Math.sin(THREE.MathUtils.degToRad(FOV / 2)));
  }

  // Move the camera toward a view that frames the whole sky; snap=true jumps there.
  function fit(snap, s) {
    if (!sky || !sky.nodes.length) return;
    centre.copy(s.center);
    const dist = fitDistance(s);
    dir.copy(camera.position).sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0.35, 0.28, 1);
    dir.normalize();
    want.copy(centre).addScaledVector(dir, dist);
    const t = snap ? 1 : 0.08;
    controls.target.lerp(centre, t);
    camera.position.lerp(want, t);
  }

  function zoom(factor) {
    dir.copy(camera.position).sub(controls.target).multiplyScalar(factor);
    camera.position.copy(controls.target).add(dir);
    userMoved = true;
    controls.autoRotate = false;
  }

  function updateFog(s) {
    const d = camera.position.distanceTo(controls.target);
    scene.fog.near = d * 0.7;
    scene.fog.far = d * 2.4 + s.radius;
  }

  function frame() {
    if (destroyed) return;
    if (w && h && sky) {
      if (sky.alpha >= 0.01) tick(sky, 2);
      const s = bounds();
      if (!userMoved && !drag) fit(false, s);
      controls.update();
      updateFog(s);
      syncScene();
      renderer.render(scene, camera);
      labelRenderer.render(scene, camera);
    }
  }

  // ---- picking and dragging -------------------------------------------------

  const ndc = new THREE.Vector2();
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane();
  const hitPoint = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  const setNdc = (pt) => ndc.set((pt.x / w) * 2 - 1, -(pt.y / h) * 2 + 1);

  // Nearest star to the pointer in screen space (generous radius: easy on touch).
  function pick(pt) {
    let best = null;
    let bestScore = Infinity;
    const pxPerUnit = (h / 2) / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    for (const o of objs) {
      tmp.set(o.node.x, o.node.y, o.node.z).project(camera);
      if (tmp.z > 1) continue;
      const sx = (tmp.x + 1) / 2 * w;
      const sy = (1 - tmp.y) / 2 * h;
      const dist = camera.position.distanceTo(o.mesh.position);
      const reach = (o.size * pxPerUnit) / Math.max(dist, 1) + 9;
      const d = Math.hypot(sx - pt.x, sy - pt.y);
      if (d <= reach && d - reach < bestScore) { best = o.node; bestScore = d - reach; }
    }
    return best;
  }

  function showTip(p, pt) {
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
    const pw = parent.clientWidth;
    tip.style.left = `${Math.min(Math.max(pt.x + 14, 4), Math.max(4, pw - tip.offsetWidth - 4))}px`;
    tip.style.top = `${Math.max(4, pt.y + 14)}px`;
  }

  function setHover(p) {
    if (p === hover) return;
    hover = p;
    canvas.style.cursor = p ? (drag ? 'grabbing' : 'pointer') : 'grab';
    onHover(p);
  }

  function onDown(ev) {
    if (!sky || ev.button !== 0) return;
    const pt = localPoint(ev);
    const hit = pick(pt);
    if (!hit) return;
    const centreStar = sky.single && hit.depth === 0; // the centre is anchored at the origin
    drag = { node: hit, x0: pt.x, y0: pt.y, moved: false, movable: !centreStar };
    if (!drag.movable) return; // click-only: let the orbit controls see the press too
    controls.enabled = false;
    camera.getWorldDirection(tmp);
    plane.setFromNormalAndCoplanarPoint(tmp, hitPoint.set(hit.x, hit.y, hit.z));
    setNdc(pt);
    ray.setFromCamera(ndc, camera);
    if (ray.ray.intersectPlane(plane, tmp)) offset.copy(tmp).sub(hitPoint);
    else offset.set(0, 0, 0);
    canvas.setPointerCapture?.(ev.pointerId);
    canvas.style.cursor = 'grabbing';
  }

  function onMove(ev) {
    if (!sky) return;
    const pt = localPoint(ev);
    if (drag && Math.hypot(pt.x - drag.x0, pt.y - drag.y0) > DRAG_PX) drag.moved = true;
    if (drag && drag.movable) {
      if (!drag.moved) return;
      tip.hidden = true;
      setNdc(pt);
      ray.setFromCamera(ndc, camera);
      if (ray.ray.intersectPlane(plane, tmp)) {
        const n = drag.node;
        n.x = tmp.x - offset.x; n.y = tmp.y - offset.y; n.z = tmp.z - offset.z;
        n.pinned = true;
        reheat(sky, 0.35); // neighbours drift to follow
      }
      return;
    }
    if (ev.buttons) return; // orbiting or panning
    const hit = pick(pt);
    setHover(hit);
    showTip(hit, pt);
  }

  function onUp() {
    const d = drag;
    drag = null;
    controls.enabled = true;
    canvas.style.cursor = hover ? 'pointer' : 'grab';
    if (d && !d.moved) onSelect(d.node);
  }

  function onDouble(ev) {
    if (!sky) return;
    const hit = pick(localPoint(ev));
    if (hit && hit.pinned) { hit.pinned = false; reheat(sky, 0.5); }
  }

  function onLeave() {
    if (drag) return;
    setHover(null);
    tip.hidden = true;
  }

  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('dblclick', onDouble);

  // ---- zoom buttons ---------------------------------------------------------

  const ui = document.createElement('div');
  ui.className = 'sky-ui';
  for (const [text, label, act] of [
    ['+', labels.zoomIn || 'Zoom in', () => zoom(0.8)],
    ['−', labels.zoomOut || 'Zoom out', () => zoom(1.25)],
    ['⌖', labels.fit || 'Fit all', () => { userMoved = false; controls.autoRotate = false; }],
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', act);
    ui.append(b);
  }
  parent.append(ui);

  // ---- size and lifecycle ---------------------------------------------------

  function resize() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    labelRenderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  ro?.observe(canvas);
  resize();
  renderer.setAnimationLoop(frame);
  canvas.dataset.loop = 'running';
  canvas.dataset.mode = '3d';

  return {
    setGraph(graph) {
      sky = buildSky(graph, { seed: 1, dims: 3 });
      sky.alpha = 1;
      tick(sky, 100); // most of the cooling up front, so the first frame is already close to its final size
      hover = null;
      drag = null;
      userMoved = false;
      controls.autoRotate = true;
      tip.hidden = true;
      buildGraph();
      camera.position.set(0.35, 0.28, 1).multiplyScalar(450);
      controls.target.set(0, 0, 0);
      controls.update();
      canvas.dataset.nodes = String(sky.nodes.length);
    },
    setActiveRoute() {}, // routes are drawn by the 2D sky
    destroy() {
      destroyed = true;
      renderer.setAnimationLoop(null);
      ro?.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dblclick', onDouble);
      controls.dispose();
      clearGraph();
      sphereGeo.dispose();
      diamondGeo.dispose();
      halo.dispose();
      flare.dispose();
      ring.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      labelRenderer.domElement.remove();
      tip.remove();
      ui.remove();
    },
  };
}
