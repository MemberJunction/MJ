/**
 * @fileoverview Framework-agnostic clustering engine.
 *
 * Orchestrates the full pipeline: fetch vectors (via an injected
 * {@link IClusterVectorSource}) -> resolve & execute a {@link BaseClusterAlgorithm}
 * driver via `MJGlobal.Instance.ClassFactory` -> reduce dimensions (UMAP / PCA via
 * {@link DimensionalityReducer}) -> optionally name clusters with an LLM (via
 * {@link ClusterNamer}) -> return a {@link ClusterResult}. Also persists results
 * to the `MJ: Cluster Analysis` entity and suggests an optimal K via sampled
 * silhouette scoring, BIC-guided X-means, or the elbow method.
 *
 * This engine has NO Angular / DOM coupling and can run on the server or client.
 */

import { Metadata, UserInfo, LogError, IMetadataProvider } from '@memberjunction/core';
import { ClassRegistration, MJGlobal, SafeJSONParse } from '@memberjunction/global';
import {
    ClampSilhouetteSampleSize,
    SimpleVectorService,
    VectorEntry,
} from '@memberjunction/ai-vectors-memory';
import { MJClusterAnalysisEntity, MJClusterAnalysisClusterEntity } from '@memberjunction/core-entities';
import {
    CLUSTER_COLORS,
    ClampRepresentativeSampleSize,
    ClampUmapSampleSize,
    ClusterConfig,
    ClusterInfo,
    ClusterInputVector,
    ClusterMetrics,
    ClusterPoint,
    ClusterResult,
    ClusterStageTimingsMs,
    DEFAULT_LARGE_SCALE_DRIVER_KEY,
    DEFAULT_LARGE_SCALE_THRESHOLD,
    DefaultClusterConfig,
    IClusterVectorSource,
    RemoteEMeansConfig,
    SuggestKOptions,
    ToPersistedAlgorithm,
    ToVectorMetric,
    VectorChunk,
} from './types';
import {
    DEFAULT_VECTOR_STREAM_PAGE_SIZE,
    MAX_VECTOR_STREAM_PAGE_SIZE,
} from './adapters/EntityDocumentVectorSource';
import {
    BaseClusterAlgorithm,
    ClusterDriverContext,
    VectorClusterResult,
} from './drivers/BaseClusterAlgorithm';
import {
    IN_PROCESS_CLUSTER_DRIVER_KEY,
    LoadInProcessClusterDriver,
} from './drivers/InProcessClusterDriver';
import { LoadRemoteEMeansClusterDriver } from './drivers/RemoteEMeansClusterDriver';
import { DimensionalityReducer } from './DimensionalityReducer';
import { ClusterNamer } from './ClusterNamer';
import {
    BoundedClusterTopMSelector,
    ComputeVectorCentroidDistance,
    RepresentativeCandidate,
    SeededReservoirSampler,
    SelectStratifiedUmapSample,
} from './utils/StreamingSampling';
import { NormalizeVectorL2 } from './utils/VectorNormalization';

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
     * Run the full clustering pipeline (`vectorSource -> driver.Cluster -> UMAP/PCA project -> LLM name -> result`).
     *
     * @param config Clustering configuration (`Algorithm` stays the user-facing choice while driver selection uses `DriverKey` / `LargeScaleThreshold`).
     * @param vectorSource Adapter that fetches the vectors to cluster.
     * @param contextUser User context (required for server-side LLM naming and security-scoped drivers).
     * @param driverContext Optional driver execution context (cancellation, timeout/budget, progress callback, provider).
     * @returns A complete {@link ClusterResult}.
     */
    public async RunPipeline(
        config: ClusterConfig,
        vectorSource: IClusterVectorSource,
        contextUser?: UserInfo,
        driverContext?: ClusterDriverContext,
    ): Promise<ClusterResult> {
        const pipelineStart = performance.now();
        const effectiveConfig = this.resolveRunConfig(config);

        const streamingPlan = await this.planStreamingExecution(effectiveConfig, vectorSource);
        if (streamingPlan?.Empty) {
            const totalMs = this.roundMs(performance.now() - pipelineStart);
            return this.buildEmptyResult(effectiveConfig, {
                FetchMs: streamingPlan.PreCountMs,
                ClusterMs: 0,
                SilhouetteMs: 0,
                UmapMs: 0,
                NamingMs: 0,
                TotalMs: totalMs,
            });
        }
        if (streamingPlan?.Driver) {
            return this.runStreamingPipeline(
                effectiveConfig,
                vectorSource,
                streamingPlan.Driver,
                streamingPlan.NeedsSampledAutoK,
                streamingPlan.PreCountMs,
                pipelineStart,
                contextUser,
                driverContext,
            );
        }

        return this.runBufferedPipeline(effectiveConfig, vectorSource, pipelineStart, contextUser, driverContext);
    }

    /**
     * Resolve the {@link BaseClusterAlgorithm} driver to execute for the given
     * configuration and corpus size via `MJGlobal.Instance.ClassFactory`.
     *
     * Resolution rules:
     * 1. Explicit `config.DriverKey` resolves that exact registration and throws if missing or incompatible.
     * 2. When `vectorCount > (config.LargeScaleThreshold ?? DEFAULT_LARGE_SCALE_THRESHOLD)`, selects the
     *    preferred large-scale driver (`config.LargeScaleDriverKey ?? DEFAULT_LARGE_SCALE_DRIVER_KEY`) if
     *    registered and compatible, or the highest-priority compatible registered large-scale driver.
     * 3. Otherwise falls back to `'InProcess'` ({@link InProcessClusterDriver}), enforcing `MaxInProcessVectors`
     *    if configured.
     *
     * @param config Clustering configuration.
     * @param vectorCount Number of vectors fetched for clustering.
     * @returns Resolved {@link BaseClusterAlgorithm} driver instance.
     */
    public ResolveDriver(config: ClusterConfig, vectorCount: number): BaseClusterAlgorithm {
        LoadInProcessClusterDriver();
        LoadRemoteEMeansClusterDriver();
        this.validateDriverResolutionInputs(config, vectorCount);

        const explicitKey = config.DriverKey?.trim();
        if (explicitKey && explicitKey.length > 0) {
            return this.resolveExplicitDriver(explicitKey, config, vectorCount);
        }

        const threshold = config.LargeScaleThreshold ?? DEFAULT_LARGE_SCALE_THRESHOLD;
        if (vectorCount > threshold) {
            const largeScaleDriver = this.resolveLargeScaleDriver(config, threshold, vectorCount);
            if (largeScaleDriver) {
                return largeScaleDriver;
            }
        }

        return this.resolveInProcessFallbackDriver(config, vectorCount);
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
        if (typeof parsed.UmapSampleSize === 'number' && Number.isFinite(parsed.UmapSampleSize) && parsed.UmapSampleSize >= 1) {
            merged.UmapSampleSize = ClampUmapSampleSize(parsed.UmapSampleSize);
        } else {
            delete merged.UmapSampleSize;
        }
        if (
            typeof parsed.RepresentativeSampleSize === 'number' &&
            Number.isFinite(parsed.RepresentativeSampleSize) &&
            parsed.RepresentativeSampleSize >= 1
        ) {
            merged.RepresentativeSampleSize = ClampRepresentativeSampleSize(parsed.RepresentativeSampleSize);
        } else {
            delete merged.RepresentativeSampleSize;
        }
        if (typeof parsed.DriverKey === 'string' && parsed.DriverKey.trim().length > 0) {
            merged.DriverKey = parsed.DriverKey.trim();
        } else {
            delete merged.DriverKey;
        }
        if (typeof parsed.LargeScaleDriverKey === 'string' && parsed.LargeScaleDriverKey.trim().length > 0) {
            merged.LargeScaleDriverKey = parsed.LargeScaleDriverKey.trim();
        } else {
            delete merged.LargeScaleDriverKey;
        }
        if (
            typeof parsed.LargeScaleThreshold === 'number' &&
            Number.isFinite(parsed.LargeScaleThreshold) &&
            parsed.LargeScaleThreshold >= 0
        ) {
            merged.LargeScaleThreshold = parsed.LargeScaleThreshold;
        } else {
            delete merged.LargeScaleThreshold;
        }
        if (
            typeof parsed.MaxInProcessVectors === 'number' &&
            Number.isFinite(parsed.MaxInProcessVectors) &&
            parsed.MaxInProcessVectors > 0
        ) {
            merged.MaxInProcessVectors = parsed.MaxInProcessVectors;
        } else {
            delete merged.MaxInProcessVectors;
        }
        if (
            typeof parsed.MaxVectors === 'number' &&
            Number.isFinite(parsed.MaxVectors) &&
            parsed.MaxVectors >= 0
        ) {
            merged.MaxVectors = parsed.MaxVectors;
        } else {
            delete merged.MaxVectors;
        }
        const sanitizedDriverOpts = this.sanitizeDriverOptions(parsed.DriverOptions);
        if (sanitizedDriverOpts) {
            merged.DriverOptions = sanitizedDriverOpts;
        } else {
            delete merged.DriverOptions;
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
            ProjectionSampled: Boolean(parsed?.ProjectionSampled ?? false),
            ...(typeof parsed?.ProjectionSampleSize === 'number' && Number.isFinite(parsed.ProjectionSampleSize)
                ? { ProjectionSampleSize: parsed.ProjectionSampleSize }
                : {}),
            ...(typeof parsed?.DriverKey === 'string' && parsed.DriverKey.trim().length > 0
                ? { DriverKey: parsed.DriverKey.trim() }
                : {}),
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
        return this.RunPipeline(config, vectorSource, contextUser, provider ? { Provider: provider, ContextUser: contextUser } : undefined);
    }

    // ================================================================
    // Pipeline steps
    // ================================================================

    /** Resolve effective seed and clamped sample sizes for a run. */
    private resolveRunConfig(config: ClusterConfig): ClusterConfig {
        if (config.Seed !== undefined && !Number.isFinite(config.Seed)) {
            throw new Error(`ClusterConfig.Seed must be a finite number, got ${config.Seed}`);
        }
        if (config.UmapSampleSize !== undefined && (!Number.isFinite(config.UmapSampleSize) || config.UmapSampleSize < 1)) {
            throw new Error(`ClusterConfig.UmapSampleSize must be a positive finite number, got ${config.UmapSampleSize}`);
        }
        if (
            config.RepresentativeSampleSize !== undefined &&
            (!Number.isFinite(config.RepresentativeSampleSize) || config.RepresentativeSampleSize < 1)
        ) {
            throw new Error(
                `ClusterConfig.RepresentativeSampleSize must be a positive finite number, got ${config.RepresentativeSampleSize}`,
            );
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
            ...(config.UmapSampleSize !== undefined
                ? { UmapSampleSize: ClampUmapSampleSize(config.UmapSampleSize) }
                : {}),
            ...(config.RepresentativeSampleSize !== undefined
                ? { RepresentativeSampleSize: ClampRepresentativeSampleSize(config.RepresentativeSampleSize) }
                : {}),
        };
        return resolved;
    }

    /** Run the classic buffered pipeline (`FetchVectors -> driver.Cluster -> UMAP/PCA -> ClusterNamer`). */
    private async runBufferedPipeline(
        effectiveConfig: ClusterConfig,
        vectorSource: IClusterVectorSource,
        pipelineStart: number,
        contextUser?: UserInfo,
        driverContext?: ClusterDriverContext,
    ): Promise<ClusterResult> {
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

        const { VectorResult, ClusterMs, SilhouetteMs, DriverKey } = await this.executeClusterStage(
            vectors,
            effectiveConfig,
            contextUser,
            driverContext,
        );

        const keyToCluster = this.buildAssignmentMap(VectorResult);
        const umapSampleSize = ClampUmapSampleSize(effectiveConfig.UmapSampleSize);
        const isProjectionSampled = !effectiveConfig.SkipProjection && vectors.length > umapSampleSize;

        const umapStart = performance.now();
        let projected: Map<string, number[]>;
        let pointsToProject: ClusterInputVector[];
        if (effectiveConfig.SkipProjection) {
            projected = new Map<string, number[]>();
            pointsToProject = vectors;
        } else if (isProjectionSampled) {
            pointsToProject = SelectStratifiedUmapSample(
                vectors,
                (v) => keyToCluster.get(v.Key) ?? -1,
                umapSampleSize,
                effectiveConfig.Seed,
            );
            projected = this.projectWithCentroids(pointsToProject, VectorResult.Centroids, effectiveConfig);
        } else {
            pointsToProject = vectors;
            projected = this.project(vectors, effectiveConfig);
        }
        const umapMs = effectiveConfig.SkipProjection ? 0 : this.roundMs(performance.now() - umapStart);

        const projectionSampleSize = effectiveConfig.SkipProjection ? 0 : pointsToProject.length;
        const result = this.buildResult(
            pointsToProject,
            vectors.length,
            VectorResult,
            projected,
            effectiveConfig,
            DriverKey,
            keyToCluster,
            isProjectionSampled,
            projectionSampleSize,
        );

        const namingStart = performance.now();
        if (effectiveConfig.NameClusters) {
            const repLimit = ClampRepresentativeSampleSize(effectiveConfig.RepresentativeSampleSize);
            const namingPoints = this.selectBufferedRepresentatives(
                vectors,
                VectorResult,
                keyToCluster,
                effectiveConfig,
                repLimit,
                result.Points,
            );
            await this.namer.NameClusters(result.Clusters, namingPoints, contextUser, undefined, repLimit);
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
     * Plan whether `RunPipeline` should execute via incremental streaming (`StreamVectors -> ClusterStream`)
     * rather than buffering the entire corpus in Node memory.
     */
    private async planStreamingExecution(
        config: ClusterConfig,
        vectorSource: IClusterVectorSource,
    ): Promise<{ Driver?: BaseClusterAlgorithm; NeedsSampledAutoK: boolean; PreCountMs: number; Empty: boolean } | null> {
        if (typeof vectorSource.StreamVectors !== 'function') {
            return null;
        }

        LoadInProcessClusterDriver();
        LoadRemoteEMeansClusterDriver();

        const explicitKey = config.DriverKey?.trim();
        if (explicitKey && explicitKey.length > 0) {
            const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, explicitKey);
            if (!reg) {
                return null;
            }
            const driver = this.instantiateRegisteredDriver(reg.Key ?? explicitKey);
            if (!driver.Capabilities.SupportsStreaming || typeof driver.ClusterStream !== 'function') {
                return null;
            }
            this.assertAlgorithmAndMetricCompatible(driver, config);
            const needsAutoK = config.Algorithm === 'kmeans' && this.shouldUseAutoK(config) && !driver.Capabilities.SupportsAutoK;
            return { Driver: driver, NeedsSampledAutoK: needsAutoK, PreCountMs: 0, Empty: false };
        }

        const candidate = this.findConfiguredStreamingLargeScaleDriver(config);
        if (!candidate) {
            return null;
        }

        const threshold = config.LargeScaleThreshold ?? DEFAULT_LARGE_SCALE_THRESHOLD;
        // Respect small explicit/default MaxRecords caps unless the caller opted into a larger
        // corpus via MaxVectors, LargeScaleThreshold, or MaxRecords > threshold (prevents silently
        // ignoring MaxRecords=500 when MJ_EMEANS_SERVICE_URL is configured globally).
        if (
            config.MaxVectors === undefined &&
            config.LargeScaleThreshold === undefined &&
            config.MaxRecords <= threshold
        ) {
            return null;
        }
        let preCountMs = 0;
        let estimatedCount: number | undefined;
        if (typeof vectorSource.CountVectors === 'function') {
            const countStart = performance.now();
            estimatedCount = await vectorSource.CountVectors(config);
            preCountMs = this.roundMs(performance.now() - countStart);
            if (estimatedCount === 0) {
                return { NeedsSampledAutoK: false, PreCountMs: preCountMs, Empty: true };
            }
            if (estimatedCount <= threshold) {
                return null;
            }
        } else if (
            (config.MaxVectors === undefined || config.MaxVectors <= threshold) &&
            config.MaxRecords <= threshold
        ) {
            return null;
        }

        const needsAutoK = config.Algorithm === 'kmeans' && this.shouldUseAutoK(config) && !candidate.Capabilities.SupportsAutoK;
        return { Driver: candidate, NeedsSampledAutoK: needsAutoK, PreCountMs: preCountMs, Empty: false };
    }

    /**
     * Find a configured, streaming-capable large-scale driver (`Capabilities.SupportsStreaming && ClusterStream`)
     * compatible with the requested algorithm and metric.
     */
    private findConfiguredStreamingLargeScaleDriver(config: ClusterConfig): BaseClusterAlgorithm | null {
        const preferredKey = config.LargeScaleDriverKey?.trim() || DEFAULT_LARGE_SCALE_DRIVER_KEY;
        if (preferredKey.toLowerCase() !== IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()) {
            const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, preferredKey);
            if (reg) {
                const driver = this.instantiateRegisteredDriver(reg.Key ?? preferredKey);
                if (
                    driver.IsConfigured(config) &&
                    driver.Capabilities.SupportsStreaming &&
                    typeof driver.ClusterStream === 'function' &&
                    this.isAlgorithmAndMetricCompatible(driver, config)
                ) {
                    return driver;
                }
            }
        }

        const allRegs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseClusterAlgorithm);
        const seenKeys = new Set<string>([IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()]);
        const candidates: Array<{ Driver: BaseClusterAlgorithm; Registration: ClassRegistration }> = [];

        for (const rawReg of allRegs) {
            const normalizedKey = rawReg.Key?.trim().toLowerCase();
            if (!normalizedKey || seenKeys.has(normalizedKey)) {
                continue;
            }
            seenKeys.add(normalizedKey);
            const winningReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, rawReg.Key);
            if (!winningReg) {
                continue;
            }
            const driver = this.instantiateRegisteredDriver(winningReg.Key ?? rawReg.Key!);
            if (
                driver.IsConfigured(config) &&
                driver.Capabilities.SupportsStreaming &&
                typeof driver.ClusterStream === 'function' &&
                this.isAlgorithmAndMetricCompatible(driver, config)
            ) {
                candidates.push({ Driver: driver, Registration: winningReg });
            }
        }

        candidates.sort((a, b) => this.compareLargeScaleCandidates(a, b));
        return candidates.length > 0 ? candidates[0].Driver : null;
    }

    /**
     * Execute the full clustering pipeline in bounded-memory streaming mode:
     * optional sampled Auto-K -> `StreamVectors -> driver.ClusterStream` with bounded reservoir ->
     * sampled silhouette -> centroids + sampled UMAP projection -> top-m centroid-nearest LLM naming.
     */
    private async runStreamingPipeline(
        effectiveConfig: ClusterConfig,
        vectorSource: IClusterVectorSource,
        driver: BaseClusterAlgorithm,
        needsSampledAutoK: boolean,
        preCountMs: number,
        pipelineStart: number,
        contextUser?: UserInfo,
        driverContext?: ClusterDriverContext,
    ): Promise<ClusterResult> {
        const streamPageSize = this.resolveStreamPageSize(effectiveConfig);
        let autoKFetchMs = 0;
        let autoKComputeMs = 0;
        let clusterRunConfig = effectiveConfig;

        if (needsSampledAutoK) {
            const autoKOutcome = await this.resolveAutoKFromStream(effectiveConfig, vectorSource, streamPageSize);
            autoKFetchMs = autoKOutcome.FetchMs;
            autoKComputeMs = autoKOutcome.ComputeMs;
            if (autoKOutcome.ObservedCount === 0) {
                const totalMs = this.roundMs(performance.now() - pipelineStart);
                return this.buildEmptyResult(effectiveConfig, {
                    FetchMs: this.roundMs(preCountMs + autoKFetchMs),
                    ClusterMs: autoKComputeMs,
                    SilhouetteMs: 0,
                    UmapMs: 0,
                    NamingMs: 0,
                    TotalMs: totalMs,
                });
            }
            clusterRunConfig = {
                ...effectiveConfig,
                K: autoKOutcome.K,
                AutoK: false,
            };
        }

        const umapSampleSize = ClampUmapSampleSize(effectiveConfig.UmapSampleSize);
        const silhouetteSampleCap = ClampSilhouetteSampleSize(effectiveConfig.SilhouetteSampleSize);
        const repLimit = ClampRepresentativeSampleSize(effectiveConfig.RepresentativeSampleSize);
        const reservoirCapacity = effectiveConfig.SkipProjection
            ? silhouetteSampleCap
            : Math.max(umapSampleSize, silhouetteSampleCap);
        const reservoir = new SeededReservoirSampler<ClusterInputVector>(reservoirCapacity, effectiveConfig.Seed);

        let streamFetchMs = 0;
        let totalVectorCount = 0;
        let hasDistinctLabels = false;

        async function* instrumentedVectorStream(): AsyncGenerator<VectorChunk, void, undefined> {
            const sourceIterable = vectorSource.StreamVectors!(effectiveConfig, streamPageSize);
            const iterator = sourceIterable[Symbol.asyncIterator]();
            let streamDone = false;
            while (!streamDone) {
                const stepStart = performance.now();
                const next = await iterator.next();
                streamFetchMs += performance.now() - stepStart;
                streamDone = Boolean(next.done);
                if (streamDone) {
                    continue;
                }
                const chunk = next.value;
                if (chunk.length === 0) {
                    continue;
                }
                totalVectorCount += chunk.length;
                for (let i = 0; i < chunk.length; i++) {
                    const item = chunk[i];
                    reservoir.Add(item);
                    if (!hasDistinctLabels && isRichLabelOrMetadata(item)) {
                        hasDistinctLabels = true;
                    }
                }
                yield chunk;
            }
        }

        const context = this.buildDriverContext(contextUser, driverContext);
        const clusterStart = performance.now();
        const vectorResult = await driver.ClusterStream!(instrumentedVectorStream(), clusterRunConfig, context);
        const clusterWallMs = Math.max(0, performance.now() - clusterStart);

        const fetchMs = this.roundMs(preCountMs + autoKFetchMs + streamFetchMs);
        if (totalVectorCount === 0) {
            const totalMs = this.roundMs(performance.now() - pipelineStart);
            return this.buildEmptyResult(effectiveConfig, {
                FetchMs: fetchMs,
                ClusterMs: autoKComputeMs,
                SilhouetteMs: 0,
                UmapMs: 0,
                NamingMs: 0,
                TotalMs: totalMs,
            });
        }

        const keyToCluster = this.buildAssignmentMap(vectorResult);
        const reservoirItems = reservoir.Items();

        let silhouetteMs = this.roundMs(vectorResult.Metadata?.SilhouetteDurationMs ?? 0);
        const clusterMs = this.roundMs(autoKComputeMs + Math.max(0, clusterWallMs - streamFetchMs - silhouetteMs));

        let enrichedVectorResult = vectorResult;
        if (vectorResult.Metadata?.SilhouetteScore === undefined) {
            const silEval = this.computeSampledSilhouetteFromReservoir(
                reservoirItems,
                keyToCluster,
                vectorResult,
                totalVectorCount,
                silhouetteSampleCap,
                effectiveConfig,
            );
            silhouetteMs = silEval.DurationMs;
            enrichedVectorResult = {
                ...vectorResult,
                Metadata: {
                    Metric: vectorResult.Metadata?.Metric ?? ToVectorMetric(effectiveConfig.DistanceMetric),
                    ...vectorResult.Metadata,
                    SilhouetteScore: silEval.Score,
                    SilhouetteSampled: silEval.Sampled,
                    SilhouetteSampleSize: silEval.SampleSize,
                    SilhouetteDurationMs: silEval.DurationMs,
                },
            };
        }

        const isProjectionSampled = !effectiveConfig.SkipProjection && totalVectorCount > umapSampleSize;
        const umapStart = performance.now();
        let projected: Map<string, number[]>;
        let pointsToProject: ClusterInputVector[];
        if (effectiveConfig.SkipProjection) {
            projected = new Map<string, number[]>();
            pointsToProject = [];
        } else if (isProjectionSampled) {
            pointsToProject = SelectStratifiedUmapSample(
                reservoirItems,
                (v) => keyToCluster.get(v.Key) ?? -1,
                umapSampleSize,
                effectiveConfig.Seed,
            );
            projected = this.projectWithCentroids(pointsToProject, enrichedVectorResult.Centroids, effectiveConfig);
        } else {
            pointsToProject = reservoirItems;
            projected = this.project(reservoirItems, effectiveConfig);
        }
        const umapMs = effectiveConfig.SkipProjection ? 0 : this.roundMs(performance.now() - umapStart);

        const projectionSampleSize = effectiveConfig.SkipProjection ? 0 : pointsToProject.length;
        const result = this.buildResult(
            pointsToProject,
            totalVectorCount,
            enrichedVectorResult,
            projected,
            effectiveConfig,
            driver.DriverKey,
            keyToCluster,
            isProjectionSampled,
            projectionSampleSize,
        );

        const namingStart = performance.now();
        if (effectiveConfig.NameClusters) {
            const namingPoints = await this.selectStreamingRepresentatives(
                vectorSource,
                effectiveConfig,
                streamPageSize,
                enrichedVectorResult,
                keyToCluster,
                reservoirItems,
                hasDistinctLabels,
                repLimit,
            );
            await this.namer.NameClusters(result.Clusters, namingPoints, contextUser, undefined, repLimit);
        }
        const namingMs = effectiveConfig.NameClusters ? this.roundMs(performance.now() - namingStart) : 0;
        const totalMs = this.roundMs(performance.now() - pipelineStart);

        result.Metrics.ComputationTimeMs = Math.round(totalMs);
        result.Metrics.StageTimingsMs = {
            FetchMs: fetchMs,
            ClusterMs: clusterMs,
            SilhouetteMs: silhouetteMs,
            UmapMs: umapMs,
            NamingMs: namingMs,
            TotalMs: totalMs,
        };

        return result;
    }

    /** Draw a bounded deterministic reservoir sample from `StreamVectors` and resolve `K` via `SuggestK`. */
    private async resolveAutoKFromStream(
        config: ClusterConfig,
        vectorSource: IClusterVectorSource,
        pageSize: number,
    ): Promise<{ K: number; ObservedCount: number; FetchMs: number; ComputeMs: number }> {
        const sampleCap = ClampSilhouetteSampleSize(config.SilhouetteSampleSize);
        const sampler = new SeededReservoirSampler<ClusterInputVector>(sampleCap, config.Seed);
        let fetchMs = 0;

        const stream = vectorSource.StreamVectors!(config, pageSize);
        const iterator = stream[Symbol.asyncIterator]();
        let streamDone = false;
        while (!streamDone) {
            const stepStart = performance.now();
            const next = await iterator.next();
            fetchMs += performance.now() - stepStart;
            streamDone = Boolean(next.done);
            if (!streamDone) {
                sampler.AddMany(next.value);
            }
        }

        if (sampler.TotalSeen === 0) {
            return { K: 0, ObservedCount: 0, FetchMs: this.roundMs(fetchMs), ComputeMs: 0 };
        }

        const computeStart = performance.now();
        const sample = sampler.Items();
        const resolvedK = this.SuggestK(sample, {
            Strategy: config.Strategy ?? 'xmeans',
            MinK: config.MinK,
            MaxK: config.MaxK,
            Seed: config.Seed,
            SampleSize: sampleCap,
            DistanceMetric: config.DistanceMetric,
        });
        const computeMs = this.roundMs(performance.now() - computeStart);

        return {
            K: Math.max(1, resolvedK),
            ObservedCount: sampler.TotalSeen,
            FetchMs: this.roundMs(fetchMs),
            ComputeMs: computeMs,
        };
    }

    /** Evaluate sampled silhouette score over the bounded reservoir when the streaming driver omits it. */
    private computeSampledSilhouetteFromReservoir(
        reservoirItems: readonly ClusterInputVector[],
        keyToCluster: Map<string, number>,
        vectorResult: VectorClusterResult,
        totalVectorCount: number,
        silhouetteSampleCap: number,
        config: ClusterConfig,
    ): { Score: number; Sampled: boolean; SampleSize: number; DurationMs: number } {
        if (vectorResult.Clusters.size < 2 || reservoirItems.length < 2) {
            return {
                Score: 0,
                Sampled: totalVectorCount > reservoirItems.length,
                SampleSize: Math.min(totalVectorCount, reservoirItems.length),
                DurationMs: 0,
            };
        }

        const start = performance.now();
        const sample = SelectStratifiedUmapSample(
            reservoirItems,
            (v) => keyToCluster.get(v.Key) ?? -1,
            silhouetteSampleCap,
            config.Seed,
        );
        const sampledClusters = new Map<number, string[]>();
        for (const item of sample) {
            const cid = keyToCluster.get(item.Key) ?? -1;
            if (cid < 0) {
                continue;
            }
            const bucket = sampledClusters.get(cid);
            if (bucket) {
                bucket.push(item.Key);
            } else {
                sampledClusters.set(cid, [item.Key]);
            }
        }
        if (sampledClusters.size < 2) {
            return {
                Score: 0,
                Sampled: totalVectorCount > sample.length,
                SampleSize: sample.length,
                DurationMs: this.roundMs(performance.now() - start),
            };
        }

        const svc = this.loadService(sample);
        const scoreRes = svc.ComputeSilhouetteScore(
            { clusters: sampledClusters },
            ToVectorMetric(config.DistanceMetric),
            { Seed: config.Seed, SilhouetteSampleSize: silhouetteSampleCap },
        );
        return {
            Score: scoreRes.Score,
            Sampled: totalVectorCount > sample.length || scoreRes.Sampled,
            SampleSize: sample.length,
            DurationMs: this.roundMs(performance.now() - start),
        };
    }

    /**
     * Select top-`m` centroid-nearest representatives in bounded `O(k * m)` memory
     * for streaming runs without holding all `n` embeddings in Node memory.
     */
    private async selectStreamingRepresentatives(
        vectorSource: IClusterVectorSource,
        config: ClusterConfig,
        pageSize: number,
        vectorResult: VectorClusterResult,
        keyToCluster: Map<string, number>,
        reservoirItems: readonly ClusterInputVector[],
        hasDistinctLabels: boolean,
        repLimit: number,
    ): Promise<ClusterPoint[]> {
        const selector = new BoundedClusterTopMSelector(repLimit);
        const reservoirByKey = new Map<string, ClusterInputVector>();
        for (const item of reservoirItems) {
            reservoirByKey.set(item.Key, item);
        }

        if (vectorResult.DistancesToCentroid && vectorResult.DistanceKeys) {
            const distances = vectorResult.DistancesToCentroid;
            const keys = vectorResult.DistanceKeys;
            const len = Math.min(distances.length, keys.length);
            for (let i = 0; i < len; i++) {
                const key = keys[i];
                const cid = keyToCluster.get(key) ?? -1;
                if (cid < 0) {
                    continue;
                }
                const known = reservoirByKey.get(key);
                selector.Offer({
                    Key: key,
                    Label: known?.Label ?? key,
                    ClusterIndex: cid,
                    Distance: distances[i],
                    Metadata: known?.Metadata ?? {},
                });
            }
        } else if (vectorResult.Centroids && vectorResult.Centroids.size > 0 && typeof vectorSource.StreamVectors === 'function') {
            for await (const chunk of vectorSource.StreamVectors(config, pageSize)) {
                for (let i = 0; i < chunk.length; i++) {
                    const item = chunk[i];
                    const cid = keyToCluster.get(item.Key) ?? -1;
                    if (cid < 0) {
                        continue;
                    }
                    const centroid = vectorResult.Centroids.get(cid);
                    if (!centroid) {
                        continue;
                    }
                    const distance = ComputeVectorCentroidDistance(item.Vector, centroid, config.DistanceMetric);
                    selector.Offer({
                        Key: item.Key,
                        Label: item.Label ?? item.Key,
                        ClusterIndex: cid,
                        Distance: distance,
                        Metadata: item.Metadata ?? {},
                    });
                }
            }
        } else {
            vectorResult.Clusters.forEach((members, clusterId) => {
                const limit = Math.min(repLimit, members.length);
                for (let i = 0; i < limit; i++) {
                    const key = members[i];
                    const known = reservoirByKey.get(key);
                    selector.Offer({
                        Key: key,
                        Label: known?.Label ?? key,
                        ClusterIndex: clusterId,
                        Distance: i,
                        Metadata: known?.Metadata ?? {},
                    });
                }
            });
        }

        const topCandidates = selector.GetAllOrdered();
        if (hasDistinctLabels && topCandidates.length > 0 && typeof vectorSource.StreamVectors === 'function') {
            const missingKeys = new Set<string>();
            for (const c of topCandidates) {
                if (!reservoirByKey.has(c.Key)) {
                    missingKeys.add(c.Key);
                }
            }
            if (missingKeys.size > 0) {
                const resolvedLabels = await this.lookupLabelsFromStream(vectorSource, config, pageSize, missingKeys);
                for (const c of topCandidates) {
                    const found = resolvedLabels.get(c.Key);
                    if (found) {
                        c.Label = found.Label;
                        c.Metadata = found.Metadata;
                    }
                }
            }
        }

        return candidatesToClusterPoints(topCandidates);
    }

    /** Stream once to resolve `{ Label, Metadata }` solely for the `<= k * m` winning representative keys. */
    private async lookupLabelsFromStream(
        vectorSource: IClusterVectorSource,
        config: ClusterConfig,
        pageSize: number,
        missingKeys: Set<string>,
    ): Promise<Map<string, { Label: string; Metadata: ClusterPoint['Metadata'] }>> {
        const resolved = new Map<string, { Label: string; Metadata: ClusterPoint['Metadata'] }>();
        if (missingKeys.size === 0 || typeof vectorSource.StreamVectors !== 'function') {
            return resolved;
        }
        try {
            for await (const chunk of vectorSource.StreamVectors(config, pageSize)) {
                for (let i = 0; i < chunk.length; i++) {
                    const item = chunk[i];
                    if (missingKeys.has(item.Key)) {
                        resolved.set(item.Key, {
                            Label: item.Label ?? item.Key,
                            Metadata: item.Metadata ?? {},
                        });
                        missingKeys.delete(item.Key);
                        if (missingKeys.size === 0) {
                            return resolved;
                        }
                    }
                }
            }
        } catch {
            // Non-reiterable custom stream sources fall back cleanly to Key labels.
        }
        return resolved;
    }

    /**
     * Select top-`m` centroid-nearest representatives in `O(k * m)` extra heap memory for buffered runs,
     * falling back to `projectedPoints` when the algorithm has no centroids (e.g. DBSCAN).
     */
    private selectBufferedRepresentatives(
        vectors: readonly ClusterInputVector[],
        vectorResult: VectorClusterResult,
        keyToCluster: Map<string, number>,
        config: ClusterConfig,
        repLimit: number,
        projectedPoints: ClusterPoint[],
    ): ClusterPoint[] {
        const hasDistances = Boolean(vectorResult.DistancesToCentroid && vectorResult.DistanceKeys);
        const hasCentroids = Boolean(vectorResult.Centroids && vectorResult.Centroids.size > 0);
        if (!hasDistances && !hasCentroids) {
            return projectedPoints;
        }

        const selector = new BoundedClusterTopMSelector(repLimit);
        if (hasDistances) {
            const vectorByKey = new Map<string, ClusterInputVector>();
            for (const v of vectors) {
                vectorByKey.set(v.Key, v);
            }
            const distances = vectorResult.DistancesToCentroid!;
            const keys = vectorResult.DistanceKeys!;
            const len = Math.min(distances.length, keys.length);
            for (let i = 0; i < len; i++) {
                const key = keys[i];
                const cid = keyToCluster.get(key) ?? -1;
                if (cid < 0) {
                    continue;
                }
                const v = vectorByKey.get(key);
                selector.Offer({
                    Key: key,
                    Label: v?.Label ?? key,
                    ClusterIndex: cid,
                    Distance: distances[i],
                    Metadata: v?.Metadata ?? {},
                });
            }
        } else {
            const centroids = vectorResult.Centroids!;
            for (let i = 0; i < vectors.length; i++) {
                const v = vectors[i];
                const cid = keyToCluster.get(v.Key) ?? -1;
                if (cid < 0) {
                    continue;
                }
                const centroid = centroids.get(cid);
                if (!centroid) {
                    continue;
                }
                const distance = ComputeVectorCentroidDistance(v.Vector, centroid, config.DistanceMetric);
                selector.Offer({
                    Key: v.Key,
                    Label: v.Label ?? v.Key,
                    ClusterIndex: cid,
                    Distance: distance,
                    Metadata: v.Metadata ?? {},
                });
            }
        }

        const ordered = selector.GetAllOrdered();
        return ordered.length > 0 ? candidatesToClusterPoints(ordered) : projectedPoints;
    }

    /** Resolve bounded streaming page size from `DriverOptions.BatchSize` or default. */
    private resolveStreamPageSize(config: ClusterConfig): number {
        const requested = config.DriverOptions?.BatchSize;
        if (requested !== undefined && Number.isFinite(requested) && requested >= 1) {
            return Math.min(Math.max(1, Math.trunc(requested)), MAX_VECTOR_STREAM_PAGE_SIZE);
        }
        return DEFAULT_VECTOR_STREAM_PAGE_SIZE;
    }

    /** Generate a random unsigned 32-bit integer seed for unseeded K-Means runs. */
    private generateUint32Seed(): number {
        const uint32Range = 0x1_0000_0000;
        return Math.floor(Math.random() * uint32Range) >>> 0;
    }

    /**
     * Resolve the configured or size-selected {@link BaseClusterAlgorithm} driver, execute
     * `driver.Cluster(...)`, and capture separate cluster vs silhouette durations.
     */
    private async executeClusterStage(
        vectors: ClusterInputVector[],
        config: ClusterConfig,
        contextUser?: UserInfo,
        driverContext?: ClusterDriverContext,
    ): Promise<{ VectorResult: VectorClusterResult; ClusterMs: number; SilhouetteMs: number; DriverKey: string }> {
        const stageStart = performance.now();
        const driver = this.ResolveDriver(config, vectors.length);
        const context = this.buildDriverContext(contextUser, driverContext);
        const vectorResult = await driver.Cluster(vectors, config, context);

        const totalStageMs = Math.max(0, performance.now() - stageStart);
        const silhouetteMs = this.roundMs(vectorResult.Metadata?.SilhouetteDurationMs ?? 0);
        const clusterMs = this.roundMs(Math.max(0, totalStageMs - silhouetteMs));
        return {
            VectorResult: vectorResult,
            ClusterMs: clusterMs,
            SilhouetteMs: silhouetteMs,
            DriverKey: driver.DriverKey,
        };
    }

    /** Build the execution context passed to {@link BaseClusterAlgorithm.Cluster}. */
    private buildDriverContext(
        contextUser?: UserInfo,
        driverContext?: ClusterDriverContext,
    ): ClusterDriverContext | undefined {
        if (!driverContext && !contextUser) {
            return undefined;
        }
        return {
            ...driverContext,
            ...(driverContext?.ContextUser ?? contextUser ? { ContextUser: driverContext?.ContextUser ?? contextUser } : {}),
        };
    }

    /** Validate numeric inputs used for driver resolution. */
    private validateDriverResolutionInputs(config: ClusterConfig, vectorCount: number): void {
        if (!Number.isFinite(vectorCount) || vectorCount < 0) {
            throw new Error(`ClusteringEngine.ResolveDriver vectorCount must be a non-negative finite number, got ${vectorCount}`);
        }
        if (
            config.LargeScaleThreshold !== undefined &&
            (!Number.isFinite(config.LargeScaleThreshold) || config.LargeScaleThreshold < 0)
        ) {
            throw new Error(
                `ClusterConfig.LargeScaleThreshold must be a non-negative finite number, got ${config.LargeScaleThreshold}`,
            );
        }
        if (
            config.MaxInProcessVectors !== undefined &&
            (!Number.isFinite(config.MaxInProcessVectors) || config.MaxInProcessVectors <= 0)
        ) {
            throw new Error(
                `ClusterConfig.MaxInProcessVectors must be a positive finite number, got ${config.MaxInProcessVectors}`,
            );
        }
    }

    /** Resolve an explicitly requested `DriverKey`, throwing loudly if unregistered or incompatible. */
    private resolveExplicitDriver(driverKey: string, config: ClusterConfig, vectorCount: number): BaseClusterAlgorithm {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, driverKey);
        if (!reg) {
            const missing = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseClusterAlgorithm>(
                BaseClusterAlgorithm,
                driverKey,
            );
            throw new Error(`Explicit clustering driver '${driverKey}' is not registered. ${missing.Reason ?? ''}`.trim());
        }
        const driver = this.instantiateRegisteredDriver(reg.Key ?? driverKey);
        this.assertDriverCompatible(driver, config);
        this.assertInProcessCapacity(driver, config, vectorCount);
        return driver;
    }

    /** Resolve a compatible registered large-scale driver when corpus size exceeds threshold. */
    private resolveLargeScaleDriver(
        config: ClusterConfig,
        threshold: number,
        vectorCount: number,
    ): BaseClusterAlgorithm | null {
        const preferred = this.tryResolvePreferredLargeScaleDriver(config, vectorCount);
        if (preferred) {
            return preferred;
        }

        const candidates = this.collectLargeScaleCandidates(config, threshold, vectorCount);
        return candidates.length > 0 ? candidates[0].Driver : null;
    }

    /** Check preferred large-scale driver key (`config.LargeScaleDriverKey` or `'RemoteEMeans'`) first. */
    private tryResolvePreferredLargeScaleDriver(
        config: ClusterConfig,
        vectorCount: number,
    ): BaseClusterAlgorithm | null {
        const preferredKey = config.LargeScaleDriverKey?.trim() || DEFAULT_LARGE_SCALE_DRIVER_KEY;
        if (preferredKey.toLowerCase() === IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()) {
            return null;
        }

        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, preferredKey);
        if (!reg) {
            return null;
        }
        const driver = this.instantiateRegisteredDriver(reg.Key ?? preferredKey);
        if (!driver.IsConfigured(config) || !this.hasVectorCapacity(driver, vectorCount) || !this.isDriverCompatible(driver, config)) {
            return null;
        }
        return driver;
    }

    /** Gather and deterministically rank all registered non-`'InProcess'` large-scale compatible drivers. */
    private collectLargeScaleCandidates(
        config: ClusterConfig,
        threshold: number,
        vectorCount: number,
    ): Array<{ Driver: BaseClusterAlgorithm; Registration: ClassRegistration }> {
        const allRegs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseClusterAlgorithm);
        const seenKeys = new Set<string>([IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()]);
        const candidates: Array<{ Driver: BaseClusterAlgorithm; Registration: ClassRegistration }> = [];

        for (const rawReg of allRegs) {
            const normalizedKey = rawReg.Key?.trim().toLowerCase();
            if (!normalizedKey || seenKeys.has(normalizedKey)) {
                continue;
            }
            seenKeys.add(normalizedKey);

            const winningReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, rawReg.Key);
            if (!winningReg) {
                continue;
            }
            const driver = this.instantiateRegisteredDriver(winningReg.Key ?? rawReg.Key!);
            if (driver.IsConfigured(config) && this.isLargeScaleCandidate(driver, threshold, vectorCount) && this.isDriverCompatible(driver, config)) {
                candidates.push({ Driver: driver, Registration: winningReg });
            }
        }

        return candidates.sort((a, b) => this.compareLargeScaleCandidates(a, b));
    }

    /** Deterministic ordering for multiple registered large-scale drivers. */
    private compareLargeScaleCandidates(
        a: { Driver: BaseClusterAlgorithm; Registration: ClassRegistration },
        b: { Driver: BaseClusterAlgorithm; Registration: ClassRegistration },
    ): number {
        if (b.Registration.Priority !== a.Registration.Priority) {
            return b.Registration.Priority - a.Registration.Priority;
        }
        const streamDelta = Number(b.Driver.Capabilities.SupportsStreaming) - Number(a.Driver.Capabilities.SupportsStreaming);
        if (streamDelta !== 0) {
            return streamDelta;
        }
        const modeDelta = this.executionModeRank(b.Driver) - this.executionModeRank(a.Driver);
        if (modeDelta !== 0) {
            return modeDelta;
        }
        return a.Driver.DriverKey.localeCompare(b.Driver.DriverKey);
    }

    /** Rank execution topology for deterministic multi-driver tie-breaking (`remote > worker > in-process`). */
    private executionModeRank(driver: BaseClusterAlgorithm): number {
        switch (driver.Capabilities.ExecutionMode) {
            case 'remote':
                return 2;
            case 'worker':
                return 1;
            default:
                return 0;
        }
    }

    /** Resolve the default `'InProcess'` fallback driver and enforce `MaxInProcessVectors`. */
    private resolveInProcessFallbackDriver(config: ClusterConfig, vectorCount: number): BaseClusterAlgorithm {
        const driver = this.instantiateRegisteredDriver(IN_PROCESS_CLUSTER_DRIVER_KEY);
        this.assertDriverCompatible(driver, config);
        this.assertInProcessCapacity(driver, config, vectorCount);
        return driver;
    }

    /** Instantiate a registered {@link BaseClusterAlgorithm} driver via ClassFactory. */
    private instantiateRegisteredDriver(driverKey: string): BaseClusterAlgorithm {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
            BaseClusterAlgorithm,
            driverKey,
        );
        if (!instance) {
            throw new Error(`ClassFactory failed to instantiate clustering driver '${driverKey}'.`);
        }
        return instance;
    }

    /** Returns true when a driver advertises capacity and capability for above-threshold corpora. */
    private isLargeScaleCandidate(driver: BaseClusterAlgorithm, threshold: number, vectorCount: number): boolean {
        if (!this.hasVectorCapacity(driver, vectorCount)) {
            return false;
        }
        const caps = driver.Capabilities;
        return (
            caps.SupportsStreaming ||
            caps.ExecutionMode === 'remote' ||
            caps.ExecutionMode === 'worker' ||
            (caps.MaxRecommendedVectors !== undefined && caps.MaxRecommendedVectors > threshold)
        );
    }

    /** Returns true when `vectorCount` does not exceed the driver's advisory ceiling. */
    private hasVectorCapacity(driver: BaseClusterAlgorithm, vectorCount: number): boolean {
        const maxRecommended = driver.Capabilities.MaxRecommendedVectors;
        return maxRecommended === undefined || vectorCount <= maxRecommended;
    }

    /** Returns true when `driver.Capabilities` supports the caller's algorithm, metric, and AutoK mode. */
    private isDriverCompatible(driver: BaseClusterAlgorithm, config: ClusterConfig): boolean {
        return this.getDriverIncompatibilityReason(driver, config) === null;
    }

    /** Returns true when `driver.Capabilities` supports the caller's algorithm and distance metric (ignoring AutoK). */
    private isAlgorithmAndMetricCompatible(driver: BaseClusterAlgorithm, config: ClusterConfig): boolean {
        const caps = driver.Capabilities;
        return caps.SupportedAlgorithms.includes(config.Algorithm) && caps.SupportedMetrics.includes(config.DistanceMetric);
    }

    /** Throws a descriptive error if `driver` cannot satisfy `Algorithm` or `DistanceMetric`. */
    private assertAlgorithmAndMetricCompatible(driver: BaseClusterAlgorithm, config: ClusterConfig): void {
        const caps = driver.Capabilities;
        if (!caps.SupportedAlgorithms.includes(config.Algorithm)) {
            throw new Error(
                `Cluster driver '${driver.DriverKey}' does not support algorithm '${config.Algorithm}'. ` +
                `Supported algorithms: ${caps.SupportedAlgorithms.join(', ')}`,
            );
        }
        if (!caps.SupportedMetrics.includes(config.DistanceMetric)) {
            throw new Error(
                `Cluster driver '${driver.DriverKey}' does not support distance metric '${config.DistanceMetric}'. ` +
                `Supported metrics: ${caps.SupportedMetrics.join(', ')}`,
            );
        }
    }

    /** Throws a descriptive error if `driver` cannot satisfy `config`. */
    private assertDriverCompatible(driver: BaseClusterAlgorithm, config: ClusterConfig): void {
        const reason = this.getDriverIncompatibilityReason(driver, config);
        if (reason) {
            throw new Error(reason);
        }
    }

    /** Inspect `driver.Capabilities` against `config`, returning a reason string or `null` when compatible. */
    private getDriverIncompatibilityReason(driver: BaseClusterAlgorithm, config: ClusterConfig): string | null {
        const caps = driver.Capabilities;
        if (!caps.SupportedAlgorithms.includes(config.Algorithm)) {
            return (
                `Cluster driver '${driver.DriverKey}' does not support algorithm '${config.Algorithm}'. ` +
                `Supported algorithms: ${caps.SupportedAlgorithms.join(', ')}`
            );
        }
        if (!caps.SupportedMetrics.includes(config.DistanceMetric)) {
            return (
                `Cluster driver '${driver.DriverKey}' does not support distance metric '${config.DistanceMetric}'. ` +
                `Supported metrics: ${caps.SupportedMetrics.join(', ')}`
            );
        }
        if (config.Algorithm === 'kmeans' && this.shouldUseAutoK(config) && !caps.SupportsAutoK) {
            return (
                `Cluster driver '${driver.DriverKey}' does not support automatic K selection (SupportsAutoK=false). ` +
                `Provide an explicit ClusterConfig.K or use a driver with SupportsAutoK=true.`
            );
        }
        return null;
    }

    /** Enforce optional `MaxInProcessVectors` safety ceiling when executing in-process. */
    private assertInProcessCapacity(driver: BaseClusterAlgorithm, config: ClusterConfig, vectorCount: number): void {
        if (
            driver.Capabilities.ExecutionMode === 'in-process' &&
            config.MaxInProcessVectors !== undefined &&
            vectorCount > config.MaxInProcessVectors
        ) {
            throw new Error(
                `Corpus size (${vectorCount}) exceeds MaxInProcessVectors (${config.MaxInProcessVectors}) and no compatible large-scale driver is available for algorithm '${config.Algorithm}' and metric '${config.DistanceMetric}'.`,
            );
        }
    }

    /** Returns true when K-Means should auto-select K (K omitted, AutoK enabled, or Strategy === 'xmeans'). */
    private shouldUseAutoK(config: ClusterConfig): boolean {
        return config.K === undefined || config.AutoK === true || config.Strategy === 'xmeans';
    }

    /** Project the vectors to 2D/3D coordinates. */
    private project(vectors: ClusterInputVector[], config: ClusterConfig): Map<string, number[]> {
        const vectorMap = new Map<string, number[]>();
        for (const v of vectors) {
            vectorMap.set(v.Key, v.Vector);
        }
        return this.reducer.Reduce(vectorMap, config.Dimensions ?? 2, config.Seed);
    }

    /**
     * Project cluster centroids alongside a stratified seeded sample of vectors via UMAP/PCA,
     * stripping synthetic centroid landmark keys before returning point coordinates.
     */
    private projectWithCentroids(
        sampledVectors: readonly ClusterInputVector[],
        centroids: ReadonlyMap<number, number[]> | undefined,
        config: ClusterConfig,
    ): Map<string, number[]> {
        const vectorMap = new Map<string, number[]>();
        const normalizeForCosine = config.DistanceMetric === 'cosine' && Boolean(centroids && centroids.size > 0);
        for (const v of sampledVectors) {
            vectorMap.set(v.Key, normalizeForCosine ? NormalizeVectorL2(v.Vector) : v.Vector);
        }

        const syntheticCentroidKeys = new Set<string>();
        if (centroids && centroids.size > 0) {
            const expectedDims = sampledVectors[0]?.Vector.length;
            const sortedCentroidIds = Array.from(centroids.keys()).sort((a, b) => a - b);
            for (const clusterId of sortedCentroidIds) {
                const centroidVec = centroids.get(clusterId);
                if (!centroidVec || (expectedDims !== undefined && centroidVec.length !== expectedDims)) {
                    continue;
                }
                const syntheticKey = buildUniqueCentroidKey(clusterId, vectorMap);
                syntheticCentroidKeys.add(syntheticKey);
                vectorMap.set(syntheticKey, normalizeForCosine ? NormalizeVectorL2(centroidVec) : centroidVec);
            }
        }

        const reduced = this.reducer.Reduce(vectorMap, config.Dimensions ?? 2, config.Seed);
        for (const syntheticKey of syntheticCentroidKeys) {
            reduced.delete(syntheticKey);
        }
        return reduced;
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
        projectedVectors: readonly ClusterInputVector[],
        totalRecordCount: number,
        vectorResult: VectorClusterResult,
        projected: Map<string, number[]>,
        config: ClusterConfig,
        driverKey: string,
        keyToCluster: Map<string, number>,
        projectionSampled: boolean,
        projectionSampleSize: number,
    ): ClusterResult {
        const dimensions = config.Dimensions ?? 2;
        const points = projectedVectors.map((v) => this.buildPoint(v, projected, keyToCluster, dimensions));
        const clusters = this.buildClusterInfos(vectorResult);
        const metrics = this.buildMetrics(
            totalRecordCount,
            vectorResult,
            clusters,
            config,
            driverKey,
            projectionSampled,
            projectionSampleSize,
        );

        return { Points: points, Clusters: clusters, Metrics: metrics, Config: config };
    }

    /** Map each vector key to its assigned cluster index (-1 for outliers). */
    private buildAssignmentMap(vectorResult: VectorClusterResult): Map<string, number> {
        const map = new Map<string, number>();
        vectorResult.Clusters.forEach((members, clusterId) => {
            for (const key of members) {
                map.set(key, clusterId);
            }
        });
        for (const key of vectorResult.Outliers ?? []) {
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
        vectorResult.Clusters.forEach((members, clusterId) => {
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
        totalRecordCount: number,
        vectorResult: VectorClusterResult,
        clusters: ClusterInfo[],
        config: ClusterConfig,
        driverKey: string,
        projectionSampled: boolean,
        projectionSampleSize: number,
    ): ClusterMetrics {
        const metrics: ClusterMetrics = {
            SilhouetteScore: vectorResult.Metadata?.SilhouetteScore ?? 0,
            SilhouetteSampled: vectorResult.Metadata?.SilhouetteSampled ?? false,
            SilhouetteSampleSize: vectorResult.Metadata?.SilhouetteSampleSize ?? totalRecordCount,
            ClusterCount: clusters.length,
            ComputationTimeMs: 0,
            RecordCount: totalRecordCount,
            OutlierCount: vectorResult.Outliers?.length ?? 0,
            DriverKey: driverKey,
            ProjectionSampled: projectionSampled,
            ProjectionSampleSize: projectionSampleSize,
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
                ProjectionSampled: false,
                ProjectionSampleSize: 0,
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

    /**
     * Strip secret fields (`ApiKey`, embedded URL credentials) from {@link RemoteEMeansConfig}
     * before persisting or reloading `ClusterConfig` JSON.
     */
    private sanitizeDriverOptions(options: RemoteEMeansConfig | undefined): RemoteEMeansConfig | undefined {
        if (!options || typeof options !== 'object') {
            return undefined;
        }
        const cleaned: RemoteEMeansConfig = {};
        if (typeof options.ServiceUrl === 'string' && options.ServiceUrl.trim().length > 0) {
            cleaned.ServiceUrl = this.stripUrlCredentials(options.ServiceUrl.trim());
        }
        if (typeof options.AuthHeaderName === 'string' && options.AuthHeaderName.trim().length > 0) {
            cleaned.AuthHeaderName = options.AuthHeaderName.trim();
        }
        if (typeof options.TimeoutMs === 'number' && Number.isFinite(options.TimeoutMs) && options.TimeoutMs > 0) {
            cleaned.TimeoutMs = options.TimeoutMs;
        }
        if (typeof options.BatchSize === 'number' && Number.isFinite(options.BatchSize) && options.BatchSize >= 1) {
            cleaned.BatchSize = Math.trunc(options.BatchSize);
        }
        if (typeof options.MaxRetries === 'number' && Number.isFinite(options.MaxRetries) && options.MaxRetries >= 0) {
            cleaned.MaxRetries = Math.trunc(options.MaxRetries);
        }
        if (typeof options.Epochs === 'number' && Number.isFinite(options.Epochs) && options.Epochs > 0) {
            cleaned.Epochs = options.Epochs;
        }
        if (options.BatchLaw === 'auto' || options.BatchLaw === 'quality' || options.BatchLaw === 'throughput') {
            cleaned.BatchLaw = options.BatchLaw;
        }
        if (typeof options.BinaryUpload === 'boolean') {
            cleaned.BinaryUpload = options.BinaryUpload;
        }
        if (typeof options.AllowServiceUrlOverride === 'boolean') {
            cleaned.AllowServiceUrlOverride = options.AllowServiceUrlOverride;
        }
        if (Array.isArray(options.AllowedHosts)) {
            const validHosts = options.AllowedHosts.filter((h): h is string => typeof h === 'string' && h.trim().length > 0);
            if (validHosts.length > 0) {
                cleaned.AllowedHosts = validHosts;
            }
        }
        return Object.keys(cleaned).length > 0 ? cleaned : undefined;
    }

    /** Strip embedded `user:pass@` credentials from a URL string if present. */
    private stripUrlCredentials(rawUrl: string): string {
        try {
            const parsed = new URL(rawUrl);
            parsed.username = '';
            parsed.password = '';
            return parsed.toString().replace(/\/+$/, '');
        } catch {
            return rawUrl;
        }
    }

    // ================================================================
    // Persistence
    // ================================================================

    /** Populate an analysis entity from a result + config, redacting secret runtime driver options. */
    private populateAnalysis(
        analysis: MJClusterAnalysisEntity,
        result: ClusterResult,
        config: ClusterConfig,
        owner: { Name: string; UserID: string },
    ): void {
        const sanitizedDriverOpts = this.sanitizeDriverOptions(config.DriverOptions);
        const persistedConfig: ClusterConfig = {
            ...config,
            ...(config.K === undefined && config.Algorithm === 'kmeans' ? { AutoK: true } : {}),
            ...(result.Config.Seed !== undefined ? { Seed: result.Config.Seed } : {}),
            ...(result.Config.SilhouetteSampleSize !== undefined
                ? { SilhouetteSampleSize: result.Config.SilhouetteSampleSize }
                : {}),
            ...(result.Config.UmapSampleSize !== undefined ? { UmapSampleSize: result.Config.UmapSampleSize } : {}),
            ...(result.Config.RepresentativeSampleSize !== undefined
                ? { RepresentativeSampleSize: result.Config.RepresentativeSampleSize }
                : {}),
        };
        if (sanitizedDriverOpts) {
            persistedConfig.DriverOptions = sanitizedDriverOpts;
        } else {
            delete persistedConfig.DriverOptions;
        }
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

function buildUniqueCentroidKey(clusterId: number, existingKeys: ReadonlyMap<string, number[]>): string {
    let candidate = `__mj_cluster_centroid__:${clusterId}`;
    let suffix = 0;
    while (existingKeys.has(candidate)) {
        suffix++;
        candidate = `__mj_cluster_centroid__:${clusterId}:${suffix}`;
    }
    return candidate;
}

function candidatesToClusterPoints(candidates: readonly RepresentativeCandidate[]): ClusterPoint[] {
    return candidates.map((c) => ({
        X: 0,
        Y: 0,
        ClusterIndex: c.ClusterIndex,
        Label: c.Label,
        Key: c.Key,
        Metadata: c.Metadata,
    }));
}

function isRichLabelOrMetadata(item: ClusterInputVector): boolean {
    // ClusterNamer only consumes Label (never Metadata). Avoid triggering redundant full-corpus
    // DB rescans when Label === Key (as emitted by EntityDocumentVectorSource).
    return item.Label !== undefined && item.Label.length > 0 && item.Label !== item.Key;
}
