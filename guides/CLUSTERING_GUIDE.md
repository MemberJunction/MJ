# Vector Clustering, Deterministic Seeding, and Silhouette Evaluation Guide

MemberJunction provides an isomorphic, multi-layer clustering stack spanning low-level in-memory vector algorithms in [`@memberjunction/ai-vectors-memory`](../packages/AI/Vectors/Memory/README.md) and pipeline orchestration, dimensionality reduction, and persistence in [`@memberjunction/clustering-engine`](../packages/AI/Clustering/README.md).

---

## 1. Architecture Overview

| Layer | Package | Primary Exports | Responsibilities |
|---|---|---|---|
| **Vector Kernel & Clustering Primitives** | `@memberjunction/ai-vectors-memory` | `SimpleVectorService`, `CreateSeededRandom`, `ClampSilhouetteSampleSize`, `BaseVectorAccelerator` | In-memory storage, distance metrics, K-Means (K-Means++), X-Means BIC splitting, DBSCAN, `SuggestK` (silhouette/xmeans/elbow), sampled silhouette evaluation, worker job dispatching |
| **Clustering Pipeline & Persistence** | `@memberjunction/clustering-engine` | `ClusteringEngine`, `BaseClusterAlgorithm`, `IClusterAlgorithmDriver`, `InProcessClusterDriver`, `RemoteEMeansClusterDriver`, `RemoteEMeansConfig`, `RemoteEMeansError`, `VectorClusterResult`, `ClusterDriverCapabilities`, `ClusterDriverContext`, `DimensionalityReducer`, `ClusterConfig`, `ClusterMetrics`, `ClusterStageTimingsMs`, `InMemoryVectorSource`, `EntityDocumentVectorSource`, `NormalizeVectorL2`, `NormalizeBatchL2`, `NormalizeCentroidsL2` | End-to-end pipeline execution, pluggable ClassFactory clustering drivers (in-process and remote streaming Faiss e-means), keyset `AfterKey` vector streaming, L2/cosine normalization, auto-K selection, per-stage latency telemetry, UMAP/PCA projection, optional LLM naming, `MJ: Cluster Analysis` persistence and reload |
| **Transport & UI** | `@memberjunction/graphql-dataprovider`, `@memberjunction/ng-clustering` | `GraphQLClusterClient`, `<mj-cluster-scatter>`, `<mj-cluster-config-panel>` | Client-decoupled GraphQL execution and interactive 2D/3D scatter visualization |

For server-side acceleration (worker-thread pools and native backends), `@memberjunction/ai-vectors-memory-server` plugs into `BaseVectorAccelerator` and executes `SimpleVectorService.RunClusterJob(job)` using the same options and deterministic behavior.

---

## 2. Deterministic Seeded Execution

Every stochastic step in the clustering stack accepts a finite numeric `Seed` so repeated invocations over the same vector dataset produce identical cluster assignments, centroids, projected scatter coordinates, and sampled silhouette scores.

### 2.1 Seeded PRNG (`CreateSeededRandom`)

`@memberjunction/ai-vectors-memory` exports `CreateSeededRandom(seed: number): RandomGenerator`, a zero-dependency 32-bit Mulberry32 generator in pure TypeScript (`[0, 1)` uniform output). Non-finite seeds (`NaN`, `Infinity`, `-Infinity`) throw immediately.

```typescript
import { CreateSeededRandom } from '@memberjunction/ai-vectors-memory';

const rng = CreateSeededRandom(42);
const sample = rng(); // Deterministic value in [0, 1)
```

### 2.2 Where `Seed` Applies

