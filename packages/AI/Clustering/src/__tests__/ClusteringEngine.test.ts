import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { CreateSeededRandom } from '@memberjunction/ai-vectors-memory';
import {
  BaseClusterAlgorithm,
  ClusterConfig,
  ClusterDriverCapabilities,
  ClusterInputVector,
  ClusterMetrics,
  ClusteringEngine,
  ClusterNamer,
  DEFAULT_LARGE_SCALE_THRESHOLD,
  DEFAULT_REPRESENTATIVE_SAMPLE_SIZE,
  DEFAULT_UMAP_SAMPLE_SIZE,
  DefaultClusterConfig,
  DimensionalityReducer,
  EnsureClusterDriversRegistered,
  IClusterVectorSource,
  InMemoryVectorSource,
  InProcessClusterDriver,
  RemoteEMeansClusterDriver,
  VectorChunk,
  VectorClusterResult,
} from '../index';

function createTestUser(): UserInfo {
  return new UserInfo(null, {
    ID: 'engine-test-user',
    Name: 'Clustering Unit Tester',
    Email: 'unit@example.com',
    Type: 'User',
    IsActive: true,
  });
}

function makeSeparableVectors(perCluster: number, clusterCount: number, dims: number = 6, seed: number = 42): ClusterInputVector[] {
  const rng = CreateSeededRandom(seed);
  const vectors: ClusterInputVector[] = [];
  for (let c = 0; c < clusterCount; c++) {
    for (let i = 0; i < perCluster; i++) {
      const vec = new Array<number>(dims).fill(0);
      vec[c % dims] = 10;
      for (let d = 0; d < dims; d++) {
        vec[d] += (rng() - 0.5) * 0.2;
      }
      vectors.push({
        Key: `c${c}-${i}`,
        Label: `Cluster ${c} Member ${i}`,
        Vector: vec,
        Metadata: { cohort: c },
      });
    }
  }
  return vectors;
}

function registerTemporaryDriver(
  key: string,
  driver: BaseClusterAlgorithm,
  subClass: new () => BaseClusterAlgorithm,
): void {
  const cf = MJGlobal.Instance.ClassFactory;
  const origGetReg = cf.GetRegistration.bind(cf);
  const origGetAll = cf.GetAllRegistrations.bind(cf);
  const origCreate = cf.CreateInstance.bind(cf);

  vi.spyOn(cf, 'GetRegistration').mockImplementation((base, regKey) => {
    if (base === BaseClusterAlgorithm && regKey === key) {
      return {
        BaseClass: BaseClusterAlgorithm,
        RootClass: BaseClusterAlgorithm,
        SubClass: subClass,
        Key: key,
        Priority: 10,
      } as ReturnType<typeof origGetReg>;
    }
    return origGetReg(base, regKey);
  });

  vi.spyOn(cf, 'GetAllRegistrations').mockImplementation((base) => {
    const existing = origGetAll(base);
    if (base === BaseClusterAlgorithm) {
      return [
        ...existing,
        {
          BaseClass: BaseClusterAlgorithm,
          RootClass: BaseClusterAlgorithm,
          SubClass: subClass,
          Key: key,
          Priority: 10,
        } as ReturnType<typeof origGetReg>,
      ].filter((r): r is NonNullable<ReturnType<typeof origGetReg>> => Boolean(r));
    }
    return existing;
  });

  vi.spyOn(cf, 'CreateInstance').mockImplementation(<T>(
    base: Parameters<typeof origCreate>[0],
    regKey: string | null = null,
    ...args: Parameters<typeof origCreate>[2][]
  ): T | null => {
    if (base === BaseClusterAlgorithm && regKey === key) {
      return driver as T;
    }
    return origCreate<T>(base, regKey, ...args);
  });
}

