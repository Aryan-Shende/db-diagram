// Run: node test.js
const assert = require('assert');
const { parseFiles, toGraph } = require('./parse');
// The graph as compact text, so assertions read like the diagram: tables, columns, then `child }o--|| parent : "col"` edges.
const toMermaid = m => { const g = toGraph(m); return ['erDiagram',
  ...g.tables.flatMap(t => [`  ${t.name} {`, ...t.cols.map(c => `    ${c.type} ${c.name}${[c.pk && ' PK', c.fk && (c.pk ? ', FK' : ' FK')].filter(Boolean).join('')}`), '  }']),
  ...g.edges.map(e => `  ${e.from} }o--|| ${e.to} : "${e.label}"`)].join('\n'); };

const cols = (m, t) => [...m.get(t).cols.values()].map(c => `${c.name}:${c.type}${c.pk ? ':PK' : ''}${c.fk ? ':FK' : ''}`);

// ---- SQL: Postgres-style migrations, applied in path order ----
let m = parseFiles([
  { path: '/m/001/migration.sql', text: `
    -- users table; don't break on apostrophes in comments
    CREATE TABLE IF NOT EXISTS "public"."users" (
      "id" SERIAL NOT NULL,
      "email" VARCHAR(255) NOT NULL DEFAULT 'a;b',
      "balance" NUMERIC(10, 2),
      key TEXT,
      CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
      UNIQUE ("email")
    );
    /* block comment; with semicolon */
    CREATE TABLE posts (id BIGINT PRIMARY KEY, author_id INT NOT NULL REFERENCES users(id), title TEXT);
    CREATE TABLE tags (id INT PRIMARY KEY);
    CREATE TABLE post_tags (post_id BIGINT, tag_id INT, PRIMARY KEY (post_id, tag_id));
  ` },
  { path: '/m/002/migration.sql', text: `
    ALTER TABLE "post_tags" ADD CONSTRAINT "pt_post" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE;
    ALTER TABLE post_tags ADD CONSTRAINT pt_tag FOREIGN KEY (tag_id) REFERENCES tags (id);
    ALTER TABLE posts ADD COLUMN slug TEXT, DROP COLUMN title;
    CREATE TABLE tmp (id INT);
    DROP TABLE IF EXISTS tmp CASCADE;
  ` },
]);
assert.deepStrictEqual([...m.keys()], ['users', 'posts', 'tags', 'post_tags']);
assert.deepStrictEqual(cols(m, 'users'), ['id:SERIAL:PK', 'email:VARCHAR(255)', 'balance:NUMERIC(10, 2)', 'key:TEXT']);
assert.deepStrictEqual(cols(m, 'posts'), ['id:BIGINT:PK', 'author_id:INT:FK', 'slug:TEXT']);
assert.deepStrictEqual(cols(m, 'post_tags'), ['post_id:BIGINT:PK:FK', 'tag_id:INT:PK:FK']);

let d = toMermaid(m);
assert.ok(d.startsWith('erDiagram\n'));
assert.ok(d.includes('    VARCHAR(255) email\n'), d);
assert.ok(d.includes('    NUMERIC(10, 2) balance\n'), d);
assert.deepStrictEqual(toGraph(m).edges.find(e => e.from === 'posts'), { from: 'posts', fromCol: 'author_id', to: 'users', toCol: 'id', label: 'author_id', kind: 'many-to-one', inferred: false }, 'edge targets the parent primary key row');
assert.ok(d.includes('    INT author_id FK\n'), d);
assert.ok(d.includes('    BIGINT post_id PK, FK\n'), d);
assert.ok(d.includes('  posts }o--|| users : "author_id"'), d);
assert.ok(d.includes('  post_tags }o--|| posts : "post_id"'), d);
assert.ok(d.includes('  post_tags }o--|| tags : "tag_id"'), d);
assert.ok(!d.includes('tmp'), 'dropped table is gone');

// ---- MySQL: backticks, inline index definitions ----
m = parseFiles([{ path: 'a.sql', text: 'CREATE TABLE `orders` (`id` int NOT NULL AUTO_INCREMENT, `user_id` int, PRIMARY KEY (`id`), KEY `idx_user` (`user_id`), CONSTRAINT `fk_u` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)) ENGINE=InnoDB;' }]);
assert.deepStrictEqual(cols(m, 'orders'), ['id:int:PK', 'user_id:int:FK']);
assert.ok(!toMermaid(m).includes('}o--||'), 'relation to an unknown table is not drawn');

