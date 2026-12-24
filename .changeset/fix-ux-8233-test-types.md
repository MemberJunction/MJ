---
"@memberjunction/display-core": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-dashboards": patch
---

Fix TypeScript strict type errors in unit/DOM test files exposed by `test:types` after #8233 (`BulkFieldEditResult`, `IMetadataProvider` run-view narrowing, `EntityFieldInfo` partial fixture typing, `GridDashboardDetailCatalogResult` mock typing, `DashboardNavRequestEvent` / `OpenDashboardNavRequest`, `FormChromeSpec.RelatedRoles`, and `BuildLibraryRailSections` `record` count), and restore the `legend-select-btn` compatibility class on cluster scatter legend buttons dropped during merge conflict resolution.
