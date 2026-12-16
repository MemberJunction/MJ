/**
 * @fileoverview Framework-agnostic type definitions for the clustering engine.
 *
 * These types mirror (and are the canonical source for) the shapes that were
 * previously defined in the Angular `@memberjunction/ng-clustering` package.
 * They are intentionally pure data interfaces with no Angular / DOM coupling so
 * the engine can run on the server, in a worker, or in the browser.
 */

import { DistanceMetric } from '@memberjunction/ai-vectors-memory';

/** Supported clustering algorithms exposed by the engine. */
export type ClusterAlgorithm = 'kmeans' | 'dbscan';

/** Strategy used for automatic cluster count selection. */
export type ClusterKStrategy = 'silhouette' | 'xmeans' | 'elbow';

/** Options for {@link ClusteringEngine.SuggestK}. */
export interface SuggestKOptions {
    /** Strategy used to pick K (`'silhouette'` default, `'xmeans'`, or `'elbow'`). */
    Strategy?: ClusterKStrategy;
    /** Minimum K to consider (default `2` for silhouette/elbow, `1` for xmeans). */
    MinK?: number;
    /** Maximum K to consider (default `10` for silhouette/elbow, `25` for xmeans). */
    MaxK?: number;
    /** Optional deterministic PRNG seed for reproducible K selection. */
    Seed?: number;
    /** Optional bounded sample size for silhouette evaluation / K selection (clamped to `[2, 10000]`). */
    SampleSize?: number;
    /** Distance metric used during candidate clustering and scoring (default `'euclidean'`). */
    DistanceMetric?: ClusterDistanceMetric;
    /** Minimum members required per child cluster for X-means binary splits (default `3`). */
    MinClusterSize?: number;
}

/**
 * Distance metric accepted by the engine config. This is a subset of the
 * metrics supported by {@link SimpleVectorService}; all values here are valid
 * {@link DistanceMetric} values so they pass straight through.
 */
export type ClusterDistanceMetric = 'cosine' | 'euclidean' | 'dotproduct';

/**
 * A single vector handed to the engine for clustering. Produced by an
 * {@link IClusterVectorSource} adapter.
 */
export interface ClusterInputVector {
    /** Unique key identifying this vector (typically an entity record ID). */
    Key: string;
    /** The raw embedding / feature vector. */
    Vector: number[];
    /** Optional display label for this point (defaults to Key if omitted). */
    Label?: string;
    /** Arbitrary metadata surfaced in tooltips / drilldown. */
    Metadata?: Record<string, unknown>;
}

/**
 * A bounded page/batch of vectors yielded by {@link IClusterVectorSource.StreamVectors}
 * and consumed incrementally by streaming {@link BaseClusterAlgorithm} drivers.
 */
export type VectorChunk = ClusterInputVector[];

/**
 * Driver-specific runtime options passed via {@link ClusterConfig.DriverOptions} or the
 * {@link RemoteEMeansClusterDriver} constructor. Used by {@link RemoteEMeansClusterDriver}
 * and custom registered drivers.
 *
 * Credentials and server-trust-boundary fields (`ApiKey`, `ServiceUrl`, `AllowedHosts`, and
 * `AllowServiceUrlOverride`) are stripped by {@link ClusteringEngine.SaveAnalysis} and
 * {@link ClusteringEngine.ParsePersistedConfig} so persisted `ClusterConfig` rows never
 * control outbound service destinations. `AllowedHosts` and `AllowServiceUrlOverride` are
 * server-side-only constructor/env settings and are ignored when passed in `DriverOptions`.
 */
