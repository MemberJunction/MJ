import { describe, it, expect, vi, afterEach } from 'vitest';
import { ProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJClusterAnalysisClusterEntity, MJClusterAnalysisEntity } from '@memberjunction/core-entities';
import { CreateSeededRandom } from '@memberjunction/ai-vectors-memory';
import { ClusteringEngine } from '../ClusteringEngine';
import { ClusterNamer } from '../ClusterNamer';
import { InMemoryVectorSource } from '../adapters/InMemoryVectorSource';
import { ClusterConfig, ClusterInputVector, ClusterMetrics, DefaultClusterConfig } from '../types';
import { RunStageBenchmarks } from '../../benchmarks/stage-timings.mjs';

function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  return vec.map((v) => v / norm);
}

function makeSyntheticClusters(
  count: number,
  dims: number,
  clusterCount: number,
  spread: number,
  seed: number,
  unitNormalize: boolean = false,
): ClusterInputVector[] {
  const rng = CreateSeededRandom(seed);
  const centers: number[][] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = unitNormalize ? 1 : 12 * (Math.floor(c / dims) + 1);
    centers.push(unitNormalize ? normalizeVector(center) : center);
  }
  const items: ClusterInputVector[] = [];
  for (let i = 0; i < count; i++) {
    const center = centers[i % clusterCount];
    const vec = center.map((v) => v + (rng() - 0.5) * spread);
    items.push({
      Key: `vec-${i}`,
      Label: `Item ${i}`,
      Vector: unitNormalize ? normalizeVector(vec) : vec,
      Metadata: { cohort: i % clusterCount },
    });
  }
  return items;
}

interface StoredAnalysisRecord {
  ID: string;
  Name: string;
  UserID: string;
  EntityID: string | null;
  Algorithm: MJClusterAnalysisEntity['Algorithm'];
  Configuration: string | null;
  Metrics: string | null;
  ProjectedPoints: string | null;
  ViewportState: string | null;
  Status: MJClusterAnalysisEntity['Status'];
}

interface StoredClusterRowRecord {
  ClusterAnalysisID: string;
  ClusterIndex: number;
  Label: string | null;
  MemberCount: number;
  Color: string | null;
  IsUserEdited: boolean;
}

class InMemoryAnalysisStore extends ProviderBase {
  public readonly Analyses = new Map<string, StoredAnalysisRecord>();
  private nextId = 1;

  public override async GetEntityObject<T>(entityName: string): Promise<T> {
    if (entityName === 'MJ: Cluster Analysis') {
      const data: StoredAnalysisRecord = {
        ID: '',
        Name: '',
        UserID: '',
        EntityID: null,
        Algorithm: 'KMeans',
        Configuration: null,
        Metrics: null,
        ProjectedPoints: null,
        ViewportState: null,
        Status: 'Complete',
      };
      const entity = {
        get ID() { return data.ID; },
        set ID(v: string) { data.ID = v; },
        get Name() { return data.Name; },
        set Name(v: string) { data.Name = v; },
        get UserID() { return data.UserID; },
        set UserID(v: string) { data.UserID = v; },
        get EntityID() { return data.EntityID; },
        set EntityID(v: string | null) { data.EntityID = v; },
        get Algorithm() { return data.Algorithm; },
        set Algorithm(v: MJClusterAnalysisEntity['Algorithm']) { data.Algorithm = v; },
        get Configuration() { return data.Configuration; },
        set Configuration(v: string | null) { data.Configuration = v; },
        get Metrics() { return data.Metrics; },
        set Metrics(v: string | null) { data.Metrics = v; },
        get ProjectedPoints() { return data.ProjectedPoints; },
        set ProjectedPoints(v: string | null) { data.ProjectedPoints = v; },
        get ViewportState() { return data.ViewportState; },
        set ViewportState(v: string | null) { data.ViewportState = v; },
        get Status() { return data.Status; },
        set Status(v: MJClusterAnalysisEntity['Status']) { data.Status = v; },
        LatestResult: null,
        Save: async () => {
          if (!data.ID) data.ID = `auto-k-analysis-${this.nextId++}`;
          this.Analyses.set(data.ID, { ...data });
          return true;
        },
        Load: async (id: string) => {
          const found = this.Analyses.get(id);
          if (!found) return false;
          Object.assign(data, found);
          return true;
        },
      } as MJClusterAnalysisEntity;
      return entity as T;
    }
    if (entityName === 'MJ: Cluster Analysis Clusters') {
      const rowData: StoredClusterRowRecord = {
        ClusterAnalysisID: '',
        ClusterIndex: 0,
        Label: null,
        MemberCount: 0,
        Color: null,
        IsUserEdited: false,
      };
      const row = {
        get ClusterAnalysisID() { return rowData.ClusterAnalysisID; },
        set ClusterAnalysisID(v: string) { rowData.ClusterAnalysisID = v; },
        get ClusterIndex() { return rowData.ClusterIndex; },
        set ClusterIndex(v: number) { rowData.ClusterIndex = v; },
        get Label() { return rowData.Label; },
        set Label(v: string | null) { rowData.Label = v; },
        get MemberCount() { return rowData.MemberCount; },
        set MemberCount(v: number) { rowData.MemberCount = v; },
        get Color() { return rowData.Color; },
        set Color(v: string | null) { rowData.Color = v; },
        get IsUserEdited() { return rowData.IsUserEdited; },
        set IsUserEdited(v: boolean) { rowData.IsUserEdited = v; },
        LatestResult: null,
        Save: async () => true,
      } as MJClusterAnalysisClusterEntity;
      return row as T;
    }
    throw new Error(`Unexpected entity requested: ${entityName}`);
  }

