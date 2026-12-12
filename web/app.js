import { S } from './strings.js';
import { mountGraph } from './graph-view.js';
import { mergeRoutesGraph, edgeStyle, edgeGroup, nodeColor } from './graph-data.js';

/** Interleave node names and labelled arrows: ["A", "— spouse of →", "B"]. */
export function formatPath(resp) {
  if (!resp || typeof resp !== 'object') return [];
  if (resp.error) return [String(resp.error)];
  const nodes = resp.nodes || [];
  const steps = resp.steps || [];
  if (nodes.length === 0) return [];
  const out = [nodes[0].name];
  steps.forEach((st, i) => {
    out.push(`— ${st.label} →`);
    out.push((nodes[i + 1] || {}).name ?? '?');
  });
  return out;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---- browser-only code below ------------------------------------------------

// Names must match the data snapshot exactly; chips do nothing if one is missing.
const EXAMPLE_PAIRS = [['Tom Hanks', 'Keanu Reeves'], ['Taylor Swift', 'Barack Obama']];
const EXAMPLE_PEOPLE = ['Tom Hanks', 'Taylor Swift'];

async function getJSON(path, params) {
  const url = `${path}?${new URLSearchParams(params)}`;
  const res = await fetch(url);
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  return { ok: res.ok, status: res.status, body };
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

function personLabel(p) {
  return p.desc ? `${p.name} — ${p.desc}` : p.name;
}

/** Attach search-as-you-type suggestions (ARIA combobox: arrows, Enter, Esc); `state.person` holds the chosen person. */
function autocomplete(input, list, state) {
  let items = [];
  let results = [];
  let active = -1;
  let seq = 0;
  const close = () => {
    seq++;
    list.replaceChildren();
    items = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const choose = (p) => { state.person = p; input.value = p.name; close(); };
  const mark = (i) => {
    active = i;
    items.forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    if (i < 0) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', items[i].id);
    items[i].scrollIntoView({ block: 'nearest' });
  };
  const search = debounce(async () => {
    const q = input.value.trim();
    if (!q) { close(); return; }
    const mine = ++seq;
    const { ok, body } = await getJSON('/api/search', { q, limit: '8' });
    if (mine !== seq || !ok || !Array.isArray(body)) return;
    list.replaceChildren();
    items = [];
    active = -1;
    if (body.length === 0) list.append(el('li', { class: 'empty', text: S.noSuggestions }));
    body.forEach((p, i) => {
      const li = el('li', { role: 'option', id: `${list.id}-${i}`, 'aria-selected': 'false' },
        el('span', { class: 'sg-name', text: p.name }), el('span', { class: 'sg-desc', text: p.desc || '' }));
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); choose(p); });
      list.append(li);
      items.push(li);
    });
    input.setAttribute('aria-expanded', 'true');
    results = body;
  }, 200);
  input.addEventListener('input', () => { state.person = null; search(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (ev) => {
    if (!items.length) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); mark((active + 1) % items.length); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); mark((active - 1 + items.length) % items.length); }
    else if (ev.key === 'Escape') { close(); }
    else if (ev.key === 'Enter' && !state.person) { ev.preventDefault(); choose(results[Math.max(active, 0)]); }
  });
}

/** A Graph | List toggle; returns the buttons' container and calls onChange(mode). */
function viewToggle(onChange) {
  const wrap = el('div', { class: 'view-toggle', role: 'group', 'aria-label': S.viewLabel });
  const btns = {};
  for (const mode of ['sky', 'list']) {
    btns[mode] = el('button', { type: 'button', text: S[mode], 'aria-pressed': mode === 'sky' ? 'true' : 'false' });
    btns[mode].addEventListener('click', () => {
      for (const m of Object.keys(btns)) btns[m].setAttribute('aria-pressed', String(m === mode));
      onChange(mode);
    });
    wrap.append(btns[mode]);
  }
  return wrap;
}

function skyStage(label) {
  const canvas = el('div', { class: 'graph-canvas', role: 'img', 'aria-label': label });
  return { canvas, wrap: el('div', { class: 'sky-wrap' }, canvas) };
}

/**
 * Key to the graph: what a circle means (colour, size), then line styles. In the line list each
 * relationship group is a button that hides or shows those links (onGroups gets the hidden set).
 * kind 'routes' names the green circles "start and end" instead of "selected person".
 */