export interface RemoteEMeansConfig {
    /** Base URL of the external clustering service (server constructor/env trusted; caller overrides fail closed without server opt-in). */
    ServiceUrl?: string;
    /** Optional bearer token or API key for remote service authentication (stripped prior to DB persistence/rehydration). */
    ApiKey?: string;
    /** Optional HTTP header name for API key authentication (defaults to `'Authorization'` with `Bearer` prefix). */
    AuthHeaderName?: string;
    /** Optional per-request HTTP timeout in milliseconds (overridden by `ClusterDriverContext.TimeoutMs`). */
    TimeoutMs?: number;
    /** Number of vectors uploaded per HTTP streaming chunk (defaults to `2_000`). */
    BatchSize?: number;
    /** Maximum transient retry attempts on 5xx, 429, or network failures for setup/chunks (defaults to `2`; `/finalize` is never retried). */
    MaxRetries?: number;
    /** Training epoch budget (`nepochs`) forwarded to the remote e-means solver (defaults to `5`). */
    Epochs?: number;
    /** Remote Faiss e-means batch law (`'auto' | 'quality' | 'throughput'`, defaults to `'auto'`). */
    BatchLaw?: 'auto' | 'quality' | 'throughput';
    /** Encode uploaded vector chunks as compact little-endian Float32 frames (`application/octet-stream`, defaults to `true`). */
    BinaryUpload?: boolean;
    /** Server-side-only constructor opt-in allowing `ClusterConfig.DriverOptions.ServiceUrl` outside the configured server origin (ignored in `DriverOptions` and never persisted). */
    AllowServiceUrlOverride?: boolean;
    /** Server-side-only constructor allowlist of permitted hostnames (or `host:port` entries) for dynamic `ServiceUrl` validation (ignored in `DriverOptions` and never persisted). */
    AllowedHosts?: string[];
}

/**
 * Full configuration for a clustering run. Self-describing snapshot that can be
 * persisted to `MJ: Cluster Analysis.Configuration` and used to re-run.
 */
export interface ClusterConfig {
    /** Entity name whose records are being clustered (drives drilldown / view qualification). */
    EntityName?: string;
    /** Entity ID — persisted to the top-level `EntityID` column when available. Null for multi-entity analyses. */
    EntityID?: string;
    /** Specific Entity Document ID supplying the vectors. Blank => source adapter chooses. */
    EntityDocumentID?: string;
    /**
     * Multi-entity clustering: one or more Entity Document IDs whose vectors are
     * merged into a single analysis. When supplied (length >= 1) this takes
     * precedence over {@link EntityDocumentID}. All selected documents MUST share
     * the same embedding model + vector dimensionality — the source adapter
     * hard-blocks incompatible combinations rather than produce a meaningless layout.
     */
    EntityDocumentIDs?: string[];
    /**
     * How points are colored in the renderer: by their assigned cluster (default)
     * or by their source entity (useful for multi-entity analyses). Persisted so a
     * reloaded analysis restores the chosen legend mode.
     */
    ColorBy?: 'cluster' | 'entity';
    /** Clustering algorithm to use. */
    Algorithm: ClusterAlgorithm;
    /** Number of clusters for K-Means (omit or set `AutoK: true` for automatic selection; ignored for DBSCAN). */
    K?: number;
    /** When true (or when `K` is omitted / `Strategy === 'xmeans'`), automatically determines K using BIC-guided X-means or `Strategy`. */
    AutoK?: boolean;
    /** Strategy for automatic K selection when `K` is omitted or `AutoK` is enabled (`'xmeans'` default for RunPipeline, or `'silhouette'` / `'elbow'`). */
    Strategy?: ClusterKStrategy;
    /** Optional lower bound on cluster count when `AutoK` is enabled. */
    MinK?: number;
    /** Optional upper bound on cluster count when `AutoK` is enabled. */
    MaxK?: number;
    /** Epsilon neighbourhood radius for DBSCAN (ignored for K-Means). */
    Epsilon: number;
    /** Minimum points to form a dense region in DBSCAN (ignored for K-Means). */
    MinPoints: number;
    /** Distance metric used when comparing vectors. */
    DistanceMetric: ClusterDistanceMetric;
    /**
     * Maximum number of records to fetch in a single buffered {@link IClusterVectorSource.FetchVectors}
     * call (defaults to `500` in {@link DefaultClusterConfig}). Ignored by {@link IClusterVectorSource.StreamVectors};
     * use {@link MaxVectors} to bound streaming corpora.
     */
    MaxRecords: number;
    /**
     * Optional total vector ceiling honored by {@link IClusterVectorSource.StreamVectors} when
     * streaming large corpora. When omitted, streaming yields all matching vectors across keyset pages.
     */
    MaxVectors?: number;
    /** Optional SQL-style filter applied by the vector source. */
    Filter: string;
    /** When true, the engine runs the optional LLM cluster-naming step. */
    NameClusters?: boolean;
    /** Number of dimensions for the projected layout (2 or 3). Defaults to 2. */
    Dimensions?: 2 | 3;
    /** When true, skips 2D/3D dimensionality reduction (useful for server-only clustering without scatter plots). */
    SkipProjection?: boolean;
    /**
     * Maximum number of data points sampled (alongside cluster centroids) when running UMAP
     * dimensionality reduction. Defaults to {@link DEFAULT_UMAP_SAMPLE_SIZE} (`5,000`). When corpus size
     * exceeds this limit, UMAP embeds centroids plus a deterministic seeded sample and sets
     * `ClusterMetrics.ProjectionSampled = true`.
     */
    UmapSampleSize?: number;
    /**
     * Number of centroid-nearest representative members retained per cluster for LLM cluster naming.
     * Defaults to {@link DEFAULT_REPRESENTATIVE_SAMPLE_SIZE} (`12`).
     */
    RepresentativeSampleSize?: number;
    /** Optional deterministic PRNG seed for reproducible k-means++, DBSCAN tie-breaking, projection, and sampled silhouette scoring. */
    Seed?: number;
    /** Optional sample size cap for silhouette evaluation (clamped to `[2, 10000]`; defaults to `2500`). */
    SilhouetteSampleSize?: number;
    /**
     * Explicit {@link BaseClusterAlgorithm} ClassFactory registration key (e.g., `'InProcess'`,
     * `'RemoteEMeans'`, or a custom registered driver key). When specified, {@link ClusteringEngine}
     * resolves this exact driver regardless of corpus size and throws if unregistered or incompatible.
     */
    DriverKey?: string;
    /**
     * Vector count threshold above which {@link ClusteringEngine} automatically routes to a registered
     * large-scale {@link BaseClusterAlgorithm} driver when {@link DriverKey} is omitted.
     * Defaults to {@link DEFAULT_LARGE_SCALE_THRESHOLD} (`50_000`).
     */
    LargeScaleThreshold?: number;
    /**
     * Preferred {@link BaseClusterAlgorithm} ClassFactory key checked first during automatic
     * large-scale routing when vector count exceeds {@link LargeScaleThreshold} and {@link DriverKey}
     * is omitted. Defaults to {@link DEFAULT_LARGE_SCALE_DRIVER_KEY} (`'RemoteEMeans'`).
     */
    LargeScaleDriverKey?: string;
    /**
     * Optional safety ceiling on vector count for `'in-process'` execution. When set and no
     * compatible large-scale driver is selected, runs exceeding this ceiling fail fast instead of
     * risking in-process memory exhaustion.
     */
    MaxInProcessVectors?: number;
    /**
     * Optional driver-specific runtime configuration (such as remote service URL, chunk batch size,
     * request timeout, and ephemeral API credentials redacted prior to persistence).
     */
    DriverOptions?: RemoteEMeansConfig;
}

