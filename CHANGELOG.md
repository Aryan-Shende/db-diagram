# Changelog

## 0.5.1
- Tables defined in more than one place (migrations, a DDL copy for codegen, ORM entities) are merged, so foreign keys from migrations are no longer lost.

## 0.5.0
- Relationship lines route around tables they don't connect to.
- One-to-one links have a bar at both ends; guessed links are dashed and marked FK?.
- Test, fixture, example and docs code is ignored.
- SQL column and table renames and type changes are applied.

## 0.4.1
- Lower battery and CPU use: file watching only while the diagram is open, cached file reads, no rescans while the tab is hidden.

## 0.4.0
- Table search, and a multi-select table filter.
- Relationships inferred from column names when no foreign key is declared.

## 0.3.0
- Insights panel: important tables, read vs write heavy tables, indexes and sharding, findings.
- Support for TypeORM, MikroORM, Sequelize, Drizzle, Knex, JPA/Hibernate, Django, SQLAlchemy, SQLModel, GORM, Rails, Diesel and SeaORM.