// ---- Prisma: @@map/@map, relations, composite id; schema.prisma wins over its migrations ----
m = parseFiles([
  { path: 'prisma/migrations/1/migration.sql', text: 'CREATE TABLE "users" ("id" SERIAL, "stale" TEXT);' },
  { path: 'prisma/schema.prisma', text: `
    // comment with model Fake { }
    enum Role { USER ADMIN }
    model User {
      id    Int     @id @default(autoincrement())
      email String  @unique
      role  Role    @default(USER)
      posts Post[]
      @@map("users")
    }
    model Post {
      id       Int     @id
      authorId Int     @map("author_id")
      author   User    @relation(fields: [authorId], references: [id])
      note     String?
    }
    model Like {
      userId Int
      postId Int
      post   Post @relation(fields: [postId], references: [id])
      @@id([userId, postId])
    }
  ` },
]);
assert.deepStrictEqual([...m.keys()], ['users', 'post', 'like']);
assert.deepStrictEqual(cols(m, 'users'), ['id:Int:PK', 'email:String', 'role:Role']);
assert.deepStrictEqual(cols(m, 'post'), ['id:Int:PK', 'author_id:Int:FK', 'note:String?']);
assert.deepStrictEqual(cols(m, 'like'), ['userId:Int:PK:FK', 'postId:Int:PK:FK'], 'userId links to users by name');
d = toMermaid(m);
assert.ok(d.includes('  Post }o--|| users : "author_id"'), d);
assert.ok(d.includes('  Like }o--|| Post : "postId"'), d);
assert.ok(d.includes('    String? note\n'), d);

// ---- nothing found ----
assert.strictEqual(toMermaid(parseFiles([{ path: 'seed.sql', text: "INSERT INTO users VALUES (1, 'x');" }])), 'erDiagram');

// ---- ORMs: one realistic snippet each; check tables, keys and the relation line ----
const rel = (files, ...lines) => { const d = toMermaid(parseFiles(files)); for (const l of lines) assert.ok(d.includes(l), `missing "${l}" in\n${d}`); return parseFiles(files); };

// TypeORM
m = rel([{ path: 'src/user.entity.ts', text: `
  @Entity('users') export class User {
    @PrimaryGeneratedColumn() id: number;
    @Column({ type: 'varchar', name: 'first_name' }) firstName: string;
    @OneToMany(() => Post, (p) => p.author) posts: Post[];
  }
  @Entity() export class BlogPost {
    @PrimaryGeneratedColumn('uuid') id: string;
    @ManyToOne(() => User, (u) => u.posts) @JoinColumn({ name: 'author_id' }) author: User;
    @ManyToOne(() => User) editor: User;
    @BeforeInsert() touch() {}
  }` }], '  blog_post }o--|| users : "author_id"', '  blog_post }o--|| users : "editorId"');
assert.deepStrictEqual(cols(m, 'users'), ['id:number:PK', 'first_name:varchar']);
assert.deepStrictEqual(cols(m, 'blog_post'), ['id:uuid:PK', 'author_id:ref:FK', 'editorId:ref:FK']);

// MikroORM
m = rel([{ path: 'a.ts', text: `import { Entity } from '@mikro-orm/core';
  @Entity({ tableName: 'authors' }) export class Author { @PrimaryKey() id!: number; @Property() fullName!: string; }
  @Entity() export class Book { @PrimaryKey() id!: number; @ManyToOne(() => Author) author!: Author; }` }],
  '  book }o--|| authors : "author_id"');
assert.deepStrictEqual(cols(m, 'authors'), ['id:number:PK', 'full_name:string']);

// sequelize-typescript
m = rel([{ path: 'a.ts', text: `import { Table, Column, Model, ForeignKey, BelongsTo, DataType } from 'sequelize-typescript';
  @Table export class Team extends Model { @Column name: string; }
  @Table({ tableName: 'players' }) export class Player extends Model {
    @Column(DataType.STRING) name: string;
    @ForeignKey(() => Team) @Column teamId: number;
    @BelongsTo(() => Team) team: Team;
  }` }], '  players }o--|| Teams : "teamId"');
assert.deepStrictEqual(cols(m, 'players'), ['id:INTEGER:PK', 'name:STRING', 'teamId:number:FK']);