1. **K-Means++ Initialization (`SimpleVectorService.KMeansCluster` / `KMeansClusterAsync`)**: When `options.Seed` is supplied via `ClusteringRunOptions`, both initial centroid selection and probabilistic distance-weighted centroid sampling draw from `CreateSeededRandom(options.Seed)` without calling `Math.random()`.
2. **DBSCAN Visitation & Tie-Breaking (`SimpleVectorService.DBSCANCluster` / `DBSCANClusterAsync`)**: When `options.Seed` is supplied, point visitation order is shuffled via Fisher-Yates using the seeded PRNG, and equal-score neighbor ties are deterministically broken before cluster expansion. When `Seed` is omitted, insertion order is preserved.
3. **Elbow Method (`SimpleVectorService.ElbowMethod` / `ClusteringEngine.SuggestK`)**: Passing `{ Seed }` (or `seed` to `SuggestK`) seeds each candidate `k` run so elbow selection is repeatable.
4. **2D / 3D Dimensionality Reduction (`DimensionalityReducer.Reduce`)**: Passing `seed` configures `umap-js` with `random: CreateSeededRandom(seed)` and also seeds the PCA power-iteration fallback.
5. **Sampled Silhouette Evaluation (`SimpleVectorService.ComputeSilhouetteScore`)**: When sampling is active (`n > SilhouetteSampleSize`), the stratified point sample is drawn with `CreateSeededRandom(options.Seed)`.

### 2.3 Automatic Seed Capture in `ClusteringEngine`

When `ClusteringEngine.RunPipeline(config, vectorSource, contextUser)` executes K-Means without an explicit `config.Seed`, it generates an unsigned 32-bit integer seed (`0` to `2^32 - 1`), threads it through clustering, projection, and silhouette evaluation, and records it on both `result.Config.Seed` and `result.Metrics.Seed`. Saving that analysis via `SaveAnalysis()` persists the generated seed so reloading reproduces the exact run.

Supplying a non-finite `Seed` (such as `NaN` or `Infinity`) fails fast with an explicit validation error in both `ClusteringEngine.RunPipeline` and `SimpleVectorService`.

---

## 3. Bounded Sampled Silhouette Evaluation

Exact silhouette calculation compares every point against all points in its own cluster and other clusters in `O(n²)` time, which stalls request threads on large corpora. `SimpleVectorService.ComputeSilhouetteScore` bounds pairwise work using a configurable sample cap.

### 3.1 Sample Cap Constants & Clamping

| Constant / Helper | Value / Behavior | Location |
|---|---|---|
| `DEFAULT_SILHOUETTE_SAMPLE_SIZE` | `2500` | `@memberjunction/ai-vectors-memory` |
| `MIN_SILHOUETTE_SAMPLE_SIZE` | `2` | `@memberjunction/ai-vectors-memory` |
| `MAX_SILHOUETTE_SAMPLE_SIZE` | `10_000` | `@memberjunction/ai-vectors-memory` |
| `ClampSilhouetteSampleSize(sampleSize?)` | Clamps finite inputs to `[2, 10000]`; defaults to `2500` when omitted or non-finite | `@memberjunction/ai-vectors-memory` |

### 3.2 Exact vs. Sampled Semantics

- **Small datasets (`validPointCount <= sampleCap`)**: Computes the exact pairwise silhouette score across all valid points. Returns `Sampled: false` and `SampleSize: validPointCount` (reported as `silhouetteSampled: false` in `ClusterMetadata` and `SilhouetteSampled: false` in `ClusterMetrics`).
- **Large datasets (`validPointCount > sampleCap`)**: Draws `sampleCap` valid points uniformly without replacement while guaranteeing at least one point per non-empty cluster whenever the cluster count does not exceed `sampleCap`. Evaluates pairwise silhouette strictly over the sampled subset in `O(sampleCap²)` time, returning `Sampled: true` and `SampleSize: sampleCap`.

```typescript
import { SimpleVectorService } from '@memberjunction/ai-vectors-memory';

const service = new SimpleVectorService();
// ... load vectors ...

const clusters = service.KMeansCluster(4, 100, 'cosine', 0.0001, {
    Seed: 42,
    SilhouetteSampleSize: 2500,
});

console.log(clusters.metadata?.silhouetteScore);
console.log(clusters.metadata?.silhouetteSampled);    // true when n > 2500
console.log(clusters.metadata?.silhouetteSampleSize); // 2500 when sampled, else n
```

