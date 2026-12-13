/**
 * @fileoverview Framework-agnostic clustering engine.
 *
 * Orchestrates the full pipeline: fetch vectors (via an injected
 * {@link IClusterVectorSource}) -> cluster (via {@link SimpleVectorService})
 * -> reduce dimensions (UMAP / PCA via {@link DimensionalityReducer}) ->
 * optionally name clusters with an LLM (via {@link ClusterNamer}) -> return a
 * {@link ClusterResult}. Also persists results to the `MJ: Cluster Analysis`
 * entity and suggests an optimal K via sampled silhouette scoring, BIC-guided
 * X-means, or the elbow method.
 *
 * This engine has NO Angular / DOM coupling and can run on the server or client.
 */

import { Metadata, UserInfo, LogError, IMetadataProvider } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import {
    ClampSilhouetteSampleSize,
    ClusteringRunOptions,
    SimpleVectorService,
    VectorEntry,
    ClusterResult as VectorClusterResult,
} from '@memberjunction/ai-vectors-memory';
import { MJClusterAnalysisEntity, MJClusterAnalysisClusterEntity } from '@memberjunction/core-entities';
import {
    CLUSTER_COLORS,
    ClusterConfig,
    ClusterInfo,
    ClusterInputVector,
    ClusterMetrics,
    ClusterPoint,
    ClusterResult,
    ClusterStageTimingsMs,
    DefaultClusterConfig,
    IClusterVectorSource,
    SuggestKOptions,
    ToPersistedAlgorithm,
    ToVectorMetric,
} from './types';
import { DimensionalityReducer } from './DimensionalityReducer';
import { ClusterNamer } from './ClusterNamer';

/**
 * The serialized shape persisted into `ClusterAnalysis.ProjectedPoints`. A flat
 * array of points so the scatter can be rebuilt without re-running UMAP.
 */
export interface PersistedProjectedPoints {
    Dimensions: 2 | 3;
    Points: ClusterPoint[];
}

/**
 * Framework-agnostic clustering engine. Instantiate directly:
 * `const engine = new ClusteringEngine();`
 */
export class ClusteringEngine {
    private readonly reducer = new DimensionalityReducer();
    private readonly namer = new ClusterNamer();

    /**
     * Run the full clustering pipeline.
     *
     * @param config Clustering configuration.
     * @param vectorSource Adapter that fetches the vectors to cluster.
     * @param contextUser User context (required for server-side LLM naming).
     * @returns A complete {@link ClusterResult}.
     */
    public async RunPipeline(
        config: ClusterConfig,
        vectorSource: IClusterVectorSource,
        contextUser?: UserInfo,
    ): Promise<ClusterResult> {
        const pipelineStart = performance.now();
        const effectiveConfig = this.resolveRunConfig(config);

        const fetchStart = performance.now();
        const vectors = await vectorSource.FetchVectors(effectiveConfig);
        const fetchMs = this.roundMs(performance.now() - fetchStart);

        if (vectors.length === 0) {
            const totalMs = this.roundMs(performance.now() - pipelineStart);
            return this.buildEmptyResult(effectiveConfig, {
                FetchMs: fetchMs,
                ClusterMs: 0,
                SilhouetteMs: 0,
                UmapMs: 0,
                NamingMs: 0,
                TotalMs: totalMs,
            });
        }

        const { VectorResult, ClusterMs, SilhouetteMs } = await this.executeClusterStage(vectors, effectiveConfig);

        const umapStart = performance.now();
        const projected = effectiveConfig.SkipProjection
            ? new Map<string, number[]>()
            : this.project(vectors, effectiveConfig);
        const umapMs = effectiveConfig.SkipProjection ? 0 : this.roundMs(performance.now() - umapStart);

        const result = this.buildResult(vectors, VectorResult, projected, effectiveConfig);

        const namingStart = performance.now();
        if (effectiveConfig.NameClusters) {
            await this.namer.NameClusters(result.Clusters, result.Points, contextUser);
        }
        const namingMs = effectiveConfig.NameClusters ? this.roundMs(performance.now() - namingStart) : 0;
        const totalMs = this.roundMs(performance.now() - pipelineStart);

        result.Metrics.ComputationTimeMs = Math.round(totalMs);
        result.Metrics.StageTimingsMs = {
            FetchMs: fetchMs,
            ClusterMs,
            SilhouetteMs,
            UmapMs: umapMs,
            NamingMs: namingMs,
            TotalMs: totalMs,
        };

        return result;
    }

