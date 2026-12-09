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

Add relationship-aware structured filters (`RelatedFilterDescriptor`), rolling relative date values (`RelativeDateValue`), and fail-closed list membership filters (`ListFilterDescriptor`) to MemberJunction's shared `CompositeFilterDescriptor` model, dual-dialect SQL compiler (`CompositeFilterSQLCompiler`), in-memory evaluator (`CompositeFilter`), and runtime-compiled `MJ: User Views` path:

- **Fail-closed hardening (closes a fail-open):** `CompositeFilter.normalize`, `CompositeFilter.Evaluate`, and `CompositeFilterSQLCompiler` now fail closed on unrecognized non-empty filter nodes, non-empty bare arrays, and unknown plain-object filter values instead of silently evaluating them as unrestricted empty filters, while deliberately normalizing legacy empty/partial `FilterState` shapes (`{}`, `[]`, `{ logic }`, `{ filters }`). `LocalCacheManager` invalidates cache slots when batched maintenance throws.
- **Related-entity hops (`RelatedFilterDescriptor`):** Supports `reverse`, `forward` (including soft foreign keys), and `polymorphic` (`EntityField.EntityIDFieldName`) traversals with `any` / `none` quantifiers, nested multi-hop composition (default depth cap 4, hard cap 8), `AlternateBaseView` outer-relation correlation, and per-hop `CanRead`, field-level security, and row-level security enforcement on SQL Server and PostgreSQL.
- **Rolling relative dates (`RelativeDateValue`):** Resolves `{ relative: 'last' | 'next', amount, unit: 'days' }` in TypeScript from one UTC calendar-day instant per query/evaluation and binds ordinary `Date` parameters on both SQL Server and PostgreSQL.
- **Fail-closed list membership (`ListFilterDescriptor`):** Compiles `any` / `none` membership against `MJ: List Details` joined to `MJ: Lists` on `EntityID`, matching both bare and `ID|<uuid>` encodings, with mandatory pre-compile list validation for both quantifiers so deleted, unreadable, or wrong-entity lists fail closed.
- **Runtime-compiled User Views & UI routing:** Views whose `FilterState` requires runtime compilation store `'1 = 0'` in `WhereClause`, compile parameterized SQL at execution time (including inside `{%UserView%}` template references), conditionally hash `FilterState` in `ComputeUserViewFingerprintAsync`, bypass SmartCache/`BaseEngine` immediate mutation, and route through `ViewID`/`ViewEntity` in `EntityViewerComponent` and `EntityDataGridComponent`.
- **Filter builder input stability & Phase 2 UI authoring:** Memoizes `FilterBuilderComponent.EffectiveFields`, stabilizes `ResolvedSources`, fixes canonical PascalCase `ngOnChanges` handling in `FilterBuilderComponent` and `FilterRuleComponent`, adds related-entity group authoring (`Has any` / `Has no`), Fixed vs. Relative rolling-date authoring (`Last` / `Next N days` + presets), and entity-scoped List membership authoring (`In list` / `Not in list`) in `@memberjunction/ng-filter-builder`, and wires metadata-driven relationship & list discovery in `ViewConfigPanelComponent`.