// Sequelize define/init + associations
m = rel([
  { path: 'models/user.js', text: `const User = sequelize.define('User', { email: { type: DataTypes.STRING, allowNull: false } }, { tableName: 'users' });` },
  { path: 'models/post.js', text: `class Post extends Model {} Post.init({ id: { type: DataTypes.INTEGER, primaryKey: true }, title: DataTypes.STRING }, { sequelize, modelName: 'Post' });
    Post.belongsTo(User, { foreignKey: 'authorId' }); User.hasMany(Comment);` },
], '  Posts }o--|| users : "authorId"');
assert.deepStrictEqual(cols(m, 'users'), ['id:INTEGER:PK', 'email:STRING']);
assert.deepStrictEqual(cols(m, 'posts'), ['id:INTEGER:PK', 'title:STRING', 'authorId:ref:FK']);

// Drizzle
m = rel([{ path: 'db/schema.ts', text: `
  export const users = pgTable('users', { id: serial('id').primaryKey(), name: text('name') });
  export const posts = pgTable('posts', { id: serial().primaryKey(), authorId: integer('author_id').references(() => users.id), meta: jsonb('meta').default({}) });` }],
  '  posts }o--|| users : "author_id"');
assert.deepStrictEqual(cols(m, 'posts'), ['id:serial:PK', 'author_id:integer:FK', 'meta:jsonb']);

// Knex
m = rel([{ path: 'migrations/1.js', text: `exports.up = knex => knex.schema
  .createTable('users', (t) => { t.increments(); t.string('email', 255).notNullable(); t.timestamps(); })
  .createTable('posts', function (table) {
    table.uuid('id').primary();
    table.integer('user_id').unsigned().references('id').inTable('users');
    table.integer('editor_id');
    table.foreign('editor_id').references('users.id');
    table.index(['user_id']);
  });
  exports.down = knex => knex.schema.dropTable('posts').dropTable('users');` }],
  '  posts }o--|| users : "user_id"', '  posts }o--|| users : "editor_id"');
assert.deepStrictEqual(cols(m, 'users'), ['id:increments:PK', 'email:string', 'created_at:timestamp', 'updated_at:timestamp']);
assert.deepStrictEqual(cols(m, 'posts'), ['id:uuid:PK', 'user_id:integer:FK', 'editor_id:integer:FK']);

// JPA / Hibernate (Java) with a mapped superclass
m = rel([
  { path: 'BaseEntity.java', text: `@MappedSuperclass public abstract class BaseEntity { @Id @GeneratedValue(strategy = GenerationType.IDENTITY) protected Long id; }` },
  { path: 'Order.java', text: `@Entity @Table(name = "orders") public class Order extends BaseEntity {
      private static final long serialVersionUID = 1L;
      @Column(name = "total_cents", nullable = false) private long total;
      private String customerNote;
      @ManyToOne(fetch = FetchType.LAZY) @JoinColumn(name = "customer_id") private Customer customer;
      @OneToMany(mappedBy = "order") private List<OrderLine> lines = new ArrayList<>();
      @Transient private int cache;
      public long getTotal() { return total; }
    }` },
  { path: 'Customer.java', text: `@Entity public class Customer { @Id private Long id; private String name; }` },
], '  orders }o--|| customer : "customer_id"');
assert.deepStrictEqual(cols(m, 'orders'), ['id:Long:PK', 'total_cents:long', 'customer_note:String', 'customer_id:ref:FK']);

// JPA (Kotlin)
m = rel([{ path: 'Pet.kt', text: `@Entity @Table(name = "pets") class Pet(@Id @GeneratedValue val id: Long = 0, val name: String, @ManyToOne @JoinColumn(name = "owner_id") val owner: Owner)
  @Entity class Owner(@Id val id: Long, val fullName: String)` }], '  pets }o--|| owner : "owner_id"');
assert.deepStrictEqual(cols(m, 'owner'), ['id:Long:PK', 'full_name:String']);

// Django with an abstract base
m = rel([{ path: 'shop/models.py', text: `from django.db import models
class Timestamped(models.Model):
    created = models.DateTimeField(auto_now_add=True)
    class Meta:
        abstract = True

class Category(models.Model):
    name = models.CharField(max_length=50)

class Product(Timestamped):
    title = models.CharField(max_length=200)
    category = models.ForeignKey(Category, on_delete=models.CASCADE)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    parent = models.ForeignKey('self', null=True, on_delete=models.SET_NULL)
    tags = models.ManyToManyField('Tag')
    class Meta:
        db_table = 'products'
` }], '  products }o--|| shop_category : "category_id"', '  products }o--|| products : "parent_id"');
assert.deepStrictEqual(cols(m, 'products'), ['created:DateTime', 'id:AutoField:PK', 'title:Char', 'category_id:ref:FK', 'owner_id:ref:FK', 'parent_id:ref:FK']);

