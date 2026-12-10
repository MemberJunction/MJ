---
"@memberjunction/core": minor
"@memberjunction/integration-engine": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
---

Record what a connector did during each sync run and store it on the run row.

- `ConnectorRunRecorder` and `ClassifyFailureCause` collect the HTTP calls, the result of each object and the schema drift of one run, and give each failure one cause (credential, vendor, configuration, platform, connector or unknown), so that a failure rate can show the part that the connector is responsible for.
- The integration engine makes one recorder for each sync run. It records each object and direction, including an object whose sync throws, and returns the summary as `SyncResult.Analytics`.
- `BaseRESTIntegrationConnector.AttachRunRecorder` records each HTTP call of a REST connector: status, response time, retries and `Retry-After` headers.
- New column `CompanyIntegrationRun.AnalyticsJSON` (typed as `IConnectorRunAnalytics`) holds the summary. The engine writes it when the run ends, and when the run fails, with the cause of the failure. It holds no URL, no record ID, no query text and no record data. The summary is not sent anywhere.