---

## 4. Configuration, Persistence, and Reload in `ClusteringEngine`

`ClusterConfig` supports optional `Seed?: number` and `SilhouetteSampleSize?: number`, while `ClusterMetrics` records `SilhouetteSampled?: boolean`, `SilhouetteSampleSize?: number`, and `Seed?: number`.

### 4.1 Saving, Parsing, and Re-Running Analyses

`ClusteringEngine` persists analyses to `MJ: Cluster Analysis` (`Configuration`, `Metrics`, `ProjectedPoints`) and child `MJ: Cluster Analysis Clusters` rows:

- **`SaveAnalysis(result, config, owner, contextUser, provider)`**: Persists `result.Config.Seed` and clamped `result.Config.SilhouetteSampleSize` inside `Configuration`, and retains `SilhouetteSampled`, `SilhouetteSampleSize`, and `Seed` inside `Metrics`.
- **`ParsePersistedConfig(configurationJson)`**: Merges saved JSON with `DefaultClusterConfig()`, preserving finite `Seed` and clamped `SilhouetteSampleSize` values while omitting them cleanly for pre-seed legacy records.
- **`ParsePersistedMetrics(metricsJson)`**: Deserializes saved metrics and defaults `SilhouetteSampled` to `false` when absent on legacy records.
- **`LoadAnalysisConfig(analysisID, contextUser, provider)`** and **`ReloadAndRunAnalysis(analysisID, vectorSource, contextUser, provider)`**: Load a saved `MJ: Cluster Analysis` record and re-execute the pipeline with the exact persisted `Seed` and `SilhouetteSampleSize`.

```typescript
import { ClusteringEngine, DefaultClusterConfig, InMemoryVectorSource } from '@memberjunction/clustering-engine';

const engine = new ClusteringEngine();
const source = new InMemoryVectorSource(vectors);

const config = {
    ...DefaultClusterConfig(),
    Algorithm: 'kmeans' as const,
    K: 4,
    DistanceMetric: 'euclidean' as const,
    Seed: 42,
    SilhouetteSampleSize: 2500,
};

const initial = await engine.RunPipeline(config, source, contextUser);
const analysisID = await engine.SaveAnalysis(
    initial,
    config,
    { Name: 'Customer Segmentation', UserID: contextUser.ID },
    contextUser,
    provider,
);

// Re-runs with the persisted Seed and SilhouetteSampleSize
const rerun = await engine.ReloadAndRunAnalysis(analysisID!, source, contextUser, provider);
```

---

## 5. Automatic K Selection (`SuggestK` & X-Means `AutoK`)

Callers no longer need to guess `K` upfront:

- **`ClusteringEngine.SuggestK(vectors, options?)`**: Evaluates candidate `K` values using **sampled silhouette scoring (`Strategy: 'silhouette'`, default)**, BIC-guided X-means (`Strategy: 'xmeans'`), or legacy elbow (`Strategy: 'elbow'`). When `vectors.length` exceeds `SampleSize` (default `2,500`), evaluation runs on a deterministic `Seed`-controlled subset so selection remains bounded in `O(SampleSize²)` time. Positional calls (`SuggestK(vectors, minK, maxK, seed)`) remain supported for backward compatibility.
- **Omitted `K` / `AutoK: true` in `RunPipeline`**: When `ClusterConfig.K` is omitted, `ClusterConfig.AutoK` is `true`, or `ClusterConfig.Strategy === 'xmeans'`, `ClusteringEngine` automatically discovers cluster boundaries via `SimpleVectorService.XMeansCluster` (or `SuggestK` when `Strategy` is `'silhouette'` or `'elbow'`). X-means uses spherical covariance with effective-dimension normalization so high-dimensional unit embeddings (`d >= 384`) split accurately without over-penalization while respecting a default `MaxK` ceiling (`25`, hard cap `50`) and minimum cluster size (`3`).

