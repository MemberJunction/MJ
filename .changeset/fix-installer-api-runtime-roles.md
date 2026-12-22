---
"@memberjunction/installer": patch
---

Grant the SQL Server API login MJ's runtime roles (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) instead of `db_datareader`, `db_datawriter`, and database-wide `EXECUTE` in `mj-db-setup.sql`; add explicit `OBJECT_ID`-guarded `SELECT` grants for base tables read directly by shipped queries; remove `db_datareader`/`db_datawriter` and verify actual role memberships after `mj migrate` (handling `MJ_Connect`, which the v5.46 baseline adds to both broad roles); and update `mj-db-validate.sql` and provisioning comments (#4708).
