---
"@memberjunction/display-core": patch
"@memberjunction/viewing-core": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-query-viewer": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-shared": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
---

Add full View <-> Query interoperability (Phases 1 & 2, zero-migration):

- **L0 (`@memberjunction/display-core`)**: Added `GridDetailRelatedQueryPanelConfig`, `GridDetailRowFilterBinding`, `GridDetailEntityAnchorConfig`, and `drilldownTarget` across all 8 non-Grid modalities; implemented sort-invariant FNV-1a row identity keys (`qk:<hash>`) for non-unique/aggregated query datasets in `MJGridController`; generalized master-detail cycle guards to 3-segment `TargetKind::TargetId::BindingFingerprint`; added `TryBuildRowFilterBindingsClause` (SQL Server, PostgreSQL, ANSI, `IS NULL`, half-open `date-bucket` intervals) and regenerated catalog/AI declarations.
- **L2 (`@memberjunction/viewing-core`)**: Added `AnalyzeDatasetGrain`, `DiscoverDrilldownTargets` (ranked Views, permission-filtered Queries with Approved default + `UserInfoEngine` opt-in `MJ.Drilldown.IncludeNonApprovedQueries`, and Form Contributions), `ResolveAccessibleQueryDetailConfig`, `CompileQueryBindings` (`row-field`, `parent-param`, `static`, transforms, `IsServerSet` refusal, FLS enforcement), and `CompileViewFilterBindings` (dual-dialect `PlatformSQL`).
- **L2A/L3A & Explorer (`ng-data-viewer`, `ng-query-viewer`, `ng-entity-viewer`, `ng-explorer-core`, `ng-dashboards`)**: Extended `GridRowDetailComposerComponent` and `MJDataViewerComponent` for `related-query` panels, `ParentQueryParameters` pass-through, `filterBindings`, `entityAnchor` on form contributions/record overviews, target-bound Chart/Pivot/Map drilldown tabs with unconfigured aggregated-query CTA, and `DrilldownNavigateRequested` full-tab navigation; introduced the shared schema-driven `<mj-master-detail-prop-sheet>` in `@memberjunction/ng-data-viewer` consumed by both `<mj-entity-viewer>` and `<mj-query-viewer>`.
