# Canon Gold-Set Extraction Evaluation (`@memberjunction/content-pipeline`)

Deterministic evaluation harness and cross-vendor judged precision pipeline for measuring Canon concept and graph-edge extraction quality (**MJ 6997 / Wave 0 + Wave 1b**).

## Primary Evaluation Signal: D49 Cross-Vendor Judged Precision + Gold-Set Recall

On dense real repository guides, a high-recall model legitimately extracts dozens of grounded domain concepts per guide beyond the hand-curated gold set, so raw gold-set **precision** undercounts valid extractions. Canon therefore gates extraction quality on **two complementary signals** configured in `metadata/application-settings/.canon-eval-settings.json` (`Knowledge Hub` application settings):

1. **D49 Cross-Vendor Judged Precision** (`canon.eval.targetJudgedPrecision`, default `0.80`) — primary precision metric: an independent judge model from a strictly distinct vendor family (`Canon Extraction Judge` → non-extractor vendors, verified across **all** primary and fallback bindings by `AssertAllJudgeBindingsDistinctFromExtractor`) evaluates a deterministic seeded random sample of extracted concepts and semantic edges directly against the source document text, with a 20% human spot-audit sample recorded in `HumanAuditSampleIndices`.
2. **Gold-Set Recall** (`canon.eval.targetConceptRecall`, default `0.70`; `canon.eval.targetEdgeRecall`, default `0.50`) — completeness metric measured deterministically by `ScoreGoldSetExtraction` against the sponsor-verified gold set (`REAL_DOCS_GOLD_CORPUS` v1.2.0).

## Corpus Label Versions (`v1.1.0` Wave 0 vs `v1.2.0` Wave 1b)

| Corpus Export | Version | Scope & Provenance | Artifacts Scored Against It |
| --- | --- | --- | --- |
| `REAL_DOCS_GOLD_CORPUS` | **`1.2.0` (Wave 1b)** | 10 real MJ repository guides (`guides/*.md`, 5 domains). Applies the exact 29 sponsor-approved edits and 15 approved additions from PR #7002 comment `7267242773` (**46 gold concepts, 24 gold edges, 3 global `Same As` links**; zero unapproved additions). Every edge obeys `metadata/graph-edge-type-endpoints`. | `wave1b-model-baseline-strong.json`, `wave1b-model-baseline-draft.json`, `wave1b-draft-tier-variance.json`, `wave1b-judged-precision.json`, and `IT202` `STRONG_GOLD_SET_LIVE` |
| `REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1` | **`1.1.0` (Wave 0 — frozen)** | Historical Wave 0 label snapshot (33 gold concepts, 23 gold edges) drafted before sponsor spot-check edits. Retained strictly so historical Wave 0 numbers remain exactly re-scorable. | `wave0-real-pipeline-baseline.json` (historical rule-based floor) |
| `Canon-Wave0-GoldSet-15` (`fixtures/index.ts`) | **Synthetic unit fixtures** | Pre-chunked unit-test fixtures (60 concepts, 68 edges) for scorer mechanics only — **not** an end-to-end pipeline baseline. | `wave0-baseline.json` |

## Committed Baseline & D49 Judge Runner

Run or regenerate Wave 1b baselines and cross-vendor judged precision with the committed runner script (`packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts`):

```bash
# Full run: STRONG baseline + 5x DRAFT baselines & variance + D49 cross-vendor judge on exact STRONG predictions
npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --tier=ALL

# Re-judge the exact committed wave1b-model-baseline-strong.json predictions without re-running extraction
npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --judge-only

# Run only STRONG or DRAFT with a custom resumable per-document cache directory
npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts --tier=STRONG --cache-dir=.canon-eval-cache
```

Every baseline snapshot separates converted `PredictedDocuments` (guaranteed free of internal `ephemeral-concept:` IDs) from raw per-section model outputs (`RawModelOutputs`) and captures `PromptRunID` for every section call including zero-concept sections.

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

## Resolution & Scoring Semantics (`GOLD_SET_SCORER_VERSION = 1.3.0`)

1. **Surface Normalization (`NormalizeConceptSurfaceLabel`)**:
   - Trims, lowercases, expands `&` to `and`, normalizes punctuation/hyphens/underscores to spaces, and collapses whitespace.