```typescript
const autoConfig: ClusterConfig = {
    ...DefaultClusterConfig(),
    K: undefined,
    AutoK: true,
    Strategy: 'xmeans',
    DistanceMetric: 'cosine',
    Seed: 42,
};
const result = await engine.RunPipeline(autoConfig, source, contextUser);
```

---

## 6. Per-Stage Latency Telemetry & Benchmarks

Every `ClusteringEngine.RunPipeline` invocation records high-resolution `StageTimingsMs` (`FetchMs`, `ClusterMs`, `SilhouetteMs`, `UmapMs`, `NamingMs`, `TotalMs`) on `result.Metrics.StageTimingsMs` and persists them in `MJ: Cluster Analysis.Metrics`.

Run the repeatable benchmark harness to profile all five stages at `n = 500`, `5,000`, and `50,000`:

```bash
node packages/AI/Clustering/benchmarks/stage-timings.mjs
```

---

## 7. Worker-Thread Offloading

`SimpleVectorService.KMeansClusterAsync` and `DBSCANClusterAsync` forward `Seed` and `SilhouetteSampleSize` on `VectorClusterJob` to any registered `BaseVectorAccelerator` (such as `WorkerPoolVectorAccelerator` in `@memberjunction/ai-vectors-memory-server`), and `SimpleVectorService.RunClusterJob` returns `SilhouetteSampled` and `SilhouetteSampleSize` on `VectorClusterJobResult` so offloaded worker runs produce the same results and metadata as in-process runs.

---

## 8. Pluggable Cluster Algorithm Drivers (`BaseClusterAlgorithm`)

`@memberjunction/clustering-engine` defines an extensible driver contract built on `MJGlobal.Instance.ClassFactory`:

| Export | Kind | Purpose |
|---|---|---|
| `IClusterAlgorithmDriver` | Interface | Public driver contract (`DriverKey`, `Capabilities`, `Cluster(vectors, config, context?)`, optional `ClusterStream(vectorStream, config, context?)`) |
| `BaseClusterAlgorithm` | Abstract class (`@RequiresSubclass()`) | Enforces `AbortSignal` cancellation, `ClusterDriverContext` bounds, and capability checks before calling `DoCluster()`, plus `SupportsStreaming` and `ValidateStreamCall()` for streaming drivers |
| `ClusterDriverCapabilities` | Interface | Advertises `SupportedAlgorithms`, `SupportedMetrics`, `SupportsAutoK`, `SupportsStreaming`, `SupportsCancellation`, `SupportsDeterministicSeed`, `MaxRecommendedVectors`, and `ExecutionMode` |
| `ClusterDriverContext` | Interface | Optional per-run `ContextUser`, `Provider`, `AbortSignal`, `TimeoutMs`, `MaxComputeBudget`, and `OnProgress` |
| `VectorClusterResult` | Interface | Standardized driver output (`Clusters`, `Centroids`, `Outliers`, `DistancesToCentroid`, `DistanceKeys`, `Metadata`) |
| `InProcessClusterDriver` | Class (`@RegisterClass(BaseClusterAlgorithm, 'InProcess')`) | Default driver delegating Lloyd K-Means, X-Means/`SuggestK` auto-K, and DBSCAN to `SimpleVectorService` |
| `EnsureClusterDriversRegistered()` / `LoadInProcessClusterDriver()` | Functions | Tree-shaking guards invoked on package import to preserve `@RegisterClass` side effects |

### 8.1 Implementing a Custom Driver