  protected override async GetMetadataInternal(): Promise<never> { throw new Error('Not used in test'); }
  public override async ExecuteGQL(): Promise<never> { throw new Error('Not used in test'); }
  protected override get AllowRefresh(): boolean { return false; }
  public override get InstanceConnectionString(): string { return 'mock://auto-k-test'; }
  public override async RunView<T>(): Promise<RunViewResult<T>> { throw new Error('Not used in test'); }
  public override async RunViews<T>(): Promise<RunViewResult<T>[]> { throw new Error('Not used in test'); }
  public override async Save(): Promise<never> { throw new Error('Not used in test'); }
  public override async Delete(): Promise<never> { throw new Error('Not used in test'); }
  public override async Load(): Promise<never> { throw new Error('Not used in test'); }
  public override async RunReport(): Promise<never> { throw new Error('Not used in test'); }
  public override async RunQuery(): Promise<never> { throw new Error('Not used in test'); }
  public override async RunQueries(): Promise<never> { throw new Error('Not used in test'); }
  public override async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
  public override async SetRecordFavoriteStatus(): Promise<void> { return; }
  public override async GetRecordDependencies(): Promise<never[]> { return []; }
  public override async GetRecordDuplicates(): Promise<never> { throw new Error('Not used in test'); }
  public override async MergeRecords(): Promise<never> { throw new Error('Not used in test'); }
  public override async GetEntityRecordName(): Promise<string> { return ''; }
  public override async GetEntityRecordNames(): Promise<never[]> { return []; }
  public override async CreateTransactionGroup(): Promise<never> { throw new Error('Not used in test'); }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ClusteringEngine.SuggestK with sampled silhouette & strategies (REQ-1.2.1)', () => {
  it('defaults to sampled silhouette and accurately recovers true cluster count on synthetic datasets', () => {
    const engine = new ClusteringEngine();

    for (const trueK of [3, 4, 5]) {
      const vectors = makeSyntheticClusters(trueK * 30, 8, trueK, 0.8, 200 + trueK);
      const suggestedDefault = engine.SuggestK(vectors, { MinK: 2, MaxK: 8, Seed: 42 });
      const suggestedExplicit = engine.SuggestK(vectors, { Strategy: 'silhouette', MinK: 2, MaxK: 8, Seed: 42 });
      expect(suggestedDefault).toBe(trueK);
      expect(suggestedExplicit).toBe(trueK);
    }
  });

  it('supports legacy elbow strategy, deterministic Seed, bounded SampleSize, and edge cases', () => {
    const engine = new ClusteringEngine();
    const vectors = makeSyntheticClusters(3000, 4, 4, 0.8, 555);

    const k1 = engine.SuggestK(vectors, { Strategy: 'silhouette', MinK: 2, MaxK: 6, SampleSize: 250, Seed: 42 });
    const k2 = engine.SuggestK(vectors, { Strategy: 'silhouette', MinK: 2, MaxK: 6, SampleSize: 250, Seed: 42 });
    expect(k1).toBe(4);
    expect(k2).toBe(4);

    const elbowK = engine.SuggestK(vectors.slice(0, 120), 2, 7, 42, { Strategy: 'elbow' });
    expect(elbowK).toBeGreaterThanOrEqual(2);
    expect(elbowK).toBeLessThanOrEqual(7);

    const xmeansK = engine.SuggestK(vectors.slice(0, 120), { Strategy: 'xmeans', Seed: 42 });
    expect(xmeansK).toBe(4);

    expect(engine.SuggestK(vectors.slice(0, 2))).toBe(1);
    const identical = Array.from({ length: 10 }, (_, i) => ({ Key: `id-${i}`, Vector: [1, 2, 3] }));
    expect(engine.SuggestK(identical, { Strategy: 'silhouette', Seed: 1 })).toBe(1);
    expect(() => engine.SuggestK(vectors.slice(0, 10), { Seed: Number.NaN })).toThrow(/finite number/);
  });
});

