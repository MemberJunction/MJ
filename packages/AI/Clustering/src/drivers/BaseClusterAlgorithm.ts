/**
 * @fileoverview Pluggable clustering algorithm driver contracts (`IClusterAlgorithmDriver`
 * and abstract `BaseClusterAlgorithm`) resolved through `MJGlobal.Instance.ClassFactory`.
 *
 * All clustering drivers in `@memberjunction/clustering-engine` implement this contract so
 * in-process, worker-offloaded, and streaming/out-of-core drivers can be swapped cleanly
 * without changing pipeline orchestration, projection, naming, or persistence code.
 *
 * @module @memberjunction/clustering-engine
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RequiresSubclass } from '@memberjunction/global';
import { DistanceMetric } from '@memberjunction/ai-vectors-memory';
import { ClusterAlgorithm, ClusterConfig, ClusterDistanceMetric, ClusterInputVector, VectorChunk } from '../types';

/**
 * Diagnostic and quality metadata returned alongside a {@link VectorClusterResult}.
 */
export interface VectorClusterMetadata {
  /** Distance metric used during clustering. */
  Metric: DistanceMetric;
  /** Number of iterations until convergence (K-Means / E-Means). */
  Iterations?: number;
  /** Sum of squared distances to centroids (for centroid-based clustering). */
  Inertia?: number;
  /** Silhouette score in `[-1, 1]` (higher indicates better separation and cohesion). */
  SilhouetteScore?: number;
  /** True when silhouette scoring used a bounded sample because point count exceeded the sample cap. */
  SilhouetteSampled?: boolean;
  /** Number of points evaluated when computing the silhouette score. */
  SilhouetteSampleSize?: number;
  /** Elapsed clustering algorithm execution time excluding silhouette evaluation (ms). */
  ClusterDurationMs?: number;
  /** Elapsed silhouette scoring time (ms). */
  SilhouetteDurationMs?: number;
  /** Effective deterministic PRNG seed used by the driver (when applicable). */
  Seed?: number;
}

/**
 * Canonical clustering output produced by an {@link IClusterAlgorithmDriver}.
 *
 * Designed to support both in-process clustering drivers and streaming/out-of-core
 * drivers so downstream stages (dimensionality reduction, representative cluster naming,
 * and persistence) consume a single strongly-typed result shape.
 */
export interface VectorClusterResult {
  /** Map of zero-based cluster ID to the ordered list of member vector keys. */
  Clusters: Map<number, string[]>;
  /** Map of zero-based cluster ID to its centroid vector (for centroid-based algorithms). */
  Centroids?: Map<number, number[]>;
  /** Vector keys classified as noise/outliers (for density-based algorithms such as DBSCAN). */
  Outliers?: string[];
  /**
   * Optional per-assignment distance from each vector to its assigned centroid.
   * Streaming drivers can populate this directly so downstream naming stages can select
   * centroid-nearest representatives without retaining all raw embeddings in memory.
   */
  DistancesToCentroid?: Float32Array | number[];
  /**
   * Optional parallel key array aligning 1:1 with {@link DistancesToCentroid} when
   * distance ordering differs from the caller's input vector array order.
   */
  DistanceKeys?: string[];
  /** Diagnostic, timing, and quality metadata about the clustering run. */
  Metadata?: VectorClusterMetadata;
}

/**
 * Declares the algorithmic and operational capabilities of a {@link BaseClusterAlgorithm} driver.
 */
export interface ClusterDriverCapabilities {
  /** Clustering algorithms supported by this driver (e.g., `'kmeans'`, `'dbscan'`). */
  SupportedAlgorithms: readonly ClusterAlgorithm[];
  /** Distance metrics supported by this driver. */
  SupportedMetrics: readonly ClusterDistanceMetric[];
  /** Whether the driver supports automatic K selection (e.g., X-Means, silhouette, or elbow). */
  SupportsAutoK: boolean;
  /** Whether the driver supports incremental/streaming execution without buffering all vectors in RAM. */
  SupportsStreaming: boolean;
  /** Whether the driver honors an `AbortSignal` on {@link ClusterDriverContext} for cooperative cancellation. */
  SupportsCancellation: boolean;
  /** Whether the driver honors deterministic `ClusterConfig.Seed` execution. */
  SupportsDeterministicSeed: boolean;
  /**
   * Advisory upper bound on vector count recommended for this driver before preferring
   * an out-of-core or streaming driver. `undefined` indicates no fixed ceiling.
   */
  MaxRecommendedVectors?: number;
  /** Execution topology used by the driver. */
  ExecutionMode: 'in-process' | 'worker' | 'remote';
}

