---
"@memberjunction/codegen-lib": patch
---

PostgreSQL CodeGen hierarchy function names (`fn_<table>_<field>_get_descendants`, `_get_ancestors`, `_get_hierarchy_meta`, `_get_root_id`) that exceed PostgreSQL's 63-character identifier limit now keep their suffix intact and hash the truncated prefix tail with SHA-256 (`FitPGIdentifier`), preventing silent truncation collisions (#5541). Colliding 63-character truncated FK index names similarly disambiguate with an 8-character SHA-256 suffix while leaving non-colliding names unchanged. PostgreSQL CodeGen's phased executor now also executes generated foreign-key and soft-primary-key `CREATE INDEX IF NOT EXISTS` statements in a dedicated `indexes` phase after full-text search and before permissions, warning on table-ownership privilege errors and invalid indexes without blocking permissions (#5217).
