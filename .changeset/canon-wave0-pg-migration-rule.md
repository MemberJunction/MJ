---
"@memberjunction/cli": patch
---

Synchronize `CLAUDE.md`, `AGENTS.md`, and `migrations/CLAUDE.md` to enforce Decision D26: every pull request that adds a migration ships its paired PostgreSQL migration (`migrations-pg/vN/*.pg.sql`), produced and proven via the `pg-migrate-v2` skill.
