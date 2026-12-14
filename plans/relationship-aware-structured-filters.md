# Relationship-Aware Structured Filters, Rolling Dates & List Membership in MJ Core

## Status

- **Status:** Draft implementation PR targeting `next` — ships Phases 0, 1, and 2 (fail-closed hardening & `ng-filter-builder` input stability, core filter model + dual-dialect SQL compiler + runtime-compiled `MJ: User Views` + per-hop security, and Angular filter builder / View Config Panel authoring). Phase 3 (structured Smart Filter AI output) is deferred to a follow-up PR once the shared filter contract and UI land.
- **Base commit (branch point):** `fcd9228612c13eba3897bc0ba6cade7003b67b4c` (`origin/next`). All file:line citations in Background and Design were verified at `06256e18704` before branching.
- **Target packages:** `@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/generic-database-provider`, `@memberjunction/ng-filter-builder`, `@memberjunction/ng-entity-viewer`, `@memberjunction/ng-list-management`.
- **Related plans & guides:** [`guides/FILTER_BUILDER_AND_EVALUATION.md`](../guides/FILTER_BUILDER_AND_EVALUATION.md), [`plans/orm-improvements-ef-comparison.md`](orm-improvements-ef-comparison.md) (PR #6474), [`plans/alternate-base-views.md`](alternate-base-views.md) (PR #6022), [`plans/polymorphic-foreign-keys.md`](polymorphic-foreign-keys.md) (PR #4321), [`guides/ALTERNATE_BASE_VIEWS_GUIDE.md`](../guides/ALTERNATE_BASE_VIEWS_GUIDE.md), [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md).
- **Code ownership note:** `.github/CODEOWNERS` lists owners only for release-line governance and MJ Canon; no code owner is assigned to `packages/MJCore/src/generic/filters/`, `packages/GenericDatabaseProvider/`, `packages/MJCoreEntities/`, `packages/MJCoreEntitiesServer/`, `packages/Angular/Generic/filter-builder/`, or `packages/Angular/Generic/entity-viewer/`. Design sign-off should be requested from MJ Core maintainers before implementation begins.

---

## Overview

MemberJunction standardizes filter representation on a single portable JSON tree, `CompositeFilterDescriptor` (`packages/MJCore/src/generic/filters/filter.types.ts:40-43`), shared across parameterized `RunView` filters, persisted `MJ: User Views` (`FilterState`), in-memory evaluation, and the Angular `<mj-filter-builder>` component.

Today, that shared model compiles SQL predicates only against fixed literal values on a single entity's base view (`packages/MJCore/src/generic/filters/compositeFilterSQL.ts:405-417`). It cannot express:

1. **A condition on a related record**—such as *"users holding the `'UI'` role who have no `Record Changes` in the last 90 days"*, or *"people on the buying committee of a lost deal over \$75,000 with no Call activity in the last 90 days"*.
2. **A rolling / relative date window**—such as *"in the last 90 days"* or *"in the next 30 days"*—without baking a frozen date literal into `UserView.WhereClause`.
3. **Structured membership in or exclusion from an `MJ: List`**—which today is authored only as free SQL subqueries against `vwListDetails` (`metadata/prompts/templates/views/smart-filter-generation.template.md:69-83`) or via client-side string concatenation (`packages/MJCore/src/generic/listMembershipFilter.ts:16-27`).

This plan extends `CompositeFilterDescriptor` with three fail-closed, additive capabilities routed through one unified runtime-compilation gate (`RequiresRuntimeFilterCompilation`):

- **`RelatedFilterDescriptor`** (`{ related, quantifier, where }`): *"has any / has no related record matching these conditions"*, compiled to nested parameterized correlated `EXISTS` / `NOT EXISTS` on SQL Server and PostgreSQL with per-hop `CanRead`, field-level security, and row-level security.
- **`RelativeDateValue`** (`{ relative, amount, unit }`): typed rolling-date values resolved in TypeScript from a single clock instant and IANA time zone (`RunViewParams.TimeZone`, matching `Context.Today`; UTC when unset) per execution—never dialect-specific SQL date functions—bound as ordinary date parameters on both dialects.
- **`ListFilterDescriptor`** (`{ list: { listId }, quantifier }`): structured list inclusion/exclusion compiled to fail-closed dual-encoding `EXISTS` / `NOT EXISTS` joining `vwListDetails` and `vwLists` on `EntityID`.

All three preserve full backward compatibility with existing `UserView.FilterState` rows and maintain dual-runtime parity with `CompositeFilter.Evaluate`.

---

## Goals & Non-Goals

### Goals

1. **Extend the existing filter tree safely across versions.** Add `RelatedFilterDescriptor`, `ListFilterDescriptor`, and `RelativeDateValue` using shapes that unmodified SQL compilers reject fail-closed, harden `CompositeFilter.Evaluate` in Phase 0 so unmodified in-memory evaluation also fails closed, and keep every existing `UserView.FilterState` row, `RunViewParams.Filter` caller, and single-entity `CompositeFilter.Evaluate` call valid (`guides/FILTER_BUILDER_AND_EVALUATION.md:28, 79`).
2. **Same-row to-many semantics and multi-hop composition.** Bind all conditions inside one `RelatedFilterDescriptor` to the same related record (`any` or `none`), and compose multi-hop traversal by nesting related nodes up to a bounded depth.
3. **Portable, database-independent references.** Identify entity relationships by natural entity and field names rather than database-specific `EntityRelationship.ID` or raw `Entity.ID` UUIDs so filters survive `mj sync push` and cross-environment installs.
4. **Dialect-neutral rolling dates with deterministic clock semantics.** Resolve typed `RelativeDateValue` objects in code from one clock instant and IANA time zone (`RunViewParams.TimeZone`, matching `Context.Today`; UTC when unset) per query/evaluation—zero SQL date functions—so SQL Server, PostgreSQL, and in-memory `Evaluate` agree to the exact boundary.
5. **Fail-closed list inclusion and exclusion.** Compile `ListFilterDescriptor` for both `any` and `none` with mandatory pre-compile list validation (missing, deleted, wrong-entity, or unreadable list fails the entire run for both quantifiers), matching both bare and prefixed `RecordID` encodings.
6. **Dual-dialect parameterized SQL with full per-hop security.** Compile all structured nodes on SQL Server and PostgreSQL via `SQLDialect` identifier quoting and bound parameters, enforcing `CanRead`, field-level security, and row-level security on every traversed entity without weakening `ClientClauseScreen` for raw SQL.
7. **Unified fail-closed runtime view compilation.** Route `RequiresRuntimeFilterCompilation = HasRelatedFilters || HasRelativeDateValues || HasListFilters` through one runtime compilation gate (`WhereClause = '1 = 0'`, runtime compilation in `executeRunViewCore` and `RenderViewWhereClause`, conditional `FilterState` fingerprinting, and SmartCache bypass).
8. **Phased, regression-free delivery.** Fix upstream `@memberjunction/ng-filter-builder` defects and harden `Evaluate`/`LocalCacheManager` first (Phase 0), then ship the core contract, compiler, runtime view path, and dual-dialect parity/security tests (Phase 1), followed by Filter Builder UI (Phase 2) and non-regressing structured Smart Filter output (Phase 3).

### Non-Goals

- **Counts and aggregate quantifiers (`>= N` related rows, `SUM(...) > X`).** Deferred so Phase 1 stays strictly `EXISTS` / `NOT EXISTS` semi-joins; the `quantifier` field leaves room for future count/aggregate forms without breaking existing JSON.
- **Structured saved-view reference nodes (`"in view Y"`).** Deferred as a named Non-Goal for two reasons: (1) naive `FilterState` inlining does not work when view `Y` uses an `AlternateBaseView`, `SmartFilterWhereClause`, or `CustomWhereClause`, and (2) copying `Y.FilterState` by value breaks live propagation when `Y` is edited. Combining criteria from multiple related entities is already covered by nesting/combining `RelatedFilterDescriptor` nodes in one view, and Phase 1's `RenderViewWhereClause` update keeps existing `{%UserView "Y"%}` template composition working when `Y` uses runtime-compiled filters. The `FilterNode` union leaves room for a future `{ view: { viewId }, quantifier }` node compiled via correlated `EXISTS` on `Y`'s effective base view.
- **Composite primary keys on `ListFilterDescriptor`.** Phase 1 enforces single-column primary keys on `ListFilterDescriptor` (matching `RenderViewWhereClause` at `GenericDatabaseProvider.ts:6666`). Composite-key list filtering (`ng-list-detail-grid.component.ts:316-338`) can be added later without changing the JSON shape.
- **Calendar-aware rolling units beyond `'days'` (`'months'`, `'quarters'`, `'years'`, fiscal calendars, or per-user timezone conversion).** Phase 1 ships `unit: 'days'` (`1..3650`) on UTC calendar-day boundaries; `unit` is typed as a string union so `'weeks' | 'months' | 'years'` can be added cleanly later.
- **Polymorphic target allow-lists (`EntityField.PolymorphicKey` and `EntityFieldPolymorphicTarget`).** Already designed in `plans/polymorphic-foreign-keys.md:217-245` (`D4`); this plan consumes existing `EntityField.EntityIDFieldName` metadata without adding those tables.
- **Spatial / geo predicates.** Out of scope for the relational filter compiler (`plans/geo-features/geo-features.md` governs spatial filtering).
- **Weakening raw-SQL screening (`ClientClauseScreen`).** `AssertClauseUsesEntityBaseViews` and `AssertUnscopedRead` (`packages/GenericDatabaseProvider/src/clientClauseScreen.ts:190-222, 623-655`) remain unchanged for `ExtraFilter`, `OrderBy`, and raw stored `WhereClause`.
- **Adding a new `EntityRelationship.Type` value.** `CK_EntityRelationship_Type` permits `'One To Many'` and `'Many To Many'` (`migrations/v5/B202602151200__v5.0__Baseline.sql:71797`), and `plans/polymorphic-foreign-keys.md:194-215` (`D3`) already ruled that polymorphic links are declared on `EntityField.EntityIDFieldName`.

---

## Background

### 1. The Filter Model Today

MemberJunction's filter contract is defined once in `packages/MJCore/src/generic/filters/filter.types.ts:13-70` and documented in `guides/FILTER_BUILDER_AND_EVALUATION.md` ("One JSON, three runtimes", PR #4185 and PR #6474):

- **Parameterized SQL (`RunViewParams.Filter`):** `CompositeFilterSQLCompiler.Compile` (`packages/MJCore/src/generic/filters/compositeFilterSQL.ts:116-152`) emits dialect-quoted SQL with bound parameters (`@f0`, `@f1`, ... on SQL Server; `$1`, `$2`, ... on PostgreSQL) and enforces field-level security via `FieldSecurityError`. `GenericDatabaseProvider.CompileStructuredRunViewFilter` (`packages/GenericDatabaseProvider/src/GenericDatabaseProvider.ts:4969-4987`, called at `:5328` and `:7352`) compiles `params.Filter` server-side without passing it through `ClientClauseScreen`.
- **Literal SQL (`MJ: User Views`):** `MJUserViewEntityExtended.GenerateWhereClauseFromFilterState` (`packages/MJCoreEntities/src/custom/MJUserViewEntityExtended.ts:766-782`) calls `CompositeFilterSQLCompiler.CompileLiteral` with `allowSourcePrefix: true` and `coerceNullBooleanToFalse: true`, persisting literal SQL in `UserView.WhereClause`.
- **In-memory evaluation:** `CompositeFilter.Evaluate(context)` (`packages/MJCore/src/generic/filters/compositeFilter.ts:133-216`) walks the same tree against `FilterEvalContext = Record<string, Record<string, unknown> | null | undefined>` (`:23`)—strictly **one record per source key**. `BaseEngine` (`packages/MJCore/src/generic/baseEngine.ts:2142-2188`) and `LocalCacheManager` (`packages/MJCore/src/generic/localCacheManager.ts:2163, 2517-2527, 2595`) call `Evaluate({ '': row })` to maintain engine arrays and cache slots on save events.

Two gaps were explicitly left open in PR #6474 (`plans/orm-improvements-ef-comparison.md:198, 355-356`):

1. **Multi-source SQL refusal:** `CompositeFilterSQLCompiler.resolveField` (`compositeFilterSQL.ts:405-417`) rejects any dotted `Source.Field` whose source does not match the root entity: *"Related-entity Source.Field filters are only supported for in-memory evaluation."*
2. **Stored literal `WhereClause` vs. runtime compilation:** `plans/orm-improvements-ef-comparison.md:198, 355` left open whether `UserView` should continue persisting literal `WhereClause` SQL or compile `FilterState` at runtime with parameters.

### 2. What Metadata Exists Today (One Hop at a Time)

MJ already carries single-hop relationship metadata, yet nothing composes hops or defines to-many filter semantics:

- **One-to-many & forward foreign keys:** `EntityInfo.Fields` (`RelatedEntity`, `RelatedEntityFieldName`, `IsSoftForeignKey` at `packages/MJCore/src/generic/entityInfo.ts:1317`) and `EntityInfo.RelatedEntities` (`:5114-5116`). Many-to-many (`JoinView`) and transitive organic-key bridges (`TransitiveObjectName`) have single-step SQL helpers (`BuildRelationshipViewParams` at `:6100-6149`, `buildTransitiveOrganicKeyFilter` at `:6322-6350`), but no shipped metadata rows in MJ Core or the installed BizApps Open Apps use either mechanism.
- **Polymorphic pairs (`EntityID` + `RecordID`):** `EntityField.EntityIDFieldName` is MJ's declared polymorphic predicate (`metadata/CLAUDE.md:99-123`; `plans/polymorphic-foreign-keys.md:194-215`). At commit `06256e18704`, `metadata/entities/.polymorphic-fk-entity-fields.json` declares **`EntityIDFieldName` on 79 fields across 67 core entities** (3 additional field entries in that file do not set `EntityIDFieldName`), and downstream Open Apps declare additional pairs such as `Activity Links.RecordID -> EntityID`. CodeGen indexes `(EntityIDFieldName, FieldName)` pairs (`packages/CodeGenLib/src/Database/codeGenDatabaseProvider.ts:896-933`), and `BuildSoftLinkDependencySQL` (`packages/SQLServerDataProvider/src/SQLServerDataProvider.ts:1902-1969`; `packages/PostgreSQLDataProvider/src/PostgreSQLDataProvider.ts:808-845`) builds single-record dependency queries matching both canonical (`ID|<guid>`) and bare (`<guid>`) encodings. Nothing in MJ compiles a set-level `EXISTS` filter from `EntityIDFieldName`.
- **IS-A inheritance:** `EntityInfo.ParentEntityInfo`, `ChildEntities`, and `AllDescendantEntities` (`packages/MJCore/src/generic/entityInfo.ts:5450-5625`). `EntityInfo.RelatedEntities` (`:5114-5116`) returns only an entity's own `EntityRelationship` rows and does not merge child-entity relationships; CodeGen hides IS-A child tabs on parent forms (`packages/CodeGenLib/src/Angular/angular-codegen.ts:1005-1014`).
- **Existing SQL composition mechanisms:** `ALTERNATE_BASE_VIEWS_GUIDE.md:151-166` (PR #6022) defines Layered Base Views for fixed cross-hop columns and Alternate Base Views for governed row subsets; PR #6642 lets Lists refresh from Approved parameterized `MJ: Queries` or a single `SourceViewID`; Issue #552 introduced `{%UserView "<id>"%}` substitution in `RenderViewWhereClause` (`GenericDatabaseProvider.ts:6640-6692`). None allow end users or agents to compose ad-hoc related-record filters in the shared filter tree.

### 3. Smart Filter, List Subqueries & Raw-SQL Screening Today

`MJUserViewEntityServer.GenerateSmartFilterWhereClause` (`packages/MJCoreEntitiesServer/src/custom/MJUserViewEntityServer.server.ts:338-535`) bypasses `CompositeFilterDescriptor`: it feeds `BuildRelatedViewsDescription` (`:492-535`, a 1-hop text dump of `entityInfo.Fields` FKs and `entityInfo.RelatedEntities`) to an LLM and stores raw SQL in `WhereClause`.

Exercising this mechanism against multi-entity prompts exposes structural failure classes inherent to LLM-authored raw SQL:

1. **Multi-hop blindness & column hallucination:** Because `BuildRelatedViewsDescription` stops at one hop, entities two hops away (or reached via an IS-A child) have no column metadata in the prompt; the model invents schema, view, or column names, or picks the wrong 1-hop relationship when multiple links exist.
2. **Forbidden SQL constructs:** The model emits set operations such as `UNION` across multiple FK columns, which `ValidateUserProvidedSQLClause` (`GenericDatabaseProvider.ts:5416`) refuses.
3. **Row-level security refusal:** Stored `WhereClause` passes through `ScreenStoredViewWhereClause` (`GenericDatabaseProvider.ts:5410, 6615-6619`) and `ClientClauseScreen.AssertUnscopedRead` (`clientClauseScreen.ts:623-655`), which refuses any client subquery touching an entity with active row-level security (`:645`), denied read fields (`:650`), or `PostRunView` hooks (`:640`).
4. **Free-SQL list membership & cache invalidation:** `metadata/prompts/templates/views/smart-filter-generation.template.md:69-83` already teaches Smart Filter to write free SQL `ID IN (SELECT RecordID FROM {{ listsSchema }}.vwListDetails ...)` (by ID and by Name), and `RunViewResolver.ts:190-195, 353-358` / `graphQLDataProvider.ts:1602-1608` introduced `BypassCache` specifically because the server cache invalidator cannot follow cross-entity subqueries against `vwListDetails`. Meanwhile `ListOperations.ComputeSetOp` (`packages/Lists/server/src/ListOperations.ts:236-292`) performs one-shot list set operations, whereas a refreshing list (`ListRefreshSource.CurrentDefinitionAsync`, `packages/Lists/server/src/ListRefreshSource.ts:64-68`) refreshes from only a single `SourceViewID` or `SourceQueryID`—so a refreshing list cannot exclude members of another list unless the source view itself expresses list exclusion.
5. **Non-editable output:** Raw SQL in `SmartFilterWhereClause` cannot be edited in `<mj-filter-builder>`.

### 4. Unmet Contract Gaps Inside MJ Core & `@memberjunction/ng-filter-builder`

Even before any Open App builds on top of `CompositeFilterDescriptor`, MJ's own codebase reveals four structural gaps that this plan closes together:

- **One JSON, three runtimes—broken for related data:** `guides/FILTER_BUILDER_AND_EVALUATION.md:28, 79` establishes a single filter contract across UI, in-memory evaluation, and SQL, yet `CompositeFilterSQLCompiler` refuses related-entity fields (`compositeFilterSQL.ts:405-417`), `CompositeFilter.Evaluate` supports only a single flat object per source key (`compositeFilter.ts:23`), and `plans/orm-improvements-ef-comparison.md:355-356` explicitly left view filters and related-entity fields open for a follow-on design.
- **No structured rolling-date value anywhere in MJ:** Searching `packages/MJCore/src/generic/filters/`, `packages/Angular/Generic/filter-builder/`, `packages/MJCoreEntities/`, `packages/Scheduling/`, and `packages/Angular/Generic/entity-viewer/` confirms MJ has zero structured relative-date value or operator model today (`filter-rule.component.ts:969-971, 1024-1032` binds only fixed ISO date strings via `<input type="date">`). Any view with a rolling window (*"in the last 30 days"*) must therefore drop out of `FilterState` into dialect-specific SQL (`DATEADD` / `INTERVAL`).
- **Two live bugs blocking `<mj-filter-builder [Sources]>`:** `FilterBuilderComponent.EffectiveFields` (`filter-builder.component.ts:219-230`) allocates a fresh array on every Angular change-detection cycle, resetting `FilterRuleComponent.ActiveSourceKey` (`filter-rule.component.ts:307-313`), and `ngOnChanges` on both components (`filter-builder.component.ts:240-247`; `filter-rule.component.ts:299-303`) checks only deprecated camelCase `'filter'` keys while ignoring canonical PascalCase `[Filter]` and `[Sources]` bindings—leaving `[Sources]` with zero production callers in MJ.
- **Stale-slot gap in `LocalCacheManager`:** `LocalCacheManager.applyEntityChanges` (`packages/MJCore/src/generic/localCacheManager.ts:2130-2135`) catches exceptions thrown while maintaining a cache slot, logs via `LogError`, and leaves the slot un-invalidated (stale until TTL)—an existing weakness fixed in Phase 0 alongside fail-closed `Evaluate` hardening.

---

## Architecture / Design

### Decisions

| ID | Decision | Rationale | Precedent |
|---|---|---|---|
| **D1** | **Add `RelatedFilterDescriptor` inside `CompositeFilterDescriptor.filters` with shape `{ related, quantifier, where: CompositeFilterDescriptor }`.** | Preserves MJ's single filter tree while avoiding top-level `logic`/`filters` so unmodified SQL compilers reject the node fail-closed (see Version Skew below). Existing `FilterState` rows remain valid unchanged. | `CompositeFilterDescriptor` (`filter.types.ts:40-43`); `FILTER_BUILDER_AND_EVALUATION.md:28, 79`. |
| **D2** | **Contain version skew via fail-closed node/value shapes and Phase 0 hardening of `CompositeFilter.evaluateNode`/`evaluateRule`.** | Unmodified `Compile`/`CompileLiteral` throw on `{ related, quantifier, where }`, `{ list, quantifier }`, and `{ relative, amount, unit }` on date fields; Phase 0 hardens `compositeFilter.ts:166-185` to throw on unrecognized nodes and non-`Date` object values ahead of Phase 1. | `compositeFilterSQL.ts:241-277, 496-518`; `compositeFilter.ts:166-185`. |
| **D3** | **Support quantifiers `'any'` and `'none'` in Phase 1; defer counts and aggregates.** | Covers positive (`EXISTS`) and negative (`NOT EXISTS`) matching with standard semi-join plans on both dialects; leaves `quantifier` open for future count/aggregate extensions. | `recordAccessTemplateCompiler.ts:223-300` (`EXISTS` / `NOT EXISTS` semi-joins). |
| **D4** | **Evaluate all conditions inside `node.where` against the same related row.** | Makes same-row binding (*"Lost AND > \$75k on one deal"*) explicit; sibling `RelatedFilterDescriptor` nodes independently match different rows of the same relation. | Correlated `EXISTS` subquery semantics (`recordAccessTemplateCompiler.ts:223-300`). |
| **D5** | **Reference relationships by natural entity name and field name (`reverse`, `forward`, `polymorphic`)—never `EntityRelationship.ID` or raw `Entity.ID`.** | CodeGen mints a random `EntityRelationship.ID` per run (`manage-metadata.ts:5250, 5258-5264`, issue `#4053`), and `mj sync push` does not rewrite UUIDs inside opaque `FilterState` JSON. | Natural-key guard (`manage-metadata.ts:5258-5265`); `CloneConfigValidator.ts:292-304`. |
| **D6** | **Compose multi-hop chains by nesting `RelatedFilterDescriptor` inside `where.filters`, bounded by `DefaultMaxRelatedDepth = 4` (`HardMaxRelatedDepth = 8`).** | No path-string mini-language; supports predicates on intermediate tables; maps 1:1 to nested correlated `EXISTS` with bounded plan depth. | Recursive `CompositeFilterDescriptor` (`filter.types.ts:40-43`); `DefaultMaxInValues = 500` (`compositeFilterSQL.ts:111`). |
| **D7** | **Traverse IS-A relationships via explicit hops (`ID -> ID` `EntityRelationship`) in Phase 1; defer parent-to-child relationship folding to Open Question 2.** | Works immediately using CodeGen's existing IS-A `One To Many` rows with zero change to `EntityInfo.RelatedEntities` or generated form tabs (`angular-codegen.ts:1005-1014`). | `EntityInfo.ChildEntities` / `AllDescendantEntities` (`entityInfo.ts:5468, 5606-5625`). |
| **D8** | **Compile related hops to parameterized correlated `EXISTS` / `NOT EXISTS` using `SQLDialect.QuoteIdentifier`, aliases `_mj_r0..N`, qualified outer relation, and dual-encoding polymorphic matching.** | Avoids a breaking outer alias, works with `AlternateBaseView` (`resolveEffectiveBaseViewTarget`), disables unsafe `CanCountFromBaseTable` rewrites (`:4154`), and matches both `RecordID` encodings on SQL Server and PostgreSQL. | `RewriteRLSClauseForTargetRelation` (`rlsEnforcementDriver.ts:1266`); `BuildSoftLinkDependencySQL` (`SQLServerDataProvider.ts:1902-1969`, `PostgreSQLDataProvider.ts:808-845`). |
| **D9** | **Enforce per-hop `CanRead`, FLS, protected-entity refusal, and RLS inside the compiler; keep `ClientClauseScreen` untouched for raw SQL.** | Server-compiled structured filters apply each hop's real RLS (skipping Role RLS only when native/view RLS is verified healthy) without weakening raw-SQL screening. | `CompileStructuredRunViewFilter` (`GenericDatabaseProvider.ts:4969-4987`); `shouldSkipAppLayerRoleRLSForVerifiedNativeRead` (`:1169-1246`); `clientClauseScreen.ts:564-594, 623-655`. |
| **D10** | **Route `RequiresRuntimeFilterCompilation = HasRelatedFilters \|\| HasRelativeDateValues \|\| HasListFilters` through one runtime view-compilation gate (`WhereClause = '1 = 0'`), covering `RenderViewWhereClause` and `ComputeUserViewFingerprintAsync`.** | Enforces per-viewer permissions/RLS and live rolling-date cutoffs dynamically, guarantees unmodified `WhereClause` readers match zero rows instead of all rows, and keeps `SOURCE_CHANGED` fingerprints accurate. | Open question in `plans/orm-improvements-ef-comparison.md:198, 355`; `approvals.ts:163-175`; `ListOperations.ts:787-818`. |
| **D11** | **In-memory `Evaluate(context, options?)` supports related row arrays, `listMemberships`, and deterministic `options.now`, throwing fail-closed when required context is absent.** | Enables PR #6474 dual-runtime parity tests (`orm-improvements-ef-comparison.md:334`) with zero in-memory-only metadata stored in `FilterState`; `BaseEngine`/`LocalCacheManager` fall back cleanly on save events. | `orm-improvements-live-db.integration.test.ts:702-714`; `baseEngine.ts:2177-2188`. |
| **D12** | **Serialize all new node/value kinds in `CanonicalCompositeFilterKey` and bypass root-only SmartCache freshness whenever `RequiresRuntimeFilterCompilation` is true.** | Prevents cache-key collisions (`compositeFilterSQL.ts:619-658`) and prevents serving stale rows when a related entity, list membership, or rolling-date clock advances while root `maxUpdatedAt` does not. | `CanonicalCompositeFilterKey` (`compositeFilterSQL.ts:597-660`); `AlternateBaseView` bypass (`GenericDatabaseProvider.ts:7176-7178`); `BypassCache` cross-entity precedent (`RunViewResolver.ts:190-195, 353-358`; `graphQLDataProvider.ts:1602-1608`). |
| **D13** | **Add typed `RelativeDateValue` (`{ relative: 'last' \| 'next', amount, unit: 'days' }`) resolved in code via `ResolveContextToken('Context.Today', ...)` from one clock instant and IANA time zone (`options.now ?? new Date()`, `options.timeZone ?? 'UTC'`), bound as a `Date` parameter.** | Zero dialect date functions (`GETUTCDATE`/`NOW`/`DATEADD`/`INTERVAL`), consistent with `Context.Today` / `RunViewParams.TimeZone`, identical results on SQL Server, PostgreSQL, and `Evaluate`, and fail-closed on unmodified `Compile`/`CompileLiteral`. | `contextTokens.ts:217-239` (`ResolveContextToken`); `compositeFilterSQL.ts` (strict `Date` coercion). |
| **D14** | **Add `ListFilterDescriptor` (`{ list: { listId }, quantifier: 'any' \| 'none' }`) compiled to fail-closed dual-encoding `EXISTS` / `NOT EXISTS` joining `vwListDetails` and `vwLists` on `EntityID`, enforcing single-column PKs and entity-level `CanRead` + row filters.** | Replaces free SQL list subqueries in Smart Filter with a metadata-checked, by-ID node; fails the whole run on missing/deleted/wrong-entity lists for **both** `any` and `none`; matches both bare and prefixed `RecordID` encodings without conversion errors. | `listMembershipFilter.ts:16-27`; `smart-filter-generation.template.md:69-83`; `compositeKey.ts:519-520`; `ng-list-detail-grid.component.ts:316-338`; `RunViewResolver.ts:190-195`. |
| **D15** | **Ship Filter Builder UI (Phase 2) and non-regressing Smart Filter structured output (Phase 3) as later layers; Phase 3 routes related hops, rolling dates, and lists to `FilterState` and falls back to SQL only for unsupported capabilities.** | Isolates core compiler risk in Phase 1 and guarantees Phase 3 never removes working Smart Filter support for `{%UserView%}`, aggregates/counts, geo, or custom SQL expressions. | `EntityRelationship.DisplayName` (`entityInfo.ts:72-76`); `smart-filter-generation.template.md`. |

---

### Version Skew Analysis (D1, D2, D13 & D14)

How **unmodified** code at `06256e18704` behaves when handed each new construct:

| Unmodified Reader (`06256e18704`) | `RelatedFilterDescriptor` `{ related, quantifier, where }` *(vs. rejected top-level `logic`/`filters`)* | `ListFilterDescriptor` `{ list, quantifier }` | `RelativeDateValue` `{ relative, amount, unit }` on a `Date` field |
|---|---|---|---|
| `CompositeFilterSQLCompiler.Compile` (`compositeFilterSQL.ts:241-277, 496-518`) | `IsCompositeFilter` = `false`, `IsSimpleFilter` = `false` → **throws** at `:274` (`Invalid filter entry inside group`). **Fail-closed.** *(Top-level `logic`/`filters` would fail open/inverted on colliding column names.)* | **Throws** at `:274`. **Fail-closed.** | `coerceScalarValue` (`:496-518`) sees plain object, not `Date`/`string`/`number` → **throws** at `:517` (`Invalid date filter value`). **Fail-closed.** |
| `CompositeFilterSQLCompiler.CompileLiteral` (`compositeFilterSQL.ts:241-277, 496-518`) | **Throws** at `:274`. **Fail-closed.** | **Throws** at `:274`. **Fail-closed.** | **Throws** at `:517`. **Fail-closed.** |
| `CompositeFilter.Evaluate` (`compositeFilter.ts:166-185, 229-293`) | `evaluateRule` `:182` `if (!rule?.field) return true;` → **fail-open** on unmodified `@memberjunction/core`. **Closed in Phase 0.** | Same `:182` → **fail-open** on unmodified `@memberjunction/core`. **Closed in Phase 0.** | `compareOrdered` (`:282-292`) coerces object to `"[object object]"` and `neq` (`:243`) returns `true` for every non-null date → **fail-open** on unmodified `@memberjunction/core`. **Closed in Phase 0.** |
| `CanonicalCompositeFilterKey` (`compositeFilterSQL.ts:619-658`) | Drops unknown child → **key collision** on unmodified `@memberjunction/core`. | Drops unknown child → **key collision** on unmodified `@memberjunction/core`. | `canonicalizeValue` (`:648-656`) sorts object keys recursively → **already canonical, zero collision**. |
| `@memberjunction/ng-filter-builder` (`filter-rule.component.ts:1024-1032`) | Unknown group child ignored/unrendered. | Unknown group child ignored/unrendered. | `GetDateInputValue` catches `RangeError` and renders empty `<input type="date">` (no crash; Phase 2 adds Fixed/Relative toggle). |
| Strict-schema JSON consumer (e.g., Zod `.strict()`) | Rejects unknown keys on parse. **Fail-closed.** | Rejects unknown keys on parse. **Fail-closed.** | Rejects non-scalar object `value` on parse. **Fail-closed.** |

**Result & containment:** Choosing `{ related, quantifier, where }`, `{ list, quantifier }`, and typed object `{ relative, amount, unit }` makes every unmodified SQL compiler (`Compile` and `CompileLiteral`) and every strict-schema consumer fail closed. The two unmodified in-memory fail-open paths in `CompositeFilter`—unknown filter nodes at `compositeFilter.ts:182` and non-`Date` plain-object values at `compositeFilter.ts:229-293`—are both closed in **Phase 0** ahead of Phase 1. Even though MJ's own monorepo packages release together in one fixed changeset group (`VERSIONING.md:85`), an Open App bundle or an older client can still carry its own copy of `@memberjunction/core` against a newer database (see Open Question 8).

---

### Data Shape (`packages/MJCore/src/generic/filters/filter.types.ts`)

TypeScript types and type-guard functions use PascalCase; JSON wire keys match the lowercase convention of `FilterDescriptor` (`field`, `operator`, `value`) and `CompositeFilterDescriptor` (`logic`, `filters`) (see Open Question 1):

```typescript
export type RelatedFilterQuantifier = 'any' | 'none';

/**
 * Portable relationship reference resolved against entity metadata by natural names
 * (never EntityRelationship.ID or raw Entity.ID).
 */
export type RelatedFilterReference =
    | {
          /** Reverse 1:N / IS-A link: relatedEntity.<joinField> = parent.<entityKeyField ?? PK> */
          kind: 'reverse';
          relatedEntity: string;
          joinField: string;
          entityKeyField?: string;
      }
    | {
          /** Forward N:1 link (including IsSoftForeignKey): current.<field> = relatedEntity.<RelatedEntityFieldName> */
          kind: 'forward';
          field: string;
          relatedEntity?: string;
      }
    | {
          /** Polymorphic reverse link via EntityField.EntityIDFieldName */
          kind: 'polymorphic';
          relatedEntity: string;
          recordIdField: string;
      };

export interface RelatedFilterDescriptor {
    related: RelatedFilterReference;
    quantifier: RelatedFilterQuantifier;
    /** Nested filter tree evaluated against a single related row. */
    where: CompositeFilterDescriptor;
}

export interface ListFilterReference {
    /** MJ: Lists.ID (UUID). Verified at compile time against the root entity's EntityID. */
    listId: string;
}

export interface ListFilterDescriptor {
    list: ListFilterReference;
    /** 'any' = record is in the list; 'none' = record is not in the list. */
    quantifier: RelatedFilterQuantifier;
}

export type RelativeDateDirection = 'last' | 'next';
export type RelativeDateUnit = 'days';

/**
 * Typed rolling-date value for Date fields. Resolved in TypeScript from a single UTC
 * calendar-day anchor per query/evaluation (never via SQL dialect date functions).
 */
export interface RelativeDateValue {
    relative: RelativeDateDirection;
    /** Positive integer in [1, 3650]. */
    amount: number;
    unit: RelativeDateUnit;
}

export type FilterNode =
    | FilterDescriptor
    | CompositeFilterDescriptor
    | RelatedFilterDescriptor
    | ListFilterDescriptor;

export interface CompositeFilterDescriptor {
    logic: FilterLogic;
    filters: FilterNode[];
}
```

Type guards & helpers:
- `IsRelatedFilter(node): node is RelatedFilterDescriptor` checks `'related' in node && 'quantifier' in node && 'where' in node`.
- `IsListFilter(node): node is ListFilterDescriptor` checks `'list' in node && 'quantifier' in node && !('where' in node)`.
- `IsRelativeDateValue(value): value is RelativeDateValue` checks plain object with `relative` in `('last' | 'next')`, integer `amount` in `1..3650`, and `unit === 'days'`.
- Because neither `RelatedFilterDescriptor` nor `ListFilterDescriptor` has top-level `logic`/`filters`/`field`, `IsCompositeFilter`, `IsSimpleFilter`, `IsRelatedFilter`, and `IsListFilter` are mutually exclusive.
- `HasRelatedFilters(node)`, `HasRelativeDateValues(node)`, `HasListFilters(node)`, and the single unified gate:
  ```typescript
  export function RequiresRuntimeFilterCompilation(node: FilterNode | CompositeFilter | null | undefined): boolean {
      return HasRelatedFilters(node) || HasRelativeDateValues(node) || HasListFilters(node);
  }
  ```
- `RelatedFilterContextKey(ref: RelatedFilterReference): string` deterministically derives the in-memory `FilterEvalContext` key from `ref` (e.g., `reverse:MJ: User Roles:UserID`, `forward:RoleID`, `polymorphic:MJ: Record Changes:RecordID`) so zero in-memory-only property is stored in user JSON.
- `metadata/entities/JSONType-interfaces/IFilterState.ts` is updated in lockstep so CodeGen's `FilterStateObject` reflects `RelatedFilterDescriptor`, `ListFilterDescriptor`, and `RelativeDateValue`.

#### Example 1 — Core MJ Entities (`MJ: Users` with role `'UI'`, no `Record Changes` in the last 90 days, and not in an exclusion `MJ: List`)

```json
{
  "logic": "and",
  "filters": [
    {
      "related": { "kind": "reverse", "relatedEntity": "MJ: User Roles", "joinField": "UserID" },
      "quantifier": "any",
      "where": {
        "logic": "and",
        "filters": [
          {
            "related": { "kind": "forward", "field": "RoleID", "relatedEntity": "MJ: Roles" },
            "quantifier": "any",
            "where": {
              "logic": "and",
              "filters": [{ "field": "Name", "operator": "eq", "value": "UI" }]
            }
          }
        ]
      }
    },
    {
      "related": { "kind": "polymorphic", "relatedEntity": "MJ: Record Changes", "recordIdField": "RecordID" },
      "quantifier": "none",
      "where": {
        "logic": "and",
        "filters": [
          { "field": "ChangedAt", "operator": "gte", "value": { "relative": "last", "amount": 90, "unit": "days" } }
        ]
      }
    },
    {
      "list": { "listId": "11111111-2222-3333-4444-555555555555" },
      "quantifier": "none"
    }
  ]
}
```

#### Example 2 — Multi-App CRM Scenario (`bizapps-common` + `bizapps-sales`: `People` on the buying committee of a Lost deal > \$75,000, with no Call activity in the last 90 days, excluding a Do-Not-Contact `MJ: List`)

```json
{
  "logic": "and",
  "filters": [
    {
      "related": { "kind": "reverse", "relatedEntity": "MJ_BizApps_Sales: Sales Contacts", "joinField": "ID" },
      "quantifier": "any",
      "where": {
        "logic": "and",
        "filters": [
          {
            "related": { "kind": "reverse", "relatedEntity": "MJ_BizApps_Sales: Deal Contact Roles", "joinField": "SalesContactID" },
            "quantifier": "any",
            "where": {
              "logic": "and",
              "filters": [
                {
                  "related": { "kind": "forward", "field": "DealID", "relatedEntity": "MJ_BizApps_Sales: Deals" },
                  "quantifier": "any",
                  "where": {
                    "logic": "and",
                    "filters": [
                      { "field": "DealStatusType", "operator": "eq", "value": "Lost" },
                      { "field": "Amount", "operator": "gt", "value": 75000 }
                    ]
                  }
                }
              ]
            }
          }
        ]
      }
    },
    {
      "related": { "kind": "polymorphic", "relatedEntity": "MJ_BizApps_Common: Activity Links", "recordIdField": "RecordID" },
      "quantifier": "none",
      "where": {
        "logic": "and",
        "filters": [
          {
            "related": { "kind": "forward", "field": "ActivityID", "relatedEntity": "MJ_BizApps_Common: Activities" },
            "quantifier": "any",
            "where": {
              "logic": "and",
              "filters": [
                { "field": "ActivityType", "operator": "eq", "value": "Call" },
                { "field": "StartedAt", "operator": "gte", "value": { "relative": "last", "amount": 90, "unit": "days" } }
              ]
            }
          }
        ]
      }
    },
    {
      "list": { "listId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
      "quantifier": "none"
    }
  ]
}
```

---

### Rolling Dates: Clock Rule & Compilation (D13)

1. **Clock rule:**
   - **Whose `"now"`:** The server captures a single `const compileNow = new Date()` once at the entry of `CompileStructuredRunViewFilter` / `executeRunViewCore` and passes `{ now: compileNow }` into `CompositeFilterSQLCompiler.Compile`. Every relative-date condition inside the same query (including nested hops and `RenderViewWhereClause` inner views) shares that exact instant so two rules in one query can never straddle UTC midnight or differ by milliseconds. Callers and tests may supply an explicit `options.now` to `Compile` and `Evaluate`.
   - **Time zone & boundary:** **Calendar-day start (`00:00:00.000Z`) in `RunViewParams.TimeZone` (matching `Context.Today`; `'UTC'` when unset)**. Given `now` and optional `timeZone`, `ResolveRelativeDateValue(val, now, timeZone)` delegates to `ResolveContextToken('Context.Today', { Amount: offset, Unit: 'day' }, { Now: now, TimeZone: timeZone })` (`contextTokens.ts:217-239`) and returns `new Date(\`${calendarDate}T00:00:00.000Z\`)`, throwing on invalid IANA zones identically to `Context.Today`.
   - **Operators & validation:** Valid only on `TSType === 'Date'` fields with ordered/equality/range operators (`gte`, `gt`, `lte`, `lt`, `eq`, `neq`, `between`); throws on non-Date fields or invalid `amount` (outside integer `1..3650`). In `Compile`, the resolved `Date` is bound as a standard parameter (`@fN` / `$N`)—zero SQL date functions (`GETUTCDATE`, `NOW()`, `DATEADD`, `INTERVAL`). `CompileLiteral` refuses `RelativeDateValue` fail-closed so a rolling window can never be silently frozen into static literal SQL.
   - **Views without related nodes:** A single-entity saved view containing a `RelativeDateValue` triggers `RequiresRuntimeFilterCompilation = true`, so it automatically takes the exact same runtime-compile path (`WhereClause = '1 = 0'`, runtime compilation with bound parameters, SmartCache bypass, and `FilterState` fingerprinting) as a related-filter view.

---

### List Membership Compilation, Validation & Permissions (D14)

1. **Pre-compile fail-closed rule (BOTH `any` and `none`):**
   - `FK_ListDetail_List` is `ON DELETE CASCADE` (`migrations/v6/V202611251202__v6.3.x__ListDetail_Cascade_Delete_With_List.sql`), so a deleted list leaves zero rows in `vwListDetails`. If SQL simply evaluated `NOT EXISTS (...)` against an empty list, a deleted exclusion list would fail **open** and let every row through.
   - Therefore, before emitting SQL, the server-side compiler callback validates the referenced `listId` for **both** `quantifier: 'any'` and `quantifier: 'none'`:
     1. The list row must exist in `MJ: Lists`.
     2. `UUIDsEqual(list.EntityID, rootEntity.ID)` must be true (wrong-entity list refused).
     3. The root entity must have a single-column primary key (`rootEntity.PrimaryKeys.length === 1`, matching `RenderViewWhereClause` at `GenericDatabaseProvider.ts:6666`; composite-key precedent is `ng-list-detail-grid.component.ts:316-338`, deferred per Non-Goals).
     4. Permission check passes:
        - **Draft assumption — Rule (i):** Entity-level `CanRead` + effective row filters (`GetEffectiveRowFilterWhereClause`) on both `MJ: Lists` and `MJ: List Details`. This matches every existing list read path in MJ (`ListMembershipFilter`, `ListOperations.resolveListSource`, Smart Filter SQL), preserves shared views that reference a list, and works cleanly with scheduled list refreshes running under `schedule.OwnerUserID` (`BaseScheduledJob.ts:246-260`).
        - **Alternative — Rule (ii) (Open Question 9):** Enforce per-list owner / `MJ: Resource Permissions` read checks (`ListSharing.ResolveEffectivePermission`, `packages/Lists/server/src/ListSharing.ts:387-407`, which currently has zero read-path callers and defers role-based shares).
   - If any check fails, compilation throws a named `ListFilterError` failing the entire `RunView` for both `any` and `none`.
2. **Emitted SQL (dual `RecordID` encoding + defense-in-depth `vwLists` join):**
   - `CompositeKey.FromURLSegment` (`packages/MJCore/src/generic/compositeKey.ts:519-520`) supports both compact (`ToCompactURLSegment`) and prefixed (`ToURLSegment`) forms; while current writers (`MJListDetailEntityExtended.BuildRecordID:85-88`, `ListOperations.serializeRecordId:899-901`) emit compact bare IDs, live MJ hosts may hold older prefixed rows (`<pkName>|<val>`). Matching both encodings guarantees a prefixed exclusion-list row is never silently missed under `quantifier: 'none'`.
   - **SQL Server:**
     ```sql
     [NOT] EXISTS (
       SELECT 1
       FROM [__mj].[vwListDetails] AS [_mj_l0]
       INNER JOIN [__mj].[vwLists] AS [_mj_lh0] ON [_mj_lh0].[ID] = [_mj_l0].[ListID]
       WHERE [_mj_l0].[ListID] = @f0
         AND [_mj_lh0].[EntityID] = @f1
         AND (
           [_mj_l0].[RecordID] = CAST([<rootSchema>].[<rootView>].[<pkName>] AS NVARCHAR(100))
           OR [_mj_l0].[RecordID] = CONCAT(N'<pkName>|', CAST([<rootSchema>].[<rootView>].[<pkName>] AS NVARCHAR(100)))
         )
         /* AND any effective RLS clauses on vwListDetails / vwLists rewritten to _mj_l0 / _mj_lh0 */
     )
     ```
   - **PostgreSQL:** Identical `INNER JOIN` with `LOWER("_mj_l0"."RecordID") = LOWER(CAST("<rootSchema>"."<rootView>"."<pkName>" AS TEXT)) OR LOWER("_mj_l0"."RecordID") = LOWER('<pkName>|' || CAST("<rootSchema>"."<rootView>"."<pkName>" AS TEXT))`.
   - **Comparison with existing `ListMembershipFilter` (`packages/MJCore/src/generic/listMembershipFilter.ts:16-27`):** `ListMembershipFilter` (used at `single-list-detail.component.ts:1238` and `ng-list-detail-grid.component.ts:315`) casts the list side (`CAST(RecordID AS <pkType>)`) to keep the root PK index usable. *Observation (not a bug claim):* on live SQL Server against a read-only synthetic list containing one bare `<guid>` and one prefixed `'ID|<guid>'`, `CAST(RecordID AS uniqueidentifier)` raises `"Conversion failed when converting from a character string to uniqueidentifier"`, whereas the text dual-encoding `EXISTS` / `NOT EXISTS` matches both (`any = 2`, `none = 808` of `810`) with zero conversion errors. Whether any live host holds prefixed `ListDetail` rows is unproven; using the text dual-encoding form avoids conversion errors defensively while matching both encodings.
   - **Proof limitation:** The read-only SQL Server verification environment held zero `MJ: Lists` rows, so the real `vwListDetails`–`vwLists` join ran empty (`any = 0`, `none = 810`) and positive matching used a read-only two-row synthetic CTE. Real `MJ: Lists` / `MJ: List Details` rows covering both encodings, both quantifiers, wrong-entity refusal, and deleted-list refusal are mandatory Phase 1 integration tests on both SQL Server and PostgreSQL.

---

### SQL Compilation, Outer Correlation & Per-Hop Security (D6–D9)

```mermaid
flowchart TD
    A["RunView(params) / Saved View requiring runtime compile"] --> B["resolveEffectiveBaseViewTarget(entityInfo, params, user, viewEntity)"]
    B --> C{"Structured Filter or RequiresRuntimeFilterCompilation?"}
    C -- No --> D["Existing WhereClause / ExtraFilter path unchanged"]
    C -- Yes --> E["Capture compileNow = new Date(); CompositeFilterSQLCompiler.Compile(..., { entities, outerRelation, now, user, securityHooks })"]
    E --> F["Resolve related hops (depth <= MaxRelatedDepth), list references, & relative dates"]
    F --> G["Security gate: CanRead, not PostRunView/SystemOnly/RecordAccessIndex, FLS, RLS, fail-closed list lookup"]
    G --> H["Allocate aliases _mj_rN / _mj_lN & emit parameterized EXISTS / NOT EXISTS"]
    H --> I["AND hop/list RLS rewritten via RewriteRLSClauseForTargetRelation"]
    I --> J["Bind parameters onto queryParameters; bypass root-only SmartCache"]
```

1. **Execution order:** Move `CompileStructuredRunViewFilter` (`GenericDatabaseProvider.ts:5328`) to run **after** `resolveEffectiveBaseViewTarget` (`:5388`) so the compiler receives the resolved `effectiveSchemaName` and `effectiveBaseView` (including any pinned `AlternateBaseView`). Apply the same ordering at the second call site (`:7352`).
2. **Outer correlation without an outer alias:**
   - Outer `SELECT` keeps its alias-free `FROM [schema].[effectiveView]` shape (`GenericDatabaseProvider.ts:5392`). The outermost hop or list predicate correlates against `[schema].[effectiveView].[col]` (SQL Server) / `"schema"."effectiveView"."col"` (PostgreSQL).
   - Every inner hop uses a deterministic alias (`_mj_r0`, `_mj_r1`, ...; `_mj_l0`, `_mj_lh0` for list nodes) and qualifies every inner column, eliminating column shadowing even on a direct self-hop (`vwEntities -> vwEntities AS [_mj_r0]` via `ParentID`, verified `7 = 7` against independent `IN`) or multi-hop return to root (`vwEntities -> vwEntityFields -> vwEntities`).
   - `CanCountFromBaseTable` (`GenericDatabaseProvider.ts:4154`) already returns `false` whenever a subquery references `baseViewLower`, preventing invalid `BaseTable` count rewrites.
   - *Verification note:* The exact SQL Server shapes—one-hop reverse, three-hop nested chain, direct self-hop, polymorphic canonical (`67 = 67`) and bare (`255 = 255`), `AlternateBaseView` (`vwUsersActive`), `count_only`, `ORDER BY ... OFFSET/FETCH` paging, and dual-encoding list membership—were executed read-only against live SQL Server with zero syntax, binding, or ambiguity errors. PostgreSQL execution remains unproven until Phase 1 PG integration tests run (see Risk 1).
3. **Link-kind predicates:**
   - **Reverse (`kind: 'reverse'`):** Verify an `EntityRelationship` or FK `EntityField` links `relatedEntity.<joinField>` to `currentEntity.<entityKeyField ?? PK>`. Emit `_mj_rN.[joinField] = <parentQualifier>.[parentKeyField]`.
   - **Forward (`kind: 'forward'`):** Verify `currentEntity.<field>` carries `RelatedEntity` matching `relatedEntity` (covers hard FKs and `IsSoftForeignKey = true`). Emit `_mj_rN.[RelatedEntityFieldName] = <parentQualifier>.[field]`.
   - **Polymorphic (`kind: 'polymorphic'`):** Verify `relatedEntity.<recordIdField>` has non-empty `EntityIDFieldName`. Emit:
     - **SQL Server:**
       ```sql
       _mj_rN.[EntityID] = @_cf_eid
       AND (
         _mj_rN.[RecordID] = CAST(<parentQualifier>.[ID] AS NVARCHAR(750))
         OR _mj_rN.[RecordID] = CONCAT(N'ID|', CAST(<parentQualifier>.[ID] AS NVARCHAR(750)))
       )
       ```
     - **PostgreSQL:** `RecordID` is `VARCHAR`/`TEXT` while `ID` is `UUID`, and stored bare UUIDs may be uppercase while `CAST(uuid AS TEXT)` is lowercase (`plans/polymorphic-foreign-keys.md:44-82`; `PostgreSQLDataProvider.ts:821-845`):
       ```sql
       _mj_rN."EntityID" = $1::uuid
       AND (
         LOWER(_mj_rN."RecordID") = LOWER(CAST(<parentQualifier>."ID" AS TEXT))
         OR LOWER(_mj_rN."RecordID") = LOWER('ID|' || CAST(<parentQualifier>."ID" AS TEXT))
       )
       ```
4. **Per-hop security & RLS (`D9`):** For every hop `relEntity` (and `MJ: Lists` / `MJ: List Details` for `ListFilterDescriptor`):
   - Check `relEntity.GetUserPermisions(user).CanRead`; throw on denied.
   - Refuse `IsPostRunViewProtectedEntity(relEntity.Name)`, `SYSTEM_ONLY_ENTITIES`, and `RECORD_ACCESS_INDEX_ENTITIES` (`clientClauseScreen.ts:564-594, 640-644`).
   - Check `relEntity.GetDeniedReadFields(user)` on both the join/correlation fields and every filtered field inside `where`; throw `FieldSecurityError` on denial (`compositeFilterSQL.ts:428-430`).
   - Compute `skipRole = this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(relEntity, user)` (`GenericDatabaseProvider.ts:1169-1246`), call `relEntity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '', rlsBinder ?? undefined, this.PlatformKey, skipRole ? { SkipRoleClause: true } : undefined)` (`entityInfo.ts:6018-6025`), rewrite its qualifiers to `_mj_rN` via `RewriteRLSClauseForTargetRelation` (`rlsEnforcementDriver.ts:1266`), and `AND` it inside the `EXISTS (...) WHERE ...`.
   - Update `ProtectedEntityReadHookHelper.ts:1061-1077` (`compositeFilterReferencesRestrictedColumn`) to inspect `IsRelatedFilter` and `IsListFilter` explicitly (failing closed).

---

### Saved Views, `RenderViewWhereClause`, Fingerprints & List Refresh (D10)

1. **Stored `WhereClause` is fail-closed (`1 = 0`):** When a saved view's `FilterState` satisfies `RequiresRuntimeFilterCompilation(FilterStateObject)` (and `!CustomWhereClause && !SmartFilterEnabled`), `MJUserViewEntityExtended.UpdateWhereClause` (`:602-648`) writes `WhereClause = '1 = 0'` rather than `''` or compiled SQL. Any unmodified caller that reads `view.WhereClause` directly matches zero rows rather than silently returning all rows. `MJUserViewEntityServer.server.ts:233-285` validates the `FilterState` tree structurally against entity/field/relationship/list metadata on save.
2. **Runtime compilation in `GenericDatabaseProvider.executeRunViewCore`:** When a loaded `viewEntity` has `!viewEntity.CustomWhereClause && !viewEntity.SmartFilterEnabled && RequiresRuntimeFilterCompilation(viewEntity.FilterStateObject)`, `executeRunViewCore` compiles `viewEntity.FilterStateObject` through `CompositeFilterSQLCompiler.Compile` (with `user`, `effectiveSchemaName`, `effectiveBaseView`, `now`, and `queryParameters`) instead of executing the stored `'1 = 0'` `WhereClause`. Views where `RequiresRuntimeFilterCompilation` is `false` keep their exact existing `WhereClause` path.
3. **`RenderViewWhereClause` (`GenericDatabaseProvider.ts:6640-6692`, `{%UserView "<id>"%}`):** When an inner referenced view satisfies `RequiresRuntimeFilterCompilation(innerViewEntity.FilterStateObject)`, `RenderViewWhereClause` compiles `innerViewEntity.FilterStateObject` at runtime for `user` against `innerTarget.schemaName`/`innerTarget.viewName` (sharing `now` and binding parameters onto the outer `queryParameters` bag) rather than substituting `'1 = 0'` or `WHERE ()`. If invoked without a parameter bag, `RenderViewWhereClause` refuses with a clear error rather than emitting broken or unfiltered SQL.
4. **Source-change fingerprints (`ComputeUserViewFingerprintAsync`):** Today `packages/MJCoreEntities/src/custom/approvals.ts:163-175` hashes `EntityID`, `WhereClause`, `CustomWhereClause`, `SmartFilterWhereClause`, `Properties`, and `AlternateBaseView`—it does **not** hash `FilterState`. Because a runtime-compiled view stores a constant `WhereClause = '1 = 0'`, editing its `FilterState` would leave `DefinitionFingerprint` unchanged and bypass `SOURCE_CHANGED` list-refresh protection. Phase 1 therefore adds `...runtimeFilterStatePart(view.FilterState)` to `ComputeUserViewFingerprintAsync` (hashing `CanonicalCompositeFilterKey` only when `RequiresRuntimeFilterCompilation` is true, preserving existing view fingerprints identically to `alternateBaseViewPart` at `:172-174`) and adds `'FilterState'` to `VIEW_DEFINITION_FIELDS` in `packages/Angular/Generic/list-management/src/lib/services/list-refresh.service.ts:37`. Note: for `ListFilterDescriptor`, `CanonicalCompositeFilterKey` hashes `listId` (the view definition), **not** the list's members—so adding/removing records in an exclusion list does not falsely trigger `SOURCE_CHANGED`.
5. **List refresh identity:** `BaseScheduledJob.resolveScheduleOwnerUser` (`packages/Scheduling/engine/src/BaseScheduledJob.ts:246-260`) resolves `schedule.OwnerUserID` (the list/routine owner, failing closed if missing or inactive) and passes that `UserInfo` as `params.ContextUser` into `RefreshListFromSourceAction` (`packages/Actions/CoreActions/src/custom/lists/refresh-list-from-source.action.ts:39-40`), which calls `ListOperations.RefreshFromSource` (`packages/Lists/server/src/ListOperations.ts:487, 809-815`) and `ListRefreshSource` (`packages/Lists/server/src/ListRefreshSource.ts:57, 164`). Scheduled list membership therefore executes strictly under the **list owner's** `CanRead`, FLS, and RLS across every traversed hop and list reference.
6. **`entity-viewer` and direct `WhereClause` audit:** `packages/Angular/Generic/entity-viewer/src/lib/entity-viewer/entity-viewer.component.ts:1375-1386` (`BuildViewTargetParams`) and its full-export fetch (`:1309-1312`) pass `ViewID`/`ViewEntity` whenever `ViewHasProperties || ViewRequiresRuntimeFilterCompilation` (so runtime compilation runs for both grid display and full export). A full audit of every other in-repo `WhereClause` reader is a mandatory Phase 1 pre-merge gate.

---

### In-Memory Evaluation & Caching (D11 & D12)

- **In-memory `FilterEvalContext` & `Evaluate(context, options?)`:**
  - Extend `FilterEvalContext` (`compositeFilter.ts:23`) to support:
    - Related row arrays (`Record<string, unknown> | readonly Record<string, unknown>[] | null | undefined`) keyed by `RelatedFilterContextKey(node.related)`. If absent, throw a typed `Error`; if present (including `[]`), evaluate `node.where` per row with `{ ...context, '': r }` (`'any'` -> `some`, `'none'` -> `!some`).
    - List memberships via an explicit context bag (`listMemberships?: Record<string, ReadonlySet<string>>`, keyed by normalized `listId`, or passed on `options?.listMemberships`) checked against the root record's primary key (`'any'` -> `has(pk)`, `'none'` -> `!has(pk)`), throwing fail-closed when the referenced `listId` is absent.
  - Extend `Evaluate(context: FilterEvalContext, options?: { now?: Date })` (`compositeFilter.ts:133`) so `RelativeDateValue` resolves against `options?.now ?? new Date()` using the exact same `ResolveRelativeDateValue` helper as SQL compilation.
  - Render readable descriptions for related nodes, list nodes, and relative dates in `SummaryText` / `SummaryHTML` (`compositeFilter.ts:351-415`).
- **`BaseEngine` & `LocalCacheManager`:** `BaseEngine.canUseImmediateMutation` (`baseEngine.ts:2177-2188`) returns `false` when `RequiresRuntimeFilterCompilation(config.Filter)` is true (same guard as `AlternateBaseView` at `:2185`), and `LocalCacheManager.extractStructuredFiltersOnly` (`localCacheManager.ts:2537-2569`) returns `null` when `RequiresRuntimeFilterCompilation` is true so slots are invalidated rather than maintained in place (`:2163, 2517-2527, 2595`).
- **`CanonicalCompositeFilterKey` & SmartCache bypass:** `canonicalizeGroup` (`compositeFilterSQL.ts:619-637`) serializes `RelatedFilterDescriptor` and `ListFilterDescriptor` canonically (`canonicalizeValue` at `:648-656` already sorts `RelativeDateValue` object keys). In `GenericDatabaseProvider` (`:7127-7136, 7176-7178`), any `RunView` satisfying `RequiresRuntimeFilterCompilation` (via `params.Filter` or a saved `ViewID`) bypasses root-only `maxUpdatedAt` smart-cache reuse so changes on related entities, list details, or the UTC clock never return stale rows—following MJ's stated `BypassCache` precedent for cross-entity subqueries the cache invalidator cannot follow (`packages/MJServer/src/generic/RunViewResolver.ts:190-195, 353-358`; `packages/GraphQLDataProvider/src/graphQLDataProvider.ts:1602-1608`).

---

## Implementation Plan (Phases)

Following the delivery pattern of `plans/polymorphic-foreign-keys.md` (bug fixes first in PR #4321) and `plans/orm-improvements-ef-comparison.md` (Phase 0 fixes/security before contract work in PR #6474):

### Phase 0 — Upstream Filter Builder Fixes, Fail-Closed `Evaluate` & `LocalCacheManager` Hardening (Zero Contract Change)

**What ships:**
1. Memoize `FilterBuilderComponent.EffectiveFields` (`packages/Angular/Generic/filter-builder/src/lib/filter-builder/filter-builder.component.ts:219-230`; also avoid allocating `sources || []` in `filter-builder.component.html:46`) so binding `[Sources]` returns a referentially stable array across Angular change-detection ticks instead of resetting `FilterRuleComponent.ActiveSourceKey` (`filter-rule.component.ts:299-313`).
2. Fix PascalCase `ngOnChanges` input detection (same class of fix as merged PR #5600):
   - `filter-builder.component.ts:240-247`: check `changes['Filter'] || changes['filter']` (and invalidate the `EffectiveFields` cache on `changes['Sources'] || changes['sources']`).
   - `filter-rule.component.ts:299-303`: check `changes['Filter'] || changes['filter'] || changes['fields'] || changes['Sources'] || changes['sources']`.
3. Defensive fail-closed guards in `CompositeFilter` (`packages/MJCore/src/generic/filters/compositeFilter.ts:166-185`):
   - Throw in `evaluateNode` on any non-null filter entry that is neither `IsCompositeFilter` nor `IsSimpleFilter` (closing the `D2` unknown-node skew hazard for `RelatedFilterDescriptor` and `ListFilterDescriptor`).
   - Throw in `evaluateRule` if `rule.value` (or any array element for `in`/`notin`/`between`) is a non-null plain object other than `Date` (closing the `D2`/`D13` fail-open hazard where unmodified `compareOrdered`/`neq` coerce `{ relative, amount, unit }` to `"[object object]"`).
   - **Caller impact across every `CompositeFilter.Evaluate` call site in MJ (verified across the full repo; zero callers in BizApps Open Apps):**
     - `BaseEngine.evaluateStructuredConfigFilter` (`packages/MJCore/src/generic/baseEngine.ts:2142-2148`): called only from post-save/remote-invalidate cache sync listeners, never inside `BaseEntity.Save()`, so a save still succeeds. `applyRemoteRecordData` (`:1593`, catch `:1625-1628`) logs via `LogError` and falls back to server refresh; `applyImmediateMutation` (`:2272`, caught by `HandleIndividualBaseEntityEvent` `:1440-1443` or debounced batch `:1832-1833`) logs via `LogError` and aborts that config's in-memory update without a fallback reload; `syncLocalCacheForConfig` (`:2447`, `.catch` at `:2283-2285, :2355-2357`) logs a warning and skips local-cache sync.
     - `BaseEngine.Where` (`packages/MJCore/src/generic/baseEngine.ts:2157-2175`): synchronous read helper; a throw propagates to the caller of `Where()` and never touches a save path.
     - `LocalCacheManager.applyEntityChangesToSlot` (`packages/MJCore/src/generic/localCacheManager.ts:2163`): caught per fingerprint in `applyEntityChanges` (`:2130-2135`), which currently logs via `LogError` and skips `ApplyRowChanges` without invalidating the slot (Risk #5); save still succeeds. Phase 0 adds `await this.InvalidateRunViewResult(fingerprint)` in the catch block and returns `null` from `extractStructuredFiltersOnly` (`:2537-2569`) for any unrecognized filter node or object value so a throw invalidates the slot rather than leaving it stale.
     - `LocalCacheManager.matchesStructuredFilterOnlyFingerprint` (`packages/MJCore/src/generic/localCacheManager.ts:2595`): wrapped in `try/catch` (`:2594-2598`) returning `false` (no log); with `extractStructuredFiltersOnly` returning `null` for unrecognized nodes/values, callers at `:2280-2286` and `:2404-2429` cleanly invalidate the slot instead of calling `RemoveSingleEntity`. Save still succeeds.

**What proves it:**
- New spec `packages/Angular/Generic/filter-builder/src/__tests__/filter-builder.component.test.ts` verifying `EffectiveFields` reference equality (`===`) across repeated reads and `InternalFilter` updates on `ngOnChanges({ Filter: ... })`.
- Added assertions in `packages/Angular/Generic/filter-builder/src/__tests__/filter-types.test.ts` verifying `ActiveSourceKey` stability and PascalCase `Filter` / `Sources` updates on `FilterRuleComponent`.
- Unit tests in `packages/MJCore/src/generic/filters/__tests__/evaluateFilter.test.ts` verifying unknown filter node shapes and non-`Date` plain-object values throw rather than failing open, plus `LocalCacheManager` tests proving catch-path slot invalidation.

**Does not include:** Any change to `CompositeFilterDescriptor`, SQL compilation, or User Views. *(The two Open App metadata PRs in [Companion Changes in Open Apps](#companion-changes-in-open-apps) are likewise zero-core-change PRs and can land in parallel.)*

### Phase 1 — Core Contract, Dual-Dialect SQL Compiler, Rolling Dates, List Membership, Per-Hop Security & Runtime View Compilation

**What ships:**
1. `RelatedFilterDescriptor` (`{ related, quantifier, where }`), `ListFilterDescriptor` (`{ list: { listId }, quantifier }`), `RelativeDateValue` (`{ relative, amount, unit }`), `FilterNode`, type guards (`IsRelatedFilter`, `IsListFilter`, `IsRelativeDateValue`), detectors (`HasRelatedFilters`, `HasRelativeDateValues`, `HasListFilters`, `RequiresRuntimeFilterCompilation`), `ResolveRelativeDateValue`, and `RelatedFilterContextKey` in `packages/MJCore/src/generic/filters/filter.types.ts` (and `metadata/entities/JSONType-interfaces/IFilterState.ts`).
2. `CompositeFilterSQLCompiler` support for:
   - Reverse, forward/soft, and polymorphic `EntityIDFieldName` hops, nested `EXISTS` / `NOT EXISTS`, deterministic aliases (`_mj_r0..N`), outer relation correlation, `DefaultMaxRelatedDepth = 4` / `HardMaxRelatedDepth = 8`.
   - `RelativeDateValue` resolution from `options.now ?? new Date()` (UTC calendar-day boundaries, bound `Date` parameter, zero SQL date functions; refused in `CompileLiteral`).
   - `ListFilterDescriptor` dual-encoding `EXISTS` / `NOT EXISTS` joining `vwListDetails` + `vwLists` on `EntityID`, single-column PK enforcement, and fail-closed `ListFilterError` on missing/deleted/wrong-entity/unreadable lists for **both** `any` and `none`.
   - Dual-dialect (SQL Server + PostgreSQL) output. *(Traversing a person's current organization via a forward hop relies on Companion Change 1 in `bizapps-common`.)*
3. Per-hop security (`CanRead`, FLS, `PostRunView`/`SYSTEM_ONLY`/`RECORD_ACCESS_INDEX` refusals, RLS via `RewriteRLSClauseForTargetRelation` + `shouldSkipAppLayerRoleRLSForVerifiedNativeRead`) inside `GenericDatabaseProvider` for every traversed entity and for `MJ: Lists` / `MJ: List Details`.
4. Unified fail-closed runtime `FilterState` compilation (`WhereClause = '1 = 0'`) whenever `RequiresRuntimeFilterCompilation` is true: `GenericDatabaseProvider.executeRunViewCore` (`:5328` moved after `:5388`, and `:7352`), `RenderViewWhereClause` (`:6640-6692`), `ComputeUserViewFingerprintAsync` (`approvals.ts:163-175`), `list-refresh.service.ts:37`, save-time metadata validation in `MJUserViewEntityServer.server.ts`, `entity-viewer.component.ts:1309-1312, 1375-1386`, and an audit of all in-repo `WhereClause` readers.
5. `CanonicalCompositeFilterKey` serialization, `BaseEngine` / `LocalCacheManager` / SmartCache bypass (`RequiresRuntimeFilterCompilation`), `CompositeFilter.Evaluate(context, options?)` parity + `SummaryText`/`SummaryHTML`, and optional `FilterOf<T>()` helpers.

**What proves it:**
- Unit tests across `MJCore`, `GenericDatabaseProvider`, `MJCoreEntities`, `MJCoreEntitiesServer`, and `ng-entity-viewer`.
- Deterministic live-DB integration tests on **both SQL Server and PostgreSQL** extending `orm-improvements-live-db.integration.test.ts:702-714` with core-entity multi-hop parity, rolling-date UTC boundary parity, real `MJ: Lists` / `MJ: List Details` tests (both encodings, both quantifiers, wrong-entity refusal, deleted-list refusal), `ListOperations.RefreshFromSource` (including confirming list-member edits do not trigger `SOURCE_CHANGED` while `FilterState` edits do), and the full per-hop security matrix.
- Passing `check:guards`, `check:standards`, and package builds across affected workspaces.

**Does not include:** Filter Builder UI authoring (Phase 2), Smart Filter structured output (Phase 3), saved-view reference nodes (`"in view Y"`), composite-PK list membership, rolling units beyond `'days'`, counts/aggregates, or `D4` polymorphic allow-lists.

### Phase 2 — Filter Builder UI & View Config Panel (Separate PR & Design Review)

**What ships:**
1. Related-condition row/group authoring in `@memberjunction/ng-filter-builder` ("Has any / Has no `<Relationship Label>` where ...") with nested groups bounded by `DefaultMaxRelatedDepth`.
2. Rolling-date mode in `filter-rule.component.{html,ts,css}` (`:199-205, 969-1037`): Fixed date vs. Relative date toggle (Last/Next `N` days + presets such as Last 7 / 30 / 60 / 90 / 365 days) for `date` fields.
3. List membership rule row in `@memberjunction/ng-filter-builder` (In List / Not In List picker scoped to the root entity's `MJ: Lists`).
4. Metadata-driven relationship discovery in `@memberjunction/ng-entity-viewer` (`view-config-panel`), displaying `EntityRelationship.DisplayName` and `Description`. *(Distinguishing internal deal team membership from customer buying roles relies on Companion Change 2 in `bizapps-sales`.)*
5. Optional route-binding metadata on `FilterSource` for apps that present curated named related sources over the same contract.

**What proves it:** Component unit specs, DOM coverage ratchet tests, and Explorer browser verification saving and reloading views with related filters, rolling dates, and list exclusions in light and dark themes.

**Does not include:** LLM / Smart Filter prompt changes (Phase 3).

### Phase 3 — Non-Regressing Structured Smart Filter Output (Separate PR & Prompt Review)

**What ships:**
1. Updated Smart Filter prompt (`metadata/prompts/templates/views/smart-filter-generation.template.md`) and `MJUserViewEntityServer.GenerateSmartFilterWhereClause` with explicit **capability routing**:
   - Requests expressible in `CompositeFilterDescriptor` (**root fields, related hops, rolling dates, and list inclusion/exclusion by ID**) return structured `CompositeFilterDescriptor` JSON validated against entity/field/relationship/list metadata before save and persisted in `FilterState` (with fail-closed `WhereClause = '1 = 0'`), making them editable in `<mj-filter-builder>` and executable with per-viewer RLS/FLS.
   - Requests requiring capabilities still outside `CompositeFilterDescriptor`—specifically **saved-view references (`{%UserView%}`)**, **aggregate/count thresholds** (e.g., *"at least 3 deals"*, *"total won > \$100k"*), **spatial / geo predicates**, and **custom SQL expressions / scalar functions**—**fall back to the existing SQL `SmartFilterWhereClause` path** under existing `ClientClauseScreen` rules, never regressing working Smart Filter prompts.
   - Each saved view uses **one authoritative mode** (either structured `FilterState` or SQL `SmartFilterWhereClause`, never a split hybrid on the same view) so runtime compilation semantics stay unambiguous.
2. Full preservation of existing saved views carrying `SmartFilterWhereClause` SQL.

**What proves it:** Unit tests verifying invalid/hallucinated entity/field/relationship/list names are rejected before save, regression tests proving `{%UserView%}` / aggregate / geo prompts continue to succeed via fallback, and prompt evaluations covering 1-hop, multi-hop, negative (`none`), rolling-date, list-exclusion, and RLS-protected targets.

**Does not include:** Removing `CustomWhereClause` or retiring the SQL fallback for `{%UserView%}`, aggregates, or geo.

---

## Migration & Data

- **Core database migrations (Phases 0–3):** **None required.** `UserView.FilterState` is already `NVARCHAR(MAX)` / `TEXT` JSON, `EntityField.EntityIDFieldName` is already in the core schema (`migrations/v5/B202602151200__v5.0__Baseline.sql`), `FK_ListDetail_List` `ON DELETE CASCADE` is already shipped (`V202611251202__v6.3.x__ListDetail_Cascade_Delete_With_List.sql`), and `DefinitionFingerprint` already exists on `UserView`.
- **Existing `FilterState` rows:** Zero data migration. All existing rows remain valid and retain their exact `DefinitionFingerprint` hashes (`approvals.ts:163-175`).
- **Metadata & CodeGen:** Updating `metadata/entities/JSONType-interfaces/IFilterState.ts` requires running CodeGen for `@memberjunction/core-entities`; Phase 3 prompt changes ship through `metadata/prompts/` via MJ's release-time metadata migration workflow.
- **Changesets:** Phase 0: `patch` on `@memberjunction/ng-filter-builder` and `@memberjunction/core`. Phase 1: `minor` across modified core/provider/entity/UI packages. Phase 2 & Phase 3: `minor` on touched UI / server packages.

---

## Companion Changes in Open Apps

Two metadata-only updates in sibling BizApps Open App repositories complement MJ Core Phases 1–3. Neither requires an MJ Core schema change, and each is owned by its respective repository and maintainers.

### 1. `bizapps-common`: Soft Foreign Key on `People.CurrentOrganizationID`

- **Owner:** `bizapps-common` maintainers (`origin/next` `92192f8`).
- **What changes:**
  - **File:** `metadata/entity-fields/.people-current-org-soft-fk.json` (new declarative metadata file).
  - **Lookup key:** `"primaryKey": { "ID": "@lookup:MJ: Entity Fields.Entity=MJ_BizApps_Common: People&Name=CurrentOrganizationID" }`.
  - **Fields set:** `"RelatedEntityID": "@lookup:MJ: Entities.Name=MJ_BizApps_Common: Organizations"`, `"RelatedEntityFieldName": "ID"`, `"IsSoftForeignKey": true` *(subject to CodeGen retraction check below)*, `"AutoUpdateRelatedEntityInfo": false`, `"IncludeRelatedEntityNameFieldInBaseView": false`.
  - **Why `IncludeRelatedEntityNameFieldInBaseView: false` is mandatory:** `People.CurrentOrganizationID` is a virtual computed column (`IsVirtual = true`) projected by the layered outer view `vwPeople` (`bizapps-common` `migrations/V202608132240__v5.34.x__Layered_Base_Views_People_Organizations.sql:77`), not a physical column on `__mj_BizAppsCommon.Person`. In `packages/CodeGenLib/src/Database/sql_codegen.ts:3801-3817`, `IncludeRelatedEntityNameFieldInBaseView = true` causes CodeGen to emit `LEFT OUTER JOIN ... ON p.[CurrentOrganizationID] = ...` inside `vwPeopleGenerated`, which fails because `CurrentOrganizationID` does not exist on `Person` (and `vwPeople` already projects `CurrentOrganizationName`).
  - **CodeGen soft-FK retraction caution (`manage-metadata.ts:1763, 1995-2023`; `config-retraction.ts:13`):** If `Person` is listed in `additionalSchemaInfo`, `applyConfigRetractionPlan` retracts any `IsSoftForeignKey = true` field not also declared in `additionalSchemaInfo`. Because zero fields across MJ Core and the installed BizApps Open Apps currently set both `IsVirtual = true` and `IsSoftForeignKey = true` simultaneously (45 virtual fields carry `RelatedEntityID` with `IsSoftForeignKey = 0`; 3 non-virtual fields carry `IsSoftForeignKey = 1`), this combination is **unproven** and must be verified with a `bizapps-common` CodeGen dry run (Open Question 7).
- **Precedent:** `bizapps-sales` `origin/next` (`ecdfafbd`) `metadata/entity-fields/.deal-contract-soft-fk.json:11-13, 21-22, 26-27` (soft FK paired with `codegen-schema-info.json`) and `.isa-inherited-fk-relationships.json:21-28` (`IncludeRelatedEntityNameFieldInBaseView: false` on virtual columns).
- **Why the plan needs it (Phase 1):** Enables a forward `RelatedFilterDescriptor` hop (`kind: 'forward'`, `field: 'CurrentOrganizationID'`) from `People` to `Organizations` ("a person's current organization").
- **What it does on its own vs. does not:** Enables `<mj-form-field>` record linking on `People.CurrentOrganizationID` immediately, but does **not** fix multi-hop filtering before Phase 1 (stock Smart Filter already read `CurrentOrganizationID` from `vwPeople` and failed on downstream hops because `BuildRelatedViewsDescription` stops at one hop).
- **How it ships:** Per `bizapps-common` `origin/next:CLAUDE.md:99`, feature PRs carry **declarative JSON only** under `metadata/` (no `sync` block, no `*__Metadata_Sync.sql`); a consolidated `Metadata_Sync` migration is generated at release time per `guides/RELEASE_METADATA_MIGRATIONS_GUIDE.md`.

### 2. `bizapps-sales`: Relationship Display Name on `People -> Deal Team Members`

- **Owner:** `bizapps-sales` maintainers (`origin/next` `ecdfafbd`).
- **What changes:**
  - **File:** `metadata/entity-relationships/.form-chrome.json`.
  - **Lookup key:** `"primaryKey": { "ID": "@lookup:MJ: Entity Relationships.Entity=MJ_BizApps_Common: People&RelatedEntity=MJ_BizApps_Sales: Deal Team Members&RelatedEntityJoinField=PersonID" }`.
  - **Fields set:** `"DisplayName": "Internal deal team"` (final phrasing owned by `bizapps-sales` maintainers).
  - **CodeGen overwrite safety:** `EntityRelationship` has only `AutoUpdateFromSchema` and `AutoUpdateAdditionalFieldsToInclude` (both `true` on this row and on `"Buying roles"`). CodeGen's only `UPDATE __mj.EntityRelationship` statements update `EntityKeyField` (`manage-metadata.ts:5363`) and `RelatedEntityJoinField` (`:5468`); CodeGen never overwrites `DisplayName`, matching all sibling `.form-chrome.json` files.
- **Precedent:** `bizapps-sales` `origin/next` (`ecdfafbd`) `metadata/entity-relationships/.form-chrome.json:45-57` (`"Buying roles"` on `Sales Contacts -> Deal Contact Roles`); cross-app labels on `People`/`Organizations` in `bizapps-orders` (`.form-chrome.json:1-55`, `"Orders"`) and `bizapps-contracts` (`.form-chrome.json:43-78`, `"Agreements"`).
- **Why the plan needs it (Phases 2 & 3):** Labels `People -> Deal Team Members` as the selling team on a deal (`V202608042101:1396`), distinguishing it from customer buying roles (`DealContactRole`, `:1392`) once Phases 2 and 3 surface relationship labels.
- **What it does on its own vs. does not:** Improves the related-entity tab label on `People` forms immediately; does **not** affect stock Smart Filter (`BuildRelatedViewsDescription` at `MJUserViewEntityServer.server.ts:492-535` does not read `EntityRelationship.DisplayName`) or `<mj-filter-builder>` before Phase 2.
- **How it ships:** Per `bizapps-sales` `origin/next:CLAUDE.md:25-32`, feature PRs carry **declarative JSON only** under `metadata/` (no `sync` block, no `*__Metadata_Sync.sql`); release time generates one consolidated `Metadata_Sync` gated by `check:release-seed` / `repo: release seed`.

---

## Testing Strategy

### 1. Core-Entity Fixtures (MJ Test Tiers Have Core `__mj` Entities Only)

PR #6474's live test (`packages/SQLServerDataProvider/src/__tests__/orm-improvements-live-db.integration.test.ts:675-715`) reads existing `__mj` metadata tables (`MJ: Entities`) and creates/cleans up temporary `MJ: Tags` rows. Phase 1 tests follow the same self-contained core-entity pattern:

| Feature / Link Kind | Core `__mj` Fixture (Live Integration) | Unit Test Fixture |
|---|---|---|
| Reverse 1:N (`any` / `none`) | `MJ: Users -> MJ: User Roles` (`UserID`); `MJ: Entities -> MJ: Entity Fields` (`EntityID`) | Synthetic `EntityInfo` graph |
| Forward N:1 | `MJ: User Roles -> MJ: Roles` (`RoleID`); `MJ: Entity Fields -> MJ: Entities` (`EntityID`) | Synthetic `EntityInfo` graph |
| Direct self-hop & return to root | `MJ: Entities -> MJ: Entities` (`ParentID`); `MJ: Entities -> MJ: Entity Fields -> MJ: Entities` (`EntityID` / `RelatedEntityID`) | Synthetic `EntityInfo` graph |
| `AlternateBaseView` outer correlation | `MJ: Users` (`AlternateBaseView: 'Active'`, `vwUsersActive`) `-> MJ: User Roles -> MJ: Roles` | Synthetic `EntityInfo` with `AlternateBaseViews` |
| Polymorphic (`EntityIDFieldName`) | `MJ: Components -> MJ: Record Changes` (`ID\|<uuid>` canonical) and `MJ: Entity Fields -> MJ: Generated Codes` (`<uuid>` bare), plus seeded mixed-encoding rows | Synthetic `EntityInfo` with `EntityIDFieldName` |
| Rolling dates (`RelativeDateValue`) | Temporary `MJ: Tags` / `MJ: Record Changes` rows straddling UTC day boundary with injected `now` (`last` and `next`, inside root and inside nested `RelatedFilterDescriptor`) | Deterministic `options.now` parity tests |
| List membership (`ListFilterDescriptor`) | Temporary `MJ: Lists` + `MJ: List Details` rows for `MJ: Tags` (or `MJ: Entities`) seeding **both bare `<uuid>` and prefixed `ID\|<uuid>`**, exercising `any`, `none`, wrong-entity list refusal, and deleted-list refusal (`ON DELETE CASCADE`) | Synthetic list-lookup callback + `FilterEvalContext.listMemberships` |
| Soft FK (`IsSoftForeignKey = true`) | No `__mj` core field sets `IsSoftForeignKey = true` today; verify via synthetic metadata fixture in unit tests (and forward-FK live path above) | Synthetic `EntityFieldInfo` with `IsSoftForeignKey = true` |
| IS-A + `PostRunView` protected refusal | Core IS-A entities (`MJ: Conversations -> MJ: Comments -> MJ: Field Suggestions`, `MJ: Conversations -> MJ: Agent Channels`) verify `PostRunView` refusal; non-protected IS-A hop compilation verified via synthetic `EntityInfo` (`ParentID`) in unit tests | Synthetic `EntityInfo` with `ParentID` + `One To Many` `ID -> ID` row |

### 2. Unit Tests (`vitest`)

- **`packages/MJCore/src/generic/filters/__tests__/`:** Type-guard mutual exclusion (`IsRelatedFilter` / `IsListFilter` / `IsCompositeFilter` / `IsSimpleFilter`), `IsRelativeDateValue`, `RequiresRuntimeFilterCompilation`, `RelatedFilterContextKey`, `ResolveRelativeDateValue` (UTC day boundaries, single `now` across multiple conditions, invalid `amount`/unit/non-Date-field refusal), unknown-node and plain-object-value refusal in `Evaluate`, version-skew behavior, `CompositeFilterSQLCompiler.Compile` for `'sqlserver'` and `'postgresql'` (all link kinds, nested hops, alias uniqueness, outer `BaseView` and `AlternateBaseView` correlation, depth cap refusal, unknown entity/field/relationship refusal, `ListFilterDescriptor` bare+prefixed SQL, composite-PK refusal, `FieldSecurityError`), `CompileLiteral` refusal of `RelativeDateValue`/`RelatedFilterDescriptor`/`ListFilterDescriptor`, `CanonicalCompositeFilterKey`, `Evaluate(ctx, { now })` dual-runtime parity + missing-context refusal, `SummaryText`/`SummaryHTML`, and backward-compatibility regression suite for existing `FilterState` fixtures.
- **`packages/GenericDatabaseProvider/src/__tests__/`:** Per-hop security matrix (denied `CanRead`, denied FLS field, Role RLS both off/unverified and verified-native via `shouldSkipAppLayerRoleRLSForVerifiedNativeRead`, API-key row filter, `IsPostRunViewProtectedEntity` refusal, `SYSTEM_ONLY_ENTITIES` refusal, `RECORD_ACCESS_INDEX_ENTITIES` refusal), list pre-compile validation (missing/deleted/wrong-entity/unreadable list throws `ListFilterError` for **both** `any` and `none`), fail-closed runtime `FilterState` execution, `RenderViewWhereClause` with runtime-compiled inner view (sharing `compileNow`), `CanCountFromBaseTable`, and SmartCache bypass.
- **`packages/MJCore/src/__tests__/` & `packages/MJCoreEntities/src/__tests__/`:** `BaseEngine.canUseImmediateMutation` = `false`, `LocalCacheManager` catch-path slot invalidation and `extractStructuredFiltersOnly` = `null`, and `ComputeUserViewFingerprintAsync` hashing `FilterState` only when `RequiresRuntimeFilterCompilation` is true (zero hash drift on existing views; list member edits do not change fingerprint).
- **`packages/MJCoreEntitiesServer/src/__tests__/` & `packages/Angular/Generic/`:** Save-time `FilterState` validation, `ProtectedEntityReadHookHelper` `IsRelatedFilter`/`IsListFilter` handling, Phase 0 `filter-builder` specs, and `entity-viewer` `BuildViewTargetParams` / export `ViewID` routing.

### 3. Deterministic Live-Database Integration Tests (SQL Server & PostgreSQL)

- Extend `orm-improvements-live-db.integration.test.ts:702-714` (and its PostgreSQL counterpart) using the core fixtures above:
  1. Execute `RunView({ EntityName, Filter })`, `RunView({ ViewID })` (saved view with `WhereClause = '1 = 0'` and runtime-compiled `FilterState`), `count_only`, paged `OFFSET`/`FETCH` (`LIMIT`/`OFFSET`), and `RenderViewWhereClause` (`{%UserView%}`) referencing a runtime-compiled view.
  2. Assert exact row-ID parity between SQL execution and `CompositeFilter.FromDescriptor(filter).Evaluate(multiEntityContext, { now })` (`plans/orm-improvements-ef-comparison.md:334`).
  3. Execute live **`MJ: Lists` / `MJ: List Details`** integration tests on both SQL Server and PostgreSQL: real list rows with both bare and prefixed `RecordID` encodings, both `any` and `none` quantifiers, wrong-entity list refused, and deleted list refused (after `ON DELETE CASCADE`).
  4. Assert `ListOperations.RefreshFromSource` from a view combining related hops, rolling dates, and list exclusion matches expected rows, detects `SOURCE_CHANGED` when `FilterState` changes, and does **not** falsely trigger `SOURCE_CHANGED` when only exclusion-list members change.
  5. Execute the per-hop security matrix as non-Owner users (no `CanRead`, denied FLS column, active RLS on target hop, `PostRunView`-protected target hop).
- Run repo gates: `npm run check:guards`, `npm run check:standards`, and package builds across affected workspaces.

---

## Risks & Open Questions

### Risks

1. **PostgreSQL execution & index sargability:** Outer relation correlation without an alias, direct self-hops, positive polymorphic matches, and dual-encoding list predicates have been verified read-only on live SQL Server; **PostgreSQL execution remains unproven until Phase 1 PG integration tests run.** Additionally, `LOWER(_mj_rN."RecordID")` / `LOWER(_mj_l0."RecordID")` on PostgreSQL prevents plain case-sensitive B-tree index seeks until `plans/polymorphic-foreign-keys.md` `D1` normalizes `RecordID` casing across writers (or a functional index is added).
2. **SmartCache bypass cost (`D12`):** Bypassing root-only `maxUpdatedAt` smart-cache reuse for runtime-compiled views trades extra DB reads for guaranteed freshness across related entities, list details, and moving UTC day boundaries.
3. **Unmodified direct `WhereClause` readers:** Setting `WhereClause = '1 = 0'` (`D10`) guarantees fail-closed safety (never leaking rows), but any unaudited caller reading `view.WhereClause` directly instead of `RunView({ ViewID })` will see zero rows until updated. Auditing all in-repo `WhereClause` readers is a Phase 1 gate.
4. **Query plan cost at deeper nesting:** Deep correlated `EXISTS` chains over large tables rely on CodeGen's FK and `(EntityIDFieldName, RecordID)` indexes; `DefaultMaxRelatedDepth = 4` (`HardMaxRelatedDepth = 8`) bounds worst-case nesting.
5. **Pre-existing `LocalCacheManager` stale-slot weakness (fixed in Phase 0):** Today `LocalCacheManager.applyEntityChanges` (`packages/MJCore/src/generic/localCacheManager.ts:2130-2135`) catches any exception thrown during slot maintenance, logs via `LogError`, and leaves the cache slot un-invalidated (stale until TTL)—an existing weakness independent of this plan that Phase 0 fixes by invalidating the slot on catch.
6. **Older clients evaluating `RelativeDateValue` in memory (`D2`, `D13`):** An already-shipped older client carrying pre-Phase-0 `@memberjunction/core` cannot be patched retroactively and will fail **open** if it calls `CompositeFilter.Evaluate` on a rule carrying `{ relative, amount, unit }` (`compositeFilter.ts:229-293` coerces the plain object to `"[object object]"` so `neq` returns `true` and `lt`/`lte` compare against `'['`). An older client could encounter such a filter in two ways: (a) loading a `MJ: User Views.FilterState` saved by a newer server/client and evaluating it locally in a browser or Open App bundle, or (b) receiving a `cf:<json>` fingerprint in a shared Redis/local cache entry from a newer server and maintaining that slot via `LocalCacheManager`. Server-side SQL execution remains fail-closed (`WhereClause = '1 = 0'` and `compositeFilterSQL.ts:517`).

### Open Questions (for Maintainer Sign-Off)

1. **Wire-key casing on new filter descriptors (`D1`, `D13`, `D14`):** Should JSON keys on `RelatedFilterDescriptor`, `ListFilterDescriptor`, and `RelativeDateValue` stay lowercase (`related`, `quantifier`, `where`, `list`, `listId`, `relative`, `amount`, `unit`) to match `FilterDescriptor`/`CompositeFilterDescriptor`, or use PascalCase? *(Draft assumes lowercase wire keys.)*
2. **IS-A parent-to-child relationship folding (`D7`):** Should Phase 1 require an explicit IS-A hop (`Parent -> Child -> Grandchild`) or also add an additive `EntityInfo.AllDescendantRelatedEntities` helper? *(Draft assumes explicit IS-A hops in Phase 1.)*
3. **PostgreSQL polymorphic & list `RecordID` casing (`D8`, `D14`):** Emit `LOWER(... "RecordID") = LOWER(...)` on PostgreSQL for immediate correctness across mixed-case UUIDs, or emit case-sensitive `=` and require `D1` normalization / functional index first? *(Draft assumes `LOWER(...)` for correctness first.)*
4. **Runtime `FilterState` compilation scope (`D10`):** Scope runtime `FilterState` compilation to views where `RequiresRuntimeFilterCompilation` is true (zero blast radius on existing single-entity literal views), or opt all non-`CustomWhereClause`, non-`SmartFilterEnabled` views into runtime parameterized compilation? *(Draft assumes `RequiresRuntimeFilterCompilation` views only in Phase 1.)*
5. **`entity-viewer` `ViewID` routing (`D10`):** Should `BuildViewTargetParams` (`entity-viewer.component.ts:1375-1386`) send `ViewID` for `ViewHasProperties || ViewRequiresRuntimeFilterCompilation`, or for all saved views? *(Draft assumes `ViewHasProperties || ViewRequiresRuntimeFilterCompilation`.)*
6. **Code owner sign-off:** Given `.github/CODEOWNERS` lists no owner for filters, views, or `GenericDatabaseProvider`, which MJ Core maintainers should approve the plan-only PR?
7. **Virtual field + `IsSoftForeignKey` under CodeGen (Companion Change 1):** Zero live fields set both `IsVirtual = 1` and `IsSoftForeignKey = 1`, and `applyConfigRetractionPlan` (`manage-metadata.ts:1995-2023`) retracts `IsSoftForeignKey = 1` on tables listed in `additionalSchemaInfo` unless mirrored there. Should `bizapps-common` set `IsSoftForeignKey: true` (mirrored in schema-info config if `Person` is listed) or set `RelatedEntityID` + `AutoUpdateRelatedEntityInfo: false` + `IncludeRelatedEntityNameFieldInBaseView: false` without `IsSoftForeignKey: true`? *(Must be verified by a `bizapps-common` CodeGen dry run.)*
8. **Cross-bundle version skew (`D2`):** Any Open App bundle or older client can carry its own copy of `@memberjunction/core` against a newer database. Is landing Phase 0's fail-closed `Evaluate` guards ahead of Phase 1—combined with fail-closed shapes in unmodified `Compile`/`CompileLiteral` and `WhereClause = '1 = 0'`—sufficient containment, or should server responses also gate runtime-compiled `UserView` payloads by client capability? *(Draft assumes Phase 0 + fail-closed shapes + `'1 = 0'` is sufficient.)*
9. **Per-list read permission check on `ListFilterDescriptor` (`D14`):** Should `ListFilterDescriptor` enforce **(i)** entity-level `CanRead` + row filters on `MJ: Lists` and `MJ: List Details` (matching every existing MJ list read path: `ListMembershipFilter`, `ListOperations.resolveListSource`, and Smart Filter SQL), or **(ii)** introduce a new per-list owner / `MJ: Resource Permissions` read check (noting `ListSharing.ResolveEffectivePermission` at `ListSharing.ts:387-407` currently has zero read-path callers and defers role shares, and a stricter rule would break shared views referencing a list unless list shares propagate)? *(Draft assumes **(i)**.)*
10. **Rolling-date clock boundary & timezone (`D13`):** Should `ResolveRelativeDateValue` compute calendar-day cutoffs in **UTC** (draft assumption), the **viewer's time zone**, or the **server's local time zone**?
    - *UTC calendar-day boundaries (draft assumption):* Deterministic across regions, containers, scheduled refreshes, and tests with zero extra wire parameters, at the cost that a viewer in `America/Los_Angeles` sees the day roll over at UTC midnight rather than local midnight.
    - *Viewer time zone:* Matches local midnight in the UI, but requires threading an explicit IANA timezone into `RunViewParams`, GraphQL, scheduled job owner context, and `Evaluate(ctx, options)`, plus keying any time-sensitive cache by timezone and picking a fallback when no viewer timezone is configured.
    - *Server local time zone:* Requires no extra parameter, but silently shifts results between developer laptops, CI runners, and cloud hosts deployed across regions.

---

## Files to Modify

### Phase 0 (Bug Fixes, Fail-Closed `Evaluate` & `LocalCacheManager` Hardening)
| File | Change |
|---|---|
| `packages/Angular/Generic/filter-builder/src/lib/filter-builder/filter-builder.component.ts` & `.html` | Memoize `EffectiveFields` (`:219-230`); avoid fresh `[]` allocation in `[sources]="sources \|\| []"` (`:46`); check `changes['Filter'] \|\| changes['filter']` and `changes['Sources'] \|\| changes['sources']` in `ngOnChanges` (`:240-247`). |
| `packages/Angular/Generic/filter-builder/src/lib/filter-rule/filter-rule.component.ts` | Check `changes['Filter'] \|\| changes['filter'] \|\| changes['fields'] \|\| changes['Sources'] \|\| changes['sources']` in `ngOnChanges` (`:299-303`). |
| `packages/MJCore/src/generic/filters/compositeFilter.ts` | Throw in `evaluateNode` (`:166-185`) on any non-null filter entry that is neither `IsCompositeFilter` nor `IsSimpleFilter`, and throw in `evaluateRule` (`:181-185`) if `rule.value` (or an array element) is a non-null plain object other than `Date`. |
| `packages/MJCore/src/generic/localCacheManager.ts` | Return `null` from `extractStructuredFiltersOnly` (`:2537-2569`) if any filter node or value is unrecognized, and invalidate the slot on `applyEntityChangesToSlot` catch (`:2130-2135`) so a throw never leaves a stale slot. |
| `packages/Angular/Generic/filter-builder/src/__tests__/{filter-builder.component.test.ts, filter-types.test.ts}` & `packages/MJCore/src/generic/filters/__tests__/evaluateFilter.test.ts` & `packages/MJCore/src/__tests__/` | Unit tests proving `EffectiveFields` stability, PascalCase `Filter`/`Sources` updates, `ActiveSourceKey` preservation, fail-closed unknown-node & object-value refusal, and catch-path cache-slot invalidation. |

### Phase 1 (Core Contract, SQL Compiler, Rolling Dates, List Membership, Per-Hop Security, Runtime View Compile, Parity)
| File | Change |
|---|---|
| `packages/MJCore/src/generic/filters/filter.types.ts` | Add `RelatedFilterQuantifier`, `RelatedFilterReference`, `RelatedFilterDescriptor`, `ListFilterReference`, `ListFilterDescriptor`, `RelativeDateDirection`, `RelativeDateUnit`, `RelativeDateValue`, `FilterNode`, `IsRelatedFilter`, `IsListFilter`, `IsRelativeDateValue`, `HasRelatedFilters`, `HasRelativeDateValues`, `HasListFilters`, `RequiresRuntimeFilterCompilation`, `ResolveRelativeDateValue`, `RelatedFilterContextKey`. |
| `packages/MJCore/src/generic/filters/compositeFilter.ts` | Extend `FilterEvalContext` and `Evaluate(context, options?: { now?: Date })` for related row arrays, `listMemberships`, and `RelativeDateValue`; throw when required context is absent; render all three in `SummaryText` / `SummaryHTML`. |
| `packages/MJCore/src/generic/filters/compositeFilterSQL.ts` | Compile `RelatedFilterDescriptor` (reverse, forward/soft, polymorphic `EntityIDFieldName`, `DefaultMaxRelatedDepth = 4` / `HardMaxRelatedDepth = 8`), `RelativeDateValue` (`options.now`, bound `Date` param, refused in `CompileLiteral`), and `ListFilterDescriptor` (dual-encoding `EXISTS` / `NOT EXISTS` + `vwLists` join + single-PK check + fail-closed callback) across SQL Server & PostgreSQL; serialize all new nodes in `CanonicalCompositeFilterKey` (`:597-660`). |
| `packages/MJCore/src/generic/filters/filterBuilder.ts` | Optional additive helper(s) on `FilterOf<T>()` for constructing related, list, and relative-date filters. |
| `packages/MJCore/src/generic/baseEngine.ts` | Return `false` from `canUseImmediateMutation` (`:2177-2188`) when `RequiresRuntimeFilterCompilation(config.Filter)` is true. |
| `packages/MJCore/src/generic/localCacheManager.ts` | Return `null` from `extractStructuredFiltersOnly` (`:2537-2569`) when `RequiresRuntimeFilterCompilation` is true (`:2163, 2517-2527, 2595`) and preserve canonical key (`:3156`). |
| `packages/GenericDatabaseProvider/src/GenericDatabaseProvider.ts` | Move `CompileStructuredRunViewFilter` (`:4969-4987`) after `resolveEffectiveBaseViewTarget` (`:5388`) and align `:7352`; capture single `compileNow` per run; pass entity metadata, outer relation, list validation callback, and per-hop security/RLS hooks; compile `UserView.FilterState` at runtime in `executeRunViewCore` and `RenderViewWhereClause` (`:6640-6692`) when `RequiresRuntimeFilterCompilation` is true; bypass root-only SmartCache freshness (`:7127-7136`). |
| `packages/MJCoreEntities/src/custom/MJUserViewEntityExtended.ts` | Write fail-closed `WhereClause = '1 = 0'` in `UpdateWhereClause` (`:602-648`) when `RequiresRuntimeFilterCompilation(FilterStateObject)` is true. |
| `packages/MJCoreEntities/src/custom/approvals.ts` | Include `runtimeFilterStatePart(view.FilterState)` in `ComputeUserViewFingerprintAsync` (`:163-175`) when `RequiresRuntimeFilterCompilation` is true. |
| `packages/Angular/Generic/list-management/src/lib/services/list-refresh.service.ts` | Add `'FilterState'` to `VIEW_DEFINITION_FIELDS` (`:37`). |
| `packages/MJCoreEntitiesServer/src/custom/MJUserViewEntityServer.server.ts` | Validate structured `FilterState` related, list, and relative-date nodes against metadata on save (`:233-285`). |
| `packages/MJCoreEntitiesServer/src/custom/ProtectedEntityReadHookHelper.ts` | Handle `IsRelatedFilter` and `IsListFilter` explicitly in `compositeFilterReferencesRestrictedColumn` (`:1061-1077`). |
| `packages/Angular/Generic/entity-viewer/src/lib/entity-viewer/entity-viewer.component.ts` | Pass `ViewID` / `ViewEntity` in `BuildViewTargetParams` (`:1375-1386`) and full-export fetch (`:1309-1312`) when `ViewHasProperties \|\| ViewRequiresRuntimeFilterCompilation`. |
| `metadata/entities/JSONType-interfaces/IFilterState.ts` | Mirror `RelatedFilterDescriptor`, `ListFilterDescriptor`, and `RelativeDateValue` for `FilterStateObject` (`metadata/entities/.entity-field-jsontype-user-views.json:32-40`). |
| `guides/FILTER_BUILDER_AND_EVALUATION.md` | Document `RelatedFilterDescriptor`, `ListFilterDescriptor`, `RelativeDateValue`, UTC clock semantics, dual-runtime parity, and per-hop security. |
| `packages/MJCore/src/generic/filters/__tests__/`, `packages/GenericDatabaseProvider/src/__tests__/`, `packages/SQLServerDataProvider/src/__tests__/orm-improvements-live-db.integration.test.ts` (+ PG counterpart) | Unit and dual-dialect live integration tests (core fixtures, rolling-date UTC parity, real `MJ: Lists`/`MJ: List Details` dual-encoding & fail-closed tests, security matrix, list refresh, backward compatibility). |

### Phase 2 (Filter Builder UI — Separate PR)
| File | Change |
|---|---|
| `packages/Angular/Generic/filter-builder/src/lib/` (`types/filter.types.ts`, `filter-builder/`, `filter-group/`, `filter-rule/`) | Related-condition row/group authoring, quantifier toggle (`any`/`none`), Fixed vs. Relative date toggle/presets (`filter-rule.component.{html,ts,css}:199-205, 969-1037`), entity-scoped List picker rule row, nested editing, and optional `FilterSource` route binding. |
| `packages/Angular/Generic/entity-viewer/src/lib/view-config-panel/` | Metadata-driven relationship options displaying `EntityRelationship.DisplayName` / `Description` (and `Configuration.UI.join`), plus entity-scoped `MJ: Lists` options. |

### Phase 3 (Non-Regressing Structured Smart Filter — Separate PR)
| File | Change |
|---|---|
| `metadata/prompts/templates/views/smart-filter-generation.template.md` | Emit structured `CompositeFilterDescriptor` JSON for root fields, related hops, rolling dates, and list membership by ID; retain SQL fallback for `{%UserView%}`, aggregates/counts, geo, and custom SQL expressions. |
| `packages/MJCoreEntitiesServer/src/custom/MJUserViewEntityServer.server.ts` | Route Smart Filter output between metadata-validated `FilterState` (`WhereClause = '1 = 0'`) and existing `SmartFilterWhereClause` fallback. |

---

## References

- [`guides/FILTER_BUILDER_AND_EVALUATION.md`](../guides/FILTER_BUILDER_AND_EVALUATION.md) — "One JSON, three runtimes" contract (PR #4185, PR #6474).
- [`plans/orm-improvements-ef-comparison.md`](orm-improvements-ef-comparison.md) — Structured `RunViewParams.Filter`, `CompositeFilterSQLCompiler`, parity testing (`:334`), and open questions (`:198, 355-356`, PR #6474; follow-ups PR #6489, PR #6490).
- [`plans/alternate-base-views.md`](alternate-base-views.md) & [`guides/ALTERNATE_BASE_VIEWS_GUIDE.md`](../guides/ALTERNATE_BASE_VIEWS_GUIDE.md) — Layered Base Views, Alternate Base Views, and `resolveEffectiveBaseViewTarget` (PR #6022).
- [`plans/polymorphic-foreign-keys.md`](polymorphic-foreign-keys.md) & `metadata/CLAUDE.md:99-123` — `EntityField.EntityIDFieldName` (`D3`), `RecordID` encoding inventory (`D1`), deferred allow-list (`D4`), and Layer 0/1 fixes (PR #4321).
- [`guides/NATIVE_RLS_GUIDE.md`](../guides/NATIVE_RLS_GUIDE.md) — View-layer RLS wrappers, session stamping, and `RewriteRLSClauseForTargetRelation`.
- `packages/MJCore/src/generic/listMembershipFilter.ts:16-27`, `packages/Angular/Explorer/list-detail-grid/src/lib/ng-list-detail-grid.component.ts:315-338`, `packages/MJCore/src/generic/compositeKey.ts:519-520`, `packages/MJCoreEntities/src/custom/MJListDetailEntityExtended.ts:85-88`, `packages/MJServer/src/generic/RunViewResolver.ts:190-195, 353-358`, `packages/GraphQLDataProvider/src/graphQLDataProvider.ts:1602-1608`, `migrations/v6/V202611251202__v6.3.x__ListDetail_Cascade_Delete_With_List.sql` — List membership SQL, `RecordID` encoding, `ON DELETE CASCADE`, and `BypassCache` precedents.
- MJ Issue #552 (`{%UserView%}` composition), Issue #4053 (natural-key `EntityRelationship` guards), Issue #4569 (IS-A child inherited FK metadata), PR #4392 (`UserSearchString` screening), PR #5600 (PascalCase `ngOnChanges` fix), PR #6223 (platform `WhereClause` transform), PR #6642 (Lists refresh from views/queries; `BaseScheduledJob.ts:246-260`, `ListRefreshSource.ts:64-68, 164`, `approvals.ts:163-175`).
