# Canon Factory Run Log

Execution and measurement log for the Canon Software Factory run ([MJ 7002](https://github.com/MemberJunction/MJ/pull/7002)), governed by [`plans/canon-factory-run.md`](canon-factory-run.md).

---

## Wave 0 — Foundation & Baselines

### Slice 0.5: Gold-Set Extraction Scorer & Wave 0 Baseline ([MJ 6997](https://github.com/MemberJunction/MJ/issues/6997))

- **Recorded**: 2026-11-28
- **Scorer Version**: `1.0.0` (`@memberjunction/content-pipeline` — [`packages/ContentPipeline/engine/src/evaluation/gold-set/`](../packages/ContentPipeline/engine/src/evaluation/gold-set/README.md))
- **Corpus**: `Canon-Wave0-GoldSet-15` (`1.0.0`, 15 hand-labeled multi-domain documents across 5 domains: Governance & Policy, Finance & Metrics, People & Roles, Products & Architecture, Cross-Domain Operations; 60 gold concepts, 68 gold directed semantic/grounding edges, 5 global transitive `Same As` links)
- **Wave 0 Extractor**: `Wave0-DeterministicConceptSynthesizer` (`ClusterContentIntoConceptSeeds` + `DeterministicConceptSynthesizer`)
- **Scoring Options**: `MatchTypeOnConcepts: true`, `RequireExactEdgeDirection: true`, `ExcludeSameAsFromScoredEdges: true`, `IncludeSelfLoopsAfterCollapse: false`, `ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions']`
- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json`](../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json)

#### Aggregate Wave 0 Extraction Baseline

| Dimension | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 31 | 13 | 29 | 60 | 44 | **0.7045** | **0.5167** | **0.5962** |
| **Concepts** | Macro | — | — | — | — | — | **0.7111** | **0.5167** | **0.5968** |
| **Edges** | Micro | 46 | 18 | 22 | 68 | 64 | **0.7188** | **0.6765** | **0.6970** |
| **Edges** | Macro | — | — | — | — | — | **0.7233** | **0.6789** | **0.6940** |

#### Domain Breakdown (Wave 0)

| Domain | Docs | Concept P | Concept R | Concept F1 | Edge P | Edge R | Edge F1 |
|---|---|---|---|---|---|---|---|
| Cross-Domain Operations | 3 | 0.6667 | 0.5000 | 0.5714 | 0.6154 | 0.6667 | 0.6400 |
| Finance & Metrics | 3 | 0.6667 | 0.5000 | 0.5714 | 0.7143 | 0.6667 | 0.6897 |
| Governance & Policy | 3 | 0.6250 | 0.4167 | 0.5000 | 0.9167 | 0.6875 | 0.7857 |
| People & Roles | 3 | 0.7778 | 0.5833 | 0.6667 | 0.6667 | 0.6154 | 0.6400 |
| Products & Architecture | 3 | 0.7778 | 0.5833 | 0.6667 | 0.6923 | 0.7500 | 0.7200 |

#### Wave 0 Diagnostic Takeaways (Target for Wave 6 Slice 6.1)

1. **Umbrella `Domain` nodes**: `ClusterContentIntoConceptSeeds` groups chunks by leaf heading (`ExtractLeafTopicFromHeading`), emitting `BroaderThan` edges from parent headings without creating standalone `Domain` concepts (primary driver of concept FN = 29).
2. **Heuristic `ConceptType` misses**: Keyword-based `InferConceptTypeFromSignals` misclassifies domain-specific terms whose headings lack explicit keywords (e.g., `Sev-1 Response Time`, `Risk Committee`, `Incident Commander` when classified as `Term` instead of `Metric`/`Role`).
3. **Semantic relationship recall**: Deterministic synthesis emits `BroaderThan`, schema-grounding edges (`Describes`, `Defines`, `Measures`, `Implements`), and `Contradicts`, leaving semantic `Governs`, `DependsOn`, `Supersedes`, and `RelatedTo` edges to Wave 6 semantic extraction and resolution by meaning ([MJ 6996](https://github.com/MemberJunction/MJ/issues/6996)).
