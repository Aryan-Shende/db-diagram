// JavaScript / TypeScript: TypeORM, MikroORM, sequelize-typescript (decorators), Sequelize (define/init),
// Drizzle (pgTable/mysqlTable/sqliteTable) and Knex migrations (createTable/alterTable).
const { key, table, col, addFk, index, later, splitTop, inside, snake, plural, lowerFirst } = require('../model');

const str = (s, re) => s.match(re)?.[1];
const ARGS = '(?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*'; // decorator/call args, two levels of nested parens
const COLUMN_DEC = new RegExp(`@(?:Column|PrimaryColumn|PrimaryGeneratedColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|ObjectIdColumn|PrimaryKey|Property|Enum|SerializedPrimaryKey)\\b(?:\\s*\\((${ARGS})\\))?`);

function decorators(m, text) {
  const mikro = /@mikro-orm/.test(text), seqTs = /sequelize-typescript/.test(text);
  for (const e of text.matchAll(/@(Entity|Table)\b(?:\s*\(([^)]*)\))?\s*(?:@\w+(?:\s*\([^)]*\))?\s*)*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)[^{]*\{/g)) {
    const [, , args = '', cls] = e;
    const def = seqTs ? plural(cls) : snake(cls);
    const t = table(m, str(args, /^\s*['"]([^'"]+)/) || str(args, /(?:name|tableName)\s*:\s*['"]([^'"]+)/) || def, cls);
    const body = inside(text, e.index + e[0].length - 1);
    const props = new RegExp(`((?:@\\w+(?:\\s*\\(${ARGS}\\))?\\s*)+)(?:(?:public|private|protected|readonly|declare|override)\\s+)*(\\w+)[!?]?\\s*:\\s*([\\w.]+)`, 'g');
    for (const [, D, prop, tsType] of body.matchAll(props)) {
      if (/@(OneToMany|ManyToMany|BelongsTo|HasMany|HasOne|BelongsToMany)\b/.test(D)) continue;
      const rel = D.match(/@(ManyToOne|OneToOne)\b/);
      if (rel) {
        if (rel[1] === 'OneToOne' && !/@JoinColumn|owner\s*:\s*true/.test(D)) continue; // inverse side holds no key
        const name = str(D, /@JoinColumn\s*\(\s*\{[^}]*name\s*:\s*['"]([^'"]+)/) || str(D, /(?:fieldName|joinColumn)\s*:\s*['"]([^'"]+)/) || (mikro ? snake(prop) + '_id' : prop + 'Id');
        col(t, name, 'ref');
        addFk(t, [key(name)], str(D, /=>\s*(\w+)/) || tsType);
        if (/@Index\b/.test(D)) index(t, [name]);
        continue;
      }
      const c = D.match(COLUMN_DEC);
      if (!c) continue;
      const a = c[1] || '';
      const name = str(a, /\bname\s*:\s*['"]([^'"]+)/) || str(a, /fieldName\s*:\s*['"]([^'"]+)/) || str(D, /field\s*:\s*['"]([^'"]+)/) || (mikro ? snake(prop) : prop);
      const type = str(a, /type\s*:\s*['"]?([\w.]+)/) || str(a, /^\s*['"](\w+)['"]/) || str(D, /DataTypes?\.(\w+)/) || tsType;
      col(t, name, type.replace(/^DataTypes?\./, ''), /@Primary|@PrimaryKey|primaryKey\s*:\s*true|primary\s*:\s*true/.test(D));
      if (/@Index\b|@Unique\b|unique\s*:\s*true|index\s*:\s*true/.test(D)) index(t, [name], /@Unique\b|unique\s*:\s*true/.test(D));
      const fk = str(D, /@ForeignKey\s*\(\s*\(\)\s*=>\s*(\w+)/);
      if (fk) addFk(t, [key(name)], fk);
    }
    if (seqTs && ![...t.cols.values()].some(c => c.pk)) t.cols = new Map([['id', { name: 'id', type: 'INTEGER', pk: true, fk: false }], ...t.cols]);
  }
}

// sequelize.define('User', {...}, {...}) and User.init({...}, {...})
function sequelize(m, text) {
  const defs = [];
  for (const d of text.matchAll(/(?:(?:const|let|var)\s+(\w+)\s*=\s*)?\w+\.define\(\s*['"](\w+)['"]\s*,\s*\{/g)) defs.push({ cls: d[1] || d[2], model: d[2], at: d.index + d[0].length - 1 });
  for (const d of text.matchAll(/\b(\w+)\.init\(\s*\{/g)) if (new RegExp(`class\\s+${d[1]}\\s+extends\\s+Model\\b`).test(text)) defs.push({ cls: d[1], model: d[1], at: d.index + d[0].length - 1 });
  for (const { cls, model, at } of defs) {
    const attrs = inside(text, at), after = text.slice(at + attrs.length + 2);
    const opts = /^\s*,\s*\{/.test(after) ? inside(after, after.indexOf('{')) : '';
    const name = str(opts, /tableName\s*:\s*['"]([^'"]+)/) || (/freezeTableName\s*:\s*true/.test(opts) ? str(opts, /modelName\s*:\s*['"]([^'"]+)/) || model : plural(str(opts, /modelName\s*:\s*['"]([^'"]+)/) || model));
    const t = table(m, name, cls);
    m.alias.set(key(model), key(name));
    for (const entry of splitTop(attrs)) {
      const e = entry.match(/^['"]?(\w+)['"]?\s*:\s*([\s\S]*)$/);
      if (!e) continue;
      const [, prop, v] = e, c = str(v, /field\s*:\s*['"]([^'"]+)/) || prop;
      col(t, c, str(v, /(?:DataTypes|Sequelize|DataType)\.(\w+)/) || '?', /primaryKey\s*:\s*true/.test(v));
      if (/unique\s*:\s*(true|['"])/.test(v)) index(t, [c], true);
      const ref = str(v, /references\s*:\s*\{[^}]*model\s*:\s*['"]?(\w+)/);
      if (ref) addFk(t, [key(c)], ref);
    }
    for (const [, ix] of opts.matchAll(/\{([^{}]*fields\s*:[^{}]*)\}/g))
      index(t, (str(ix, /fields\s*:\s*\[([^\]]*)\]/) || '').split(',').map(f => f.trim().replace(/['"]/g, '')), /unique\s*:\s*true/.test(ix));
    if (![...t.cols.values()].some(c => c.pk)) t.cols = new Map([['id', { name: 'id', type: 'INTEGER', pk: true, fk: false }], ...t.cols]);
  }
  // Post.belongsTo(User, { foreignKey: 'authorId' }) / User.hasMany(Post) -> key on Post
  for (const [, a, kind, b, o = ''] of text.matchAll(/(?:\w+\.)?(\w+)\.(belongsTo|hasMany|hasOne)\(\s*(?:\w+\.)?(\w+)\s*(?:,\s*\{([^}]*)\})?/g)) {
    const fk = str(o, /foreignKey\s*:\s*(?:\{\s*name\s*:\s*)?['"](\w+)['"]/);
    if (kind === 'belongsTo') later(m, a, fk || lowerFirst(b) + 'Id', b);
    else later(m, b, fk || lowerFirst(a) + 'Id', a);
  }
}

// export const users = pgTable('users', { id: serial('id').primaryKey(), ... })
function drizzle(m, text) {
  for (const d of text.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:pg|mysql|sqlite|singlestore)Table\(\s*['"]([^'"]+)['"]\s*,\s*\{/g)) {
    const t = table(m, d[2], d[1]), open = d.index + d[0].length - 1, cols = inside(text, open), colOf = {};
    for (const entry of splitTop(cols)) {
      const e = entry.match(/^['"]?(\w+)['"]?\s*:\s*(\w+)\(\s*(?:['"]([^'"]+)['"])?([\s\S]*)$/);
      if (!e) continue;
      const [, prop, fn, name = prop, rest] = e;
      col(t, name, fn, /\.primaryKey\(\)/.test(rest));
      colOf[prop] = name;
      if (/\.unique\(\)/.test(rest)) index(t, [name], true);
      const ref = str(rest, /\.references\(\s*\(\)\s*(?::\s*\w+\s*)?=>\s*(\w+)\./);
      if (ref) addFk(t, [key(name)], ref);
    }
    // third argument: (t) => [index('x').on(t.a, t.b), uniqueIndex()...]
    const tail = text.slice(open + cols.length + 2), arrow = tail.indexOf('=>');
    const extra = /^\s*,/.test(tail) && arrow >= 0 ? inside(tail, arrow + tail.slice(arrow).search(/[({[]/)) : '';
    for (const [, kind, on] of extra.matchAll(/(uniqueIndex|index|unique)\([^)]*\)\s*\.on\(([^)]*)\)/g))
      index(t, on.split(',').map(x => colOf[x.trim().split('.').pop()] || x.trim().split('.').pop()), kind !== 'index');
  }
}

// knex.schema.createTable('users', (t) => { t.increments(); t.string('email'); t.integer('user_id').references('users.id') })
// ponytail: dropTable/dropColumn ignored, since a migration's down() would otherwise erase what up() created.
const KNEX_SKIP = /^(index|unique|dropColumns?|dropForeign|dropPrimary|dropIndex|dropUnique|dropTimestamps|renameColumn|comment|engine|charset|collate|inherits|check|setNullable|dropNullable)$/;
function knex(m, text) {
  for (const d of text.matchAll(/\.(createTable|createTableIfNotExists|alterTable)\(\s*['"](\w+)['"]\s*,\s*(?:async\s*)?(?:function\s*)?\(?\s*(\w+)\s*\)?\s*(?:=>)?\s*\{/g)) {
    const [, op, name, p] = d;
    const t = op === 'alterTable' && m.has(key(name)) ? m.get(key(name)) : table(m, name);
    const body = inside(text, d.index + d[0].length - 1);
    for (const s of body.split(new RegExp(`(?:^|[;\\n{}])\\s*${p}\\s*\\.`)).slice(1)) {
      const c = s.match(/^(\w+)\(\s*(?:\[([^\]]*)\]|['"]([\w.]+)['"])?(?:\s*,\s*['"]([^'"]+)['"])?/);
      if (!c) continue;
      const [, fn, arr, name1, arg2] = c;
      const names = arr ? arr.split(',').map(x => x.trim().replace(/['"]/g, '')) : name1 ? [name1] : [];
      if (fn === 'index' || fn === 'unique') { index(t, names, fn === 'unique'); continue; }
      if (KNEX_SKIP.test(fn)) continue;
      const ref = s.match(/references\(\s*['"]([\w.]+)['"]\s*\)(?:[\s\S]*?inTable\(\s*['"](\w+)['"])?/);
      const target = ref && (ref[2] || (ref[1].includes('.') ? ref[1].split('.')[0] : null));
      if (fn === 'timestamps') { col(t, 'created_at', 'timestamp'); col(t, 'updated_at', 'timestamp'); }
      else if (fn === 'primary') for (const n of names) col(t, n, '?', true);
      else if (fn === 'foreign') { if (target) addFk(t, names.map(key), target); }
      else if (/^(big)?increments$/i.test(fn)) col(t, names[0] || 'id', fn, true);
      else if (names[0]) {
        col(t, names[0], fn === 'specificType' ? arg2 : fn, /\.primary\(\)/.test(s));
        if (/\.(index|unique)\(\)/.test(s)) index(t, [names[0]], /\.unique\(\)/.test(s));
        if (target) addFk(t, [key(names[0])], target);
      }
    }
  }
}

module.exports = (m, text) => {
  if (/@(Entity|Table)\b/.test(text)) decorators(m, text);
  if (/\.define\(|\.init\(\s*\{|\.(belongsTo|hasMany|hasOne)\(/.test(text)) sequelize(m, text);
  if (/(pg|mysql|sqlite|singlestore)Table\(/.test(text)) drizzle(m, text);
  if (/\.(createTable|alterTable)\(/.test(text)) knex(m, text);
};
