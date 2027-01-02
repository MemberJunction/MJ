# @memberjunction/sqlglot-ts

## 6.3.0-edge.9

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

## 6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- 29f8bf2: Resolve catalog-guard schema names in `mj_postgres.py` via PostgreSQL's `to_regnamespace()` and DDL-aligned `to_regclass()` quoting across all six guard sites (`sys.columns`, `sys.indexes`, `sys.objects`, `sys.tables`, routine DCL, and table/view DCL) so unquoted macro-composed schemas (such as `${mjSchema}_BizAppsCommon`) fold to lowercase consistently with DDL while literal mixed-case schemas (such as `[__mj_UDT]`) remain double-quoted and case-preserved (#7670).

## 6.3.0-edge.5

### Patch Changes

- 08957e1: Protect `${mjSchema}` (exact and composed sibling-app schema qualifiers such as `${mjSchema}_BizAppsCommon`) with an AST-safe sentinel inside `mj_postgres.py` alongside `${flyway:defaultSchema}`, keeping composed column and table names double-quoted (`"__mj_CreatedAt"`), restoring sentinels before gap-snippet truncation, adding symmetrical sentinel safety-net replacement in `MigrationConverter` and `IncrementalBaker`, and updating `CastBooleanInsertValues` to tolerate double-quoted schema qualifiers and skip SQL comments containing apostrophes (#7618).

## 6.3.0-edge.4

### Minor Changes

- 8d49a6c: Hardens Chief of Staff Work Surfaces and Observed Work Activity across migrations, server entity guards, background sync/attention passes, and Explorer UI (F7–F13 + Sponsor Rulings R1–R4):
  - **F7 & F8:** Adds forward migrations `V202612061100` and `V202612061105` (SQL Server + PostgreSQL) to seed owner-only RLS filters and lock down `EntityPermission` rows inline on `MJ: Work Activities`, `MJ: User Work Surface Preferences`, and `MJ: Work Surface Types`, revoke `PUBLIC`, `cdp_Developer`, and `cdp_Integration` `SELECT` on `vwWorkActivities` and `vwUserWorkSurfacePreferences`, revoke `PUBLIC` EXECUTE and align routine EXECUTE privileges on generated work-surface sprocs/functions, disable `TrackRecordChanges` and server caching on both user-scoped tables (in migration + metadata), and clean up pre-existing `RecordChange` rows. Also extends `mj_postgres.py` to emit `ON ROUTINE` and unquoted `PUBLIC` for `GRANT`/`REVOKE EXECUTE`, and adds cross-DB integration bundle `work-surfaces-security` (`IT229`) proving API isolation, raw-SQL DB roles, Remote Operations, and zero `RecordChange` rows on both SQL Server and PostgreSQL.
  - **F9:** Scopes work-surface OAuth account lookups, preference loads, dedupe checks, and pending activity reads to `ownerUser`, documents the narrow `System`-only boundaries, and rejects cross-user reads/writes fail-closed with exact machine-readable error codes.
  - **F10 (R4):** Exposes server Remote Operations (`WorkSurface.DisconnectPreference` and `WorkSurface.DisconnectConnectedAccount`) wired from confirmation-gated Explorer UI controls to atomically purge covered `MJ: Work Activities` rows inside entity transactions while keeping Home Thread notes by default (opt-in `DeleteHomeThreadNotes` restricted to owning user or `System`); retroactively purges rows when toggling direct messages off, deselecting channels, or adding exclusions; re-reads live preference snapshots during sync and attention passes and removes orphan notes on concurrent purge.
  - **F11:** Excludes Microsoft Graph `confidential` and `personal` items (and Google Calendar `confidential` events) by default alongside `private`, adds an R2 raw-body echo guard on injected summarizers, keeps proactive auto-dispatch hard-off by default (`PROACTIVE_AUTO_MODE_GATED_OFF`), and documents sensitivity label coverage and polling delivery mode in `guides/CHIEF_OF_STAFF_GUIDE.md`.
  - **F12 & F13 (R1/R3):** Adds `AdminOptedInByUserID`, `AdminOptedInAt`, and `UserOptedOutAt` columns on `UserWorkSurfacePreference`, seeds the `Work Surface Admin Opt-In` `AuditLogType`, and exposes the `WorkSurface.AdminSetOptIn` Remote Operation (acting user taken strictly from `contextUser`) so enterprise admins (`Owner`) may opt users into Work Surfaces while: (1) showing a visible WHO & WHEN notice on Explorer "What Is Followed", (2) enforcing permanent sticky user opt-out (`ERR_USER_OPTED_OUT_STICKY`, surviving row deletion via `ERR_PREFERENCE_DELETE_DENIED` / `ERR_USER_OPTED_OUT_STICKY_DELETE`, and never stamped by system-initiated disconnects), (3) writing a durable `MJ: Audit Logs` entry fail-closed inside a transaction on every admin opt-in, (4) keeping `MJ: Work Activities` and another person's `MJ: User Work Surface Preferences` row strictly owner-only with zero admin direct read access, (5) keeping direct messages strictly owner-opt-in and preventing admins from pre-selecting channels on create (`ERR_ADMIN_CANNOT_PRESELECT_CHANNELS`), weakening owner exclusions, or widening existing channel lists, (6) enforcing per-surface org-admin daily cost cap ceilings and per-user daily budgets, (7) validating `SelectedChannelsJSON` (refusing DM IDs) and `ExclusionsJSON` fail-closed, and (8) sanitizing/trimming upstream errors and user IDs from job failure summaries.

- dbba158: Defensive hardening and follow-up fixes (P4, P6, and validator/connected-account follow-ups):
  - **P6:** Replaces process-wide in-flight field suggestion trackers in `ConversationAndCommentDrivers` with request-scoped `AsyncLocalStorage` contexts bound to the exact authorized entity IS-A chain (`RunWithSuggestionAcceptInFlight`, `RunWithSuggestionDispositionInFlight`, `RunWithSuggestionUndoInFlight`, `RunWithSuggestionSupersedeInFlight`), and enforces trusted auto-apply scope evaluation in `MJFieldSuggestionEntityServer.validateOutcomeTransition` whenever an agent is executing (including under `SystemUser`).
  - **P4:** Adds forward migration `V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants` (SQL Server + deterministic PostgreSQL counterpart) aligning base-table, base-view, and CRUD routine privileges for `PUBLIC`, `cdp_UI`, `cdp_Developer`, and `cdp_Integration` across `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only/system-only tables with entity metadata `EntityPermission` definitions; updates `@memberjunction/sql-converter` so standalone hand-authored `REVOKE`/`GRANT` migrations transpile cleanly without being dropped as empty markers; adds cross-DB integration check `work-surfaces-security.WS4` (`CheckSensitiveEntityDatabasePrivileges`).
  - **Binary CHECK-constraint validator generation (`ValidateDataLengthMatchesBytes`):** Adds AST pass `RewriteBinaryLengthAccess` in `@memberjunction/codegen-lib` (plus prompt guidance and automatic `TryBase64ToBytes` header import) so generated validators for `varbinary`/`BYTEA` fields check decoded byte length rather than base64 character length on both client and server; updates `MJNotetakerRecordingShardEntity.ValidateDataLengthMatchesBytes` and removes the redundant server-only override.
  - **Transactional connected-account disconnect:** Routes `MJUserConnectedAccountEntityServer.Save()` (disconnect/revoke) and `.Delete()` through the canonical `DisconnectUserConnectedAccounts` pipeline inside `RunInEntityTransaction` so upstream revocation executes before the transaction and token/binding/work-surface purging plus final persistence commit or roll back atomically.

- 0cea10e: Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
  - Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
  - Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
  - Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
- 9635f4d: `mj migrate convert --split` converts `sp_updateextendedproperty` to `COMMENT ON`, like `sp_addextendedproperty`. Before, a migration that only updated descriptions became an empty "no DDL to translate" marker, and the updates in any other migration were reported as unhandled.

## 6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 488d789: PostgreSQL converter fixes. Legacy path: one boolean-column registry per run (latest baseline plus each converted file), so a view over a table an earlier migration created compares with `TRUE` (#5016); `HASHBYTES` and `CONVERT(VARCHAR, <binary>, 1|2)` become sha256/sha512/md5 and hex text (#6538); unique indexes and constraints get `NULLS NOT DISTINCT` (#5194). Split path: `DATEDIFF(day)` as date subtraction, mixed-case user functions keep their name, a self-aliased `UPDATE … FROM … LEFT JOIN` becomes a ctid self-join, the same HASHBYTES / unique-index fixes, `DROP COLUMN` drops dependent views first, and MJ's catalog views use their hand-written PG text (#6348, #6538, #3345). Bake: the working DB's boolean columns are re-read after each migration; `mj migrate rebake --file … [--capture-only]` keeps a baked file's hand region and replaces only its CodeGen section, a full `rebake` is a dry run without `--write`, and a capture failure after the apply names the resume command. `convert` skips migrations older than the oldest baseline.
- 736858d: `mj migrate convert --split` / `--bake-codegen`: Open App CodeGen metadata written against `${mjSchema}` (EntityField / Entity / ApplicationEntity UPDATEs, EntitySetting and GeneratedCode INSERTs) is recovered from the CodeGen block; a `vw…` view in a feature migration with no CodeGen banner and no CodeGen routines is treated as hand-written and transpiled; metadata DML dropped in statement mode outside an mj-sync log is a named `METADATA-DML-DROPPED` gap; CodeGen's core refresh calls (`spUpdateExistingEntitiesFromSchema` and siblings) convert to PostgreSQL calls, with `@IncludedSchemaNames` turned into an apply-time excluded list and `@EntityIDs` passed to the two that take it; each `sp_refreshview` is a named, non-blocking warning on both paths; and the bake runs the PostgreSQL field sync between apply and capture, baking `DefaultValue` changes into the file (#5550, #5551, #5919, #5649, #5650).
- 9f70e4f: PostgreSQL conversion: `DROP INDEX name ON table` (bare or behind an `IF EXISTS (… sys.indexes …)` guard) becomes `DROP INDEX IF EXISTS schema."name"` on both converter paths (#5955); `WITH c AS (…) DELETE FROM c` over one table becomes a `ctid` delete on that table, and any other CTE-targeted delete is a counted gap (#3166). `mj migrate convert` renumbers EntityField Sequence collisions only in the files the run wrote, never in committed `.pg.sql` files (#3166).

## 6.3.0-edge.1

### Patch Changes

- e288291: PostgreSQL conversion fixes for Open App migrations (issue #5364).
  - sql-converter (`mj migrate convert`): T-SQL built-ins are no longer emitted as quoted identifiers (`"UPPER"(x)`, `"LEN"(x)`); `OBJECT_ID('s.T')` becomes `to_regclass('s."T"')` and `parent_object_id` becomes `conrelid` in constraint guards; `LIKE` patterns with character classes become `~` / `!~` regexes instead of CHECKs that accept every value; `IF COL_LENGTH(...) IS [NOT] NULL` column guards are translated and placed with the DDL, ahead of the backfill and CHECK that use the column; mid-batch `DECLARE @X = (SELECT ...)` variables are inlined where they are used; `Length=` / `Precision=` in CodeGen `UPDATE EntityField` blocks are quoted; CodeGen hierarchy inline TVFs convert with typed result columns and keep `+ 1` as arithmetic; CodeGen CRUD procedures and `__mj_UpdatedAt` triggers in an Open App schema convert instead of being skipped; `CREATE OR ALTER` routines are classified by kind, and hand-written Open App triggers, procedures and functions are commented out whole under a counted `NEEDS HAND AUTHORING` gap instead of passing through as live T-SQL. An `__mj_<App>.` schema qualifier is no longer quoted as if it were an `__mj_` column.
  - sqlglot-ts: `TINYINT` maps to `SMALLINT` (it was emitted as `UTINYINT`).
  - cli: `migrate convert --bake-codegen` and `migrate rebake` bake a baseline's CodeGen only for entities in the target `--schema`, not every schema in the working database.

## 6.3.0-edge.0

### Patch Changes

- 9cd37bd: Installer: run child processes without building shell command strings. `Run` spawns through `cross-spawn` instead of `shell: true` on Windows, and port and process-tree cleanup pass arguments to `taskkill`, `netstat` and `lsof` as arrays and parse their output in code. SQLGlotTS writes its BIT-column registry into a private `mkdtemp` directory. CodeGen's `WriteFileIfChanged` reads the target directly instead of checking that it exists first.

## 6.2.0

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

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

## 6.2.0-edge.5

## 6.2.0-edge.4

## 6.2.0-edge.3

## 6.2.0-edge.2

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

## 6.2.0-edge.0

## 6.1.0

### Minor Changes

- 9864d86: Fix three PostgreSQL conversion defects, each of which produced a file the converter reported as clean and PostgreSQL then rejected at apply time.

  **1. BIT literals in `UPDATE … SET` and `WHERE`.** The split path already coerced BIT literals inside `INSERT … VALUES` (by ordinal position); it did not coerce them in `UPDATE "T" SET "Flag" = 1` or `WHERE "Flag" = 1` (by column name). Those are different syntactic sites needing different rewriters, and the rule-based path applies both while the split path applied only the first — so a CodeGen `UPDATE` against a core-metadata table failed with `operator does not exist: boolean = integer`. `assemblePgSQL` now applies `convertBooleanLiteralComparisons` alongside `castBooleanInsertValues`. Rewriting is still by known-boolean column name, so `"Sequence" = 1` on a non-boolean column is untouched.

  **2. A comma inside a CodeGen comment shifted every subsequent column.** `splitTopLevelValues` tracked quoted strings and nested parens but not SQL comments. CodeGen interleaves explanatory comments between values and one of them contains a comma — _"Apply-time sequence, not the literal CodeGen emitted (MJ#4202)"_ — so the split counted a phantom value and every later column landed one ordinal early. Observed as `column "Scale" is of type integer but expression is of type boolean`: the flag intended for `AllowsNull` was written into `Scale`. The splitter now skips `/* … */` and `-- …` bodies (copying them through untouched) when looking for separators. This was latent in the INSERT coercion shipped previously; this release's content is simply the first to carry a comma in that position.

  **3. `CREATE INDEX` after FK-bearing DML.** PostgreSQL refuses to index a table carrying pending trigger events — `cannot CREATE INDEX "Entity" because it has pending trigger events` — which a migration hits whenever it seeds FK-bearing rows and then indexes the _referenced_ table. SQL Server has no such restriction, so the T-SQL original is legal and the breakage exists only after conversion. The AST dialect now emits `SET CONSTRAINTS ALL IMMEDIATE;` ahead of a guarded `CREATE INDEX`, matching the statement-level form the committed ledger already uses for this purpose (`V202608042204__APIKey_Scope_RowFilterID.pg.sql`). It is emitted **only** when the guarded body actually creates an index, and it is semantically free — the deferred checks run now rather than at `COMMIT`, so anything that would have failed still fails, just earlier and attached to a clearer statement. Placement matters: issuing it _inside_ the `DO` block does not clear events queued by earlier statements, which was verified live before the statement-level form was adopted.

  Covered by 3 new `MigrationConverter` tests and 2 new `mj_postgres` dialect tests, including negative cases that pin the narrowness of each rewrite.

### Patch Changes

- ac0275b: Seed the BIT/BOOLEAN registry from the live catalog when baking PostgreSQL migrations. The registry was collected only from the migration set's own baseline, which declares the app's tables and never MJ core's — so an Open App migration seeding `__mj.EntityField` had no type information for `AllowsNull` / `IsVirtual` / `IsPrimaryKey`, emitted bare `0`/`1`, and failed with `column "AllowsNull" is of type boolean but expression is of type integer`, halting the whole bake chain. `--bake-codegen` already requires a live connection, so `information_schema` is now read for the core and app schemas and merged in via the new `MJPostgresTranspiler.addExtraBitColumns()`. Also corrects the registry's type: entries are `[table, column]` pairs (`BitColumnRef`), not the `string[]` the signature claimed — a `"Table.Column"` string would have serialized fine and matched nothing.

## 6.1.0-edge.7

### Minor Changes

- 9864d86: Fix three PostgreSQL conversion defects, each of which produced a file the converter reported as clean and PostgreSQL then rejected at apply time.

  **1. BIT literals in `UPDATE … SET` and `WHERE`.** The split path already coerced BIT literals inside `INSERT … VALUES` (by ordinal position); it did not coerce them in `UPDATE "T" SET "Flag" = 1` or `WHERE "Flag" = 1` (by column name). Those are different syntactic sites needing different rewriters, and the rule-based path applies both while the split path applied only the first — so a CodeGen `UPDATE` against a core-metadata table failed with `operator does not exist: boolean = integer`. `assemblePgSQL` now applies `convertBooleanLiteralComparisons` alongside `castBooleanInsertValues`. Rewriting is still by known-boolean column name, so `"Sequence" = 1` on a non-boolean column is untouched.

  **2. A comma inside a CodeGen comment shifted every subsequent column.** `splitTopLevelValues` tracked quoted strings and nested parens but not SQL comments. CodeGen interleaves explanatory comments between values and one of them contains a comma — _"Apply-time sequence, not the literal CodeGen emitted (MJ#4202)"_ — so the split counted a phantom value and every later column landed one ordinal early. Observed as `column "Scale" is of type integer but expression is of type boolean`: the flag intended for `AllowsNull` was written into `Scale`. The splitter now skips `/* … */` and `-- …` bodies (copying them through untouched) when looking for separators. This was latent in the INSERT coercion shipped previously; this release's content is simply the first to carry a comma in that position.

  **3. `CREATE INDEX` after FK-bearing DML.** PostgreSQL refuses to index a table carrying pending trigger events — `cannot CREATE INDEX "Entity" because it has pending trigger events` — which a migration hits whenever it seeds FK-bearing rows and then indexes the _referenced_ table. SQL Server has no such restriction, so the T-SQL original is legal and the breakage exists only after conversion. The AST dialect now emits `SET CONSTRAINTS ALL IMMEDIATE;` ahead of a guarded `CREATE INDEX`, matching the statement-level form the committed ledger already uses for this purpose (`V202608042204__APIKey_Scope_RowFilterID.pg.sql`). It is emitted **only** when the guarded body actually creates an index, and it is semantically free — the deferred checks run now rather than at `COMMIT`, so anything that would have failed still fails, just earlier and attached to a clearer statement. Placement matters: issuing it _inside_ the `DO` block does not clear events queued by earlier statements, which was verified live before the statement-level form was adopted.

  Covered by 3 new `MigrationConverter` tests and 2 new `mj_postgres` dialect tests, including negative cases that pin the narrowness of each rewrite.

## 6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- ac0275b: Seed the BIT/BOOLEAN registry from the live catalog when baking PostgreSQL migrations. The registry was collected only from the migration set's own baseline, which declares the app's tables and never MJ core's — so an Open App migration seeding `__mj.EntityField` had no type information for `AllowsNull` / `IsVirtual` / `IsPrimaryKey`, emitted bare `0`/`1`, and failed with `column "AllowsNull" is of type boolean but expression is of type integer`, halting the whole bake chain. `--bake-codegen` already requires a live connection, so `information_schema` is now read for the core and app schemas and merged in via the new `MJPostgresTranspiler.addExtraBitColumns()`. Also corrects the registry's type: entries are `[table, column]` pairs (`BitColumnRef`), not the `string[]` the signature claimed — a `"Table.Column"` string would have serialized fine and matched nothing.

## 6.1.0-edge.4

## 6.1.0-edge.3

## 6.1.0-edge.2

## 6.1.0-edge.1

## 6.1.0-edge.0

## 6.0.0

## 5.51.0

## 5.50.0

### Patch Changes

- ae992d2: fix(migrate-convert): stop `mj migrate convert` silently dropping statements and emitting empty PG migrations while reporting success (#3252)

  The split-and-regenerate converter could emit empty or broken `.pg.sql` migrations while printing `unhandled stmts: 0` and exiting 0. Three independent root causes are fixed at the dialect, classifier, and bake-path layers:
  - **RC1 — block-less `IF NOT EXISTS(...) CREATE INDEX ...;`** (the v5.49 FK-index shape) fell through to sqlglot, parsed as `exp.IfBlock`, and emitted a bare `;` with no gap reported. The `IF-EXISTS` envelope now captures a block-less guard's single governed statement (so `sys.indexes`/`columns`/`tables` guards translate to the same `DO $$ … pg_indexes … END IF $$` as the `BEGIN…END` form), an `exp.If`/`exp.IfBlock` guard plus an EMPTY-EMISSION postcondition report any node that renders to nothing instead of dropping it, and an inline named `DEFAULT` constraint (`CONSTRAINT [DF_x] DEFAULT (75)` — invalid PG) has its name stripped.
  - **RC2 — a hand-written trigger classified as a CodeGen object and silently dropped** (the file reported a clean `converted` with empty T-SQL). The bare `trg` alternative was removed from the CodeGen-name convention (ledger-verified safe), and an unbannered file now requires a `vw*`/`sp*`/`fn*` object before flipping into statement-mode, so a lone trigger/index can't route a hand-authored file into the drop path.
  - **RC3 — the `--bake-codegen` path applied gappy SQL to the working DB and crashed with zero artifacts.** Forward-mode baking now gates on conversion gaps before touching the working DB, the CLI halts at the first bake-mode gap with a guaranteed non-zero exit, forces a `.needs-hand` artifact for any gap, writes an artifact (never a bare error) on any failure, and rejects `--allow-gaps` together with `--bake-codegen`.

  Adds a soft statement-accounting reconciliation: the dialect self-checks `parsed == emitted + unhandled + dropped` (surfacing an `ACCOUNTING-LEAK` gap, never raising), and each conversion carries a coarse source→output reconciliation that flags substantive T-SQL producing empty output. Validated by a full-ledger sweep over all 201 v5 migrations: zero crashes, zero accounting leaks, zero bare-`;` bodies, zero reconciliation false-positives.

## 5.49.0

## 5.48.0

## 5.47.0

### Patch Changes

- 073842c: Fix `spawn E2BIG` in PostgreSQL migration conversion. The cross-file BIT-column

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.0

## 5.43.0

## 5.42.0

### Patch Changes

- 8f7260b: Add inline CodeGen baking for PostgreSQL migrations (`mj migrate convert --bake-codegen` and `mj migrate rebake`) plus a one-time PG CodeGen cutover migration and a repeatable `EntityField.AllowsNull` self-heal, enabling codegen-free PostgreSQL deploys (`mj migrate` + `mj sync push`, no `mj codegen`).
- eea5b15: Split-and-regenerate PostgreSQL migration pipeline: regenerate the machine-generated bulk of each migration and transpile only hand-authored DDL via AST-based SQLGlot dialect transforms, replacing the brittle regex-based pg-migrate path. Adds statement-level classification for unbannered baselines and end-to-end AST transforms covering the remaining DDL edge cases.

## 5.41.0

## 5.40.2

## 5.40.1

## 5.40.0

## 5.39.0

## 5.38.0

## 5.37.0

## 5.36.0

## 5.35.0

## 5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.

## 5.33.0

## 5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes

## 5.30.1

## 5.30.0

## 5.29.0

## 5.28.0

## 5.27.1

## 5.27.0

## 5.26.0

## 5.25.0

## 5.24.0

## 5.23.0

## 5.22.0

## 5.21.0

## 5.20.0

## 5.19.0

## 5.18.0

## 5.17.0

## 5.16.0

## 5.15.0

## 5.14.0

## 5.13.0

## 5.12.0

## 5.11.0

## 5.10.1

## 5.10.0

## 5.9.0

## 5.8.0

## 5.7.0

## 5.6.0

## 5.5.0

### Minor Changes

- ee9f788: migrations - postgres sql support!

### Patch Changes

- df2457c: no migration, just small code changes