function legend(kind, nodes, onGroups) {
  const wrap = el('div', { class: 'legend-wrap' });
  const levels = el('ul', { class: 'legend', 'aria-label': S.legendNodes });
  const dot = (cls, bg, size) => {
    const sw = el('span', { class: `swatch node ${cls}` });
    sw.style.background = bg;
    if (size) { sw.style.width = `${size}px`; sw.style.height = `${size}px`; }
    return sw;
  };
  levels.append(el('li', {}, dot('', nodeColor({ depth: 0 }), 14), kind === 'routes' ? S.routeEnds : S.levelSelf));
  levels.append(el('li', {}, dot('', nodeColor({ depth: 1, degree: 30 }), 20), S.keyMany));
  levels.append(el('li', {}, dot('', nodeColor({ depth: 1, degree: 1 }), 8), S.keyFew));
  if (nodes.some((n) => n.hub)) levels.append(el('li', {}, dot('diamond', nodeColor({ hub: true })), S.keyHub));

  const lines = el('ul', { class: 'legend', 'aria-label': S.legendLines });
  const off = new Set();
  for (const [type, text] of [['sibling', S.groupFamily], ['spouse', S.groupPartner], ['cast', S.groupWork]]) {
    const swatch = el('span', { class: 'swatch' });
    swatch.style.borderTop = `3px solid ${edgeStyle(type).color}`;
    const group = edgeGroup(type);
    const btn = el('button', { type: 'button', class: 'key-item group-item', 'aria-pressed': 'true', title: S.filterHint }, swatch, text);
    btn.addEventListener('click', () => {
      if (off.has(group)) off.delete(group); else off.add(group);
      btn.setAttribute('aria-pressed', String(!off.has(group)));
      onGroups(off);
    });
    lines.append(el('li', {}, btn));
  }
  wrap.append(levels, lines);
  return wrap;
}

const LEVEL_TEXT = [S.levelSelf, S.level1, S.level2, S.level3];

/** Side panel for the selected node: who they are, a button to open their network, and who they are linked to. */
function detailPanel(getApi, { centreId, showLevel, onOpen }) {
  const box = el('section', { class: 'detail', 'aria-live': 'polite', 'aria-label': S.detailLabel });
  const show = (p) => {
    box.replaceChildren();
    if (!p) { box.append(el('p', { class: 'detail-empty', text: S.detailEmpty })); return; }
    box.append(el('h4', { class: 'detail-name', text: p.name }));
    if (p.desc) box.append(el('p', { class: 'detail-desc', text: p.desc }));
    if (p.hub) box.append(el('p', { class: 'detail-level', text: S.keyHub }));
    else if (showLevel) box.append(el('p', { class: 'detail-level', text: LEVEL_TEXT[Math.min(p.depth, 3)] }));
    if (!p.hub && p.id !== centreId) {
      box.append(el('button', { type: 'button', class: 'primary small', text: S.detailOpen, onclick: () => onOpen(p) }));
    }
    const groups = { family: [], partner: [], work: [], other: [] };
    for (const n of getApi().neighbors(p)) groups[n.group].push(n);
    for (const [g, title] of [['family', S.panelFamily], ['partner', S.panelPartner], ['work', S.panelWork], ['other', S.panelOther]]) {
      const items = groups[g];
      if (!items.length) continue;
      box.append(el('h5', { text: `${title} (${items.length})` }));
      const ul = el('ul', { class: 'detail-links' });
      for (const n of items.slice(0, 25)) {
        ul.append(el('li', {}, el('button', { type: 'button', class: 'link', text: n.other.name, onclick: () => getApi().select(n.other.id) }),
          n.label ? el('span', { class: 'rel', text: ` ${n.label}` }) : ''));
      }
      if (items.length > 25) ul.append(el('li', { class: 'rel', text: S.moreN(items.length - 25) }));
      box.append(ul);
    }
  };
  show(null);
  return { el: box, show };
}

/** Zoom buttons laid over the graph. */
function zoomControls(getApi) {
  const btn = (text, label, fn) => el('button', { type: 'button', text, 'aria-label': label, title: label, onclick: fn });
  return el('div', { class: 'sky-ui' },
    btn('+', S.zoomIn, () => getApi().zoomBy(1.4)),
    btn('−', S.zoomOut, () => getApi().zoomBy(1 / 1.4)),
    btn('⤢', S.fitAll, () => getApi().fit()));
}

