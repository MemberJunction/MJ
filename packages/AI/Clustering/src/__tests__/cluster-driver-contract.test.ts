import { describe, it, expect } from 'vitest';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { CreateSeededRandom, SimpleVectorService, VectorEntry } from '@memberjunction/ai-vectors-memory';
import {
  BaseClusterAlgorithm,
  ClusterDriverCapabilities,
  ClusterDriverContext,
  EnsureClusterDriversRegistered,
  IClusterAlgorithmDriver,
  IN_PROCESS_CLUSTER_DRIVER_KEY,
  InProcessClusterDriver,
  LoadInProcessClusterDriver,
  VectorClusterResult,
} from '../index';
import { ClusterConfig, ClusterInputVector, DefaultClusterConfig } from '../types';

function makeSyntheticVectors(perCluster: number, dims: number, clusterCount: number, spread: number, seed: number): ClusterInputVector[] {
  const rng = CreateSeededRandom(seed);
  const vectors: ClusterInputVector[] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = 10 * (Math.floor(c / dims) + 1);
    for (let i = 0; i < perCluster; i++) {
      vectors.push({
        Key: `c${c}-item-${i}`,
        Label: `Cluster ${c} Item ${i}`,
        Vector: center.map((val) => val + (rng() - 0.5) * spread),
        Metadata: { cohort: c },
      });
    }
  }
  return vectors;
}

function makeDirectService(vectors: readonly ClusterInputVector[]): SimpleVectorService {
  const svc = new SimpleVectorService();
  const entries: VectorEntry[] = vectors.map((v) => ({
    key: v.Key,
    vector: v.Vector,
    metadata: v.Metadata ?? {},
  }));
  svc.LoadVectors(entries);
  return svc;
}

const CUSTOM_DRIVER_KEY = 'TestCustomDriver';

@RegisterClass(BaseClusterAlgorithm, CUSTOM_DRIVER_KEY)
class CustomTestClusterDriver extends BaseClusterAlgorithm {
  public override get DriverKey(): string {
    return CUSTOM_DRIVER_KEY;
  }

  public override get Capabilities(): ClusterDriverCapabilities {
    return {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['euclidean'],
      SupportsAutoK: false,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    };
  }

  protected override async DoCluster(vectors: readonly ClusterInputVector[]): Promise<VectorClusterResult> {
    const keys = vectors.map((v) => v.Key);
    const distances = Float32Array.from(vectors.map((_, idx) => idx * 0.05));
    return {
      Clusters: new Map<number, string[]>([[0, keys]]),
      Centroids: new Map<number, number[]>([[0, [0]]]),
      DistancesToCentroid: distances,
      DistanceKeys: keys,
      Metadata: {
        Metric: 'euclidean',
        Iterations: 1,
        Inertia: 0,
      },
    };
  }
}

