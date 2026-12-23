---
"@memberjunction/codegen-lib": patch
"@memberjunction/core": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/open-app-engine": patch
"@memberjunction/redis-provider": patch
"@memberjunction/sql-converter": patch
"@memberjunction/work-queue-engine": patch
---

Restore PostgreSQL runtime role schema/view/table grants and Open App schema grants, preserve action approval status during metadata sync pushes and repair PostgreSQL runtime action seed code, replay offline Redis invalidations on reconnect with bounded tracking and surgical connected-error retries, forward `MJAPI_URI` in `StartExplorer()` and make `MJEnvironmentConfig.AUTH_TYPE` optional, forward full PostgreSQL SSL config in `PostgreSQLCodeGenProvider.SetupDataSource`, and emit `MJWorkLogger` info/warn output in production.
