---
"@memberjunction/content-pipeline": patch
---

Add deterministic gold-set extraction scorer (`EquivalenceResolver`, `GoldSetScorer`) with gold-first anti-collapse equivalence resolution and undirected edge support, a real 3-stage (`Segment` -> `Tag` -> `Graph`) extraction runner (`RunRealPipelineExtraction`) with Wave 0 baseline (`wave0-real-pipeline-baseline.json`) over 10 real repository guides, a 15-document unit-test suite measuring the rule-based synthesizer on synthetic fixtures (`wave0-baseline.json`), and recorded Wave 0 metrics in `plans/complete/canon/canon-factory-run-log.md`.
