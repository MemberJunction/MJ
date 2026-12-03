---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/sql-parser": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/server": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/testing-integration": minor
"@memberjunction/ng-entity-permissions": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
---

Add the database-level Row-Level Security enforcement layer (shipped switched off by default):
- Adds `EnforcementAnalysis`, `EnforcementLayer` (`Native` / `View` / `Application`), and `EnforcementAnalyzedAt` columns to `__mj.RowLevelSecurityFilter` on SQL Server and PostgreSQL.
- Consolidates provider session-identity stamping into the generic `GenericDatabaseProvider` template (`PrepareSameBatchRLSStampForProvider` / `ExecuteWithTransactionLocalRLSStampForProvider`) with explicit-user precedence and rollback/discard hardening.
- Adds the deterministic `@memberjunction/sql-parser` RLS classifier (`ClassifyRowLevelSecurityFilter`, `RewriteFilterForNativeEnforcement`), `IRowLevelSecurityEnforcementDriver`, generic rollout orchestrator (`off` / `sensitive` / `all` + bootstrap-entity lockout guard), and `SQLServerRLSEnforcementDriver` / `PostgreSQLRLSEnforcementDriver`.
- Integrates filter re-classification and rollout-gated DDL emission into CodeGenLib and `MJRowLevelSecurityFilterEntityServer`.
- Adds dual-DB live driver DDL parity verification (`NRP11`), the `MJ_RLS_STAMPING_CENSUS=1` CI unstamped-caller census gate, sensitive-entity `BaseEngine` audit test, Angular enforcement-layer badges (`RLSEnforcementBadgePanel` & `EntityPermissionsGridComponent`), and updated `guides/NATIVE_RLS_GUIDE.md`.
