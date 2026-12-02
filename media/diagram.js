// Webview: draws tables as cards and foreign keys as right-angled lines between the linked rows.
// Pan: drag the background or scroll. Zoom: pinch or Cmd/Ctrl + scroll. Drag a table by its header.
const vscode = acquireVsCodeApi();
// Any script error is shown instead of leaving the page stuck on "Reading schema…".
window.addEventListener('error', e => { document.getElementById('info').textContent = 'DB Diagram hit an error: ' + e.message; });
const $ = id => document.getElementById(id);
const stage = $('stage'), world = $('world'), svg = $('edges'), info = $('info'), msg = $('msg');
const NS = 'http://www.w3.org/2000/svg';
const saved = vscode.getState() || {};
const state = { pos: saved.pos || {}, view: saved.view || null, side: saved.side !== false, filter: saved.filter || [], withLinked: saved.withLinked !== false }; // pos: only tables the user has dragged
const save = () => vscode.setState(state);
let saveTimer = 0;
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); }; // wheel fires many times a second

let ins = { tables: {}, relations: [], findings: [] }, graph = { tables: [], edges: [] }, cards = new Map(), auto = {}, view = state.view || { x: 40, y: 60, k: 1 };

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const posOf = n => state.pos[n] || auto[n] || { x: 0, y: 0 };
// At most one paint per frame, however fast pointer and wheel events arrive.
let frame = 0;
const applyView = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`; }); };
let dragFrame = 0;

function render(g) {
  graph = g;
  for (const c of cards.values()) c.remove();
  cards.clear();
  for (const t of g.tables) {
    const card = el('div', 'card');
    card.dataset.name = t.name;
    const head = el('div', 'head'), info = ins.tables[t.name] || {};
    head.append(el('span', 'title', t.name));
    if (info.importance >= 70) head.append(badge('top', 'KEY', `Importance ${info.importance}/100`));
    if (info.pattern === 'read-heavy') head.append(badge('read', 'READ', `${info.reads} reads / ${info.writes} writes in code`));
    if (info.pattern === 'write-heavy') head.append(badge('write', 'WRITE', `${info.reads} reads / ${info.writes} writes in code`));
    if (t.partition) head.append(badge('part', /shard|reference/.test(t.partition) ? 'SHARD' : 'PART', t.partition));
    card.append(head);
    for (const c of t.cols) {
      const row = el('div', 'row');
      row.dataset.col = c.name;
      const k = el('span', 'key' + (c.pk ? ' pk' : ''), c.pk ? 'PK' : c.fk ? (c.guess ? 'FK?' : 'FK') : '');
      if (c.guess) k.title = 'Guessed from the column name. No foreign key is declared for it.';
      row.append(k, el('span', 'name', c.name));
      if (c.ix && !c.pk) row.append(Object.assign(el('span', 'ix', 'IX'), { title: 'Indexed' }));
      row.append(el('span', 'type', c.type));
      card.append(row);
    }
    card.addEventListener('mouseenter', () => highlight(t.name));
    card.addEventListener('mouseleave', () => highlight(null));
    card.querySelector('.head').addEventListener('pointerdown', e => dragCard(e, t.name, card));
    card.addEventListener('click', e => { if (!card.dataset.dragged) select(t.name); delete card.dataset.dragged; e.stopPropagation(); });
    world.append(card);
    cards.set(t.name, card);
  }
  const sizes = {};
  for (const [n, c] of cards) sizes[n] = { w: c.offsetWidth, h: c.offsetHeight };
  auto = DBLayout.layout(g.tables, g.edges, sizes);
  for (const [n, c] of cards) place(n, c);
  draw();
  $('names').replaceChildren(...g.tables.map(t => Object.assign(document.createElement('option'), { value: t.name })));
  search($('search').value); // keep an active search after a redraw
  if (selected && !cards.has(selected)) selected = null;
  highlight(null); // re-apply the pinned selection after a redraw
  if (!state.view) fit();
}

function badge(cls, text, title) { const b = el('span', 'badge ' + cls, text); b.title = title; return b; }

// Center a table on screen and flash it.
function focusTable(name) {
  const card = cards.get(name);
  if (!card) return;
  const p = posOf(name), W = stage.clientWidth, H = stage.clientHeight;
  view.k = Math.max(view.k, 0.8);
  view.x = W / 2 - (p.x + card.offsetWidth / 2) * view.k;
  view.y = H / 2 - (p.y + card.offsetHeight / 2) * view.k;
  applyView(); state.view = view; save();
  highlight(name);
  card.classList.add('focus');
  setTimeout(() => { card.classList.remove('focus'); highlight(null); }, 1600);
}

const tableLink = name => { const b = el('button', 't', name); b.onclick = () => focusTable(name); return b; };
function section(title, open, ...children) {
  const d = el('details'); d.open = open;
  d.append(el('summary', null, title), ...children);
  return d;
}

// One table's links, in plain words.
function selectedPanel(n) {
  const x = ins.tables[n], box = el('details'), line = (...parts) => { const r = el('div', 'item'); r.append(...parts); return r; };
  box.open = true;
  box.append(el('summary', null, 'Selected table: ' + n));
  const refs = ins.relations.filter(r => r.kind !== 'many-to-many' && r.from === n);
  const back = ins.relations.filter(r => r.kind !== 'many-to-many' && r.to === n && r.from !== n);
  const mm = ins.relations.filter(r => r.kind === 'many-to-many' && (r.from === n || r.to === n));
  const only = el('button', null, 'Show only this & linked');
  only.onclick = () => { state.filter = [n]; state.withLinked = true; applyFilter(true); };
  box.append(only);
  box.append(el('p', 'note', `${x.columns} columns · ${x.indexes.length} indexes · ${x.reads} reads / ${x.writes} writes in code · importance ${x.importance}/100`));
  if (refs.length) box.append(el('div', 'num', 'References'), ...refs.map(r => line(el('span', 'num', r.via + ' →'), tableLink(r.to), el('span', 'grow'), el('span', 'chip', r.inferred ? 'inferred' : r.kind))));
  if (back.length) box.append(el('div', 'num', 'Referenced by'), ...back.map(r => line(tableLink(r.from), el('span', 'num', '.' + r.via), el('span', 'grow'), el('span', 'chip', r.inferred ? 'inferred' : r.kind === 'one-to-one' ? 'one-to-one' : 'one-to-many'))));
  if (mm.length) box.append(el('div', 'num', 'Many-to-many'), ...mm.map(r => line(tableLink(r.from === n ? r.to : r.from), el('span', 'num', 'via ' + r.via))));
  if (!refs.length && !back.length && !mm.length) box.append(el('p', 'note', 'Not linked to any other table.'));
  return box;
}

function renderInsights() {
  const side = $('side'), T = ins.tables, names = Object.keys(T);
  side.textContent = '';
  if (!names.length) return;
  const indexes = names.reduce((s, n) => s + T[n].indexes.length, 0), warns = ins.findings.filter(f => f.level === 'warn').length;
  if (selected && T[selected]) side.append(selectedPanel(selected));
  const stats = el('div', 'stats');
  for (const [v, l] of [[names.length, 'tables'], [ins.relations.length, 'relations'], [indexes, 'indexes'], [warns, 'warnings']]) { const s = el('div', 'stat'); s.append(el('b', null, v), el('span', null, l)); stats.append(s); }
  side.append(stats);

  // Most important
  const top = names.sort((a, b) => T[b].importance - T[a].importance).slice(0, 10).map(n => {
    const row = el('div', 'item'), g = el('div', 'grow'), bar = el('div', 'bar'), i = el('i', 'imp');
    i.style.width = T[n].importance + '%'; bar.append(i);
    g.append(tableLink(n), bar);
    row.append(g, el('span', 'num', `${T[n].inbound} in · ${T[n].outbound} out`));
    return row;
  });
  side.append(section('Most important tables', true, el('p', 'note', 'Ranked by how many tables reference it, what it references, and how often code uses it.'), ...top));

  // Reads vs writes
  const used = names.filter(n => T[n].reads + T[n].writes).sort((a, b) => (T[b].reads + T[b].writes) - (T[a].reads + T[a].writes));
  const rw = used.map(n => {
    const x = T[n], total = x.reads + x.writes, row = el('div', 'item'), g = el('div', 'grow'), bar = el('div', 'bar'), r = el('i', 'r'), w = el('i', 'w');
    r.style.width = (x.reads / total) * 100 + '%'; w.style.width = (x.writes / total) * 100 + '%'; bar.append(r, w);
    g.append(tableLink(n), bar);
    row.append(g, el('span', 'chip', x.pattern), el('span', 'num', `${x.reads}R ${x.writes}W`));
    return row;
  });
  side.append(section('Read-heavy vs write-heavy', true,
    el('p', 'note', ins.usageFound ? 'Counted from read and write calls in your code (ORM calls and SQL strings, tests excluded), not live traffic.' : 'No ORM or SQL calls found in the code, so read/write patterns are unknown.'), ...rw));

  // Relationships
  const rels = ins.relations.map(r => {
    const row = el('div', 'item');
    row.append(tableLink(r.from), el('span', 'num', r.kind === 'many-to-many' ? '⇄' : r.kind === 'one-to-one' ? '—' : '→'), tableLink(r.to), el('span', 'grow'),
      el('span', 'chip', r.inferred ? r.kind + ' · inferred' : r.kind), el('span', 'num', r.kind === 'many-to-many' ? 'via ' + r.via : r.via));
    return row;
  });
  side.append(section(`Relationships (${ins.relations.length})`, true,
    el('p', 'note', 'Solid lines are foreign keys declared in SQL or ORM code. Dashed lines (FK?) are guessed from column names such as user_id, and can be wrong.'), ...rels));

  // Indexes and partitioning
  const ixs = names.filter(n => T[n].indexes.length || T[n].partition).sort().map(n => {
    const d = el('div', 'find'), ul = el('ul');
    for (const i of T[n].indexes) ul.append(el('li', null, (i.unique ? 'unique: ' : '') + i.cols.join(', ')));
    d.append(tableLink(n));
    if (T[n].partition) d.append(el('div', 'note', T[n].partition));
    d.append(ul);
    return d;
  });
  const bare = names.filter(n => !T[n].indexes.length).length;
  side.append(section('Indexes & sharding', false, el('p', 'note', `${bare} of ${names.length} tables have no index besides the primary key.`), ...ixs));

  // Findings
  const finds = ins.findings.map(f => { const d = el('div', 'find'); d.append(el('span', 'lvl ' + f.level, f.level.toUpperCase()), tableLink(f.table), el('div', null, f.text)); return d; });
  side.append(section(`Findings (${ins.findings.length})`, warns > 0, ...finds));
}

function place(n, card) { const p = posOf(n); card.style.left = p.x + 'px'; card.style.top = p.y + 'px'; }

// Point where a line meets a row: its left or right edge, at the row's middle.
function anchor(card, col, side) {
  const p = posOf(card.dataset.name), row = [...card.querySelectorAll('.row')].find(r => r.dataset.col === col) || card.querySelector('.head');
  return { x: side === 'left' ? p.x : p.x + card.offsetWidth, y: p.y + row.offsetTop + row.offsetHeight / 2 };
}

function draw() {
  svg.querySelectorAll('path.edge').forEach(p => p.remove());
  // Card boxes plus a margin: a line that passes behind a table looks like it belongs to that table, so lines go around.
  const boxes = [...cards].map(([n, c]) => { const p = posOf(n); return { n, x1: p.x - 10, y1: p.y - 10, x2: p.x + c.offsetWidth + 10, y2: p.y + c.offsetHeight + 10 }; });
  // spread lines that share a gap so they don't sit on top of each other
  const lanes = {}, lane = x => { const b = Math.round(x / 20), l = (lanes[b] = (lanes[b] || 0) + 1); return x + ((l % 7) - 3) * 6; };
  for (const e of graph.edges) {
    const a = cards.get(e.from), b = cards.get(e.to);
    if (!a || !b) continue;
    const pa = posOf(e.from), pb = posOf(e.to), others = boxes.filter(r => r.n !== e.from && r.n !== e.to);
    let d;
    if (a === b || (pa.x < pb.x + b.offsetWidth && pb.x < pa.x + a.offsetWidth)) { // self reference, or one table above the other: loop out on the right
      const s = anchor(a, e.fromCol, 'right'), t = anchor(b, e.toCol, 'right'), x = lane(Math.max(s.x, t.x) + 24);
      d = `M${s.x},${s.y} H${x} V${t.y} H${t.x}`;
    } else {
      const dir = pb.x > pa.x ? 1 : -1, s = anchor(a, e.fromCol, dir > 0 ? 'right' : 'left'), t = anchor(b, e.toCol, dir > 0 ? 'left' : 'right');
      d = DBLayout.route(s, t, dir, others, lane);
    }
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'edge' + (e.inferred ? ' inferred' : ''));
    path.setAttribute('marker-start', e.kind === 'one-to-one' ? 'url(#oneStart)' : 'url(#many)'); // the referencing side
    path.setAttribute('marker-end', 'url(#one)');
    path.dataset.from = e.from; path.dataset.to = e.to; path.dataset.fromCol = e.fromCol; path.dataset.toCol = e.toCol;
    svg.append(path);
  }
}

let selected = null;
// Click a table to pin its relationships; click empty space to clear.
function select(name) {
  selected = cards.has(name) ? name : null;
  highlight(null);
  renderInsights();
  if (selected) { $('side').scrollTop = 0; if (!state.side) setSide(true); }
}

function highlight(name) {
  name = name || selected;
  document.body.classList.toggle('dim', !!name);
  document.querySelectorAll('.hl').forEach(x => x.classList.remove('hl'));
  if (!name) return;
  cards.get(name)?.classList.add('hl');
  for (const p of svg.querySelectorAll('path.edge')) {
    if (p.dataset.from !== name && p.dataset.to !== name) continue;
    p.classList.add('hl');
    for (const [t, c] of [[p.dataset.from, p.dataset.fromCol], [p.dataset.to, p.dataset.toCol]]) {
      const card = cards.get(t);
      card?.classList.add('hl');
      [...(card?.querySelectorAll('.row') || [])].find(r => r.dataset.col === c)?.classList.add('hl');
    }
  }
}

function fit() {
  if (!cards.size) return;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [n, c] of cards) { const p = posOf(n); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + c.offsetWidth); y2 = Math.max(y2, p.y + c.offsetHeight); }
  const top = 48, W = stage.clientWidth - 40, H = stage.clientHeight - top - 40;
  const k = Math.min(1, W / (x2 - x1), H / (y2 - y1));
  view = { k, x: 20 + (W - (x2 - x1) * k) / 2 - x1 * k, y: top + 20 + (H - (y2 - y1) * k) / 2 - y1 * k };
  applyView(); state.view = view; save();
}

function dragCard(e, name, card) {
  e.stopPropagation();
  const start = posOf(name), sx = e.clientX, sy = e.clientY;
  card.setPointerCapture(e.pointerId);
  const move = ev => {
    card.dataset.dragged = '1';
    state.pos[name] = { x: start.x + (ev.clientX - sx) / view.k, y: start.y + (ev.clientY - sy) / view.k };
    if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = 0; place(name, card); draw(); highlight(name); });
  };
  const up = () => { card.removeEventListener('pointermove', move); card.removeEventListener('pointerup', up); save(); };
  card.addEventListener('pointermove', move);
  card.addEventListener('pointerup', up);
}

stage.addEventListener('pointerdown', e => {
  if (e.target.closest('.card')) return;
  const ox = e.clientX, oy = e.clientY;
  stage.addEventListener('pointerup', ev => { if (Math.abs(ev.clientX - ox) + Math.abs(ev.clientY - oy) < 4 && selected) select(null); }, { once: true });
  const sx = e.clientX - view.x, sy = e.clientY - view.y;
  stage.setPointerCapture(e.pointerId); stage.classList.add('panning');
  const move = ev => { view.x = ev.clientX - sx; view.y = ev.clientY - sy; applyView(); };
  const up = () => { stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); stage.classList.remove('panning'); state.view = view; save(); };
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerup', up);
});

stage.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) { // pinch or Cmd/Ctrl + scroll: zoom around the pointer
    const k = Math.min(2, Math.max(0.1, view.k * Math.exp(-e.deltaY * 0.01)));
    view.x = e.clientX - (e.clientX - view.x) * (k / view.k);
    view.y = e.clientY - (e.clientY - view.y) * (k / view.k);
    view.k = k;
  } else { view.x -= e.deltaX; view.y -= e.deltaY; }
  applyView(); state.view = view; saveSoon();
}, { passive: false });

// ---- search: matches table names and column names; Enter / Shift+Enter steps through matches ----
let matches = [], hit = -1;
function search(raw) {
  const q = raw.trim().toLowerCase();
  document.body.classList.toggle('searching', !!q);
  matches = [];
  for (const t of graph.tables) {
    const card = cards.get(t.name), named = t.name.toLowerCase().includes(q);
    let colHit = false;
    for (const r of card.querySelectorAll('.row')) { const on = !!q && r.dataset.col.toLowerCase().includes(q); r.classList.toggle('match', on); colHit ||= on; }
    const on = !!q && (named || colHit);
    card.classList.toggle('match', on);
    if (on) matches.push({ name: t.name, rank: t.name.toLowerCase() === q ? 0 : named ? 1 : 2 });
  }
  matches.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  hit = -1;
  $('hits').textContent = q ? (matches.length ? `${matches.length} match${matches.length > 1 ? 'es' : ''}` : 'no matches') : '';
}
function step(dir) {
  if (!matches.length) return;
  hit = (hit + dir + matches.length) % matches.length;
  $('hits').textContent = `${hit + 1} of ${matches.length}`;
  focusTable(matches[hit].name);
}
const box = $('search');
box.addEventListener('input', () => { search(box.value); if (matches[0]?.rank === 0) step(1); }); // exact name (or picked from the list): jump to it
box.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { box.value = ''; search(''); box.blur(); }
});
document.addEventListener('keydown', e => {
  if (e.target === box) return;
  if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) { e.preventDefault(); box.focus(); box.select(); }
});

// ---- filter: show only picked tables (plus, optionally, the tables they link to) ----
let full = { tables: [], edges: [] };
function visibleGraph() {
  const names = new Set(full.tables.map(t => t.name)), pick = new Set(state.filter.filter(n => names.has(n)));
  if (!pick.size) return full;
  const show = new Set(pick);
  if (state.withLinked) for (const e of full.edges) { if (pick.has(e.from)) show.add(e.to); if (pick.has(e.to)) show.add(e.from); }
  return { tables: full.tables.filter(t => show.has(t.name)), edges: full.edges.filter(e => show.has(e.from) && show.has(e.to)) };
}
function applyFilter(refit) {
  save();
  render(visibleGraph());
  if (refit) fit();
  const n = state.filter.filter(f => full.tables.some(t => t.name === f)).length;
  $('filterLabel').textContent = n ? `Tables: ${n} picked${state.withLinked ? ' + linked' : ''}` : 'Tables: all';
  $('withLinked').checked = state.withLinked;
  fillFilter();
}
function fillFilter() {
  const q = $('filterQ').value.trim().toLowerCase(), picked = new Set(state.filter);
  const list = full.tables.map(t => t.name).filter(n => n.toLowerCase().includes(q))
    .sort((a, b) => picked.has(b) - picked.has(a) || a.localeCompare(b));
  $('filterList').replaceChildren(...list.map(n => {
    const label = el('label', 'opt'), cb = el('input');
    cb.type = 'checkbox'; cb.checked = picked.has(n);
    cb.onchange = () => { state.filter = cb.checked ? [...state.filter, n] : state.filter.filter(f => f !== n); applyFilter(true); };
    label.append(cb, el('span', null, n));
    return label;
  }));
  if (!list.length) $('filterList').append(el('p', 'note', 'No tables match.'));
}
$('filterQ').addEventListener('input', fillFilter);
$('filterAll').onclick = () => {
  const q = $('filterQ').value.trim().toLowerCase();
  state.filter = [...new Set([...state.filter, ...full.tables.map(t => t.name).filter(n => n.toLowerCase().includes(q))])];
  applyFilter(true);
};
$('filterNone').onclick = () => { state.filter = []; applyFilter(true); };
$('withLinked').onchange = e => { state.withLinked = e.target.checked; applyFilter(true); };
$('filter').addEventListener('toggle', () => { if ($('filter').open) $('filterQ').focus(); });
document.addEventListener('pointerdown', e => { if (!e.target.closest('#filter')) $('filter').open = false; });

const setSide = on => { state.side = on; document.body.classList.toggle('side', on); $('toggle').setAttribute('aria-expanded', on); save(); };
$('toggle').onclick = () => setSide(!state.side);
setSide(state.side);
$('fit').onclick = fit;
$('reset').onclick = () => { state.pos = {}; for (const [n, c] of cards) place(n, c); draw(); fit(); };
$('refresh').onclick = () => vscode.postMessage('refresh');

window.addEventListener('message', ({ data }) => {
  if (data.status) { info.textContent = data.status; return; }
  msg.textContent = '';
  if (data.error) { msg.textContent = 'Could not read the schema: ' + data.error; return; }
  const guessed = data.graph.edges.filter(e => e.inferred).length;
  info.textContent = (data.branch ? 'Branch ' + data.branch + '  ·  ' : '') + data.graph.tables.length + ' tables, ' + data.graph.edges.length + ' relations'
    + (guessed ? ` (${guessed} guessed from names)` : '') + ', from ' + data.files + ' files';
  ins = data.insights || ins;
  renderInsights();
  if (!data.graph.tables.length) msg.textContent = 'No tables found. DB Diagram reads SQL migrations, Prisma, TypeORM, MikroORM, Sequelize, Drizzle, Knex, JPA/Hibernate, Django, SQLAlchemy, SQLModel, GORM, Rails schema.rb, Diesel and SeaORM.';
  full = data.graph;
  applyFilter(false);
});

applyView();
vscode.postMessage('ready');