```typescript
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
    BaseClusterAlgorithm,
    ClusterConfig,
    ClusterDriverCapabilities,
    ClusterDriverContext,
    ClusterInputVector,
    VectorClusterResult,
} from '@memberjunction/clustering-engine';

@RegisterClass(BaseClusterAlgorithm, 'CustomDriver')
export class CustomClusterDriver extends BaseClusterAlgorithm {
    public override get DriverKey(): string {
        return 'CustomDriver';
    }

    public override get Capabilities(): ClusterDriverCapabilities {
        return {
            SupportedAlgorithms: ['kmeans'],
            SupportedMetrics: ['euclidean', 'cosine'],
            SupportsAutoK: false,
            SupportsStreaming: true,
            SupportsCancellation: true,
            SupportsDeterministicSeed: true,
            ExecutionMode: 'remote',
        };
    }

    protected override async DoCluster(
        vectors: readonly ClusterInputVector[],
        config: ClusterConfig,
        context?: ClusterDriverContext,
    ): Promise<VectorClusterResult> {
        // Compute assignments and optional DistancesToCentroid for downstream stages
        throw new Error('Not implemented');
    }
}

// Resolve via ClassFactory (throws if key is unregistered because BaseClusterAlgorithm uses @RequiresSubclass())
const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
    BaseClusterAlgorithm,
    'InProcess',
);
```

### 8.2 Automatic Driver Selection in `ClusteringEngine`

`ClusteringEngine.RunPipeline` keeps `ClusterConfig.Algorithm` (`'kmeans' | 'dbscan'`) as the user-facing algorithm selection and delegates only the clustering step to `ClusteringEngine.ResolveDriver(config, vectors.length)`, keeping vector fetching, UMAP/PCA dimensionality reduction, optional LLM cluster naming, and `MJ: Cluster Analysis` persistence unified in `ClusteringEngine`:

1. **Explicit `DriverKey`**: Resolves the exact registered `BaseClusterAlgorithm` key and fails loudly if unregistered or incompatible with `config.Algorithm`, `config.DistanceMetric`, or `AutoK`.
2. **Threshold-Based Large-Scale Routing**: When `DriverKey` is omitted and `vectors.length > (config.LargeScaleThreshold ?? DEFAULT_LARGE_SCALE_THRESHOLD)` (`50,000`), checks `config.LargeScaleDriverKey ?? DEFAULT_LARGE_SCALE_DRIVER_KEY` (`'RemoteEMeans'`) and then any other registered large-scale driver (`SupportsStreaming`, `'remote'`/`'worker'` `ExecutionMode`, or `MaxRecommendedVectors > LargeScaleThreshold`) that satisfies `config.Algorithm`, `config.DistanceMetric`, and `AutoK` compatibility, breaking multi-driver ties deterministically by priority, streaming support, execution mode, and key.
3. **`'InProcess'` Fallback & Safety Ceiling**: Below `LargeScaleThreshold` or when no compatible large-scale driver is registered, falls back to `'InProcess'` (`InProcessClusterDriver`). When `ClusterConfig.MaxInProcessVectors` is configured and an `'in-process'` driver is selected for a corpus exceeding that ceiling, `ResolveDriver` fails fast with a descriptive capacity error.

The resolved driver key is recorded on `ClusterMetrics.DriverKey` and preserved by `ParsePersistedMetrics()`.

---

## 9. Keyset Streaming Vector Sources & L2 / Cosine Normalization

Large corpora (>5,000 records) bypass single-query `FetchVectors` ceilings via `IClusterVectorSource.StreamVectors(config, pageSize)` and streaming `BaseClusterAlgorithm.ClusterStream(vectorStream, config, context)` drivers:

- **Keyset `AfterKey` Pagination (`EntityDocumentVectorSource.StreamVectors`)**: Pages `MJ: Entity Record Documents` incrementally with `ResultType: 'simple'`, `OrderBy: 'ID ASC'`, `BypassCache: true`, `SkipTotalRowCount: true`, and `AfterKey: CompositeKey.FromID(lastRow.ID)` (`DEFAULT_VECTOR_STREAM_PAGE_SIZE = 2_000`, clamped to `[1, MAX_VECTOR_STREAM_PAGE_SIZE]` where `MAX_VECTOR_STREAM_PAGE_SIZE = 5_000`). Honors optional `ClusterConfig.MaxVectors` while leaving `FetchVectors` small-n `MaxRecords` defaults intact, and stops issuing `RunView` queries immediately if the consumer exits `for await` early.
- **L2 Unit Normalization (`VectorNormalization`)**:
  - `NormalizeVectorL2` and `NormalizeBatchL2` convert non-zero `number[]`, `Float32Array`, and `ClusterInputVector[]` embeddings to unit L2 norm (`||v||_2 = 1`) with max-abs overflow protection and zero-vector safety (zero vectors remain zero-filled without `NaN`). Because `||u - v||_2^2 = 2 - 2 * cos(u, v)` for unit vectors, Euclidean/L2 clustering on normalized vectors matches cosine similarity rankings identically.
  - `NormalizeCentroidsL2` re-normalizes returned centroid `Map`s or arrays back to unit norm after centroid averaging for downstream cosine scoring.
- **Incremental Driver Execution (`BaseClusterAlgorithm.ClusterStream`)**: Drivers declaring `SupportsStreaming: true` implement `ClusterStream(vectorStream, config, context)` and invoke `ValidateStreamCall(config, context)` before consuming pages incrementally without buffering the full corpus in Node memory.

```typescript
import {
    EntityDocumentVectorSource,
    NormalizeBatchL2,
    NormalizeCentroidsL2,
    DefaultClusterConfig,
} from '@memberjunction/clustering-engine';

const source = new EntityDocumentVectorSource(contextUser, provider);
const config = { ...DefaultClusterConfig(), EntityDocumentID: docId, DistanceMetric: 'cosine' as const };

for await (const rawChunk of source.StreamVectors(config, 2_000)) {
    const unitChunk = NormalizeBatchL2(rawChunk);
    // Forward unitChunk to a streaming L2 driver
}

const unitCentroids = NormalizeCentroidsL2(rawCentroidsMap);
```

---

## 10. Remote Faiss E-Means Driver (`RemoteEMeansClusterDriver`)

`RemoteEMeansClusterDriver` (`@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')`) connects `@memberjunction/clustering-engine` to an optional standalone Python HTTP service (`packages/AI/Clustering/services/emeans/app.py`) running Meta FAIR's official Faiss e-means implementation (`faiss.contrib.e_means.NumpyEmeans` on CPU, with optional CUDA GPU acceleration via `faiss.contrib.e_means.Emeans`).