describe('BaseClusterAlgorithm / IClusterAlgorithmDriver contracts & InProcessClusterDriver', () => {
  describe('ClassFactory registration and resolution (REQ-2.1.1, REQ-2.1.2)', () => {
    it('exports contracts and resolves InProcessClusterDriver via MJGlobal.Instance.ClassFactory', () => {
      EnsureClusterDriversRegistered();
      LoadInProcessClusterDriver();

      const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, IN_PROCESS_CLUSTER_DRIVER_KEY);
      expect(registration).toBeDefined();
      expect(registration?.SubClass).toBe(InProcessClusterDriver);

      const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess');
      expect(instance).toBeInstanceOf(InProcessClusterDriver);
      expect(instance).toBeInstanceOf(BaseClusterAlgorithm);
      expect(instance?.DriverKey).toBe('InProcess');

      const driverContract: IClusterAlgorithmDriver = instance!;
      expect(driverContract.Capabilities.SupportedAlgorithms).toEqual(['kmeans', 'dbscan']);
      expect(driverContract.Capabilities.SupportedMetrics).toEqual(['cosine', 'euclidean', 'dotproduct']);
      expect(driverContract.Capabilities.SupportsAutoK).toBe(true);
      expect(driverContract.Capabilities.SupportsStreaming).toBe(false);
      expect(driverContract.Capabilities.SupportsCancellation).toBe(true);
      expect(driverContract.Capabilities.SupportsDeterministicSeed).toBe(true);
      expect(driverContract.Capabilities.MaxRecommendedVectors).toBe(50_000);
      expect(driverContract.Capabilities.ExecutionMode).toBe('in-process');
    });

    it('does not allow custom driver keys to shadow InProcess and fails loudly on unregistered keys', async () => {
      const customDriver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, CUSTOM_DRIVER_KEY);
      expect(customDriver).toBeInstanceOf(CustomTestClusterDriver);
      expect(customDriver?.DriverKey).toBe(CUSTOM_DRIVER_KEY);

      const inProcess = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess');
      expect(inProcess).toBeInstanceOf(InProcessClusterDriver);

      const customResult = await customDriver!.Cluster([{ Key: 'v1', Vector: [1, 0] }], {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 1,
        DistanceMetric: 'euclidean',
      });
      expect(customResult.DistancesToCentroid).toBeInstanceOf(Float32Array);
      expect(customResult.DistanceKeys).toEqual(['v1']);

      expect(() => MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'NonExistentDriverKey')).toThrow(
        /RequiresSubclass/,
      );

      const missing = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'NonExistentDriverKey');
      expect(missing.Resolved).toBe(false);
      expect(missing.Instance).toBeNull();
      expect(missing.Reason).toContain('NonExistentDriverKey');
    });
  });

  describe('Direct SimpleVectorService parity for K-Means and DBSCAN (AC-2.1.2)', () => {
    it('produces identical Lloyd K-Means assignments, centroids, inertia, and silhouette score', async () => {
      const vectors = makeSyntheticVectors(10, 6, 3, 0.5, 99);
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess')!;

      for (const metric of ['euclidean', 'cosine'] as const) {
        const config: ClusterConfig = {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 3,
          DistanceMetric: metric,
          Seed: 42,
          SilhouetteSampleSize: 25,
        };

        const progressSteps: number[] = [];
        const context: ClusterDriverContext = {
          OnProgress: (progress) => progressSteps.push(progress),
        };

        const driverResult = await driver.Cluster(vectors, config, context);

        const directSvc = makeDirectService(vectors);
        const directResult = await directSvc.KMeansClusterAsync(3, 100, metric, 0.0001, {
          Seed: 42,
          SilhouetteSampleSize: 25,
          CollectTimings: true,
        });

        expect(driverResult.Clusters).toEqual(directResult.clusters);
        expect(driverResult.Centroids).toEqual(directResult.centroids);
        expect(driverResult.Metadata?.Metric).toBe(directResult.metadata?.metric);
        expect(driverResult.Metadata?.Iterations).toBe(directResult.metadata?.iterations);
        expect(driverResult.Metadata?.Inertia).toBe(directResult.metadata?.inertia);
        expect(driverResult.Metadata?.SilhouetteScore).toBe(directResult.metadata?.silhouetteScore);
        expect(driverResult.Metadata?.SilhouetteSampled).toBe(directResult.metadata?.silhouetteSampled);
        expect(driverResult.Metadata?.SilhouetteSampleSize).toBe(directResult.metadata?.silhouetteSampleSize);
        expect(driverResult.Metadata?.Seed).toBe(42);
        expect(progressSteps).toEqual([0, 1]);
      }
    });

    it('produces identical DBSCAN clusters, outliers, and silhouette metadata', async () => {
      const vectors: ClusterInputVector[] = [
        { Key: 'a1', Vector: [1, 0.01, 0] },
        { Key: 'a2', Vector: [1, -0.01, 0] },
        { Key: 'a3', Vector: [0.99, 0.02, 0] },
        { Key: 'b1', Vector: [0, 1, 0.01] },
        { Key: 'b2', Vector: [0.01, 1, -0.01] },
        { Key: 'b3', Vector: [-0.01, 0.99, 0.02] },
        { Key: 'outlier-1', Vector: [0, 0, 1] },
      ];
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess')!;

      const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'dbscan',
        Epsilon: 0.1,
        MinPoints: 3,
        DistanceMetric: 'cosine',
        Seed: 42,
      };

      const driverResult = await driver.Cluster(vectors, config);

      const directSvc = makeDirectService(vectors);
      const directResult = await directSvc.DBSCANClusterAsync(0.1, 3, 'cosine', undefined, {
        Seed: 42,
        CollectTimings: true,
      });

      expect(driverResult.Clusters).toEqual(directResult.clusters);
      expect(driverResult.Outliers).toEqual(directResult.outliers);
      expect(driverResult.Outliers).toContain('outlier-1');
      expect(driverResult.Metadata?.Metric).toBe(directResult.metadata?.metric);
      expect(driverResult.Metadata?.SilhouetteScore).toBe(directResult.metadata?.silhouetteScore);
      expect(driverResult.Metadata?.SilhouetteSampled).toBe(directResult.metadata?.silhouetteSampled);
      expect(driverResult.Metadata?.SilhouetteSampleSize).toBe(directResult.metadata?.silhouetteSampleSize);
      expect(driverResult.Metadata?.Seed).toBe(42);
    });

    it('matches X-Means and SuggestK auto-K execution when K is omitted or AutoK is enabled', async () => {
      const vectors = makeSyntheticVectors(15, 6, 4, 0.5, 321);
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess')!;

      const xmeansConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        K: undefined,
        AutoK: true,
        Strategy: 'xmeans',
        DistanceMetric: 'euclidean',
        Seed: 77,
      };
      const driverXMeans = await driver.Cluster(vectors, xmeansConfig);
      const directXMeans = makeDirectService(vectors).XMeansCluster('euclidean', {
        Seed: 77,
        CollectTimings: true,
      });
      expect(driverXMeans.Clusters).toEqual(directXMeans.clusters);
      expect(driverXMeans.Centroids).toEqual(directXMeans.centroids);

      const silConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        K: undefined,
        AutoK: true,
        Strategy: 'silhouette',
        MinK: 2,
        MaxK: 6,
        DistanceMetric: 'euclidean',
        Seed: 77,
      };
      const driverSil = await driver.Cluster(vectors, silConfig);
      expect(driverSil.Clusters.size).toBe(4);
    });
  });

  describe('Edge cases, cancellation, and config/context validation', () => {
    it('handles empty vectors and K > vector count cleanly without throwing', async () => {
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess')!;

      const emptyKMeans = await driver.Cluster([], {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 4,
        Seed: 12,
      });
      expect(emptyKMeans.Clusters.size).toBe(0);
      expect(emptyKMeans.Centroids?.size).toBe(0);
      expect(emptyKMeans.Metadata?.SilhouetteScore).toBe(0);
      expect(emptyKMeans.Metadata?.SilhouetteSampleSize).toBe(0);
      expect(emptyKMeans.Metadata?.Seed).toBe(12);

      const emptyDbscan = await driver.Cluster([], {
        ...DefaultClusterConfig(),
        Algorithm: 'dbscan',
      });
      expect(emptyDbscan.Clusters.size).toBe(0);
      expect(emptyDbscan.Outliers).toEqual([]);

      const clamped = await driver.Cluster([{ Key: 'only', Vector: [1, 2, 3] }], {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 5,
        DistanceMetric: 'euclidean',
        Seed: 12,
      });
      expect(clamped.Clusters.size).toBe(1);
      expect(clamped.Clusters.get(0)).toEqual(['only']);
    });

    it('rejects aborted AbortSignal, invalid context budgets, and invalid driver configs', async () => {
      const inProcess = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, 'InProcess')!;
      const custom = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(BaseClusterAlgorithm, CUSTOM_DRIVER_KEY)!;

      const controller = new AbortController();
      controller.abort(new Error('Caller aborted clustering run'));
      await expect(
        inProcess.Cluster([{ Key: 'v1', Vector: [1, 0] }], DefaultClusterConfig(), {
          AbortSignal: controller.signal,
        }),
      ).rejects.toThrow(/Caller aborted clustering run/);

      await expect(inProcess.Cluster([{ Key: 'v1', Vector: [1, 0] }], DefaultClusterConfig(), { TimeoutMs: 0 })).rejects.toThrow(/TimeoutMs/);

      await expect(inProcess.Cluster([{ Key: 'v1', Vector: [1, 0] }], DefaultClusterConfig(), { MaxComputeBudget: -5 })).rejects.toThrow(/MaxComputeBudget/);

      await expect(
        inProcess.Cluster([{ Key: 'v1', Vector: [1, 0] }], {
          ...DefaultClusterConfig(),
          Seed: Number.NaN,
        }),
      ).rejects.toThrow(/Seed/);

      await expect(
        inProcess.Cluster([{ Key: 'v1', Vector: [1, 0] }], {
          ...DefaultClusterConfig(),
          K: Number.POSITIVE_INFINITY,
        }),
      ).rejects.toThrow(/K must be a finite number/);

      await expect(
        custom.Cluster([{ Key: 'v1', Vector: [1, 0] }], {
          ...DefaultClusterConfig(),
          Algorithm: 'dbscan',
        }),
      ).rejects.toThrow(/does not support algorithm 'dbscan'/);

      await expect(
        custom.Cluster([{ Key: 'v1', Vector: [1, 0] }], {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          DistanceMetric: 'cosine',
        }),
      ).rejects.toThrow(/does not support distance metric 'cosine'/);
    });
  });
});
