# DB Diagram

Draws an entity-relationship diagram of your database from the code in your open folder: the branch you have checked out, including saved changes you haven't committed.

Click **DB Diagram** in the status bar, or the database icon at the top right of any editor. The diagram opens in its own tab. (It's also **DB Diagram: Show** in the Command Palette.) The diagram redraws when you save a schema file or switch to a branch where those files differ. Click **Refresh** to redraw by hand.

## Finding things

- **Search:** type in the search box (or press `/` or `Cmd+F`) to match table and column names. Other tables fade and matching columns are highlighted. `Enter` jumps to the next match, `Shift+Enter` to the previous one, `Esc` clears.
- **Relationships:** click a table to pin it. Its linked tables stay highlighted and the panel lists what it references, what references it, and many-to-many links. Solid lines are declared foreign keys. Dashed lines are inferred from column names like `customer_id` or `customerId` when the schema doesn't declare a key; their rows say **FK?** instead of **FK**. A crow's foot marks the many side; one-to-one links have a bar at both ends. Lines route around tables they don't connect.

- **Filter:** open **Tables ▾** in the toolbar, search, and tick the tables you want. The diagram shows only those, plus the tables they link to (untick **Include linked tables** to hide those). **Clear** shows everything again. From a selected table, **Show only this & linked** does the same in one click.

## Battery and CPU

- Until you open the diagram, the extension only shows its status bar button: no scanning, no file watching.
- Files are read once and cached. Saving a file re-reads just that file, and redraws wait 0.8 s so a burst of saves counts once.
- While the diagram tab is hidden nothing is rescanned. Changes are picked up once, when you come back.
- Closing the diagram stops the file watcher and frees the cache.
- Dragging, panning and zooming repaint at most once per screen frame. Nothing animates or polls while the diagram sits idle.

## Insights

Click **Insights** in the diagram's toolbar to open the side panel:

| Section | What it shows |
|---|---|
| Summary | Number of tables, relations, indexes and warnings |
| Most important tables | Ranked by how many tables reference it, what it references, and how often code uses it. The top tables get a **KEY** badge on the diagram |
| Read-heavy vs write-heavy | Read and write calls found in your code for each table (ORM calls like `findMany`, `objects.filter`, `save`, `db.Create`, plus SQL strings; tests skipped). Tables get a **READ** or **WRITE** badge. This measures code, not live traffic |
| Relationships | Every link, labelled many-to-one, one-to-one (unique foreign key) or many-to-many (through a join table) |
| Indexes & sharding | Each table's indexes, `PARTITION BY` tables and Citus distributed tables (**PART** / **SHARD** badges). Indexed columns show **IX** on the diagram |
| Findings | Foreign keys without an index, tables without a primary key, read-heavy tables with no secondary index, write-heavy tables with many indexes, very wide tables, unlinked or unused tables |

Click any table name in the panel to jump to it on the diagram.

## What it reads

| Language | Picks up |
|---|---|
| SQL | `.sql` files: `CREATE TABLE`, `ALTER TABLE … ADD` / `DROP COLUMN`, `DROP TABLE`, applied in path order so migrations replay. Covers Flyway, golang-migrate, goose, dbmate, sqlc, SQLx, Diesel and Prisma migrations. `down.sql` files and goose/dbmate "down" halves are skipped |
| Node / TypeScript | Prisma, TypeORM, MikroORM, Sequelize (`define`, `init`, `sequelize-typescript`), Drizzle, Knex migrations |
| Java / Kotlin | JPA / Hibernate `@Entity` classes, including `@MappedSuperclass` bases |
| Python | Django models (with abstract bases), SQLAlchemy (classic, 2.0 `Mapped`, core `Table`), SQLModel, Flask-SQLAlchemy |
| Go | GORM structs (`gorm.Model`, tags, `TableName()`, belongs-to / has-one / has-many) |
| Ruby | Rails `db/schema.rb` |
| Rust | Diesel `schema.rs`, SeaORM entities |

When a table appears in both SQL and ORM code, the ORM code wins. Default table and column names follow each ORM's conventions (Spring Boot snake_case for JPA, `app_model` for Django, plural snake_case for GORM). Folders like `node_modules`, `dist`, `build`, `target` and `venv` are skipped.

## Limits

- Pattern matching, not a compiler: unusual code layouts can be missed.
- Many-to-many join tables are only shown when they exist as their own table or model.
- A table defined in more than one place (migrations, a DDL copy for codegen, ORM entities) is merged: columns and foreign keys from every copy are kept. `schema.prisma` is the exception and replaces its own migrations.
- Code under `test/`, `spec/`, `fixtures/`, `mocks/`, `examples/`, `samples/`, `demo/`, `docs/` and `*.test.*` files is ignored, for both tables and read/write counts.
- Irregular plurals (person → people) aren't guessed, so those links need an explicit table name or foreign key.
- Mongoose and other document databases aren't drawn.
- Read/write patterns come from code, not from your database's real traffic.
- Sharding is only visible when the schema declares it (`PARTITION BY`, Citus). Sharding set up in infrastructure (Vitess, app-level routing) isn't seen.
- Only the checked-out branch, and no export yet.

## Develop

`node test.js` runs the parser tests. The diagram is drawn by `media/diagram.js` with no libraries, so it works offline.
