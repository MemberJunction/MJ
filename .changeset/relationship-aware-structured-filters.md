---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/lists": minor
"@memberjunction/ng-filter-builder": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-list-management": minor
---

Add relationship-aware structured filters (`RelatedFilterDescriptor`), rolling relative date values (`RelativeDateValue`), and fail-closed list membership filters (`ListFilterDescriptor`) to MemberJunction's shared `CompositeFilterDescriptor` model, dual-dialect SQL compiler (`CompositeFilterSQLCompiler`), in-memory evaluator (`CompositeFilter`), runtime-compiled `MJ: User Views` path, and Angular filter builder UI:

- **Related-entity hops (`RelatedFilterDescriptor`):** Supports `reverse` (with parent key constrained to declared metadata), `forward` (including soft foreign keys), and `polymorphic` (`EntityField.EntityIDFieldName`) traversals with `any` / `none` quantifiers, nested multi-hop composition (default depth cap 4, hard cap 8), `AlternateBaseView` outer-relation correlation, and fail-closed per-hop `CanRead`, protected-entity, field-level security, and row-level security enforcement on SQL Server and PostgreSQL.
- **Rolling relative dates (`RelativeDateValue`):** Resolves `{ relative: 'last' | 'next', amount, unit: 'days' }` (`1..3650`) in TypeScript via `ResolveContextToken('Context.Today', ...)` from one clock instant and IANA time zone (`RunViewParams.TimeZone`; UTC when unset) per query/evaluation and binds ordinary `Date` parameters on both SQL Server and PostgreSQL.
- **Fail-closed list membership (`ListFilterDescriptor`):** Compiles `any` / `none` membership against `MJ: List Details` joined to `MJ: Lists` on `EntityID`, matching both bare and `ID|<uuid>` encodings, with mandatory pre-compile list validation and per-hop security for both quantifiers so deleted, unreadable, or wrong-entity lists fail closed.
- **Runtime-compiled User Views & cache safety:** Views whose `FilterState` requires runtime compilation store `'1 = 0'` in `WhereClause`, compile parameterized SQL at execution time (including inside `{%UserView%}` template references with aliased `_mj_uvN` subqueries and per-call cryptographic nonce isolation), conditionally hash `FilterState` in `ComputeUserViewFingerprintAsync`, bypass SmartCache/`BaseEngine` immediate mutation, invalidate `LocalCacheManager` slots when batched maintenance throws, and route through `ViewID`/`ViewEntity` in `EntityViewerComponent` and `EntityDataGridComponent`. Existing legacy views and filters preserve exact backward-compatible behavior.
- **Filter builder input stability & Phase 2 UI authoring:** Memoizes `FilterBuilderComponent.EffectiveFields`, stabilizes `ResolvedSources`, fixes canonical PascalCase `ngOnChanges` handling in `FilterBuilderComponent` and `FilterRuleComponent`, adds related-entity group authoring (`Has any` / `Has no`), Fixed vs. Relative rolling-date boundary authoring (`N days ago` / `N days from now` on ordering operators `gt`/`gte`/`lt`/`lte`), and entity-scoped List membership authoring (`In list` / `Not in list`) in `@memberjunction/ng-filter-builder`, and wires metadata-driven relationship & list discovery in `ViewConfigPanelComponent`.
