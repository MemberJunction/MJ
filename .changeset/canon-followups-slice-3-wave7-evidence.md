---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/core-actions": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/server": minor
---

Canon follow-ups Slice 3 (Wave 7 evidence): persist real extraction evaluation runs from `RealPipelineExtractionRunner` with non-null prompt/config/effort/hash metadata and authoritative `MJ: AI Prompt Runs` totals (removing the fallback hash), give Canon Scorecard measures real DB sources (`MJ: Test Runs` `IT211` for visibility leaks, graph-scoped `MJ: AI Agent Context Items`) or explicit non-ownership markers, load stored concept embeddings for D67 near-duplicate grouping and report post-filtering `EvaluatedConceptCount`, clear `GraphScorecardRun.ExtractionEvaluationRunID` before deleting evaluation runs (S20), align Wave 7 evidence entity metadata (`TrackRecordChanges: false` + descriptions), remove the test-only `_concepts` fallback from `GraphEngine`, and strengthen A62/S20/A68 integration checks.
