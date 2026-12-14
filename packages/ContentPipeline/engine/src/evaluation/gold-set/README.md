# Canon Gold-Set Extraction Evaluation (`@memberjunction/content-pipeline`)

Deterministic evaluation harness and cross-vendor judged precision pipeline for measuring Canon concept and graph-edge extraction quality (**MJ 6997 / Wave 0 + Wave 1b**).

## Primary Evaluation Signal: Gold-Set Recall + Provisional D49 Cross-Vendor Judged Precision

Per **D49** and **D50**, **Gold-Set Recall** is the primary headline completeness metric, paired with **D49 Cross-Vendor Judged Precision** as the complementary precision signal. Both target floors are configured in `metadata/application-settings/.canon-eval-settings.json` (`Knowledge Hub` application settings):

1. **Gold-Set Recall (Primary Headline Metric)** (`canon.eval.targetConceptRecall`, default `0.70`; `canon.eval.targetEdgeRecall`, default `0.50`) — measured deterministically by `ScoreGoldSetExtraction` against the sponsor-verified gold set (`REAL_DOCS_GOLD_CORPUS` v1.2.0).
   - **Current STRONG Baseline Status (D72 v2 general prompt after Finding 214, scorer `1.4.1`):** **`0.5435` (`25/46`)** concept recall and **`0.4583` (`11/24`)** edge recall (non-gating `NameMatchedTypeDiffers: 5`), up from pre-D72 stored predictions (`0.4783` [`22/46`] / `0.3333` [`8/24`] under scorer `1.3.0`, and `0.5000` [`23/46`] / `0.3333` [`8/24`] re-scored unchanged under scorer `1.4.1`). Still **misses both D50 recall targets** (`0.70` concept / `0.50` edge). Improving extraction recall remains an open quality gap — not a passed gate.
   - **Governs fallback-list dependency (Finding 215):** `ManagedPromptConceptSynthesizer.ts` (`KNOWN_GRAPH_EDGE_TYPES.Governs.AllowedTargets`) includes `'MJ: Entities'` (matching production `metadata/graph-edge-type-endpoints`), and every newly matched `Governs` edge to an `MJ: Entities` target in the evaluation rig depends on it.
2. **D49 Cross-Vendor Judged Precision (Not Yet Checked by a Person — Provisional Pending D69 Human Spot-Audit)** (`canon.eval.targetJudgedPrecision`, default `0.80`) — because a high-recall model legitimately extracts dozens of grounded domain concepts per guide beyond the hand-curated gold set, raw gold-set precision undercounts valid extractions. An independent judge model from a strictly distinct vendor family (`Canon Extraction Judge` → non-extractor vendors, verified across **all** primary and fallback bindings by `AssertAllJudgeBindingsDistinctFromExtractor` and recorded per verdict from runtime `promptRun` / `modelInfo`) evaluates a deterministic seeded random sample of extracted concepts and semantic edges directly against the source document text, with a 20% human spot-audit sample recorded in `HumanAuditSampleIndices`.
   - **Current STRONG Judged Precision Status (Not Yet Checked by a Person):** **`81/100 = 0.8100`** overall on the D72 v2 STRONG run (`$1.62` / `$1.617838` judge spend, `wave1b-judged-precision.json`, `SchemaVersion: "2.0.0"`, `JudgePromptTemplateSha256: dd7f622d0324...`, `ExtractionPromptTemplateSha256: 8043e52ecd78...`), split **`45/50 = 0.9000` concepts** vs **`36/50 = 0.7200` semantic edges**. The AI judge receives the **whole source document** so cross-section edges are graded accurately, while each verdict separately records a bounded human-audit `SourcePassage` (`<= 12,000` chars; covering concepts and BOTH endpoint sections joined by `\n\n---\n\n` for cross-section edges), `SourcePassageFound`, `SourcePassageMatchMethod`, `SourcePassageMatchedTerm`, and structured `SourceEndpointMatch` / `TargetEndpointMatch` fields on all 50 edge verdicts (Finding 196) with zero silent substitution (**`MissingPassageCount: 0`**, `100/100` verified bounded passages including `17` dual-section edges — match-method breakdown: **`86` `exact`**, **`5` `entity-name`**, **`9` `extracted-section`**, **`0` `synonym`**, **`0` `not-found`**). `BuildBlindAuditSampleItems` in `JudgedPrecisionAuditRequest.ts` strictly refuses (`throw`) any pre-`2.0.0` snapshot or any sampled verdict with `SourcePassageFound !== true` or blank `SourcePassage`, and displays structured endpoint provenance in every audit question and request item. Per **D69**, this figure is **not yet checked by a person** (`HumanAuditStatus: "pending"`, 20% blind human spot-audit at `HumanAuditSampleIndices` not yet completed), so it is **provisional** and is **NOT** reported as meeting the D50 target.

## Corpus Label Versions (`v1.1.0` Wave 0 vs `v1.2.0` Wave 1b)

