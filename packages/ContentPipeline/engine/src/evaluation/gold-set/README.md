# Canon Gold-Set Extraction Evaluation (`@memberjunction/content-pipeline`)

Deterministic evaluation harness for measuring Canon concept and graph-edge extraction quality against a hand-labeled 15-document multi-domain gold set (**MJ 6997 / Slice 0.5**).

## Architecture

```mermaid
flowchart LR
    GOLD["15-Doc Gold Set<br/>(Canonical Concepts, Synonyms, Edges)"] --> RES["EquivalenceResolver<br/>(Union-Find + Path Compression)"]
    CAND["Candidate Extraction Set<br/>(Concepts, Synonyms, Same As Edges)"] --> RES
    LINK["Global & Doc Same As Links"] --> RES
    RES -->|"Canonical Identities + Collision Warnings"| SCORE["GoldSetScorer<br/>(Concept + Directed Edge Set Diff)"]
    SCORE --> REP["GoldSetScoreReport<br/>(Micro/Macro P/R/F1 + Diagnostics)"]
    REP --> DIFF["CompareAgainstBaseline<br/>(vs wave0-baseline.json)"]
```

## Resolution & Scoring Semantics

1. **Surface Normalization (`NormalizeConceptSurfaceLabel`)**:
   - Trims, lowercases, expands `&` to `and`, normalizes punctuation/hyphens/underscores to spaces, and collapses whitespace.
2. **Synonym & Transitive `Same As` Resolution (`EquivalenceResolver`)**:
   - Unions each gold concept's canonical name with all declared `Synonyms`, any candidate concept `Synonyms`, explicit `SameAsLinks`, and candidate edges whose normalized type (`NormalizeGraphEdgeTypeName`) equals `sameas`.
   - Uses Disjoint-Set (Union-Find) with path compression so cyclic or multi-hop `Same As` chains resolve in near-linear time.
   - **Deterministic Representative Tie-Breaker**: Independent of input ordering, each connected component elects the lexicographically smallest normalized gold canonical name if present (emitting an `EquivalenceCollision` warning if >1 distinct gold concept merges into one component), else the lexicographically smallest member label.
3. **Concept Scoring**:
   - Deduplicates predicted concepts after canonical resolution.
   - When `MatchTypeOnConcepts: true` (default), matches `(CanonicalKey, ConceptType)` and surfaces `ConceptTypeMismatches` when canonical identity matches but `ConceptType` differs.
4. **Directed Edge Scoring**:
   - Resolves `SourceName` and `TargetName` through `EquivalenceResolver` and normalizes `EdgeTypeName` via `NormalizeEdgeTypeLabel`.
   - Excludes `Same As` edges (`ExcludeSameAsFromScoredEdges: true`) because equivalence links are consumed into the Union-Find index.
   - Filters accidental self-loops created by synonym/`Same As` collapse unless `IncludeSelfLoopsAfterCollapse: true` or explicitly present in gold (`CollapsedSelfLoopEdges`).
   - Enforces directed `(source, edgeType, target)` matching when `RequireExactEdgeDirection: true` (default).
5. **Empty-Set & Zero-Division Rules**:
   - Empty gold + empty prediction (`TP=0, FP=0, FN=0`) yields `Precision=1, Recall=1, F1=1`.
   - One side empty (`predicted=0, gold>0` or `predicted>0, gold=0`) yields `Precision=0, Recall=0, F1=0`.

## Corpus (`Canon-Wave0-GoldSet-15`)

- **15 hand-labeled documents** across **5 domains** (3 documents per domain):
  - `Governance & Policy`
  - `Finance & Metrics`
  - `People & Roles`
  - `Products & Architecture`
  - `Cross-Domain Operations`
- Fixtures live under [`packages/ContentPipeline/engine/src/__tests__/evaluation/gold-set/fixtures/`](../../__tests__/evaluation/gold-set/fixtures/index.ts).

## Wave 0 Baseline (`Wave0-DeterministicConceptSynthesizer`)

Computed offline by running MJ's Wave 0 deterministic pipeline (`ClusterContentIntoConceptSeeds` + `DeterministicConceptSynthesizer`) with `ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions']` and persisted in [`wave0-baseline.json`](./wave0-baseline.json):

| Metric Scope | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|
| **Concepts (Micro)** | 31 | 13 | 29 | 60 | 44 | **0.7045** | **0.5167** | **0.5962** |
| **Concepts (Macro)** | — | — | — | — | — | **0.7111** | **0.5167** | **0.5968** |
| **Edges (Micro)** | 46 | 18 | 22 | 68 | 64 | **0.7188** | **0.6765** | **0.6970** |
| **Edges (Macro)** | — | — | — | — | — | **0.7233** | **0.6789** | **0.6940** |

### Per-Domain Micro Breakdown (Wave 0)

| Domain | Docs | Concept P / R / F1 | Edge P / R / F1 |
|---|---|---|---|
| Cross-Domain Operations | 3 | 0.6667 / 0.5000 / 0.5714 | 0.6154 / 0.6667 / 0.6400 |
| Finance & Metrics | 3 | 0.6667 / 0.5000 / 0.5714 | 0.7143 / 0.6667 / 0.6897 |
| Governance & Policy | 3 | 0.6250 / 0.4167 / 0.5000 | 0.9167 / 0.6875 / 0.7857 |
| People & Roles | 3 | 0.7778 / 0.5833 / 0.6667 | 0.6667 / 0.6154 / 0.6400 |
| Products & Architecture | 3 | 0.7778 / 0.5833 / 0.6667 | 0.6923 / 0.7500 / 0.7200 |

## Running & Comparing Candidate Extractors

```bash
cd packages/ContentPipeline/engine
pnpm run build
pnpm vitest run src/__tests__/evaluation/gold-set/gold-set-scorer.test.ts src/__tests__/evaluation/gold-set/gold-set-corpus-eval.test.ts
```

Use `CompareAgainstBaseline(candidateReport, savedWave0Baseline)` to inspect concept/edge deltas and per-document improvements/regressions, and inspect `Diagnostics.EquivalenceCollisions`, `Diagnostics.ConceptTypeMismatches`, `Diagnostics.MissedGoldConcepts`, and `Diagnostics.MissedGoldEdges` for targeted triage.
