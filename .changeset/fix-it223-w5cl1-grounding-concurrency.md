---
"@memberjunction/core": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/integration-test-suite": minor
---

Bind fast classification models (`Gemini 4 Hydrogen`) onto `Graph Concept Resolution`, add configurable bounded concurrency to `RunCanonContradictionSweep`, `MatchSectionConcepts`, and the CWRS live contradiction driver (`canon.contradictionSweep.concurrency`, `canon.graph.conceptMatchConcurrency`, `canon.graph.docConcurrency`), add cross-process `UQ_GraphConcept_GraphID_Name` unique-violation recovery with D68 readability/rejection checks in `GraphStageConceptWriter`, eliminate `IT223.W5CL1` invalid `'concepts-only'` grounding fallback in favor of explicit Slice 4.4/5.6 `'none'`, serialize per-graph in-process commits in `GraphStageSectionPersister`, extract JSON objects cleanly past thinking preambles in `ParseModelJSONObject`, and harden `cleanupSlice44LiveArtifacts` FK teardown.