describe('ClusteringEngine — Sampled UMAP, Centroid-Nearest Naming & Streaming Unit Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers built-in drivers via EnsureClusterDriversRegistered and exports streaming constants', () => {
    EnsureClusterDriversRegistered();
    expect(DEFAULT_UMAP_SAMPLE_SIZE).toBe(5_000);
    expect(DEFAULT_REPRESENTATIVE_SAMPLE_SIZE).toBe(12);
    expect(DEFAULT_LARGE_SCALE_THRESHOLD).toBe(50_000);
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, 'InProcess')?.SubClass).toBe(
      InProcessClusterDriver,
    );
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, 'RemoteEMeans')?.SubClass).toBe(
      RemoteEMeansClusterDriver,
    );
  });

  describe('Sampled UMAP projection (UmapSampleSize, ProjectionSampled, centroids)', () => {
    it('projects centroids + deterministic seeded sample when n > UmapSampleSize and strips synthetic centroid keys', async () => {
      const vectors = makeSeparableVectors(40, 3, 6, 101); // 120 points
      const reduceSpy = vi.spyOn(DimensionalityReducer.prototype, 'Reduce');
      const engine = new ClusteringEngine();
      const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 3,
        DistanceMetric: 'cosine',
        MaxRecords: 500,
        UmapSampleSize: 30,
        Seed: 77,
        NameClusters: false,
      };

      const resA = await engine.RunPipeline(config, new InMemoryVectorSource(vectors), createTestUser());
      const resB = await engine.RunPipeline(config, new InMemoryVectorSource(vectors), createTestUser());

      expect(reduceSpy).toHaveBeenCalledTimes(2);
      const passedMap = reduceSpy.mock.calls[0][0];
      expect(passedMap.size).toBe(33); // 30 sampled points + 3 cluster centroids
      const centroidKeys = Array.from(passedMap.keys()).filter((k) => k.startsWith('__mj_cluster_centroid__:'));
      expect(centroidKeys).toHaveLength(3);
      // Cosine metric L2-normalizes entries passed into UMAP alongside centroids
      for (const vec of passedMap.values()) {
        const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
        expect(norm).toBeCloseTo(1, 5);
      }

      expect(resA.Metrics.ProjectionSampled).toBe(true);
      expect(resA.Metrics.ProjectionSampleSize).toBe(30);
      expect(resA.Metrics.RecordCount).toBe(120);
      expect(resA.Points).toHaveLength(30);
      expect(resA.Points.some((p) => p.Key.startsWith('__mj_cluster_centroid__:'))).toBe(false);
      expect(resA.Clusters.reduce((acc, c) => acc + c.MemberCount, 0)).toBe(120);
      expect(resA.Points).toEqual(resB.Points);
    });

    it('keeps ProjectionSampled=false when n <= UmapSampleSize and omits projection when SkipProjection=true', async () => {
      const vectors = makeSeparableVectors(10, 2, 4, 15);
      const reduceSpy = vi.spyOn(DimensionalityReducer.prototype, 'Reduce');
      const engine = new ClusteringEngine();

      const unsampled = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'euclidean',
          UmapSampleSize: 25,
          Seed: 15,
        },
        new InMemoryVectorSource(vectors),
        createTestUser(),
      );
      expect(reduceSpy).toHaveBeenCalledTimes(1);
      expect(reduceSpy.mock.calls[0][0].size).toBe(20);
      expect(unsampled.Metrics.ProjectionSampled).toBe(false);
      expect(unsampled.Metrics.ProjectionSampleSize).toBe(20);

      reduceSpy.mockClear();
      const skipped = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'euclidean',
          UmapSampleSize: 5,
          SkipProjection: true,
          Seed: 15,
        },
        new InMemoryVectorSource(vectors),
        createTestUser(),
      );
      expect(reduceSpy).not.toHaveBeenCalled();
      expect(skipped.Metrics.ProjectionSampled).toBe(false);
      expect(skipped.Metrics.ProjectionSampleSize).toBe(0);
      expect(skipped.Metrics.StageTimingsMs?.UmapMs).toBe(0);
    });

    it('rejects non-finite or non-positive UmapSampleSize and RepresentativeSampleSize', async () => {
      const engine = new ClusteringEngine();
      const source = new InMemoryVectorSource(makeSeparableVectors(5, 2));

      await expect(
        engine.RunPipeline({ ...DefaultClusterConfig(), UmapSampleSize: -1 }, source, createTestUser()),
      ).rejects.toThrow(/UmapSampleSize/);

      await expect(
        engine.RunPipeline({ ...DefaultClusterConfig(), RepresentativeSampleSize: 0 }, source, createTestUser()),
      ).rejects.toThrow(/RepresentativeSampleSize/);
    });
  });

  describe('Centroid-nearest representative selection for LLM naming (buffered & streaming)', () => {
    it('feeds nearest-to-centroid representatives (not arbitrary slice order) in buffered KMeans and falls back cleanly for DBSCAN', async () => {
      const engine = new ClusteringEngine();
      const vectors: ClusterInputVector[] = [
        // Far outer ring placed symmetrically around [10, 0, 0] and [0, 0, 10] first in input order
        ...Array.from({ length: 20 }, (_, i) => {
          const sign = i % 2 === 0 ? 1 : -1;
          return {
            Key: `far-0-${i}`,
            Label: `Far 0 #${i}`,
            Vector: [10, sign * (4 + (i % 3) * 0.2), 0],
          };
        }),
        ...Array.from({ length: 20 }, (_, i) => {
          const sign = i % 2 === 0 ? 1 : -1;
          return {
            Key: `far-1-${i}`,
            Label: `Far 1 #${i}`,
            Vector: [0, sign * (4 + (i % 3) * 0.2), 10],
          };
        }),
        // True core near-centroid members placed at the end
        { Key: 'core-0-a', Label: 'Core Zero A', Vector: [10, 0.01, 0] },
        { Key: 'core-0-b', Label: 'Core Zero B', Vector: [10, 0.02, 0] },
        { Key: 'core-1-a', Label: 'Core One A', Vector: [0, 0.01, 10] },
        { Key: 'core-1-b', Label: 'Core One B', Vector: [0, 0.02, 10] },
      ];

      let receivedLabels: string[] = [];
      vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async (clusters, points, _user, _prompt, repCap) => {
        receivedLabels = points.map((p) => p.Label);
        expect(repCap).toBe(2);
        for (const c of clusters) {
          c.Label = `Cluster-${c.Index}`;
        }
      });

      await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'euclidean',
          UmapSampleSize: 10,
          RepresentativeSampleSize: 2,
          NameClusters: true,
          Seed: 42,
        },
        new InMemoryVectorSource(vectors),
        createTestUser(),
      );

      expect(receivedLabels).toHaveLength(4);
      expect(receivedLabels.every((l) => l.startsWith('Core '))).toBe(true);

      // DBSCAN has no centroids -> falls back to projected points without throwing
      let dbscanCount = 0;
      vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async (_clusters, points) => {
        dbscanCount = points.length;
      });
      await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'dbscan',
          Epsilon: 0.5,
          MinPoints: 2,
          DistanceMetric: 'cosine',
          NameClusters: true,
        },
        new InMemoryVectorSource(vectors.slice(0, 8)),
        createTestUser(),
      );
      expect(dbscanCount).toBe(8);
    });

    it('runs streaming Auto-K, sampled silhouette fallback, and second-pass label resolution in ClusterStream mode', async () => {
      class MockStreamingDriver extends BaseClusterAlgorithm {
        public LastK: number | undefined;

        public override get DriverKey(): string {
          return 'MockStreamingDriver';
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
        protected override async DoCluster(): Promise<VectorClusterResult> {
          throw new Error('Expected streaming execution');
        }
        public override async ClusterStream(
          vectorStream: AsyncIterable<VectorChunk>,
          config: ClusterConfig,
        ): Promise<VectorClusterResult> {
          this.ValidateStreamCall(config);
          this.LastK = config.K;
          const c0: string[] = [];
          const c1: string[] = [];
          const keys: string[] = [];
          const distances: number[] = [];
          for await (const chunk of vectorStream) {
            for (const item of chunk) {
              keys.push(item.Key);
              if (item.Vector[0] >= item.Vector[1]) {
                c0.push(item.Key);
                distances.push(Math.abs(item.Vector[1]));
              } else {
                c1.push(item.Key);
                distances.push(Math.abs(item.Vector[0]));
              }
            }
          }
          return {
            Clusters: new Map([
              [0, c0],
              [1, c1],
            ]),
            Centroids: new Map([
              [0, [10, 0]],
              [1, [0, 10]],
            ]),
            DistancesToCentroid: Float32Array.from(distances),
            DistanceKeys: keys,
            // Omit SilhouetteScore to exercise computeSampledSilhouetteFromReservoir
            Metadata: { Metric: config.DistanceMetric },
          };
        }
      }

      const driver = new MockStreamingDriver();
      registerTemporaryDriver('MockStreamingDriver', driver, MockStreamingDriver);

      const corpus: ClusterInputVector[] = [
        ...Array.from({ length: 60 }, (_, i) => ({
          Key: `a-${i}`,
          Label: `Alpha Outer ${i}`,
          Vector: [10, 2 + (i % 5) * 0.2],
          Metadata: { domain: 'alpha' },
        })),
        ...Array.from({ length: 60 }, (_, i) => ({
          Key: `b-${i}`,
          Label: `Beta Outer ${i}`,
          Vector: [2 + (i % 5) * 0.2, 10],
          Metadata: { domain: 'beta' },
        })),
        { Key: 'a-best', Label: 'Alpha Exact Core', Vector: [10, 0.001], Metadata: { domain: 'alpha' } },
        { Key: 'b-best', Label: 'Beta Exact Core', Vector: [0.001, 10], Metadata: { domain: 'beta' } },
      ];

      let namedSamples: string[] = [];
      vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async (clusters, points) => {
        namedSamples = points.map((p) => p.Label);
        for (const c of clusters) {
          c.Label = `Streamed ${c.Index}`;
        }
      });

      const engine = new ClusteringEngine();
      const result = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: undefined,
          AutoK: true,
          Strategy: 'xmeans',
          MinK: 2,
          MaxK: 4,
          DistanceMetric: 'euclidean',
          DriverKey: 'MockStreamingDriver',
          UmapSampleSize: 20,
          SilhouetteSampleSize: 30,
          RepresentativeSampleSize: 2,
          NameClusters: true,
          Seed: 9,
          DriverOptions: { BatchSize: 25 },
        },
        new InMemoryVectorSource(corpus),
        createTestUser(),
      );

      expect(driver.LastK).toBeGreaterThanOrEqual(2);
      expect(result.Metrics.DriverKey).toBe('MockStreamingDriver');
      expect(result.Metrics.RecordCount).toBe(corpus.length);
      expect(result.Metrics.ProjectionSampled).toBe(true);
      expect(result.Metrics.ProjectionSampleSize).toBe(20);
      expect(result.Metrics.SilhouetteSampled).toBe(true);
      expect(result.Metrics.SilhouetteScore).toBeGreaterThan(0.5);
      expect(namedSamples).toContain('Alpha Exact Core');
      expect(namedSamples).toContain('Beta Exact Core');
    });

    it('returns an empty result cleanly when CountVectors reports 0', async () => {
      class StubStreamDriver extends BaseClusterAlgorithm {
        public override get DriverKey(): string { return 'StubStreamEmpty'; }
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
        protected override async DoCluster(): Promise<VectorClusterResult> { throw new Error('unused'); }
        public override async ClusterStream(): Promise<VectorClusterResult> { throw new Error('Should not be called when CountVectors=0'); }
      }

      const driver = new StubStreamDriver();
      registerTemporaryDriver('StubStreamEmpty', driver, StubStreamDriver);

      const emptySource: IClusterVectorSource = {
        FetchVectors: async () => [],
        CountVectors: async () => 0,
        async *StreamVectors() {
          // empty
        },
      };

      const engine = new ClusteringEngine();
      const res = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 3,
          DistanceMetric: 'euclidean',
          LargeScaleDriverKey: 'StubStreamEmpty',
        },
        emptySource,
        createTestUser(),
      );

      expect(res.Metrics.RecordCount).toBe(0);
      expect(res.Metrics.ClusterCount).toBe(0);
      expect(res.Metrics.ProjectionSampled).toBe(false);
      expect(res.Metrics.ProjectionSampleSize).toBe(0);
      expect(res.Points).toEqual([]);
      expect(res.Clusters).toEqual([]);
    });
  });

  describe('ParsePersistedConfig and ParsePersistedMetrics', () => {
    it('clamps UmapSampleSize / RepresentativeSampleSize, redacts credentials, and parses ProjectionSampled metrics', () => {
      const engine = new ClusteringEngine();
      const parsedConfig = engine.ParsePersistedConfig(
        JSON.stringify({
          Algorithm: 'kmeans',
          AutoK: true,
          Strategy: 'xmeans',
          UmapSampleSize: 999_999,
          RepresentativeSampleSize: 500,
          MaxVectors: 120_000,
          DriverOptions: {
            ServiceUrl: 'https://user:secret@emeans.internal:8090/',
            ApiKey: 'super-secret-token',
            BatchSize: 2000,
            AllowedHosts: ['emeans.internal'],
          },
        }),
      );

      expect(parsedConfig.AutoK).toBe(true);
      expect(parsedConfig.UmapSampleSize).toBe(50_000);
      expect(parsedConfig.RepresentativeSampleSize).toBe(100);
      expect(parsedConfig.MaxVectors).toBe(120_000);
      expect(parsedConfig.DriverOptions?.ApiKey).toBeUndefined();
      expect(parsedConfig.DriverOptions?.ServiceUrl).toBeUndefined();
      expect(parsedConfig.DriverOptions?.AllowedHosts).toBeUndefined();
      expect(parsedConfig.DriverOptions?.AllowServiceUrlOverride).toBeUndefined();
      expect(parsedConfig.DriverOptions?.BatchSize).toBe(2000);

      const metrics: ClusterMetrics = engine.ParsePersistedMetrics(
        JSON.stringify({
          SilhouetteScore: 0.88,
          SilhouetteSampled: true,
          SilhouetteSampleSize: 2500,
          ClusterCount: 5,
          ComputationTimeMs: 420,
          RecordCount: 100_000,
          OutlierCount: 0,
          ProjectionSampled: true,
          ProjectionSampleSize: 5000,
          DriverKey: 'RemoteEMeans',
          StageTimingsMs: {
            FetchMs: 50,
            ClusterMs: 250,
            SilhouetteMs: 30,
            UmapMs: 80,
            NamingMs: 10,
            TotalMs: 420,
          },
        }),
      );

      expect(metrics.ProjectionSampled).toBe(true);
      expect(metrics.ProjectionSampleSize).toBe(5000);
      expect(metrics.DriverKey).toBe('RemoteEMeans');
      expect(metrics.StageTimingsMs?.UmapMs).toBe(80);

      // Legacy records default ProjectionSampled cleanly
      const legacy = engine.ParsePersistedMetrics(null);
      expect(legacy.ProjectionSampled).toBe(false);
      expect(legacy.ProjectionSampleSize).toBeUndefined();
    });
  });
});
