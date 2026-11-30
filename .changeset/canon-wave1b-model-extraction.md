---
"@memberjunction/content-pipeline-base": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/integration-test-suite": patch
---

Replace deterministic rule-based concept synthesis in ContentPipeline `GraphStage` with model-backed extraction via the `Graph Concept Extraction` managed prompt (with opaque section/item provenance aliases), enforce prompt-injection resistance (`Status = 'Proposed'` and edge endpoint validation), add per-section SHA-256 content-hash caching without schema changes and per-source `MaxCostPerRunUSD` budget caps, return `Outcome.Skipped` when unconfigured and `Outcome.Retry` on mid-run model unavailability, regenerate server bootstrap manifests, and add dual-DBMS deterministic (`IT201`) plus live-model (`IT202`) Wave 1b integration checks with recorded Gemini 4 Hydrogen SG5 replay.
