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
- **Vector Source Adapters & Keyset Streaming**: Includes `InMemoryVectorSource` and `EntityDocumentVectorSource` (`IClusterVectorSource`), both supporting buffered `FetchVectors(config)` (preserving small-n `MaxRecords` defaults) and keyset-paginated `StreamVectors(config, pageSize)` (`AfterKey`, `OrderBy: 'ID ASC'`, `ResultType: 'simple'`, `SkipTotalRowCount: true`) to stream arbitrarily large corpora (>5,000 rows) in bounded chunks without hitting the legacy 5,000-row ceiling.
- **L2 / Cosine Normalization Utilities**: Exports `NormalizeVectorL2`, `NormalizeBatchL2`, `NormalizeCentroidsL2`, `VectorNormL2`, `CosineSimilarity`, and `SquaredL2Distance` with zero-vector safety so L2 distance rankings match cosine similarity exactly and centroids stay unit-normalized for downstream scoring.
- **Pluggable Algorithm Drivers**: Defines `IClusterAlgorithmDriver`, `@RequiresSubclass()` abstract `BaseClusterAlgorithm` (with `SupportsStreaming` and optional `ClusterStream(vectorStream, config, context)`), `ClusterDriverCapabilities`, `ClusterDriverContext`, and `VectorClusterResult`, with `InProcessClusterDriver` (`'InProcess'`) and `RemoteEMeansClusterDriver` (`'RemoteEMeans'`) registered with `MJGlobal.Instance.ClassFactory`.
- **Config & Corpus-Size Driver Selection**: `ClusteringEngine.ResolveDriver(config, vectorCount)` preserves `ClusterConfig.Algorithm` (`'kmeans' | 'dbscan'`) as the user-facing choice while resolving explicit `DriverKey` overrides, routing corpora above `LargeScaleThreshold` (default `50,000`) to a compatible registered large-scale driver (`LargeScaleDriverKey`, default `'RemoteEMeans'`, or highest-priority compatible registration), or falling back cleanly to `'InProcess'` (with optional `MaxInProcessVectors` safety ceiling). All downstream pipeline stages (UMAP/PCA projection, LLM naming, and `MJ: Cluster Analysis` persistence) remain unified in `ClusteringEngine`.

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

## Pluggable Algorithm Drivers & Streaming

`@memberjunction/clustering-engine` exposes a ClassFactory-resolved driver contract (`IClusterAlgorithmDriver` / `BaseClusterAlgorithm`) so clustering execution strategies can be swapped or extended without modifying pipeline orchestration:

- **`BaseClusterAlgorithm` / `IClusterAlgorithmDriver`**: Declares `DriverKey`, `Capabilities` (`ClusterDriverCapabilities`), `SupportsStreaming`, `Cluster(vectors, config, context)`, and optional `ClusterStream(vectorStream, config, context)` returning a `VectorClusterResult` (including optional `DistancesToCentroid` and `DistanceKeys` for streaming/out-of-core drivers). Decorated with `@RequiresSubclass()` so resolving an unregistered driver key fails loudly.
- **`EntityDocumentVectorSource.StreamVectors(config, pageSize)`**: Streams `MJ: Entity Record Documents` in bounded `VectorChunk` batches (`DEFAULT_VECTOR_STREAM_PAGE_SIZE = 2_000`, capped at `MAX_VECTOR_STREAM_PAGE_SIZE = 5_000`) using keyset `AfterKey` seek pagination (`OrderBy: 'ID ASC'`, `ResultType: 'simple'`, `BypassCache: true`), honoring optional `ClusterConfig.MaxVectors` while leaving `FetchVectors` small-n limits unchanged.
- **`VectorNormalization`**: `NormalizeVectorL2` and `NormalizeBatchL2` convert `number[]`, `Float32Array`, and `ClusterInputVector[]` embeddings to unit L2 norm (returning zero-filled vectors safely for zero inputs) so L2 distance rankings match cosine similarity (`||u - v||^2 = 2 - 2 cos(u, v)`), and `NormalizeCentroidsL2` re-normalizes returned centroid vectors/maps after averaging.
- **`InProcessClusterDriver`**: Default driver decorated with `@RegisterClass(BaseClusterAlgorithm, 'InProcess')`. Delegates Lloyd K-Means, X-Means / `SuggestK` auto-K selection, and DBSCAN to `SimpleVectorService` with full `Seed` and bounded sampled silhouette parity.
- **`RemoteEMeansClusterDriver`**: Optional remote streaming driver decorated with `@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')` targeting the standalone Python Faiss e-means HTTP service (`services/emeans/app.py`). Configured via `MJ_EMEANS_SERVICE_URL` (and optional `MJ_EMEANS_API_KEY` / `MJ_EMEANS_ALLOWED_HOSTS`) or `ClusterConfig.DriverOptions` (`RemoteEMeansConfig`), it streams vector chunks incrementally via `ClusterStream` using compact binary Float32 framing (`application/octet-stream`), L2-normalizes outgoing chunks for `DistanceMetric: 'cosine'`, forwards `Seed`, re-normalizes returned centroids via `NormalizeCentroidsL2`, enforces SSRF and credential-exfiltration guards, cleans up aborted remote sessions (`DELETE /v1/sessions/:id`), and strips `ApiKey` / URL credentials prior to `MJ: Cluster Analysis` persistence.
- **`ClusteringEngine.ResolveDriver(config, vectorCount)`**: Resolves the clustering driver via `MJGlobal.Instance.ClassFactory`:
  - **`DriverKey`**: Explicit driver key override; throws loudly if unregistered or incompatible with `config.Algorithm`, `config.DistanceMetric`, or `AutoK`.
  - **`LargeScaleThreshold`** (default `DEFAULT_LARGE_SCALE_THRESHOLD` = `50_000`) & **`LargeScaleDriverKey`** (default `DEFAULT_LARGE_SCALE_DRIVER_KEY` = `'RemoteEMeans'`): When `DriverKey` is omitted and `vectorCount > LargeScaleThreshold`, routes to the preferred configured large-scale driver (or highest-priority compatible configured large-scale driver) whose `Capabilities` support the requested algorithm, metric, and `AutoK` mode; when `RemoteEMeansClusterDriver` is unconfigured (`IsConfigured() === false`), falls back cleanly to `'InProcess'`.
  - **`MaxInProcessVectors`**: Optional hard safety ceiling enforced when executing via an `'in-process'` driver so oversized runs without a compatible large-scale driver fail fast rather than exhausting memory.
- **`EnsureClusterDriversRegistered()` / `LoadInProcessClusterDriver()` / `LoadRemoteEMeansClusterDriver()`**: Tree-shaking guard helpers invoked at module initialization so bundlers preserve built-in `@RegisterClass` registrations.

See the [Faiss E-Means Service README](./services/emeans/README.md) for deployment and endpoint configuration details.

```typescript
import {
    ClusteringEngine,
    DefaultClusterConfig,
    InMemoryVectorSource,
} from '@memberjunction/clustering-engine';

const engine = new ClusteringEngine();
const result = await engine.RunPipeline(
    {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 4,
        DistanceMetric: 'cosine',
        LargeScaleThreshold: 50_000,   // Auto-routes above 50K when a compatible large-scale driver is registered
        LargeScaleDriverKey: 'RemoteEMeans',
        MaxInProcessVectors: 100_000,  // Optional safety cap for in-process fallback
        Seed: 42,
    },
    new InMemoryVectorSource(vectors),
    contextUser,
);
console.log('Executed via driver:', result.Metrics.DriverKey);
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
