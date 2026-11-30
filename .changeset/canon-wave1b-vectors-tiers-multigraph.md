---
"@memberjunction/ai-vectordb": minor
"@memberjunction/ai-vectors-pinecone": minor
"@memberjunction/ai-vectors-qdrant": minor
"@memberjunction/ai-vectors-sqlserver": minor
"@memberjunction/ai-vectors-pgvector": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/content-autotagging": minor
"@memberjunction/content-pipeline-base": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/integration-test-suite": minor
---

Canon Wave 1b (Findings 116–120, Slice 6.1, Slice 1b.2, Slice 1b.3):
- Isolated `GraphStage` done/retry/fatal state (`GraphOverlay:State`, `GraphOverlay:RetryCount`, `GraphOverlay:RetryDelaySeconds`, `GraphFatal:<section>`) and graph-enabled `Content Pipeline — Graph` `ScopeFilter` without touching `ContentItem.RetryAfter`/`RetryCount`.
- Slice 6.1 (D14, D15, D37, D44, D63–D65): mandatory Canon embedding configuration (`Canon Embedding` prompt + Knowledge Hub settings + fail-closed admin notification via `NotificationEngine`), shared chunk+concept vector space with stored chunk vector reuse, in-run concept vector visibility, post-extraction `Graph Concept Resolution` model verdicts (`same`/`broader`/`narrower`/`distinct`/`conflicts`, rejected suppression, `proposedSynonym` edge attribute), zero whole-graph loads, and D44 `CoverageScore`.
- Slice 1b.2 (D49, D57, D59): configuration-driven `Canon Extraction Strong`, `Canon Extraction Draft`, and cross-vendor `Canon Extraction Judge` tiers, corrected `REAL_DOCS_GOLD_CORPUS` v1.2.0 (29 edits + 15 approved additions), committed live STRONG/DRAFT baselines, 5-run DRAFT variance, D49 judged precision, and deterministic Finding 20 exact replay verification (`IT202`/`IT203`).
- Slice 1b.3 (D60): multi-graph per-source routing with single-extraction fan-out, strict cross-graph reader isolation, Explorer `GraphOverlayConfigurationPanel` admin UI, and dual-DBMS `IT204`.
