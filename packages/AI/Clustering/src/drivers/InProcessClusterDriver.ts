/**
 * @fileoverview Default in-process {@link BaseClusterAlgorithm} driver backed by
 * {@link SimpleVectorService} from `@memberjunction/ai-vectors-memory`.
 *
 * Supports Lloyd K-Means (with K-Means++ initialization), X-Means / silhouette / elbow
 * automatic K selection, and DBSCAN density-based clustering with deterministic `Seed`
 * and bounded sampled silhouette scoring.
 *
 * @module @memberjunction/clustering-engine
 */

import { RegisterClass } from '@memberjunction/global';
import {
  ClampSilhouetteSampleSize,
  ClusteringRunOptions,
  ClusterResult as MemoryClusterResult,
  DistanceMetric,
  SimpleVectorService,
  VectorEntry,
} from '@memberjunction/ai-vectors-memory';
import { ClusterConfig, ClusterInputVector, ToVectorMetric } from '../types';
import { BaseClusterAlgorithm, ClusterDriverCapabilities, ClusterDriverContext, VectorClusterResult } from './BaseClusterAlgorithm';

/** ClassFactory registration key for {@link InProcessClusterDriver}. */
export const IN_PROCESS_CLUSTER_DRIVER_KEY = 'InProcess';

const RECOMMENDED_MAX_IN_PROCESS_VECTORS = 50_000; // Advisory ceiling above which streaming or out-of-core drivers should be preferred

const IN_PROCESS_CAPABILITIES: ClusterDriverCapabilities = Object.freeze({
  SupportedAlgorithms: Object.freeze(['kmeans', 'dbscan'] as const),
  SupportedMetrics: Object.freeze(['cosine', 'euclidean', 'dotproduct'] as const),
  SupportsAutoK: true,
  SupportsStreaming: false,
  SupportsCancellation: true,
  SupportsDeterministicSeed: true,
  MaxRecommendedVectors: RECOMMENDED_MAX_IN_PROCESS_VECTORS,
  ExecutionMode: 'in-process',
});

/**
 * Default in-process clustering algorithm driver registered under `'InProcess'`.
 *
 * Wraps {@link SimpleVectorService} so Lloyd K-Means, X-Means / SuggestK auto-K selection,
 * and DBSCAN produce identical assignments, centroids, outliers, and silhouette scores to
 * direct {@link SimpleVectorService} calls while conforming to {@link BaseClusterAlgorithm}.
 */
@RegisterClass(BaseClusterAlgorithm, 'InProcess')
export class InProcessClusterDriver extends BaseClusterAlgorithm {
  /** @inheritdoc */
  public override get DriverKey(): string {
    return IN_PROCESS_CLUSTER_DRIVER_KEY;
  }

  /** @inheritdoc */
  public override get Capabilities(): ClusterDriverCapabilities {
    return IN_PROCESS_CAPABILITIES;
  }

