// Shared schema model and text helpers used by every parser.
// Model: Map<tableKey, { name, cols: Map<colKey, { name, type, pk, fk }>, fks: [{ cols: [colKey], to }],
//                        indexes: [{ cols: [colKey], unique }], partition: '' }>
// plus m.alias (class/variable name -> table key), m.later (relations to resolve once every file is read),
// m.bases (abstract base classes' columns) and m.extends (which class inherits which base).

const unq = s => s.replace(/["`[\]]/g, '').split('.').pop(); // ponytail: schema prefix dropped, same-named tables in two schemas merge
const key = s => unq(String(s).trim()).toLowerCase();
const list = s => s.split(',').map(key).filter(Boolean);

function newModel() {
  return Object.assign(new Map(), { alias: new Map(), later: [], bases: new Map(), extends: [] });
}

// Creates a table, or returns the one already defined under that name. `cls` is the class/variable name code uses for it.
// Merging, not replacing: projects often define a table twice (migrations plus an ORM entity, or a DDL copy for codegen)
// and the second copy usually leaves out the foreign keys. A dropped table is deleted first, so it starts fresh.
function table(m, name, cls) {
  const t = m.get(key(name)) || { name: unq(name), cols: new Map(), fks: [], indexes: [], partition: '' };
  m.set(key(name), t);
  if (cls) m.alias.set(key(cls), key(name));
  return t;
}

function col(t, name, type, pk = false) {
  const k = key(name), c = t.cols.get(k);
  if (c) { if (pk) c.pk = true; return c; }
  const n = { name: unq(name), type: type || '?', pk, fk: false };
  t.cols.set(k, n);
  return n;
}

function addFk(t, cols, to) {
  for (const k of cols) { const c = t.cols.get(k); if (c) c.fk = true; }
  if (!t.fks.some(f => f.to === key(to) && f.cols.join() === cols.join())) t.fks.push({ cols, to: key(to) });
}

// An index over columns (names or keys). Works on abstract bases too, which are merged in later.
function index(t, cols, unique = false) {
  const ks = cols.map(key).filter(Boolean);
  const all = t.indexes || (t.indexes = []);
  if (ks.length && !all.some(i => i.unique === !!unique && i.cols.join() === ks.join())) all.push({ cols: ks, unique: !!unique });
}

// A relation whose owner or target may live in a file not read yet: owner.column -> target.
const later = (m, owner, column, target) => m.later.push({ owner: key(owner), column, target: key(target) });

// Split on commas that are not inside (), [] or {}.
function splitTop(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Text between the bracket at `open` and its match. Brackets inside strings are not special-cased.
function inside(s, open) {
  const o = s[open], c = { '(': ')', '{': '}', '[': ']' }[o];
  let d = 0;
  for (let i = open; i < s.length; i++) if (s[i] === o) d++; else if (s[i] === c && !--d) return s.slice(open + 1, i);
  return s.slice(open + 1);
}

const snake = s => s.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
// ponytail: English rules only; irregular words (person -> people) need an inflection table
const plural = s => (/(s|x|z|ch|sh)$/.test(s) ? s + 'es' : /[^aeiou]y$/.test(s) ? s.slice(0, -1) + 'ies' : s + 's');
const singular = s => (/ies$/.test(s) ? s.slice(0, -3) + 'y' : /(ss|x|z|ch|sh)es$/.test(s) ? s.slice(0, -2) : /s$/.test(s) && !/ss$/.test(s) ? s.slice(0, -1) : s);
const lowerFirst = s => s[0].toLowerCase() + s.slice(1);

// Ties up cross-file references once every file has been parsed.
function resolve(m) {
  const tableOf = k => (m.has(k) ? k : m.alias.get(k));
  for (const { cls, base } of m.extends) {
    const t = m.get(tableOf(cls)), b = m.bases.get(base);
    if (!t || !b) continue;
    t.cols = new Map([...b.cols, ...t.cols]); // inherited columns first
    t.fks.push(...b.fks);
    t.indexes.push(...(b.indexes || []));
  }
  for (const l of m.later) {
    const t = m.get(tableOf(l.owner));
    if (!t || !m.has(tableOf(l.target))) continue;
    col(t, l.column, 'ref');
    addFk(t, [key(l.column)], l.target);
  }
  for (const t of m.values()) for (const f of t.fks) f.to = tableOf(f.to) || f.to;

  // Many schemas never declare foreign keys. Link `customer_id` / `customerId` / `CustomerID` to the table it names.
  // ponytail: naming convention only; prefixed names (owner_user_id, created_by) aren't guessed.
  for (const t of m.values()) for (const [ck, c] of t.cols) {
    // `_id` or camelCase `Id` only, so words like `paid` / `valid` / `android` aren't read as links
    const stem = !c.fk && c.name.match(/^(\w+?)(?:_id|_ID|(?<=[a-z\d])I[dD])$/)?.[1];
    if (!stem || /^id$/i.test(c.name)) continue;
    const s = snake(stem).toLowerCase();
    const to = [s, plural(s), singular(s), stem.toLowerCase()].map(k => tableOf(k)).find(k => k && m.has(k));
    if (!to || to === tableOf(key(t.name))) continue; // `categories.category_id` is the table's own id, not a link
    c.fk = c.guess = true;
    t.fks.push({ cols: [ck], to, inferred: true });
  }
  return m;
}

// Code that isn't the app: its tables and queries would add phantom tables or overwrite real ones. Paths are workspace-relative.
const NOT_APP = /(^|\/)(tests?|__tests__|specs?|fixtures?|mocks?|__mocks__|e2e|testdata|cypress|playwright|examples?|samples?|demos?|docs?)\/|[._-](test|spec)\.\w+$|_test\.go$|(^|\/)test_\w+\.py$/;

module.exports = { NOT_APP, unq, key, list, newModel, table, col, addFk, index, later, splitTop, inside, snake, plural, singular, lowerFirst, resolve };
