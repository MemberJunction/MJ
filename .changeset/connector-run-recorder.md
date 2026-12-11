---
"@memberjunction/core": minor
"@memberjunction/integration-engine": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-integration-analytics": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/health": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/scheduling-engine": minor
---

Record what a connector did during each sync run and store it on the run row.

- `ConnectorRunRecorder` and `ClassifyFailureCause` collect the HTTP calls, the result of each object and the schema drift of one run, and give each failure one cause (credential, vendor, configuration, platform, connector or unknown), so that a failure rate can show the part that the connector is responsible for.
- The integration engine makes one recorder for each sync run. It records each object and direction, including an object whose sync throws, and returns the summary as `SyncResult.Analytics`.
- `BaseRESTIntegrationConnector.AttachRunRecorder` records each HTTP call of a REST connector: status, response time, retries and `Retry-After` headers.
- New column `CompanyIntegrationRun.AnalyticsJSON` (typed as `IConnectorRunAnalytics`) holds the summary. The engine writes it when the run ends, and when the run fails, with the cause of the failure. It holds no URL, no record ID, no query text and no record data. The summary is not sent anywhere.
- New package `@memberjunction/ng-integration-analytics`: functions that turn `AnalyticsJSON` into table rows and totals, the access rule, and two widgets (`mj-connector-run-table`, `mj-connector-run-detail`).
- New "Connector analytics" page in the Integrations app. It shows the runs that have a summary, with filters for integration and date range, the connector success rate, and the detail of one run (HTTP status counts, retries, response times, one row for each object, undeclared fields and objects). Only Owner users and users with the `Diagnostics: Run Sessions` or `System Administrator` authorization see the runs.
- Shared telemetry can carry the metadata IDs of integrations, integration objects and integration object fields, and the new `Integration` telemetry category.
- New tables `TelemetryConfig`, `TelemetryWatermark`, `TelemetryOutboundQueue` and `TelemetryAuditLog` hold the telemetry consent tier, the last window sent for each section, the signed packages waiting to be sent and one audit row for each delivery attempt. New credential type `Telemetry Signing Key`, authorization `Telemetry: Manage Consent` and API scopes `telemetry` and `telemetry:manage`.