/** Find-a-person box above the graph (native datalist suggestions); picking a name selects and centres them. */
let searchSeq = 0;
function graphSearch(getApi, nodes) {
  const id = `graph-find-${++searchSeq}`;
  const people = nodes.filter((n) => !n.hub);
  const input = el('input', { type: 'search', list: id, placeholder: S.findInGraph, 'aria-label': S.findInGraph, autocomplete: 'off' });
  const list = el('datalist', { id });
  for (const p of people) list.append(el('option', { value: p.name }));
  const go = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) return;
    const hit = people.find((p) => p.name.toLowerCase() === q) || people.find((p) => p.name.toLowerCase().includes(q));
    if (hit) getApi().select(hit.id);
  };
  input.addEventListener('change', go);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
  return el('div', { class: 'graph-bar' }, input, list);
}

let activeSky = null;
function mountInto(box, mounted) {
  if (activeSky && activeSky.box === box) activeSky.api.destroy();
  activeSky = { box, api: mounted };
}

function chainList(body, openNetwork) {
  const chain = el('ol', { class: 'chain' });
  formatPath(body).forEach((item, i) => {
    if (i % 2 === 1) { chain.append(el('li', { class: 'arrow', text: item })); return; }
    const node = body.nodes[i / 2];
    const content = node.hub
      ? el('span', { class: 'hub', text: node.name })
      : el('button', { type: 'button', class: 'person', text: node.name, title: node.desc || '', onclick: () => openNetwork(node) });
    chain.append(el('li', { class: node.hub ? 'node hubnode' : 'node' }, content));
  });
  return chain;
}

function renderPath(box, resp, openNetwork, contexts = []) {
  box.replaceChildren();
  if (activeSky && activeSky.box === box) { activeSky.api.destroy(); activeSky = null; }
  if (!resp.body || resp.body.error || !resp.ok) {
    box.append(el('p', { class: 'error', text: (resp.body && resp.body.error) || S.requestFailed }));
    return;
  }
  const { body } = resp;
  const routes = body.routes && body.routes.length ? body.routes : [{ degrees: body.degrees, nodes: body.nodes, steps: body.steps }];
  box.append(el('p', { class: 'degrees', text: S.degrees(body.degrees) }));

  const list = el('div', { class: 'list-view', hidden: '' });
  routes.forEach((r, i) => {
    if (routes.length > 1) list.append(el('h4', { text: S.routeN(i + 1, r.degrees) }));
    list.append(chainList(r, openNetwork));
  });

  const first = routes[0].nodes;
  const { canvas, wrap } = skyStage(S.routesSkyLabel(first[0].name, first[first.length - 1].name, routes.length));
  const merged = mergeRoutesGraph({ routes }, contexts);
  const routeList = el('ol', { class: 'route-list' });
  const panel = detailPanel(() => api, { showLevel: false, onOpen: openNetwork });
  wrap.append(zoomControls(() => api));
  const sky = el('div', { class: 'graph-layout' }, el('div', { class: 'graph-main' }, graphSearch(() => api, merged.nodes), wrap), el('div', { class: 'side' },
    el('h4', { text: S.routesHeading }), routeList, el('p', { class: 'hint', text: S.routesHint }), panel.el,
    legend('routes', merged.nodes, (g) => api.setHiddenGroups(g))));

  const toggle = viewToggle((mode) => { sky.hidden = mode !== 'sky'; list.hidden = mode !== 'list'; if (mode === 'sky') api.resize(); });
  const showListOnly = () => { sky.hidden = true; toggle.hidden = true; list.hidden = false; }; // no WebGL: the text list still works
  box.append(toggle, sky, list);

  const api = mountGraph(canvas, { onSelect: (n) => panel.show(n), onError: showListOnly });
  mountInto(box, api);
  api.setGraph(merged);
  let pinned = null;
  routes.forEach((r, i) => {
    const li = el('li', { class: 'route-item', tabindex: '0' },
      el('span', { class: 'route-dot', 'data-route': String(i) }),
      el('strong', { text: S.routeN(i + 1, r.degrees) }),
      el('span', { class: 'route-chain', text: formatPath(r).join(' ') }));
    const set = (v) => api.setActiveRoute(v === null ? pinned : v);
    li.addEventListener('mouseenter', () => set(i));
    li.addEventListener('mouseleave', () => set(null));
    li.addEventListener('focus', () => set(i));
    li.addEventListener('blur', () => set(null));
    li.addEventListener('click', () => { pinned = pinned === i ? null : i; api.setActiveRoute(pinned); });
    routeList.append(li);
  });
  box.dataset.routes = String(routes.length);
}

