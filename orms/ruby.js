// Ruby on Rails: db/schema.rb (create_table, t.<type>, t.references, add_foreign_key).
// ponytail: only schema.rb, which Rails keeps current; replaying db/migrate would need up/down awareness.
const { key, table, col, addFk, index, plural, singular } = require('../model');

const str = (s, re) => s.match(re)?.[1];

module.exports = (m, text, path) => {
  if (!/(^|\/)schema\.rb$/.test(path) || !/create_table/.test(text)) return;
  for (const [, name, opts, p, body] of text.matchAll(/create_table\s+["':]?(\w+)["']?([^\n]*?)do\s*\|(\w+)\|([\s\S]*?)^\s*end\b/gm)) {
    const t = table(m, name);
    if (!/id:\s*false/.test(opts)) col(t, str(opts, /primary_key:\s*["':]?(\w+)/) || 'id', str(opts, /id:\s*:(\w+)/) || 'bigint', true);
    // t.index ["a", "b"], unique: true
    for (const [, cs, rest] of body.matchAll(new RegExp(`^[ \\t]*${p}\\.index[ \\t]+\\[([^\\]]*)\\]([^\\n]*)`, 'gm')))
      index(t, cs.split(',').map(x => x.trim().replace(/["':]/g, '')), /unique:\s*true/.test(rest));
    for (const [, fn, c, rest] of body.matchAll(new RegExp(`^[ \\t]*${p}\\.(\\w+)[ \\t]+["':]?(\\w+)["']?([^\\n]*)`, 'gm'))) {
      if (/^(index|check_constraint|exclusion_constraint)$/.test(fn)) continue;
      if (fn === 'references' || fn === 'belongs_to') {
        col(t, c + '_id', str(rest, /type:\s*:(\w+)/) || 'bigint');
        if (!/index:\s*false/.test(rest)) index(t, [c + '_id'], /unique:\s*true/.test(rest)); // Rails indexes references by default
        if (/polymorphic:\s*true/.test(rest)) col(t, c + '_type', 'string');
        else addFk(t, [key(c + '_id')], str(rest, /to_table:\s*["':]?(\w+)/) || plural(c));
      } else col(t, c, fn);
    }
    for (const [, fn] of body.matchAll(new RegExp(`^\\s*${p}\\.(timestamps)\\b`, 'gm'))) { col(t, 'created_at', 'datetime'); col(t, 'updated_at', 'datetime'); }
  }
  for (const [, name, list, one, rest] of text.matchAll(/add_index\s+["':]?(\w+)["']?\s*,\s*(?:\[([^\]]*)\]|([:"'\w]+))([^\n]*)/g)) {
    const t = m.get(key(name)), cs = list || one;
    if (t) index(t, cs.split(',').map(x => x.trim().replace(/["':]/g, '')).filter(x => /^\w+$/.test(x)), /unique:\s*true/.test(rest || ''));
  }
  for (const [, from, to, o] of text.matchAll(/add_foreign_key\s+["':]?(\w+)["']?\s*,\s*["':]?(\w+)["']?([^\n]*)/g)) {
    const t = m.get(key(from));
    if (t) addFk(t, [key(str(o, /column:\s*["':]?(\w+)/) || singular(to) + '_id')], to);
  }
};