// SQLAlchemy (1.x and 2.0 styles) and SQLModel
m = rel([{ path: 'app/models.py', text: `
class Base(DeclarativeBase):
    pass

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255))
    nickname: Mapped[Optional[str]]
    posts: Mapped[List["Post"]] = relationship(back_populates="author")

class Post(db.Model):
    __tablename__ = 'posts'
    id = db.Column(db.Integer, primary_key=True)
    author_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)

class Hero(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    team_id: int | None = Field(default=None, foreign_key="users.id")

tags = Table('tags', metadata, Column('id', Integer, primary_key=True), Column('post_id', ForeignKey('posts.id')))
` }], '  posts }o--|| users : "author_id"', '  hero }o--|| users : "team_id"', '  tags }o--|| posts : "post_id"');
assert.deepStrictEqual(cols(m, 'users'), ['id:int:PK', 'email:String', 'nickname:str']);
assert.deepStrictEqual(cols(m, 'posts'), ['id:Integer:PK', 'author_id:Integer:FK']);

// GORM
m = rel([{ path: 'models.go', text: `package models
type Company struct {
	ID   int
	Name string
}
type User struct {
	gorm.Model
	Name      string \`gorm:"size:255"\`
	Email     string \`gorm:"column:email_address;uniqueIndex"\`
	CompanyID int
	Company   Company
	Cards     []CreditCard
	Secret    string \`gorm:"-"\`
}
type CreditCard struct {
	ID     uint \`gorm:"primaryKey"\`
	Number string
	UserID uint
}
func (CreditCard) TableName() string { return "cards" }
` }], '  users }o--|| companies : "company_id"', '  cards }o--|| users : "user_id"');
assert.deepStrictEqual(cols(m, 'users'), ['id:uint:PK', 'created_at:time', 'updated_at:time', 'deleted_at:time', 'name:string', 'email_address:string', 'company_id:int:FK']);

// Rails schema.rb
m = rel([{ path: 'db/schema.rb', text: `ActiveRecord::Schema[7.1].define(version: 2024_01_01) do
  create_table "people", force: :cascade do |t|
    t.string "name"
  end
  create_table "articles", force: :cascade do |t|
    t.string "title", null: false
    t.references :category, foreign_key: true
    t.bigint "person_id"
    t.integer "author_id"
    t.timestamps
    t.index ["title"], name: "index_articles_on_title"
  end
  create_table "categories", id: :uuid do |t|
  end
  add_foreign_key "articles", "people", column: "author_id"
end` }], '  articles }o--|| categories : "category_id"', '  articles }o--|| people : "author_id"');
// person_id -> "persons" doesn't exist (irregular plural), so it is left unlinked rather than guessed
assert.deepStrictEqual(cols(m, 'articles'), ['id:bigint:PK', 'title:string', 'category_id:bigint:FK', 'person_id:bigint', 'author_id:integer:FK', 'created_at:datetime', 'updated_at:datetime']);

// Diesel
m = rel([{ path: 'src/schema.rs', text: `diesel::table! {
    posts (id) {
        id -> Int4,
        user_id -> Int4,
        body -> Nullable<Text>,
    }
}
diesel::table! { users { id -> Int4, name -> Varchar, } }
diesel::joinable!(posts -> users (user_id));` }], '  posts }o--|| users : "user_id"');
assert.deepStrictEqual(cols(m, 'posts'), ['id:Int4:PK', 'user_id:Int4:FK', 'body:Text']);

// SeaORM
m = rel([
  { path: 'src/entity/fruit.rs', text: `#[derive(DeriveEntityModel)] #[sea_orm(table_name = "fruits")] pub struct Model { #[sea_orm(primary_key)] pub id: i32, pub name: String, }` },
  { path: 'src/entity/cake.rs', text: `#[derive(Clone, Debug, DeriveEntityModel)]
#[sea_orm(table_name = "cake")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i32,
    #[sea_orm(column_name = "label")]
    pub name: String,
    pub fruit_id: Option<i32>,
}
pub enum Relation {
    #[sea_orm(belongs_to = "super::fruit::Entity", from = "Column::FruitId", to = "super::fruit::Column::Id")]
    Fruit,
}` },
], '  cake }o--|| fruits : "fruit_id"');
assert.deepStrictEqual(cols(m, 'cake'), ['id:i32:PK', 'label:String', 'fruit_id:i32:FK']);