function renderNetwork(box, resp, openNetwork, graphResp, trail = []) {
  box.replaceChildren();
  if (activeSky && activeSky.box === box) { activeSky.api.destroy(); activeSky = null; }
  if (!resp.ok || !resp.body || resp.body.error) {
    box.append(el('p', { class: 'error', text: (resp.body && resp.body.error) || S.requestFailed }));
    return;
  }
  const b = resp.body;
  if (trail.length > 1) {
    const crumbs = el('ol', { class: 'crumbs' });
    trail.forEach((p, i) => {
      const last = i === trail.length - 1;
      crumbs.append(el('li', {}, last ? el('span', { 'aria-current': 'page', text: p.name })
        : el('button', { type: 'button', class: 'link', text: p.name, onclick: () => openNetwork(p) })));
    });
    box.append(el('nav', { class: 'crumbs-nav', 'aria-label': S.crumbsLabel }, crumbs));
  }
  box.append(el('h3', { text: S.networkOf(b.person.name) }));
  if (b.person.desc) box.append(el('p', { class: 'desc', text: b.person.desc }));

  const list = el('div', { class: 'list-view', hidden: '' });
  const dl = el('dl', { class: 'hops' });
  for (const [label, n] of [[S.hop1, b.hop1], [S.hop2, b.hop2], [S.hop3, b.hop3]]) {
    dl.append(el('dt', { text: label }), el('dd', { text: n.toLocaleString('en-US') }));
  }
  list.append(dl);
  list.append(el('h4', { text: S.byType }));
  const types = Object.entries(b.byType);
  const ul = el('ul', { class: 'types' });
  if (types.length === 0) ul.append(el('li', { text: S.none }));
  for (const [t, n] of types) ul.append(el('li', { text: `${S.typeNames[t] || t}: ${n}` }));
  list.append(ul);
  list.append(el('h4', { text: S.bridges }));
  const ol = el('ol', { class: 'bridges' });
  if (b.bridges.length === 0) ol.append(el('li', { text: S.none }));
  for (const br of b.bridges) {
    ol.append(el('li', {}, el('button', { type: 'button', class: 'person', text: br.person.name, onclick: () => openNetwork(br.person) }),
      ` ${S.reach(br.reach)}`));
  }
  list.append(ol);

  const g = graphResp && graphResp.ok && graphResp.body && !graphResp.body.error ? graphResp.body : null;
  if (!g) { list.hidden = false; box.append(list); return; }

  const { canvas, wrap } = skyStage(S.skyLabel(b.person.name, g.nodes.length));
  const panel = detailPanel(() => api, { centreId: b.person.id, showLevel: true, onOpen: openNetwork });
  wrap.append(zoomControls(() => api));
  const side = el('div', { class: 'side' });
  if (g.nodes.length <= 1) side.append(el('p', { class: 'hint', text: S.noRelationships }));
  else side.append(panel.el, el('p', { class: 'hint', text: S.skyHint }), legend('network', g.nodes, (gr) => api.setHiddenGroups(gr)));
  if (g.truncated > 0) side.append(el('p', { class: 'hint', text: S.moreStars(g.truncated) }));
  const sky = el('div', { class: 'graph-layout' }, el('div', { class: 'graph-main' }, g.nodes.length > 1 ? graphSearch(() => api, g.nodes) : '', wrap), side);
  const toggle = viewToggle((mode) => { sky.hidden = mode !== 'sky'; list.hidden = mode !== 'list'; if (mode === 'sky') api.resize(); });
  const showListOnly = () => { sky.hidden = true; toggle.hidden = true; list.hidden = false; }; // no WebGL: the text list still works
  box.append(toggle, sky, list);
  const api = mountGraph(canvas, { onSelect: (n) => panel.show(n), onError: showListOnly });
  mountInto(box, api);
  api.setGraph(g);
}

