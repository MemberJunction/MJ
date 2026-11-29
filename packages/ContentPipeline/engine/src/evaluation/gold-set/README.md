# Canon Gold-Set Extraction Evaluation (`@memberjunction/content-pipeline`)

Deterministic evaluation harness for measuring Canon concept and graph-edge extraction quality (**MJ 6997 / Slice 0.5**).

## Architecture

```mermaid
flowchart LR
    DOCS["Real Repo Docs (guides/*.md)"] --> SEG["SegmentStage (Structural)"]
    SEG --> TAG["TagStage (DeterministicMarkdownKeyword)"]
    TAG --> GRAPH["GraphStage (Deterministic)"]
    GRAPH --> CAND["CandidateExtractionSet"]
    GOLD["Gold Set<br/>(Canonical Concepts, Synonyms, Edges)"] --> GIDX["Gold EquivalenceResolver<br/>(Resolved FIRST, Immutable)"]
    GIDX --> SCORE["GoldSetScorer<br/>(Anti-Collapse Guard + Undirected Edge Support)"]
    CAND --> SCORE
    SCORE --> REP["GoldSetScoreReport<br/>(Micro/Macro P/R/F1 + Diagnostics)"]
    REP --> DIFF["CompareAgainstBaseline"]
```

## Resolution & Scoring Semantics (`GOLD_SET_SCORER_VERSION = 1.2.0`)

1. **Surface Normalization (`NormalizeConceptSurfaceLabel`)**:
   - Trims, lowercases, expands `&` to `and`, normalizes punctuation/hyphens/underscores to spaces, and collapses whitespace.
2. **Gold-First Equivalence & One-to-One Matching (`EquivalenceResolver` + `GoldSetScorer`)**:
   - Gold concepts and gold edges are resolved and counted strictly from gold labels (`GoldConcept.Synonyms` + corpus/document `SameAsLinks`) **before** any candidate synonyms or candidate `Same As` links are evaluated.
   - Candidate synonyms and candidate `Same As` edges are evaluated in a separate candidate index; if any candidate equivalence class bridges two or more distinct gold canonical concepts, an `EquivalenceCollision` is counted and reported (never zeroing the entire document), and colliding candidate aliases are prevented from collapsing distinct gold concepts.
   - Concept matching is strictly one-to-one: each predicted concept matches at most one gold concept and each gold concept matches at most one predicted concept.
3. **Concept Scoring**:
   - Deduplicates predicted concepts after canonical resolution.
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

## Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10`)

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) on **10 real MJ repository guides** under `guides/*.md` spanning 5 domains (2 documents per domain) and persisted with per-document predictions and collisions in [`wave0-real-pipeline-baseline.json`](./wave0-real-pipeline-baseline.json).

- **Provenance**:
  - `DraftedByModel`: `claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)`
  - `SponsorSpotCheckStatus`: `Pending` (3-document sample `real-doc-01`, `real-doc-04`, `real-doc-07` posted on PR `#7002` for sponsor review)
  - `CorpusKind`: `real-pipeline-corpus`
  - `CollisionCount`: `1` (reported in `real-doc-08-content-pipeline`)

| Metric Scope | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| **Concepts (Micro)** | 3 | 58 | 30 | 33 | 61 | **0.0492** | **0.0909** | **0.0638** |
| **Concepts (Macro)** | — | — | — | — | — | **0.1167** | **0.0917** | **0.1019** |
| **Edges (Micro)** | 1 | 39 | 22 | 23 | 40 | **0.0250** | **0.0435** | **0.0317** |
| **Edges (Macro)** | — | — | — | — | — | **0.0333** | **0.0500** | **0.0400** |

> **Why Wave 0's real-pipeline floor is intentionally low**: Wave 0 runs the rule-based `DeterministicConceptSynthesizer` (no LLM synthesis yet). On real Markdown guides it emits 61 heading-derived concepts vs 33 gold concepts and 40 grounding edges vs 23 gold edges (1 exact `Describes` match on `real-doc-05`, while `Governs` and most semantic edges remain honest misses until LLM synthesis arrives in Wave 1), with 1 candidate equivalence collision in `real-doc-08-content-pipeline`. Per-document predictions and collisions are recorded in `wave0-real-pipeline-baseline.json` so Wave 1+ extractors have a verifiable floor to beat.

## Rule-Based Synthesizer Unit Fixtures (`Canon-Wave0-GoldSet-15`)

> **Scope Notice**: `Canon-Wave0-GoldSet-15` ([`fixtures/index.ts`](../../__tests__/evaluation/gold-set/fixtures/index.ts), [`wave0-baseline.json`](./wave0-baseline.json)) measures **the rule-based synthesizer on synthetic pre-chunked fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`, `DraftedByModel: "claude-opus-4-6"`, `SponsorSpotCheckStatus: "Pending"`). It is a deterministic unit-test fixture set for `ClusterContentIntoConceptSeeds` + `DeterministicConceptSynthesizer` and scorer mechanics — **not** an end-to-end pipeline baseline.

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
