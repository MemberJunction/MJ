---
"@memberjunction/installer": patch
---

Grant the SQL Server API login MJ's runtime roles (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) instead of `db_datareader`, `db_datawriter`, and database-wide `EXECUTE` in `mj-db-setup.sql`; add explicit `OBJECT_ID`-guarded grants for base tables read directly by shipped queries and accessed by runtime `ExecuteSQL` paths (preserving RLS and least privilege without granting `db_datareader`/`db_datawriter` or base-table access to unrelated tables); remove `db_datareader`/`db_datawriter` and verify actual role memberships after `mj migrate` (handling `MJ_Connect`, which the v5.46 baseline adds to both broad roles); and update `mj-db-validate.sql` and provisioning comments (#4708).