// SQL files: goose "down" half and down.sql files are ignored
m = parseFiles([
  { path: 'db/00001_init.sql', text: '-- +goose Up\nCREATE TABLE a (id INT PRIMARY KEY);\n-- +goose Down\nDROP TABLE a;' },
  { path: 'migrations/2024_x/down.sql', text: 'DROP TABLE a;' },
]);
assert.ok(m.has('a'), 'goose down section and down.sql do not drop tables');

// Non-schema code is ignored
assert.strictEqual(parseFiles([{ path: 'x.ts', text: 'export const add = (a: number, b: number) => a + b; map.hasOne(x);' }]).size, 0);

// ---- layout: parents left of children, no overlaps, cycles and isolated tables survive ----
const { layout } = require('./media/layout');
const T = ns => ns.map(name => ({ name })), E = (from, to) => ({ from, to });
const sizes = { users: { w: 200, h: 300 }, posts: { w: 180, h: 200 }, comments: { w: 180, h: 150 }, tags: { w: 100, h: 80 }, a: { w: 100, h: 900 }, b: { w: 100, h: 900 } };
let p = layout(T(['comments', 'posts', 'users', 'tags']), [E('posts', 'users'), E('comments', 'posts'), E('comments', 'users'), E('users', 'users')], sizes);
assert.ok(p.users.x < p.posts.x && p.posts.x < p.comments.x, 'referenced tables sit left: ' + JSON.stringify(p));
assert.ok(p.tags.x > p.comments.x, 'unlinked tables go last');
p = layout(T(['a', 'b']), [E('a', 'b'), E('b', 'a')], sizes);
assert.ok(p.a && p.b && (p.a.x !== p.b.x || p.a.y !== p.b.y), 'a cycle still places both tables');
p = layout(T(['a', 'b', 'x']), [E('x', 'a'), E('x', 'b')], sizes);
assert.ok(p.a.x !== p.b.x, 'a column taller than the limit wraps');

// ---- indexes, partitions, sharding ----
const ix = (m, t) => m.get(t).indexes.map(i => (i.unique ? 'U:' : '') + i.cols.join('+'));
m = parseFiles([{ path: 'a.sql', text: `
  CREATE TABLE users (id INT PRIMARY KEY, email TEXT UNIQUE, org_id INT, KEY idx_org (org_id));
  CREATE TABLE events (id BIGINT, tenant_id INT, at TIMESTAMP) PARTITION BY RANGE (at);
  CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ev_t ON events USING btree (tenant_id, at);
  SELECT create_distributed_table('users', 'org_id');` }]);
assert.deepStrictEqual(ix(m, 'users'), ['U:email', 'org_id']);
assert.deepStrictEqual(ix(m, 'events'), ['U:tenant_id+at']);
assert.strictEqual(m.get('events').partition, 'partitioned by range (at)');
assert.strictEqual(m.get('users').partition, 'sharded by org_id (Citus)');