/**
 * A single projected point ready for rendering, after dimensionality reduction.
 */
export interface ClusterPoint {
    /** X coordinate in projected space. */
    X: number;
    /** Y coordinate in projected space. */
    Y: number;
    /** Z coordinate in projected space (only present when Dimensions === 3). */
    Z?: number;
    /** Cluster assignment index (`-1` for outliers / noise). */
    ClusterIndex: number;
    /** Display label for this point. */
    Label: string;
    /** Original vector key (entity record ID). */
    Key: string;
    /** Arbitrary metadata surfaced in tooltips / drilldown. */
    Metadata: Record<string, unknown>;
}

/** Summary information about a single discovered cluster. */
export interface ClusterInfo {
    /** Zero-based cluster index, matching `ClusterPoint.ClusterIndex`. */
    Index: number;
    /** Human-readable label (LLM-generated or default). */
    Label: string;
    /** Display color as a CSS hex string. */
    Color: string;
    /** Number of member points in this cluster. */
    MemberCount: number;
    /** Whether the label was edited by a user (always false on a fresh run). */
    IsUserEdited: boolean;
}

/** Per-stage latency telemetry (in milliseconds) recorded during {@link ClusteringEngine.RunPipeline}. */
export interface ClusterStageTimingsMs {
    /** Time spent fetching vectors from {@link IClusterVectorSource} (ms). */
    FetchMs: number;
    /** Time spent running the clustering algorithm excluding silhouette evaluation (ms). */
    ClusterMs: number;
    /** Time spent computing the silhouette score (ms). */
    SilhouetteMs: number;
    /** Time spent in 2D/3D dimensionality reduction (`0` when `SkipProjection` is true) (ms). */
    UmapMs: number;
    /** Time spent in optional LLM cluster naming (`0` when `NameClusters` is falsy) (ms). */
    NamingMs: number;
    /** Total end-to-end `RunPipeline` wall-clock time (ms). */
    TotalMs: number;
}

