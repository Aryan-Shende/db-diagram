// Go: GORM structs (gorm.Model, `gorm:"..."` tags, TableName() overrides, belongs-to / has-one / has-many by convention).
// sqlc, golang-migrate, goose and Atlas keep schemas in .sql files, which the SQL parser already reads.
const { key, table, col, addFk, index, later, inside, snake, plural } = require('../model');

const BUILTIN = /^(u?int\d*|float\d*|complex\d*|string|bool|byte|rune|any|interface\{\}|\[\]byte)$/;
const tags = tag => Object.fromEntries((tag.match(/gorm:"([^"]*)"/)?.[1] || '').split(';').filter(Boolean).map(p => { const [k, ...v] = p.split(':'); return [k.trim().toLowerCase(), v.join(':').trim()]; }));

module.exports = (m, text) => {
  if (!/gorm\.Model|gorm:"/.test(text)) return;
  const names = Object.fromEntries([...text.matchAll(/func\s*\(\s*(?:\w+\s+)?\*?(\w+)\s*\)\s*TableName\(\)\s*string\s*\{\s*return\s+"([^"]+)"/g)].map(x => [x[1], x[2]]));
  for (const s of text.matchAll(/type\s+(\w+)\s+struct\s*\{/g)) {
    const owner = s[1], body = inside(text, s.index + s[0].length - 1);
    if (!/gorm|^\s*ID\s/m.test(body)) continue; // ponytail: a gorm file's struct counts as a model if it has gorm tags or an ID field
    const t = table(m, names[owner] || plural(snake(owner)), owner);
    const fields = [...body.matchAll(/^\s*(\w+)(?:\s+([*\[\]\w.]+))?(?:\s+`([^`]*)`)?\s*(?:\/\/.*)?$/gm)].map(([, n, type, tag = '']) => ({ n, type, tag: tags(tag) }));
    const has = new Set(fields.map(f => f.n));
    for (const { n, type, tag } of fields) {
      if ('-' in tag) continue;
      if (!type) { // embedded struct
        if (n === 'Model' || /gorm\.Model/.test(body) && n === 'gorm') continue;
        m.extends.push({ cls: key(owner), base: key(n) });
        continue;
      }
      const base = type.replace(/^[*\[\]]+/, '');
      const isModel = /^[A-Z]/.test(base) && !base.includes('.') && !BUILTIN.test(base);
      if (!isModel) {
        const c = tag.column || snake(n);
        col(t, c, base, n === 'ID' || 'primarykey' in tag || 'primary_key' in tag);
        if ('index' in tag || 'uniqueindex' in tag || 'unique' in tag) index(t, [c], !('index' in tag));
        continue;
      }
      if ('many2many' in tag) continue;
      if (type.startsWith('[]')) { later(m, base, snake(tag.foreignkey || owner + 'ID'), owner); continue; } // has many
      const fkField = tag.foreignkey || n + 'ID';
      if (has.has(fkField)) later(m, owner, snake(fkField), base); // belongs to
      else later(m, base, snake(tag.foreignkey || owner + 'ID'), owner); // has one
    }
    if (/gorm\.Model/.test(body)) index(t, ['deleted_at']); // gorm.Model indexes deleted_at
    if (/gorm\.Model/.test(body)) t.cols = new Map([
      ['id', { name: 'id', type: 'uint', pk: true, fk: false }], ['created_at', { name: 'created_at', type: 'time', pk: false, fk: false }],
      ['updated_at', { name: 'updated_at', type: 'time', pk: false, fk: false }], ['deleted_at', { name: 'deleted_at', type: 'time', pk: false, fk: false }], ...t.cols]);
  }
};
