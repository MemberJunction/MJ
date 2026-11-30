# Canon Gold-Set Extraction Evaluation (`@memberjunction/content-pipeline`)

Deterministic evaluation harness for measuring Canon concept and graph-edge extraction quality (**MJ 6997 / Slice 0.5**).

## Architecture

```mermaid
flowchart LR
    DOCS["Real Repo Docs (guides/*.md)"] --> SEG["SegmentStage (Structural)"]
    SEG --> TAG["TagStage (DeterministicMarkdownKeyword)"]
    TAG --> GRAPH["GraphStage (model extraction, D56)"]
    GRAPH --> CAND["CandidateExtractionSet"]
    GOLD["Gold Set<br/>(Canonical Concepts, Synonyms, Edges)"] --> GIDX["Gold EquivalenceResolver<br/>(Resolved FIRST, Immutable)"]
    GIDX --> SCORE["GoldSetScorer<br/>(Anti-Collapse Guard + Undirected Edge Support)"]
    CAND --> SCORE
    SCORE --> REP["GoldSetScoreReport<br/>(Micro/Macro P/R/F1 + Diagnostics)"]
    REP --> DIFF["CompareAgainstBaseline"]
```

## Resolution & Scoring Semantics (`GOLD_SET_SCORER_VERSION = 1.3.0`)

1. **Surface Normalization (`NormalizeConceptSurfaceLabel`)**:
   - Trims, lowercases, expands `&` to `and`, normalizes punctuation/hyphens/underscores to spaces, and collapses whitespace.
2. **Gold-First Equivalence & One-to-One Matching (`EquivalenceResolver` + `GoldSetScorer`)**:
   - Gold concepts and gold edges are resolved and counted strictly from gold labels (`GoldConcept.Synonyms` + corpus/document `SameAsLinks`) **before** any candidate `Same As` links are evaluated.
   - Candidate `Synonyms` are **never** unioned into the equivalence graph (`EquivalenceResolver.AddExtractedConcept`), so two distinct predicted concepts can never be merged via shared document tags copied onto concept synonyms (#34). This also means the scorer ignores a predicted concept's own `Synonyms`: a prediction whose `Name` is not a gold canonical name or gold synonym scores as a miss even if one of its candidate `Synonyms` matches a gold label (explicit candidate `Same As` links remain supported in the separate candidate index, with collision detection preventing distinct gold concepts from collapsing).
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

## Model Tiers, Corrected Gold Corpus & D49 Judge (Wave 1b.2 — D57, D59, D49)

- **Configuration-only tiers (`ModelTierConfig.ts`)**: `STRONG` (`Canon Extraction Strong` → `Gemini 4 Neon`, high effort) and `DRAFT` (`Canon Extraction Draft` → `Gemini 4 Hydrogen`, low effort) resolve exclusively from `MJ: AI Configurations` + `MJ: AI Prompt Models` metadata via `AIEngine`. Zero model names, API keys, or effort levels appear in TypeScript code; swapping a tier's model or effort is strictly a metadata edit.
- **Corrected gold corpus (`RealDocsGoldCorpus.ts` v1.2.0)**: applies the exact 29 sponsor-approved edits and 15 approved additions from PR #7002 comment `7267242773` (46 concepts, 24 edges, 3 global `Same As` links; zero of the 13 unapproved additions). Every edge obeys `metadata/graph-edge-type-endpoints`. Domain and authority tier remain unscored. The frozen v1.1.0 snapshot (`REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1`) is retained strictly for exact deterministic re-scoring of historical `wave0-real-pipeline-baseline.json`.
- **Cross-vendor D49 judged precision (`JudgedPrecisionEvaluator.ts`)**: evaluates extracted concepts and edges against source document text via `Graph Extraction Judge` bound to `Canon Extraction Judge` (OpenAI / Anthropic — strictly distinct vendor family from Google / Vertex AI, enforced by `AssertDistinctExtractionJudgeVendor`).
- **Replay vs. weekly live tier separation (D35 / D59)**:
  - **Deterministic replay (`IT203`, `canon-wave1b-extraction-replay`, `ModelTierExtraction.replay.test.ts`)**: tests metadata resolution, config indirection, exact deterministic re-scoring of committed `wave1b-model-baseline-strong.json` / `wave1b-model-baseline-draft.json`, `>= 5`-run DRAFT spread (`wave1b-draft-tier-variance.json`), D49 judge artifact integrity (`wave1b-judged-precision.json`), and labeled SG5 replay (`sg5-gemini4-hydrogen-replay.json`). Never counts as extraction quality.
  - **Weekly live tier (`IT202`, `canon-wave1b-extraction-live`, `ModelTierExtraction.live.test.ts`)**: invokes production `GraphStage` + `ManagedPromptConceptSynthesizer` against live configured models (`SG5_LIVE`, non-gating `DRAFT_REPORTING_LIVE`, and cross-vendor `JUDGE_LIVE`).
- **Model-path baseline spend & variance** (executed 2026-11-30 on `Canon-Wave0-RealDocs-10` v1.2.0 — 46 gold concepts, 24 gold edges, 250 sections/run across 10 real MJ guides):
  - **STRONG (`Canon Extraction Strong` → `Gemini 4 Neon`, Google, effort 100)** — [`wave1b-model-baseline-strong.json`](./wave1b-model-baseline-strong.json): Concept Recall **0.5217** (24/46), Concept Precision **0.0419**, Concept F1 **0.0775**; Edge Recall **0.2917** (7/24), Edge Precision **0.0049**, Edge F1 **0.0097**; 250 calls, **$25.791783 USD** (`CostUnknown: false`).
  - **DRAFT (`Canon Extraction Draft` → `Gemini 4 Hydrogen`, Google, effort 20)** — [`wave1b-model-baseline-draft.json`](./wave1b-model-baseline-draft.json) & 5-run variance [`wave1b-draft-tier-variance.json`](./wave1b-draft-tier-variance.json) (5 runs × 250 calls = 1,250 calls, **$5.291159 USD**, `AnyCostUnknown: false`):
    - Concept Recall: min **0.4565**, max **0.5652**, mean **0.5087**, stddev **0.0403**
    - Concept F1: min **0.1148**, max **0.1477**, mean **0.1298**, stddev **0.0117**
    - Edge F1: min **0.0279**, max **0.0349**, mean **0.0327**, stddev **0.0025**
  - **D49 Cross-Vendor Judged Precision (`Canon Extraction Judge` → `GPT-6.2 Sol`, OpenAI)** — [`wave1b-judged-precision.json`](./wave1b-judged-precision.json): **80 / 100 supported = 0.8000 Judged Precision**, **$1.583141 USD**.
  - **Total Wave 1b.2 Baseline Live Spend:** **$32.666083 USD**.
  - *(Note: Wave 1b.2 baseline runs `IsTest: true` section-by-section without cross-section semantic deduplication; Slice 6.1 semantic matching runs beside this baseline to measure deduplication and recall/precision delta.)*

## Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10`) — historical floor

> **History, not the current path.** These numbers were produced by the rule-based synthesizer that wave 1b removed (D56). `GraphStage` now extracts with a model, one section at a time, and skips with no writes when no model is configured (D58). The baseline file stays pinned unchanged as the floor a model extractor must beat.

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) on **10 real MJ repository guides** under `guides/*.md` spanning 5 domains (2 documents per domain) and persisted with per-document predictions and collisions in [`wave0-real-pipeline-baseline.json`](./wave0-real-pipeline-baseline.json).

