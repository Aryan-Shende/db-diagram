// Turns the schema model, its graph and the code-usage counts into the analytics the sidebar shows.
const TIMESTAMP = /^(created|updated|deleted|inserted|modified)_?(at|on|date)?$/i;

// Is this column searchable through an index? (it leads an index or the primary key)
const leads = (t, k) => t.indexes.some(i => i.cols[0] === k) || [...t.cols.keys()].find(c => t.cols.get(c).pk) === k;

function analyze(m, graph, use) {
  const tables = {}, findings = [], relations = [];
  const anyUse = Object.keys(use).length > 0;

  for (const [k, t] of m) {
    const u = use[k] || { reads: 0, writes: 0, files: 0 };
    const total = u.reads + u.writes;
    tables[t.name] = {
      inbound: 0, outbound: 0, reads: u.reads, writes: u.writes, files: u.files,
      pattern: !total ? 'unused' : total < 3 ? 'light' : u.reads / total >= 0.75 ? 'read-heavy' : u.writes / total >= 0.5 ? 'write-heavy' : 'balanced',
      indexes: t.indexes.map(i => ({ cols: i.cols.map(k => t.cols.get(k)?.name || k), unique: i.unique })),
      partition: t.partition || '', columns: t.cols.size,
    };
  }

  for (const e of graph.edges) {
    tables[e.from].outbound++;
    if (e.to !== e.from) tables[e.to].inbound++;
    relations.push({ kind: e.kind, from: e.from, to: e.to, via: e.label, inferred: e.inferred });
  }

  // Join tables: two or more foreign keys to different tables and little else -> many-to-many between them.
  for (const [k, t] of m) {
    const targets = [...new Set(t.fks.map(f => f.to).filter(to => to !== k && m.has(to)))].map(to => m.get(to).name);
    const extra = [...t.cols.values()].filter(c => !c.fk && !c.pk && !TIMESTAMP.test(c.name)).length;
    if (targets.length === 2 && extra <= 1) {
      relations.push({ kind: 'many-to-many', from: targets[0], to: targets[1], via: t.name });
      tables[t.name].joinTable = true;
    }
  }

  // Importance: how many tables depend on it, how many it depends on, and how much code touches it.
  const score = n => { const x = tables[n]; return x.inbound * 3 + x.outbound + 2 * Math.log2(1 + x.reads + x.writes); };
  const max = Math.max(1, ...Object.keys(tables).map(score));
  for (const n of Object.keys(tables)) tables[n].importance = Math.round((score(n) / max) * 100);

  const add = (level, table, text) => findings.push({ level, table, text });
  for (const t of m.values()) {
    const x = tables[t.name];
    if (![...t.cols.values()].some(c => c.pk)) add('warn', t.name, 'No primary key. Rows can\'t be updated or deleted reliably, and ORMs and replication tools need one.');
    for (const f of t.fks) for (const k of f.cols.slice(0, 1)) if (!leads(t, k))
      add(f.inferred ? 'tip' : 'warn', t.name, `${t.cols.get(k)?.name || k} is ${f.inferred ? 'used as a link (by its name)' : 'a foreign key'} with no index. Joins on it, and deletes in the table it points to, scan the whole table (PostgreSQL doesn't index foreign keys for you).`);
    if (x.pattern === 'read-heavy' && !t.indexes.length) add('tip', t.name, `Read-heavy (${x.reads} reads vs ${x.writes} writes in code) but only the primary key is indexed. Check which columns its queries filter on.`);
    if (x.pattern === 'write-heavy' && t.indexes.length >= 5) add('tip', t.name, `Write-heavy with ${t.indexes.length} indexes: every insert or update has to maintain all of them.`);
    if (x.columns > 30) add('tip', t.name, `${x.columns} columns wide. Consider splitting rarely used columns into a side table.`);
    if (x.partition) add('info', t.name, `${x.partition[0].toUpperCase() + x.partition.slice(1)}.`);
    if (!x.inbound && !x.outbound) add('info', t.name, 'Not linked to any other table.');
    if (anyUse && x.pattern === 'unused' && !x.joinTable) add('info', t.name, 'No reads or writes found in app code. It may be unused, or accessed in a way this scan can\'t see.');
  }
  const order = { warn: 0, tip: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level] || tables[b.table].importance - tables[a.table].importance);
  return { tables, relations, findings, usageFound: anyUse };
}

module.exports = { analyze };