- **URL Configuration & Fail-Closed Fallback**: Reads server-trusted `MJ_EMEANS_SERVICE_URL` / constructor `ServiceUrl` (plus server-side `MJ_EMEANS_API_KEY`, `MJ_EMEANS_ALLOWED_HOSTS`, or constructor `AllowedHosts` / `AllowServiceUrlOverride`). Caller-supplied `ClusterConfig.DriverOptions.ServiceUrl` is only permitted when it matches the server-configured origin, matches a server allowlist host, or constructor `AllowServiceUrlOverride` is enabled. When no server trust boundary is configured, `IsConfigured()` returns `false` (and `Cluster()` rejects caller-supplied URLs with `UNSAFE_SERVICE_URL`), so `ClusteringEngine.ResolveDriver()` falls back cleanly to `'InProcess'`.
- **Chunked Streaming Session Protocol**: `ClusterStream` uploads bounded batches incrementally (`POST /v1/sessions` → `POST /v1/sessions/:id/chunks` → `POST /v1/sessions/:id/finalize`) using little-endian binary Float32 frames (`application/octet-stream` by default) without holding the full vector corpus in Node memory. On error, timeout, or `AbortSignal`, `DELETE /v1/sessions/:id` runs in `finally` alongside server-side idle session TTL eviction.
- **Cosine L2 Normalization & Deterministic Seeding**: When `DistanceMetric === 'cosine'`, outgoing chunks are L2-normalized with `NormalizeBatchL2` before upload, `Seed` is forwarded to the remote solver, and returned centroids are re-normalized with `NormalizeCentroidsL2`.
- **SSRF & Secret Persistence Guards**: Rejects non-HTTP(S) schemes, embedded URL credentials, HTTP redirects (`redirect: 'error'`), link-local/cloud metadata hosts (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`), and un-allowlisted dynamic `ServiceUrl` overrides; prevents forwarding `MJ_EMEANS_API_KEY` to non-allowlisted override hosts; and strips `ApiKey`, `ServiceUrl`, `AllowedHosts`, and `AllowServiceUrlOverride` before `ClusteringEngine.SaveAnalysis()` persists (or `ParsePersistedConfig()` rehydrates) `ClusterConfig` on `MJ: Cluster Analysis`.

---

## 11. Sampled UMAP Projection & Bounded Centroid-Nearest Cluster Naming

At 100K+ vector scale, fitting a full `n`-point UMAP k-NN graph or retaining `n` raw embeddings for cluster naming would exhaust Node heap and stall request threads:

- **Sampled UMAP Projection (`UmapSampleSize`, default `5,000`)**:
  - When `RecordCount <= UmapSampleSize` (default `DEFAULT_UMAP_SAMPLE_SIZE = 5_000`), `ClusteringEngine` projects all `n` vectors through `DimensionalityReducer` and sets `ProjectionSampled = false` and `ProjectionSampleSize = n`.
  - When `RecordCount > UmapSampleSize` (unless `SkipProjection: true`), `ClusteringEngine` draws a deterministic `Seed`-controlled stratified sample (`SelectStratifiedUmapSample`, up to `UmapSampleSize` points) and passes **both the cluster centroids and the sampled points** into `DimensionalityReducer.Reduce`. Synthetic centroid landmarks are stripped before constructing `ClusterResult.Points`, while `ClusterMetrics.ProjectionSampled = true`, `ClusterMetrics.ProjectionSampleSize` records the sampled point count, `ClusterMetrics.RecordCount` retains the full corpus count `n`, and `ClusterInfo.MemberCount` preserves exact per-cluster counts across all `n` vectors.
- **Bounded Centroid-Nearest Representative Selection (`RepresentativeSampleSize`, default `12`)**:
  - `BoundedClusterTopMSelector` maintains per-cluster bounded max-heaps of capacity `RepresentativeSampleSize` (`O(k * m)` memory) over `VectorClusterResult.DistancesToCentroid` (or streaming centroid distance computation when `DistancesToCentroid` is omitted).
  - The top-`m` closest-to-centroid members per cluster are passed (closest-first) to `ClusterNamer.NameClusters`, keeping LLM prompt payloads compact (`MAX_SAMPLE_LABEL_CHARS = 160`, batched at `MAX_CLUSTERS_PER_NAMING_PROMPT = 50`) without retaining `n` embeddings in memory.
- **Streaming Auto-K Without Manual `K`**:
  - When `K` is omitted (or `AutoK: true`) on a large corpus routed to a streaming driver with `SupportsAutoK: false` (such as `RemoteEMeans`), `ClusteringEngine` draws a bounded `SeededReservoirSampler` (`SilhouetteSampleSize`, default `2,500`) from `StreamVectors`, resolves `K` via `SuggestK`, and streams the full corpus into `ClusterStream` with the discovered `K`.

---

## Related Guides & Package References

- [Duplicate Management Guide](DUPLICATE_MANAGEMENT_GUIDE.md) — Using similarity groups in duplicate review
- [Taxonomy & Tagging Guide](TAXONOMY_TAGGING_GUIDE.md) — Labeling and organizing discovered clusters
- [`packages/AI/Clustering/README.md`](../packages/AI/Clustering/README.md) — Clustering algorithms and silhouette evaluation
- [`packages/AI/Vectors/Core/README.md`](../packages/AI/Vectors/Core/README.md) — Vector representation and distance primitives