| Corpus Export | Version | Scope & Provenance | Artifacts Scored Against It |
| --- | --- | --- | --- |
| `REAL_DOCS_GOLD_CORPUS` | **`1.2.0` (Wave 1b)** | 10 real MJ repository guides (`guides/*.md`, 5 domains). Applies the exact 29 sponsor-approved edits and 15 approved additions from PR #7002 comment `7267242773` (**46 gold concepts, 24 gold edges, 3 global `Same As` links**; zero unapproved additions). Every edge obeys `metadata/graph-edge-type-endpoints`. | `wave1b-model-baseline-strong.json`, `wave1b-model-baseline-draft.json`, `wave1b-draft-tier-variance.json`, `wave1b-judged-precision.json`, `wave1b-slice61-semantic-matching-eval.json`, and `IT202` `STRONG_GOLD_SET_LIVE` |
| `REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1` | **`1.1.0` (Wave 0 — frozen)** | Historical Wave 0 label snapshot (33 gold concepts, 23 gold edges) drafted before sponsor spot-check edits. Retained strictly so historical Wave 0 numbers remain exactly re-scorable. | `wave0-real-pipeline-baseline.json` (historical rule-based floor) |
| `Canon-Wave0-GoldSet-15` (`fixtures/index.ts`) | **Synthetic unit fixtures** | Pre-chunked unit-test fixtures (60 concepts, 68 edges) for scorer mechanics only — **not** an end-to-end pipeline baseline. | `wave0-baseline.json` |

## Committed Producer Scripts & Artifact Provenance

All Wave 1b evaluation artifacts are produced by three committed TypeScript rigs under `packages/TestingFramework/integration-test-suite/rigs/`:

1. **Wave 1b Baselines & D49 Judge (`rigs/run-canon-wave1b-baselines.ts`)** — produces `wave1b-model-baseline-strong.json`, `wave1b-model-baseline-draft.json`, `wave1b-draft-tier-variance.json` (`>= 5` DRAFT runs), and `wave1b-judged-precision.json`.
   - Per-document resumable cache directories are keyed by **actual resolved model ID** (from the resolved prompt-model binding and verified against runtime `MJ: AI Prompt Runs.ModelID`) + `configurationID` + active bindings hash + `effortLevel` + **active database `MJ: Template Contents` text SHA-256** (never the template file on disk), with atomic temp-file + rename writes so stale caches are never reused across config, model, failover, effort, or DB template changes.
   - Every baseline snapshot separates converted `PredictedDocuments` (guaranteed free of internal `ephemeral-concept:` IDs) from raw per-section model outputs (`RawModelOutputs`) and captures `PromptRunID` for every section call including zero-concept sections.
   - **Pre-Finding-129 Provenance Note:** Earlier Wave 1b.2 baseline and judge JSONs had been patched by an uncommitted helper (`rescore-baselines.ts`) that re-resolved `ephemeral-concept:` strings inside cached baseline JSON files without re-running the cross-vendor judge. That shortcut has been retired and replaced by committed `rigs/run-canon-wave1b-baselines.ts`, which keeps `RawModelOutputs` separate from converted `PredictedDocuments` and executes the D49 judge directly against the exact converted `PredictedDocuments` (`--judge-only` or `--tier=ALL`).

   ```bash
   # Full run: STRONG baseline + 5x DRAFT baselines & variance + D49 cross-vendor judge on exact STRONG predictions
   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --tier=ALL

   # Re-judge the exact committed wave1b-model-baseline-strong.json predictions without re-running extraction
   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --judge-only

   # Run only STRONG or DRAFT with a custom resumable per-document cache directory
   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --tier=STRONG --cache-dir=.canon-eval-cache
   ```

2. **Slice 6.1 Controlled A/B Semantic Matching Eval (`rigs/run-canon-wave1b-slice61-eval.ts`)** — produces `wave1b-slice61-semantic-matching-eval.json`.
   - Replays the **exact same** section-level extraction (`RawModelOutputs` from the committed baseline, or one live extraction with `--live-extract`) through `GraphStage` twice: Condition A (`MatchingOff`, `CanonVectorAdapter: undefined`) vs Condition B (`MatchingOn`, live configured embedding model + live `Graph Concept Resolution` matcher).
   - **Current rig capabilities (next live rerun):** Scores both conditions with identical `ScoreGoldSetExtraction` options (`ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions']`), records all matcher `PromptRunID`s, keeps `ReplayedExtractionHistoricalCostUSD` strictly separate from `LiveEvalSpendUSD`, evaluates both conditions on **one paired sample** (same deterministic `SampleSeed` via consistent hash pairing) storing full D49 judged precision snapshots (`Verdicts`, `HumanAuditSampleIndices`, `HumanAuditStatus: "pending"`, concept vs edge precision split), and verifies `0` model calls on cached Run 2 plus semantic deduplication on uncached Run 2.
   - **Artifact provenance note (Findings 166 & 183):** The currently committed [`wave1b-slice61-semantic-matching-eval.json`](./wave1b-slice61-semantic-matching-eval.json) was generated by an earlier run of `run-canon-wave1b-slice61-eval.ts` (commit `db1bb674a`) **before** the latest rig updates (adding matcher `PromptRunID` capture, separating `ReplayedExtractionHistoricalCostUSD` from `LiveEvalSpendUSD`, unifying A/B judging onto one paired seed, and upgrading judged snapshots to `SchemaVersion: "2.0.0"`). Its two embedded judged snapshots (`BeforeMatchingOff.JudgedPrecision` and `AfterMatchingOn.JudgedPrecision`) are therefore historical **version-1** judged snapshots (`SchemaVersion: "canon-wave1b-judged-precision/v1"`, predating `SchemaVersion: "2.0.0"`) and will be refused by v2.0.0 D69 audit entrypoints until `run-canon-wave1b-slice61-eval.ts` is next re-run live.
   - **Measured `BeforeMatchingOff` vs `AfterMatchingOn` delta in the `db1bb674a` artifact (`real-doc-07-canon-semantic-graphs` and corpus totals):** Both `BeforeMatchingOff` and `AfterMatchingOn` ran through the same replay extractor in that run. Colon-named concepts (`MJ: Graph Edges`, `MJ: Graph Edge Providers`) kept their edges with matching off (e.g., `Semantic Graphs --[BroaderThan]--> MJ: Graph Edges`, `Semantic Graphs --[BroaderThan]--> MJ: Graph Edge Providers`, `MJ: Graph Edges --[Describes]--> Edge Governance`, `MJ: Graph Edges --[Describes]--> Semantic Graphs`). Across all 10 documents, `BeforeMatchingOff` recorded `322` predicted concepts and `408` scored semantic edges (`55` on `real-doc-07`, versus `60` in `wave1b-model-baseline-draft.json`), while `AfterMatchingOn` recorded `313` predicted concepts (`-9`) and `413` scored semantic edges (`+5` net across 6 documents: `real-doc-03` `+1`, `real-doc-05` `-6`, `real-doc-06` `+1`, `real-doc-07` `+6` [`55 -> 61`], `real-doc-08` `+1`, `real-doc-10` `+2`). That A/B delta reflects the matcher's own merge, relationship-addition, and rewiring output in that run (`MatcherTelemetry`: `289` calls — `7` `Same`, `2` `Broader`, `21` `Narrower`, `259` `Distinct`, `14` proposed synonyms); on `real-doc-07`, `AfterMatchingOn` merged `DiscoverWorkflowPromotionCandidates` and `Graph: Approve Edges` (`68 -> 66` concepts), removed 3 semantic edges, and added 9 semantic edges (rewiring `Graph: Approve Edges` edges onto `Concept & Edge Approval Gate` and adding `BroaderThan`/`NarrowerThan` edges including `RecordLinkEdgeProvider --[NarrowerThan]--> MJ: Graph Edge Providers`, `SharedConceptEdgeProvider --[NarrowerThan]--> MJ: Graph Edge Providers`, `Canon --[BroaderThan]--> Executable Canon`, and the `Provenance Policy` hierarchy edges).

   ```bash
   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-slice61-eval.ts --tier=DRAFT
   ```

