# Data Explorer Dashboard & Entities Widget

Angular dashboard components and pluggable Home/Dashboard launcher widget for MemberJunction Data Explorer (`@memberjunction/ng-dashboards`). See [`guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) for the full cross-stack architecture.

## Components & Primitives Adoption

- **Data Explorer Home/Dashboard (`DataExplorerDashboardComponent`)**: Extends `BaseDashboard` (`BaseResourceComponent`), renders entity record-count and quick-access badges using `<mj-badge>`, frames the search hero banner with `<mj-surface>`, displays application/entity launcher items inside `<mj-card>`, structures quick-access rows with `<mj-row>`, wraps navigation and content areas in an accessible `<mj-split-pane>` whose width and collapse preferences persist via `UserInfoEngine.Instance` (`mj.dataExplorer.layout.v1`), delegates record view CRUD, categories, granular sharing, Alternate Base View selection, toolbar chrome, and record inspector drawer management to `<mj-view-workspace>`, and discovers entity view modes dynamically through `ViewTypeEngine.Instance`.
- **Pin to Home & Add to Dashboard (`view-pin-and-dashboard.helper.ts`, `AddViewToDashboardDialogComponent`)**: `PinUserViewToHome` / `IsUserViewPinnedToHome` / `BuildUserViewPinInput` pin active `MJ: User Views` records to Home (`ResourceType: 'User Views'`, camelCase `viewId`), and `AddViewToDashboardDialogComponent` (`mj-add-view-to-dashboard-dialog`) invokes `AddUserViewToDashboard` to insert a `'View'` part into base dashboard layouts or personal user overrides (`MJ: Dashboard User States`).

## Pluggable Widget (`DataExplorerEntitiesWidgetComponent`)

- **Selector**: `mj-data-explorer-entities-widget` (`standalone: true`)
- **Registration**: `@RegisterClass(BaseDashboardPart, 'DataExplorerEntitiesWidget')` (`DATA_EXPLORER_ENTITIES_WIDGET_CLASS`), exported and tree-shake-retained by [`data-explorer-dashboards.module.ts`](../data-explorer-dashboards.module.ts) via `LoadDataExplorerEntitiesWidget()` and `LoadDataExplorerDashboardsWidgets()`.
- **Surfaces**: `SupportedSurfaces: ['home', 'dashboard']`
- **Configurable Settings**: `maxEntities` (default `6`)
- **Data Access**: Reads accessible metadata entities (`IncludeInAPI` + `GetUserPermisions(currentUser).CanRead`) or falls back to `MJ: Entities` via `RunView` (`ResultType: 'simple'`).
