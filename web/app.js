import { S } from './strings.js';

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

function renderPath(box, resp, openNetwork) {
  box.replaceChildren();
  if (!resp.body || resp.body.error || !resp.ok) {
    box.append(el('p', { class: 'error', text: (resp.body && resp.body.error) || S.requestFailed }));
    return;
  }
  const { body } = resp;
  box.append(el('p', { class: 'degrees', text: S.degrees(body.degrees) }));
  const chain = el('ol', { class: 'chain' });
  formatPath(body).forEach((item, i) => {
    if (i % 2 === 1) { chain.append(el('li', { class: 'arrow', text: item })); return; }
    const node = body.nodes[i / 2];
    const content = node.hub
      ? el('span', { class: 'hub', text: node.name })
      : el('button', { type: 'button', class: 'person', text: node.name, title: node.desc || '', onclick: () => openNetwork(node) });
    chain.append(el('li', { class: node.hub ? 'node hubnode' : 'node' }, content));
  });
  box.append(chain);
}

function renderNetwork(box, resp, openNetwork) {
  box.replaceChildren();
  if (!resp.ok || !resp.body || resp.body.error) {
    box.append(el('p', { class: 'error', text: (resp.body && resp.body.error) || S.requestFailed }));
    return;
  }
  const b = resp.body;
  box.append(el('h3', { text: S.networkOf(b.person.name) }));
  if (b.person.desc) box.append(el('p', { class: 'desc', text: b.person.desc }));
  const dl = el('dl', { class: 'hops' });
  for (const [label, n] of [[S.hop1, b.hop1], [S.hop2, b.hop2], [S.hop3, b.hop3]]) {
    dl.append(el('dt', { text: label }), el('dd', { text: n.toLocaleString('en-US') }));
  }
  box.append(dl);
  box.append(el('h4', { text: S.byType }));
  const types = Object.entries(b.byType);
  const ul = el('ul', { class: 'types' });
  if (types.length === 0) ul.append(el('li', { text: S.none }));
  for (const [t, n] of types) ul.append(el('li', { text: `${S.typeNames[t] || t}: ${n}` }));
  box.append(ul);
  box.append(el('h4', { text: S.bridges }));
  const ol = el('ol', { class: 'bridges' });
  if (b.bridges.length === 0) ol.append(el('li', { text: S.none }));
  for (const br of b.bridges) {
    ol.append(el('li', {}, el('button', { type: 'button', class: 'person', text: br.person.name, onclick: () => openNetwork(br.person) }),
      ` ${S.reach(br.reach)}`));
  }
  box.append(ol);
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
    const resp = await getJSON('/api/network', { id: person.id, types: $('ntypes').value }).catch(() => ({ ok: false }));
    renderNetwork($('network-result'), resp, showNetwork);
    $('network-section').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('path-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('path-result');
    if (!from.person || !to.person) { box.replaceChildren(el('p', { class: 'error', text: S.pickFirst })); return; }
    box.textContent = S.searching;
    const resp = await getJSON('/api/path', { from: from.person.id, to: to.person.id, types: $('types').value }).catch(() => ({ ok: false }));
    renderPath(box, resp, showNetwork);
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
