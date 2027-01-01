# @memberjunction/sql-converter

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/sql-dialect@6.3.0-edge.9
- @memberjunction/sqlglot-ts@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- f6f497a: Fix nine PostgreSQL runtime, migration-converter, CodeGen, workspace, and durable-execution bugs while maintaining full SQL Server parity:
  - **PG-BUG-01 (`SqlLogger` & `PostgreSQLDialect`)**: Use dialect-aware `sql-formatter` (`postgresql` vs `tsql`), comment/string-aware T-SQL `BEGIN`/`END` post-processing, collision-free placeholder masking, and lexically sound `EscapeFlywayStringInterpolation` for dollar-quoted scalar strings and `DO`/`AS` bodies.
  - **PG-BUG-02 & PG-BUG-09 (`SQLConverter`, `SQLGlotTS`, `MJCLI`)**: Emit quoted schema creation headers when converting `--split --schema <app>`, preserve `${flyway:defaultSchema}`, add scope- and schema-aware `BOOLEAN` `1`/`0` literal coercion across `INSERT ... SELECT`, `UNION`/`EXCEPT`/`INTERSECT`, `UPDATE`/`DELETE` joins, `ISNULL`/`COALESCE`, CTEs, correlated subqueries, and incremental cross-file DDL delta tracking without future-migration leakage.
  - **PG-BUG-03, PG-BUG-04 & PG-BUG-08 (`CodeGenLib`)**: Preserve `AllowsNull = false` on virtual entity primary keys and soft PKs, recognize materialized views (`relkind IN ('v','m')`), harden case-insensitive/escaped `excludeTables`/`excludeSchemas` matching, detect base views missing newly-added physical table columns on PostgreSQL (`relkind = 'r'`), honor `baseViewExcludedFields` with `extraBaseTableColumns`, and keep `EntityField` sequence aligned after `ALTER TABLE ADD COLUMN`.
  - **PG-BUG-05 (`MJCLI` `dev-workspace`)**: Respect `0.x` semver compatibility lines, prune excluded-importer and family-shadowed transitive subgraphs in both pnpm and npm lockfiles, and lift same-line resolutions within voting members so direct overrides never downgrade required transitive exports.
  - **PG-BUG-06 (`SplitTests`, `MJCore`)**: Persist `SplitTestEngine.RecordExposure` events when `MJ: Engagement Events` sets `AllowCreateAPI = false` through full `BaseEntity.Save()` via a database-provider-only `AllowServerInternalCreate` / `AllowServerInternalUpdate` gate (keeping external GraphQL `AllowCreateAPI = false` closed), preserving Deny-wins role `CanCreate` + API-key scope, Create FLS suppression, Create RLS, validation, hooks, least-privilege stored procedures (`spUpdateSplitTestAssignment` + `spCreateEngagementEvent`), `RecordChange` audit history, transaction-scoped advisory/applock serialization, and post-commit privacy scrubbing.
  - **PG-BUG-07 (`MJExplorer`)**: Declare direct `decimal.js` and `react-aria` dependencies in `packages/MJExplorer/package.json` for strict pnpm workspaces.
  - **PG-PARITY-01 (`MJCore`, `TaskGraph`, `MJServer`)**: Enable `TaskGraphDispatcher` and `MJServerWorkQueueProviderSource` on PostgreSQL via `CreateIndependentInstance` / `ReleaseIndependentInstance`, drain nested transactions on release, serialize/drain task heartbeats, release failed execution providers before acquiring failure providers, guard `Stop()` during startup/recovery, and duck-type `mssql.ConnectionPool`.