    /**
     * Suggest an optimal number of clusters (K) for the given vectors using
     * sampled silhouette scoring (default), BIC-guided X-means splitting, or
     * the legacy elbow method.
     *
     * @param vectors Vectors to analyze.
     * @param options Strategy, K bounds, sample size, metric, and seed options.
     * @returns The suggested K, or 1 when there are too few vectors.
     */
    public SuggestK(vectors: ClusterInputVector[], options?: SuggestKOptions): number;
    /**
     * Suggest an optimal number of clusters (K) using positional bounds and optional strategy settings.
     *
     * @param vectors Vectors to analyze.
     * @param minK Minimum K to test (default 2).
     * @param maxK Maximum K to test (default 10, capped at vector count - 1).
     * @param seed Optional deterministic PRNG seed for reproducible K evaluation.
     * @param options Optional strategy, metric, and sample size overrides.
     * @returns The suggested K, or 1 when there are too few vectors.
     */
    public SuggestK(
        vectors: ClusterInputVector[],
        minK?: number,
        maxK?: number,
        seed?: number,
        options?: Omit<SuggestKOptions, 'MinK' | 'MaxK' | 'Seed'>,
    ): number;
    public SuggestK(
        vectors: ClusterInputVector[],
        minKOrOptions?: number | SuggestKOptions,
        maxK: number = 10,
        seed?: number,
        extraOptions?: Omit<SuggestKOptions, 'MinK' | 'MaxK' | 'Seed'>,
    ): number {
        const opts = this.normalizeSuggestKArgs(minKOrOptions, maxK, seed, extraOptions);
        if (opts.Seed !== undefined && !Number.isFinite(opts.Seed)) {
            throw new Error(`SuggestK Seed must be a finite number, got ${opts.Seed}`);
        }
        if (vectors.length <= 2) {
            return 1;
        }
        const svc = this.loadService(vectors);
        return svc.SuggestK({
            Strategy: opts.Strategy ?? 'silhouette',
            MinK: opts.MinK,
            MaxK: opts.MaxK,
            Seed: opts.Seed,
            SampleSize: opts.SampleSize,
            SilhouetteSampleSize: opts.SampleSize,
            Metric: opts.DistanceMetric ? ToVectorMetric(opts.DistanceMetric) : 'euclidean',
            MinClusterSize: opts.MinClusterSize,
        });
    }