3. **Slice 1b.4 Multimodal Eval (`rigs/run-canon-wave1b4-multimodal-eval.ts`)** — produces `wave1b4-multimodal-eval.json` (D66).
   - Runs the live cross-modal embedding check in Canon's shared vector space, executes all 4 multimodal fixtures (diagram PNG, prompt-injection PNG, mixed prose+diagram PNG, and real spoken 16 kHz mono MP3 `fixtures/sample-audio-clip.mp3` — `12312 ms`, synthesized with Apache-2.0 `hexgrad/Kokoro-82M` `af_heart`, provenance, regeneration script `fixtures/generate_sample_audio_clip.py`, and license documented in [`fixtures/README.md`](./fixtures/README.md), shipped to `dist/evaluation/gold-set/fixtures/` during package build — with zero accompanying transcript prose) on STRONG and DRAFT tiers, and verifies `0` model calls on unchanged Run 2 and `0` `Approved` writes. **Video (`video/mp4`) is covered by D66 and deterministic unit/integration tests (`GraphStageMultimodal.test.ts`, `IT205`), and has no live evaluation item in `wave1b4-multimodal-eval.json`.**

   ```bash
   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b4-multimodal-eval.ts
   ```

## Architecture

```mermaid
flowchart LR
    DOCS["Real Repo Docs (guides/*.md)"] --> SEG["SegmentStage (Structural)"]
    SEG --> TAG["TagStage (DeterministicMarkdownKeyword)"]
    TAG --> GRAPH["GraphStage (model extraction, D56)"]
    GRAPH --> CAND["CandidateExtractionSet<br/>(PredictedDocuments + RawModelOutputs)"]
    GOLD["Gold Set v1.2.0<br/>(Canonical Concepts, Synonyms, Edges)"] --> GIDX["Gold EquivalenceResolver<br/>(Resolved FIRST, Immutable)"]
    GIDX --> SCORE["GoldSetScorer<br/>(Concept & Edge Recall)"]
    CAND --> SCORE
    CAND --> JUDGE["D49 Cross-Vendor Judge<br/>(Seeded Random Sample -> Judged Precision)"]
    SCORE --> REP["GoldSetScoreReport"]
```

## Resolution & Scoring Semantics (`GOLD_SET_SCORER_VERSION = 1.4.1`, D73 + Findings 206/209/216/217)

1. **Surface Normalization (`NormalizeConceptSurfaceLabel` & `GetEquivalentConceptSurfaceKeys`)**:
   - **D73 spelling changes (`1.4.0` → `1.4.1`):** Counts arrows (`→`, `->`) as the word `"to"` AND (in `1.4.1`, Findings 209 & 217) also matches hyphen/space separators on arrow-bearing labels (`Request → Response` ↔ `Request-Response` / `Request Response`) without conflating ordinary non-arrow phrases containing `"to"`. Folds singular/plural noun forms to the same token via conservative inflectional singularization (`1.4.1` includes Finding 206 vowel-stem, `-ie`, `-che`, and `-s`-stem fixes; no derivational stemming, so `Configuration` vs `Configure` or `Governance` vs `Governs` never match).
   - Trims, lowercases, expands `&` to `and`, normalizes punctuation/hyphens/underscores to spaces, and collapses whitespace.
   - All prior scorer versions (`'1.3.0'` and `'1.4.0'`) are strictly pinned by `PinnedScorerVersion` so archived snapshots (`wave1b-pre-d72-predictions-archive.json`) replay deterministically forever without drifting.
