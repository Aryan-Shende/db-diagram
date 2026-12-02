// Builds one schema model from SQL files and ORM code, then renders it as a Mermaid erDiagram.
// Order: SQL files (in path order, so migrations replay), then ORM/schema code, which wins for a table defined in both.
const { NOT_APP, unq, key, list, newModel, table, col, addFk, index, splitTop, inside, resolve } = require('./model');
const orms = { js: require('./orms/js'), java: require('./orms/java'), python: require('./orms/python'), go: require('./orms/go'), ruby: require('./orms/ruby'), rust: require('./orms/rust') };

// Words that end a column's type: `email varchar(255) NOT NULL ...`
const STOP = /^(not|null|default|primary|references|constraint|unique|check|generated|collate|auto_increment|autoincrement|identity|comment|on)$/i;
// A table constraint, not a column. `key`/`index`/`unique` only when followed by a column list, so a column named `key` still parses.
const CONSTRAINT = /^(?:constraint\s+\S+\s+)?(?:(primary\s+key|foreign\s+key|check|exclude)\b|(?:unique|key|index|fulltext|spatial)\b(?:\s+(?:key|index))?(?:\s+[^\s(]+)?\s*\((?!\s*\d))/i;

// One item of a CREATE TABLE body or ALTER TABLE ADD: a column definition or a table constraint.
function addElement(t, el) {
  const c = el.match(CONSTRAINT);
  if (c) {
    const kind = (c[1] || '').toLowerCase().replace(/\s+/g, ' ');
    if (kind === 'primary key') for (const k of list(el.match(/\(([^)]*)\)/)?.[1] || '')) { const cc = t.cols.get(k); if (cc) cc.pk = true; }
    if (kind === 'foreign key') { const f = el.match(/\(([^)]*)\)\s*references\s+([^\s(]+)/i); if (f) addFk(t, list(f[1]), f[2]); }
    if (!kind) index(t, list(el.match(/\(([^)]*)\)/)?.[1] || ''), /^(?:constraint\s+\S+\s+)?unique/i.test(el)); // UNIQUE / KEY / INDEX (...)
    return;
  }
  const words = el.split(/\s+/), name = words.shift(), type = [];
  while (words.length && !STOP.test(words[0])) type.push(words.shift());
  const rest = words.join(' ');
  const cc = col(t, name, type.join(' '), /primary\s+key/i.test(rest)); // a column seen again keeps its place and its FK mark
  if (type.length) cc.type = type.join(' ');
  if (/\bunique\b/i.test(rest)) index(t, [name], true);
  const r = rest.match(/references\s+([^\s(]+)/i);
  if (r) addFk(t, [key(name)], r[1]);
}

// `varchar(255) not null default ''` -> `varchar(255)`
const typeOf = s => { const out = []; for (const w of s.split(' ')) { if (STOP.test(w)) break; out.push(w); } return out.join(' '); };

// ALTER TABLE ... RENAME COLUMN a TO b: keeps the column's place, and its foreign keys and indexes follow it.
function renameCol(t, from, to) {
  const a = key(from), b = key(to), c = t.cols.get(a);
  if (!c) return;
  c.name = unq(to);
  t.cols = new Map([...t.cols].map(([k, v]) => [k === a ? b : k, v]));
  for (const x of [...t.fks, ...t.indexes]) x.cols = x.cols.map(k => (k === a ? b : k));
}

// ponytail: regex statement parser, not a SQL grammar. Covers CREATE, ALTER ADD/DROP/RENAME/TYPE, RENAME TO, DROP TABLE.
// Dropped constraints and indexes aren't tracked (they're dropped by name, and names aren't kept).
function parseSql(m, text) {
  // Only the "up" half of goose / dbmate files: their "down" half drops what "up" created.
  text = text.split(/^--\s*(?:\+goose\s+down|migrate:down)\b/im)[0];
  // Blank out comments and string literals first so their ';' and '(' can't confuse anything.
  const clean = text.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, s => (s[0] === "'" ? "''" : ' '));
  // Citus: SELECT create_distributed_table('events', 'tenant_id') -- names are in strings, so read the raw text after the loop
  const citus = [...text.matchAll(/create_(distributed|reference)_table\(\s*'([^']+)'\s*(?:,\s*'([^']+)')?/gi)];
  for (const stmt of clean.split(';')) {
    const s = stmt.trim().replace(/\s+/g, ' ');
    let x;
    if ((x = s.match(/^create (?:(?:global |local )?(?:temporary|temp) |unlogged |or replace )?table (?:if not exists )?([^\s(]+) ?\(/i))) {
      const t = table(m, x[1]), body = inside(s, x[0].length - 1);
      for (const el of splitTop(body)) addElement(t, el);
      const p = s.slice(x[0].length + body.length).match(/partition by (\w+) ?\(([^)]*)\)/i);
      if (p) t.partition = `partitioned by ${p[1].toLowerCase()} (${list(p[2]).join(', ')})`;
    } else if ((x = s.match(/^alter table (?:if exists )?(?:only )?([^\s(]+) (.*)$/i)) && m.has(key(x[1]))) {
      const t = m.get(key(x[1]));
      for (const a of splitTop(x[2])) {
        let y;
        if ((y = a.match(/^add (?:column )?(?:if not exists )?(.*)$/i))) addElement(t, y[1]);
        else if ((y = a.match(/^drop column (?:if exists )?(\S+)/i))) {
          const k = key(y[1]);
          t.cols.delete(k);
          t.fks = t.fks.filter(f => !f.cols.includes(k));
          t.indexes = t.indexes.filter(i => !i.cols.includes(k));
        } else if ((y = a.match(/^rename (?:column )?(\S+) to (\S+)$/i)) && !/^to$/i.test(y[1])) renameCol(t, y[1], y[2]);
        else if ((y = a.match(/^change (?:column )?(\S+) (\S+) (.*)$/i))) { renameCol(t, y[1], y[2]); const c = t.cols.get(key(y[2])); if (c) c.type = typeOf(y[3]) || c.type; }
        else if ((y = a.match(/^(?:alter (?:column )?(\S+) (?:set data )?type|modify (?:column )?(\S+)) (.*)$/i))) {
          const c = t.cols.get(key(y[1] || y[2]));
          if (c) c.type = typeOf(y[3].replace(/ using .*$/i, '')) || c.type;
        } else if ((y = a.match(/^rename to (\S+)$/i))) { // the table itself; foreign keys pointing at it follow
          const from = key(x[1]), to = key(y[1]);
          m.delete(from); t.name = unq(y[1]); m.set(to, t);
          for (const o of m.values()) for (const f of o.fks) if (f.to === from) f.to = to;
          break;
        }
      }
    } else if ((x = s.match(/^create (unique )?index (?:concurrently )?(?:if not exists )?(?:\S+ )?on (?:only )?([^\s(]+)(?: using \w+)? ?\(([^)]*)\)/i))) {
      const t = m.get(key(x[2]));
      if (t) index(t, x[3].split(',').map(c => c.trim().split(' ')[0]), !!x[1]);
    } else if ((x = s.match(/^rename table (\S+) to (\S+)$/i)) && m.has(key(x[1]))) { // MySQL
      const t = m.get(key(x[1])), from = key(x[1]), to = key(x[2]);
      m.delete(from); t.name = unq(x[2]); m.set(to, t);
      for (const o of m.values()) for (const f of o.fks) if (f.to === from) f.to = to;
    } else if ((x = s.match(/^drop table (?:if exists )?(.*?)(?: cascade| restrict)?$/i))) {
      for (const n of x[1].split(',')) m.delete(key(n));
    }
  }
  for (const [, kind, name, by] of citus) {
    const t = m.get(key(name));
    if (t) t.partition = kind.toLowerCase() === 'reference' ? 'reference table (copied to every shard)' : `sharded by ${by} (Citus)`;
  }
}

function parsePrisma(m, text) {
  const src = text.replace(/\/\/[^\n]*/g, '');
  const models = [...src.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)];
  const tableOf = {};
  for (const [, name, body] of models) tableOf[name] = body.match(/@@map\(\s*"([^"]+)"/)?.[1] || name;

  for (const [, name, body] of models) {
    m.delete(key(tableOf[name])); // schema.prisma is complete, relations included, so it replaces what its migrations built
    const t = table(m, tableOf[name], name), colOf = {}, rels = [];
    let ids = [];
    for (const line of body.split('\n').map(l => l.trim())) {
      const id = line.match(/^@@id\(\s*(?:fields:\s*)?\[([^\]]*)\]/);
      if (id) ids = id[1].split(',').map(s => s.trim());
      const f = line.match(/^(\w+)\s+(\w+)(\[\]|\?)?(.*)$/);
      if (!f) continue;
      const [, field, type, mod = '', attrs] = f;
      if (type in tableOf) { // relation field: not a column, but may carry the foreign key
        const r = attrs.match(/fields:\s*\[([^\]]*)\]/);
        if (r) rels.push({ fields: r[1].split(',').map(s => s.trim()), to: tableOf[type] });
        continue;
      }
      const name2 = attrs.match(/@map\(\s*"([^"]+)"/)?.[1] || field;
      colOf[field] = key(name2);
      col(t, name2, type + mod, /@id\b/.test(attrs));
      if (/@unique\b/.test(attrs)) index(t, [name2], true);
    }
    for (const f of ids) { const c = t.cols.get(colOf[f]); if (c) c.pk = true; }
    for (const [, kind, fs] of body.matchAll(/@@(index|unique)\(\s*(?:fields:\s*)?\[([^\]]*)\]/g))
      index(t, fs.split(',').map(f => colOf[f.trim().replace(/\(.*$/, '')] || f.trim()), kind === 'unique');
    for (const r of rels) addFk(t, r.fields.map(f => colOf[f]).filter(Boolean), r.to);
  }
}

// Which parser reads a file, by extension. Code files that aren't schema code are cheap no-ops.
function parserFor(path) {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'prisma') return parsePrisma;
  if (/^[mc]?[jt]s$/.test(ext)) return /\.d\.ts$|\.min\.js$/.test(path) ? null : orms.js;
  if (ext === 'java' || ext === 'kt') return orms.java;
  return { py: orms.python, go: orms.go, rb: orms.ruby, rs: orms.rust }[ext] || null;
}

