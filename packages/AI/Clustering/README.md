# @memberjunction/clustering-engine

Framework-agnostic clustering and dimensionality-reduction engine for MemberJunction with persistence to `MJ: Cluster Analysis` and `MJ: Cluster Analysis Clusters`.

## Features

- **Algorithms**: K-Means (with K-Means++ initialization), X-Means BIC-guided binary splitting, and DBSCAN via `@memberjunction/ai-vectors-memory`.
- **Automatic K Selection**: `SuggestK` defaults to bounded sampled silhouette scoring (`Strategy: 'silhouette'`), and also supports BIC-guided recursive X-Means (`Strategy: 'xmeans'`) and the legacy elbow heuristic (`Strategy: 'elbow'`). In `RunPipeline`, omitting `K` or setting `AutoK: true` runs BIC-guided splitting (or the configured `Strategy`) automatically without manual `K` selection.
- **Per-Stage Latency Telemetry**: `RunPipeline` records high-resolution `StageTimingsMs` (`FetchMs`, `ClusterMs`, `SilhouetteMs`, `UmapMs`, `NamingMs`, `TotalMs`) on `ClusterMetrics` and persists them alongside `MJ: Cluster Analysis` metrics.
- **Benchmark Harness**: `benchmarks/stage-timings.mjs` measures all five pipeline stages across `n = 500`, `5,000`, and `50,000` vectors for repeatable latency profiling.
- **Deterministic Reproducibility**: Supply an optional `Seed` in `ClusterConfig` to seed K-Means++ initialization, X-means splitting, DBSCAN visit/tie-breaking order, UMAP/PCA dimensionality reduction, and sampled silhouette evaluation. Unseeded K-Means runs automatically generate and record a deterministic 32-bit unsigned `Seed` so persisted analyses re-run identically.
- **Bounded Silhouette Scoring**: Evaluates exact pairwise silhouette scores when `n <= SilhouetteSampleSize`, and switches to uniform bounded sampling (`SilhouetteSampleSize`, default `2,500`, clamped to `[2, 10000]`) with `SilhouetteSampled = true` when `n` exceeds the cap.
- **Persistence & Reload**: `SaveAnalysis`, `LoadAnalysisConfig`, `ReloadAndRunAnalysis`, `ParsePersistedConfig`, and `ParsePersistedMetrics` persist and restore `Seed`, `SilhouetteSampleSize`, `AutoK`, `Strategy`, and `StageTimingsMs` cleanly while remaining backward-compatible with historical `MJ: Cluster Analysis` records.
- **Dimensionality Reduction**: 2D and 3D scatter projection using UMAP (`umap-js`) with deterministic PCA fallback.
- **Vector Source Adapters**: Includes `InMemoryVectorSource` and `EntityDocumentVectorSource` (`IClusterVectorSource`).

## Quick Start

```typescript
import { ClusteringEngine, DefaultClusterConfig, InMemoryVectorSource } from '@memberjunction/clustering-engine';

const engine = new ClusteringEngine();
const source = new InMemoryVectorSource([
    { Key: '1', Label: 'Item 1', Vector: [10, 0, 0] },
    { Key: '2', Label: 'Item 2', Vector: [10.1, 0.2, 0] },
    { Key: '3', Label: 'Item 3', Vector: [0, 10, 0] },
    { Key: '4', Label: 'Item 4', Vector: [0.1, 10.1, 0] },
]);

const config = {
    ...DefaultClusterConfig(),
    Algorithm: 'kmeans' as const,
    K: undefined, // Omit K (or set AutoK: true) to auto-select via X-means
    AutoK: true,
    DistanceMetric: 'euclidean' as const,
    Seed: 42,
    SilhouetteSampleSize: 2500,
};

const result = await engine.RunPipeline(config, source, contextUser);
console.log('Stage timings (ms):', result.Metrics.StageTimingsMs);
const analysisId = await engine.SaveAnalysis(result, config, { Name: 'Segmentation', UserID: contextUser.ID }, contextUser, provider);
const rerun = await engine.ReloadAndRunAnalysis(analysisId!, source, contextUser, provider);
```

## Benchmark Harness

Run the repeatable multi-scale benchmark harness to measure per-stage latency at `n = 500`, `5,000`, and `50,000` (16 dimensions, 5 clusters, `SilhouetteSampleSize = 2,500`, `Seed = 42`):

```bash
node packages/AI/Clustering/benchmarks/stage-timings.mjs
```

### Reference Baseline Latencies

| Corpus Size (`n`) | `FetchMs` | `ClusterMs` | `SilhouetteMs` | `UmapMs` | `NamingMs` | `TotalMs` |
|---:|---:|---:|---:|---:|---:|---:|
| `500` | ~0.02 | ~2.9 | ~5.3 | ~359 | ~0.05 | ~368 |
| `5,000` | ~0.01 | ~7.5 | ~94.0 | ~3,470 | ~0.16 | ~3,573 |
| `50,000` | ~0.11 | ~86.1 | ~126.2 | ~37,098 | ~1.99 | ~37,343 |

See the [Vector Clustering, Deterministic Seeding, and Silhouette Evaluation Guide](../../../guides/CLUSTERING_GUIDE.md) for architecture details and persistence semantics.