/** Quality + performance metrics for a clustering run. */
export interface ClusterMetrics {
    /** Silhouette score ranging from -1 (poor) to 1 (excellent). */
    SilhouetteScore: number;
    /** True when silhouette evaluation was performed on a bounded random sample because point count exceeded the sample cap. */
    SilhouetteSampled?: boolean;
    /** Number of points evaluated when computing the silhouette score (or sample cap applied when sampled). */
    SilhouetteSampleSize?: number;
    /** Seed used for deterministic clustering and sampled silhouette evaluation (when applicable). */
    Seed?: number;
    /** Total number of clusters discovered. */
    ClusterCount: number;
    /** Wall-clock computation time in milliseconds. */
    ComputationTimeMs: number;
    /** Per-stage latency breakdown in milliseconds across fetch, cluster, silhouette, UMAP, naming, and total run time. */
    StageTimingsMs?: ClusterStageTimingsMs;
    /** Total records that were processed. */
    RecordCount: number;
    /** Number of outlier points (DBSCAN only; 0 for K-Means). */
    OutlierCount: number;
    /** ClassFactory key of the {@link BaseClusterAlgorithm} driver that executed the clustering stage. */
    DriverKey?: string;
    /** True when UMAP projection operated on cluster centroids plus a seeded point sample because record count exceeded `UmapSampleSize`. */
    ProjectionSampled?: boolean;
    /** Number of data points included in the UMAP projection sample (or `RecordCount` when unsampled, `0` when `SkipProjection` is true). */
    ProjectionSampleSize?: number;
}

/** Complete result of a clustering pipeline run. */
export interface ClusterResult {
    /** Projected points ready for rendering. */
    Points: ClusterPoint[];
    /** Cluster summaries with colors and counts. */
    Clusters: ClusterInfo[];
    /** Performance and quality metrics. */
    Metrics: ClusterMetrics;
    /** The config that produced this result. */
    Config: ClusterConfig;
}

/**
 * Transport-agnostic seam for fetching the vectors to cluster. Concrete
 * implementations (server-side from Entity Document Runs, client-side via
 * GraphQL, in-memory test fixtures, etc.) implement this so the engine stays
 * decoupled from how vectors are sourced.
 */
export interface IClusterVectorSource {
    /**
     * Fetch the vectors to be clustered based on the supplied configuration.
     * @param config The clustering configuration (entity, document, filter, max records).
     * @returns A promise resolving to the vectors to cluster.
     */
    FetchVectors(config: ClusterConfig): Promise<ClusterInputVector[]>;

    /**
     * Optional keyset-paginated async stream yielding bounded {@link VectorChunk} batches
     * so streaming clustering drivers can process corpora exceeding the single-query
     * `FetchVectors` ceiling without buffering every vector in memory.
     *
     * @param config The clustering configuration (entity, document, filter, optional `MaxVectors`).
     * @param pageSize Optional page size per underlying fetch (implementation-bounded).
     * @returns An `AsyncIterable` yielding non-empty {@link VectorChunk} pages in deterministic key order.
     */
    StreamVectors?(config: ClusterConfig, pageSize?: number): AsyncIterable<VectorChunk>;

    /**
     * Optional lightweight count query returning the total number of matching vectors
     * without materializing embeddings in Node memory, allowing {@link ClusteringEngine}
     * to select threshold-based streaming execution before loading any vectors.
     *
     * @param config The clustering configuration (entity, document(s), filter, optional `MaxVectors`).
     * @returns Total matching vector count.
     */
    CountVectors?(config: ClusterConfig): Promise<number>;
}

/** Default vector count threshold above which {@link ClusteringEngine} auto-routes to a registered large-scale driver. */
export const DEFAULT_LARGE_SCALE_THRESHOLD = 50_000; // Matches InProcessClusterDriver.Capabilities.MaxRecommendedVectors advisory limit

/** Default preferred ClassFactory driver key checked first when corpus size exceeds {@link DEFAULT_LARGE_SCALE_THRESHOLD}. */
export const DEFAULT_LARGE_SCALE_DRIVER_KEY = 'RemoteEMeans';

/** Default maximum number of data points passed to UMAP (alongside cluster centroids) before switching to sampled projection. */
export const DEFAULT_UMAP_SAMPLE_SIZE = 5_000; // Tuning: caps JS UMAP k-NN graph memory and latency while preserving visual topology at 100K+ scale