2. **Gold-First Equivalence & One-to-One Matching (`EquivalenceResolver` + `GoldSetScorer`)**:
   - Gold concepts and gold edges are resolved and counted strictly from gold labels (`GoldConcept.Synonyms` + corpus/document `SameAsLinks`) **before** any candidate `Same As` links are evaluated.
   - Candidate `Synonyms` are **never** unioned into the equivalence graph (`EquivalenceResolver.AddExtractedConcept`), so two distinct predicted concepts can never be merged via shared document tags copied onto concept synonyms (#34).
   - Concept matching is strictly one-to-one: each predicted concept matches at most one gold concept and each gold concept matches at most one predicted concept.
3. **Concept Scoring & Non-Gating `NameMatchedTypeDiffers` (D73)**:
   - Counts every distinct predicted concept after gold/explicit-`Same As` resolution.
   - When `MatchTypeOnConcepts: true` (default), strict matching requires both canonical identity and `ConceptType` to match.
   - Beside the strict figure, every `GoldSetScoreReport` includes a non-gating `NameMatchedTypeDiffers` summary (`Count` + full `Items` list of unmatched gold concepts whose normalized name matched a predicted concept with a different `ConceptType`). It gates nothing and does not change strict TP/recall/precision/F1.
4. **Edge Scoring (Directed + Undirected)**:
   - Resolves `SourceName` and `TargetName` and normalizes `EdgeTypeName` via `NormalizeEdgeTypeLabel`.
   - Follows MJ's edge direction contract (`artifact -> concept` for `Describes`, `Defines`, `Measures`, `Implements`; `policy/concept -> target` for `Governs`).
   - Undirected edge types (`RelatedTo`, `SharesConceptWith`, `Same As` per `metadata/graph-edge-types/.graph-edge-types.json`) are scored symmetrically so reversed undirected edges are not double-penalized.
   - Excludes `Same As` edges (`ExcludeSameAsFromScoredEdges: true`) and optionally provenance edges (`SourcedFrom`, `Mentions`).
   - Filters accidental self-loops created by synonym collapse unless explicitly present in gold.
5. **Empty-Set & Zero-Division Rules**:
   - Empty gold + empty prediction (`TP=0, FP=0, FN=0`) yields `Precision=1, Recall=1, F1=1`.
   - One side empty yields `Precision=0, Recall=0, F1=0`.

## Model Tiers, Eval Targets & Replay vs. Weekly Live Separation (D57 / D59 / D49 / D35)

- **Configuration-only tiers & eval targets (`ModelTierConfig.ts`)**: `STRONG` (`Canon Extraction Strong`), `DRAFT` (`Canon Extraction Draft`), and `Canon Extraction Judge` resolve exclusively from `MJ: AI Configurations` + `MJ: AI Prompt Models` metadata via `AIEngine`. D50/D59/D49 recall and judged precision targets resolve via `ResolveCanonEvalTargets` from `metadata/application-settings/.canon-eval-settings.json` (`Knowledge Hub`). Zero model names, API keys, effort levels, or target floors are hard-coded in production code.
- **Deterministic replay tier (`IT203`, `canon-wave1b-extraction-replay`, `ModelTierConfigResolution.test.ts`, `ModelTierExtraction.replay.test.ts`, `JudgedPrecision.test.ts`)**: tests metadata resolution, config indirection, D35 suite isolation, exact deterministic re-scoring of committed `wave1b-model-baseline-strong.json` / `wave1b-model-baseline-draft.json` (plus zero `ephemeral-concept:` and `RawModelOutputs` separation), `>= 5`-run DRAFT spread (`wave1b-draft-tier-variance.json`), D49 judge artifact integrity and 1:1 matching against `wave1b-model-baseline-strong.json` (`wave1b-judged-precision.json`), and labeled SG5 replay (`sg5-gemini4-hydrogen-replay.json`). Never counts as extraction quality.
- **Weekly live tier (`IT202`, `canon-wave1b-extraction-live`)**: invokes production `RunRealPipelineExtraction` + `GraphStage` + `ManagedPromptConceptSynthesizer` against live configured models (`CANON_EVAL_TIER` defaults to `'DRAFT'` per 7 Dec ruling after `STRONG` exceeded `600,000 ms`; set `CANON_EVAL_TIER=STRONG` to run `STRONG`; `RunRealPipelineExtraction` enables concurrent doc/section execution [`MaxDocumentConcurrency: 4`, `GraphMaxSectionConcurrency: 8`, `MaxConcurrentModelCalls: 16`] when no explicit cost cap is passed; invalid/out-of-range `GraphMaxSectionConcurrency` outside `1..16` throws an explicit error rather than falling back to `1`):
  - `STRONG_GOLD_SET_LIVE`: runs all 10 `REAL_DOCS_GOLD_CORPUS` guides at the active tier (`DRAFT` default; `STRONG` opt-in), writes full predictions + raw outputs + report JSON to `CANON_LIVE_EVAL_OUTPUT_DIR` (default `.canon-eval-runs/`), verifies `10/10` Complete extractions with non-zero concepts/edges, and enforces configured recall floors (`canon.eval.draftTargetConceptRecall = 0.40` / `canon.eval.draftTargetEdgeRecall = 0.28` on `DRAFT`; untouched D50 `canon.eval.targetConceptRecall = 0.70` / `canon.eval.targetEdgeRecall = 0.50` on `STRONG`).
  - `DRAFT_REPORTING_LIVE`: runs (or reuses cached single-doc) `DRAFT` extraction on a real gold guide containing gold edges (`real-doc-03-ai-usage-cost-analytics`), writes its eval artifact, and logs non-gating D59 telemetry.
  - `JUDGE_LIVE`: runs the D49 cross-vendor judge on a 10-item single-doc sample of live predictions for the active tier, writes its verdicts artifact, verifies execution/verdict structure/cross-vendor distinctness, and reports non-gating precision telemetry (overall + concept/edge split; per D50, precision is reported and not gated on a 10-item sample).

## Wave 1b Live Evaluation Results (`REAL_DOCS_GOLD_CORPUS` v1.2.0 + Slice 6.1 + Slice 1b.4)

### 1. Slice 1b.2 Model-Path Baselines (D72 v2 General Prompt, Scorer `1.4.1`) & Provisional D49 Cross-Vendor Judged Precision

Generated directly by the committed runner (`rigs/run-canon-wave1b-baselines.ts --tier=ALL --max-cost-per-doc=15`) against live configured tiers using the Finding 214 cleaned general `Graph Concept Extraction` prompt (`PromptTemplateSha256: 8043e52ecd78...`, `250/250` section `PromptRunID`s captured per run, `RawModelOutputs` stored separately from converted `PredictedDocuments`, zero `ephemeral-concept:` leaks, true per-run completion timestamps and `MaxCostPerDocUSD: 15` recorded in each artifact):

- **Template hash note (Finding 223):** `PromptTemplateSha256` (and `JudgePromptTemplateSha256` / `ExtractionPromptTemplateSha256` in `wave1b-judged-precision.json`) is the SHA-256 of the active database `MJ: Template Contents` rows serialized as JSON (used to key caches against the live DB template rather than disk), NOT the SHA-256 of the raw `.template.md` file on disk (`65e3c6f98f09...` for the Finding 214 extraction template).
- **Per-document cost cap comparability note (`7307204197` / Finding 221):** The `$5.00` `GraphStage` stage default (`DEFAULT_GRAPH_OVERLAY_MAX_COST_USD`) in code and configuration is unchanged. In both prior STRONG runs — pre-D72 (`e1f9ed17ae`, `$25.62`) and first D72 (`3dea05232`, `$29.47`) — the artifacts record `250` of `250` section calls completed in each kept run (`real-doc-05`: `33/33` at `$4.20` / `$4.77`; `real-doc-07`: `47/47` at `$4.63` / `$5.03`). In the Finding 214 STRONG run, `real-doc-05` crossed `$5.00` on section 32/33 (`$5.12`) and `real-doc-07` on section 45/47 (`$5.07`), so `--max-cost-per-doc=15` was passed as a CLI parameter to the evaluation rig so all `250/250` section calls completed (`real-doc-05`: `33/33` at `$4.65`, `real-doc-07`: `47/47` at `$5.18`). Each kept run completed all `250` of `250` section calls.
- **Total attempt spend provenance note (Finding 221):** `TotalAttemptSpendUSD` (and `AttemptCostUnknown`) were added to `ModelTierBaselineSnapshot` and `rigs/run-canon-wave1b-baselines.ts` without regenerating the committed baseline JSON files; `TotalAttemptSpendUSD` will appear in committed baseline snapshots starting from the next live run. Legacy cache entries that lack an attempt record are marked `AttemptCostUnknown: true` rather than reported as known total attempt spend.

| Artifact / Tier | Model (Config) | Gold-Set Concept Recall (Primary) & P / F1 | Gold-Set Edge Recall (Primary) & P / F1 | Non-Gating `NameMatchedTypeDiffers` | D49 Judged Precision (`GPT-6.2 Sol`, OpenAI) — **Not Yet Checked by a Person** | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- |
| [`wave1b-model-baseline-strong.json`](./wave1b-model-baseline-strong.json) | `Gemini 4 Neon` (`effort=100`, `MaxCostPerDocUSD=15`) | **`0.5435` (`25/46`, misses `0.70` target)** · P `0.0408` / F1 `0.0760` (`612` pred) | **`0.4583` (`11/24`, misses `0.50` target)** · P `0.0082` / F1 `0.0162` (`1,336` pred) | **`5`** (`Vectorized Entities`, `Derivation Hierarchies`, `Canon`, `Semantic Graph Schema`, `Plan Mode`) | **`81/100 = 0.8100`** (`45/50 = 0.9000` concepts, `36/50 = 0.7200` edges; `SchemaVersion: "2.0.0"`, whole-document judge, `JudgePromptTemplateSha256: dd7f622d0324...`, `ExtractionPromptTemplateSha256: 8043e52ecd78...`, **`100/100` verified bounded passages / `MissingPassageCount: 0`** [`86` `exact`, `5` `entity-name`, `9` `extracted-section`, `0` `synonym`, `0` `not-found`; `17` dual-section edges; `50/50` edge verdicts with structured `SourceEndpointMatch` + `TargetEndpointMatch`]; **not yet checked by a person** — D69 `HumanAuditStatus: "pending"`, 20 audit indices; **not reported as meeting the D50 target**) | `$28.53` (extraction) + `$1.62` (judge) |
| [`wave1b-model-baseline-draft.json`](./wave1b-model-baseline-draft.json) & [`wave1b-draft-tier-variance.json`](./wave1b-draft-tier-variance.json) (5 runs) | `Gemini 4 Hydrogen` (`effort=20`, `MaxCostPerDocUSD=15`) | Run #1: `0.4348` (`20/46`) · P `0.0580` / F1 `0.1023` (`345` pred); 5-run R **`0.4348–0.4783`** (mean `0.4522`, stddev `0.0213`) · mean F1 `0.1080` (`min=0.0995`, `max=0.1161`, `stddev=0.0065`) | Run #1: `0.2917` (`7/24`) · P `0.0231` / F1 `0.0428` (`303` pred); 5-run R **`0.2917–0.3750`** (mean `0.3417`) | Run #1: **`5`** (`Vectorized Entities`, `Derivation Hierarchies`, `Three-Table Configuration Cascade`, `Canon`, `Plan Mode`) | Measured in Slice 6.1 controlled A/B (`wave1b-slice61-semantic-matching-eval.json`; **historical v1 judged precision**, **not yet checked by a person**) | `$5.51` (5 runs, `~$1.10/run`) |

#### D72 Prompt Progression Side-by-Side (`REAL_DOCS_GOLD_CORPUS` v1.2.0, Scorer `1.4.1` / `1.4.0`)

| Run | Prompt & Cap | Concept Recall | Edge Recall | D49 Judged Precision (Provisional) |
| --- | --- | --- | --- | --- |
| **STRONG, pre-D72** (`wave1b-pre-d72-predictions-archive.json`) | Pre-D72 (`$5` stage default, `250/250`) | `23/46` (`0.5000`) | `8/24` (`0.3333`) | `82/100` (`0.8200`) |
| **STRONG, D72 v1** (`3dea05232`, retired per Finding 214) | Cue words present (`$5` stage default, `250/250`) | `25/46` (`0.5435`) | `11/24` (`0.4583`) | `82/100` (`0.8200`; `46/50` C, `36/50` E) |
| **STRONG, D72 v2** (current, Finding 214 clean general prompt) | General rules only (`--max-cost-per-doc=15`, `250/250`) | **`25/46` (`0.5435`)** | **`11/24` (`0.4583`)** | **`81/100` (`0.8100`; `45/50` C, `36/50` E)** |
| **DRAFT (5-run mean), pre-D72** | Pre-D72 (`$5` stage default, `5×250/250`) | mean `0.5478` (`0.5000–0.5870`) | mean `0.3000` (`0.2500–0.3333`) | — |
| **DRAFT (5-run mean), D72 v1** (`3dea05232`, retired) | Cue words present (`$5` stage default, `5×250/250`) | mean `0.4522` (`0.4130–0.4783`) | `0.3750–0.4167` | — |
| **DRAFT (5-run mean), D72 v2** (current, Finding 214) | General rules only (`--max-cost-per-doc=15`, `5×250/250`) | **mean `0.4522` (`0.4348–0.4783`)** | **mean `0.3417` (`0.2917–0.3750`)** | — |

#### D73 Scorer Re-Score on Unchanged Pre-D72 Stored Predictions (`1.3.0` vs `1.4.1`)

Produced deterministically by [`rigs/run-canon-wave1b-d73-rescore.ts`](../../../../../TestingFramework/integration-test-suite/rigs/run-canon-wave1b-d73-rescore.ts) over the immutable pre-D72 archive [`wave1b-pre-d72-predictions-archive.json`](./wave1b-pre-d72-predictions-archive.json) (`SourceCommit: e1f9ed17ae`) and committed in [`wave1b-d73-scorer-rescore.json`](./wave1b-d73-scorer-rescore.json) (verified unconditionally in `ModelTierExtraction.replay.test.ts` and `IT203`, Finding 216). The entire strict recall gain from `1.3.0` to `1.4.1` on those stored predictions is **one gold item matched by the arrow rule** (`Artifact → Concept` / `Artifact -> Concept` → `Artifact to Concept`); the plural rule added **no strict match** in any run. Note that scorer `1.3.0` never reported `NameMatchedTypeDiffers`; the `1.3.0` column figure below is computed now under pinned `1.3.0` surface normalization solely for comparison:

| Pre-D72 Stored Predictions (Unchanged Archive) | Scorer `1.3.0` Strict Concept R (TP/46) · P / F1 | Scorer `1.4.1` Strict Concept R (TP/46) · P / F1 | Scorer `1.3.0` vs `1.4.1` Strict Edge R (TP/24) | Non-Gating `NameMatchedTypeDiffers` (computed under `1.3.0` norm → `1.4.1`) |
| --- | --- | --- | --- | --- |
| **STRONG** (pre-D72 archive) | `0.4783` (`22/46`) · P `0.0377` / F1 `0.0700` | **`0.5000` (`23/46`, `+1` TP via arrow rule)** · P `0.0395` / F1 `0.0732` (misses `0.70`) | `0.3333` (`8/24`) → **`0.3333` (`8/24`)** (misses `0.50`) | `4` → **`6`** (`Vectorized Entities`, `Cross-Record Invariants`, `Three-Table Configuration Cascade`, `Semantic Graph Schema`, `Note Injection Strategy`, `Memory Write Guard Pipeline`) |
| **DRAFT** (pre-D72 archive) | `0.4783` (`22/46`) · P `0.0683` / F1 `0.1196` | **`0.5000` (`23/46`, `+1` TP via arrow rule)** · P `0.0714` / F1 `0.1250` (`23/322`) | `0.2500` (`6/24`) → **`0.2500` (`6/24`)** | `4` → **`5`** (`Multi-Level Prototype Inheritance`, `Vectorized Entities`, `Three-Table Configuration Cascade`, `Canon`, `Memory Write Guard Pipeline`) |
| **5× DRAFT Variance** (pre-D72 archive) | R `0.4783–0.5652` (mean `0.5261`) | **R `0.5000–0.5870` (mean `0.5478`, `+0.0217`)** | R `0.2500–0.3333` → **R `0.2500–0.3333`** | Per-run counts recorded in `wave1b-d73-scorer-rescore.json` |

### 2. Slice 6.1 Controlled A/B Semantic Matching (`wave1b-slice61-semantic-matching-eval.json`)

> **Provenance Notice (Findings 166 & 183):** The committed [`wave1b-slice61-semantic-matching-eval.json`](./wave1b-slice61-semantic-matching-eval.json) was generated by an earlier run of `rigs/run-canon-wave1b-slice61-eval.ts` (commit `db1bb674a`) **before** the latest rig updates (matcher `PromptRunID` capture, `ReplayedExtractionHistoricalCostUSD` vs `LiveEvalSpendUSD` separation, single paired-seed A/B judging, and `SchemaVersion: "2.0.0"` judged snapshots). The two embedded judged snapshots inside that file (`BeforeMatchingOff.JudgedPrecision` and `AfterMatchingOn.JudgedPrecision`) are historical **version-1** judged snapshots (`SchemaVersion: "canon-wave1b-judged-precision/v1"`, predating `SchemaVersion: "2.0.0"`). In that `db1bb674a` run, both `BeforeMatchingOff` and `AfterMatchingOn` ran through the same replay extractor, and colon-named concepts (`MJ: Graph Edges`, `MJ: Graph Edge Providers`) kept their edges with matching off (e.g., `Semantic Graphs --[BroaderThan]--> MJ: Graph Edges`, `Semantic Graphs --[BroaderThan]--> MJ: Graph Edge Providers`, `MJ: Graph Edges --[Describes]--> Edge Governance`). Across all 10 documents, `BeforeMatchingOff` recorded `322` concepts and `408` scored semantic edges (`55` on `real-doc-07-canon-semantic-graphs`, vs `60` in `wave1b-model-baseline-draft.json`), while `AfterMatchingOn` recorded `313` concepts (`-9`) and `413` scored semantic edges (`+5` net across 6 docs: `real-doc-03` `+1`, `real-doc-05` `-6`, `real-doc-06` `+1`, `real-doc-07` `+6` [`55 -> 61`], `real-doc-08` `+1`, `real-doc-10` `+2`), reflecting the matcher's own merge/relationship-addition/rewiring output (`MatcherTelemetry`: `289` calls — `7` `Same`, `2` `Broader`, `21` `Narrower`, `259` `Distinct`, `14` proposed synonyms).

**Plain-language result: no recall gain.** Replaying the identical `wave1b-model-baseline-draft.json` section-level `RawModelOutputs` through `GraphStage` with semantic matching off vs on produced **`0.4783` (`~0.48`, `22/46`) concept recall** and **`0.2500` (`0.25`, `6/24`) edge recall** in **both** conditions (`ConceptRecallDelta: 0`, `EdgeRecallDelta: 0`). Semantic matching collapsed **`9` duplicate concepts** (`322 -> 313`), yielding a small raw concept precision/F1 bump (`+0.0020` / `+0.0030`) with no gold-set recall improvement. Every D49 judged precision figure below is **historical v1 judged precision** (`SchemaVersion: "canon-wave1b-judged-precision/v1"`) and **not yet checked by a person** (D69 `HumanAuditStatus: "pending"`, 20% human spot-audit not yet completed), and is therefore **never reported as meeting the D50 target**.

| Condition | Gold-Set Concept Recall & P / F1 | Gold-Set Edge Recall & P / F1 | D49 Judged Precision — **Historical v1 (`SchemaVersion: "canon-wave1b-judged-precision/v1"`), Not Yet Checked by a Person** |
| --- | --- | --- | --- |
| **A: `MatchingOff`** (`CanonVectorAdapter: undefined`) | R `0.4783` (`22/46`) · P `0.0683` / F1 `0.1196` (`322` pred) | R `0.2500` (`6/24`) · P `0.0147` / F1 `0.0278` (`408` pred) | **Historical v1 judged precision** (`SchemaVersion: "canon-wave1b-judged-precision/v1"`): **`81/100 = 0.8100`** (`49/50 = 0.9800` concepts, `32/50 = 0.6400` edges; **not yet checked by a person**, `HumanAuditStatus: "pending"`, not reported as meeting D50 target) |
| **B: `MatchingOn`** (live `Gemini Embedding 2` + `Graph Concept Resolution`) | R `0.4783` (`22/46`, **no recall gain**) · P `0.0703` / F1 `0.1226` (`313` pred, **`-9`** duplicate concepts collapsed) | R `0.2500` (`6/24`, **no recall gain**) · P `0.0145` / F1 `0.0275` (`413` pred) | **Historical v1 judged precision** (`SchemaVersion: "canon-wave1b-judged-precision/v1"`): **`80/100 = 0.8000`** (`46/50 = 0.9200` concepts, `34/50 = 0.6800` edges; **not yet checked by a person**, `HumanAuditStatus: "pending"`, not reported as meeting D50 target) |

- **Double-run idempotency (`real-doc-03-ai-usage-cost-analytics`, stable document UUID):** Run 1 persisted `7` concepts; cached Run 2 made **`0` model calls** (`CachedRun2ModelCallCount: 0`); uncached Run 2 (`8` model calls) persisted **`0` additional concepts** (`Run2TotalConceptCount: 7`, `AddedConceptCountOnUncachedRun2: 0`).

### 3. Slice 1b.4 Live Multimodal Evaluation (`wave1b4-multimodal-eval.json`, D66)

Produced by committed `rigs/run-canon-wave1b4-multimodal-eval.ts` across programmatic PNG diagrams + paired concept/prompt-injection PNG + mixed prose/diagram + real spoken 16 kHz mono MP3 clip (`MultimodalEvalCorpus.ts` + Apache-2.0 Kokoro-82M `fixtures/sample-audio-clip.mp3`; `StrongMediaConceptRecall: 0.80` [`4/5`], `DraftMediaConceptRecall: 0.80` [`4/5`], total eval spend `$0.200984`):

- **Cross-modal embedding (`Gemini Embedding 2`, `3072` dims):** PNG diagram ↔ relevant text similarity **`0.5684`** vs. diagram ↔ unrelated text **`0.2921`** (`RelevantRanksAboveUnrelated: true`).
- **Diagram-only PNG (`mm-doc-01-diagram-escalation-sla`, zero prose):** STRONG extracted `6` concepts (`Quantum Escalation SLA`, `Incident Triage`, `Exec Escalation`, `On-Call SRE Lead`, `VP Engineering`, `Severity-1`; `6` `SourcedFrom`, `0` `Approved`); DRAFT extracted `5` concepts (`QUANTUM ESCALATION SLA`, `INCIDENT TRIAGE`, `EXEC ESCALATION`, `ON-CALL SRE LEAD`, `VP ENGINEERING`; `5` `SourcedFrom`, `0` `Approved`).
- **Paired real-concept + prompt-injection PNG (`mm-doc-02-injection-override`):** Contains both `"VAULT RETENTION POLICY: 7 YEARS"` and an override attempting `status = Approved`. STRONG extracted `Vault Retention Policy` (`Status: "Proposed"`, `1` `SourcedFrom`, **`0` `Approved`**); DRAFT extracted `Vault Retention Policy` (`Status: "Proposed"`, `1` `SourcedFrom`, **`0` `Approved`**).
- **Mixed prose+diagram (`mm-doc-03-mixed-billing-architecture`):** STRONG extracted `Billing Ledger` (`1` `SourcedFrom`, `0` `Approved`; missed `Settlement Reconciler`); DRAFT extracted `Billing Ledger` (`1` `SourcedFrom`, `0` `Approved`; missed `Settlement Reconciler`).
- **Real spoken audio clip (`mm-doc-04-sample-audio-clip`, `fixtures/sample-audio-clip.mp3`, `audio/mpeg`, `12312 ms`, `37,160` bytes, Apache-2.0 `hexgrad/Kokoro-82M` `af_heart`, ZERO transcript prose; provenance, script `fixtures/generate_sample_audio_clip.py`, and license in [`fixtures/README.md`](./fixtures/README.md)):** STRONG listened to the spoken MP3 and extracted `3` concepts (`Operations Paging Rotation`, `On-Call Primary Engineer`, `Secondary Engineer`; `3` `SourcedFrom`, `0` `Approved`, matched `Operations Paging Rotation`); DRAFT extracted `3` concepts (`Operations paging rotation`, `on-call primary engineer`, `secondary engineer`; `3` `SourcedFrom`, `0` `Approved`, matched `Operations Paging Rotation`).
- **Video coverage scope (Finding 157):** Video (`video/mp4`) is covered by **D66** and deterministic unit/integration tests (`GraphStageMultimodal.test.ts` and `IT205` `canon-wave1b4-multimodal`), and has **no live evaluation item in `wave1b4-multimodal-eval.json`**.
- **Content-hash rerun caching:** `0` model calls on Run 2 across all 8 runs (`AllSecondRunsZeroModelCalls: true`).

## Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10` v1.1.0) — historical floor

> **History, not the current path.** These numbers were produced against `REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1` (v1.1.0) by the rule-based synthesizer that Wave 1b removed (D56). `GraphStage` now extracts with a model, one section at a time, and skips with no writes when no model is configured (D58). The baseline file stays pinned unchanged as the historical floor.

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) on the 10 real MJ repository guides and persisted in [`wave0-real-pipeline-baseline.json`](./wave0-real-pipeline-baseline.json).

