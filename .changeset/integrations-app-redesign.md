---
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/ng-integration-analytics": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-shared": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-bootstrap": patch
---

Modernize the Integrations application into a 4-tab layout (`Overview`, `Integrations`, `Activity`, `Schedules`) built on the composable Card Grid dashboard architecture, consolidate Activity and Connector Analytics into one **Activity & Telemetry** workspace, improve error visibility, and expose additional integration framework operations in `GraphQLIntegrationClient`:

- **`@memberjunction/graphql-dataprovider`**: Expand `GraphQLIntegrationClient` with `ProbeCredentials`, `ReactivateConnection`, `EnqueueSync`, `ListSchedules`, `ListCustomColumnCandidates`, `PromoteCustomColumns`, `GetSyncConfig`, `SetSyncConfig`, `GetConnectorSettingsSchema`, `GenerateAction`, `StartSchemaRefresh`, `SchemaEvolution`, `ListRuns`, and `TailRunEvents`, and extend `DeactivateConnection`, `StartSync`, `CreateSchedule`, and `GetSyncHistory`.
- **`@memberjunction/ng-integration-analytics`**: Guard `ParseConnectorRunAnalytics`, `HTTPStatusCounts`, and `BuildConnectorDriftRows` against partial `AnalyticsJSON` payloads, normalize shorthand `P50Ms`/`P95Ms` latency fields, prevent `null ms` rendering, and add an optional `[ShowHeader]` input on `<mj-connector-run-detail>`.
- **`@memberjunction/ng-dashboards` (`Integration`)**:
  - Replace the hardcoded Overview view with `<mj-dashboard-editor>` in `card-grid` mode backed by `Integrations Overview` dashboard metadata, a 5-card live KPI header strip, a shared `IntegrationOverviewDataService`, and 8 standalone compiled `BaseDashboardPart` widgets (`IntegrationKpiSummaryWidget`, `IntegrationHealthGridWidget`, `IntegrationRecentActivityWidget`, `IntegrationSyncVolumeWidget`, `IntegrationScheduleTimelineWidget`, `IntegrationDriftAlertsWidget`, `IntegrationConnectorHealthWidget`, `IntegrationActiveOpsWidget`).
  - Consolidate `Activity` and `Connector analytics` into one **Activity & Telemetry** tab (`All Runs | Connector Telemetry` mode switcher, 4-card telemetry KPI strip, 4-tab Run Inspector with `Entities`, `Telemetry`, `API Logs`, and `Live Tail`, and `Share Preview`, gated by `UserCanViewConnectorAnalytics()`). Retain `ConnectorAnalyticsComponent` registered for backward-compatible deep links.
  - Compact Integrations Directory cards (Cards/Table view toggle, fixed footer wrapping and clipping, dark-mode delete dialog, null-credential fix, full run status badges), reorganize the Integration Detail toolbar into 4 sub-tabs (`Entity Maps`, `Schema, Drift & Actions`, `Schedules`, `Tuning & Settings`), and fix `VisualFieldEditorComponent` visible-index selection and save error checks.
  - Rebuild Schedules into a compact 52px fleet table, collision-free dynamic-lane 24-hour timeline, and shared `IntegrationScheduleDrawerComponent` backed by `MJ: Scheduled Jobs` GraphQL mutations.
  - Add `IntegrationFeedbackService`, `IntegrationToastHostComponent`, and `IntegrationErrorBannerComponent` across all tabs, fix `IntegrationDataService.ComputeKPIs` error-rate calculation, and remove 4 unused legacy components (`PipelinesComponent`, `MappingWorkspaceComponent`, `IntegrationCardComponent`, `RunHistoryPanelComponent`).
- **`@memberjunction/ng-shared`**: Add `MOVED_NAV_ITEMS` redirect from `Integrations / Connector analytics` to `Integrations / Activity?view=telemetry` so legacy URLs and Home pins continue to open.
- **`@memberjunction/ng-explorer-core` & `@memberjunction/ng-bootstrap`**: Update generated class registration and lazy feature manifests for the new Integration widgets and removed legacy components.
