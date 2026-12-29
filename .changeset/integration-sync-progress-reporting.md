---
"@memberjunction/integration-engine": patch
"@memberjunction/server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/ng-dashboards": patch
---

Fixes live integration sync progress reporting across the engine, ownership persistence, GraphQL layer, and Explorer dashboard:

- Adds `SyncProgressAggregator` to aggregate per-map, per-phase (`Pull` and `Push`) totals, count `EntityMapsCompleted` strictly from completed maps, format multi-map `CurrentEntity` labels, and persist bounded `Maps` summaries in `ProgressJSON`.
- Serializes `RunOwnershipService.WriteProgress` with leading/trailing coalesced flushes, drains in-flight progress writes and heartbeat renewals via `FlushProgress()` before terminal saves, and preserves `ProgressJSON` across full-row entity saves.
- Seeds resumed runs from completed map entries without double-counting interrupted maps, preserves `StartedAt` and prior `TotalRecords`, wires `SyncLogger`/`IntegrationProgressEmitter`/run recorder on resume, and reports progress from PeerSync (`MemberJunctionConnector.RunPipeline`).
- Exposes `RunID`, `Status`, `RecordsDeleted`, and `Maps` on `IntegrationGetSyncProgress` / `IntegrationGetActiveOperations` and adds typed `GetSyncProgress` and `GetActiveOperations` methods to `GraphQLIntegrationClient`. Note for external API consumers: `GetSyncProgressAsync` and `IntegrationGetSyncProgress` now return `IsRunning: true` with `Status: 'Queued'` for queued runs (measuring elapsed time from enqueue `StartedAt`).
- Enriches only `In Progress` runs with `ProgressJSON` in Explorer's `IntegrationDataService` and `ActivityComponent` so live record counts display without downloading `ProgressJSON` for historical runs.
