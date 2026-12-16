# @memberjunction/ng-integration-analytics

Widgets and pure functions that show what an integration connector did in its sync runs. The data
comes from `CompanyIntegrationRun.AnalyticsJSON` (typed as `IConnectorRunAnalytics` in
`@memberjunction/core-entities`), which the integration engine writes at the end of each run.

The package is a widgets layer (`mjUILayer: "widgets"`): it does not load data and does not
navigate. The host page loads the runs and handles the events.

## Pure functions

| Function | Use |
|---|---|
| `ParseConnectorRunAnalytics(json)` | Parses `AnalyticsJSON`. Returns `null` for an empty or invalid value. |
| `BuildConnectorRunAnalyticsRows(records)` | Turns run records into table rows (one row per run). |
| `SummarizeConnectorRuns(rows)` | Run count, failed runs, connector failures, connector success rate, HTTP calls. |
| `HTTPStatusCounts(analytics)` | Count for each HTTP status code, in numeric order. |
| `BuildConnectorDriftRows(analytics)` | Undeclared and missing fields for each object, with the object name. |
| `FailureCauseLabel(cause)` | Display label for a failure cause. |
| `UserCanViewConnectorAnalytics(provider)` | True for an Owner user or a holder of `Diagnostics: Run Sessions` or `System Administrator` (or a parent). This is a UI check only. |

The connector success rate counts only runs that failed with the cause `connector`. A failure with
any other cause (credential, vendor, configuration, platform, unknown) does not lower it.

## Widgets

Both widgets are standalone.

```html
<mj-connector-run-table
  [Rows]="rows"
  [SelectedRunID]="selectedRunID"
  (RunSelected)="OnRunSelected($event)">
</mj-connector-run-table>

<mj-connector-run-detail
  [Row]="selectedRow"
  (CloseRequested)="CloseDetail()">
</mj-connector-run-detail>
```

| Widget | Inputs | Outputs |
|---|---|---|
| `mj-connector-run-table` | `Rows: ConnectorRunAnalyticsRow[]`, `SelectedRunID: string \| null` | `RunSelected: ConnectorRunSelectedEventArgs` |
| `mj-connector-run-detail` | `Row: ConnectorRunAnalyticsRow \| null` | `CloseRequested: void` |

The detail widget shows the HTTP totals and response times, the count for each status code, one
row for each object, and the fields and objects that the connector does not declare.

## Tests

```bash
pnpm test          # node tests for the functions, DOM tests for the widgets
pnpm run test:types
```
