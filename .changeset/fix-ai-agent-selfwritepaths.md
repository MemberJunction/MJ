---
"@memberjunction/ng-core-entity-forms": patch
---

Tolerate JSON-encoded string values for `Configuration.payload.selfWritePaths` (and related path list fields) in the AI Agent guardrails/payload form panel so `items.join is not a function` cannot be thrown on change detection.
