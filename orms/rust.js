// Rust: Diesel (schema.rs table! / joinable!) and SeaORM (DeriveEntityModel entities).
// SQLx and refinery keep schemas in .sql migrations, which the SQL parser already reads.
const { key, table, col, addFk, index, later, inside, snake } = require('../model');

const str = (s, re) => s.match(re)?.[1];
const unwrap = s => s.trim().replace(/^(?:Nullable|Option)<(.+)>$/, '$1');

function diesel(m, text) {
  for (const d of text.matchAll(/table!\s*\{\s*(?:use[^;]*;\s*)*(?:#\[[^\]]*\]\s*)*([\w.]+)\s*(?:\(([^)]*)\))?\s*\{([^}]*)\}/g)) {
    const [, name, pks = 'id', body] = d, t = table(m, name), pk = new Set(pks.split(',').map(key));
    for (const [, c, type] of body.matchAll(/(\w+)\s*->\s*([^,\n]+)/g)) col(t, c, unwrap(type), pk.has(key(c)));
  }
  for (const [, from, to, c] of text.matchAll(/joinable!\s*\(\s*(\w+)\s*->\s*(\w+)\s*\(\s*(\w+)\s*\)\s*\)/g)) {
    const t = m.get(key(from));
    if (t) addFk(t, [key(c)], to);
  }
}

function seaorm(m, text, path) {
  const name = str(text, /table_name\s*=\s*"([^"]+)"/), s = text.match(/struct\s+Model\s*\{/);
  if (!name || !s) return;
  const t = table(m, name, path.split('/').pop().replace(/\.rs$/, '')); // module name, used by `super::<module>::Entity`
  for (const [, attrs, f, type] of inside(text, s.index + s[0].length - 1).matchAll(/((?:#\[[^\]]*\]\s*)*)pub\s+(\w+)\s*:\s*([^,\n]+)/g))
  {
    const c = str(attrs, /column_name\s*=\s*"([^"]+)"/) || f;
    col(t, c, unwrap(type), /primary_key/.test(attrs));
    if (/\b(unique|indexed)\b/.test(attrs)) index(t, [c], /\bunique\b/.test(attrs));
  }
  for (const [, target, from] of text.matchAll(/belongs_to\s*=\s*"([^"]+)"[^\]]*?from\s*=\s*"([^"]+)"/g))
    later(m, name, snake(from.split('::').pop()), target.split('::').slice(-2)[0]);
}

module.exports = (m, text, path) => {
  if (/table!\s*\{/.test(text)) diesel(m, text);
  if (/DeriveEntityModel/.test(text)) seaorm(m, text, path);
};