  /** @inheritdoc */
  protected override async DoCluster(
    vectors: readonly ClusterInputVector[],
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult> {
    const metric = ToVectorMetric(config.DistanceMetric);
    if (vectors.length === 0) {
      context?.OnProgress?.(1, 'No vectors to cluster');
      return this.buildEmptyResult(config, metric);
    }

    context?.OnProgress?.(0, 'Loading vectors into in-process vector store');
    const svc = this.loadService(vectors);
    this.ThrowIfAborted(context?.AbortSignal);

    const runOptions: ClusteringRunOptions = {
      ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
      ...(config.SilhouetteSampleSize !== undefined ? { SilhouetteSampleSize: ClampSilhouetteSampleSize(config.SilhouetteSampleSize) } : {}),
      CollectTimings: true,
    };

    const rawResult = await this.executeAlgorithm(svc, vectors.length, config, metric, runOptions);
    this.ThrowIfAborted(context?.AbortSignal);
    context?.OnProgress?.(1, 'In-process clustering complete');

    return this.toVectorClusterResult(rawResult, metric, config.Seed);
  }

  /** Dispatch K-Means, Auto-K, or DBSCAN against the populated {@link SimpleVectorService}. */
  private async executeAlgorithm(
    svc: SimpleVectorService,
    vectorCount: number,
    config: ClusterConfig,
    metric: DistanceMetric,
    runOptions: ClusteringRunOptions,
  ): Promise<MemoryClusterResult> {
    if (config.Algorithm === 'dbscan') {
      return svc.DBSCANClusterAsync(config.Epsilon, config.MinPoints, metric, undefined, runOptions);
    }
    if (this.shouldUseAutoK(config)) {
      return this.runAutoKMeans(svc, config, metric, runOptions);
    }
    const k = Math.min(Math.max(1, Math.trunc(config.K ?? 1)), vectorCount);
    return svc.KMeansClusterAsync(k, undefined, metric, undefined, runOptions);
  }

  /** Returns true when K-Means should auto-select K (K omitted, AutoK enabled, or Strategy === 'xmeans'). */
  private shouldUseAutoK(config: ClusterConfig): boolean {
    return config.K === undefined || config.AutoK === true || config.Strategy === 'xmeans';
  }

  /** Executes automatic K selection (X-Means by default, or silhouette/elbow when specified). */
  private runAutoKMeans(
    svc: SimpleVectorService,
    config: ClusterConfig,
    metric: DistanceMetric,
    runOptions: ClusteringRunOptions,
  ): Promise<MemoryClusterResult> {
    if (config.Strategy === 'silhouette' || config.Strategy === 'elbow') {
      const k = svc.SuggestK({
        Strategy: config.Strategy,
        MinK: config.MinK,
        MaxK: config.MaxK,
        Seed: config.Seed,
        SampleSize: runOptions.SilhouetteSampleSize,
        SilhouetteSampleSize: runOptions.SilhouetteSampleSize,
        Metric: metric,
      });
      return svc.KMeansClusterAsync(Math.min(Math.max(1, k), svc.Size), undefined, metric, undefined, runOptions);
    }
    return Promise.resolve(
      svc.XMeansCluster(metric, {
        MinK: config.MinK,
        MaxK: config.MaxK,
        Seed: config.Seed,
        SilhouetteSampleSize: runOptions.SilhouetteSampleSize,
        CollectTimings: true,
      }),
    );
  }

  /** Populate a fresh {@link SimpleVectorService} instance with the caller's input vectors. */
  private loadService(vectors: readonly ClusterInputVector[]): SimpleVectorService {
    const svc = new SimpleVectorService();
    const entries: VectorEntry[] = vectors.map((v) => ({
      key: v.Key,
      vector: v.Vector,
      metadata: v.Metadata ?? {},
    }));
    svc.LoadVectors(entries);
    return svc;
  }

  /** Construct an empty {@link VectorClusterResult} when zero vectors are supplied. */
  private buildEmptyResult(config: ClusterConfig, metric: DistanceMetric): VectorClusterResult {
    return {
      Clusters: new Map<number, string[]>(),
      ...(config.Algorithm === 'kmeans' ? { Centroids: new Map<number, number[]>() } : {}),
      ...(config.Algorithm === 'dbscan' ? { Outliers: [] } : {}),
      Metadata: {
        Metric: metric,
        Iterations: 0,
        Inertia: 0,
        SilhouetteScore: 0,
        SilhouetteSampled: false,
        SilhouetteSampleSize: 0,
        ClusterDurationMs: 0,
        SilhouetteDurationMs: 0,
        ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
      },
    };
  }

  /** Map `@memberjunction/ai-vectors-memory` `ClusterResult` into {@link VectorClusterResult}. */
  private toVectorClusterResult(raw: MemoryClusterResult, fallbackMetric: DistanceMetric, seed?: number): VectorClusterResult {
    return {
      Clusters: raw.clusters,
      ...(raw.centroids ? { Centroids: raw.centroids } : {}),
      ...(raw.outliers ? { Outliers: raw.outliers } : {}),
      Metadata: {
        Metric: raw.metadata?.metric ?? fallbackMetric,
        ...(raw.metadata?.iterations !== undefined ? { Iterations: raw.metadata.iterations } : {}),
        ...(raw.metadata?.inertia !== undefined ? { Inertia: raw.metadata.inertia } : {}),
        ...(raw.metadata?.silhouetteScore !== undefined ? { SilhouetteScore: raw.metadata.silhouetteScore } : {}),
        ...(raw.metadata?.silhouetteSampled !== undefined ? { SilhouetteSampled: raw.metadata.silhouetteSampled } : {}),
        ...(raw.metadata?.silhouetteSampleSize !== undefined ? { SilhouetteSampleSize: raw.metadata.silhouetteSampleSize } : {}),
        ...(raw.metadata?.clusterDurationMs !== undefined ? { ClusterDurationMs: raw.metadata.clusterDurationMs } : {}),
        ...(raw.metadata?.silhouetteDurationMs !== undefined ? { SilhouetteDurationMs: raw.metadata.silhouetteDurationMs } : {}),
        ...(seed !== undefined ? { Seed: seed } : {}),
      },
    };
  }
}

/**
 * Tree-shaking prevention export — call from module-level initialization so bundlers
 * retain {@link InProcessClusterDriver} and its `@RegisterClass(BaseClusterAlgorithm, 'InProcess')`
 * registration side effect.
 */
export function LoadInProcessClusterDriver(): void {
  // Intentionally empty — referencing this function retains module evaluation.
}
