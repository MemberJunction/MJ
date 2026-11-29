# Actions Dashboard & Summary Widget

Angular dashboard components and pluggable Home/Dashboard/Desktop widget for MemberJunction Actions (`@memberjunction/ng-dashboards`).

## Components & Primitives Adoption

- **Overview (`ActionsOverviewComponent`)**: Extends `BaseResourceComponent`, wraps metrics inside `<mj-surface>` + five `<mj-stat-tile>` cards (`Total Actions`, `Total Executions`, `Categories`, `AI Generated`, `Action Gallery`), organizes lists (`CategoryStats`, `RecentActions`, `RecentExecutions`) in `<mj-card>` + `<mj-row>`, and renders status pills using `<mj-badge>`.
- **Execution Monitoring (`ActionExecutionMonitoringComponent`)**: Extends `BaseResourceComponent`, renders execution summary metrics in `<mj-surface>` + six `<mj-stat-tile>` cards, trend/error panels in `<mj-card>`, and result status chips in `<mj-badge>`.

## Pluggable Widget (`ActionsSummaryWidgetComponent`)

- **Selector**: `mj-actions-summary-widget` (`standalone: true`)
- **Registration**: `@RegisterClass(BaseDashboardPart, 'ActionsSummaryWidget')` (`ACTIONS_SUMMARY_WIDGET_CLASS`), exported and tree-shake-retained by [`actions-dashboards.module.ts`](../actions-dashboards.module.ts) via `LoadActionsSummaryWidget()` and `LoadActionsDashboardsWidgets()`.
- **Surfaces**: `SupportedSurfaces: ['home', 'dashboard', 'desktop-widget']`
- **Configurable Settings**: `maxItems` (default `5`)
- **Data Access**: Queries `MJ: Actions` and `MJ: Action Execution Logs` via `RunView.FromMetadataProvider(this.ProviderToUse)` with `ResultType: 'simple'`.
