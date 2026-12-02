// Java / Kotlin: JPA and Hibernate (@Entity, @Table, @Column, @Id, @ManyToOne/@OneToOne + @JoinColumn, @MappedSuperclass).
// Default names follow Spring Boot's naming strategy: snake_case tables and columns.
const { key, table, col, addFk, index, inside, snake } = require('../model');

const str = (s, re) => s.match(re)?.[1];
const ANN = '@[\\w:.]+(?:\\s*\\((?:[^()]|\\([^()]*\\))*\\))?\\s+';
const JAVA_FIELD = new RegExp(`((?:${ANN})*)((?:(?:private|protected|public|final|static|transient|volatile)\\s+)*)([\\w.]+(?:<[^;=()]*>)?(?:\\[\\])?)\\s+(\\w+)\\s*(?:=[^;]*)?;`, 'g');
const KOTLIN_FIELD = new RegExp(`((?:${ANN})*)(?:(?:private|protected|public|internal|open|override|lateinit)\\s+)*(?:val|var)\\s+(\\w+)\\s*:\\s*([\\w.]+)`, 'g');

// Drop nested { } blocks (method bodies, initialisers) so only class-level declarations remain.
function flatten(s) { let prev; do { prev = s; s = s.replace(/\{[^{}]*\}/g, ';'); } while (s !== prev); return s; }

function field(t, A, name, type) {
  if (/@(OneToMany|ManyToMany|Transient|ElementCollection)\b/.test(A)) return;
  const simple = type.replace(/<.*$/, '').split('.').pop();
  const rel = A.match(/@(ManyToOne|OneToOne)\b/);
  if (rel) {
    if (rel[1] === 'OneToOne' && /mappedBy\s*=/.test(A)) return; // inverse side holds no key
    const c = str(A, /@JoinColumn\s*\(\s*"([^"]+)"/) || str(A, /@JoinColumn\s*\([^)]*\bname\s*=\s*"([^"]+)"/) || snake(name) + '_id';
    col(t, c, 'ref');
    addFk(t, [key(c)], str(A, /targetEntity\s*=\s*(\w+)/) || simple);
    return;
  }
  const c = str(A, /@(?:\w+:)?Column\s*\([^)]*\bname\s*=\s*"([^"]+)"/) || snake(name);
  col(t, c, simple, /@(?:\w+:)?(Id|EmbeddedId)\b/.test(A));
  if (/unique\s*=\s*true/.test(A)) index(t, [c], true);
}

module.exports = (m, text, path) => {
  if (!/@(Entity|MappedSuperclass)\b/.test(text)) return;
  const kotlin = path.endsWith('.kt');
  for (const e of text.matchAll(/@(Entity|MappedSuperclass)\b([\s\S]*?)\bclass\s+(\w+)/g)) {
    const [, kind, header, cls] = e;
    let i = e.index + e[0].length, region = '';
    const rest = text.slice(i), ctor = rest.match(/^\s*\(/);
    if (ctor) { const p = inside(rest, rest.indexOf('(')); region += p + '\n'; i += rest.indexOf('(') + p.length + 2; }
    const tail = text.slice(i), sup = tail.match(/^[^{;]*?(?:extends|:)\s*(\w+)/), open = tail.match(/^[^{;]*\{/);
    if (open) region += flatten(inside(tail, open[0].length - 1));

    const t = kind === 'Entity'
      ? table(m, str(header, /@Table\s*\(\s*(?:name\s*=\s*)?"([^"]+)"/) || str(header, /@Table\s*\([^)]*\bname\s*=\s*"([^"]+)"/) || snake(cls), cls)
      : { name: cls, cols: new Map(), fks: [] };
    if (kind === 'MappedSuperclass') m.bases.set(key(cls), t);
    // @Table(indexes = { @Index(columnList = "a, b", unique = true) })
    for (const [, a] of header.matchAll(/@Index\s*\(([^)]*)\)/g)) index(t, (str(a, /columnList\s*=\s*"([^"]+)"/) || '').split(','), /unique\s*=\s*true/.test(a));
    if (sup) m.extends.push({ cls: key(cls), base: key(sup[1]) });

    if (kotlin) for (const [, A, name, type] of region.matchAll(KOTLIN_FIELD)) field(t, A, name, type);
    else for (const [, A, mods, type, name] of region.matchAll(JAVA_FIELD)) {
      if (/\b(static|transient)\b/.test(mods) || /^(return|throw|new|else)$/.test(type)) continue;
      field(t, A, name, type);
    }
  }
};