describe('ClusteringEngine X-means AutoK when K is omitted (REQ-1.2.2)', () => {
  const mockUser = new UserInfo(null, {
    ID: 'analyst-1',
    Name: 'Product Analyst',
    Email: 'analyst@example.com',
    Type: 'User',
    IsActive: true,
  });

  it('runs without picking K when K is omitted, AutoK is true, or Strategy is xmeans', async () => {
    const engine = new ClusteringEngine();
    const vectors4 = makeSyntheticClusters(120, 8, 4, 0.7, 303);
    const source4 = new InMemoryVectorSource(vectors4);

    // 1. Omitting K entirely
    const omittedKConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      DistanceMetric: 'euclidean',
      SkipProjection: true,
      Seed: 123,
    };
    delete omittedKConfig.K;
    const omittedRes = await engine.RunPipeline(omittedKConfig, source4, mockUser);
    expect(omittedRes.Clusters.length).toBe(4);
    expect(omittedRes.Metrics.ClusterCount).toBe(4);

    // 2. Explicit AutoK=true + Strategy='xmeans'
    const autoRes = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        AutoK: true,
        Strategy: 'xmeans',
        DistanceMetric: 'euclidean',
        SkipProjection: true,
        Seed: 123,
      },
      source4,
      mockUser,
    );
    expect(autoRes.Clusters.length).toBe(4);

    // 3. Single cohesive cluster stops at K=1 without over-splitting
    const singleCluster = makeSyntheticClusters(60, 4, 1, 1.0, 404);
    const singleRes = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        AutoK: true,
        Strategy: 'xmeans',
        DistanceMetric: 'euclidean',
        SkipProjection: true,
        Seed: 42,
      },
      new InMemoryVectorSource(singleCluster),
      mockUser,
    );
    expect(singleRes.Clusters.length).toBe(1);

    // 4. High-dimensional unit vectors (d >= 384) split accurately under cosine
    const highDim = makeSyntheticClusters(90, 384, 3, 0.05, 505, true);
    const highDimRes = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        K: undefined,
        AutoK: true,
        DistanceMetric: 'cosine',
        SkipProjection: true,
        Seed: 42,
      },
      new InMemoryVectorSource(highDim),
      mockUser,
    );
    expect(highDimRes.Clusters.length).toBe(3);
  });

  it('persists and reloads AutoK configuration cleanly without restoring default K=4', async () => {
    const engine = new ClusteringEngine();
    const provider = new InMemoryAnalysisStore();
    const vectors = makeSyntheticClusters(90, 6, 3, 0.7, 606);
    const source = new InMemoryVectorSource(vectors);

    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      K: undefined,
      AutoK: true,
      Strategy: 'xmeans',
      MinK: 1,
      MaxK: 12,
      DistanceMetric: 'euclidean',
      SkipProjection: true,
      Seed: 77,
    };

    const initial = await engine.RunPipeline(config, source, mockUser);
    expect(initial.Clusters.length).toBe(3);

    const analysisID = await engine.SaveAnalysis(
      initial,
      config,
      { Name: 'AutoK Persistence Check', UserID: mockUser.ID },
      mockUser,
      provider,
    );
    expect(analysisID).toBeTruthy();

    const loadedConfig = await engine.LoadAnalysisConfig(analysisID!, mockUser, provider);
    expect(loadedConfig?.AutoK).toBe(true);
    expect(loadedConfig?.Strategy).toBe('xmeans');
    expect(loadedConfig?.K).toBeUndefined();
    expect(loadedConfig?.MinK).toBe(1);
    expect(loadedConfig?.MaxK).toBe(12);

    const rerun = await engine.ReloadAndRunAnalysis(analysisID!, source, mockUser, provider);
    expect(rerun?.Clusters.length).toBe(3);
    expect(rerun?.Clusters).toEqual(initial.Clusters);
  });
});