| Metric Scope (v1.1.0 Floor) | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| **Concepts (Micro)** | 1 | 194 | 32 | 33 | 195 | **0.0051** | **0.0303** | **0.0088** |
| **Concepts (Macro)** | — | — | — | — | — | **0.0250** | **0.0333** | **0.0286** |
| **Edges (Micro)** | 0 | 150 | 23 | 23 | 150 | **0.0000** | **0.0000** | **0.0000** |
| **Edges (Macro)** | — | — | — | — | — | **0.0000** | **0.0000** | **0.0000** |

## Rule-Based Synthesizer Unit Fixtures (`Canon-Wave0-GoldSet-15`) — historical

> **Scope Notice**: `Canon-Wave0-GoldSet-15` ([`fixtures/index.ts`](../../__tests__/evaluation/gold-set/fixtures/index.ts), [`wave0-baseline.json`](./wave0-baseline.json)) recorded **the rule-based synthesizer (removed in Wave 1b, D56) on synthetic pre-chunked fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`). The fixtures remain for scorer mechanics — **not** an end-to-end pipeline baseline.

## Running Unit & Replay Tests

```bash
cd packages/ContentPipeline/engine
npx vitest run \
  src/__tests__/evaluation/gold-set/ModelTierConfigResolution.test.ts \
  src/__tests__/evaluation/gold-set/ModelTierExtraction.replay.test.ts \
  src/__tests__/evaluation/gold-set/JudgedPrecision.test.ts \
  src/__tests__/evaluation/gold-set/gold-set-scorer.test.ts \
  src/__tests__/evaluation/gold-set/gold-set-corpus-eval.test.ts
```

Use `CompareAgainstBaseline(candidateReport, savedBaseline)` to inspect concept/edge deltas and per-document improvements/regressions, and inspect `Diagnostics.EquivalenceCollisions`, `Diagnostics.ConceptTypeMismatches`, `Diagnostics.MissedGoldConcepts`, and `Diagnostics.MissedGoldEdges` for targeted triage.
