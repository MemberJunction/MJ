---
"@memberjunction/open-app-engine": patch
---

Disable nested-loop joins (`SET enable_nestloop = off;` / `RESET enable_nestloop;`) around the PostgreSQL metadata-refresh batch in `BuildOpenAppRefreshMetadataSQL` so `spUpdateExistingEntityFieldsFromSchema` uses hash/merge joins on migrations-only PostgreSQL databases (~1.6s instead of 2–5+ minutes of nested-loop `pg_catalog` re-scans that caused `open-app-local-source.OLS1` to exceed its 300s run budget).
