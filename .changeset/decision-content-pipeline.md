---
"@memberjunction/content-pipeline-base": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/tag-engine": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/integration-test-suite": patch
---

Add multimodal decision-model classification (`DecisionTaxonomyClassifier`, `ClassifierKey: 'DecisionTaxonomy'`) to the Content Pipeline `TagStage`, enabling single-pass classification of raw video, audio, images, PDFs, and text into governed `MJ: Tags`, closed-set `MJ: Content Item Attributes`, and ingestion triage flags via `AIDecisionRunner` / `GeminiDecision` (`gemini-decision-1`), plus optional `ShadowDecisionClassifier` evaluation via `StartShadowDecision`.
