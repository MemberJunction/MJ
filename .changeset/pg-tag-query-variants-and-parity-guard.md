---
"@memberjunction/core": minor
"@memberjunction/sql-parser": minor
---

Add PostgreSQL variants for the three Tag stored queries (Entity Records By Tag, Tag Distribution For Entity, Tags For Entity Record) and a source guard that requires each stored query under `metadata/queries/` to have a PostgreSQL variant. The SQLParser shipped-corpus snapshots now include the three new `.pg.sql` files.
