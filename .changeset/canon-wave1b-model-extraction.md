---
"@memberjunction/content-pipeline-base": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/integration-test-suite": patch
---

Replace deterministic rule-based concept synthesis in ContentPipeline `GraphStage` with model-backed extraction via the `Graph Concept Extraction` managed prompt, enforce prompt-injection resistance (`Status = 'Proposed'` and edge endpoint validation), add per-section SHA-256 content-hash caching without schema changes and per-source `MaxCostPerRunUSD` budget caps, return `Outcome.Skipped` cleanly when unconfigured, regenerate server bootstrap manifests, and add dual-DBMS deterministic Wave 1b integration checks (`IT201`).