- **Provenance**:
  - `DraftedByModel`: `claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)`
  - `SponsorSpotCheckStatus`: `Pending` (3-document sample `real-doc-01`, `real-doc-04`, `real-doc-07` committed in [`REAL_DOCS_GOLD_SPOT_CHECK.md`](./REAL_DOCS_GOLD_SPOT_CHECK.md))
  - `CorpusKind`: `real-pipeline-corpus`
  - `CollisionCount`: `0`

| Metric Scope | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| **Concepts (Micro)** | 1 | 194 | 32 | 33 | 195 | **0.0051** | **0.0303** | **0.0088** |
| **Concepts (Macro)** | — | — | — | — | — | **0.0250** | **0.0333** | **0.0286** |
| **Edges (Micro)** | 0 | 150 | 23 | 23 | 150 | **0.0000** | **0.0000** | **0.0000** |
| **Edges (Macro)** | — | — | — | — | — | **0.0000** | **0.0000** | **0.0000** |

> **Why Wave 0's real-pipeline floor is intentionally low**: Wave 0 ran the rule-based `DeterministicConceptSynthesizer` (since removed; no model extraction yet). On the 10 real Markdown guides it emits **195** heading-derived concepts vs 33 gold concepts (1 genuine concept match on `real-doc-03-ai-usage-cost-analytics`) and **150** grounding edges vs 23 gold edges (0 matches; `Governs` and semantic edges remain honest misses until LLM synthesis arrives in Wave 1). **Extraction defect at the time (fixed in wave 1b):** the rule-based path wrote document-level tags into every concept's `Synonyms` (`mergeSynonyms(cluster.AssociatedTags, …)`); model extraction never copies tags into synonyms (D56), and the scorer isolates this by refusing to merge predicted concepts through candidate `Synonyms`. Per-document predictions are recorded in `wave0-real-pipeline-baseline.json` so Wave 1+ extractors have an exact, verifiable floor to beat.

## Rule-Based Synthesizer Unit Fixtures (`Canon-Wave0-GoldSet-15`) — historical

> **Scope Notice**: `Canon-Wave0-GoldSet-15` ([`fixtures/index.ts`](../../__tests__/evaluation/gold-set/fixtures/index.ts), [`wave0-baseline.json`](./wave0-baseline.json)) recorded **the rule-based synthesizer (removed in wave 1b, D56) on synthetic pre-chunked fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`, `DraftedByModel: "claude-opus-4-6"`, `SponsorSpotCheckStatus: "Pending"`). Those numbers came from `ClusterContentIntoConceptSeeds` + `DeterministicConceptSynthesizer`, both since deleted; the fixtures remain for scorer mechanics — **not** an end-to-end pipeline baseline.

| Metric Scope (Synthetic Fixtures) | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| **Concepts (Micro)** | 31 | 13 | 29 | 60 | 44 | **0.7045** | **0.5167** | **0.5962** |
| **Concepts (Macro)** | — | — | — | — | — | **0.7111** | **0.5167** | **0.5968** |
| **Edges (Micro)** | 46 | 18 | 22 | 68 | 64 | **0.7188** | **0.6765** | **0.6970** |
| **Edges (Macro)** | — | — | — | — | — | **0.7233** | **0.6789** | **0.6940** |

## Running & Comparing Candidate Extractors

```bash
cd packages/ContentPipeline/engine
pnpm run build
pnpm vitest run src/__tests__/evaluation/gold-set/gold-set-scorer.test.ts src/__tests__/evaluation/gold-set/gold-set-corpus-eval.test.ts
```

Use `CompareAgainstBaseline(candidateReport, savedBaseline)` to inspect concept/edge deltas and per-document improvements/regressions, and inspect `Diagnostics.EquivalenceCollisions`, `Diagnostics.ConceptTypeMismatches`, `Diagnostics.MissedGoldConcepts`, and `Diagnostics.MissedGoldEdges` for targeted triage.