const ixOf = (files, t) => ix(parseFiles(files), t);
assert.deepStrictEqual(ixOf([{ path: 's.prisma', text: 'model U {\n id Int @id\n email String @unique\n a Int\n b Int\n @@index([a, b])\n}' }], 'u'), ['U:email', 'a+b']);
assert.deepStrictEqual(ixOf([{ path: 'a.ts', text: "@Entity() class U { @PrimaryGeneratedColumn() id: number; @Index() @Column() email: string; @Column({ unique: true }) slug: string; }" }], 'u'), ['email', 'U:slug']);
assert.deepStrictEqual(ixOf([{ path: 'a.ts', text: "export const u = pgTable('u', { id: serial('id').primaryKey(), email: text('email').unique(), orgId: integer('org_id') }, (t) => [index('o').on(t.orgId)]);" }], 'u'), ['U:email', 'org_id']);
assert.deepStrictEqual(ixOf([{ path: 'm.js', text: "knex.schema.createTable('u', (t) => { t.increments(); t.string('email').unique(); t.integer('a'); t.index(['a']); })" }], 'u'), ['U:email', 'a']);
assert.deepStrictEqual(ixOf([{ path: 'U.java', text: '@Entity @Table(name = "u", indexes = { @Index(columnList = "org_id") }) public class U { @Id private Long id; @Column(unique = true) private String email; private Long orgId; }' }], 'u'), ['org_id', 'U:email']);
assert.deepStrictEqual(ixOf([{ path: 'shop/models.py', text: "class Org(models.Model):\n    pass\nclass U(models.Model):\n    email = models.EmailField(unique=True)\n    org = models.ForeignKey(Org, on_delete=models.CASCADE)\n    class Meta:\n        indexes = [models.Index(fields=['email', 'org'])]\n" }], 'shop_u'), ['U:email', 'org_id', 'email+org_id']);
assert.deepStrictEqual(ixOf([{ path: 'm.py', text: "class U(Base):\n    __tablename__ = 'u'\n    id = Column(Integer, primary_key=True)\n    email = Column(String, unique=True)\n    org_id = Column(Integer, index=True)\n    __table_args__ = (Index('ix_u', 'email', 'org_id'),)\n" }], 'u'), ['U:email', 'org_id', 'email+org_id']);
assert.deepStrictEqual(ixOf([{ path: 'm.go', text: 'type U struct {\n\tID uint\n\tEmail string `gorm:"uniqueIndex"`\n\tOrg string `gorm:"index"`\n}' }], 'us'), ['U:email', 'org']);
assert.deepStrictEqual(ixOf([{ path: 'db/schema.rb', text: 'create_table "u" do |t|\n  t.string "email"\n  t.references :org\n  t.index ["email"], unique: true\nend\nadd_index "u", ["email", "org_id"]' }], 'u'), ['U:email', 'org_id', 'email+org_id']);

// ---- code usage: reads vs writes per table ----
const { usage } = require('./usage');
const { analyze } = require('./insights');
const schema = [{ path: 'prisma/schema.prisma', text: 'model User {\n id Int @id\n}\nmodel Post {\n id Int @id\n authorId Int\n author User @relation(fields: [authorId], references: [id])\n}\nmodel AuditLog {\n id Int @id\n}' }];
const code = [
  { path: 'src/users.ts', text: 'await prisma.user.findMany(); await prisma.user.findUnique({}); const u = await prisma.user.count(); await db.$queryRaw`SELECT * FROM "User" JOIN "Post" ON 1=1`;' },
  { path: 'src/audit.ts', text: 'await prisma.auditLog.create({}); await prisma.auditLog.createMany({}); await prisma.auditLog.create({}); await prisma.auditLog.findFirst();' },
  { path: 'src/users.test.ts', text: 'await prisma.user.create({}); await prisma.user.create({}); await prisma.user.create({}); await prisma.user.create({});' },
];
m = parseFiles(schema);
const use = usage([...schema, ...code], m);
assert.deepStrictEqual(use.user, { reads: 4, writes: 0, files: 1 }, JSON.stringify(use));
assert.deepStrictEqual(use.auditlog, { reads: 1, writes: 3, files: 1 });
assert.deepStrictEqual(use.post, { reads: 1, writes: 0, files: 1 }, 'tests are not counted; JOIN counts as a read');

// more ORMs: Django, SQLAlchemy, Spring Data, GORM, Rails, Drizzle, Knex, raw SQL
const wm = parseFiles([{ path: 'x.sql', text: 'CREATE TABLE orders (id INT PRIMARY KEY); CREATE TABLE customers (id INT PRIMARY KEY);' }]);
wm.alias.set('order', 'orders'); wm.alias.set('customer', 'customers');
const u2 = usage([
  { path: 'a.py', text: 'from shop.models import Order\nOrder.objects.filter(x=1)\nOrder.objects.create()\nsession.query(Customer).all()\nsession.execute(insert(Customer))' },
  { path: 'A.java', text: 'interface OrderRepo extends JpaRepository<Order, Long> {}\nclass S { void f() { orderRepo.findById(1); orderRepo.save(o); } }' },
  { path: 'a.go', text: 'db.Find(&orders); db.Create(&order)' },
  { path: 'a.rb', text: 'Order.where(x: 1); Customer.find(1); customer.update(name: 1)' },
  { path: 'a.js', text: "knex('orders').where({}); db('customers').insert({}); const q = `UPDATE orders SET x = 1 WHERE id = 2`; const r = 'delete from customers where id = 1';" },
], wm);
assert.deepStrictEqual([u2.orders.reads, u2.orders.writes], [5, 4], JSON.stringify(u2));
assert.deepStrictEqual([u2.customers.reads, u2.customers.writes], [2, 4], JSON.stringify(u2));

