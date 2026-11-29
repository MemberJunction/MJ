# Scheduling Dashboard & Health Widget

Angular dashboard components and pluggable Home/Dashboard/Tray health widget for MemberJunction Scheduled Jobs (`@memberjunction/ng-dashboards`).

## Components & Primitives Adoption

- **Overview (`SchedulingOverviewComponent`)**: Renders the system health banner in `<mj-surface>`, four KPI cards (`Active Jobs`, `Recent Runs`, `Success Rate`, `Active Locks`) using `<mj-stat-tile>`, live/upcoming panels inside `<mj-card>`, execution/lock rows using `<mj-row>`, and status indicators with `<mj-badge>`.
- **Jobs (`SchedulingJobsComponent`) & Activity (`SchedulingActivityComponent`)**: Render job and job-type cards using `<mj-card>` and status/count chips using `<mj-badge>`.

## Pluggable Widget (`SchedulingHealthWidgetComponent`)

- **Selector**: `mj-scheduling-health-widget` (`standalone: true`)
- **Registration**: `@RegisterClass(BaseDashboardPart, 'SchedulingHealthWidget')` (`SCHEDULING_HEALTH_WIDGET_CLASS`), exported and tree-shake-retained by [`scheduling-dashboards.module.ts`](../scheduling-dashboards.module.ts) via `LoadSchedulingHealthWidget()` and `LoadSchedulingDashboardsWidgets()`.
- **Surfaces**: `SupportedSurfaces: ['home', 'dashboard', 'tray']`
- **Configurable Settings**: `maxRuns` (default `5`)
- **Data Access**: Queries `MJ: Scheduled Jobs` and `MJ: Scheduled Job Runs` via `RunView.FromMetadataProvider(this.ProviderToUse)` with `ResultType: 'simple'`.
