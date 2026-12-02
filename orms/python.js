// Python: Django models, SQLAlchemy (declarative Column / mapped_column, core Table), SQLModel and Flask-SQLAlchemy.
const { key, table, col, addFk, index, inside } = require('../model');

const str = (s, re) => s.match(re)?.[1];
const firstWord = s => (s || '').replace(/^((Optional|Mapped)\[)+/, '').match(/[\w.]+/)?.[0].split('.').pop() || '?';

// Each top-level class: name, base list, and its indented body.
function* classes(text) {
  for (const c of text.matchAll(/^class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:[^\n]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/gm)) yield { cls: c[1], bases: c[2] || '', body: c[3] };
}

// app label = folder of models.py (or of the models/ package)
function appLabel(path) {
  const parts = path.split('/'); parts.pop();
  if (parts[parts.length - 1] === 'models') parts.pop();
  return parts.pop() || 'app';
}

function django(m, c, path) {
  const abstract = /abstract\s*=\s*True/.test(c.body);
  const t = abstract ? { name: c.cls, cols: new Map(), fks: [] }
    : table(m, str(c.body, /db_table\s*=\s*['"]([^'"]+)/) || `${appLabel(path)}_${c.cls.toLowerCase()}`, c.cls);
  if (abstract) m.bases.set(key(c.cls), t);
  for (const b of c.bases.split(',')) if (b.trim() && !/models\.Model/.test(b)) m.extends.push({ cls: key(c.cls), base: key(b.trim().split('.').pop()) });
  const colOf = {};
  for (const [, f, kind, a] of c.body.matchAll(/^[ \t]+(\w+)\s*=\s*models\.(\w+)\(([^\n]*)/gm)) {
    if (kind === 'ManyToManyField') continue;
    const unique = /unique\s*=\s*True/.test(a);
    const dbCol = str(a, /db_column\s*=\s*['"]([^'"]+)/), pk = /primary_key\s*=\s*True/.test(a);
    if (kind === 'ForeignKey' || kind === 'OneToOneField') {
      let to = str(a, /^\s*(?:to\s*=\s*)?['"]?([\w.]+)/) || '';
      to = /AUTH_USER_MODEL|get_user_model/.test(to + a) ? 'User' : to === 'self' ? c.cls : to.split('.').pop();
      const name = dbCol || f + '_id';
      col(t, name, 'ref', pk);
      addFk(t, [key(name)], to);
      colOf[f] = name;
      if (!/db_index\s*=\s*False/.test(a)) index(t, [name], unique || kind === 'OneToOneField'); // Django indexes foreign keys by default
    } else {
      col(t, dbCol || f, kind.replace(/Field$/, ''), pk);
      colOf[f] = dbCol || f;
      if (unique || /db_index\s*=\s*True/.test(a)) index(t, [dbCol || f], unique);
    }
  }
  // Meta: indexes = [models.Index(fields=[...])], unique_together / UniqueConstraint(fields=[...])
  for (const [, kind, fs] of c.body.matchAll(/(Index|UniqueConstraint)\(\s*fields\s*=\s*[[(]([^\])]*)[\])]/g))
    index(t, fs.split(',').map(x => x.trim().replace(/['"-]/g, '')).filter(Boolean).map(x => colOf[x] || x), kind === 'UniqueConstraint');
  const ut = str(c.body, /unique_together\s*=\s*[[(]\s*[[(]?([^\])]*)/);
  if (ut) index(t, ut.split(',').map(x => x.trim().replace(/['"]/g, '')).filter(Boolean).map(x => colOf[x] || x), true);
  if (!abstract && ![...t.cols.values()].some(x => x.pk)) t.cols = new Map([['id', { name: 'id', type: 'AutoField', pk: true, fk: false }], ...t.cols]);
}

function sqlalchemy(m, c) {
  const sqlmodel = /table\s*=\s*True/.test(c.bases);
  const name = str(c.body, /__tablename__\s*=\s*['"]([^'"]+)/) || (sqlmodel ? c.cls.toLowerCase() : null);
  const t = name ? table(m, name, c.cls) : { name: c.cls, cols: new Map(), fks: [] }; // no table name: a mixin / abstract base
  if (!name) m.bases.set(key(c.cls), t);
  for (const b of c.bases.split(',')) if (b.trim() && !/=/.test(b)) m.extends.push({ cls: key(c.cls), base: key(b.trim().split('.').pop()) });
  for (const line of c.body.split('\n')) {
    const f = line.match(/^[ \t]+(\w+)\s*(?::\s*([^=\n]+?))?\s*(?:=\s*(?:[\w.]+\.)?(\w+)\((.*))?$/);
    if (!f || f[1].startsWith('__') || /^(class|def|return)$/.test(f[1])) continue;
    const [, attr, ann, fn, a = ''] = f;
    const isCol = /^(Column|mapped_column)$/.test(fn) || (fn === 'Field' && sqlmodel) || (!fn && ann && (/^Mapped\[/.test(ann) || sqlmodel));
    if (!isCol || /relationship|Relationship/.test(a) || /^(Mapped\[)?(List|list)\[/.test(ann || '')) continue;
    const colName = str(a, /^\s*['"](\w+)['"]/) || attr;
    const type = str(a.replace(/^\s*['"]\w+['"]\s*,\s*/, ''), /^\s*(?:\w+\.)?((?!ForeignKey)[A-Z]\w*)/) || firstWord(ann);
    col(t, colName, type, /primary_key\s*=\s*True/.test(a));
    if (/\b(index|unique)\s*=\s*True/.test(a)) index(t, [colName], /unique\s*=\s*True/.test(a));
    const fk = str(a, /ForeignKey\(\s*['"]([\w.]+)['"]/) || str(a, /foreign_key\s*=\s*['"]([\w.]+)['"]/);
    if (fk) addFk(t, [key(colName)], fk.split('.').slice(-2)[0]);
    const fkCls = str(a, /ForeignKey\(\s*(\w+)\.\w+/);
    if (fkCls) addFk(t, [key(colName)], fkCls);
  }
  // __table_args__ = (Index('ix_name', 'a', 'b'), UniqueConstraint('a', 'b'))
  for (const [, kind, a] of c.body.matchAll(/\b(Index|UniqueConstraint)\(([^)]*)\)/g)) {
    const parts = a.split(',').map(x => x.trim()).filter(x => !/=/.test(x));
    if (kind === 'Index') parts.shift(); // first argument is the index name
    index(t, parts.map(x => x.replace(/['"]/g, '').split('.').pop()), kind === 'UniqueConstraint' || /unique\s*=\s*True/.test(a));
  }
}

// users = Table('users', metadata, Column('id', Integer, primary_key=True), ...)
function coreTables(m, text) {
  for (const d of text.matchAll(/\b(?:sa\.)?Table\(\s*['"](\w+)['"]\s*,/g)) {
    const t = table(m, d[1]), args = inside(text, text.indexOf('(', d.index));
    for (const [, name, a] of args.matchAll(/Column\(\s*['"](\w+)['"]\s*,?\s*((?:[^()]|\([^()]*\))*)\)/g)) {
      col(t, name, str(a, /^\s*(?:\w+\.)?([A-Z]\w*)/), /primary_key\s*=\s*True/.test(a));
      if (/\b(index|unique)\s*=\s*True/.test(a)) index(t, [name], /unique\s*=\s*True/.test(a));
      const fk = str(a, /ForeignKey\(\s*['"]([\w.]+)['"]/);
      if (fk) addFk(t, [key(name)], fk.split('.').slice(-2)[0]);
    }
  }
}

module.exports = (m, text, path) => {
  const dj = /models\.Model|=\s*models\.\w+Field\(/.test(text), sa = /__tablename__|mapped_column\(|Column\(|table\s*=\s*True/.test(text);
  if (!dj && !sa) return;
  for (const c of classes(text)) {
    if (dj && /=\s*models\.\w+\(/.test(c.body)) django(m, c, path);
    else if (sa && /__tablename__|Column\(|mapped_column\(|Mapped\[/.test(c.body) || /table\s*=\s*True/.test(c.bases)) sqlalchemy(m, c);
  }
  if (/Table\(\s*['"]/.test(text)) coreTables(m, text);
};
