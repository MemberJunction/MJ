---
"@memberjunction/installer": patch
"@memberjunction/integration-schema-builder": patch
---

Grant the SQL Server API login MJ's runtime roles (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) instead of `db_datareader`, `db_datawriter`, and database-wide `EXECUTE` in `mj-db-setup.sql`; add explicit `OBJECT_ID`-guarded grants for base tables read directly by shipped queries and accessed by runtime `ExecuteSQL` paths (preserving RLS and least privilege without granting `db_datareader`/`db_datawriter` or base-table access to unrelated tables); emit idempotent `GRANT SELECT, UPDATE, DELETE ... TO [cdp_Integration]` on integration-owned target tables created/evolved by `@memberjunction/integration-schema-builder` and backfill existing integration-owned tables during installer setup and post-migrate reconciliation; remove `db_datareader`/`db_datawriter` and verify actual role memberships after `mj migrate` (handling `MJ_Connect`, which the v5.46 baseline adds to both broad roles); and update `mj-db-validate.sql` and provisioning comments (#4708).