describe('ClusteringEngine per-stage latency instrumentation (REQ-1.2.3)', () => {
  it('records StageTimingsMs (FetchMs, ClusterMs, SilhouetteMs, UmapMs, NamingMs, TotalMs) on every run', async () => {
    const engine = new ClusteringEngine();
    const vectors = makeSyntheticClusters(60, 6, 3, 0.7, 707);

    // Delay FetchVectors slightly and spy on ClusterNamer.prototype.NameClusters to verify FetchMs and NamingMs
    const delayedSource = {
      FetchVectors: async () => {
        await new Promise((resolve) => setTimeout(resolve, 12));
        return vectors;
      },
    };
    vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12));
    });

    const result = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        K: 3,
        DistanceMetric: 'euclidean',
        SkipProjection: false,
        NameClusters: true,
        Seed: 42,
      },
      delayedSource,
    );

    const timings = result.Metrics.StageTimingsMs;
    expect(timings).toBeDefined();
    expect(timings!.FetchMs).toBeGreaterThanOrEqual(10);
    expect(timings!.ClusterMs).toBeGreaterThanOrEqual(0);
    expect(timings!.SilhouetteMs).toBeGreaterThanOrEqual(0);
    expect(timings!.UmapMs).toBeGreaterThan(0);
    expect(timings!.NamingMs).toBeGreaterThanOrEqual(10);
    expect(timings!.TotalMs).toBeGreaterThanOrEqual(
      timings!.FetchMs + timings!.ClusterMs + timings!.SilhouetteMs + timings!.UmapMs + timings!.NamingMs - 1,
    );

    // Verify SkipProjection=true zeroes UmapMs and SkipNaming zeroes NamingMs
    const skippedRes = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        K: 3,
        DistanceMetric: 'euclidean',
        SkipProjection: true,
        NameClusters: false,
        Seed: 42,
      },
      new InMemoryVectorSource(vectors),
    );
    expect(skippedRes.Metrics.StageTimingsMs?.UmapMs).toBe(0);
    expect(skippedRes.Metrics.StageTimingsMs?.NamingMs).toBe(0);

    // Empty vectors still emit StageTimingsMs
    const emptyRes = await engine.RunPipeline(DefaultClusterConfig(), new InMemoryVectorSource([]));
    expect(emptyRes.Metrics.StageTimingsMs).toBeDefined();
    expect(emptyRes.Metrics.StageTimingsMs?.ClusterMs).toBe(0);
    expect(emptyRes.Metrics.StageTimingsMs?.TotalMs).toBeGreaterThanOrEqual(0);

    // ParsePersistedMetrics preserves StageTimingsMs and handles legacy metrics without it
    const roundTripped: ClusterMetrics = engine.ParsePersistedMetrics(JSON.stringify(result.Metrics));
    expect(roundTripped.StageTimingsMs).toEqual(result.Metrics.StageTimingsMs);
    const legacyParsed = engine.ParsePersistedMetrics(JSON.stringify({ SilhouetteScore: 0.7, ClusterCount: 3 }));
    expect(legacyParsed.StageTimingsMs).toBeUndefined();
  });
});

describe('Repeatable n=500 / 5K / 50K stage benchmark harness (REQ-1.2.4)', () => {
  it('executes fetch, cluster, silhouette, UMAP, and naming stages across 500, 5K, and 50K and emits structured telemetry', async () => {
    // Use real UMAP at n=500 and fast deterministic projection above 500 inside unit tests
    // so routine `pnpm test` runs rapidly while standalone `stage-timings.mjs` profiles full UMAP.
    const report = await RunStageBenchmarks({
      Sizes: [500, 5000, 50000],
      Dimensions: 8,
      ClusterCount: 5,
      Seed: 42,
      SilhouetteSampleSize: 2500,
      NamingMode: 'simulated',
      ProjectorOverride: (vectorMap: Map<string, number[]>) => {
        const out = new Map<string, number[]>();
        vectorMap.forEach((vec, key) => {
          out.set(key, [vec[0] * 50 + 500, vec[1] * 50 + 500]);
        });
        return out;
      },
    });

    expect(report.schemaVersion).toBe('1.0');
    expect(report.runs).toHaveLength(3);
    expect(report.runs.map((r: { n: number }) => r.n)).toEqual([500, 5000, 50000]);

    for (const run of report.runs) {
      expect(run.k).toBe(5);
      expect(run.stageTimingsMs.fetchMs).toBeGreaterThanOrEqual(0);
      expect(run.stageTimingsMs.clusterMs).toBeGreaterThanOrEqual(0);
      expect(run.stageTimingsMs.silhouetteMs).toBeGreaterThanOrEqual(0);
      expect(run.stageTimingsMs.umapMs).toBeGreaterThanOrEqual(0);
      expect(run.stageTimingsMs.namingMs).toBeGreaterThanOrEqual(0);
      expect(run.stageTimingsMs.totalMs).toBeGreaterThan(0);
      if (run.n > 2500) {
        expect(run.silhouetteSampled).toBe(true);
        expect(run.silhouetteSampleSize).toBe(2500);
      } else {
        expect(run.silhouetteSampled).toBe(false);
        expect(run.silhouetteSampleSize).toBe(run.n);
      }
    }
  });
});