/** Minimum configurable UMAP sample size when sampled projection is enabled. */
export const MIN_UMAP_SAMPLE_SIZE = 2; // Tuning: at least 2 points are required for meaningful 2D/3D dimensionality reduction

/** Maximum configurable UMAP sample size to protect Node memory and request latency. */
export const MAX_UMAP_SAMPLE_SIZE = 50_000; // ResourceGuard: upper ceiling on UMAP point graph construction in Node

/** Default number of centroid-nearest representative members retained per cluster for LLM cluster naming. */
export const DEFAULT_REPRESENTATIVE_SAMPLE_SIZE = 12; // Tuning: concise representative sample per cluster keeping LLM naming prompts compact

/** Maximum number of centroid-nearest representative members retained per cluster for LLM cluster naming. */
export const MAX_REPRESENTATIVE_SAMPLE_SIZE = 100; // ResourceGuard: upper bound on per-cluster representatives forwarded to LLM naming

/**
 * Clamp a caller-supplied `UmapSampleSize` to `[MIN_UMAP_SAMPLE_SIZE, MAX_UMAP_SAMPLE_SIZE]`,
 * falling back to {@link DEFAULT_UMAP_SAMPLE_SIZE} (`5,000`) when omitted.
 */
export function ClampUmapSampleSize(sampleSize?: number): number {
    if (sampleSize === undefined || !Number.isFinite(sampleSize)) {
        return DEFAULT_UMAP_SAMPLE_SIZE;
    }
    return Math.min(MAX_UMAP_SAMPLE_SIZE, Math.max(MIN_UMAP_SAMPLE_SIZE, Math.trunc(sampleSize)));
}

/**
 * Clamp a caller-supplied `RepresentativeSampleSize` to `[1, MAX_REPRESENTATIVE_SAMPLE_SIZE]`,
 * falling back to {@link DEFAULT_REPRESENTATIVE_SAMPLE_SIZE} (`12`) when omitted.
 */
export function ClampRepresentativeSampleSize(sampleSize?: number): number {
    if (sampleSize === undefined || !Number.isFinite(sampleSize)) {
        return DEFAULT_REPRESENTATIVE_SAMPLE_SIZE;
    }
    return Math.min(MAX_REPRESENTATIVE_SAMPLE_SIZE, Math.max(1, Math.trunc(sampleSize)));
}

/** Default cluster color palette — 10 distinct, accessible colors. */
export const CLUSTER_COLORS: string[] = [
    '#5b8def', // blue
    '#34d399', // emerald
    '#fbbf24', // amber
    '#f472b6', // pink
    '#a78bfa', // violet
    '#fb923c', // orange
    '#22d3ee', // cyan
    '#f87171', // red
    '#4ade80', // green
    '#e879f9', // fuchsia
];

/** Maps the engine's lowercase {@link ClusterDistanceMetric} to a {@link DistanceMetric}. */
export function ToVectorMetric(metric: ClusterDistanceMetric): DistanceMetric {
    return metric;
}

/** @deprecated Use {@link ToVectorMetric}. */
export function toVectorMetric(metric: ClusterDistanceMetric): DistanceMetric {
    return ToVectorMetric(metric);
}

/** Maps the engine's lowercase {@link ClusterAlgorithm} to the persisted Algorithm enum value. */
export function ToPersistedAlgorithm(algorithm: ClusterAlgorithm): 'KMeans' | 'DBSCAN' {
    return algorithm === 'dbscan' ? 'DBSCAN' : 'KMeans';
}

/** @deprecated Use {@link ToPersistedAlgorithm}. */
export function toPersistedAlgorithm(algorithm: ClusterAlgorithm): 'KMeans' | 'DBSCAN' {
    return ToPersistedAlgorithm(algorithm);
}

/** Create a {@link ClusterConfig} populated with sensible defaults. */
export function DefaultClusterConfig(): ClusterConfig {
    return {
        EntityName: '',
        EntityID: '',
        EntityDocumentID: '',
        EntityDocumentIDs: [],
        ColorBy: 'cluster',
        Algorithm: 'kmeans',
        K: 4,
        Epsilon: 0.3,
        MinPoints: 3,
        DistanceMetric: 'cosine',
        MaxRecords: 500,
        Filter: '',
        NameClusters: false,
        Dimensions: 2,
    };
}
