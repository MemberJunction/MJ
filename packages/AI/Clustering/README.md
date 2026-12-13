# @memberjunction/clustering-engine

Framework-agnostic clustering and dimensionality-reduction engine for MemberJunction with persistence to `MJ: Cluster Analysis` and `MJ: Cluster Analysis Clusters`.

## Features

- **Algorithms**: K-Means (with K-Means++ initialization) and DBSCAN via `@memberjunction/ai-vectors-memory`.
- **Deterministic Reproducibility**: Supply an optional `Seed` in `ClusterConfig` to seed K-Means++ initialization, DBSCAN visit/tie-breaking order, UMAP/PCA dimensionality reduction, and sampled silhouette evaluation. Unseeded K-Means runs automatically generate and record a deterministic 32-bit unsigned `Seed` so persisted analyses re-run identically.
- **Bounded Silhouette Scoring**: Evaluates exact pairwise silhouette scores when `n <= SilhouetteSampleSize`, and switches to uniform bounded sampling (`SilhouetteSampleSize`, default `2,500`, clamped to `[2, 10000]`) with `SilhouetteSampled = true` when `n` exceeds the cap.
- **Persistence & Reload**: `SaveAnalysis`, `LoadAnalysisConfig`, `ReloadAndRunAnalysis`, `ParsePersistedConfig`, and `ParsePersistedMetrics` persist and restore `Seed` and `SilhouetteSampleSize` cleanly while remaining backward-compatible with pre-seed `MJ: Cluster Analysis` records.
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
    K: 2,
    DistanceMetric: 'euclidean' as const,
    Seed: 42,
    SilhouetteSampleSize: 2500,
};

const result = await engine.RunPipeline(config, source, contextUser);
const analysisId = await engine.SaveAnalysis(result, config, { Name: 'Segmentation', UserID: contextUser.ID }, contextUser, provider);
const rerun = await engine.ReloadAndRunAnalysis(analysisId!, source, contextUser, provider);
```

See the [Vector Clustering, Deterministic Seeding, and Silhouette Evaluation Guide](../../../guides/CLUSTERING_GUIDE.md) for architecture details and persistence semantics.
