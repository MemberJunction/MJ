---
"@memberjunction/integration-test-suite": patch
"@memberjunction/server": patch
---

Add real GraphQL wire auth-negative probes (`IT-MJ-0351` `GR3`) for all 17 previously uncovered `@RequireSystemUser()` operations across `RSUResolver` and `IntegrationDiscoveryResolver` and ratchet `resolver-coverage-manifest.json` `maxMissingAuthNegative` down by 17 (`366` -> `349`).