/**
 * Optional execution context passed to {@link IClusterAlgorithmDriver.Cluster}.
 * Carries cooperative cancellation, timeout/budget constraints, user identity, and progress callbacks.
 */
export interface ClusterDriverContext {
  /** Optional user context for security-scoped remote or persisted driver operations. */
  ContextUser?: UserInfo;
  /** Optional per-request metadata provider for multi-tenant server execution. */
  Provider?: IMetadataProvider;
  /** Optional `AbortSignal` allowing callers to cancel long-running clustering operations. */
  AbortSignal?: AbortSignal;
  /** Optional wall-clock timeout budget in milliseconds for the clustering execution. */
  TimeoutMs?: number;
  /** Optional compute budget ceiling (driver-defined units) for remote or accelerated drivers. */
  MaxComputeBudget?: number;
  /** Optional progress callback receiving completion fraction in `[0, 1]` and an optional status message. */
  OnProgress?: (progress: number, message?: string) => void;
}

/**
 * Contract implemented by all pluggable clustering algorithm drivers in `@memberjunction/clustering-engine`.
 */
export interface IClusterAlgorithmDriver {
  /** Unique driver registration key matching `@RegisterClass(BaseClusterAlgorithm, '<DriverKey>')`. */
  readonly DriverKey: string;
  /** Capabilities advertised by this driver for capability-based routing and validation. */
  readonly Capabilities: ClusterDriverCapabilities;
  /**
   * Execute clustering over the supplied vectors.
   *
   * @param vectors Input vectors to cluster.
   * @param config Clustering configuration (algorithm, K/AutoK, DBSCAN parameters, metric, seed, sample size).
   * @param context Optional execution context with cancellation, timeout/budget, and progress hooks.
   * @returns Standardized {@link VectorClusterResult} containing cluster assignments, optional centroids/outliers,
   *   optional centroid distances, and diagnostic metadata.
   */
  Cluster(vectors: readonly ClusterInputVector[], config: ClusterConfig, context?: ClusterDriverContext): Promise<VectorClusterResult>;

  /**
   * Optional incremental streaming execution hook for drivers whose
   * {@link Capabilities}.SupportsStreaming is `true`. Consumes chunks sequentially
   * from `vectorStream` without buffering the entire corpus in Node memory.
   *
   * @param vectorStream Async stream of {@link VectorChunk} batches.
   * @param config Clustering configuration.
   * @param context Optional execution context with cancellation, timeout/budget, and progress hooks.
   * @returns Standardized {@link VectorClusterResult}.
   */
  ClusterStream?(
    vectorStream: AsyncIterable<VectorChunk>,
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult>;
}

/**
 * Abstract base class for all MemberJunction clustering algorithm drivers.
 *
 * Subclasses MUST:
 * 1. Decorate the class with `@RegisterClass(BaseClusterAlgorithm, '<DriverKey>')`
 * 2. Implement {@link DriverKey}, {@link Capabilities}, and {@link DoCluster}
 * 3. Honor `context?.AbortSignal` when {@link Capabilities}.SupportsCancellation is `true`
 *
 * Drivers are resolved at runtime through `MJGlobal.Instance.ClassFactory`:
 * ```typescript
 * const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
 *     BaseClusterAlgorithm,
 *     'InProcess',
 * );
 * const result = await driver.Cluster(vectors, config);
 * ```
 */
@RequiresSubclass()
export abstract class BaseClusterAlgorithm implements IClusterAlgorithmDriver {
  /** Unique driver registration key (for example, `'InProcess'`). */
  public abstract get DriverKey(): string;

  /** Capabilities supported by this clustering driver. */
  public abstract get Capabilities(): ClusterDriverCapabilities;

  /** Whether this driver supports incremental streaming execution without buffering the full corpus in Node memory. */
  public get SupportsStreaming(): boolean {
    return this.Capabilities.SupportsStreaming;
  }

  /**
   * Returns `true` when this driver has all required runtime configuration (such as an
   * external endpoint URL) to accept automatic threshold routing for the given {@link ClusterConfig}.
   *
   * Remote drivers whose external endpoint is optional override this to return `false` when
   * unconfigured so {@link ClusteringEngine.ResolveDriver} falls back cleanly to `'InProcess'`
   * during automatic routing while explicit `DriverKey` requests still surface configuration errors.
   *
   * @param _config Optional clustering configuration for per-call options inspection.
   */
  public IsConfigured(_config?: ClusterConfig): boolean {
    return true;
  }

