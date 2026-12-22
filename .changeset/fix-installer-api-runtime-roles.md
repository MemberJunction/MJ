---
"@memberjunction/installer": patch
---

Grant the SQL Server API login MJ's runtime roles (`cdp_UI`, `cdp_Developer`, `cdp_Integration`) in `mj-db-setup.sql` instead of `db_datareader`, `db_datawriter`, and database-wide `EXECUTE`, and document the intended grant model in the generated script for manual provisioning (#4708).
