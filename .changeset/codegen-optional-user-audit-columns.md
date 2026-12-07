---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/codegen-lib": minor
---

Add CodeGen-managed optional system user-audit columns (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`) with full SQL Server and PostgreSQL parity:

- Add global `trackUserAuditColumns` (default `false`) and `userAuditColumnsNullable` (default `true`) configuration options in `mj.config.cjs` / `DEFAULT_CODEGEN_CONFIG`, plus per-entity tri-state overrides `TrackUserAuditColumns` and `UserAuditColumnsNullable` in `Entity.Configuration` (`IEntityConfiguration`).
- Add `ResolveTrackUserAuditColumns`, `ResolveUserAuditColumnsNullable`, `EntityInfo.HasUserAuditFields`, and `EntityFieldInfo` helpers (`IsCreatedByUserIDField`, `IsUpdatedByUserIDField`, `IsSpecialUserAuditField`), extending `DatestampReturnFields`, `ReadOnly`, `IsSPParameter`, `SkipValidation`, and `EntityLifecyclePolicy` to treat user-audit fields as server-managed system fields.
- Generate `__mj_CreatedByUserID` and `__mj_UpdatedByUserID` columns (with session-user `DEFAULT` on both `NULL` and `NOT NULL` configurations and `ON DELETE NO ACTION` foreign keys to `User(ID)`), `spCreate` / `spUpdate` assignments (including PostgreSQL JSON-arg routines), and unified `UPDATE` triggers across SQL Server and PostgreSQL while excluding `MJ: Record Changes` and out-of-scope schemas/tables.
- Stamp `mj.user_id` session context on write paths (with connection-pool-safe reset/cleanup and zero overhead on reads) whenever at least one loaded entity has user-audit columns even when `rlsEnforcement.mode === 'off'`.
