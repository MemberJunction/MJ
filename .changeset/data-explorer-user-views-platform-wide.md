---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/interactive-component-types": minor
"@memberjunction/ng-ai-test-harness": minor
"@memberjunction/ng-archive-manager": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-file-storage": minor
"@memberjunction/ng-react": minor
"@memberjunction/ng-record-changes": minor
"@memberjunction/ng-record-process-studio": minor
"@memberjunction/ng-record-tags": minor
"@memberjunction/ng-shared": minor
"@memberjunction/ng-ui-components": minor
"@memberjunction/react-linter": minor
"@memberjunction/react-runtime": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/viewing-core": minor
---

Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):

- Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
- Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
- Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
- Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).