// ---- insights ----
m = parseFiles([{ path: 'a.sql', text: `
  CREATE TABLE users (id INT PRIMARY KEY, email TEXT);
  CREATE TABLE profiles (id INT PRIMARY KEY, user_id INT UNIQUE REFERENCES users(id));
  CREATE TABLE posts (id INT PRIMARY KEY, user_id INT REFERENCES users(id));
  CREATE TABLE tags (id INT PRIMARY KEY);
  CREATE TABLE post_tags (post_id INT REFERENCES posts(id), tag_id INT REFERENCES tags(id), created_at TIMESTAMP);
  CREATE TABLE logs (msg TEXT);` }]);
const g = toGraph(m);
const ins = analyze(m, g, { users: { reads: 9, writes: 1, files: 3 }, posts: { reads: 2, writes: 4, files: 2 } });
assert.strictEqual(g.edges.find(e => e.from === 'profiles').kind, 'one-to-one');
assert.ok(ins.relations.some(r => r.kind === 'many-to-many' && r.via === 'post_tags' && r.from === 'posts' && r.to === 'tags'), JSON.stringify(ins.relations));
assert.strictEqual(ins.tables.users.importance, 100, 'most referenced + most used table ranks first');
assert.strictEqual(ins.tables.users.pattern, 'read-heavy');
assert.strictEqual(ins.tables.posts.pattern, 'write-heavy');
const say = t => ins.findings.filter(f => f.table === t).map(f => f.level + ':' + f.text.split(/[.,]/)[0]);
assert.ok(say('logs').includes('warn:No primary key'), JSON.stringify(ins.findings));
assert.ok(say('posts').some(x => x.startsWith('warn:user_id is a foreign key with no index')));
assert.ok(!say('profiles').some(x => x.includes('no index')), 'a unique column is indexed');
assert.ok(say('users').some(x => x.startsWith('tip:Read-heavy')));
assert.ok(say('tags').includes('info:No reads or writes found in app code'));

// ---- relationships inferred from column names when no foreign key is declared ----
m = parseFiles([{ path: 'a.sql', text: `
  CREATE TABLE customers (id INT PRIMARY KEY);
  CREATE TABLE categories (id INT PRIMARY KEY);
  CREATE TABLE orders (id INT PRIMARY KEY, customer_id INT, warehouse_id INT);
  CREATE TABLE order_items (id INT PRIMARY KEY, orderId INT, CategoryID INT, product_id INT REFERENCES categories(id));` }]);
const ge = toGraph(m).edges.map(e => `${e.from}.${e.fromCol}>${e.to}${e.inferred ? '?' : ''}`);
assert.deepStrictEqual(ge.sort(), ['order_items.CategoryID>categories?', 'order_items.orderId>orders?', 'order_items.product_id>categories', 'orders.customer_id>customers?']);

// ---- things that made diagrams misleading ----
// name guesses: only `_id` / camel `Id`; never a table's own id; guessed columns are flagged
m = parseFiles([{ path: 'a.sql', text: `CREATE TABLE pas (id INT PRIMARY KEY); CREATE TABLE categories (id INT PRIMARY KEY, category_id TEXT);
  CREATE TABLE bills (id INT PRIMARY KEY, paid BOOLEAN, pa_id INT);` }]);
