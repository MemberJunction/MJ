# @memberjunction/ng-integration-analytics

## 6.3.0-edge.7

### Minor Changes

- Modernize the Integrations application into a 4-tab layout (`Overview`, `Integrations`, `Activity`, `Schedules`) built on the composable Card Grid dashboard architecture, consolidate Activity and Connector Analytics into one **Activity & Telemetry** workspace, improve error visibility, and expose additional integration framework operations in `GraphQLIntegrationClient`:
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

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 8c2b191: Record what a connector did during each sync run and store it on the run row.
  - `ConnectorRunRecorder` and `ClassifyFailureCause` collect the HTTP calls, the result of each object and the schema drift of one run, and give each failure one cause (credential, vendor, configuration, platform, connector or unknown), so that a failure rate can show the part that the connector is responsible for.
  - The integration engine makes one recorder for each sync run. It records each object and direction, including an object whose sync throws, and returns the summary as `SyncResult.Analytics`.
  - `BaseRESTIntegrationConnector.AttachRunRecorder` records each HTTP call of a REST connector: status, response time, retries and `Retry-After` headers.
  - New column `CompanyIntegrationRun.AnalyticsJSON` (typed as `IConnectorRunAnalytics`) holds the summary. The engine writes it when the run ends, and when the run fails, with the cause of the failure. It holds no URL, no record ID, no query text and no record data. The summary itself stays on the install. With consent, the share layer sends rows made from it (one row for each run), as `docs/telemetry-shareable-schema.md` describes in "Connector runs".
  - New package `@memberjunction/ng-integration-analytics`: functions that turn `AnalyticsJSON` into table rows and totals, the access rule, and two widgets (`mj-connector-run-table`, `mj-connector-run-detail`).
  - New "Connector analytics" page in the Integrations app. It shows the runs that have a summary, with filters for integration and date range, the connector success rate, and the detail of one run (HTTP status counts, retries, response times, one row for each object, undeclared fields and objects). Only Owner users and users with the `Diagnostics: Run Sessions` or `System Administrator` authorization see the runs.
  - Shared telemetry can carry the metadata IDs of integrations, integration objects and integration object fields, and the new `Integration` telemetry category.
  - New tables `TelemetryConfig`, `TelemetryWatermark`, `TelemetryOutboundQueue` and `TelemetryAuditLog` hold the telemetry consent tier, the last window sent for each section, the signed packages waiting to be sent and one audit row for each delivery attempt. New credential type `Telemetry Signing Key`, authorization `Telemetry: Manage Consent` and API scopes `telemetry` and `telemetry:manage`.
  - Run records also hold the connector version and the trigger of the run (`Scheduled`, `Manual` or `Webhook`).
  - The share layer has payload providers. Each provider adds one section of tables to the package. The first provider adds the `ConnectorRuns` section: tables `Runs`, `Objects` and `MissingFields`.
  - New Blue Cypress product sink. It sends signed packages to the Blue Cypress receiver.
  - New hourly scheduled job `Telemetry Share`. It builds, queues and sends the packages. It ships `Disabled`. Selecting a consent tier other than `Off` turns it on. When the environment variables `MJ_TELEMETRY_SHARE_TIER`, `MJ_TELEMETRY_INSTALL_ID` and `MJ_TELEMETRY_SIGNING_KEY` are set, they give the consent and it cannot be set on the install. At server start, the server applies that consent and sets the job status to match.
  - New consent store and two remote operations, `Telemetry.GetConsent` and `Telemetry.SetConsent`, that read and set the consent tier. After the caller is authorized, they read and write as the system user. A tier change saves the tier and the job status in one transaction.
  - Only the server's own telemetry code writes the telemetry tables, as the system user. Server entity classes in `@memberjunction/core-entities-server` refuse other writers, audit rows cannot be updated or deleted, and only one config row can exist. The `UI` role does not read the config, queue or audit log rows.
  - The send job checks each queued package against its stored SHA-256 and its schemas before it signs it, and does not send a package that fails. The receiver address must be https (http only for localhost, 127.0.0.1 and ::1). `MJ_TELEMETRY_ENDPOINT_URL` sets the address in place of the config row.
  - Sending starts at consent time: when the tier rises, each section that the new tier includes starts at the time of the change, so nothing recorded before consent is sent. Connector versions are sent as major.minor.patch only.
  - New "Telemetry sharing" page in Admin > Monitoring. It shows the consent tier and lets an administrator change it.
  - New "Preview what sharing sends" button on the Connector analytics page. It shows the connector rows that sharing would send.

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
