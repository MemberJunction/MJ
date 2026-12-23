# @memberjunction/clustering-engine

Framework-agnostic clustering and dimensionality-reduction engine for MemberJunction with pluggable algorithm drivers, streaming execution at 100K+ scale, bounded sampled metrics/projection, centroid-nearest LLM cluster naming, and persistence to `MJ: Cluster Analysis` and `MJ: Cluster Analysis Clusters`.

## Features

- **Pluggable Algorithm Drivers (`BaseClusterAlgorithm` / `IClusterAlgorithmDriver`)**: Resolved via `MJGlobal.Instance.ClassFactory`. Ships with `InProcessClusterDriver` (`'InProcess'`, backed by `@memberjunction/ai-vectors-memory`) and `RemoteEMeansClusterDriver` (`'RemoteEMeans'`, streaming HTTP client for Meta FAIR's Faiss e-means microservice).
- **Config & Corpus-Size Driver Selection**: `ClusteringEngine.ResolveDriver(config, vectorCount)` keeps `ClusterConfig.Algorithm` (`'kmeans' | 'dbscan'`) as the user-facing choice while resolving explicit `DriverKey` overrides, auto-routing corpora above `LargeScaleThreshold` (default `50,000`) to a compatible configured large-scale driver (`LargeScaleDriverKey`, default `'RemoteEMeans'`), or falling back cleanly to `'InProcess'` (enforcing optional `MaxInProcessVectors`).
- **True Streaming Pipeline (`StreamVectors -> ClusterStream`)**: When a streaming-capable driver (`Capabilities.SupportsStreaming` + `ClusterStream`) is selected and the `IClusterVectorSource` provides `StreamVectors` (such as `EntityDocumentVectorSource` keyset `AfterKey` pagination), `ClusteringEngine.RunPipeline` pipes bounded `VectorChunk` batches directly into `driver.ClusterStream` without buffering all `n` embeddings in Node memory.
- **Automatic K Selection (`AutoK` & `SuggestK`)**: `SuggestK` supports bounded sampled silhouette scoring (`Strategy: 'silhouette'`, default), BIC-guided recursive X-Means (`Strategy: 'xmeans'`), and the elbow heuristic (`Strategy: 'elbow'`). In `RunPipeline`, omitting `K` or setting `AutoK: true` discovers `K` automatically — both in-process via `XMeansCluster` and in streaming mode via a bounded `Seed`-controlled reservoir sample (`SilhouetteSampleSize`, default `2,500`) prior to starting the remote streaming session.
- **Deterministic `Seed` Reproducibility**: Supplying `Seed` in `ClusterConfig` seeds K-Means++ initialization, X-means splitting, DBSCAN visitation/tie-breaking order, UMAP/PCA dimensionality reduction, sampled silhouette evaluation, reservoir sampling, and stratified UMAP sampling. Unseeded K-Means runs generate and persist a deterministic 32-bit unsigned `Seed` so saved analyses reload identically.
- **Bounded Sampled Silhouette Scoring**: Computes exact pairwise silhouette scores when `n <= SilhouetteSampleSize`, and switches to uniform bounded sampling (`SilhouetteSampleSize`, default `2,500`, clamped to `[2, 10000]`) with `SilhouetteSampled = true` when `n` exceeds the cap.
- **Sampled UMAP Projection (`UmapSampleSize`)**: When `n <= UmapSampleSize` (default `DEFAULT_UMAP_SAMPLE_SIZE = 5,000`), `DimensionalityReducer` projects all `n` vectors to 2D/3D (`ProjectionSampled = false`). When `n > UmapSampleSize`, `ClusteringEngine` embeds **cluster centroids plus a deterministic stratified seeded sample** of up to `UmapSampleSize` points (`ProjectionSampled = true`, `ProjectionSampleSize <= UmapSampleSize`), preserving visual cluster topology in bounded time and heap memory while keeping full `RecordCount` and `ClusterInfo.MemberCount` counts exact.
- **Bounded Centroid-Nearest Representative Naming (`ClusterNamer`)**: Uses `BoundedClusterTopMSelector` (per-cluster bounded max-heaps of capacity `RepresentativeSampleSize`, default `12`, in `O(k * m)` memory) over driver `DistancesToCentroid` or streaming centroid distances to feed the closest representatives per cluster to `ClusterNamer` without holding `n` embeddings in memory.
- **Per-Stage Latency Telemetry**: `RunPipeline` records `StageTimingsMs` (`FetchMs`, `ClusterMs`, `SilhouetteMs`, `UmapMs`, `NamingMs`, `TotalMs`) on `ClusterMetrics`.
- **Persistence & Reload**: `SaveAnalysis`, `LoadAnalysisConfig`, `ReloadAndRunAnalysis`, `ParsePersistedConfig`, and `ParsePersistedMetrics` persist and restore `Seed`, `SilhouetteSampleSize`, `UmapSampleSize`, `RepresentativeSampleSize`, `AutoK`, `Strategy`, `DriverKey`, `ProjectionSampled`, `ProjectionSampleSize`, and `StageTimingsMs` while redacting runtime credentials (`ApiKey`, embedded URL userinfo) and remaining backward-compatible with historical records.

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
    UmapSampleSize: 5000,
    RepresentativeSampleSize: 12,
};

