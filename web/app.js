import { S } from './strings.js';
import { mountSky } from './sky-view.js';
import { mergeRoutesGraph, edgeStyle } from './sky.js';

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

/** Attach search-as-you-type suggestions; `state.person` holds the chosen person. */
function autocomplete(input, list, state) {
  const search = debounce(async () => {
    const q = input.value.trim();
    list.replaceChildren();
    if (!q) return;
    const { ok, body } = await getJSON('/api/search', { q, limit: '8' });
    if (!ok || !Array.isArray(body)) return;
    if (body.length === 0) list.append(el('li', { class: 'empty', text: S.noSuggestions }));
    for (const p of body) {
      list.append(el('li', {}, el('button', {
        type: 'button', text: personLabel(p),
        onclick: () => { state.person = p; input.value = p.name; list.replaceChildren(); },
      })));
    }
  }, 200);
  input.addEventListener('input', () => { state.person = null; search(); });
}

/** A Sky | List toggle; returns the buttons' container and calls onChange(mode). */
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
  const canvas = el('canvas', { class: 'sky-canvas', role: 'img', 'aria-label': label });
  return { canvas, wrap: el('div', { class: 'sky-wrap' }, canvas) };
}

function legend() {
  const ul = el('ul', { class: 'legend', 'aria-label': S.legendHeading });
  for (const [type, text] of [['sibling', S.groupFamily], ['spouse', S.groupPartner], ['cast', S.groupWork]]) {
    const st = edgeStyle(type);
    const dash = st.dash.length ? `${st.dash[0]}px ${st.dash[1]}px` : '';
    const swatch = el('span', { class: 'swatch' });
    swatch.style.borderTop = `3px ${st.dash.length && st.dash[0] < 4 ? 'dotted' : st.dash.length ? 'dashed' : 'solid'} ${st.color}`;
    swatch.title = dash;
    ul.append(el('li', {}, swatch, text));
  }
  return ul;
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
  const routeList = el('ol', { class: 'route-list' });
  const sky = el('div', { class: 'routes-layout' }, wrap, el('div', { class: 'route-side' },
    el('h4', { text: S.routesHeading }), routeList, el('p', { class: 'hint', text: S.routesHint }), legend()));

  const toggle = viewToggle((mode) => { sky.hidden = mode !== 'sky'; list.hidden = mode !== 'list'; });
  box.append(toggle, sky, list);

  const api = mountSky(canvas, { onSelect: (n) => { if (!n.hub) openNetwork(n); } });
  mountInto(box, api);
  const merged = mergeRoutesGraph({ routes }, contexts);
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

function renderNetwork(box, resp, openNetwork, graphResp) {
  box.replaceChildren();
  if (activeSky && activeSky.box === box) { activeSky.api.destroy(); activeSky = null; }
  if (!resp.ok || !resp.body || resp.body.error) {
    box.append(el('p', { class: 'error', text: (resp.body && resp.body.error) || S.requestFailed }));
    return;
  }
  const b = resp.body;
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
  const sky = el('div', { class: 'sky-panel' }, wrap);
  if (g.nodes.length <= 1) sky.append(el('p', { class: 'hint', text: S.noRelationships }));
  else sky.append(el('p', { class: 'hint', text: S.skyHint }), legend());
  if (g.truncated > 0) sky.append(el('p', { class: 'hint', text: S.moreStars(g.truncated) }));
  const toggle = viewToggle((mode) => { sky.hidden = mode !== 'sky'; list.hidden = mode !== 'list'; });
  box.append(toggle, sky, list);
  const api = mountSky(canvas, { onSelect: (n) => { if (!n.hub && n.id !== b.person.id) openNetwork(n); } });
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

  async function showNetwork(person) {
    $('who').value = person.name;
    who.person = person;
    $('network-result').textContent = S.searching;
    const types = $('ntypes').value;
    const [resp, graphResp] = await Promise.all([
      getJSON('/api/network', { id: person.id, types }).catch(() => ({ ok: false })),
      getJSON('/api/graph', { id: person.id, depth: '2', limit: '300', types }).catch(() => ({ ok: false })),
    ]);
    renderNetwork($('network-result'), resp, showNetwork, graphResp);
    $('network-section').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('path-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('path-result');
    if (!from.person || !to.person) { box.replaceChildren(el('p', { class: 'error', text: S.pickFirst })); return; }
    box.textContent = S.searching;
    const types = $('types').value;
    const resp = await getJSON('/api/path', { from: from.person.id, to: to.person.id, types, k: '5' }).catch(() => ({ ok: false }));
    let contexts = [];
    if (resp.ok && resp.body && !resp.body.error) {
      const ids = [from.person.id, to.person.id];
      const got = await Promise.all(ids.map((id) => getJSON('/api/graph', { id, depth: '1', limit: '40', types }).catch(() => ({ ok: false }))));
      contexts = got.filter((g) => g.ok && g.body && !g.body.error).map((g) => g.body);
    }
    renderPath(box, resp, showNetwork, contexts);
  });

  $('network-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!who.person) { $('network-result').replaceChildren(el('p', { class: 'error', text: S.pickFirst })); return; }
    showNetwork(who.person);
  });

  getJSON('/api/meta', {}).then(({ ok, body }) => {
    if (ok && body) $('footer').textContent = S.footer(body.snapshot, body.people);
  }).catch(() => {});
}

if (typeof document !== 'undefined') init();
