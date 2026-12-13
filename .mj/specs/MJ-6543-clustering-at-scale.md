# MJ-6543: Clustering at Scale — Pluggable Drivers, Streaming Ingestion, Sampled UMAP & Centroid-Nearest Naming

- **Packages:** `@memberjunction/clustering-engine` (`packages/AI/Clustering`), `@memberjunction/ai-vectors-memory` (`packages/AI/Vectors/Memory`)
- **Primary Docs:** [Clustering Engine README](../../packages/AI/Clustering/README.md) · [Vectors Memory README](../../packages/AI/Vectors/Memory/README.md) · [Faiss E-Means Service README](../../packages/AI/Clustering/services/emeans/README.md) · [Clustering Guide](../../guides/CLUSTERING_GUIDE.md)

## Architecture Overview

The MemberJunction clustering stack separates user-facing algorithm selection (`ClusterConfig.Algorithm`) from execution topology (`BaseClusterAlgorithm` drivers) so small-corpus analyses run in-process with zero external dependencies while 100K+ vector corpora stream through bounded-memory pipelines without exhausting Node heap or stalling request threads.

### 1. Deterministic Seeding, Auto-K & Bounded Silhouette (`@memberjunction/ai-vectors-memory`)

- **Seeded PRNG (`CreateSeededRandom`)**: Pure-TypeScript 32-bit Mulberry32 generator (`src/models/SeededRandom.ts`) rejecting non-finite seeds (`NaN`, `Infinity`, `-Infinity`). Seeds K-Means++ initialization, X-Means splitting, DBSCAN visitation/tie-breaking order, Elbow sweeps, sampled silhouette evaluation, UMAP/PCA projection, reservoir sampling, and stratified UMAP sampling. When K-Means runs without an explicit `Seed`, `ClusteringEngine` generates and persists an unsigned 32-bit integer seed for reproducible reload.
- **Bounded Sampled Silhouette (`ClampSilhouetteSampleSize`)**: `SimpleVectorService.ComputeSilhouetteScore` computes exact pairwise silhouette when `n <= SilhouetteSampleSize` (`DEFAULT_SILHOUETTE_SAMPLE_SIZE = 2_500`, clamped to `[2, 10_000]`), and switches to a deterministic seeded sample with `SilhouetteSampled = true` when `n` exceeds the cap.
- **Automatic K Selection (`SuggestK` & `XMeansCluster`)**: Supports `'silhouette'` (default in `SuggestK`), BIC-guided recursive `'xmeans'` (default when `K` is omitted or `AutoK: true` in `ClusteringEngine.RunPipeline`, with `DEFAULT_XMEANS_MAX_K = 25`, `MAX_XMEANS_MAX_K = 50`, `MIN_XMEANS_CLUSTER_SIZE = 3`), and `'elbow'`.
- **Stage Latency Telemetry**: `ClusteringEngine.RunPipeline` captures `ClusterStageTimingsMs` (`FetchMs`, `ClusterMs`, `SilhouetteMs`, `UmapMs`, `NamingMs`, `TotalMs`) on `ClusterMetrics`.

### 2. Pluggable Algorithm Drivers (`BaseClusterAlgorithm` / `IClusterAlgorithmDriver`)

- **ClassFactory Contract**: `BaseClusterAlgorithm` (`@RequiresSubclass()`) enforces `AbortSignal` cancellation, capability validation, and optional streaming (`SupportsStreaming` + `ClusterStream(vectorStream, config, context)`). Built-in drivers (`InProcessClusterDriver` keyed `'InProcess'` and `RemoteEMeansClusterDriver` keyed `'RemoteEMeans'`) are retained from tree-shaking by `EnsureClusterDriversRegistered()`.
- **Corpus-Size & Explicit Routing (`ClusteringEngine.ResolveDriver`)**:
  1. Explicit `DriverKey` resolves that exact registration and fails loudly if missing or incompatible.
  2. When `DriverKey` is omitted and vector count exceeds `LargeScaleThreshold` (`DEFAULT_LARGE_SCALE_THRESHOLD = 50_000`), selects `LargeScaleDriverKey` (`DEFAULT_LARGE_SCALE_DRIVER_KEY = 'RemoteEMeans'`) or the highest-priority compatible configured large-scale driver.
  3. Otherwise falls back to `'InProcess'`, enforcing optional `MaxInProcessVectors` ceilings.

### 3. Keyset Streaming, L2 Normalization & Remote Faiss E-Means

- **Keyset Streaming (`EntityDocumentVectorSource.StreamVectors` & `CountVectors`)**: `CountVectors` performs a lightweight `ResultType: 'count_only'` query to plan streaming before materializing vectors. `StreamVectors` pages `MJ: Entity Record Documents` via `RunView` (`ResultType: 'simple'`, `OrderBy: 'ID ASC'`, `BypassCache: true`, `SkipTotalRowCount: true`, `AfterKey: CompositeKey.FromID(lastRow.ID)`), bounding page size via `DEFAULT_VECTOR_STREAM_PAGE_SIZE = 2_000` (`MAX_VECTOR_STREAM_PAGE_SIZE = 5_000`) and honoring `MaxVectors` while leaving `FetchVectors` small-n `MaxRecords` defaults unchanged.
- **L2 / Cosine Normalization (`VectorNormalization.ts`)**: `NormalizeVectorL2`, `NormalizeBatchL2`, `NormalizeCentroidsL2`, `CosineSimilarity`, and `SquaredL2Distance` normalize embeddings safely (guarding zero vectors against `NaN` and extreme magnitudes against overflow) so L2 clustering matches cosine ranking.
- **Remote E-Means Driver & Python Service (`RemoteEMeansClusterDriver` & `services/emeans/app.py`)**: Streams chunks over HTTP(S) (`POST /v1/sessions` -> `POST /v1/sessions/:id/chunks` with compact little-endian Float32 frames by default -> `POST /v1/sessions/:id/finalize`, with `DELETE /v1/sessions/:id` cleanup in `finally`). Enforces SSRF scheme/link-local/host-allowlist validation and strips `ApiKey` and embedded URL credentials before `SaveAnalysis` persists `ClusterConfig`.

