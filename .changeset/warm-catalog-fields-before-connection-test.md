---
"@memberjunction/integration-engine": patch
---

Warm per-connection catalog object fields in batched, budget-aware queries (`WarmCatalogObjects`) before invoking `Connector.TestConnection` in `IntegrationConnectorCreationPipeline.stageConnectionTest`, add an optional `BaseIntegrationConnector.GetConnectionTestObjectNames` hook so connectors can declare specific objects (or `[]`) to warm even on wide catalogs past `FIELD_ROW_BUDGET`, emit a diagnostic warning when default pre-warming leaves active objects cold, release pins while dropping transiently loaded rows (`ReleaseTransientCatalogObjects`) in a `finally` block, and key `BaseRESTIntegrationConnector.GetCachedFields`'s per-instance memo on `CatalogFieldCacheVersion` and `CurrentCatalogCI` so cold-start discovery runs succeed at ConnectionTest without leaving stale field rows resident for Introspect or subsequent discovery runs.