  /**
   * Optional incremental streaming entry point implemented by drivers whose
   * {@link SupportsStreaming} capability is `true`.
   *
   * Streaming subclasses should call {@link ValidateStreamCall} before iterating `vectorStream`
   * so cancellation, context budgets, capability checks, and numeric config validation are enforced
   * identically to {@link Cluster}.
   *
   * @param vectorStream Async stream of {@link VectorChunk} batches.
   * @param config Clustering configuration.
   * @param context Optional execution context (cancellation, timeout/budget, progress).
   * @returns Standardized {@link VectorClusterResult}.
   */
  public ClusterStream?(
    vectorStream: AsyncIterable<VectorChunk>,
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult>;

  /**
   * Validate cancellation state, execution context, and configuration against {@link Capabilities},
   * then delegate execution to {@link DoCluster}.
   *
   * @param vectors Input vectors to cluster.
   * @param config Clustering configuration.
   * @param context Optional execution context (cancellation, timeout/budget, progress).
   * @returns Standardized {@link VectorClusterResult}.
   */
  public async Cluster(vectors: readonly ClusterInputVector[], config: ClusterConfig, context?: ClusterDriverContext): Promise<VectorClusterResult> {
    this.ThrowIfAborted(context?.AbortSignal);
    this.ValidateContext(context);
    this.ValidateConfig(config);
    return this.DoCluster(vectors, config, context);
  }

  /**
   * Execute the concrete clustering algorithm. Implemented by registered driver subclasses.
   *
   * @param vectors Input vectors to cluster.
   * @param config Validated clustering configuration.
   * @param context Optional execution context.
   */
  protected abstract DoCluster(vectors: readonly ClusterInputVector[], config: ClusterConfig, context?: ClusterDriverContext): Promise<VectorClusterResult>;

  /**
   * Validate cancellation state, execution context, configuration compatibility, and
   * {@link SupportsStreaming} before a streaming driver begins reading `vectorStream`.
   *
   * @param config Clustering configuration to validate.
   * @param context Optional execution context.
   */
  protected ValidateStreamCall(config: ClusterConfig, context?: ClusterDriverContext): void {
    this.ThrowIfAborted(context?.AbortSignal);
    this.ValidateContext(context);
    this.ValidateConfig(config);
    if (!this.Capabilities.SupportsStreaming) {
      throw new Error(
        `Cluster driver '${this.DriverKey}' does not support streaming execution (SupportsStreaming=false).`,
      );
    }
  }

  /**
   * Validate optional execution context hints such as `TimeoutMs` and `MaxComputeBudget`.
   *
   * @param context Optional execution context supplied by the caller.
   */
  protected ValidateContext(context?: ClusterDriverContext): void {
    if (context?.TimeoutMs !== undefined && (!Number.isFinite(context.TimeoutMs) || context.TimeoutMs <= 0)) {
      throw new Error(`ClusterDriverContext.TimeoutMs must be a positive finite number, got ${context.TimeoutMs}`);
    }
    if (context?.MaxComputeBudget !== undefined && (!Number.isFinite(context.MaxComputeBudget) || context.MaxComputeBudget < 0)) {
      throw new Error(`ClusterDriverContext.MaxComputeBudget must be a non-negative finite number, got ${context.MaxComputeBudget}`);
    }
  }

  /**
   * Validate that the supplied {@link ClusterConfig} is compatible with this driver's
   * {@link Capabilities} and contains valid numeric parameters.
   *
   * @param config Clustering configuration to validate.
   */
  protected ValidateConfig(config: ClusterConfig): void {
    if (!this.Capabilities.SupportedAlgorithms.includes(config.Algorithm)) {
      throw new Error(
        `Cluster driver '${this.DriverKey}' does not support algorithm '${config.Algorithm}'. ` +
          `Supported algorithms: ${this.Capabilities.SupportedAlgorithms.join(', ')}`,
      );
    }
    if (!this.Capabilities.SupportedMetrics.includes(config.DistanceMetric)) {
      throw new Error(
        `Cluster driver '${this.DriverKey}' does not support distance metric '${config.DistanceMetric}'. ` +
          `Supported metrics: ${this.Capabilities.SupportedMetrics.join(', ')}`,
      );
    }
    if (config.Seed !== undefined && !Number.isFinite(config.Seed)) {
      throw new Error(`ClusterConfig.Seed must be a finite number, got ${config.Seed}`);
    }
    if (config.K !== undefined && !Number.isFinite(config.K)) {
      throw new Error(`ClusterConfig.K must be a finite number, got ${config.K}`);
    }
  }

  /**
   * Throw an Error if the supplied `AbortSignal` is already aborted.
   *
   * @param signal Optional `AbortSignal` to inspect.
   */
  protected ThrowIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? 'Clustering operation aborted');
      throw new Error(reason);
    }
  }
}
