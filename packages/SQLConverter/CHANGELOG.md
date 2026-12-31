# @memberjunction/sql-converter

## 5.51.12

### Patch Changes

- @memberjunction/sql-dialect@5.51.12
- @memberjunction/sqlglot-ts@5.51.12

## 5.51.11

### Patch Changes

- Updated dependencies [5ec5c82]
  - @memberjunction/sql-dialect@5.51.11
  - @memberjunction/sqlglot-ts@5.51.11

## 5.51.10

### Patch Changes

- @memberjunction/sql-dialect@5.51.10
- @memberjunction/sqlglot-ts@5.51.10

## 5.51.9

### Patch Changes

- @memberjunction/sql-dialect@5.51.9
- @memberjunction/sqlglot-ts@5.51.9

## 5.51.8

### Patch Changes

- @memberjunction/sql-dialect@5.51.8
- @memberjunction/sqlglot-ts@5.51.8

## 5.51.7

### Patch Changes

- @memberjunction/sql-dialect@5.51.7
- @memberjunction/sqlglot-ts@5.51.7

## 5.51.6

### Patch Changes

- @memberjunction/sql-dialect@5.51.6
- @memberjunction/sqlglot-ts@5.51.6

## 5.51.5

### Patch Changes

- @memberjunction/sql-dialect@5.51.5
- @memberjunction/sqlglot-ts@5.51.5

## 5.51.4

### Patch Changes

- Updated dependencies [7ea6fe6]
- Updated dependencies [6140c8f]
- Updated dependencies [714400d]
- Updated dependencies [3fa4b09]
- Updated dependencies [f324af2]
  - @memberjunction/sql-dialect@5.51.4
  - @memberjunction/sqlglot-ts@5.51.4

## 5.51.3

### Patch Changes

- @memberjunction/sql-dialect@5.51.3
- @memberjunction/sqlglot-ts@5.51.3

## 5.51.2

### Patch Changes

- @memberjunction/sql-dialect@5.51.2
- @memberjunction/sqlglot-ts@5.51.2

## 5.51.1

### Patch Changes

- @memberjunction/sql-dialect@5.51.1
- @memberjunction/sqlglot-ts@5.51.1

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