- 4e81ce2: Fix `mj migrate convert --split` dropping mj-sync log save blocks when comments contain apostrophes, `EXEC` mentions, trailing notes, or block comments between `-- Save` and `DECLARE`, when multi-line string literals contain `GO` lines, or when stored query literals mention `sp_executesql` or `SERVERPROPERTY` (#7732).
- a44c6d3: Harden the PostgreSQL migration converter toolchain across both the split/AST (`mj_postgres.py`, `MJPostgresTranspiler`, `MigrationConverter`) and legacy rule-based (`SQLConverter` rules) paths:
  - Translate `SWITCHOFFSET`, clamp `DATETIME2` / `DATETIMEOFFSET` precision to PostgreSQL's 6-digit limit (mapping `CAST(... AS DATETIME2)` to naive `TIMESTAMP`), and rewrite matching-base `DATEADD`/`DATEDIFF` truncation idioms to `date_trunc(...)` (#7675).
  - Preserve column types and multi-word PostgreSQL types in legacy `AlterTableRule` `ALTER COLUMN`, add dependent-view drop preludes for `ALTER COLUMN ... TYPE` / `DROP COLUMN`, and separate adjacent semicolon-less `ALTER TABLE` statements (#5539, #6252, #3345).
  - Capture and restore dependent views, dependent functions/procedures, and view/routine grants around `ViewRule` `42P16` `CASCADE` rebuilds, and emit `RAISE WARNING` diagnostics on `CASCADE` routine drops (#5835).
  - Add configurable `--transpile-timeout` CLI flags on `mj migrate convert` and `mj migrate rebake` plus `MJ_SQLGLOT_TIMEOUT_MS` environment override (#5363).
  - Replace polynomial-ReDoS regexes in `ProcedureToFunctionRule`, `TriggerRule`, `TypeResolver`, and `mj_postgres.py` with linear scans (#6479).
  - Protect string literals from SQL type replacement via `TransformCodeOnly`, harden `DECLARE` + bare `IF` blocks, support `IF COL_LENGTH` + `sys.default_constraints` sequences, and align Open App schema registration literals with PostgreSQL case folding (#5567).
  - Make constraint catalog lookups case-insensitive, emit dual-case `DROP CONSTRAINT IF EXISTS` for mixed-case baseline constraints, and recover gracefully on missing entities during `--bake-codegen` / `rebake` (#6252).
  - Emit visible `sp_refreshview` warnings in split `.pg.sql` output, guard dependent `SET NOT NULL` after unhandled `UPDATE` statements by promoting to `needs-hand-authoring`, and unwrap `CONVERT(VARBINARY, ...)` inside `HASHBYTES` (#6538).
  - Harden `AddNullsNotDistinct` for expression indexes with nested parentheses and inline column `UNIQUE`, coerce unparenthesized boolean comparisons in filtered unique index `WHERE` clauses (#5194), and preserve hand-authored `.pg.sql` files without baker markers during `rebake` (#3345).
  - Update `scripts/ss-pg-view-equivalence.mjs` to discover all `migrations/v*/` eras (#5015) and add the base-view non-virtual column exposure invariant to `scripts/pg-migrate-only-invariants.sql` (#3869).

- Updated dependencies [f6f497a]
- Updated dependencies [8315c81]
- Updated dependencies [a44c6d3]
  - @memberjunction/sql-dialect@6.3.0-edge.8
  - @memberjunction/sqlglot-ts@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 3c97651: Restore PostgreSQL runtime role schema/view/table grants and Open App schema grants, preserve action approval status during metadata sync pushes and repair PostgreSQL runtime action seed code, replay offline Redis invalidations on reconnect with bounded tracking and surgical connected-error retries, forward `MJAPI_URI` in `StartExplorer()` and make `MJEnvironmentConfig.AUTH_TYPE` optional, forward full PostgreSQL SSL config in `PostgreSQLCodeGenProvider.SetupDataSource`, and emit `MJWorkLogger` info/warn output in production.
- Updated dependencies [3668d44]
  - @memberjunction/sql-dialect@6.3.0-edge.7
  - @memberjunction/sqlglot-ts@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [29f8bf2]
  - @memberjunction/sqlglot-ts@6.3.0-edge.6
  - @memberjunction/sql-dialect@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- 08957e1: Protect `${mjSchema}` (exact and composed sibling-app schema qualifiers such as `${mjSchema}_BizAppsCommon`) with an AST-safe sentinel inside `mj_postgres.py` alongside `${flyway:defaultSchema}`, keeping composed column and table names double-quoted (`"__mj_CreatedAt"`), restoring sentinels before gap-snippet truncation, adding symmetrical sentinel safety-net replacement in `MigrationConverter` and `IncrementalBaker`, and updating `CastBooleanInsertValues` to tolerate double-quoted schema qualifiers and skip SQL comments containing apostrophes (#7618).
- Updated dependencies [08957e1]
  - @memberjunction/sqlglot-ts@6.3.0-edge.5
  - @memberjunction/sql-dialect@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 7df23fc: Fix 3-level agent template routing, template-owner primary-instance isolation, L2 template fallbacks, and multi-level UI onboarding suppression (Slice 1 of metadata overrides & agent instantiation):
  - Prevent template agents (`InstantiationMode !== 'None'`) from auto-promoting or persisting `IsPrimaryInstance = true` in `MJAIAgentEntityServer.Save()`, `findActiveSiblingsForOwnerAndRoot`, and `clearOtherPrimaryInstances`, paired with a SQL Server + PostgreSQL cleanup migration (`V202612071253__v6.3.x__Cleanup_Template_IsPrimaryInstance`).
  - Exclude templates from `BaseAIEngine.GetUserDerivedAgents` (by default) and `ResolvePrimaryUserAgentInstance`, traverse full multi-hop inheritance chains, and add `ResolveNearestTemplateFallback` to prevent bypassing L2 org templates to raw L1 roots.
  - Update `AgentWakeTriggerService`, `InboundCommsWakeRouter`, `UserRoutineDispatcherDriver`, `DefaultAgentResolver`, `SendInterAgentRequestAction`, `AgentChannelAction`, `ListAvailableRhythmsAction`, `ManageMyAgentInstanceAction`, and `AgentSubAgentExecutionHelper` for full 3+ level template hierarchies and L2 fallbacks.
  - Fix `MyAgentsSectionComponent`, `SelectableAgentsForGovernance`, `PartitionAgentRoster`, `BaseChiefOfStaffPage`, and `ConversationAgentPickerComponent` so L2 templates are offered over superseded L1 roots, both disappear after L3 onboarding, and admin-owned L2 templates stay in Shared/Catalog rather than My Agents.

- 5ef6e11: Add `AIAgentPermission.CanInstantiate` schema column (SQL Server + PostgreSQL migrations and RLS filter update), RBAC helper/engine/server/action enforcement, and UI permission toggles with a public-root lockdown safeguard offering an automatic `UI` baseline (`View + Run`, `CanInstantiate = Off`) row.
- dbba158: Defensive hardening and follow-up fixes (P4, P6, and validator/connected-account follow-ups):
  - **P6:** Replaces process-wide in-flight field suggestion trackers in `ConversationAndCommentDrivers` with request-scoped `AsyncLocalStorage` contexts bound to the exact authorized entity IS-A chain (`RunWithSuggestionAcceptInFlight`, `RunWithSuggestionDispositionInFlight`, `RunWithSuggestionUndoInFlight`, `RunWithSuggestionSupersedeInFlight`), and enforces trusted auto-apply scope evaluation in `MJFieldSuggestionEntityServer.validateOutcomeTransition` whenever an agent is executing (including under `SystemUser`).
  - **P4:** Adds forward migration `V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants` (SQL Server + deterministic PostgreSQL counterpart) aligning base-table, base-view, and CRUD routine privileges for `PUBLIC`, `cdp_UI`, `cdp_Developer`, and `cdp_Integration` across `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only/system-only tables with entity metadata `EntityPermission` definitions; updates `@memberjunction/sql-converter` so standalone hand-authored `REVOKE`/`GRANT` migrations transpile cleanly without being dropped as empty markers; adds cross-DB integration check `work-surfaces-security.WS4` (`CheckSensitiveEntityDatabasePrivileges`).
  - **Binary CHECK-constraint validator generation (`ValidateDataLengthMatchesBytes`):** Adds AST pass `RewriteBinaryLengthAccess` in `@memberjunction/codegen-lib` (plus prompt guidance and automatic `TryBase64ToBytes` header import) so generated validators for `varbinary`/`BYTEA` fields check decoded byte length rather than base64 character length on both client and server; updates `MJNotetakerRecordingShardEntity.ValidateDataLengthMatchesBytes` and removes the redundant server-only override.
  - **Transactional connected-account disconnect:** Routes `MJUserConnectedAccountEntityServer.Save()` (disconnect/revoke) and `.Delete()` through the canonical `DisconnectUserConnectedAccounts` pipeline inside `RunInEntityTransaction` so upstream revocation executes before the transaction and token/binding/work-surface purging plus final persistence commit or roll back atomically.

- f0cea80: Add upgrade-safe layered Metadata Overrides schema (`Entity.AllowMetadataOverrides` and `MJ: Metadata Overrides`), two-layer fail-closed entity/field security backstop, canonical field-value codec, and save-time/delete-time validation (`MJMetadataOverrideEntityServer`).
  - Adds `Entity.AllowMetadataOverrides` (default-OFF) and enables the curated initial allow-list of 17 non-security configuration/behavioral entities on SQL Server and PostgreSQL.
  - Adds `__mj.MetadataOverride` (`ParentID`, `ApplicationID`, nullable `EntityID`, `EntityName`, `RecordID`, `FieldName`, `OverrideValue`, `StoredCoreValue`, `Status`, `ValidationErrorMessage`, `Reason`, `LastAppliedAt`, `LastCoreChangeDetectedAt`, `LastCoreChangeNotifiedAt`) opting into CodeGen-owned Slice 0 user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) via `Entity.Configuration.TrackUserAuditColumns: true`, with layered filtered unique indexes (`UX_MetadataOverride_AppLayer`, `UX_MetadataOverride_InstallLayer`), polymorphic FK metadata, `spDeleteEntityWithCoreDependencies` entity-retirement orphaning, `Manage Metadata Overrides` authorization, entity permissions, and `Metadata Override Alert` notification type.
  - Adds shared authorization/status rules and canonical field-value codec (`SerializeOverrideFieldValue`, `DeserializeOverrideFieldValue`, `AreOverrideFieldValuesEqual`) in `@memberjunction/core-entities`.
  - Adds `MetadataOverrideSecurityPolicy` (hardcoded Layer 2 entity denylist unioned with `SENSITIVE_RLS_ENTITY_NAMES`, Layer 1 `AllowMetadataOverrides` gate, and Layer 3 field exclusions) and `MJMetadataOverrideEntityServer` (3-entrypoint authorization + `ReplayOnly` guard, `ParentID` cycle/target/layer-order enforcement, full cloned-target `ValidateAsync()`, and atomic child re-parenting on `Delete()`).

- 0cea10e: Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
  - Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
  - Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
  - Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
- 9635f4d: `mj migrate convert --split` converts `sp_updateextendedproperty` to `COMMENT ON`, like `sp_addextendedproperty`. Before, a migration that only updated descriptions became an empty "no DDL to translate" marker, and the updates in any other migration were reported as unhandled.

### Patch Changes

- a99692b: Include `AllowDirectSQLInsert`, `AllowDirectSQLUpdate`, `AllowDirectSQLDelete`, `AutoUpdateDisplayName`, and `EnableFieldLevelSecurity` in `CoreMetadataBooleanColumns.Entity` alongside the PostgreSQL `vwEntities` and `vwEntityFields` Field-Level Security view fix.
- Updated dependencies [63a0a01]
- Updated dependencies [8d49a6c]
- Updated dependencies [dbba158]
- Updated dependencies [1cab9bb]
- Updated dependencies [1b9337e]
- Updated dependencies [e7dcc1d]
- Updated dependencies [0cea10e]
- Updated dependencies [87c7784]
- Updated dependencies [9635f4d]
  - @memberjunction/sql-dialect@6.3.0-edge.4
  - @memberjunction/sqlglot-ts@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 746f69d: Post-#6992 follow-ups & OO AI Transport/BaseModel/BaseLLM architecture:
  - Introduce `AITransportManager extends BaseSingleton<AITransportManager>` (`@memberjunction/ai`) managing AI-scoped long-running `undici` HTTP transport (`Configure`, `IsConfigured`, `ResolveFetch` with per-model overrides, late-bound `CreateBoundFetch`, `PrimeNodeBuiltinUndici`, `Reset`), keeping thin `@deprecated` delegates in `httpDispatcher.ts` for backwards compatibility and migrating `MJServer` startup onto `AITransportManager.Instance`.
  - Enrich `BaseModel` across all 11 AI modalities with promoted `AdditionalSettings` / `SetAdditionalSettings` / `ClearAdditionalSettings` / `OnAdditionalSettingsChanged`, first-class transport access (`CustomFetch`, late-bound `BoundFetch`, `BuildTransportClientOptions`, `ResolveTransportOverrides`), and lazy/invalidatable SDK client caching (`GetOrCreateClient`, `InvalidateClient`).
  - Enrich `BaseLLM` with reusable `ThinkingStreamExtractor` (`CreateThinkingStreamExtractor`), `BuildNormalizedModelUsage`, `BuildErrorChatResult`, and protected OpenAI-compatible tool helpers (`FormatOpenAICompatibleTools` / `ToolChoice` / `ToolCalls` / `ToolResults` / `ParseOpenAICompatibleToolCalls`).
  - Refactor `OpenAILLM`, `AnthropicLLM`, `GroqLLM`, `CerebrasLLM`, `MistralLLM`, `OllamaLLM` / `OllamaEmbedding`, and `FireworksLLM` (now cleanly extending `OpenAILLM` directly) onto `BaseModel` / `BaseLLM` OO primitives with zero direct `GetLongRunningAIFetch()` calls (`R2-9`).
  - Align `Developer` and `Integration` `MJ: Entity Permissions` grants (read-only) and `Agent Administrator` full CRUD across `MJ: AI Agent Categories`, `MJ: AI Agent Types`, and `MJ: AI Agent Step Types` with server-side admin-only gates (`R6-4` / `C1`), and add `AI: Agent Administration` `MJ: Authorizations` support to `IsAgentAdminOrOwnerUser`.
  - Add deterministic T-SQL `JSON_MODIFY` / `JSON_QUERY` (including nested calls and `ISJSON`) to PostgreSQL `jsonb_set` transpilation in `@memberjunction/sql-converter` covering `V202611271804`.
  - Wire all remaining `IAgentConfiguration` cascade properties (`payload.*`, `InlineStorageThresholdBytes`, `MinExecutionsPerRun`, `DefaultArtifactTypeID`, `ArtifactCreationMode`, `ChatHandlingOption`, memory retention/archive keys, and `InjectNotes`/`InjectExamples`) through `EffectiveAgentProperties` / `ResolveEffectiveAgentProperties` (`R2-10`).
  - Validate `customStepData` against `AIAgentStepType.ConfigSchema` before executing custom step handlers in `BaseAgentStepHandler`, `AgentStepValidationHelper`, and `AgentStepExecutionHelper` (`R2-12`).
  - Fix `parseJsonStringArray` / `BuildAgentConfigurationFromLegacyFields` in `@memberjunction/ai-core-plus` to return `null` (and omit writing `Configuration.payload.*Paths`) on malformed legacy payload-path JSON instead of comma-splitting into bogus paths, preserving fail-open `['*']` semantics in `ComputeUpstreamDownstreamPaths` (`IT56/PG9`).

### Patch Changes

- Updated dependencies [ee1eeae]
- Updated dependencies [22ed572]
  - @memberjunction/sql-dialect@6.3.0-edge.3
  - @memberjunction/sqlglot-ts@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- a5dbc84: Add DefaultAgentConfigurationID on MJ: AI Agent Rhythm Templates and AgentConfigurationID on MJ: User Routines to assign default model tiers (Draft/Fast, Standard, High/High Power) per rhythm, seed routines from their template defaults, and pass resolved configuration overrides into agent wake runs.

### Patch Changes

- 488d789: PostgreSQL converter fixes. Legacy path: one boolean-column registry per run (latest baseline plus each converted file), so a view over a table an earlier migration created compares with `TRUE` (#5016); `HASHBYTES` and `CONVERT(VARCHAR, <binary>, 1|2)` become sha256/sha512/md5 and hex text (#6538); unique indexes and constraints get `NULLS NOT DISTINCT` (#5194). Split path: `DATEDIFF(day)` as date subtraction, mixed-case user functions keep their name, a self-aliased `UPDATE … FROM … LEFT JOIN` becomes a ctid self-join, the same HASHBYTES / unique-index fixes, `DROP COLUMN` drops dependent views first, and MJ's catalog views use their hand-written PG text (#6348, #6538, #3345). Bake: the working DB's boolean columns are re-read after each migration; `mj migrate rebake --file … [--capture-only]` keeps a baked file's hand region and replaces only its CodeGen section, a full `rebake` is a dry run without `--write`, and a capture failure after the apply names the resume command. `convert` skips migrations older than the oldest baseline.
- 8a73d1b: PostgreSQL converter: an Open App's `[${mjSchema}].sp…` core calls in an mj-sync log now convert on the legacy path, keeping `${mjSchema}` for the installer to substitute; and on the split / bake path an mj-sync log is converted inline (one `DO` block per save) instead of becoming a "re-seeded by `mj sync push`" marker, so a migrate-only install gets its seed rows (#5543). A save that does not convert is a reported gap.
- 736858d: `mj migrate convert --split` / `--bake-codegen`: Open App CodeGen metadata written against `${mjSchema}` (EntityField / Entity / ApplicationEntity UPDATEs, EntitySetting and GeneratedCode INSERTs) is recovered from the CodeGen block; a `vw…` view in a feature migration with no CodeGen banner and no CodeGen routines is treated as hand-written and transpiled; metadata DML dropped in statement mode outside an mj-sync log is a named `METADATA-DML-DROPPED` gap; CodeGen's core refresh calls (`spUpdateExistingEntitiesFromSchema` and siblings) convert to PostgreSQL calls, with `@IncludedSchemaNames` turned into an apply-time excluded list and `@EntityIDs` passed to the two that take it; each `sp_refreshview` is a named, non-blocking warning on both paths; and the bake runs the PostgreSQL field sync between apply and capture, baking `DefaultValue` changes into the file (#5550, #5551, #5919, #5649, #5650).
- b150b0e: PostgreSQL conversion: a `-- Save` line followed by `GO` (older mj-sync logs, such as the v5.14 Metadata_Sync log) stays with the block it announces, so it no longer reports a false `MISSING SAVES` gap. Three comment and batch-splitting regexes that backtracked polynomially on long whitespace runs are replaced with linear forms.
- 9f70e4f: PostgreSQL conversion: `DROP INDEX name ON table` (bare or behind an `IF EXISTS (… sys.indexes …)` guard) becomes `DROP INDEX IF EXISTS schema."name"` on both converter paths (#5955); `WITH c AS (…) DELETE FROM c` over one table becomes a `ctid` delete on that table, and any other CTE-targeted delete is a counted gap (#3166). `mj migrate convert` renumbers EntityField Sequence collisions only in the files the run wrote, never in committed `.pg.sql` files (#3166).
- 7f49eac: Legacy converter: saves a Metadata_Sync log announces but the output lacks count as gaps. String literals are no longer rewritten by the N-prefix, common-function, schema-reference and type-name passes (#6097, #5918, #5838).
- a2ab9a1: Legacy converter: index names and `ASC`/`DESC` or `__mj_` index columns are quoted; guarded grants (`IF OBJECT_ID(…) IS NOT NULL` / `IF EXISTS (… sys.database_principals …)` around `sp_executesql N'GRANT …'`) become guarded DO blocks or counted gaps instead of being dropped; a statement after a CTE statement (`PRINT`, a guarded index drop) is split off; a self-referencing CTE gets `RECURSIVE`; `TRY_CONVERT` to uniqueidentifier or an integer type becomes a guarded cast (other targets are a gap); the UPDATE-alias rewrite accepts `${mjSchema}`-qualified joins; `DATEDIFF(day, …)` becomes a `date - date` difference; and a unique index on a table an earlier batch deletes rows from is written after that delete (#5567, #5799, #5920).
- 066bf01: T-SQL → PostgreSQL converter fixes found by converting the unreleased 6.3 migrations against a real PostgreSQL 16.
  - Converted migrations emit `CREATE EXTENSION` only for an extension the body actually uses (`uuid-ossp` for `uuid_generate_*`, `pgcrypto` for `digest`/`crypt`/`gen_salt`/`hmac`/`pgp_*`). MJ's minimum is PostgreSQL 14, where `gen_random_uuid()` is built in, so new migrations no longer need either extension allowlisted on a managed host. The installer still creates both, because shipped migrations still contain the statements.
  - Index columns with `ASC`/`DESC` are quoted (they folded to lowercase and failed); `ASC`/`DESC` is stripped from `UNIQUE` and composite primary-key lists.
  - `ORDER BY`/`GROUP BY` quoting no longer quotes an alias qualifier (`"cirInner"."StartedAt"` against an unquoted alias).
  - CodeGen's 6.3 single-write `spUpdate` (named columns, `IF @@ROWCOUNT = 0 … ELSE …`) converts to a `RETURNS TABLE` function with `RETURN QUERY`, matching native PostgreSQL CodeGen.
  - A bare `DROP TRIGGER` before a re-create is skipped like the other drops; `@var` renaming in DECLARE/DML blocks ignores comments; `OUTER APPLY` / `CROSS APPLY` inside functions become `LEFT JOIN LATERAL … ON TRUE` / `CROSS JOIN LATERAL`.

- Updated dependencies [488d789]
- Updated dependencies [8b8b278]
- Updated dependencies [736858d]
- Updated dependencies [9f70e4f]
  - @memberjunction/sqlglot-ts@6.3.0-edge.2
  - @memberjunction/sql-dialect@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- e9472ef: PostgreSQL CodeGen: the logged base-view SQL (migration log and bake capture) now carries the guarded `spRebindLayeredOuterView` call for each alternate base view, so `vw*Active` views pick up new columns on migrate-only installs (#6539). `vwSQLColumnsAndEntityFields` reports `NULL` as the `DefaultValue` of a generated column; the expression stays in `ComputedColumnDefinition` (#6511).
- e288291: PostgreSQL conversion fixes for Open App migrations (issue #5364).
  - sql-converter (`mj migrate convert`): T-SQL built-ins are no longer emitted as quoted identifiers (`"UPPER"(x)`, `"LEN"(x)`); `OBJECT_ID('s.T')` becomes `to_regclass('s."T"')` and `parent_object_id` becomes `conrelid` in constraint guards; `LIKE` patterns with character classes become `~` / `!~` regexes instead of CHECKs that accept every value; `IF COL_LENGTH(...) IS [NOT] NULL` column guards are translated and placed with the DDL, ahead of the backfill and CHECK that use the column; mid-batch `DECLARE @X = (SELECT ...)` variables are inlined where they are used; `Length=` / `Precision=` in CodeGen `UPDATE EntityField` blocks are quoted; CodeGen hierarchy inline TVFs convert with typed result columns and keep `+ 1` as arithmetic; CodeGen CRUD procedures and `__mj_UpdatedAt` triggers in an Open App schema convert instead of being skipped; `CREATE OR ALTER` routines are classified by kind, and hand-written Open App triggers, procedures and functions are commented out whole under a counted `NEEDS HAND AUTHORING` gap instead of passing through as live T-SQL. An `__mj_<App>.` schema qualifier is no longer quoted as if it were an `__mj_` column.
  - sqlglot-ts: `TINYINT` maps to `SMALLINT` (it was emitted as `UTINYINT`).
  - cli: `migrate convert --bake-codegen` and `migrate rebake` bake a baseline's CodeGen only for entities in the target `--schema`, not every schema in the working database.

- Updated dependencies [e288291]
  - @memberjunction/sqlglot-ts@6.3.0-edge.1
  - @memberjunction/sql-dialect@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 9eb002d: Record unique keys as column sets and narrow `EntityField.IsUnique` (#4536). A new `EntityUniqueKey` table, kept in step with the catalog by CodeGen, holds every unique index or constraint as its key columns in order; `EntityInfo.UniqueKeySets` and `EntityInfo.IsUniqueFieldSet` expose them. `IsUnique` is now set only when a column alone is the key of an unfiltered unique index or is the sole primary key column; composite members, INCLUDE columns, filtered or partial indexes and composite primary key columns no longer count. Record cloning reads the key sets for collision checks, unique foreign keys and renames.

### Patch Changes

- fcc8668: PostgreSQL converter: an `EXEC` inside a converted procedure body (such as CodeGen's spDelete cascade updates) now emits a call that works whether the callee takes typed parameters or a single `p_data JSONB` argument, and passes `0`/`1` to `_Clear` flags and known boolean columns as `FALSE`/`TRUE`. Before, these calls used typed arguments and integer literals, so deleting a record with dependents failed at run time with `function ... does not exist` (for example, deleting a conversation). The call logic is now shared with the top-level EXEC conversion.

  Converted procedure bodies also handle three more T-SQL forms: `SELECT @a = x, @b = y ...` becomes `SELECT x, y INTO p_a, p_b ...` (before, it became a comparison with no destination); `OUTPUT` parameters become `INOUT` when the procedure returns no rows (before, they were `IN` with `RETURNS VOID`, so the caller got nothing back); and `0`/`1` compared with a known boolean column, such as `ci.IsActive = 1`, becomes `FALSE`/`TRUE`.

  `mj migrate convert` without `--split` now warns when a migration contains CodeGen CRUD procedures, and names `--split --bake-codegen` as the way to write them natively for PostgreSQL.

- 1e73a8d: Legacy `mj migrate convert` no longer drops nearly all of a Metadata_Sync whose last save is followed by the session footer. A create-or-update block now converts when comments trail its closing `END`; a guarded block that cannot convert is skipped instead of emitted as raw T-SQL; the `IF EXISTS` pre-flight removal reads its condition to the matching paren, so it can't run across statements; and a skipped EXEC block counts as a conversion gap, so the run reports it.
- d87bb40: Declare the repo-root data (metadata/, migrations/, metadata-optional/ and other repo-root files) that these packages' tests read as a turbo `test` input, so a change to that data re-runs them instead of replaying a cached pass. Adds a package `turbo.json` to each; no runtime change.
- Updated dependencies [9cd37bd]
- Updated dependencies [6c6f0dc]
- Updated dependencies [66fcfde]
- Updated dependencies [d87bb40]
  - @memberjunction/sqlglot-ts@6.3.0-edge.0
  - @memberjunction/sql-dialect@6.3.0-edge.0

## 6.2.0

### Patch Changes

- f7d5ab5: Ten small fixes:
  - Vector indexing treats field names with `pin`, `otp`, `passcode` or `biometric` as sensitive (#5670).
  - `DropboxFileStorage.ListObjects` no longer makes an extra account call or logs the account email on every listing (#4440).
  - The folder dialog's "Everyone" hint says a shared folder can't be made private again (#4817), and a stray indent is fixed (#4818).
  - The entity save inconsistency warning is saved to the error log with a code that fits the column, and a failed save logs why (#6024).
  - The SQL converter's jsonb guard compares an unquoted schema name in lower case, matching how PostgreSQL stores it (#5864).
  - CodeGen's built-in feature defaults enable form-layout generation under the name the code checks (#5827), and the validator count no longer counts duplicates (#4376).
  - `mj sync push` honors `sqlLogging.variableBatchThreshold`, default 200, as watch already did (#5556).

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.

- c329c0d: Keep a T-SQL IDENTITY column's non-default seed and increment when converting to PostgreSQL (`GENERATED BY DEFAULT AS IDENTITY (START WITH s INCREMENT BY i)`); `IDENTITY(1,1)` still converts to the bare form (#3281).
- e9dbf77: fix(sql-converter): convert mj-sync's create-or-update blocks to PL/pgSQL.

  Since the 6.2 cycle `mj sync push` writes a record it may already hold as `IF NOT EXISTS (SELECT 1 FROM t WHERE [ID] = @v) BEGIN EXEC spCreate… END ELSE BEGIN EXEC spUpdate… END`. `ExecBlockRule` handled one EXEC per block, so it split the update into its own block and folded the guard into the preceding SET value, leaving raw T-SQL in the output — the 6.2.0-edge.0 Metadata_Sync counterparts did not apply on PostgreSQL. The rule now emits `IF NOT EXISTS (…) THEN PERFORM create ELSE PERFORM update END IF`, with each call keeping the typed-vs-JSONB shape check. A block that looks like an upsert but does not parse exactly still falls back to a visible `SKIPPED` comment.

- 81458c0: PostgreSQL conversion of metadata-sync migrations whose `SET` values are natural-key subqueries now works, and a lookup subquery finds its row whatever the column's case sensitivity.
  - `ExecBlockRule` converts bracket identifiers in `SET` values, so `(SELECT [ID] FROM [__mj].[Entity] …)` becomes `(SELECT "ID" FROM __mj."Entity" …)` inside the `DO $mj$` block (#6074).
  - The conversion summary counts a T-SQL bracket identifier left inside any dollar-quoted block as a gap, so such a file no longer reports `0 gaps`.
  - `mj sync push` writes string criteria of a lookup subquery as `LOWER(column) = LOWER(value)`, matching how the push itself finds the row. Uuid, date, number and bit criteria are compared as before.

- Updated dependencies [cc36de5]
- Updated dependencies [914e6ff]
- Updated dependencies [80905a1]
- Updated dependencies [20650af]
- Updated dependencies [e1942c7]
- Updated dependencies [c7d1170]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
  - @memberjunction/sql-dialect@6.2.0
  - @memberjunction/sqlglot-ts@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/sql-dialect@6.2.0-edge.8
- @memberjunction/sqlglot-ts@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- c329c0d: Keep a T-SQL IDENTITY column's non-default seed and increment when converting to PostgreSQL (`GENERATED BY DEFAULT AS IDENTITY (START WITH s INCREMENT BY i)`); `IDENTITY(1,1)` still converts to the bare form (#3281).
- 81458c0: PostgreSQL conversion of metadata-sync migrations whose `SET` values are natural-key subqueries now works, and a lookup subquery finds its row whatever the column's case sensitivity.
  - `ExecBlockRule` converts bracket identifiers in `SET` values, so `(SELECT [ID] FROM [__mj].[Entity] …)` becomes `(SELECT "ID" FROM __mj."Entity" …)` inside the `DO $mj$` block (#6074).
  - The conversion summary counts a T-SQL bracket identifier left inside any dollar-quoted block as a gap, so such a file no longer reports `0 gaps`.
  - `mj sync push` writes string criteria of a lookup subquery as `LOWER(column) = LOWER(value)`, matching how the push itself finds the row. Uuid, date, number and bit criteria are compared as before.

- Updated dependencies [4b9542c]
  - @memberjunction/sql-dialect@6.2.0-edge.7
  - @memberjunction/sqlglot-ts@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- f7d5ab5: Ten small fixes:
  - Vector indexing treats field names with `pin`, `otp`, `passcode` or `biometric` as sensitive (#5670).
  - `DropboxFileStorage.ListObjects` no longer makes an extra account call or logs the account email on every listing (#4440).
  - The folder dialog's "Everyone" hint says a shared folder can't be made private again (#4817), and a stray indent is fixed (#4818).
  - The entity save inconsistency warning is saved to the error log with a code that fits the column, and a failed save logs why (#6024).
  - The SQL converter's jsonb guard compares an unquoted schema name in lower case, matching how PostgreSQL stores it (#5864).
  - CodeGen's built-in feature defaults enable form-layout generation under the name the code checks (#5827), and the validator count no longer counts duplicates (#4376).
  - `mj sync push` honors `sqlLogging.variableBatchThreshold`, default 200, as watch already did (#5556).

- Updated dependencies [cc36de5]
- Updated dependencies [914e6ff]
- Updated dependencies [5b41d48]
  - @memberjunction/sql-dialect@6.2.0-edge.6
  - @memberjunction/sqlglot-ts@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [c7d1170]
  - @memberjunction/sql-dialect@6.2.0-edge.5
  - @memberjunction/sqlglot-ts@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [20650af]
- Updated dependencies [e1942c7]
  - @memberjunction/sql-dialect@6.2.0-edge.4
  - @memberjunction/sqlglot-ts@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
  - @memberjunction/sql-dialect@6.2.0-edge.3
  - @memberjunction/sqlglot-ts@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- d4e30c3: PostgreSQL migration conversion fixes found while converting the v6.2.0-edge.2 migrations.
  - sql-converter: BIT literals in `INSERT INTO t (...) SELECT ...` (CodeGen's EntityPermission grants) and in `COALESCE(<boolean column>, 0|1) = 0|1` (CodeGen's search-flag hygiene) are rewritten to TRUE/FALSE.
  - cli: `migrate convert --bake-codegen` and `migrate rebake` disable SQLOutput while baking, so CodeGen's no-artifact guard no longer silently refuses the capture's metadata SQL; forward baking now applies the captured CodeGen to the working database (the generator never executed it), so later migrations bake against the objects earlier ones created.
  - codegen-lib: a layered entity's base-view GRANTs are guarded once, not twice (the nested `DO $if_view_exists$` did not parse on PostgreSQL); the PostgreSQL view-regeneration fallback now restores dependents of dependents and their functions after DROP ... CASCADE.
  - @memberjunction/sql-dialect@6.2.0-edge.2
  - @memberjunction/sqlglot-ts@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [80905a1]
  - @memberjunction/sql-dialect@6.2.0-edge.1
  - @memberjunction/sqlglot-ts@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- e9dbf77: fix(sql-converter): convert mj-sync's create-or-update blocks to PL/pgSQL.

  Since the 6.2 cycle `mj sync push` writes a record it may already hold as `IF NOT EXISTS (SELECT 1 FROM t WHERE [ID] = @v) BEGIN EXEC spCreate… END ELSE BEGIN EXEC spUpdate… END`. `ExecBlockRule` handled one EXEC per block, so it split the update into its own block and folded the guard into the preceding SET value, leaving raw T-SQL in the output — the 6.2.0-edge.0 Metadata_Sync counterparts did not apply on PostgreSQL. The rule now emits `IF NOT EXISTS (…) THEN PERFORM create ELSE PERFORM update END IF`, with each call keeping the typed-vs-JSONB shape check. A block that looks like an upsert but does not parse exactly still falls back to a visible `SKIPPED` comment.
  - @memberjunction/sql-dialect@6.2.0-edge.0
  - @memberjunction/sqlglot-ts@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 9864d86: Fix three PostgreSQL conversion defects, each of which produced a file the converter reported as clean and PostgreSQL then rejected at apply time.

  **1. BIT literals in `UPDATE … SET` and `WHERE`.** The split path already coerced BIT literals inside `INSERT … VALUES` (by ordinal position); it did not coerce them in `UPDATE "T" SET "Flag" = 1` or `WHERE "Flag" = 1` (by column name). Those are different syntactic sites needing different rewriters, and the rule-based path applies both while the split path applied only the first — so a CodeGen `UPDATE` against a core-metadata table failed with `operator does not exist: boolean = integer`. `assemblePgSQL` now applies `convertBooleanLiteralComparisons` alongside `castBooleanInsertValues`. Rewriting is still by known-boolean column name, so `"Sequence" = 1` on a non-boolean column is untouched.

  **2. A comma inside a CodeGen comment shifted every subsequent column.** `splitTopLevelValues` tracked quoted strings and nested parens but not SQL comments. CodeGen interleaves explanatory comments between values and one of them contains a comma — _"Apply-time sequence, not the literal CodeGen emitted (MJ#4202)"_ — so the split counted a phantom value and every later column landed one ordinal early. Observed as `column "Scale" is of type integer but expression is of type boolean`: the flag intended for `AllowsNull` was written into `Scale`. The splitter now skips `/* … */` and `-- …` bodies (copying them through untouched) when looking for separators. This was latent in the INSERT coercion shipped previously; this release's content is simply the first to carry a comma in that position.

  **3. `CREATE INDEX` after FK-bearing DML.** PostgreSQL refuses to index a table carrying pending trigger events — `cannot CREATE INDEX "Entity" because it has pending trigger events` — which a migration hits whenever it seeds FK-bearing rows and then indexes the _referenced_ table. SQL Server has no such restriction, so the T-SQL original is legal and the breakage exists only after conversion. The AST dialect now emits `SET CONSTRAINTS ALL IMMEDIATE;` ahead of a guarded `CREATE INDEX`, matching the statement-level form the committed ledger already uses for this purpose (`V202608042204__APIKey_Scope_RowFilterID.pg.sql`). It is emitted **only** when the guarded body actually creates an index, and it is semantically free — the deferred checks run now rather than at `COMMIT`, so anything that would have failed still fails, just earlier and attached to a clearer statement. Placement matters: issuing it _inside_ the `DO` block does not clear events queued by earlier statements, which was verified live before the statement-level form was adopted.

  Covered by 3 new `MigrationConverter` tests and 2 new `mj_postgres` dialect tests, including negative cases that pin the narrowness of each rewrite.

- 4eb87c5: Fix three PostgreSQL conversion defects that each surfaced only when a converted migration was **applied**, not when it was converted — the converter reported "0 gaps" for all three.

  **1. `MERGE` and `MATCHED` were read as identifiers.** Every other word in a `MERGE` statement was already in the quoting keyword sets — `USING`, `ON`, `WHEN`, `THEN`, `NOT`, `INSERT`, `UPDATE`, `SET`, `VALUES`, `AS` — so a converted `MERGE` came out as `"MERGE" __mj."X" AS tgt … WHEN "MATCHED" THEN UPDATE` and PostgreSQL rejected it with `syntax error at or near ""MERGE""`. Structurally the rest of the statement already transpiled to valid PG 15+ `MERGE`; these two tokens were the only thing wrong.

  **2. `INTO` is optional in T-SQL's `MERGE` and required in PostgreSQL's.** `MERGE [dbo].[T] AS tgt` transpiled token-for-token into something PostgreSQL rejects at the _target name_ rather than at `MERGE` — `syntax error at or near "__mj"`, pointing one token past the actual problem. The bare form is now rewritten to `MERGE INTO`. The rewrite is anchored to statement position so the word `MERGE` in a migration's own prose ("re-runnable: MERGE on fixed UUIDs") is not rewritten into "MERGE INTO on fixed UUIDs".

  **3. BIT literals in entity-registration INSERTs on the `--split` path.** CodeGen registers a new entity by INSERTing into `Entity` / `EntityField` / `EntityPermission` — long-lived core-metadata tables that no migration re-creates, so the AST dialect never sees a `CREATE TABLE` for them, has no column types to infer, and emits a BIT literal as the integer it looks like. Applying the result failed with `column "IncludeInAPI" is of type boolean but expression is of type integer`. The rule-based (legacy) path already seeds this catalog through `createConversionContext`; the split path assembles its output from the transpiler directly and bypassed it, so **every** migration registering a new entity produced a file that failed on its first apply.

  `assemblePgSQL` now applies the core-metadata boolean catalog. Ordering is load-bearing and was wrong in the first cut: the INSERT matcher keys on a `schema.Table` reference whose schema is word characters, so while the table is still `${flyway:defaultSchema}."Entity"` it matches nothing and the coercion silently no-ops. It runs **after** schema substitution, and a regression test pins that by asserting on a macro-carrying input. Rewriting is by ordinal position against known-boolean columns, so a non-boolean integer in the same tuple (`UserViewMaxRows`) and a table outside the catalog are both left alone.

  Related but distinct from the `--bake-codegen` registry fix ("Seed the BIT/BOOLEAN registry from the live catalog"), which repaired the same class of failure on the bake path; this one repairs the split-assembly path, which bake cannot reach when a migration has a transpile gap.

### Patch Changes

- 6dbe524: ERP accounting verbs: a provider-agnostic dispatcher per verb (`CreateJournalEntry`, `GetChartOfAccounts`, `GetAccountBalances`, `GetDimensions`, `GetGLEntries`, `GetCustomers`, `GetSalesInvoices`) plus QBO/BC plugins keyed as `${verb}:${Integration.Name}`. Adds Business Central CreateJournalEntry and GetAccountBalances, dimensions for both ERPs, and shared journal-line validation. Historical vendor RegisterClass keys still resolve.

  SQLConverter: CREATE TABLE CHECK `ISJSON(col) = 1` now becomes `(col) IS JSON` after identifier quoting, so PostgreSQL no longer sees `"ISJSON"(col) = 1`.

- 698aeaf: A statement the converter could not parse now fails the run.

  Two rules write a marker comment into their own output at the point where they knowingly could not produce SQL — `DeclareDmlBlockRule` emits `-- Could not parse: …` and `BatchConverter` emits `-- ERROR converting batch …` — and then return normally. On the legacy `migrate convert` path the batch was therefore counted as `Converted`, so a file that PostgreSQL rejects was reported as `Files: 1 (1 OK, 0 errors)` and the command exited 0. The unusable `.pg.sql` was then committed like any other.

  The markers now live in one place (`CONVERSION_GAP_MARKERS`), the assembled output is scanned for exactly those strings, and matches are counted as `Gaps`. Adding a marker to that list is all a new rule needs to have its gaps reported — an emitter and the scan cannot drift apart, which is the failure mode that made this invisible in the first place.

  `Gaps` is deliberately distinct from `Errors`: an error is a throw the converter CAUGHT and already counted as a failure, while a gap is output it knowingly could not produce, where the rule returned normally and nothing downstream ever learned the file was unusable. An errored batch leaves a marker too, so it is counted in both channels — the scan reports what is actually in the file.

  `decideLegacyConvertExit` fails the run on gaps unless `--allow-gaps` is passed, which finally gives that flag meaning on the legacy path. It never suppresses a caught error, and when both are present the message names both.

- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- 517d18b: Resolve `${mjSchema}` when converting migrations. `${flyway:defaultSchema}` (the app's own schema) was substituted but `${mjSchema}` (MJ core) was not, so the macro survived into the emitted `.pg.sql` and into the SQL `--bake-codegen` executes against the working database — failing with `relation "${mjSchema}.Entity" does not exist` and halting the entire bake chain at the first migration that referenced core. Adds a `coreSchema` option to `convertMigration` and `IncrementalBaker`, plus a `--core-schema` CLI flag (default `__mj`). The two are deliberately separate values: an Open App names itself with `${flyway:defaultSchema}` and core with `${mjSchema}`, and for every app those differ.
- 1d3ab82: Never write a hollow `.pg.sql`. When the dialect could not emit a single statement in a migration, the converted body was a header and a gap banner over nothing, yet the result was still returned as `converted` — so the CLI wrote it as a discoverable `.pg.sql` that satisfies filename parity, contains no T-SQL, applies to PostgreSQL without error, and does nothing. Skyway then records the migration as applied while the schema change never happens. A fully-gapped conversion is now promoted to `needs-hand-authoring`, routing it to `.needs-hand` exactly as the empty-marker path already does. A VANISHED conversion — nothing emitted, nothing reported, nothing dropped — is promoted on its own terms for the same reason, bringing this path in line with the empty-marker path that already did so. Partially-gapped conversions (the ordinary `--allow-gaps` case) and all-dropped files are unaffected.
- a788e27: Fix converted metadata-sync migrations calling PostgreSQL CRUD sprocs in the wrong argument shape, which made a release fail to apply on PostgreSQL with `function __mj.spUpdateEntity(...) does not exist`.

  MJ emits CRUD sprocs in one of two shapes. Narrow entities get typed arguments plus a `<Col>_Clear` companion per nullable column; entities whose projected parameter count reaches `POSTGRESQL_PROCEDURE_PARAM_LIMIT` (90) get a single `p_data JSONB` argument instead, because PostgreSQL caps a function at 100 arguments. `ExecBlockRule` chose between the two by counting the arguments **of the call it was converting**.

  That is the wrong quantity. The shape is a property of the _function_, and a call is not a reliable witness to it:
  - A T-SQL `EXEC` may omit parameters that carry defaults, so a call can be narrower than the procedure it targets.
  - CodeGen decides JSON-arg from the entity's _projected_ parameter count, which counts `_Clear` companions no call is obliged to pass.

  Adding `Entity.Configuration` in v6.1.0-edge.3 landed `MJ: Entities` squarely in the resulting gap. CodeGen projected 90 and emitted `spUpdateEntity(p_data JSONB)` — dropping every typed-arg overload as it did so — while `__mj.spUpdateEntity` on SQL Server has 93 parameters and the single `EXEC` in that release's metadata sync passes 89. Deciding from 89 emitted a typed-arg call against a function that now accepts only JSONB. Nothing in the converted output looked wrong; `mj migrate` simply died on the sync migration, 12,000 lines from the cause.

  No amount of threshold tuning fixes this. `>=` instead of `>` does not help (89 is still below 90), and the converter cannot reproduce CodeGen's projection: a metadata-sync file contains only `EXEC`s, never a `CREATE PROCEDURE`, and `ConversionContext` carries neither procedure arities nor column nullability. Any constant chosen here is a guess that drifts the next time an entity gains a column.

  So the converter no longer guesses. When the call count does not settle the shape, it emits **both** calls under a `pg_proc` lookup that resolves the shape at apply time:

  ```sql
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(...));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_ParentID := ..., ...);
  END IF;
  ```

  This is correct against either shape and stays correct as entities widen, which a threshold cannot. Only the taken branch is ever planned — PL/pgSQL plans a statement on first execution, not when the enclosing `DO` block is compiled — so the untaken branch's call does not need to resolve. Calls that exceed the limit on their own are unchanged: no typed-arg function can exist at that width, so they still emit JSON-arg unconditionally with no lookup.

  The `_Clear` handling is unchanged and differs per branch by design: the JSON branch drops those flags, because in JSON-arg shape a present key already means "set this column" — the full-record semantics metadata sync expresses — while the typed branch still passes them.

  Verified end to end: the full v6.1.0-edge.3 migration set (63 migrations) applies to a fresh `postgres:17` database and `mj sync push` then writes 13,849 records with zero errors. New `ExecBlockRule` tests cover the boundary, both branches, and the `_Clear` asymmetry; the 216-case historical conversion suite is unchanged.

- 2741d46: Make the deterministic integration tier runnable against PostgreSQL, and fix the runtime and conversion defects that running it exposed.

  **Why.** MJ #3257 records that the integration suite is meant to run twice per build — once per backend — and that this was never implemented. PostgreSQL therefore shipped with migration parity verified and _runtime_ parity unverified. This change makes the tier run on PostgreSQL for the first time and fixes what that surfaced: **49 of 61 deterministic bundles now pass on PostgreSQL** (measured, MJAPI live; 61/61 executed, none skipped).

  **Harness (closes the #3257 blocker list).** `testing-cli` now branches on platform instead of unconditionally building an `mssql` pool: `mj-provider.ts` gains a PostgreSQL path (dynamic import, declared as an optionalDependency so SQL-Server-only consumers never resolve `pg`) with a PG-native user-cache load, `MJConfig` gains `dbPlatform`, and `getContextUser()` resolves the same user on both backends — System by name, then the well-known System ID, then the first active Owner, with `.trim()` because `Type` is space-padded in both ledgers. `mj.config.cjs` gains `dbPlatform` and a platform-aware `dbPort` default; with `DB_PLATFORM` unset both are exactly the previous SQL Server behaviour.

  **Runtime dialect leaks.**
  - `SQLDialect` gains `AffectedRowCountSQL()`. `TaskClaimStore` was emitting `SELECT @@ROWCOUNT`, which is T-SQL only — on PostgreSQL the `@@` is consumed as a parameter marker and the bare `ROWCOUNT` folds to lowercase, so _every_ guarded write failed with `column "rowcount" does not exist` (7,168 occurrences in one tier run, now zero). SQL Server keeps `@@ROWCOUNT`; PostgreSQL uses a data-modifying CTE.
  - `MJDashboardEntityExtended` no longer denies the owner. `Validate()` is synchronous and reads `DashboardEngine`'s cache directly, so in any process using the default `task` startup mode — where engine pre-warm is deferred — an unloaded cache was indistinguishable from "you have no permission", and `mj sync push` failed on a dashboard whose `UserID` _was_ the pushing user. Ownership is now answered from the row itself, which needs no cache; a non-owner still falls through to the engine and is refused when it is cold. `Delete()`, being async, loads the engine for the non-owner case and short-circuits for the owner, so a merely _stale_ cache — a dashboard created since the last `Config()` is absent from the backing array — cannot refuse its own owner either.

    Ownership is read from the **persisted** `UserID` (`GetFieldByName('UserID').OldValue`), never the in-memory one. `UserID` is a settable field on `UpdateMJDashboardInput`, and `ResolverBase.UpdateRecord` loads the row and then applies the client's values _before_ `Save()` runs `Validate()` — so an owner check written against `this.UserID` would be satisfied by a value the caller supplied in the same request. Since this class **is** the permission gate for dashboards, that would let any user who can load one send `UpdateMJDashboard(ID: <someone else's>, UserID: <self>)` and take the record. Transferring ownership is separately gated to the owner, so a user holding `CanEdit` through a share can edit but not appropriate. `MJDashboardEntityExtended.ownership.test.ts` covers both directions, including that the engine is still consulted for the attacker case.

  **Conversion (T-SQL → PostgreSQL).** Five defects, each caught only by applying the output to a fresh database — the converter reported `0 errors` every time:
  - CASE-expression keywords were quoted as identifiers inside `CHECK` bodies (`"CASE" "WHEN" …`), so the migration would not parse. The missing keyword set was derived by intersecting 2,084 `CHECK` bodies across 67 shipped migrations against the dialect keyword list: exactly `CASE`, `WHEN`, `THEN`, `ELSE`, `END`.
  - Every `IF EXISTS (…)` batch was classified `SKIP_SQLSERVER` and silently discarded. A guarded `DROP CONSTRAINT` therefore vanished — with exit code 0 — and the paired `ADD CONSTRAINT` later in the same migration failed with "already exists". The rewrite discards the guard, so it fires **only when the guard is a catalog probe** (`sys.check_constraints` / `key_constraints` / `foreign_keys` / `default_constraints` / `objects`) — the form that exists purely because SQL Server has no `DROP CONSTRAINT IF EXISTS`. A guard on data (`IF EXISTS (SELECT 1 FROM Payment WHERE Status = 'Legacy')`) is a real condition; dropping it would make PostgreSQL drop unconditionally while SQL Server does not. Those keep falling through to the generic path, which comments out what it cannot express. This mirrors the `sys.indexes` gate the conditional-index rule already had.
  - `CREATE SCHEMA` is folded to lowercase to match its unquoted references — `convertIdentifiers` emits the schema half of `[X].[Y]` bare, so a quoted `CREATE` and a bare reference name two different schemas. **`__mj_UDT` is exempt**, because it is the one schema with a producer outside the migration set: the Database Designer creates it, and every table in it, through `UDT_SCHEMA_NAME` — quoted and case-preserved, as do `CreateSchemaDDL`, `QuoteSchema` and the schema-builder's `QuotePostgres`. Folding it would leave the runtime writing into a schema no migration made, and would orphan every UDT entity from its table in `vwSQLTablesAndEntities`, which joins `nspname = e."SchemaName"` case-sensitively. Nothing wants the folded spelling: across `migrations-pg/` there is not one unquoted `__mj_udt` reference, and all 272 other occurrences of the name are prose or JSON string content. No reconciliation DDL is emitted for any schema — a guard at that point would land in the converted output of the migration that CREATES the schema, the one file every affected database has already applied and Flyway will never re-run, so it could only ever fire on a database that does not need it.
  - T-SQL table variables became the invalid declaration `v_X TABLE;`; they now become `CREATE TEMP TABLE … ON COMMIT DROP`.
  - `DELETE alias FROM … JOIN …` passed through as T-SQL; it now becomes PostgreSQL's `DELETE … USING` (the UPDATE analogue already existed).
  - `WITH CHECK ADD CONSTRAINT` survived on non-FK constraints, and `END ELSE BEGIN` left stray tokens. A subtler one: the `DECLARE` indent capture also matched a preceding blank line, which pushed the declaration out of the `DECLARE` section and into the block body.

  **Also fixed.** `spDeleteEntityWithCoreDependencies` could not be invoked on PostgreSQL — `callRoutineSQL` always emitted `SELECT * FROM fn(...)`, which PostgreSQL rejects for a `RETURNS SETOF record` routine with no OUT parameters, so entity pruning silently died and cascaded into 22 missing CRUD routines. `callRoutineSQL` gains an optional `expectsResultSet`; SQL Server ignores it. CodeGen's PostgreSQL audit-SQL folder swap was pinned to `v5` by exact match, so on v6 it wrote into the SQL Server tree. `applyLLMPrimaryKeys` validated primary-key names case-insensitively but then used the model's spelling in the `UPDATE`, matching zero rows on PostgreSQL while reporting success — it now uses the matched column's actual name.

  **Repeatable metadata refresh.** `R__RefreshMetadata` on PostgreSQL now also clears orphaned `EntityField` rows, as the SQL Server file has always done. Without it a from-scratch PostgreSQL database ends up with metadata describing columns its own base views do not have, and every read of those views fails.

  **Two test-authoring fixes, not product changes.** The aggregates bundle passed `MAX(__mj_UpdatedAt)` unquoted and the open-app-teardown fixture called `SYSDATETIMEOFFSET()`; both are SQL-Server-only spellings and are now dialect-quoted.

  **On the `migrations-pg/v6/**`files in this PR.**`CLAUDE.md`says a feature PR ships the T-SQL migration only and that PG counterparts are regenerated by the build engineer at release time. The five files here are`mj migrate convert`output, not hand-authored, and they exist because the tier cannot run on PostgreSQL without them — that is the whole subject of the change. They need the build engineer's sign-off before merge, and should be regenerated rather than merged if the release conversion runs first. Existing`migrations-pg`output is deliberately **not** regenerated against the converter changes above: the v5 files are frozen baselines, and the`\_\_mj_UDT` exemption above means the converter's new output agrees with what they already installed.

  SQL Server is unaffected: every changed path is either PostgreSQL-only or a same-output refactor. Unit tests across the touched packages pass — SQLDialect 404, SQLConverter 1139, MJCoreEntities 597, CodeGenLib 808, TaskGraph 60, testing-cli 23 — zero failures in any of them.

- 2741d46: Correct T-SQL→PostgreSQL conversion defects that broke open-app installs.

  Parse-level: `DECLARE @x <type> = (SELECT ...)` items (and everything depending on
  them) are no longer dropped, `SET @x = ...` becomes an assignment rather than a PG
  configuration statement, BIT literals in every `INSERT ... VALUES` of a block cast to
  `TRUE`/`FALSE`, and a `SELECT TOP n` inside a DECLARE initializer converts to `LIMIT n`
  on the same line instead of reaching PostgreSQL as a syntax error.

  Identifier folding: a guarded `CREATE SCHEMA` is matched against code only, so a
  comment mentioning the phrase can no longer capture the schema name; constraint names
  are quoted consistently by one shared helper across `CREATE TABLE` inline constraints
  and `ALTER TABLE ADD`/`DROP CONSTRAINT`, so a widened CHECK actually replaces the
  narrow one instead of silently leaving both; and view alias references are quoted only
  when the alias's own definition is case-preserved (`AS <alias>`), leaving implicit
  `FROM x alias` definitions — the form MJ's baseline views use — folded on both sides.

  A guarded `CREATE SCHEMA` whose name is a migration placeholder (`${mjSchema}_Foo`) is
  emitted unquoted, lowercasing only the literal text outside the placeholder span, so it
  matches the unquoted references the identifier converter emits for the same schema. It
  was previously quoted, which created the schema case-preserved while every reference
  folded to lowercase — the same mismatch, in exactly the case the placeholder exists to
  serve.

  Verified end to end against PostgreSQL 17: an open-app migration that produced five
  hard errors before now applies cleanly with the expected rows, widened CHECK, and
  boolean values; and the real `__mj.vwEntityRelationships` / `__mj.vwEntities`
  definitions from the committed baseline still create.

- Updated dependencies [c996a56]
- Updated dependencies [647bd71]
- Updated dependencies [9f73528]
- Updated dependencies [1fdd5d0]
- Updated dependencies [ac0275b]
- Updated dependencies [9864d86]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
  - @memberjunction/sql-dialect@6.1.0
  - @memberjunction/sqlglot-ts@6.1.0

## 6.1.0-edge.7

### Minor Changes

- 9864d86: Fix three PostgreSQL conversion defects, each of which produced a file the converter reported as clean and PostgreSQL then rejected at apply time.

  **1. BIT literals in `UPDATE … SET` and `WHERE`.** The split path already coerced BIT literals inside `INSERT … VALUES` (by ordinal position); it did not coerce them in `UPDATE "T" SET "Flag" = 1` or `WHERE "Flag" = 1` (by column name). Those are different syntactic sites needing different rewriters, and the rule-based path applies both while the split path applied only the first — so a CodeGen `UPDATE` against a core-metadata table failed with `operator does not exist: boolean = integer`. `assemblePgSQL` now applies `convertBooleanLiteralComparisons` alongside `castBooleanInsertValues`. Rewriting is still by known-boolean column name, so `"Sequence" = 1` on a non-boolean column is untouched.

  **2. A comma inside a CodeGen comment shifted every subsequent column.** `splitTopLevelValues` tracked quoted strings and nested parens but not SQL comments. CodeGen interleaves explanatory comments between values and one of them contains a comma — _"Apply-time sequence, not the literal CodeGen emitted (MJ#4202)"_ — so the split counted a phantom value and every later column landed one ordinal early. Observed as `column "Scale" is of type integer but expression is of type boolean`: the flag intended for `AllowsNull` was written into `Scale`. The splitter now skips `/* … */` and `-- …` bodies (copying them through untouched) when looking for separators. This was latent in the INSERT coercion shipped previously; this release's content is simply the first to carry a comma in that position.

  **3. `CREATE INDEX` after FK-bearing DML.** PostgreSQL refuses to index a table carrying pending trigger events — `cannot CREATE INDEX "Entity" because it has pending trigger events` — which a migration hits whenever it seeds FK-bearing rows and then indexes the _referenced_ table. SQL Server has no such restriction, so the T-SQL original is legal and the breakage exists only after conversion. The AST dialect now emits `SET CONSTRAINTS ALL IMMEDIATE;` ahead of a guarded `CREATE INDEX`, matching the statement-level form the committed ledger already uses for this purpose (`V202608042204__APIKey_Scope_RowFilterID.pg.sql`). It is emitted **only** when the guarded body actually creates an index, and it is semantically free — the deferred checks run now rather than at `COMMIT`, so anything that would have failed still fails, just earlier and attached to a clearer statement. Placement matters: issuing it _inside_ the `DO` block does not clear events queued by earlier statements, which was verified live before the statement-level form was adopted.

  Covered by 3 new `MigrationConverter` tests and 2 new `mj_postgres` dialect tests, including negative cases that pin the narrowness of each rewrite.

### Patch Changes

- Updated dependencies [c996a56]
- Updated dependencies [9864d86]
- Updated dependencies [44fca09]
  - @memberjunction/sql-dialect@6.1.0-edge.7
  - @memberjunction/sqlglot-ts@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- Updated dependencies [9f73528]
  - @memberjunction/sql-dialect@6.1.0-edge.6
  - @memberjunction/sqlglot-ts@6.1.0-edge.6

## 6.1.0-edge.5

### Minor Changes

- 4eb87c5: Fix three PostgreSQL conversion defects that each surfaced only when a converted migration was **applied**, not when it was converted — the converter reported "0 gaps" for all three.

  **1. `MERGE` and `MATCHED` were read as identifiers.** Every other word in a `MERGE` statement was already in the quoting keyword sets — `USING`, `ON`, `WHEN`, `THEN`, `NOT`, `INSERT`, `UPDATE`, `SET`, `VALUES`, `AS` — so a converted `MERGE` came out as `"MERGE" __mj."X" AS tgt … WHEN "MATCHED" THEN UPDATE` and PostgreSQL rejected it with `syntax error at or near ""MERGE""`. Structurally the rest of the statement already transpiled to valid PG 15+ `MERGE`; these two tokens were the only thing wrong.

  **2. `INTO` is optional in T-SQL's `MERGE` and required in PostgreSQL's.** `MERGE [dbo].[T] AS tgt` transpiled token-for-token into something PostgreSQL rejects at the _target name_ rather than at `MERGE` — `syntax error at or near "__mj"`, pointing one token past the actual problem. The bare form is now rewritten to `MERGE INTO`. The rewrite is anchored to statement position so the word `MERGE` in a migration's own prose ("re-runnable: MERGE on fixed UUIDs") is not rewritten into "MERGE INTO on fixed UUIDs".

  **3. BIT literals in entity-registration INSERTs on the `--split` path.** CodeGen registers a new entity by INSERTing into `Entity` / `EntityField` / `EntityPermission` — long-lived core-metadata tables that no migration re-creates, so the AST dialect never sees a `CREATE TABLE` for them, has no column types to infer, and emits a BIT literal as the integer it looks like. Applying the result failed with `column "IncludeInAPI" is of type boolean but expression is of type integer`. The rule-based (legacy) path already seeds this catalog through `createConversionContext`; the split path assembles its output from the transpiler directly and bypassed it, so **every** migration registering a new entity produced a file that failed on its first apply.

  `assemblePgSQL` now applies the core-metadata boolean catalog. Ordering is load-bearing and was wrong in the first cut: the INSERT matcher keys on a `schema.Table` reference whose schema is word characters, so while the table is still `${flyway:defaultSchema}."Entity"` it matches nothing and the coercion silently no-ops. It runs **after** schema substitution, and a regression test pins that by asserting on a macro-carrying input. Rewriting is by ordinal position against known-boolean columns, so a non-boolean integer in the same tuple (`UserViewMaxRows`) and a table outside the catalog are both left alone.

  Related but distinct from the `--bake-codegen` registry fix ("Seed the BIT/BOOLEAN registry from the live catalog"), which repaired the same class of failure on the bake path; this one repairs the split-assembly path, which bake cannot reach when a migration has a transpile gap.

### Patch Changes

- 6dbe524: ERP accounting verbs: a provider-agnostic dispatcher per verb (`CreateJournalEntry`, `GetChartOfAccounts`, `GetAccountBalances`, `GetDimensions`, `GetGLEntries`, `GetCustomers`, `GetSalesInvoices`) plus QBO/BC plugins keyed as `${verb}:${Integration.Name}`. Adds Business Central CreateJournalEntry and GetAccountBalances, dimensions for both ERPs, and shared journal-line validation. Historical vendor RegisterClass keys still resolve.

  SQLConverter: CREATE TABLE CHECK `ISJSON(col) = 1` now becomes `(col) IS JSON` after identifier quoting, so PostgreSQL no longer sees `"ISJSON"(col) = 1`.

- 517d18b: Resolve `${mjSchema}` when converting migrations. `${flyway:defaultSchema}` (the app's own schema) was substituted but `${mjSchema}` (MJ core) was not, so the macro survived into the emitted `.pg.sql` and into the SQL `--bake-codegen` executes against the working database — failing with `relation "${mjSchema}.Entity" does not exist` and halting the entire bake chain at the first migration that referenced core. Adds a `coreSchema` option to `convertMigration` and `IncrementalBaker`, plus a `--core-schema` CLI flag (default `__mj`). The two are deliberately separate values: an Open App names itself with `${flyway:defaultSchema}` and core with `${mjSchema}`, and for every app those differ.
- 1d3ab82: Never write a hollow `.pg.sql`. When the dialect could not emit a single statement in a migration, the converted body was a header and a gap banner over nothing, yet the result was still returned as `converted` — so the CLI wrote it as a discoverable `.pg.sql` that satisfies filename parity, contains no T-SQL, applies to PostgreSQL without error, and does nothing. Skyway then records the migration as applied while the schema change never happens. A fully-gapped conversion is now promoted to `needs-hand-authoring`, routing it to `.needs-hand` exactly as the empty-marker path already does. A VANISHED conversion — nothing emitted, nothing reported, nothing dropped — is promoted on its own terms for the same reason, bringing this path in line with the empty-marker path that already did so. Partially-gapped conversions (the ordinary `--allow-gaps` case) and all-dropped files are unaffected.
- Updated dependencies [ac0275b]
- Updated dependencies [4eb87c5]
  - @memberjunction/sqlglot-ts@6.1.0-edge.5
  - @memberjunction/sql-dialect@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- 698aeaf: A statement the converter could not parse now fails the run.

  Two rules write a marker comment into their own output at the point where they knowingly could not produce SQL — `DeclareDmlBlockRule` emits `-- Could not parse: …` and `BatchConverter` emits `-- ERROR converting batch …` — and then return normally. On the legacy `migrate convert` path the batch was therefore counted as `Converted`, so a file that PostgreSQL rejects was reported as `Files: 1 (1 OK, 0 errors)` and the command exited 0. The unusable `.pg.sql` was then committed like any other.

  The markers now live in one place (`CONVERSION_GAP_MARKERS`), the assembled output is scanned for exactly those strings, and matches are counted as `Gaps`. Adding a marker to that list is all a new rule needs to have its gaps reported — an emitter and the scan cannot drift apart, which is the failure mode that made this invisible in the first place.

  `Gaps` is deliberately distinct from `Errors`: an error is a throw the converter CAUGHT and already counted as a failure, while a gap is output it knowingly could not produce, where the rule returned normally and nothing downstream ever learned the file was unusable. An errored batch leaves a marker too, so it is counted in both channels — the scan reports what is actually in the file.

  `decideLegacyConvertExit` fails the run on gaps unless `--allow-gaps` is passed, which finally gives that flag meaning on the legacy path. It never suppresses a caught error, and when both are present the message names both.

- Updated dependencies [647bd71]
  - @memberjunction/sql-dialect@6.1.0-edge.4
  - @memberjunction/sqlglot-ts@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- a788e27: Fix converted metadata-sync migrations calling PostgreSQL CRUD sprocs in the wrong argument shape, which made a release fail to apply on PostgreSQL with `function __mj.spUpdateEntity(...) does not exist`.

  MJ emits CRUD sprocs in one of two shapes. Narrow entities get typed arguments plus a `<Col>_Clear` companion per nullable column; entities whose projected parameter count reaches `POSTGRESQL_PROCEDURE_PARAM_LIMIT` (90) get a single `p_data JSONB` argument instead, because PostgreSQL caps a function at 100 arguments. `ExecBlockRule` chose between the two by counting the arguments **of the call it was converting**.

  That is the wrong quantity. The shape is a property of the _function_, and a call is not a reliable witness to it:
  - A T-SQL `EXEC` may omit parameters that carry defaults, so a call can be narrower than the procedure it targets.
  - CodeGen decides JSON-arg from the entity's _projected_ parameter count, which counts `_Clear` companions no call is obliged to pass.

  Adding `Entity.Configuration` in v6.1.0-edge.3 landed `MJ: Entities` squarely in the resulting gap. CodeGen projected 90 and emitted `spUpdateEntity(p_data JSONB)` — dropping every typed-arg overload as it did so — while `__mj.spUpdateEntity` on SQL Server has 93 parameters and the single `EXEC` in that release's metadata sync passes 89. Deciding from 89 emitted a typed-arg call against a function that now accepts only JSONB. Nothing in the converted output looked wrong; `mj migrate` simply died on the sync migration, 12,000 lines from the cause.

  No amount of threshold tuning fixes this. `>=` instead of `>` does not help (89 is still below 90), and the converter cannot reproduce CodeGen's projection: a metadata-sync file contains only `EXEC`s, never a `CREATE PROCEDURE`, and `ConversionContext` carries neither procedure arities nor column nullability. Any constant chosen here is a guess that drifts the next time an entity gains a column.

  So the converter no longer guesses. When the call count does not settle the shape, it emits **both** calls under a `pg_proc` lookup that resolves the shape at apply time:

  ```sql
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(...));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_ParentID := ..., ...);
  END IF;
  ```

  This is correct against either shape and stays correct as entities widen, which a threshold cannot. Only the taken branch is ever planned — PL/pgSQL plans a statement on first execution, not when the enclosing `DO` block is compiled — so the untaken branch's call does not need to resolve. Calls that exceed the limit on their own are unchanged: no typed-arg function can exist at that width, so they still emit JSON-arg unconditionally with no lookup.

  The `_Clear` handling is unchanged and differs per branch by design: the JSON branch drops those flags, because in JSON-arg shape a present key already means "set this column" — the full-record semantics metadata sync expresses — while the typed branch still passes them.

  Verified end to end: the full v6.1.0-edge.3 migration set (63 migrations) applies to a fresh `postgres:17` database and `mj sync push` then writes 13,849 records with zero errors. New `ExecBlockRule` tests cover the boundary, both branches, and the `_Clear` asymmetry; the 216-case historical conversion suite is unchanged.

- 2741d46: Make the deterministic integration tier runnable against PostgreSQL, and fix the runtime and conversion defects that running it exposed.

  **Why.** MJ #3257 records that the integration suite is meant to run twice per build — once per backend — and that this was never implemented. PostgreSQL therefore shipped with migration parity verified and _runtime_ parity unverified. This change makes the tier run on PostgreSQL for the first time and fixes what that surfaced: **49 of 61 deterministic bundles now pass on PostgreSQL** (measured, MJAPI live; 61/61 executed, none skipped).

  **Harness (closes the #3257 blocker list).** `testing-cli` now branches on platform instead of unconditionally building an `mssql` pool: `mj-provider.ts` gains a PostgreSQL path (dynamic import, declared as an optionalDependency so SQL-Server-only consumers never resolve `pg`) with a PG-native user-cache load, `MJConfig` gains `dbPlatform`, and `getContextUser()` resolves the same user on both backends — System by name, then the well-known System ID, then the first active Owner, with `.trim()` because `Type` is space-padded in both ledgers. `mj.config.cjs` gains `dbPlatform` and a platform-aware `dbPort` default; with `DB_PLATFORM` unset both are exactly the previous SQL Server behaviour.

  **Runtime dialect leaks.**
  - `SQLDialect` gains `AffectedRowCountSQL()`. `TaskClaimStore` was emitting `SELECT @@ROWCOUNT`, which is T-SQL only — on PostgreSQL the `@@` is consumed as a parameter marker and the bare `ROWCOUNT` folds to lowercase, so _every_ guarded write failed with `column "rowcount" does not exist` (7,168 occurrences in one tier run, now zero). SQL Server keeps `@@ROWCOUNT`; PostgreSQL uses a data-modifying CTE.
  - `MJDashboardEntityExtended` no longer denies the owner. `Validate()` is synchronous and reads `DashboardEngine`'s cache directly, so in any process using the default `task` startup mode — where engine pre-warm is deferred — an unloaded cache was indistinguishable from "you have no permission", and `mj sync push` failed on a dashboard whose `UserID` _was_ the pushing user. Ownership is now answered from the row itself, which needs no cache; a non-owner still falls through to the engine and is refused when it is cold. `Delete()`, being async, loads the engine for the non-owner case and short-circuits for the owner, so a merely _stale_ cache — a dashboard created since the last `Config()` is absent from the backing array — cannot refuse its own owner either.

    Ownership is read from the **persisted** `UserID` (`GetFieldByName('UserID').OldValue`), never the in-memory one. `UserID` is a settable field on `UpdateMJDashboardInput`, and `ResolverBase.UpdateRecord` loads the row and then applies the client's values _before_ `Save()` runs `Validate()` — so an owner check written against `this.UserID` would be satisfied by a value the caller supplied in the same request. Since this class **is** the permission gate for dashboards, that would let any user who can load one send `UpdateMJDashboard(ID: <someone else's>, UserID: <self>)` and take the record. Transferring ownership is separately gated to the owner, so a user holding `CanEdit` through a share can edit but not appropriate. `MJDashboardEntityExtended.ownership.test.ts` covers both directions, including that the engine is still consulted for the attacker case.

  **Conversion (T-SQL → PostgreSQL).** Five defects, each caught only by applying the output to a fresh database — the converter reported `0 errors` every time:
  - CASE-expression keywords were quoted as identifiers inside `CHECK` bodies (`"CASE" "WHEN" …`), so the migration would not parse. The missing keyword set was derived by intersecting 2,084 `CHECK` bodies across 67 shipped migrations against the dialect keyword list: exactly `CASE`, `WHEN`, `THEN`, `ELSE`, `END`.
  - Every `IF EXISTS (…)` batch was classified `SKIP_SQLSERVER` and silently discarded. A guarded `DROP CONSTRAINT` therefore vanished — with exit code 0 — and the paired `ADD CONSTRAINT` later in the same migration failed with "already exists". The rewrite discards the guard, so it fires **only when the guard is a catalog probe** (`sys.check_constraints` / `key_constraints` / `foreign_keys` / `default_constraints` / `objects`) — the form that exists purely because SQL Server has no `DROP CONSTRAINT IF EXISTS`. A guard on data (`IF EXISTS (SELECT 1 FROM Payment WHERE Status = 'Legacy')`) is a real condition; dropping it would make PostgreSQL drop unconditionally while SQL Server does not. Those keep falling through to the generic path, which comments out what it cannot express. This mirrors the `sys.indexes` gate the conditional-index rule already had.
  - `CREATE SCHEMA` is folded to lowercase to match its unquoted references — `convertIdentifiers` emits the schema half of `[X].[Y]` bare, so a quoted `CREATE` and a bare reference name two different schemas. **`__mj_UDT` is exempt**, because it is the one schema with a producer outside the migration set: the Database Designer creates it, and every table in it, through `UDT_SCHEMA_NAME` — quoted and case-preserved, as do `CreateSchemaDDL`, `QuoteSchema` and the schema-builder's `QuotePostgres`. Folding it would leave the runtime writing into a schema no migration made, and would orphan every UDT entity from its table in `vwSQLTablesAndEntities`, which joins `nspname = e."SchemaName"` case-sensitively. Nothing wants the folded spelling: across `migrations-pg/` there is not one unquoted `__mj_udt` reference, and all 272 other occurrences of the name are prose or JSON string content. No reconciliation DDL is emitted for any schema — a guard at that point would land in the converted output of the migration that CREATES the schema, the one file every affected database has already applied and Flyway will never re-run, so it could only ever fire on a database that does not need it.
  - T-SQL table variables became the invalid declaration `v_X TABLE;`; they now become `CREATE TEMP TABLE … ON COMMIT DROP`.
  - `DELETE alias FROM … JOIN …` passed through as T-SQL; it now becomes PostgreSQL's `DELETE … USING` (the UPDATE analogue already existed).
  - `WITH CHECK ADD CONSTRAINT` survived on non-FK constraints, and `END ELSE BEGIN` left stray tokens. A subtler one: the `DECLARE` indent capture also matched a preceding blank line, which pushed the declaration out of the `DECLARE` section and into the block body.

  **Also fixed.** `spDeleteEntityWithCoreDependencies` could not be invoked on PostgreSQL — `callRoutineSQL` always emitted `SELECT * FROM fn(...)`, which PostgreSQL rejects for a `RETURNS SETOF record` routine with no OUT parameters, so entity pruning silently died and cascaded into 22 missing CRUD routines. `callRoutineSQL` gains an optional `expectsResultSet`; SQL Server ignores it. CodeGen's PostgreSQL audit-SQL folder swap was pinned to `v5` by exact match, so on v6 it wrote into the SQL Server tree. `applyLLMPrimaryKeys` validated primary-key names case-insensitively but then used the model's spelling in the `UPDATE`, matching zero rows on PostgreSQL while reporting success — it now uses the matched column's actual name.

  **Repeatable metadata refresh.** `R__RefreshMetadata` on PostgreSQL now also clears orphaned `EntityField` rows, as the SQL Server file has always done. Without it a from-scratch PostgreSQL database ends up with metadata describing columns its own base views do not have, and every read of those views fails.

  **Two test-authoring fixes, not product changes.** The aggregates bundle passed `MAX(__mj_UpdatedAt)` unquoted and the open-app-teardown fixture called `SYSDATETIMEOFFSET()`; both are SQL-Server-only spellings and are now dialect-quoted.

  **On the `migrations-pg/v6/**`files in this PR.**`CLAUDE.md`says a feature PR ships the T-SQL migration only and that PG counterparts are regenerated by the build engineer at release time. The five files here are`mj migrate convert`output, not hand-authored, and they exist because the tier cannot run on PostgreSQL without them — that is the whole subject of the change. They need the build engineer's sign-off before merge, and should be regenerated rather than merged if the release conversion runs first. Existing`migrations-pg`output is deliberately **not** regenerated against the converter changes above: the v5 files are frozen baselines, and the`\_\_mj_UDT` exemption above means the converter's new output agrees with what they already installed.

  SQL Server is unaffected: every changed path is either PostgreSQL-only or a same-output refactor. Unit tests across the touched packages pass — SQLDialect 404, SQLConverter 1139, MJCoreEntities 597, CodeGenLib 808, TaskGraph 60, testing-cli 23 — zero failures in any of them.

- 2741d46: Correct T-SQL→PostgreSQL conversion defects that broke open-app installs.

  Parse-level: `DECLARE @x <type> = (SELECT ...)` items (and everything depending on
  them) are no longer dropped, `SET @x = ...` becomes an assignment rather than a PG
  configuration statement, BIT literals in every `INSERT ... VALUES` of a block cast to
  `TRUE`/`FALSE`, and a `SELECT TOP n` inside a DECLARE initializer converts to `LIMIT n`
  on the same line instead of reaching PostgreSQL as a syntax error.

  Identifier folding: a guarded `CREATE SCHEMA` is matched against code only, so a
  comment mentioning the phrase can no longer capture the schema name; constraint names
  are quoted consistently by one shared helper across `CREATE TABLE` inline constraints
  and `ALTER TABLE ADD`/`DROP CONSTRAINT`, so a widened CHECK actually replaces the
  narrow one instead of silently leaving both; and view alias references are quoted only
  when the alias's own definition is case-preserved (`AS <alias>`), leaving implicit
  `FROM x alias` definitions — the form MJ's baseline views use — folded on both sides.

  A guarded `CREATE SCHEMA` whose name is a migration placeholder (`${mjSchema}_Foo`) is
  emitted unquoted, lowercasing only the literal text outside the placeholder span, so it
  matches the unquoted references the identifier converter emits for the same schema. It
  was previously quoted, which created the schema case-preserved while every reference
  folded to lowercase — the same mismatch, in exactly the case the placeholder exists to
  serve.

  Verified end to end against PostgreSQL 17: an open-app migration that produced five
  hard errors before now applies cleanly with the expected rows, widened CHECK, and
  boolean values; and the real `__mj.vwEntityRelationships` / `__mj.vwEntities`
  definitions from the committed baseline still create.

- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
  - @memberjunction/sql-dialect@6.1.0-edge.3
  - @memberjunction/sqlglot-ts@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- @memberjunction/sql-dialect@6.1.0-edge.2
- @memberjunction/sqlglot-ts@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- @memberjunction/sql-dialect@6.1.0-edge.1
- @memberjunction/sqlglot-ts@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/sql-dialect@6.1.0-edge.0
- @memberjunction/sqlglot-ts@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/sql-dialect@6.0.0
- @memberjunction/sqlglot-ts@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/sql-dialect@5.51.0
- @memberjunction/sqlglot-ts@5.51.0

## 5.50.0

### Patch Changes

- ae992d2: fix(migrate-convert): stop `mj migrate convert` silently dropping statements and emitting empty PG migrations while reporting success (#3252)

  The split-and-regenerate converter could emit empty or broken `.pg.sql` migrations while printing `unhandled stmts: 0` and exiting 0. Three independent root causes are fixed at the dialect, classifier, and bake-path layers:
  - **RC1 — block-less `IF NOT EXISTS(...) CREATE INDEX ...;`** (the v5.49 FK-index shape) fell through to sqlglot, parsed as `exp.IfBlock`, and emitted a bare `;` with no gap reported. The `IF-EXISTS` envelope now captures a block-less guard's single governed statement (so `sys.indexes`/`columns`/`tables` guards translate to the same `DO $$ … pg_indexes … END IF $$` as the `BEGIN…END` form), an `exp.If`/`exp.IfBlock` guard plus an EMPTY-EMISSION postcondition report any node that renders to nothing instead of dropping it, and an inline named `DEFAULT` constraint (`CONSTRAINT [DF_x] DEFAULT (75)` — invalid PG) has its name stripped.
  - **RC2 — a hand-written trigger classified as a CodeGen object and silently dropped** (the file reported a clean `converted` with empty T-SQL). The bare `trg` alternative was removed from the CodeGen-name convention (ledger-verified safe), and an unbannered file now requires a `vw*`/`sp*`/`fn*` object before flipping into statement-mode, so a lone trigger/index can't route a hand-authored file into the drop path.
  - **RC3 — the `--bake-codegen` path applied gappy SQL to the working DB and crashed with zero artifacts.** Forward-mode baking now gates on conversion gaps before touching the working DB, the CLI halts at the first bake-mode gap with a guaranteed non-zero exit, forces a `.needs-hand` artifact for any gap, writes an artifact (never a bare error) on any failure, and rejects `--allow-gaps` together with `--bake-codegen`.

  Adds a soft statement-accounting reconciliation: the dialect self-checks `parsed == emitted + unhandled + dropped` (surfacing an `ACCOUNTING-LEAK` gap, never raising), and each conversion carries a coarse source→output reconciliation that flags substantive T-SQL producing empty output. Validated by a full-ledger sweep over all 201 v5 migrations: zero crashes, zero accounting leaks, zero bare-`;` bodies, zero reconciliation false-positives.

- f749574: fix(pg-migrations): reseed v5.45's curated metadata on PostgreSQL and stop the legacy converter dropping mj-sync record deletions (#3253)

  `V202607071019__v5.45.x__Metadata_Sync.pg.sql` shipped as a **126-byte marker** against a
  12,041-line T-SQL source, so every PostgreSQL database that migrated through v5.45 is missing
  that release's curated metadata. The blast radius is wider than the marker suggests: the v5.46
  PG baseline was dumped from a database that had itself migrated through the marker, so it
  inherited the hole — **0 of 161** v5.45-created rows are present in it, against 261/261 for
  v5.44. **Fresh installs are affected too**, not just migrate-through deployments.

  `V202607271005__v5.50.x__Reseed_v545_Metadata.pg-only.sql` heals both populations forward.
  Committed `.pg.sql` files are Flyway-checksummed and immutable, so the marker and the baseline
  are never rewritten (`DEPLOYMENT.md ("How to heal a ledger gap")` records the
  decision and the three rejected alternatives). The migration runs on every database, gapped or
  whole: 161 creates each guarded by an `IF EXISTS` primary-key check, 13 updates replayed
  unconditionally (idempotent by value), and 1 `IF EXISTS`-guarded delete.

  **20 v5.45 updates are deliberately absent.** The reseed is timestamped after v5.49's sync, so
  replaying a v5.45 update whose target row a later release re-updated full-row would _revert_
  newer state. Each drop asserts its own safety — the later sync's field set must be a superset
  of v5.45's, or generation fails. The 7,153-line migration is generated by
  `scripts/generate-v545-metadata-reseed.mjs` and reproduces byte-for-byte, so the script is what
  gets reviewed, not the SQL.

  Investigating the gap surfaced a second defect in the legacy converter — the path the release
  runbook _mandates_ for `*_Metadata_Sync.sql`. mj-sync emits a record deletion as a bare
  `EXEC [schema].[spDeleteX] @ID = '<uuid>'` with no `DECLARE` block, which fell through to the
  generic bare-`EXEC` skip and vanished into an anonymous "skipped" count while the run exited 0.
  **Not one of 196 deletions across 10 releases (v5.9 through v5.45) ever reached a committed PG
  counterpart.** v5.45 is not where this started; it is where it became visible, because that
  release's counterpart collapsed to a marker.

  Two changes fix it. `StatementClassifier` routes mj-sync's delete signature — a single
  `@ID = '<uuid literal>'` argument — to `EXEC_BLOCK`; requiring the full signature is what keeps
  CodeGen's maintenance procs (`spDeleteUnneededEntityFields`,
  `spUpdateEntityFieldRelatedEntityNameFieldMap`) skipping, since the sp-name prefix alone cannot
  discriminate them. That alone recovered only **16 of 196** — the rest come from an older mj-sync
  that wrote an entire session as one `GO`-less batch, where a delete trailing a save was swallowed
  by the preceding block, again with no `SKIPPED` trace. `ExecBlockRule.splitIntoBlocks` now starts
  a new block at a line-leading `EXEC` once the current block already holds a complete one. Result:
  **196 of 196, zero errors** — and the fix now holds regardless of how mj-sync batches its output,
  rather than only for the single-delete-per-`GO` shape that happens to be current.

  `ExecBlockRule`'s convertibility guard changes shape as a consequence. A block with no `DECLARE`
  was previously unconvertible by definition, which is precisely what dropped the deletes; it now
  converts when the block needs no variables, and still skips **visibly** when it would otherwise
  assign to variables it never declared. That second half matters: a block whose `DECLARE` the
  parser cannot read (a dotted user type, say) yields zero declared vars, and emitting its `SET`s
  anyway produces PL/pgSQL that fails at apply time with `"p_x" is not a known variable` — strictly
  worse than a skip a reader can see.

  **The converter change is additive, and that is verified rather than asserted.** Both builds were
  run over all 49 metadata syncs and every non-delete `DO $mj$` block body compared element-wise:
  byte-identical. The only difference across the corpus is 196 deletions appearing.

  `scripts/check-pg-migration-content.mjs` gains a delete-parity gate so this cannot recur silently —
  issue ask (3) asked for tooling rather than something remembered by whoever runs the release. It is
  deliberately separate from the existing content check: that one is a magnitude detector, and a sync
  with 194 saves that loses its single deletion still scores hundreds of statements on both sides.
  That is exactly how 196 deletions went unnoticed — one missing statement moves the file size by
  ~90 bytes. The 10 historical gaps are grandfathered as a ratchet, with a warning if any ever stops
  being a gap; a new entry means the converter dropped a statement.

  The reseed generator gains the assertion its update path always had. PostgreSQL's generated
  `spUpdateX` silently no-ops on a missing row (`GET DIAGNOSTICS ROW_COUNT = 0 → RETURN`), so on a
  gapped database every v5.46–v5.49 update aimed at a v5.45-created row already did nothing, without
  a trace. Creating that row now from v5.45's values would make the loss permanent and invisible.
  Zero of the 161 creates are currently affected — which is why it needed asserting rather than
  assuming, since nothing else would notice if that changed.

  Verified on a live `postgres:16` across both gapped populations (migrate-through from the v5.38
  baseline, and a fresh install from the v5.46 baseline): all 161 rows absent pre-reseed and present
  post-reseed, the superseded row retaining its **v5.49** value rather than reverting, the
  `ComponentRegistry` row deleted, and a second apply completing with zero errors and zero state
  changes. **No `mj sync push` is required** — `mj migrate` alone converges every population.

- 45d762d: Add a content gate for converted PostgreSQL migrations. `mj migrate convert` can emit an
  empty `.pg.sql` while printing `unhandled stmts: 0` and exiting `0`, and nothing caught it —
  **an empty migration applies perfectly cleanly, so the fresh-database apply that the release
  process treats as authoritative is structurally incapable of failing on it.** The parity check
  only asserts the counterpart file exists.

  This already shipped once. `V202607071019__v5.45.x__Metadata_Sync.pg.sql` is 126 bytes against
  a 12,041-line T-SQL source, so PostgreSQL deployments migrating through v5.45 silently received
  none of that release's curated metadata (#3253). The same behavior recurred three times during
  the v5.49.0 build — header-only stubs, and one file with six bare `;` where six `CREATE INDEX`
  statements belonged. It was found by hand-diffing line counts against sources.

  `scripts/check-pg-migration-content.mjs` now runs in `pg-migrations.yml` before the apply step,
  so a failure points at conversion rather than at SQL. Two design points:
  - **It counts statements, not lines.** The bare-`;` output was 23 lines carrying zero statements;
    a line-count heuristic scores that 23 and passes it. Header boilerplate is excluded, since every
    converted file has it regardless of whether content survived.
  - **The rule is "empty AND undeclared".** Some counterparts are correctly empty — the SQL Server
    migration may alter a routine PostgreSQL maintains in TypeScript (`metadataSupportObjects.ts`).
    A blunt "empty fails" rule would produce false positives and get disabled, so an intentional
    no-op declares itself with `-- PG-EMPTY-BY-DESIGN: <reason>`. The judgement stays with the
    author; the check only enforces that it was recorded.

  Five pre-existing empty counterparts are grandfathered with written reasons, because committed
  `.pg.sql` files are Flyway-checksummed and immutable — editing one breaks `mj migrate` on any
  deployment that already applied it. It is a ratchet rather than an amnesty: the v5.45 entry
  records that it is **not** correct. Investigating another entry narrowed the problem — `v5.38
Fix_AllowUpdateAPI_On_Virtual_Transition`, previously suspected as a second escape, is correctly
  empty, so confirmed shipped escapes drop from two to one.

  The detector self-tests against the real failure shapes, and that step is wired into CI too: a
  neutered comparison and a broken declaration-token regex were both verified to fail it. Without
  it a broken detector would pass everything silently.

  This compensates for the converter defect rather than fixing it (#3252, #3254) — `mj migrate
convert` still writes empty files while reporting success. The `/pg-migrate-experimental` runbook
  and `DEPLOYMENT.md` Step 8 gain the same content check plus a recipe for recovering counterparts
  that feature PRs authored and later deleted by policy.

- aa491dc: Fix 25 tables of drift in the SS→PG boolean-column catalog, and close the hole that hid it.

  `CORE_METADATA_BOOLEAN_COLUMNS` tells the converter which baseline-table columns are PG `BOOLEAN`
  so SQL Server `BIT` literals (`0`/`1`) get rewritten to `FALSE`/`TRUE`. When an entry is missing,
  the literal passes through unchanged and the migration fails **at apply time** with
  `column "X" is of type boolean but expression is of type integer` — never at conversion time.

  The catalog had drifted from the v5.46 baseline by **25 tables**: 21 absent entirely
  (`RemoteOperation`, `RecordProcess`, `ProcessRun`, `AISkillPermission`, `SignatureProvider`,
  `ExternalDataSourceType`, `ViewType`, …) plus missing columns on `AIAgent`
  (`AllowMemoryWrite`, `SupportsPlanMode`, `RequirePlanMode`), `AIAgentRun` (`PlanMode`),
  `ScheduledJob` (`RunImmediatelyIfNeverRun`) and `IntegrationObject` (`SupportsCreate`,
  `SupportsUpdate`, `SupportsDelete`, `ContentHashApplicable`).

  The root cause was in the file's own regeneration recipe: it matched the type name as `/BOOLEAN/`,
  uppercase-only. pg_dump-style baselines spell it lowercase, so re-running the recipe produced an
  **empty** result and the catalog silently stopped tracking the schema. The recipe is now
  case-insensitive and documents why.

  A new test re-derives the catalog from the newest `B*__Baseline.pg.sql` and fails on any gap, so
  this cannot drift silently again. The change is purely additive — no existing entry was removed.

  Found while converting a connector migration that set `IntegrationObject.SupportsCreate`:
  `SupportsWrite` in the same `UPDATE` converted correctly while `SupportsCreate` did not.

- Updated dependencies [ae992d2]
  - @memberjunction/sqlglot-ts@5.50.0
  - @memberjunction/sql-dialect@5.50.0

## 5.49.0

### Minor Changes

- 7d6e8fb: Large-schema CodeGen fix (PostgreSQL): filter system namespaces (`pg_catalog`, `information_schema`, `pg_toast*`, `pg_temp*`) in the four catalog-introspection views (`vwForeignKeys`, `vwTablePrimaryKeys`, `vwTableUniqueKeys`, `vwSQLTablesAndEntities`). They previously scanned the entire cluster catalog with no namespace filter, so `vwSQLColumnsAndEntityFields` paid per-column introspection for every system relation — a cost that grows as CodeGen inflates the catalog mid-run. MJ entities can never live in system namespaces, so no legitimate row is dropped.

  The fix is applied in BOTH channels so it survives a PG baseline regeneration: the migration patches the deployed views, and `@memberjunction/sql-converter`'s `CatalogViewRule` (the generator that emits these views when a PG baseline is cut) now emits the same filter — previously only the migration carried it, so the next regenerated baseline would have silently reverted the fix.

### Patch Changes

- c5e4b9e: Agent conversation compaction: durable cross-turn summaries stored on the conversation (Sequence + SummaryPromptRunID, budget knobs on AIAgentType/AIAgent, Compaction run steps), conversation-history retrieval tools (getMessageBySequence, getMessagesByRange, searchConversation, summarizeRange), edit handling with OriginalMessageChanged flagging and a wired chat edit affordance, plus hardening fixes: failed message expansions now surface a reason to the model (breaks an unbounded retry loop), json5 ESM import fix restores the local JSON-repair tier, and SQLConverter no longer truncates PG column comments at escaped apostrophes.
  - @memberjunction/sql-dialect@5.49.0
  - @memberjunction/sqlglot-ts@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/sql-dialect@5.48.0
- @memberjunction/sqlglot-ts@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [073842c]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
  - @memberjunction/sqlglot-ts@5.47.0
  - @memberjunction/sql-dialect@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/sql-dialect@5.46.0
- @memberjunction/sqlglot-ts@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/sql-dialect@5.45.1
- @memberjunction/sqlglot-ts@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/sql-dialect@5.45.0
- @memberjunction/sqlglot-ts@5.45.0

## 5.44.0

### Patch Changes

- @memberjunction/sql-dialect@5.44.0
- @memberjunction/sqlglot-ts@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [b98366b]
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/sqlglot-ts@5.43.0

## 5.42.0

### Patch Changes

- 2f225e4: CodeGen + SS→PG converter type-correctness on PostgreSQL:
  - **codegen-lib / core / actions-base**: core + codegen type correctness on PostgreSQL, plus a
    PG-only migration repairing TypeScript that the SS→PG baseline conversion corrupted in
    GeneratedCode rows. _(migration → minor)_
  - **sql-converter**: never quote identifiers inside string literals during SS→PG conversion. _(code → patch)_

- 8f7260b: Add inline CodeGen baking for PostgreSQL migrations (`mj migrate convert --bake-codegen` and `mj migrate rebake`) plus a one-time PG CodeGen cutover migration and a repeatable `EntityField.AllowsNull` self-heal, enabling codegen-free PostgreSQL deploys (`mj migrate` + `mj sync push`, no `mj codegen`).
- eea5b15: Split-and-regenerate PostgreSQL migration pipeline: regenerate the machine-generated bulk of each migration and transpile only hand-authored DDL via AST-based SQLGlot dialect transforms, replacing the brittle regex-based pg-migrate path. Adds statement-level classification for unbannered baselines and end-to-end AST transforms covering the remaining DDL edge cases.
- Updated dependencies [8f7260b]
- Updated dependencies [eea5b15]
  - @memberjunction/sqlglot-ts@5.42.0
  - @memberjunction/sql-dialect@5.42.0

## 5.41.0

### Patch Changes

- @memberjunction/sql-dialect@5.41.0
- @memberjunction/sqlglot-ts@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/sql-dialect@5.40.2
- @memberjunction/sqlglot-ts@5.40.2

## 5.40.1

### Patch Changes

- @memberjunction/sql-dialect@5.40.1
- @memberjunction/sqlglot-ts@5.40.1

## 5.40.0

### Patch Changes

- 9233802: Convert and validate the consolidated baseline in the PostgreSQL migration pipeline. GrantRule now skips `GRANT CONNECT` (no PG equivalent) and ProcedureToFunctionRule skips CRUD sprocs whose `RETURNS SETOF` view is a deprecated/orphaned entity view — both emit `-- SKIPPED (INTENTIONAL)` markers instead of apply-failing SQL. Fix the MJCLI baseline roundtrip's PG conversion (it called nonexistent `--input/--output` flags) and correct the migrate-convert baseline JSDoc.
  - @memberjunction/sql-dialect@5.40.0
  - @memberjunction/sqlglot-ts@5.40.0

## 5.39.0

### Patch Changes

- @memberjunction/sql-dialect@5.39.0
- @memberjunction/sqlglot-ts@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [c0b40c0]
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/sqlglot-ts@5.38.0

## 5.37.0

### Patch Changes

- @memberjunction/sql-dialect@5.37.0
- @memberjunction/sqlglot-ts@5.37.0

## 5.36.0

### Patch Changes

- @memberjunction/sql-dialect@5.36.0
- @memberjunction/sqlglot-ts@5.36.0

## 5.35.0

### Patch Changes

- @memberjunction/sql-dialect@5.35.0
- @memberjunction/sqlglot-ts@5.35.0

## 5.34.1

### Patch Changes

- @memberjunction/sql-dialect@5.34.1
- @memberjunction/sqlglot-ts@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/sqlglot-ts@5.34.0

## 5.33.0

### Minor Changes

- 5cc5326: PostgreSQL end-to-end support — first MJ release where a fresh PG database can be migrated, codegen'd against, signed into, and synced from `mj sync push` without manual intervention. Plus a structural cleanup pass over how the stack handles the database-platform vocabulary and dialect-aware SQL.

  ### PG fresh-install path
  - **`@memberjunction/postgresql-dataprovider`** — replaces the `Nested transactions are not yet supported` throw with full SAVEPOINT-based nesting (mirrors SQL Server's depth/savepoint model). Adds the missing `ValidateDeleteResult` override that the Phase-2 Save/Delete refactor introduced for SS but skipped for PG, so `BaseEntity.Delete()` correctly recognizes successful deletes on PG. RDS-compatible startup wrapper (no `pg_catalog` writes, rejected by managed PG). Per-connection transaction mutex prevents interleaved BEGIN on shared connections during `mj sync` fan-out.
  - **`@memberjunction/sql-converter`** — new `ConditionalDDLRule` handlers for SS-only patterns that previously survived into PG output untranslated: `IF NOT EXISTS (sys.schemas …) EXEC('CREATE SCHEMA [X]')` → `CREATE SCHEMA IF NOT EXISTS "X"`, and `sp_addextendedproperty` schema descriptions → `COMMENT ON SCHEMA "X" IS '...'`. Function-output now emits a `DROP FUNCTION IF EXISTS` guard before recreate so re-runs don't trip "function … is not unique." `ADD COLUMN IF NOT EXISTS` for idempotent column-add migrations. `bit`-parameter body coercion + tagged dollar-quoting on `DO` blocks containing nested `$$`.
  - **`@memberjunction/codegen-lib`** — PG `CodeGenProvider` emits `spCreate*` / `spUpdate*` / `spDelete*` matching the SS-ported baseline (was `fn_create_<snake>`). `pgDialect.ParameterRef` produces `p_<flat lowercase>` matching baseline + runtime `buildCRUDParams`. Without these, every `Save()` against PG failed with `function does not exist`. Pre-pass in `spUpdateExistingEntityFieldsFromSchema` reseats stale negative `Sequence` values from prior interrupted runs at the tail of each entity's positive range, eliminating `UQ_EntityField_EntityID_Sequence` collisions on re-runs. PG-output statement termination — `;` after `INSERT`, `ALTER`, etc. so generated `CodeGen_Run_*.pg.sql` replays cleanly.
  - **`@memberjunction/cli`** (`mj migrate`) — fresh-PG-install blockers: now reads `DB_PLATFORM` from env to select dialect (was config-only); auto-defaults `dbPort` to 5432/1433 based on inferred platform; defaults `BaselineVersion` to `'1'` (Skyway sentinel meaning "auto-select highest-versioned `B__` baseline file"). Without these, `mj migrate` against a PG `.env` silently constructed a `SqlServerProvider`.

  ### Single source of truth for database-platform vocabulary

  Addresses code-review feedback that the stack had three parallel definitions of the same concept and a normalizer in the middle "translating" between them.
  - **`@memberjunction/global`** — new canonical `DatabasePlatform` type (`'sqlserver' | 'postgresql'`) and `resolveDbPlatformFromEnv()` helper that reads from `DB_PLATFORM`. STRICT — only the canonical pair is recognized; legacy aliases (`mssql`, `postgres`, `pg`) are no longer honored, and unrecognized non-empty values **throw** rather than silently falling back to `'sqlserver'`. The earlier dev-only `DB_TYPE` env var is no longer consulted.
  - **`@memberjunction/core`** and **`@memberjunction/sql-dialect`** — both packages re-export `DatabasePlatform` from global instead of defining their own copies.
  - **`@memberjunction/codegen-lib`** — config schema drops `dbType` entirely. `dbPlatform` is the only field. The `dbType()` exported helper is renamed to `dbPlatform()`. `normalizeDbPlatformAndType()` and its tests are deleted.
  - **`@memberjunction/cli`** and **`@memberjunction/server`** — drop their local `resolveDbPlatformFromEnv` copies in favor of the global helper. MJServer's `getDbType()` is now a 1-line wrapper.

  ### SQLDialect as the single source of truth for SQL type ↔ category mapping

  Replaces 5+ hand-coded SQL type-name lists scattered across the codebase ("when you see this pattern repeat, alarm bells").
  - **`@memberjunction/sql-dialect`** — each dialect now exposes 11 typed getters listing the SQL type names IT uses for each conceptual category: `BooleanTypeNames`, `StringTypeNames`, `DateTypeNames`, `IntegerTypeNames`, `FloatTypeNames`, `UuidTypeNames`, `BinaryTypeNames`, `JsonTypeNames`, `CurrencyTypeNames`, `IntervalTypeNames`, `NetworkTypeNames`. New `typeClassification.ts` module unions both dialects into cross-platform predicates (`IsBooleanSQLType`, `IsStringSQLType`, …, plus `IsNumericSQLType` aggregate). New `LowerCase(expr)` method on the base dialect (default `LOWER(${expr})`, ANSI-portable) replaces hardcoded `LOWER(...)` strings in callers. New `BooleanParameterType()` returns `'bit'` on SS, `'boolean'` on PG — used by codegen to emit dialect-correct tolerant-SP `_Clear` parameter declarations. Adding a future dialect = implementing the getters; no other site changes.
  - **`@memberjunction/core`** — `DatabaseProviderBase` gains a `Dialect: SQLDialect` getter, lazily resolved from `PlatformKey`. Server-side code can now write `provider.Dialect.BooleanLiteral(true)` etc. without independently importing `GetDialect`. `util.ts` `TypeScriptTypeFromSQLType` and `FormatValueInternal` rewritten over the predicates — ~70 lines of hardcoded switches collapse to ~25 lines of dispatches. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/codegen-lib`** — `getTypeGraphQLFieldString` 50-line switch replaced with predicate dispatch. `createNewUser.ts` boolean filter that previously avoided dialect-specific SQL via client-side `.filter()` post-pass now uses `dialect.BooleanLiteral(true)` and filters server-side.
  - **`@memberjunction/metadata-sync`** — `sync-engine.ts` lookup-filter type detection uses `IsUuidSQLType` / `IsDateSQLType` instead of a hand-maintained `!== 'uuid' && !== 'datetime' && …` chain. `LOWER()` wrapping goes through `dialect.LowerCase()`. `PushService.ts:isTextLikeColumn` is now a one-liner over `IsStringSQLType`. New dep on `@memberjunction/sql-dialect`.
  - **`@memberjunction/server`** — `auth/newUsers.ts` and `resolvers/IntegrationDiscoveryResolver.ts` boolean filters that previously loaded all rows + filtered client-side now run server-side via `provider.Dialect.BooleanLiteral(true)`.
  - **`@memberjunction/core-entities-server`** — `MJApplicationEntityServer.server.ts` IsActive filter on Users moved server-side via `provider.Dialect.BooleanLiteral(true)`. `MJTemplateContentEntityServer.server.ts` AI enrichment now wrapped in a SAVEPOINT so failures don't poison the outer Save tx (PG's whole-tx-aborts-on-stmt-error policy made this fatal where SS treated it as a per-stmt skip).

  ### Cross-dialect runtime fixes
  - **`@memberjunction/sql-dialect`** — `pgDialect.ParameterRef` flat-lowercase contract; PG type → GraphQL `String` mapping for `character`, `varchar`, `citext`. `sqlDialect.ts` runtime SQL emission: `INTEGER`, `DOUBLE`, `PRECISION`, `BYTEA`, `OID`, `REGCLASS`, `REGPROC`, `NAME` added to `autoQuoteIdentifiers` keyword set so casts in hand-written SQL (`CAST(x AS INTEGER)`) stop being quoted as user-defined types. New `coerceBooleanLiteralsInSQL` pass rewrites SS bit literals (`Bool = 1` / `= 0` / `!= 1` / `<> 0`) to `TRUE`/`FALSE` for fields whose `TSType` is Boolean — fixes `operator does not exist: boolean = integer` for `ExtraFilter` clauses across engines, agents, and dashboards.
  - **`@memberjunction/codegen-lib`** — `applyPermissions` inner catch was binding `e` and shadowing the outer `EntityInfo` loop variable, producing `Error executing permissions file ... for entity undefined` log lines. Renamed to `sqlError` with `instanceof Error` typed message extraction.
  - **`@memberjunction/metadata-sync`** — `mj sync push` tolerates UUID case mismatches (PG returns lowercase, SS returns uppercase) on lookup resolution. `@file:` JSON references serialize to `jsonb` correctly on PG (was double-stringifying via the SS path).
  - **`@memberjunction/core`** (`baseEntity.ts`) — string default values now strip PG's typed-literal wrapper (`'Single'::character varying` → `Single`) before assignment so `MaxLength` validation doesn't fail on the wrapper length.
  - **`@memberjunction/core`** (`entityInfo.ts`) — multi-`IsNameField` resolution rule: when more than one field is marked, prefer the one literally named `Name`. Without this rule the pick depended on insertion order (PG returns DisplayName first, SS returns Name first), producing wrong codegen view aliases on PG.

  ### Breaking changes (for direct config consumers)
  - Any user `mj.config.cjs` with `dbType: 'mssql'` or `dbType: 'postgresql'` must rename to `dbPlatform: 'sqlserver'` or `dbPlatform: 'postgresql'`. The `dbType` field is removed.
  - Any user `.env` with `DB_TYPE=...` must rename it to `DB_PLATFORM=...`. The legacy `DB_TYPE` env var is no longer consulted at all (no fallback). `DB_PLATFORM` accepts only `sqlserver` or `postgresql` (case-insensitive); legacy aliases (`mssql`, `postgres`, `pg`) and any other non-empty value throw a clear "Invalid DB_PLATFORM value" error at startup rather than silently routing the wrong provider.
  - Both `dbType`/`DB_TYPE` were dev-only additions during PG support development (Feb 2026, first appeared in v5.30.0). They were never documented as customer-facing and never exposed a stable contract.

  ### Validation
  - 2,536 unit tests passing across the 8 affected packages (`@memberjunction/global` 381, `@memberjunction/core` 1099, `@memberjunction/sql-dialect` 213, `@memberjunction/codegen-lib` 435, `@memberjunction/metadata-sync` 220, `@memberjunction/server` 188), 0 failed.
  - Fresh-DB PostgreSQL replay clean: `DROP SCHEMA __mj CASCADE` → `mj migrate` applies 127/127 migrations, produces 316 `spCreate*` + 319 `spUpdate*` functions, with 0 `EntityField` rows in the staging-band Sequence range.

### Patch Changes

- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7add405]
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/sqlglot-ts@5.33.0

## 5.32.0

### Patch Changes

- @memberjunction/sql-dialect@5.32.0
- @memberjunction/sqlglot-ts@5.32.0

## 5.31.0

### Minor Changes

- 3c5176f: Bring MJ to a state where it runs end-to-end on PostgreSQL — including managed PG services (RDS, Aurora, Cloud SQL, Azure) — on a developer machine and in self-hosted environments.

  **Runtime (`@memberjunction/postgresql-dataprovider`):** new `autoQuoteIdentifiers` tokenizer in `ExecuteSQL` auto-quotes mixed-case identifiers in raw SQL (PascalCase columns, `vw*` views) so hand-written queries from MJ resolvers, engines, and dashboards work on PG without per-call quoting. Conservative — only quotes PascalCase or lowercase-first identifiers preceded by `.` (object refs). 30 new tokenizer tests covering keywords, dollar-quoted blocks, positional `$N` params, string literals, `[bracketed]` SQL Server identifiers, and the regression cases from Memory Manager and ConversationEngine flows.

  **Converter (`@memberjunction/sql-converter`):** `quoteAsAliases` regex made case-insensitive on the `AS` keyword (caught the `vwEntityPermissions.RoleName` alias case-fold bug). `SequenceDeduplicator` now auto-detects and fixes EntityField sequence collisions as a post-conversion step. Heavy regression tests gated behind `process.env.CI === 'true'` (with `CI_HEAVY_REGRESSION=true` opt-out for nightly) — pg-migrations.yml workflow already does the equivalent gate at the workflow level.

  **CodeGen (`@memberjunction/codegen-lib`):** CodeGen audit SQL output now routes to `migrations-pg/v5/` when `dbPlatform=postgresql` (was always going to `migrations/v5/`).

  **CLI (`@memberjunction/cli`):** consumes published Skyway 0.6.0 multi-dialect packages (`skyway-core`, `skyway-sqlserver`, `skyway-postgres`).

  **Managed-PG support:** historical PG migrations rewritten to drop the `pg_cast` UPDATE that required superuser, with INSERT VALUES tuples / WHERE-comparisons / CHECK constraints rewritten to use BOOLEAN literals (`TRUE`/`FALSE`) directly. 50 files touched in the companion `pg-migration-files` PR; 10,967 INSERT tuples + 3,510 comparisons + 9 CHECK constraints fixed.

  The actual PG migration content — v5.0 baseline + every V\*.pg.sql for v5.0–v5.30 — ships in the companion `pg-migration-files` PR. The two PRs merge together.

  See `migrations-pg/TESTING_GUIDE.md` for the verification strategy used during this PR's development (per-migration audit, schema dump diff, snapshot scripts, autoQuoter coverage).

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
- Updated dependencies [9457655]
  - @memberjunction/sql-dialect@5.31.0
  - @memberjunction/sqlglot-ts@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/sql-dialect@5.30.1
- @memberjunction/sqlglot-ts@5.30.1

## 5.30.0

### Patch Changes

- @memberjunction/sql-dialect@5.30.0
- @memberjunction/sqlglot-ts@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/sqlglot-ts@5.29.0

## 5.28.0

### Patch Changes

- @memberjunction/sql-dialect@5.28.0
- @memberjunction/sqlglot-ts@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/sql-dialect@5.27.1
- @memberjunction/sqlglot-ts@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/sql-dialect@5.27.0
- @memberjunction/sqlglot-ts@5.27.0

## 5.26.0

### Patch Changes

- @memberjunction/sql-dialect@5.26.0
- @memberjunction/sqlglot-ts@5.26.0

## 5.25.0

### Patch Changes

- @memberjunction/sql-dialect@5.25.0
- @memberjunction/sqlglot-ts@5.25.0

## 5.24.0

### Patch Changes

- @memberjunction/sql-dialect@5.24.0
- @memberjunction/sqlglot-ts@5.24.0

## 5.23.0

### Patch Changes

- @memberjunction/sql-dialect@5.23.0
- @memberjunction/sqlglot-ts@5.23.0

## 5.22.0

### Patch Changes

- @memberjunction/sql-dialect@5.22.0
- @memberjunction/sqlglot-ts@5.22.0

## 5.21.0

### Patch Changes

- @memberjunction/sql-dialect@5.21.0
- @memberjunction/sqlglot-ts@5.21.0

## 5.20.0

### Patch Changes

- @memberjunction/sql-dialect@5.20.0
- @memberjunction/sqlglot-ts@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/sql-dialect@5.19.0
- @memberjunction/sqlglot-ts@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/sql-dialect@5.18.0
- @memberjunction/sqlglot-ts@5.18.0

## 5.17.0

### Patch Changes

- @memberjunction/sql-dialect@5.17.0
- @memberjunction/sqlglot-ts@5.17.0

## 5.16.0

### Patch Changes

- @memberjunction/sql-dialect@5.16.0
- @memberjunction/sqlglot-ts@5.16.0

## 5.15.0

### Patch Changes

- @memberjunction/sql-dialect@5.15.0
- @memberjunction/sqlglot-ts@5.15.0

## 5.14.0

### Patch Changes

- @memberjunction/sql-dialect@5.14.0
- @memberjunction/sqlglot-ts@5.14.0

## 5.13.0

### Patch Changes

- @memberjunction/sql-dialect@5.13.0
- @memberjunction/sqlglot-ts@5.13.0

## 5.12.0

### Patch Changes

- @memberjunction/sql-dialect@5.12.0
- @memberjunction/sqlglot-ts@5.12.0

## 5.11.0

### Minor Changes

- a4c3c81: migration/metadata

### Patch Changes

- @memberjunction/sql-dialect@5.11.0
- @memberjunction/sqlglot-ts@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/sql-dialect@5.10.1
- @memberjunction/sqlglot-ts@5.10.1

## 5.10.0

### Patch Changes

- @memberjunction/sql-dialect@5.10.0
- @memberjunction/sqlglot-ts@5.10.0

## 5.9.0

### Patch Changes

- @memberjunction/sql-dialect@5.9.0
- @memberjunction/sqlglot-ts@5.9.0

## 5.8.0

### Patch Changes

- @memberjunction/sql-dialect@5.8.0
- @memberjunction/sqlglot-ts@5.8.0

## 5.7.0

### Patch Changes

- @memberjunction/sql-dialect@5.7.0
- @memberjunction/sqlglot-ts@5.7.0

## 5.6.0

### Patch Changes

- @memberjunction/sql-dialect@5.6.0
- @memberjunction/sqlglot-ts@5.6.0

## 5.5.0

### Minor Changes

- ee9f788: migrations - postgres sql support!

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/sql-dialect@5.5.0
  - @memberjunction/sqlglot-ts@5.5.0
