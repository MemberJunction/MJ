---
"@memberjunction/codegen-lib": minor
"@memberjunction/communication-engine": minor
"@memberjunction/communication-types": minor
"@memberjunction/notifications": minor
"@memberjunction/conversations-runtime": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/cli": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/testing-cli": minor
"@memberjunction/testing-integration": minor
"@memberjunction/feature-pipelines": minor
"@memberjunction/sql-parser": minor
---

Enable native database Row-Level Security by default (`rlsEnforcement.mode = 'sensitive'`) and expand Phase 1 sensitive entity coverage from 27 to 57 core entities across SQL Server and PostgreSQL:

- Refactor `UserInfoEngine` (`MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`) and `UserRoutineEngine` (`MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients`) off shared process-global server caches into per-user server queries while preserving client-side reactive caching and public APIs; update `NotificationEngine` cross-user delivery and `DefaultAgentResolver` server lookups.
- Expand `SENSITIVE_RLS_ENTITY_NAMES` to 57 entities with `AllowCaching = false`, dual-DB `Native` RLS filters, role permissions, database role grant alignment (`REVOKE`/`GRANT` across SQL Server and PostgreSQL), composite `IDX_RLS_*` indexes, and 17 new immutable ownership triggers (`trg*_ImmutableOwnership`).
- Flip the global `rlsEnforcement.mode` default from `'off'` to `'sensitive'` across `CodeGenLib`, `MJServer`, `GenericDatabaseProvider`, `PostgreSQLDataProvider`, and `MJCLI` (retaining `mode: 'off'` as an explicit opt-out), align PostgreSQL MJServer startup ordering with SQL Server, and exit non-zero in `MJAPI` on fatal startup errors.
- Optimize SQL Server RLS catalog introspection (eliminating startup timeouts at 57+ policies) and fix TVF integrity digest prefix collisions (`LIKE 'fn_rls_<table>_%'` wildcard overlap); close the PostgreSQL CodeGen pool cleanly in `mj rls reconcile`.
- Update shipped catalog queries (`RubricDriftPeriodMeans` and `Predictive Studio: Lock Agent Session`) to query `vwAIAgentRuns` instead of the RLS-protected `AIAgentRun` base table, update `DiscoverRlsFixture` to prefer cache-eligible entities, and refresh `SQLParser` shipped query goldens.
- Ship dual-DB migration `V202612071610__v6.3.x__Default_Sensitive_RLS_Policies` (SQL Server + PostgreSQL) and update CI/Docker/workbench workflows to run MJAPI under a non-exempt service login (`mj_api_svc`) and CodeGen/migrations under an exempt bypass login (`mj_rls_codegen`).