function init() {
  const $ = (id) => document.getElementById(id);
  document.title = S.title;
  document.querySelectorAll('[data-s]').forEach((n) => { n.textContent = S[n.dataset.s]; });
  document.querySelectorAll('input[type=text]').forEach((n) => { n.placeholder = S.searchPlaceholder; });

  const from = {}, to = {}, who = {};
  autocomplete($('from'), $('from-list'), from);
  autocomplete($('to'), $('to-list'), to);
  autocomplete($('who'), $('who-list'), who);

  const tabs = [['path', $('tab-path'), $('path-section')], ['network', $('tab-network'), $('network-section')]];
  function setTab(name, focus = false) {
    for (const [n, tab, panel] of tabs) {
      const on = n === name;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
      if (on && focus) tab.focus();
    }
  }
  tabs.forEach(([n, tab], i) => {
    tab.addEventListener('click', () => setTab(n));
    tab.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      setTab(tabs[(i + 1) % tabs.length][0], true);
    });
  });

  $('swap').addEventListener('click', () => {
    const a = $('from'), b = $('to');
    [a.value, b.value] = [b.value, a.value];
    [from.person, to.person] = [to.person, from.person];
  });

  async function resolve(name) {
    const { ok, body } = await getJSON('/api/search', { q: name, limit: '5' }).catch(() => ({ ok: false }));
    return ok && Array.isArray(body) ? body.find((p) => p.name === name) || null : null;
  }
  function chips(boxId, examples, onPick) {
    const box = $(boxId);
    for (const ex of examples) {
      box.append(el('button', { type: 'button', class: 'chip', text: ex.join(' & '), onclick: () => onPick(ex) }));
    }
  }
  chips('path-examples', EXAMPLE_PAIRS, async ([a, b]) => {
    const [pa, pb] = await Promise.all([resolve(a), resolve(b)]);
    if (!pa || !pb) return;
    from.person = pa; to.person = pb;
    $('from').value = pa.name; $('to').value = pb.name;
    $('path-form').requestSubmit();
  });
  chips('network-examples', EXAMPLE_PEOPLE.map((n) => [n]), async ([n]) => {
    const p = await resolve(n);
    if (p) showNetwork(p, true);
  });

  let trail = [];
  async function showNetwork(person, fresh = false) {
    const at = trail.findIndex((p) => p.id === person.id);
    if (fresh || at < 0 && trail.length === 0) trail = [person];
    else if (at >= 0) trail = trail.slice(0, at + 1);
    else trail = [...trail, person].slice(-6);
    setTab('network');
    $('who').value = person.name;
    who.person = person;
    $('network-result').textContent = S.searching;
    const types = $('network-form').elements.ntypes.value;
    const [resp, graphResp] = await Promise.all([
      getJSON('/api/network', { id: person.id, types }).catch(() => ({ ok: false })),
      getJSON('/api/graph', { id: person.id, depth: '2', limit: '300', types }).catch(() => ({ ok: false })),
    ]);
    renderNetwork($('network-result'), resp, showNetwork, graphResp, trail);
    $('network-section').classList.add('has-result');
    $('network-section').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('path-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('path-result');
    if (!from.person || !to.person) { box.replaceChildren(el('p', { class: 'error', text: S.pickFirst })); return; }
    box.textContent = S.searching;
    const types = $('path-form').elements.types.value;
    const resp = await getJSON('/api/path', { from: from.person.id, to: to.person.id, types, k: '5' }).catch(() => ({ ok: false }));
    let contexts = [];
    if (resp.ok && resp.body && !resp.body.error) {
      const ids = [from.person.id, to.person.id];
      const got = await Promise.all(ids.map((id) => getJSON('/api/graph', { id, depth: '1', limit: '40', types }).catch(() => ({ ok: false }))));
      contexts = got.filter((g) => g.ok && g.body && !g.body.error).map((g) => g.body);
    }
    renderPath(box, resp, (p) => showNetwork(p, true), contexts);
    $('path-section').classList.add('has-result');
  });

  $('network-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!who.person) { $('network-result').replaceChildren(el('p', { class: 'error', text: S.pickFirst })); return; }
    showNetwork(who.person, true);
  });

  getJSON('/api/meta', {}).then(({ ok, body }) => {
    if (ok && body) $('footer').textContent = S.footer(body.snapshot, body.people);
  }).catch(() => {});
}

if (typeof document !== 'undefined') init();