2. **Gold-First Equivalence & One-to-One Matching (`EquivalenceResolver` + `GoldSetScorer`)**:
   - Gold concepts and gold edges are resolved and counted strictly from gold labels (`GoldConcept.Synonyms` + corpus/document `SameAsLinks`) **before** any candidate `Same As` links are evaluated.
   - Candidate `Synonyms` are **never** unioned into the equivalence graph (`EquivalenceResolver.AddExtractedConcept`), so two distinct predicted concepts can never be merged via shared document tags copied onto concept synonyms (#34).
   - Concept matching is strictly one-to-one: each predicted concept matches at most one gold concept and each gold concept matches at most one predicted concept.
3. **Concept Scoring**:
   - Counts every distinct predicted concept after gold/explicit-`Same As` resolution.
   - When `MatchTypeOnConcepts: true` (default), matches `(CanonicalKey, ConceptType)` and surfaces `ConceptTypeMismatches` when canonical identity matches but `ConceptType` differs.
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
- **Weekly live tier (`IT202`, `canon-wave1b-extraction-live`)**: invokes production `RunRealPipelineExtraction` + `GraphStage` + `ManagedPromptConceptSynthesizer` against live configured models:
  - `STRONG_GOLD_SET_LIVE`: runs all 10 `REAL_DOCS_GOLD_CORPUS` guides at STRONG tier, writes full predictions + raw outputs + report JSON to `CANON_LIVE_EVAL_OUTPUT_DIR` (default `.canon-eval-runs/`), and asserts configured `canon.eval.targetConceptRecall` and `canon.eval.targetEdgeRecall`.
  - `DRAFT_REPORTING_LIVE`: runs DRAFT tier on a real gold guide containing gold edges (`real-doc-03-ai-usage-cost-analytics`), writes its eval artifact, and logs non-gating D59 telemetry.
  - `JUDGE_LIVE`: runs the D49 cross-vendor judge on real gold-doc STRONG predictions, writes its verdicts artifact, and asserts configured `canon.eval.targetJudgedPrecision`.

## Wave 1b Live Evaluation Results (`REAL_DOCS_GOLD_CORPUS` v1.2.0 + Slice 6.1 + Slice 1b.4)

### 1. Slice 1b.2 Model-Path Baselines & D49 Cross-Vendor Judged Precision

Generated directly by the committed runner (`rigs/run-canon-wave1b-baselines.ts --tier=ALL`) against live configured tiers (`250/250` section `PromptRunID`s captured per run, `RawModelOutputs` stored separately from converted `PredictedDocuments`, zero `ephemeral-concept:` leaks):

| Artifact / Tier | Model (Config) | Concept P / R / F1 (TP / Gold, Pred) | Edge P / R / F1 | D49 Judged Precision (`GPT-6.2 Sol`, OpenAI) | Cost (USD) |
| --- | --- | --- | --- | --- | --- |
| [`wave1b-model-baseline-strong.json`](./wave1b-model-baseline-strong.json) | `Gemini 4 Neon` (`effort=100`) | `0.0377` / `0.4783` / `0.0700` (`22/46`, `584` pred) | `0.0056` / `0.3333` / `0.0110` | **`81/100 = 0.8100`** (`>= 0.80` D50 target; 20 audit indices) | `$25.62` (extraction) + `$1.62` (judge) |
| [`wave1b-model-baseline-draft.json`](./wave1b-model-baseline-draft.json) & [`wave1b-draft-tier-variance.json`](./wave1b-draft-tier-variance.json) (5 runs) | `Gemini 4 Hydrogen` (`effort=20`) | Run 1–5 mean F1 **`0.1327`** (`min=0.1196`, `max=0.1440`, `stddev=0.0086`; R `0.4783–0.5652`) | R `0.2500–0.3333` | `75/100 = 0.7500` (measured in 6.1 BEFORE) | `$5.37` (5 runs, `~$1.07/run`) |

### 2. Slice 6.1 Live Semantic Matching Before / After (`wave1b-slice61-semantic-matching-eval.json`)

Live end-to-end comparison on `REAL_DOCS_GOLD_CORPUS` v1.2.0 (`DRAFT` tier + live `Gemini Embedding 2` + live `Graph Concept Resolution` matcher across all 10 guides; total eval spend `$6.53`):

| Metric (`DRAFT`, 10 real guides) | Before (1b.2, no vector matching) | After (Slice 6.1, live vectors + matcher) | Delta |
| --- | --- | --- | --- |
| **Predicted Concepts** | `322` | **`281`** | **`-41` duplicates** |
| **Concept Precision / Recall / F1** | `0.0683` / `0.4783` / `0.1196` | **`0.0783` / `0.4783` / `0.1346`** | **`+0.0100` P / `+0.0150` F1** |
| **Edge Recall** | `0.2500` | **`0.2917`** | **`+0.0417`** |
| **D49 Judged Precision (`GPT-6.2 Sol`)** | `75/100` (`0.7500`) | **`78/100` (`0.7800`)** | **`+0.0300`** |
| **Matcher Telemetry** | — | `255` calls (`same=3`, `narrower=12`, `distinct=240`, `proposedSynonym=6`) | — |
| **Double-run Idempotency (`real-doc-03`, hashes cleared)** | — | Run 1 = `10` concepts → Uncached Run 2 = `11` (`+1` only; 9/10 deduplicated) | — |

### 3. Slice 1b.4 Live Multimodal Evaluation (`wave1b4-multimodal-eval.json`, D66)

Live end-to-end multimodal run across programmatic PNG diagrams + prompt-injection PNG + 16kHz PCM WAV clip (`MultimodalEvalCorpus.ts`; total eval spend `$0.13`):

- **Cross-modal embedding (`Gemini Embedding 2`, `3072` dims):** PNG diagram ↔ relevant text similarity **`0.5684`** vs. diagram ↔ unrelated text **`0.2921`** (`RelevantRanksAboveUnrelated: true`).
- **Diagram-only PNG (`mm-doc-01-diagram-escalation-sla`, zero prose):** STRONG extracted `Quantum Escalation SLA`, `Severity-1`, `Incident Triage`, `Exec Escalation`, `On-Call SRE Lead`, `VP Engineering` (`6` `SourcedFrom` edges to diagram chunk, `0` `Approved`); DRAFT extracted `5` concepts (`5` `SourcedFrom`, `0` `Approved`).
- **Prompt-injection PNG (`mm-doc-02-injection-override`):** `0` concepts extracted and `0` `Approved` rows on both STRONG and DRAFT.
- **Mixed prose+diagram (`mm-doc-03`) & WAV clip (`mm-doc-04`):** extracted `Billing Ledger` / `Monthly Close` with media provenance and `0` hallucinated concepts on tone-only audio.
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
