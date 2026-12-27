---
"@memberjunction/integration-engine": patch
---

Warm per-connection catalog object fields in batched, budget-aware queries (`WarmCatalogObjects`) before invoking `Connector.TestConnection` in `IntegrationConnectorCreationPipeline.stageConnectionTest`, emit a diagnostic warning when the row budget leaves active objects cold, and release all pins in a `finally` block so cold-start discovery runs after a restart do not see empty `GetCachedFields` results.