### 4. Sampled UMAP Projection & Bounded Centroid-Nearest Representative Naming

- **Streaming Auto-K**: When `K` is omitted or `AutoK: true` and the streaming driver reports `SupportsAutoK: false`, `ClusteringEngine` draws a bounded `SeededReservoirSampler` (`SilhouetteSampleSize`) from `StreamVectors`, resolves `K` via `SuggestK`, and streams the full corpus into `ClusterStream` with that `K`.
- **Sampled UMAP Projection (`UmapSampleSize`, default `DEFAULT_UMAP_SAMPLE_SIZE = 5_000`, clamped to `[2, 50_000]`)**:
  - When `RecordCount <= UmapSampleSize`, `DimensionalityReducer` embeds all points (`ProjectionSampled = false`, `ProjectionSampleSize = RecordCount`).
  - When `RecordCount > UmapSampleSize` (unless `SkipProjection: true`), `ClusteringEngine` selects a deterministic stratified sample (`SelectStratifiedUmapSample`) from the bounded stream reservoir (or buffered corpus) and projects **cluster centroids plus sampled points** (`projectWithCentroids`), removing synthetic centroid landmark keys (`__mj_cluster_centroid__:*`) from `ClusterResult.Points`. `ClusterMetrics` records `ProjectionSampled = true` and `ProjectionSampleSize <= UmapSampleSize` while preserving exact full-corpus `RecordCount` and `ClusterInfo.MemberCount` values.
- **Bounded Centroid-Nearest Representative Selection (`RepresentativeSampleSize`, default `DEFAULT_REPRESENTATIVE_SAMPLE_SIZE = 12`, clamped to `[1, 100]`)**:
  - `BoundedClusterTopMSelector` tracks at most `m` closest-to-centroid members per cluster in `O(k * m)` memory using per-cluster max-heaps ordered by ascending centroid distance and deterministic `Key` tie-breaking.
  - Consumes driver `DistancesToCentroid` + `DistanceKeys` when returned, or falls back to bounded streaming centroid distance evaluation (`ComputeVectorCentroidDistance`), resolving `{ Label, Metadata }` for winning representative keys outside the reservoir and passing closest-first samples to `ClusterNamer.NameClusters` (`MAX_SAMPLE_LABEL_CHARS = 160`, batched at `MAX_CLUSTERS_PER_NAMING_PROMPT = 50`).

## Root README Evaluation

- **Root `README.md` Evaluated:** No changes required. The root repository README provides the platform-level summary of vector and AI capabilities and links to `packages/AI/` and developer guides; clustering configuration, streaming drivers, sampled UMAP/silhouette options, and benchmark commands belong in `packages/AI/Clustering/README.md`, `packages/AI/Vectors/Memory/README.md`, and `guides/CLUSTERING_GUIDE.md`.

## Verification Coverage

- **Unit Tests (`packages/AI/Clustering/src/__tests__` & `packages/AI/Vectors/Memory/src/__tests__`)**:
  - `ClusteringEngine.test.ts`, `ClusterNamer.test.ts`, `StreamingSampling.test.ts`, `EntityDocumentVectorSource.test.ts`, `InMemoryVectorSource.test.ts`, `auto-k-and-benchmarks.test.ts`, `seed-persistence.test.ts`, `cluster-driver-contract.test.ts`, `clustering-engine-driver-selection.test.ts`, `streaming-vector-source.test.ts`, `remote-emeans-driver.test.ts`, `seeded-prng-and-silhouette.test.ts`, `auto-k-and-xmeans.test.ts`.
- **100K+ Multi-Domain Integration Verification**:
  - `packages/AI/Clustering/src/__tests__/large-scale-clustering.integration.test.ts` seeds a multi-domain corpus spanning `MJ: Organizations`, `MJ: Contacts`, `MJ: Knowledge Articles`, and `MJ: Products` and executes a 100,000-vector streaming run against an in-process binary Float32 mock e-means HTTP server, asserting bounded Node heap growth, deterministic `Seed` replay, Auto-K execution without specifying `K`, sampled UMAP (`ProjectionSampled = true`), centroid-nearest representative naming, and unchanged small-`n` defaults.
  - `packages/IntegrationTests/checks/large-scale-clustering.{check,test}.mjs` + `packages/IntegrationTests/world/large-scale-clustering-world.mjs` verify dual-DBMS (`sqlserver` and `postgresql`) world fixtures, RLS fail-closed behavior (`CanCreate=false`), and `ClusterAnalysis` / `ClusterAnalysisClusters` persistence.

## Verification Commands

```bash
pnpm --filter @memberjunction/ai-vectors-memory --filter @memberjunction/clustering-engine build
pnpm --filter @memberjunction/ai-vectors-memory --filter @memberjunction/clustering-engine test
node --test packages/IntegrationTests/checks/large-scale-clustering.test.mjs
npm run check:guards
npm run check:changeset
```
