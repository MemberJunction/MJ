---
"@memberjunction/ng-card-gallery": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-query-viewer": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
---

Refactor `<mj-query-viewer>` and `<mj-entity-viewer>` as L3A source-bound wrappers over `<mj-data-viewer>` with `SavedQueryDataSource` and `EntityViewDataSource`, persisting canonical `IDisplayConfiguration` to `DisplayState` and `ViewTypeID` (leaving `MJ: Queries.Configuration` untouched), and wire multi-provider-safe `Provider` and `ViewTypeID` threading across Query Browser, `SingleQueryComponent`, `QueryResource`, Chat `DataArtifactViewer`, and Dashboard parts.