    /**
     * Persist a {@link ClusterResult} as a `MJ: Cluster Analysis` row plus child
     * `MJ: Cluster Analysis Clusters` rows.
     *
     * @param result The result to persist.
     * @param config The config the result was produced with.
     * @param owner Display name + ID of the owning user.
     * @param contextUser User context for the save (required server-side).
     * @param provider Per-request metadata provider — REQUIRED on a multi-user server
     *   so the save uses the caller's connection/security context, not the process
     *   global. Falls back to the global only for single-provider callers (e.g. CLI).
     * @returns The saved analysis ID, or null on failure.
     */
    public async SaveAnalysis(
        result: ClusterResult,
        config: ClusterConfig,
        owner: { Name: string; UserID: string },
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<string | null> {
        const md = provider ?? new Metadata();
        const analysis = await md.GetEntityObject<MJClusterAnalysisEntity>('MJ: Cluster Analysis', contextUser);

        this.populateAnalysis(analysis, result, config, owner);

        if (!(await analysis.Save())) {
            LogError(`SaveAnalysis: failed to save Cluster Analysis: ${analysis.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return null;
        }

        const clustersSaved = await this.saveClusters(analysis.ID, result.Clusters, contextUser, provider);
        if (!clustersSaved) {
            LogError('SaveAnalysis: one or more cluster child rows failed to save.');
        }

        return analysis.ID;
    }

    /**
     * Parse a persisted `MJ: Cluster Analysis.Configuration` JSON string into a
     * normalized {@link ClusterConfig}, filling missing fields from
     * {@link DefaultClusterConfig} so pre-seed legacy records load safely.
     *
     * @param configurationJson Raw JSON string from `analysis.Configuration`.
     * @returns Normalized {@link ClusterConfig} retaining `Seed` and `SilhouetteSampleSize` when present.
     */
    public ParsePersistedConfig(configurationJson: string | null | undefined): ClusterConfig {
        const defaults = DefaultClusterConfig();
        if (!configurationJson || configurationJson.trim().length === 0) {
            return defaults;
        }
        const parsed = SafeJSONParse<Partial<ClusterConfig>>(configurationJson);
        if (!parsed || typeof parsed !== 'object') {
            return defaults;
        }
        const merged: ClusterConfig = { ...defaults, ...parsed };
        if (typeof parsed.K === 'number' && Number.isFinite(parsed.K)) {
            merged.K = parsed.K;
        } else if (parsed.AutoK === true || parsed.Strategy !== undefined) {
            delete merged.K;
        }
        if (parsed.AutoK !== undefined) {
            merged.AutoK = Boolean(parsed.AutoK);
        } else {
            delete merged.AutoK;
        }
        if (parsed.Strategy === 'silhouette' || parsed.Strategy === 'xmeans' || parsed.Strategy === 'elbow') {
            merged.Strategy = parsed.Strategy;
        } else {
            delete merged.Strategy;
        }
        if (typeof parsed.MinK === 'number' && Number.isFinite(parsed.MinK)) {
            merged.MinK = parsed.MinK;
        } else {
            delete merged.MinK;
        }
        if (typeof parsed.MaxK === 'number' && Number.isFinite(parsed.MaxK)) {
            merged.MaxK = parsed.MaxK;
        } else {
            delete merged.MaxK;
        }
        if (parsed.Seed !== undefined && Number.isFinite(parsed.Seed)) {
            merged.Seed = parsed.Seed;
        } else {
            delete merged.Seed;
        }
        if (parsed.SilhouetteSampleSize !== undefined && Number.isFinite(parsed.SilhouetteSampleSize)) {
            merged.SilhouetteSampleSize = ClampSilhouetteSampleSize(parsed.SilhouetteSampleSize);
        } else {
            delete merged.SilhouetteSampleSize;
        }
        return merged;
    }

    /**
     * Parse a persisted `MJ: Cluster Analysis.Metrics` JSON string into a
     * normalized {@link ClusterMetrics}, defaulting sampling flags cleanly for
     * legacy records that predate sampled silhouette scoring.
     *
     * @param metricsJson Raw JSON string from `analysis.Metrics`.
     * @returns Normalized {@link ClusterMetrics}.
     */
    public ParsePersistedMetrics(metricsJson: string | null | undefined): ClusterMetrics {
        const parsed = metricsJson ? SafeJSONParse<Partial<ClusterMetrics>>(metricsJson) : null;
        const stageTimings = this.parseStageTimings(parsed?.StageTimingsMs);
        return {
            SilhouetteScore: typeof parsed?.SilhouetteScore === 'number' ? parsed.SilhouetteScore : 0,
            SilhouetteSampled: Boolean(parsed?.SilhouetteSampled ?? false),
            ...(typeof parsed?.SilhouetteSampleSize === 'number' ? { SilhouetteSampleSize: parsed.SilhouetteSampleSize } : {}),
            ...(typeof parsed?.Seed === 'number' && Number.isFinite(parsed.Seed) ? { Seed: parsed.Seed } : {}),
            ClusterCount: typeof parsed?.ClusterCount === 'number' ? parsed.ClusterCount : 0,
            ComputationTimeMs: typeof parsed?.ComputationTimeMs === 'number' ? parsed.ComputationTimeMs : 0,
            ...(stageTimings ? { StageTimingsMs: stageTimings } : {}),
            RecordCount: typeof parsed?.RecordCount === 'number' ? parsed.RecordCount : 0,
            OutlierCount: typeof parsed?.OutlierCount === 'number' ? parsed.OutlierCount : 0,
        };
    }

    /**
     * Load a saved `MJ: Cluster Analysis` record by ID and deserialize its
     * persisted {@link ClusterConfig} (including `Seed` and `SilhouetteSampleSize`).
     *
     * @param analysisID ID of the `MJ: Cluster Analysis` record to load.
     * @param contextUser User context for entity access checks.
     * @param provider Optional per-request metadata provider.
     * @returns The deserialized {@link ClusterConfig}, or `null` if not found / inaccessible.
     */
    public async LoadAnalysisConfig(
        analysisID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ClusterConfig | null> {
        const md = provider ?? Metadata.Provider;
        if (!md) {
            return null;
        }
        const analysis = await md.GetEntityObject<MJClusterAnalysisEntity>('MJ: Cluster Analysis', contextUser);
        const loaded = await analysis.Load(analysisID);
        if (!loaded) {
            return null;
        }
        return this.ParsePersistedConfig(analysis.Configuration);
    }

    /**
     * Reload a saved `MJ: Cluster Analysis` record and re-execute the clustering
     * pipeline with its persisted configuration (retaining `Seed` and `SilhouetteSampleSize`).
     *
     * @param analysisID ID of the saved `MJ: Cluster Analysis` record.
     * @param vectorSource Adapter supplying the vectors to cluster.
     * @param contextUser User context for entity access checks and optional LLM naming.
     * @param provider Optional per-request metadata provider.
     * @returns Fresh {@link ClusterResult}, or `null` when the analysis could not be loaded.
     */
    public async ReloadAndRunAnalysis(
        analysisID: string,
        vectorSource: IClusterVectorSource,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ClusterResult | null> {
        const config = await this.LoadAnalysisConfig(analysisID, contextUser, provider);
        if (!config) {
            return null;
        }
        return this.RunPipeline(config, vectorSource, contextUser);
    }

    // ================================================================
    // Pipeline steps
    // ================================================================

    /** Resolve effective seed and clamped silhouette sample size for a run. */
    private resolveRunConfig(config: ClusterConfig): ClusterConfig {
        if (config.Seed !== undefined && !Number.isFinite(config.Seed)) {
            throw new Error(`ClusterConfig.Seed must be a finite number, got ${config.Seed}`);
        }
        const effectiveSeed = config.Seed !== undefined
            ? config.Seed
            : (config.Algorithm === 'kmeans' ? this.generateUint32Seed() : undefined);

        const resolved: ClusterConfig = {
            ...config,
            ...(effectiveSeed !== undefined ? { Seed: effectiveSeed } : {}),
            ...(config.SilhouetteSampleSize !== undefined
                ? { SilhouetteSampleSize: ClampSilhouetteSampleSize(config.SilhouetteSampleSize) }
                : {}),
        };
        return resolved;
    }

    /** Generate a random unsigned 32-bit integer seed for unseeded K-Means runs. */
    private generateUint32Seed(): number {
        const uint32Range = 0x1_0000_0000;
        return Math.floor(Math.random() * uint32Range) >>> 0;
    }

    /**
     * Run KMeans, X-means auto-K, or DBSCAN over the supplied vectors and capture
     * separate cluster vs silhouette durations.
     */
    private async executeClusterStage(
        vectors: ClusterInputVector[],
        config: ClusterConfig,
    ): Promise<{ VectorResult: VectorClusterResult; ClusterMs: number; SilhouetteMs: number }> {
        const stageStart = performance.now();
        const svc = this.loadService(vectors);
        const metric = ToVectorMetric(config.DistanceMetric);
        const runOptions: ClusteringRunOptions = {
            ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
            ...(config.SilhouetteSampleSize !== undefined ? { SilhouetteSampleSize: config.SilhouetteSampleSize } : {}),
            CollectTimings: true,
        };

        let vectorResult: VectorClusterResult;
        if (config.Algorithm === 'dbscan') {
            vectorResult = await svc.DBSCANClusterAsync(config.Epsilon, config.MinPoints, metric, undefined, runOptions);
        } else if (this.shouldUseAutoK(config)) {
            vectorResult = await this.runAutoKMeans(svc, config, metric, runOptions);
        } else {
            const k = Math.min(Math.max(1, config.K ?? 1), vectors.length);
            vectorResult = await svc.KMeansClusterAsync(k, 100, metric, 0.0001, runOptions);
        }

        const totalStageMs = Math.max(0, performance.now() - stageStart);
        const silhouetteMs = this.roundMs(vectorResult.metadata?.silhouetteDurationMs ?? 0);
        const clusterMs = this.roundMs(Math.max(0, totalStageMs - silhouetteMs));
        return { VectorResult: vectorResult, ClusterMs: clusterMs, SilhouetteMs: silhouetteMs };
    }

    /** Returns true when K-Means should auto-select K (K omitted, AutoK enabled, or Strategy === 'xmeans'). */
    private shouldUseAutoK(config: ClusterConfig): boolean {
        return config.K === undefined || config.AutoK === true || config.Strategy === 'xmeans';
    }

    /** Executes automatic K selection (X-means by default, or silhouette/elbow when specified). */
    private runAutoKMeans(
        svc: SimpleVectorService,
        config: ClusterConfig,
        metric: ReturnType<typeof ToVectorMetric>,
        runOptions: ClusteringRunOptions,
    ): Promise<VectorClusterResult> {
        if (config.Strategy === 'silhouette' || config.Strategy === 'elbow') {
            const k = svc.SuggestK({
                Strategy: config.Strategy,
                MinK: config.MinK,
                MaxK: config.MaxK,
                Seed: config.Seed,
                SampleSize: config.SilhouetteSampleSize,
                SilhouetteSampleSize: config.SilhouetteSampleSize,
                Metric: metric,
            });
            return svc.KMeansClusterAsync(Math.min(Math.max(1, k), svc.Size), 100, metric, 0.0001, runOptions);
        }
        return Promise.resolve(
            svc.XMeansCluster(metric, {
                MinK: config.MinK,
                MaxK: config.MaxK,
                Seed: config.Seed,
                SilhouetteSampleSize: config.SilhouetteSampleSize,
                CollectTimings: true,
            }),
        );
    }

    /** Project the vectors to 2D/3D coordinates. */
    private project(vectors: ClusterInputVector[], config: ClusterConfig): Map<string, number[]> {
        const vectorMap = new Map<string, number[]>();
        for (const v of vectors) {
            vectorMap.set(v.Key, v.Vector);
        }
        return this.reducer.Reduce(vectorMap, config.Dimensions ?? 2, config.Seed);
    }

    /** Load vectors into a fresh SimpleVectorService instance. */
    private loadService(vectors: ClusterInputVector[]): SimpleVectorService {
        const svc = new SimpleVectorService();
        const entries: VectorEntry[] = vectors.map((v) => ({
            key: v.Key,
            vector: v.Vector,
            metadata: v.Metadata ?? {},
        }));
        svc.LoadVectors(entries);
        return svc;
    }

    // ================================================================
    // Result assembly
    // ================================================================

    /** Build a {@link ClusterResult} from raw clustering + projection output. */
    private buildResult(
        vectors: ClusterInputVector[],
        vectorResult: VectorClusterResult,
        projected: Map<string, number[]>,
        config: ClusterConfig,
    ): ClusterResult {
        const keyToCluster = this.buildAssignmentMap(vectorResult);
        const dimensions = config.Dimensions ?? 2;
        const points = vectors.map((v) => this.buildPoint(v, projected, keyToCluster, dimensions));
        const clusters = this.buildClusterInfos(vectorResult);
        const metrics = this.buildMetrics(vectors, vectorResult, clusters, config);

        return { Points: points, Clusters: clusters, Metrics: metrics, Config: config };
    }

    /** Map each vector key to its assigned cluster index (-1 for outliers). */
    private buildAssignmentMap(vectorResult: VectorClusterResult): Map<string, number> {
        const map = new Map<string, number>();
        vectorResult.clusters.forEach((members, clusterId) => {
            for (const key of members) {
                map.set(key, clusterId);
            }
        });
        for (const key of vectorResult.outliers ?? []) {
            map.set(key, -1);
        }
        return map;
    }

    /** Build a single projected point. */
    private buildPoint(
        v: ClusterInputVector,
        projected: Map<string, number[]>,
        keyToCluster: Map<string, number>,
        dimensions: 2 | 3,
    ): ClusterPoint {
        const coord = projected.get(v.Key) ?? [500, 350, 350];
        const point: ClusterPoint = {
            X: coord[0] ?? 500,
            Y: coord[1] ?? 350,
            ClusterIndex: keyToCluster.get(v.Key) ?? -1,
            Label: v.Label ?? v.Key,
            Key: v.Key,
            Metadata: v.Metadata ?? {},
        };
        if (dimensions === 3) {
            point.Z = coord[2] ?? 350;
        }
        return point;
    }

    /** Build cluster summaries (sorted by index). */
    private buildClusterInfos(vectorResult: VectorClusterResult): ClusterInfo[] {
        const clusters: ClusterInfo[] = [];
        vectorResult.clusters.forEach((members, clusterId) => {
            clusters.push({
                Index: clusterId,
                Label: `Cluster ${clusterId + 1}`,
                Color: CLUSTER_COLORS[clusterId % CLUSTER_COLORS.length],
                MemberCount: members.length,
                IsUserEdited: false,
            });
        });
        return clusters.sort((a, b) => a.Index - b.Index);
    }

    /** Build run metrics. */
    private buildMetrics(
        vectors: ClusterInputVector[],
        vectorResult: VectorClusterResult,
        clusters: ClusterInfo[],
        config: ClusterConfig,
    ): ClusterMetrics {
        const metrics: ClusterMetrics = {
            SilhouetteScore: vectorResult.metadata?.silhouetteScore ?? 0,
            SilhouetteSampled: vectorResult.metadata?.silhouetteSampled ?? false,
            SilhouetteSampleSize: vectorResult.metadata?.silhouetteSampleSize ?? vectors.length,
            ClusterCount: clusters.length,
            ComputationTimeMs: 0,
            RecordCount: vectors.length,
            OutlierCount: vectorResult.outliers?.length ?? 0,
        };
        if (config.Seed !== undefined) {
            metrics.Seed = config.Seed;
        }
        return metrics;
    }

    /** Build an empty result when there are no vectors to cluster. */
    private buildEmptyResult(config: ClusterConfig, stageTimings: ClusterStageTimingsMs): ClusterResult {
        return {
            Points: [],
            Clusters: [],
            Metrics: {
                SilhouetteScore: 0,
                SilhouetteSampled: false,
                SilhouetteSampleSize: 0,
                ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
                ClusterCount: 0,
                ComputationTimeMs: Math.round(stageTimings.TotalMs),
                StageTimingsMs: stageTimings,
                RecordCount: 0,
                OutlierCount: 0,
            },
            Config: config,
        };
    }

    // ================================================================
    // Helpers
    // ================================================================

    /** Normalize positional or options-object SuggestK arguments into a single options bag. */
    private normalizeSuggestKArgs(
        minKOrOptions?: number | SuggestKOptions,
        maxK: number = 10,
        seed?: number,
        extraOptions?: Omit<SuggestKOptions, 'MinK' | 'MaxK' | 'Seed'>,
    ): SuggestKOptions {
        if (typeof minKOrOptions === 'object' && minKOrOptions !== null) {
            return minKOrOptions;
        }
        return {
            ...extraOptions,
            MinK: typeof minKOrOptions === 'number' ? minKOrOptions : 2,
            MaxK: maxK,
            Seed: seed,
        };
    }

    /** Parse optional StageTimingsMs from persisted Metrics JSON. */
    private parseStageTimings(
        raw: Partial<ClusterStageTimingsMs> | ClusterStageTimingsMs | null | undefined,
    ): ClusterStageTimingsMs | undefined {
        if (!raw || typeof raw !== 'object') {
            return undefined;
        }
        const values = [
            raw.FetchMs,
            raw.ClusterMs,
            raw.SilhouetteMs,
            raw.UmapMs,
            raw.NamingMs,
            raw.TotalMs,
        ];
        if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
            return undefined;
        }
        return {
            FetchMs: raw.FetchMs!,
            ClusterMs: raw.ClusterMs!,
            SilhouetteMs: raw.SilhouetteMs!,
            UmapMs: raw.UmapMs!,
            NamingMs: raw.NamingMs!,
            TotalMs: raw.TotalMs!,
        };
    }

    /** Round a high-resolution millisecond duration to 3 decimal places (>= 0). */
    private roundMs(ms: number): number {
        return Math.max(0, Math.round(ms * 1000) / 1000);
    }

    // ================================================================
    // Persistence
    // ================================================================

    /** Populate an analysis entity from a result + config. */
    private populateAnalysis(
        analysis: MJClusterAnalysisEntity,
        result: ClusterResult,
        config: ClusterConfig,
        owner: { Name: string; UserID: string },
    ): void {
        const persistedConfig: ClusterConfig = {
            ...config,
            ...(config.K === undefined && config.Algorithm === 'kmeans' ? { AutoK: true } : {}),
            ...(result.Config.Seed !== undefined ? { Seed: result.Config.Seed } : {}),
            ...(result.Config.SilhouetteSampleSize !== undefined
                ? { SilhouetteSampleSize: result.Config.SilhouetteSampleSize }
                : {}),
        };
        analysis.Name = owner.Name;
        analysis.UserID = owner.UserID;
        if (persistedConfig.EntityID) {
            analysis.EntityID = persistedConfig.EntityID;
        }
        analysis.Algorithm = ToPersistedAlgorithm(persistedConfig.Algorithm);
        analysis.Configuration = JSON.stringify(persistedConfig);
        analysis.Metrics = JSON.stringify(result.Metrics);
        analysis.ProjectedPoints = JSON.stringify({
            Dimensions: persistedConfig.Dimensions ?? 2,
            Points: result.Points,
        } satisfies PersistedProjectedPoints);
        analysis.ViewportState = null;
        analysis.Status = 'Complete';
    }

    /** Save the child cluster rows for an analysis. */
    private async saveClusters(
        analysisID: string,
        clusters: ClusterInfo[],
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        const md = provider ?? new Metadata();
        let allOk = true;
        for (const cluster of clusters) {
            const row = await md.GetEntityObject<MJClusterAnalysisClusterEntity>(
                'MJ: Cluster Analysis Clusters',
                contextUser,
            );
            row.ClusterAnalysisID = analysisID;
            row.ClusterIndex = cluster.Index;
            row.Label = cluster.Label;
            row.MemberCount = cluster.MemberCount;
            row.Color = cluster.Color;
            row.IsUserEdited = cluster.IsUserEdited;

            if (!(await row.Save())) {
                LogError(`saveClusters: failed to save cluster ${cluster.Index}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                allOk = false;
            }
        }
        return allOk;
    }
}