assert.deepStrictEqual(toGraph(m).edges.map(e => `${e.from}.${e.fromCol}>${e.to}`), ['bills.pa_id>pas']);
assert.strictEqual(toGraph(m).tables.find(t => t.name === 'bills').cols.find(c => c.name === 'pa_id').guess, true);
// Rails `_id` columns without add_foreign_key are guesses, not declared keys
assert.deepStrictEqual(toGraph(parseFiles([{ path: 'db/schema.rb', text: 'create_table "authors" do |t|\nend\ncreate_table "books" do |t|\n  t.bigint "author_id"\nend' }])).edges.map(e => e.inferred), [true]);
// tests, fixtures and examples don't add or replace tables
m = parseFiles([{ path: 'db/a.sql', text: 'CREATE TABLE users (id INT PRIMARY KEY, email TEXT);' }, { path: 'test/fixtures/b.sql', text: 'CREATE TABLE users (x INT); CREATE TABLE junk (y INT);' }, { path: 'examples/c.ts', text: "@Entity() class Demo { @PrimaryGeneratedColumn() id: number }" }]);
assert.deepStrictEqual([...m.keys()], ['users']);
assert.deepStrictEqual([...m.get('users').cols.keys()], ['id', 'email']);
// renames and type changes in migrations
m = parseFiles([{ path: 'a.sql', text: `CREATE TABLE orgs (id INT PRIMARY KEY);
  CREATE TABLE people (id INT PRIMARY KEY, mail TEXT, org INT REFERENCES orgs(id), age INT);
  CREATE INDEX ON people (mail);
  ALTER TABLE people RENAME COLUMN mail TO email;
  ALTER TABLE people ALTER COLUMN age TYPE BIGINT USING age::bigint;
  ALTER TABLE orgs RENAME TO companies;` }]);
assert.deepStrictEqual([...m.keys()], ['people', 'companies']);
assert.deepStrictEqual([...m.get('people').cols.values()].map(c => `${c.name}:${c.type}`), ['id:INT', 'email:TEXT', 'org:INT', 'age:BIGINT']);
assert.deepStrictEqual(ix(m, 'people'), ['email']);
assert.deepStrictEqual(toGraph(m).edges.map(e => `${e.from}.${e.fromCol}>${e.to}`), ['people.org>companies']);
// raw SQL reads: only FROM inside a SELECT, not `import x from "y"`
const um = parseFiles([{ path: 'a.sql', text: 'CREATE TABLE users (id INT PRIMARY KEY); CREATE TABLE posts (id INT PRIMARY KEY);' }]);
assert.deepStrictEqual(Object.keys(usage([{ path: 'src/a.js', text: 'import users from "users";\nconst q = `SELECT * FROM posts`;' }], um)), ['posts']);

// a table defined again (a DDL copy for jOOQ codegen, a JPA entity) without its foreign keys keeps the keys from the migrations
m = parseFiles([
  { path: 'app/db/migration/V1__init.sql', text: 'CREATE TABLE cycles (id BIGINT PRIMARY KEY); CREATE TABLE proposals (id BIGINT PRIMARY KEY, cycle_id BIGINT NOT NULL REFERENCES public.cycles(id), kind TEXT);' },
  { path: 'jooq/jooq-schema.sql', text: 'CREATE TABLE public.proposals (id bigint NOT NULL, cycle_id bigint NOT NULL, kind text, CONSTRAINT p_pkey PRIMARY KEY (id));' },
  { path: 'app/Proposal.java', text: '@Entity @Table(name = "proposals") public class Proposal { @Id private Long id; @Column(name = "cycle_id") private Long cycleId; private String note; }' },
]);
assert.deepStrictEqual(toGraph(m).edges.map(e => `${e.from}.${e.fromCol}>${e.to}${e.inferred ? '?' : ''}`), ['proposals.cycle_id>cycles']);
assert.deepStrictEqual(cols(m, 'proposals'), ['id:bigint:PK', 'cycle_id:bigint:FK', 'kind:text', 'note:String']);

// line routing: a line to a table two columns away goes around the table in between, not behind it
const { route } = require('./media/layout');
const blocker = { x1: 290, y1: 0, x2: 510, y2: 200 };
const path = route({ x: 200, y: 100 }, { x: 600, y: 100 }, 1, [blocker]);
const pts = [...path.matchAll(/[MHV](-?[\d.]+)(?:,(-?[\d.]+))?/g)];
let px = 0, py = 0;
for (const [s, a, b] of pts) {
  const nx = s[0] === 'V' ? px : +a, ny = s[0] === 'M' ? +b : s[0] === 'V' ? +a : py;
  if (s[0] !== 'M') { // no segment may enter the blocker
    const inX = Math.max(px, nx) > blocker.x1 && Math.min(px, nx) < blocker.x2, inY = Math.max(py, ny) > blocker.y1 && Math.min(py, ny) < blocker.y2;
    assert.ok(!(inX && inY), `segment ${px},${py} -> ${nx},${ny} crosses a table: ${path}`);
  }
  px = nx; py = ny;
}
assert.strictEqual(route({ x: 200, y: 100 }, { x: 300, y: 50 }, 1, []), 'M200,100 H250 V50 H300', 'nothing in the way: one bend');

console.log('all tests passed');
