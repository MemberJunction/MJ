---
"@memberjunction/content-pipeline": patch
"@memberjunction/integration-test-suite": patch
---

Eliminate `IT223.W5CL1` invalid `'concepts-only'` grounding fallback (use valid `'none'`), parallelize CWRS corpus chunk embedding and `GraphStage` extraction across documents with a serialized per-graph commit lock and concurrent exact-name re-check in `GraphStageSectionPersister` (preventing `UQ_GraphConcept_GraphID_Name` and transaction-scope collisions), extract JSON objects preceded by model thinking preambles cleanly in `ParseModelJSONObject` across extraction/matching/judge validators, and harden `cleanupSlice44LiveArtifacts` for partial-ingest failures and FK-safe teardown (`EntityRecordDocument`, `AIAgentLearningCycleProposalSource`, `AIAgentRequest`, leaf-first concepts/chunks).
