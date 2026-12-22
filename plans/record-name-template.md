# Record-name templates: implementation plan

Spec: `/Users/arieglazier/repos/spannercg-experiment/input/record-name-template-design.md` (Dec 21, 2026).
Branch: `record-name-template-a`. Database: `MJ_RNT_ARM_A` (SQL Server, localhost:1444). MJAPI runs on port 4101 and MJExplorer on port 4211 (both set in `.env`).
Binding rules: repo `CLAUDE.md` (and the nested ones it routes to), `/Users/arieglazier/repos/ps-rebuild-plans/reference/coding-standards.md`, `~/.claude/rules/coding-rules.md`.
Revision 7 answers council plan-review rounds 1–6. Finding IDs appear in brackets.

## 1. Goal

One entity-level setting, `RecordNameTemplate` (for example `{PersonID.FirstLast} · {RoleID}`), names records that have no name of their own.

- CodeGen compiles the template into a virtual `RecordName` column in the generated base view and pins that column as the entity's name field. Every consumer that already reads the name field then shows the name with no change of its own.
- The record-name API (`GetEntityRecordName(s)`) compiles the same template at query time, behind the acting user's permissions. This covers entities whose view CodeGen does not own.

## 2. Decisions (made here; the owner can override)

| ID | Decision | Why |
|---|---|---|
| D-1 | **Schema.** One column, `__mj.Entity.RecordNameTemplate NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL`, with no default and with a `MS_Description`. No CHECK constraint, because path validity is checked in code (D-23). Existing rows stay NULL, so no backfill is needed. | This is the design's schema. A CHECK constraint cannot express whether a path is valid. |
| D-2 | **Open question 1: string, not JSON.** The template is a string written in the grammar of §3. `{{` and `}}` escape literal braces. A template with no `{path}` is refused. Formats such as dates and numbers are out of scope. A structured form can later be added as another parser input without changing the column. | A string is easy to write in metadata. The parser and validator give the safety that JSON would have given. |
| D-3 | **Open question 2: who may set a template.** Templates on core (`__mj`) entities come only from core `metadata/entities`. An app's `additionalSchemaInfo` may set `RecordNameTemplate` only on a virtual entity it declares itself in `VirtualEntities[]`. CodeGen refuses `RecordNameTemplate` inside `Entities[]` entries with a named error [F-004]. An app sets templates on its own real tables through its own entity metadata. | Apps cannot silently rename core records. |
| D-4 | **Open question 3: user search stays off.** `IncludeInUserSearchAPI = 0` on `RecordName`. A persisted computed column cannot reference another table, so an indexable record name would need a materialized store, which is out of scope. | Matches CodeGen's search guardrail (`manage-metadata.ts` `buildSearchFlagHygieneSQL`). |
| D-5 | **An FK segment means the target's record name.** `{Fk}` gives the target's record name, never the raw ID. Every segment except the last must be an FK field (one with `RelatedEntityID`). Polymorphic `RecordID` fields have no `RelatedEntityID`, so they are rejected. | Makes the design's path rules unambiguous. |
| D-6 | **A target's record name** is the target's own template if it has one, otherwise its name fields under the API's existing rule (`RecordNameFieldsOf`: every `IsNameField` by `Sequence`, joined with a single space). It never reads a template column from a view (D-24). A target with neither a template nor a name field is rejected, with an error naming the path and the target. | Names compose across entities the same way the API already composes them. |
| D-7 | **Empty parts drop out with their separator.** Each part is `NULLIF(TRIM(CastToText(x)), '')`. The literal between part i-1 and part i is emitted only when part i is non-empty and some earlier part is non-empty. Leading and trailing literals are emitted only when at least one part is non-empty. The whole expression is `CASE WHEN <some part IS NOT NULL> THEN CastToBoundedString(CONCAT(...), 450) END`, so when every part is empty the result is SQL NULL, not `''` [F-006]. | Handles mixed separators in SQL that works on both engines. |
| D-8 | **Column name.** The column is `RecordName`. It becomes `RecordName_Virtual` when the entity has a non-virtual field named `RecordName`, or when an FK name alias is already called `RecordName` (some field's `RelatedEntityNameFieldMap`). Other virtual fields, including the template's own column from an earlier run, are ignored [F-006]. The rule lives once, in `RecordNameTemplate.ColumnNameFor`, and CodeGen and the runtime both call it. | One collision rule, the existing FK-alias rule, and stable across runs. |
| D-9 | **The template column is the pinned name field.** CodeGen sets `IsNameField=1` and `AutoUpdateIsNameField=0` on the column, and clears `IsNameField` on the entity's other fields that have `AutoUpdateIsNameField=1`. If a different field is already pinned (`AutoUpdateIsNameField=0, IsNameField=1`), CodeGen fails pre-flight validation (D-23), before any view is written [F-004/F-010]. | The template replaces the entity's name, and every run gives the same result. |
| D-10 | **Removal and the metadata dependency.** A NULL or blank template means CodeGen emits no column. In the same run, the referencing views stop selecting it (D-24), and the RecordName sync step (D-25) deletes the leftover field. Templates are metadata, so a database must have its metadata (`mj sync push`, or the release metadata migration) before `mj codegen` runs. Otherwise CodeGen sees no template and removes the columns, as it would remove anything else that metadata drives. This is stated in the docs [F-016]. **Revised at final verification:** the repo's bootstrap order (`mj migrate` → `mj codegen --skipfiles` → `mj sync push`) runs CodeGen before metadata on every from-scratch database, and a clean-room build showed it dropping every adopter's `RecordName` column and the four `EntityAction` name columns that the migration's own CodeGen block creates. The migration's hand-written section therefore also sets the ten adopter templates and the four `IncludeRelatedEntityNameFieldInBaseView` flags (the `metadata/CLAUDE.md` exception: the migration needs the rows itself); the metadata file keeps the same values as git's current state. A template that fails parsing or validation never removes anything (D-23). | This is the design's removal rule, plus the ordering it depends on. |
| D-11 | **Security of template-derived columns on every server read path** [F-001/F-021/F-023/F-024]. `EntityInfo.GetDeniedReadFields` and `FieldLevelSecurityApplies` keep their meaning. New: `EntityInfo.GetRecordNameWithheldFields(user): Set<string>` (lowercased names, memoized per user object and field-security generation) holds (a) the entity's own template column when `RecordNameTemplate.IsWithheldFor(entity, user)` and (b) every FK name field of the entity whose target has a template and is inlined (D-24) or read (cross-schema) when `IsWithheldFor(target, user)` or the user cannot read the target. `IsWithheldFor` is true when the template is invalid at runtime (D-22), or for any hop target along any path, transitively, `UserReadsEveryRecord(target, user)` is false (read permission, row filter, PostRunView hooks, single-record checkers, hardcoded gates) or a source field is in that entity's `GetDeniedReadFields(user)`. `EntityInfo.HasRecordNameWithheldFieldsSurface` is true when (a) or (b) can apply. One helper, `ProviderBase.GetEffectiveDeniedReadFields(entity, user)` = `GetDeniedReadFields ∪ GetRecordNameWithheldFields`, replaces the direct reads, and the gate `FieldLevelSecurityApplies` becomes `FieldLevelSecurityApplies \|\| HasRecordNameWithheldFieldsSurface`, at **every** server enforcement point: `ResolveRequestDeniedReadFields`, `ComputeFieldSecurityProfileKey`/`ComputeClientFLSAllowedKey`, `ApplyFieldSecurityProjection`, `AssertPredicatesRespectFieldSecurity` (`FieldSecuritySQLGate` FindViolation/FindSortViolation and `CompositeFilterSQLCompiler.AssertFieldsAllowed`), `getRunTimeViewFieldArray`, `createViewUserSearchSQL`, `buildFieldSecuritySelectList` (single-record Load and related-row loads), `assertViewPropertyFieldsReadable`, `datasetItemDeniedFields`, and `BaseEntity.deniedFieldsForActiveUser`. T4 enumerates these by grep and proves each with a restricted-user test. The browser needs no change (it receives denied columns absent, as today). | Fail closed with no per-row blanking that would leak through `ExtraFilter`, `OrderBy` or user search; the template never widens what an FK name column exposes. The record-name API still serves restricted users the parts they may see. |
| D-12 | **Security of the record-name API.** For template entities, the API never reads the view column. It compiles the template at query time against target **base views**, and each relation is wrapped in a derived table that applies its own read row filter: `FROM (SELECT * FROM <rootView> WHERE <rootFilter>) AS r` and `LEFT JOIN (SELECT * FROM <hopView> WHERE <hopFilter>) AS hN ON hN.<pk> = <from>.<fk>` [F-011]. Unqualified filter columns therefore bind only to their own relation, on both engines. A part is NULL, without a join, when the user cannot read its hop target, when a source field on its path is denied, or when the hop target is PostRunView-protected, single-record-checked or hardcoded row-restricted and the user is not the system user. A target row hidden by its row filter empties only its own part. | "Resolves the parts it may show, applying the target's row filter." |
| D-13 | **Set-based lookup.** `InternalGetEntityRecordNames` deduplicates its inputs, groups them by entity, and runs one query per entity per chunk. Keys are bound as parameters: `IN (...)` for single-key entities, and an OR of `(a=? AND b=?)` terms for composite keys. Each chunk holds at most 1000 parameters, named `MaxRecordNameLookupParameters` with a comment, because SQL Server's limit is 2100. Rows are matched back to inputs with keys normalized the way the database compares them: `NormalizeUUID` for uniqueidentifier, case-folding for case-insensitive strings, and `String()` for numbers [F-020]. Results come back in input order, with duplicate inputs answered from the same row. `InternalGetEntityRecordName` delegates to this path. PostRunView-protected entities keep their visibility probe, now run once per group with all keys in one filter. Non-template entities use the same set-based path over their name fields. | One set-based query per entity, as the design asks, and the N+1 is gone. |
| D-14 | **Result semantics are unchanged; failures are marked** [F-003/F-014]. `Success=true` means the record has a name. `Success=false` still covers missing, withheld and invalid-key lookups, with the existing statuses, so the anti-probe contract and its tests stay intact. A lookup that **failed** (a thrown query, or a transport error on the client) is `Success=false` with `Status === 'Error'` exactly. MJCore exports that value as a constant next to `EntityRecordNameResult`, with a static predicate `IsEntityRecordNameLookupFailure(result)`. Callers classify a failure by that code, never by message text. No other path may produce `'Error'`. An entity-level read denial keeps today's behaviour: the resolver throws (D-21), which the client's coalescing fallback (#6278) already turns into a rejection of only the denied caller. | Lets callers tell a failed lookup from an empty one without breaking the type, the security contract, or #6278 parity. |
| D-15 | **Caches** [F-007/F-012/F-013/F-022]. The **server** keeps no record-name cache; the existing doc forbids one on a shared provider. **RunView result caches on both tiers:** `LocalCacheManager.HandleBaseEntityEvent` (which runs on the server and in the browser, for local `save`/`delete` and for `remote-invalidate` from other instances and sessions) gains a cascade in one shared method called from **both** `HandleBaseEntityEvent` (local `save`/`delete`) and `HandleRemoteInvalidateEvent` (which handles `remote-invalidate` and returns early from the event switch), next to the existing `invalidateISADescendantEntities` calls in each [F-013]: for the event's entity it calls `InvalidateEntityCaches` for every entity in `RecordNameTemplateDependents` plus every entity whose FK name column inlines or reads one of them (D-24). This covers in-memory and persisted (IndexedDB) slots on every instance, because each instance handles the remote event itself. **Browser name cache:** `EntityRecordNameCache` (per connection, so per user; its LRU of 10,000 bounds it) stores `{ Name, Stale }` entries plus a separate per-entity epoch map, keyed by entity name (bounded by the number of entities, never evicted) and a global epoch. `GraphQLDataProvider` owns one MJGlobal listener, released in `DisposeWebSocketResources`. On save/delete/remote-invalidate of entity E it bumps the epoch of E and of every dependent, marks their entries stale, and **detaches** their in-flight promises from the in-flight map so later callers start a fresh fetch. A fetch captures the epochs of the entities it asks for before it starts and writes a result only if that entity's epoch and the global epoch are unchanged (this covers first fetches and evicted entries, because the epoch does not live on the entry); otherwise the result is returned to its own callers but not stored. One key-to-Promise in-flight map is shared by `GetEntityRecordName` and `GetEntityRecordNames`. A stale entry is refetched on read; if the refetch fails (`IsEntityRecordNameLookupFailure` or a transport throw), the stale name is returned and kept; a denial (a GraphQL error whose `extensions.code` is `FORBIDDEN`, which the record-name resolvers now attach to their authorization throws while keeping the existing messages) drops the entry and answers no name [F-029]. Because the batch resolver rejects a whole `GetEntityRecordNames` batch when one entity is denied, a FORBIDDEN rejection of a multi-entity batch is split by entity and each group re-run, as `SettleCoalescedBatch` does for single lookups; only groups that are themselves FORBIDDEN drop their entries, and the other groups answer normally [F-031]. Failures are never cached. `RequiresFullRefresh` and subscription reconnect bump the global epoch and mark all entries stale. Off switch: static `GraphQLDataProvider.CacheEntityRecordNames`, default true. | Covers the design's cache bullets with no race on first fetches, evictions or late joiners; renaming a source refreshes grids and the name cache on every instance and every persisted slot. |
| D-16 | **Views CodeGen does not own** (virtual entities, and entities with `BaseViewGenerated=0`) get no column. The template is still validated; soft FKs from `VirtualEntities[].ForeignKeys` make its paths resolvable. The record-name API serves the name. FK name joins on other entities that target such an entity are still skipped, because it has no name field. Generic entity grids do not add a synthetic column. | This is the design's stated limit. A synthetic grid column would be a separate UI feature. |
| D-17 | **Joins in CodeGen.** The compiler receives a join allocator from CodeGen. A hop whose FK already has a base-view join to the same relation kind reuses that join's alias. Any other hop adds a `LEFT OUTER JOIN` built by the **same** join-string method that `generateBaseViewJoins` uses; that method is extracted once, not copied. Record-name parts are always resolved over **base tables** (D-24). A column part that reads a target's virtual column joins the target's view, as FK name joins do today. That column must not be a template column, because reading a template column is a record-name read and is inlined. CodeGen logs one status line per template: entity, join count, joins reused, joins added. | Reuses the existing joins and join builder, and reports the join count. |
| D-18 | **Self-references, cycles and limits** [F-018]. A path whose hop target is the entity itself may end only in a base-table column (`{SupervisorID.LastName}`). The record-name form, or a virtual column through a self-hop, is refused. Cycles across templates are detected over the whole graph and refused; the error names the cycle and the template to change. Inline expansion is limited to `MaxRecordNameTemplateDepth = 3` template levels and `MaxRecordNameTemplateParts = 12` expanded parts. Both constants carry a comment explaining that SQL Server allows at most 10 levels of nested CASE (error 125) and that expression size grows with inlining. A template over either limit is refused. | This is the design's edge-case section, plus a stated, engine-derived bound. |
| D-19 | **Adopters in this PR** (core `__mj` entities with no name field today in `MJ_RNT_ARM_A`). `MJ: Application Roles` `{ApplicationID} · {RoleID}`; `MJ: AI Agent Skills` `{AgentID} · {SkillID}`; `MJ: AI Agent Personas` `{AgentID} · {PersonaID}`; `MJ: AI Model Personas` `{ModelID} · {PersonaID}`; `MJ: AI Skill Actions` `{SkillID} · {ActionID}`; `MJ: Test Suite Tests` `{SuiteID} · {TestID}`; `MJ: Task Dependencies` `{TaskID} → {DependsOnTaskID}`; `MJ: Entity Field Permissions` `{EntityFieldID.Entity}.{EntityFieldID.Name} · {RoleID}` (a column path and a virtual target column); `MJ: Entity Actions` `{EntityID} · {ActionID}` (four FK referrers: Entity Action Invocations, Params and Filters, and Action Execution Logs) [F-017]; `MJ: Entity Action Invocations` `{EntityActionID} · {InvocationTypeID}` (a nested template whose entity sorts **before** its target, which proves the ordering fix) [F-009]. `Member Renewal Signals` (More Cheese) is not in this repository and is a follow-up for that app's repo. | These are real junction entities that show IDs today, and between them they cover every consumer path. |
| D-20 | **Predictive Studio grid** [F-005/F-014]. All changes are in `ps-predictions-grid.component.ts`, with no `viewing-core` change. Delete the hardcoded `PersonID`/`MemberID`/... list and the guess that looks for "people" in an entity name. The drawer subject is the target of the entity's first FK part in its template (`EntityInfo.RecordNameTemplateSubjectField`). When there is none, the subject is null and no extra open button appears. The Record column reads names through the provider's record-name cache, and the component's own `recordNameCache` Map is removed. A failed lookup (`IsEntityRecordNameLookupFailure`) shows a retryable state. It is not cached, and it is retried on the next refresh or scroll, at most `MaxRecordNameRetries = 3` times per key per session. After that, or for any non-failure `Success=false`, the key is shown. `toGridRow` no longer seeds `recordName` with the ID. | "Stop guessing", and "failed is not empty", with bounded retries. |
| D-21 | **Transports** [F-014]. The GraphQL batch resolver keeps its per-entity read-permission check and its throw on a denied entity (existing contract, tests `EntityRecordNameResolver.rowSecurity.test.ts:137-151` and `graphQLDataProvider.coalesceRecordNames.wire.test.ts:208-226`). After the checks pass, all items go to the provider's set-based `GetEntityRecordNames` in **one** call, through the provider's `EntityByName` (case-insensitive). The REST `GET /entities/:entityName/:id/name` stub, which today returns the hard-coded "Record Name", becomes a real lookup through the request user's provider, after the read-permission check (403 on denial). MCP and A2A expose no record-name surface. | Covers every transport without breaking #6278 parity. |
| D-22 | **Runtime robustness** [F-015/F-025]. The `EntityInfo` getters never throw. A template that fails to parse or resolve at runtime is logged once per entity and metadata generation, and fails closed: its columns are withheld (D-11), the API answers like a missing name (D-14, not `'Error'`), and the template adds no invalidation edges. The server-side `MJ: Entities` subclass validates `RecordNameTemplate` on save **only when that field is dirty**: a parse error always refuses the save; a resolve error refuses it, except during a metadata push (`RunAsMetadataPush`), where it is logged as a warning because the field the template names may not have its EntityField row until CodeGen runs (D-23 is the gate there). | One bad row cannot break reads; bad templates are refused when written; the sync-push-before-codegen order still works for a PR that adds a column and a template together. |
| D-23 | **CodeGen pre-flight validation** [F-004/F-010/F-022]. After `manageMetadata` and its metadata refresh, and **before** STEP 2 writes any view, CodeGen runs these checks over every entity: parse, resolve, `FindCycles`, the D-18 limits, the D-9 pin conflict, and D-3 placement. Any failure throws one error listing every bad entity, path and reason; the run skips STEP 2 through STEP 3 and fails with exit code 1. On PostgreSQL, which executes each entity during generation against the current schema, every view whose generated body embeds builder SQL (an entity's own template column and every referrer view with an inlined FK name join) is first run as a zero-row probe (`SELECT * FROM (<select>) AS probe LIMIT 0`, through the dialect) immediately before its DDL; a failed probe means the view is not regenerated and the run is marked failed. SQL Server writes its batch files in STEP 2(b) against the schema from before the run and executes them in STEP 2(e), so a generation-time probe there would fail falsely on same-run changes; it has no probe, and relies on `CREATE OR ALTER` below [F-010]. On SQL Server, every view whose body embeds builder SQL is emitted as `CREATE OR ALTER VIEW` instead of `DROP VIEW … GO CREATE VIEW` [F-010], so a failed statement leaves the previous view and its columns in place (ALTER keeps permissions); the failed statement is reported with the entity name. On PostgreSQL, and as a second guard on SQL Server, any entity whose view execution fails in STEP 2 is recorded and excluded from that run's orphan-field prune and from the D-25 field deletion, so its existing fields survive. **How a template failure fails the run** [F-032]: template failures from STEP 2 onward (a failed probe, a failed builder-view execution, the D-25 missing-column case) are recorded in a new public typed list on `SQLCodeGenBase`, `RecordNameTemplateFailures: ReadonlyArray<{ EntityName: string; Cause: string }>` [F-033], not by making `manageSQLScriptsAndExecution` return false. `ExecuteEntitySQLFiles` classifies each recorded object failure: a failure whose object is a view that embeds builder SQL goes to that list and does not set `overallSuccess=false`; every other failure keeps today's behaviour. `runCodeGen` reads the list after `manageSQLScriptsAndExecution` whatever it returned and calls its own `RecordStepFailure` once per entry (outside the CRUD self-heal), so `ReconcileRLSEnforcement` and the other post-SQL steps still run and re-wrap every View-layer RLS view the run regenerated; the recorded failure still makes the run exit 1 at the end. Only the pre-flight validation failure (before any view is written) skips STEP 2 through STEP 3. **Revised at final verification:** pre-flight, view generation and the field sync all resolve templates through one CodeGen lookup (`RecordNameTemplateCodeGen.CreateLookup`) that reads a target's name fields without a leftover template column (D-24). The removal check on a real database cleared `MJ: Entity Actions`' template: pre-flight passed because the leftover `RecordName` still counted as its name field, the dependent `MJ: Entity Action Invocations` view was compiled against `vwEntityActions.RecordName`, and the same run dropped that column. Now that case fails pre-flight with `TargetHasNoName` and nothing is written. | The column and referrer fields are never lost to a bad template, a bad expression or a failed CREATE, and a failed run never leaves a regenerated RLS-wrapped view unfiltered. |
| D-24 | **The effective name source is an input to view generation** [F-002/F-008/F-009/F-027]. Before STEP 2, CodeGen computes each entity's name source from metadata: `none` for a D-16 entity (no base table to inline over, matching D-16) [F-030]; its template if it has one; otherwise its name field, excluding a leftover template column (a virtual field named `ColumnNameFor(entity)` while the template is empty). Every FK name join to a template entity **in the same schema** inlines that entity's template expression over base tables, through the D-17 allocator starting from the FK join's alias, instead of selecting `vwT.RecordName`. Nested template parts are inlined the same way. So no generated view reads another same-schema view's template column: SQL Server's alphabetical DROP-then-CREATE order cannot fail on it, the migration tail replays safely, adding or clearing a template converges in **one** run, and a second run produces no diff. A referrer in **another schema** (an app view over a core template entity) selects the target view's template column instead, exactly as FK name joins to a virtual name field work today; that view already exists when the app's CodeGen runs, and the docs say an app must re-run CodeGen after a core template is cleared. PostgreSQL waves (`PartitionEntitiesIntoConflictFreeWaves`) gain dependency edges for every hop target of a template path. | Removes the view-on-view dependency inside a schema rather than ordering around it, and keeps app views stable against core template edits. |
| D-25 | **The RecordName field sync is its own step** [F-004]. After pass 2, outside `pass2EntityFilter`, a compare-first step runs over every entity that has a template, and over every entity that still has a leftover template column. Where the view emits the column, it creates or updates the field per D-9, with `AllowUpdateAPI=0`, `IncludeInUserSearchAPI=0`, and a `Description` derived from the template when `AutoUpdateDescription=1`. Example: "Record name: the application's name, then the role's name. Built by CodeGen from this entity's RecordNameTemplate." It covers only entities whose base view CodeGen generates in this run's schemas; D-16 entities (virtual entities, `BaseViewGenerated=0`) are skipped explicitly, since they never get the column [F-030]. It deletes the field only when the template is empty **and** the column is absent from the view; a missing column with a non-empty template is a failed generation, which marks the run failed and deletes nothing [F-010]. `VirtualEntities[].RecordNameTemplate` is synced compare-first on every run, like `applyVirtualEntitySoftKeys`. All SQL goes through the normal logged path, so it lands in `CodeGen_Run_*.sql`. | A change to the template text alone still updates the description and the pin. |

## 3. Template grammar and model (MJCore)

```
template  := (literal | '{' path '}')*    (at least one path)
literal   := any text; '{{' → '{', '}}' → '}'
path      := segment ('.' segment)*      segment := field name, trimmed, non-empty, no '{' '}' '.'
```

New file `packages/MJCore/src/generic/recordNameTemplate.ts`, exported from the package index.

- **Parsing.** `RecordNameTemplate.Parse(text)` throws a typed `RecordNameTemplateParseError` that carries `Index`. It covers: unbalanced braces, an empty path or segment, no path at all, and text longer than 1000 characters.
- **Resolution.** `RecordNameTemplate.Resolve(entity, lookup)` produces hops (`{ FKField, Target }[]`) plus a terminal. The terminal is either `{ Kind: 'Column', Field }` or `{ Kind: 'RecordName', Target, Via: 'Template' | 'NameFields' }`.
  - It throws a typed `RecordNameTemplateValidationError` (with `EntityName`, `Path` and `Reason`) for:
    - an unknown field
    - a non-FK hop
    - a target with no name
    - a self-reference (D-18)
    - a cycle
    - exceeding the limits
    - a column path that reads a template column
- **Other statics.** `RecordNameTemplate.FindCycles(entities)`, `RecordNameTemplate.ColumnNameFor(entity)`, and `RecordNameTemplate.IsWithheldFor(entity, user, lookup)` (D-11, which uses `UserReadsEveryRecord` and `GetDeniedReadFields`).
- **`EntityInfo` additions** (thin, non-throwing wrappers, memoized against the field-security generation):
  - property `RecordNameTemplate: string | null = null`
  - `HasRecordNameTemplate`
  - `RecordNameTemplateParsed` (null when blank or invalid)
  - `RecordNameTemplateError` (null, or the validation error)
  - `RecordNameTemplateColumnName`
  - `RecordNameTemplateSourceEntities` (transitive: hop targets, plus, for a column terminal that is some FK's `RelatedEntityNameFieldMap` on its entity, that FK's related entity and its own template sources [F-028])
  - `RecordNameTemplateDependents` (the entities whose templates depend on this one; transitive)
  - `RecordNameTemplateSubjectField`
- **Result failure code.** `EntityRecordNameResult` failure constant and predicate per D-14.
- **SQL builder.** `RecordNameTemplateSQLBuilder` takes:
  - a `SQLDialect`
  - a resolved template
  - the alias of the starting relation
  - a `RecordNameJoinAllocator` (`Allocate(fromAlias, fkField, target, relation: 'Table' | 'View' | 'FilteredView'): string`)
  - an optional `RecordNameSecurityContext` (which decides per part whether it is withheld, and gives each hop's filter for D-12)

  It returns `{ Expression, Joins }`, built per D-7, and inlines `Via: 'Template'` targets recursively over base tables (D-24). It uses only dialect helpers plus `CONCAT`, `CASE`, `NULLIF`, `TRIM` and `IS NOT NULL`.

## 4. Tasks

Tasks run one after another, one implementer at a time in `--worktree current`, with one commit per task.

Rules for every task:

- Follow CLAUDE.md and the coding standards: strong types, no `any`, no unexplained `unknown`, PascalCase on public members, `this.ProviderToUse` and per-provider metadata on the server, `UUIDsEqual`/`NormalizeUUID` for IDs, typed errors, and short protected methods with JSDoc.
- Build every touched package (`cd packages/X && pnpm run build`) and run its tests (`pnpm test`).
- Every new guard gets a test that fails when the guard is removed.
- No `git add -A`. No push.
- Commit trailer: the implementer's own model, for example `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**T1: Schema and entity property.**
- Write `migrations/v6/V<now>__v6.3.x__Entity_RecordNameTemplate.sql` with the D-1 DDL and its extended property.
- Run `mj migrate`, then `mj codegen --skipfiles`, then `mj codegen --skipdb` on `MJ_RNT_ARM_A`.
- Commit the regenerated core files: `packages/MJCoreEntities/src/generated/**`, MJServer core generated resolvers, and the core Angular forms if they were regenerated. Do not commit host artifacts.
- Add `RecordNameTemplate` to `EntityInfo` with JSDoc.
- Leave the CodeGen tail out for now; T8 appends it.
- Verify: the MJCore, MJCoreEntities and MJServer builds pass, and `sqlcmd` shows both the column and its EntityField row.

**T2: Template model, SQL builder and result code (MJCore).**
- Implement §3.
- Unit tests in `packages/MJCore/src/__tests__/recordNameTemplate*.test.ts`:
  - every path form, the escapes, and the parse-error index
  - literal-only templates refused
  - unknown field, non-FK hop, a target with no name, a self-FK in both forms, a two-entity cycle, a three-entity cycle, and a plain column read inside a cycle (allowed)
  - depth and part limits, and a column path that reads a template column
  - D-7 SQL for 1, 2 and 3 parts with leading and trailing literals, plus the all-NULL CASE, for both `GetDialect('sqlserver')` and `GetDialect('postgresql')`
  - nested inline expansion over base tables
  - security context: a withheld part, and the derived-table filters
  - D-8 ignoring the template's own virtual column
  - getters not throwing on a bad template
  - `IsWithheldFor` for each D-11 cause
  - `IsEntityRecordNameLookupFailure`

**T3: CodeGen.**
- Implement D-17, D-23, D-24 and D-25, plus the D-3 refusal in `processEntityConfigs` and `VirtualEntityConfig.RecordNameTemplate`.
- Extract the per-FK join builder from `generateBaseViewJoins` into one protected method.
- Unit tests (CodeGenLib `__tests__`):
  - view pieces for the SQL Server and PostgreSQL providers from the same template
  - join reuse versus a new join
  - the collision alias
  - an FK name join to a template entity inlining the template, with no `vwT.RecordName`
  - a referencing entity that sorts before its target, which works because there is no view-on-view dependency
  - validation aborting with a named error and writing no view
  - a probe failure on the template entity and on an inlining referrer view keeping the existing views and fields; SQL Server emitting `CREATE OR ALTER` for builder-SQL views with no generation-time probe; a VirtualEntities template and a `BaseViewGenerated=0` template each giving a green run with no field sync, and a referrer of one getting no inlined join; a failed execution excluding its entities from the prune and from D-25 deletion; a non-empty template with a missing column deleting nothing
  - a cross-schema referrer selecting the target view column instead of inlining
  - field-sync SQL for a new field, a template-text-only change (description rewritten when auto), a conflicting pin (pre-flight), and a cleared template (field deleted, referrer join dropped, same run)
  - `VirtualEntities` compare-first sync
  - the `Entities[]` refusal
  - a run that fails on a template while regenerating a View-layer RLS entity's view still ends with the RLS wrapper present, exit code 1, and the named template failure in the run result; a non-template batch failure still fails the pass as today
  - PostgreSQL wave edges for multi-hop paths

**T4: Record-name API and security.**
- MJCore `databaseProviderBase.ts`: D-13 and D-12, with D-14 failure marking.
- Server providers: the D-11 union into the per-request denied set in the `GenericDatabaseProvider` enforcement points. List every point that was touched in the commit message.
- MJServer: D-21 (the resolver and REST), plus the server-side `MJ: Entities` save validation from D-22 (find the existing server subclass, for example `MJEntityEntityServer`).
- Unit tests:
  - chunking at the limit, input order, composite keys, mixed entities in one batch, an empty input, duplicates
  - a lowercase UUID input, and a mixed-case string key
  - a thrown query giving `Status 'Error'` for exactly that group
  - an empty result, and null key values
  - an API part withheld for each D-12 cause
  - a row-filter derived table with an unqualified column shared across relations
  - every enforcement point listed in D-11, found by grep and named in the commit message, with a restricted-user test each: RunView select list, ExtraFilter, OrderBy, user search, composite filter, view properties, dataset items, post-cache projection, single-record Load, related-row loads, BaseEntity hydration; for the template column and for a referrer FK name column (D-11 b)
  - the resolver making one provider call for N items, and still throwing on a denied entity (existing tests unchanged)
  - the REST endpoint returning the real name and refusing a denied entity
  - entity save validation: refusing a bad template when dirty, ignoring it when not dirty, and warning instead of refusing an unresolved field during a metadata push

**T5: Browser name cache.**
- `EntityRecordNameCache` plus `GraphQLDataProvider`, per D-15.
- Unit tests:
  - a saved source entity invalidating a dependent's names, and (in `LocalCacheManager`, MJCore tests) the dependent's and inlining referrers' RunView slots, in memory and in a persisted storage provider
  - a `remote-invalidate` (the second-instance path) doing the same
  - an invalidation during an in-flight fetch: the pre-save result is not stored, including on a first fetch with no entry and after an eviction; a caller arriving after the invalidation starts a new fetch
  - two callers separated by an `await` sharing one fetch
  - a failed refresh keeping the stale name, and a `FORBIDDEN` refetch dropping it
  - a two-entity batch where one entity is denied: the other entity's names are kept and returned, and only the denied entity's entries are dropped
  - renaming an `MJ: Entities` row invalidating `MJ: Entity Field Permissions` names (virtual-column provenance edge)
  - a `remote-invalidate` reaching the dependent cascade through `HandleRemoteInvalidateEvent`
  - a failure not being cached
  - `RequiresFullRefresh` marking everything stale
  - the off switch
  - listener disposal

**T6: Predictive Studio grid.**
- D-20.
- Unit tests:
  - the template subject, and no subject without a template FK part
  - failed versus empty
  - the retry cap
  - no ID seeding
  - the provider cache being used, with no local Map

**T7: Adopters, docs, changeset.**
- Write `metadata/entities/.record-name-templates.json` with the D-19 templates: `@lookup:MJ: Entities.Name=...` primary keys and no `sync` blocks.
- Run `mj sync push --dir=metadata --ci`, then revert the `sync` write-back lines.
- Docs:
  - `packages/CodeGenLib/README.md`: the template section, the metadata-before-CodeGen rule, and an `additionalSchemaInfo` virtual-entity example
  - `guides/MIGRATION_CODEGEN_WORKFLOW_GUIDE.md`
  - `packages/Angular/Generic/base-forms/README.md`
  - `guides/PREDICTIVE_STUDIO_GUIDE.md`
  - the MJCore README record-name section, if present

  Every code sample must compile.
- Write `.changeset/record-name-template.md` at `minor` (it has a migration and metadata), listing every package whose files changed. Run `npm run check:changeset`.

**T8: Final CodeGen and migrations.**
- Run a full `mj codegen` on `MJ_RNT_ARM_A`. The adopter views and their referrers' views regenerate, and the field sync is captured.
- Append the `CodeGen_Run_*.sql` output to the T1 migration, with the 50-blank-line separator and the generated-section header.
  - Exclude only unrelated regenerations, as migrations/CLAUDE.md allows, and say so in the header if any are excluded.
  - Delete the standalone run file.
- Repair the working database's checksum for the edited migration [F-026]: the CLI has no repair command, so run Skyway's library `Repair` from a one-off script in the scratchpad (not committed) against `MJ_RNT_ARM_A`, then confirm `mj migrate` reports nothing pending and no checksum mismatch.
- Commit the regenerated TypeScript.
- Run a second `mj codegen` and confirm it produces no diff.
- Run `node .github/scripts/check-migration-entityfield-sequence.mjs` and `npm run check:codegen-tail`.
- Produce `migrations-pg/v6/<same>.pg.sql` with the `pg-migrate-v2` skill, proven as that skill requires.

**T9: Integration bundle.**
- Create the deterministic bundle `ITnnn - Record Name Templates` in `packages/TestingFramework/integration-test-suite/src/checks/record-name-templates.checks.ts`, plus `metadata-optional/integration-test/tests/integration/.ITnnn-record-name-templates.json`, registered in "Integration Tests — Deterministic".
- It runs against the live database with the adopter metadata and checks:
  - RunView `RecordName` on `MJ: Application Roles` reads "<app name> · <role name>"
  - a referrer's FK name column (`MJ: Entity Action Params` → `MJ: Entity Actions`) shows the inlined template name
  - the nested `MJ: Entity Action Invocations` name
  - `GetEntityRecordNames`, set-based, for three records, a missing key and a lowercase UUID
  - a restricted seeded principal that cannot read `MJ: Roles`: the RunView column is withheld and the API returns only the application part; a restricted principal that cannot read `MJ: Actions` gets the `EntityAction` column withheld on `MJ: Entity Action Params`
  - the GraphQL transport for the same lookups
- Use existing seeded principals where they fit. Add role metadata in `metadata-optional/integration-test` only when none fits.

## 5. Final verification (coordinator, after T9)

1. Build with `pnpm run build` for every touched package, plus the MJAPI and MJExplorer builds.
2. Run the unit tests of every touched package and record pass, fail and skip counts.
3. Run `npm run check:guards`, `check:standards`, `check:ui`, `check:changeset`, `check:codegen-tail`, and the migration sequence check.
4. Clean room [F-016]: build a private database with the `bootstrap-clean-db` skill (migrations → sync push → CodeGen → deterministic tier), then run `node scripts/codegen-idempotency-check.mjs --stage warm-twice` against it.
5. Restart MJAPI on port 4101 with the new build. Run `pnpm run test:integration` (Deterministic) and `MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"`, using Gemini keys with no Anthropic key. Report the counts.
6. Database checks with `sqlcmd`:
   - the column exists
   - each adopter has a pinned `RecordName` field
   - `SELECT TOP 5 RecordName FROM __mj.vwApplicationRoles`
   - the `EntityAction` name column in `vwEntityActionParams`
7. Removal path on a real database: clear one adopter's template, run CodeGen once, and check that its column, its field and its referrer join are gone and that every view compiles. Then restore the template and run CodeGen once more. A second run must produce no diff.
8. Start MJExplorer on port 4211 and walk through it:
   - the `MJ: Application Roles` grid shows a sortable `RecordName`
   - the record tab shows the name
   - an Entity Action Param record links to its Entity Action by name
   - the Predictive Studio predictions grid shows names and no IDs
9. Commit on `record-name-template-a`. Do not push and do not open a pull request.

## 6. Out of scope

- Formatting directives in templates
- Indexed or searchable record names
- Synthetic grid columns for views CodeGen does not own
- The More Cheese `Member Renewal Signals` adoption, which belongs to another repo
