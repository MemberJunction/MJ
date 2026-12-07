---
"@memberjunction/core": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/testing-cli": minor
"@memberjunction/cli": minor
"@memberjunction/integration-test-suite": minor
---

Bind fast classification models (`Gemini 4 Hydrogen`) onto `Graph Concept Resolution`, add configurable bounded concurrency (`GraphMaxSectionConcurrency`, `RunRealPipelineExtraction`, `RunCanonContradictionSweep`, `MatchSectionConcepts`, and the CWRS live contradiction driver via `canon.contradictionSweep.concurrency`, `canon.graph.conceptMatchConcurrency`, and `canon.graph.docConcurrency`), enforce in-flight spend reservations via `ConcurrentSpendBudget`, add cross-process `UQ_GraphConcept_GraphID_Name` unique-violation recovery with D68 readability/rejection checks in `GraphStageConceptWriter`, eliminate `IT223.W5CL1` invalid `'concepts-only'` grounding fallback in favor of explicit Slice 4.4/5.6 `'none'`, reuse `STRONG_GOLD_SET_LIVE` extractions in `DRAFT_REPORTING_LIVE` and `JUDGE_LIVE`, give `IT202` and `IT223` `MaxExecutionTimeMS: 600000` with `DRAFT` defaults under the 7 Dec ruling (retaining `STRONG` opt-in), add `--exclude-test` to `mj test suite` and run `IT202`/`IT223` concurrently in isolated OS processes in `.github/workflows/integration.yml`, serialize per-graph in-process commits in `GraphStageSectionPersister`, extract JSON objects cleanly past thinking preambles in `ParseModelJSONObject`, and harden `cleanupSlice44LiveArtifacts` FK teardown.