const result = await engine.RunPipeline(config, source, contextUser);
console.log('Stage timings (ms):', result.Metrics.StageTimingsMs);
console.log('Projection sampled:', result.Metrics.ProjectionSampled, result.Metrics.ProjectionSampleSize);

const analysisId = await engine.SaveAnalysis(
    result,
    config,
    { Name: 'Segmentation', UserID: contextUser.ID },
    contextUser,
    provider,
);
const rerun = await engine.ReloadAndRunAnalysis(analysisId!, source, contextUser, provider);
```

## Driver Architecture & Streaming Pipeline

`@memberjunction/clustering-engine` separates **algorithm choice** (`ClusterConfig.Algorithm`) from **execution strategy** (`BaseClusterAlgorithm` resolved through `MJGlobal.Instance.ClassFactory`):

| Export | Kind | Purpose |
|---|---|---|
| `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` | Interface / Abstract Class (`@RequiresSubclass()`) | Enforces cancellation (`AbortSignal`), context budgets, capability validation, and optional `ClusterStream(vectorStream, config, context)` |
| `InProcessClusterDriver` | Class (`@RegisterClass(BaseClusterAlgorithm, 'InProcess')`) | Default in-process driver delegating Lloyd K-Means, X-Means/`SuggestK` auto-K, and DBSCAN to `SimpleVectorService` |
| `RemoteEMeansClusterDriver` | Class (`@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')`) | Streaming HTTP driver targeting the standalone Python Faiss e-means microservice (`services/emeans/app.py`) |
| `EntityDocumentVectorSource` | Class (`IClusterVectorSource`) | Provides small-n `FetchVectors`, lightweight `CountVectors` (`ResultType: 'count_only'`), and keyset `AfterKey` `StreamVectors` (`DEFAULT_VECTOR_STREAM_PAGE_SIZE = 2_000`, max `5_000`) |
| `SeededReservoirSampler` / `BoundedClusterTopMSelector` | Streaming Utilities | `O(sampleSize)` deterministic reservoir sampling and `O(k * m)` per-cluster top-m centroid-nearest representative selection |
| `VectorNormalization` | Utilities | `NormalizeVectorL2`, `NormalizeBatchL2`, `NormalizeCentroidsL2`, `CosineSimilarity`, and `SquaredL2Distance` with zero-vector safety |
| `EnsureClusterDriversRegistered()` | Function | Tree-shaking guard retaining built-in `@RegisterClass` drivers |

### Automatic Large-Scale Streaming Flow

