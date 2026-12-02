// Counts where code reads and writes each table: ORM calls and raw SQL in strings.
// This measures code, not traffic: one call in a hot loop counts the same as one in an admin script.
// ponytail: regex call-site counting (a JS array named like a Drizzle table can be miscounted); real read/write volume needs database statistics (e.g. pg_stat_user_tables).
const { key, singular, NOT_APP } = require('./model');

const READ = /^(find\w*|get\w*|filter|exclude|all|where|select\w*|count\w*|aggregate|exists|first|last|take|pluck|query|load\w*|search|fetch\w*|list|includes|joins|scan|scalars?|one|one_or_none|values|values_list|annotate|order_by|limit|distinct|raw|stream|paginate|sum|avg|min|max)$/i;
const WRITE = /^(create\w*|insert\w*|update\w*|upsert\w*|delete\w*|destroy\w*|remove\w*|save\w*|bulk_\w+|bulkCreate|increment|decrement|persist|merge|put|set|replace\w*|truncate|restore|soft_delete|touch|import|execute_update)$/i;
const SCHEMA = /(^|\/)(migrations?|migrate|schema)(\/|\.\w+$)|\.prisma$/;

function usage(files, m) {
  // Spring Data: interface UserRepository extends JpaRepository<User, Long>  ->  userRepository means User
  const alias = new Map(m.alias);
  for (const f of files) for (const [, repo, entity] of f.text.matchAll(/interface\s+(\w+)\s+extends\s+\w*Repository\s*<\s*(\w+)/g)) {
    const t = alias.get(key(entity)) || (m.has(key(entity)) ? key(entity) : null);
    if (t) alias.set(key(repo), t);
  }
  // A name in code -> table key. Class/model names, table names, and xRepository / xRepo / xDao / xModel / plural variables.
  const resolve = (name, loose) => {
    if (!name) return null;
    const k = key(name);
    if (alias.has(k)) return alias.get(k);
    if (m.has(k) && (loose || /^[A-Z]/.test(name))) return k;
    const bare = k.replace(/(repository|repo|dao|model|table|entity)$/, '');
    if (bare !== k && bare) return resolve(bare, true) || resolve(singular(bare), true);
    return loose ? alias.get(singular(k)) || (m.has(singular(k)) ? singular(k) : null) : null;
  };

  const out = {};
  const hit = (t, kind, path) => {
    if (!t || !kind) return;
    const u = (out[t] = out[t] || { reads: 0, writes: 0, files: new Set() });
    u[kind]++; u.files.add(path);
  };
  const op = name => (WRITE.test(name) ? 'writes' : READ.test(name) ? 'reads' : null);

  for (const f of files) {
    if (NOT_APP.test(f.path) || SCHEMA.test(f.path) && !/\.sql$/.test(f.path)) continue;
    const t = f.text.replace(/^\s*from\s+\S+\s+import\b.*$/gm, ''); // Python imports aren't SQL
    // Raw SQL anywhere (strings, .sql query files, JPQL).
    // only FROM / JOIN inside a SELECT statement (up to the end of its string), not `import x from "y"`
    for (const [q] of t.matchAll(/\bselect\s[^;`']*/gi))
      for (const [, n] of q.matchAll(/\b(?:from|join)\s+[`"[]?(\w+)/gi)) hit(resolve(n, true), 'reads', f.path);
    for (const [, n] of t.matchAll(/\b(?:insert\s+(?:ignore\s+)?into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+[`"[]?(\w+)[`"\]]?\s+(?:\(|values|set|where|select|using|;|$)/gim)) hit(resolve(n, true), 'writes', f.path);
    // ORM calls: User.findAll(), User.objects.filter(), prisma.user.create(), this.userRepository.save(), Post.where()
    for (const [, n, method] of t.matchAll(/\b([A-Za-z_]\w*)\s*(?:\.\s*objects)?\s*\.\s*([a-zA-Z_]\w*)\s*[(!]/g)) {
      const kind = op(method);
      if (kind) hit(resolve(n, false), kind, f.path);
    }
    // SQLAlchemy / Drizzle / Diesel style: query(User), select(User), db.insert(users), insert_into(users::table)
    for (const [, fn, q, n] of t.matchAll(/\b(query|select|from|insert|insert_into|update|delete|into)\s*\(\s*(['"&]?)(\w+)/g)) {
      const kind = /^(query|select|from)$/.test(fn) ? 'reads' : 'writes';
      hit(resolve(n, !!q || kind === 'writes' || /^[A-Z]/.test(n)), kind, f.path);
    }
    // Knex / query builders: knex('users').where(...), db('users').insert(...)
    for (const [, n, method] of t.matchAll(/\b(?:knex|db|trx|qb)\s*\(\s*['"](\w+)['"]\s*\)\s*\.\s*(\w+)/g)) hit(resolve(n, true), op(method) || 'reads', f.path);
    // GORM: db.Find(&users), db.Create(&user), db.Model(&User{}).Updates(...)
    for (const [, method, n] of t.matchAll(/\.(Find|First|Last|Take|Scan|Count|Pluck|Create|Save|Updates?|UpdateColumns?|Delete|Model)\s*\(\s*&(\w+)/g))
      hit(resolve(n, true), /^(Find|First|Last|Take|Scan|Count|Pluck)$/.test(method) ? 'reads' : method === 'Model' ? null : 'writes', f.path);
    // Diesel / SeaORM: users::table.load(), cake::Entity::find()
    for (const [, n, method] of t.matchAll(/\b(\w+)::(?:Entity|table)\s*(?:::|\.)\s*(\w+)/g)) hit(resolve(n, true), op(method) || 'reads', f.path);
  }
  for (const u of Object.values(out)) u.files = u.files.size;
  return out; // { tableKey: { reads, writes, files } }
}

module.exports = { usage };
