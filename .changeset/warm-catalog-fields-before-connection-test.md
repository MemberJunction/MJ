---
"@memberjunction/integration-engine": patch
---

Warm per-connection catalog object fields in batched, budget-aware queries (`WarmCatalogObjects`) before invoking `Connector.TestConnection` in `IntegrationConnectorCreationPipeline.stageConnectionTest`, add an optional `BaseIntegrationConnector.GetConnectionTestObjectNames` hook so connectors can declare specific objects (or `[]`) to warm even on wide catalogs past `FIELD_ROW_BUDGET`, emit a diagnostic warning when default pre-warming leaves active objects cold, and release all pins in a `finally` block so cold-start discovery runs after a restart do not see empty `GetCachedFields` results.