1. **Threshold Detection**: When `DriverKey` is omitted and a compatible streaming large-scale driver is configured (`IsConfigured(config) === true`), `ClusteringEngine` checks `vectorSource.CountVectors(config)` (a lightweight `count_only` query on `EntityDocumentVectorSource`) without materializing vectors. Corpora `<= LargeScaleThreshold` (`50,000` by default) remain on `InProcessClusterDriver` with unchanged `MaxRecords` defaults.
2. **Sampled Auto-K (when `K` is omitted / `AutoK: true`)**: If the selected streaming driver reports `SupportsAutoK: false` (such as `RemoteEMeans`), `ClusteringEngine` draws a deterministic `Seed`-controlled reservoir sample (`SilhouetteSampleSize`, default `2,500`) from `StreamVectors`, resolves `K` via `SuggestK`, and forwards `K` to `ClusterStream`.
3. **Chunked Ingestion & Bounded Reservoir**: `ClusteringEngine` pipes `StreamVectors` directly into `driver.ClusterStream` while maintaining a bounded `SeededReservoirSampler` (`max(UmapSampleSize, SilhouetteSampleSize)` items, default `5,000`).
4. **Sampled UMAP & Silhouette**: Silhouette scoring (when omitted by the remote driver) runs on `<= SilhouetteSampleSize` sampled points, and UMAP embeds cluster centroids plus a stratified seeded sample of `<= UmapSampleSize` points (`ProjectionSampled = true`, `ProjectionSampleSize <= UmapSampleSize`).
5. **Centroid-Nearest LLM Naming**: `BoundedClusterTopMSelector` retains strictly the top-`RepresentativeSampleSize` (`12` by default) nearest-to-centroid members per cluster (`O(k * m)` memory) and passes them closest-first to `ClusterNamer.NameClusters`.

## Remote E-Means Configuration (`RemoteEMeansClusterDriver`)

Configure the external Python Faiss e-means service (`services/emeans/app.py`) via environment variables or `ClusterConfig.DriverOptions` (`RemoteEMeansConfig`):

| Variable / Option | Default | Purpose |
|---|---|---|
| `MJ_EMEANS_SERVICE_URL` / constructor `ServiceUrl` | *(unset)* | Server-trusted base HTTP(S) URL of the Faiss e-means service. When unset (and no server allowlist or constructor `AllowServiceUrlOverride` is configured), `IsConfigured()` returns `false`, caller-supplied `DriverOptions.ServiceUrl` is rejected (fail closed), and `ResolveDriver` falls back to `'InProcess'`. |
| `MJ_EMEANS_API_KEY` / constructor `ApiKey` | *(unset)* | Optional Bearer / custom-header credential (automatically redacted before `SaveAnalysis` persists `Configuration`). |
| `MJ_EMEANS_ALLOWED_HOSTS` / constructor `AllowedHosts` | *(unset)* | Server-side-only comma-separated host allowlist guarding dynamic `DriverOptions.ServiceUrl` overrides and preventing credential exfiltration (ignored if passed via `ClusterConfig.DriverOptions`). |
| Constructor `AllowServiceUrlOverride` | `false` | Server-side-only constructor opt-in permitting `DriverOptions.ServiceUrl` overrides outside the configured server origin (ignored if passed via `ClusterConfig.DriverOptions` and never persisted). |
| `DriverOptions.BatchSize` | `2_000` | Vectors per HTTP streaming chunk (`POST /v1/sessions/:id/chunks`). |
| `DriverOptions.BinaryUpload` | `true` | Sends compact little-endian Float32 frames (`application/octet-stream`) instead of JSON. |
| `DriverOptions.Epochs` / `BatchLaw` | `5` / `'auto'` | Forwarded to Faiss `NumpyEmeans` / `Emeans` (`'auto' | 'quality' | 'throughput'`). |
| `DriverOptions.TimeoutMs` / `MaxRetries` | `120_000` / `2` | Per-request timeout (covers headers + body read) and bounded retries for session setup / chunk uploads (`/finalize` is never retried, including on `429`, `5xx`, timeout, or network errors). |

See the [Faiss E-Means Service README](./services/emeans/README.md) for Python installation, GPU acceleration (`EMEANS_USE_GPU=true`), and HTTP endpoint details.

## Benchmark Harness

Run the multi-scale benchmark harness to measure per-stage latency at `n = 500`, `5,000`, and `50,000` (16 dimensions, 5 clusters, `SilhouetteSampleSize = 2,500`, `Seed = 42`):

```bash
node packages/AI/Clustering/benchmarks/stage-timings.mjs
```

See the [Vector Clustering, Deterministic Seeding, and Silhouette Evaluation Guide](../../../guides/CLUSTERING_GUIDE.md) for detailed architecture, persistence semantics, and streaming API examples.

## Related Guides

- [Clustering Guide](../../../guides/CLUSTERING_GUIDE.md)
- [Duplicate Management Guide](../../../guides/DUPLICATE_MANAGEMENT_GUIDE.md)