function parseFiles(files) {
  const m = newModel();
  files = files.filter(f => !NOT_APP.test(f.path)); // a test's or example's `users` table must not replace the real one
  for (const f of files) if (/\.sql$/i.test(f.path) && !/(^|[/._-])down\.sql$/i.test(f.path)) parseSql(m, f.text);
  for (const f of files) parserFor(f.path)?.(m, f.text, f.path);
  return resolve(m);
}

// Plain data for the webview: tables with their columns, and one edge per foreign key,
// from the referencing column to the referenced table's primary key.
function toGraph(m) {
  const tables = [...m.values()].map(t => {
    const indexed = new Set(t.indexes.flatMap(i => i.cols));
    return { name: t.name, partition: t.partition, cols: [...t.cols].map(([k, { name, type, pk, fk, guess }]) => ({ name, type, pk, fk, guess: !!guess, ix: indexed.has(k) })) };
  });
  // one-to-one when the foreign key column is unique (its own unique index, or the whole primary key)
  const unique = (t, k) => t.indexes.some(i => i.unique && i.cols.length === 1 && i.cols[0] === k) || ([...t.cols.values()].filter(c => c.pk).length === 1 && t.cols.get(k)?.pk);
  const edges = [], seen = new Set();
  for (const t of m.values()) for (const f of t.fks) {
    const to = m.get(f.to);
    if (!to) continue; // ponytail: references to tables we never saw are dropped rather than drawn as empty boxes
    const toCols = [...to.cols.values()];
    const e = { from: t.name, fromCol: t.cols.get(f.cols[0])?.name || f.cols[0], to: to.name, toCol: (toCols.find(c => c.pk) || toCols[0])?.name || '', label: f.cols.map(k => t.cols.get(k)?.name || k).join(', '), kind: f.cols.length === 1 && unique(t, f.cols[0]) ? 'one-to-one' : 'many-to-one', inferred: !!f.inferred };
    const id = `${e.from}.${e.label}>${e.to}`;
    if (!seen.has(id)) { seen.add(id); edges.push(e); }
  }
  return { tables, edges };
}

module.exports = { parseFiles, toGraph };
