import { describe, it, expect, vi, afterEach } from 'vitest';
import { ProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJClusterAnalysisClusterEntity, MJClusterAnalysisEntity } from '@memberjunction/core-entities';
import { CreateSeededRandom } from '@memberjunction/ai-vectors-memory';
import { ClusteringEngine } from '../ClusteringEngine';
import { InMemoryVectorSource } from '../adapters/InMemoryVectorSource';
import { ClusterConfig, ClusterInputVector, ClusterMetrics, DefaultClusterConfig } from '../types';

function makeClusteredDataset(count: number, dims: number, clusterCount: number, seed: number): ClusterInputVector[] {
  const rng = CreateSeededRandom(seed);
  const centers: number[][] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = 12 * (Math.floor(c / dims) + 1);
    centers.push(center);
  }
  const items: ClusterInputVector[] = [];
  for (let i = 0; i < count; i++) {
    const center = centers[i % clusterCount];
    items.push({
      Key: `rec-${i}`,
      Label: `Record ${i}`,
      Vector: center.map(val => val + (rng() - 0.5) * 0.6),
      Metadata: { group: i % clusterCount },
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

interface StoredClusterRecord {
  ClusterAnalysisID: string;
  ClusterIndex: number;
  Label: string | null;
  MemberCount: number;
  Color: string | null;
  IsUserEdited: boolean;
}

class InMemoryAnalysisStoreProvider extends ProviderBase {
  public readonly Analyses = new Map<string, StoredAnalysisRecord>();
  public readonly Clusters: StoredClusterRecord[] = [];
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
          if (!data.ID) {
            data.ID = `analysis-uuid-${this.nextId++}`;
          }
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
      const rowData: StoredClusterRecord = {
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
        Save: async () => {
          this.Clusters.push({ ...rowData });
          return true;
        },
      } as MJClusterAnalysisClusterEntity;
      return row as T;
    }
    throw new Error(`Unexpected entity requested: ${entityName}`);
  }

  protected override async GetMetadataInternal(): Promise<never> { throw new Error('Not used in test'); }
  public override async ExecuteGQL(): Promise<never> { throw new Error('Not used in test'); }
  protected override get AllowRefresh(): boolean { return false; }
  public override get InstanceConnectionString(): string { return 'mock://clustering-seed-test'; }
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

describe('ClusteringEngine Seed threading and persistence (REQ-1.1.3)', () => {
  const mockUser = new UserInfo(null, {
    ID: 'user-42',
    Name: 'Cluster Analyst',
    Email: 'analyst@example.com',
    Type: 'User',
    IsActive: true,
  });

  it('produces bit-for-bit identical cluster assignments, projected points, and silhouette metrics across repeated runs with the same Seed', async () => {
    const vectors = makeClusteredDataset(60, 6, 3, 555);
    const source = new InMemoryVectorSource(vectors);
    const engine = new ClusteringEngine();
    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      Seed: 42,
      NameClusters: false,
    };

    const run1 = await engine.RunPipeline(config, source, mockUser);
    const run2 = await engine.RunPipeline(config, source, mockUser);

    expect(run1.Config.Seed).toBe(42);
    expect(run1.Metrics.Seed).toBe(42);
    expect(run1.Metrics.SilhouetteSampled).toBe(false);
    expect(run1.Metrics.SilhouetteSampleSize).toBe(60);
    expect(run1.Points).toEqual(run2.Points);
    expect(run1.Clusters).toEqual(run2.Clusters);
    expect(run1.Metrics.SilhouetteScore).toBe(run2.Metrics.SilhouetteScore);
  });

  it('forwards SilhouetteSampleSize and marks SilhouetteSampled=true when record count exceeds sample cap', async () => {
    const vectors = makeClusteredDataset(3000, 4, 4, 888);
    const source = new InMemoryVectorSource(vectors);
    const engine = new ClusteringEngine();
    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 4,
      DistanceMetric: 'euclidean',
      MaxRecords: 5000,
      SkipProjection: true,
      Seed: 42,
      NameClusters: false,
    };

    const result = await engine.RunPipeline(config, source, mockUser);

    expect(result.Metrics.RecordCount).toBe(3000);
    expect(result.Metrics.SilhouetteSampled).toBe(true);
    expect(result.Metrics.SilhouetteSampleSize).toBe(2500);
    expect(result.Metrics.SilhouetteScore).toBeGreaterThan(0.5);
    expect(result.Metrics.Seed).toBe(42);
  });

  it('persists Seed and SilhouetteSampleSize to MJ: Cluster Analysis and reloads identically', async () => {
    const vectors = makeClusteredDataset(400, 5, 4, 999);
    const source = new InMemoryVectorSource(vectors);
    const engine = new ClusteringEngine();
    const provider = new InMemoryAnalysisStoreProvider();

    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      EntityName: 'MJ: Companies',
      EntityID: 'ent-companies-1',
      Algorithm: 'kmeans',
      K: 4,
      DistanceMetric: 'euclidean',
      MaxRecords: 1000,
      Seed: 42,
      SilhouetteSampleSize: 150,
      NameClusters: false,
    };

    const initialResult = await engine.RunPipeline(config, source, mockUser);
    expect(initialResult.Metrics.SilhouetteSampled).toBe(true);
    expect(initialResult.Metrics.SilhouetteSampleSize).toBe(150);

    const analysisID = await engine.SaveAnalysis(
      initialResult,
      config,
      { Name: 'Q4 Account Segmentation', UserID: mockUser.ID },
      mockUser,
      provider
    );
    expect(analysisID).toBeTruthy();

    const persistedRow = provider.Analyses.get(analysisID!)!;
    const savedConfig = JSON.parse(persistedRow.Configuration ?? '{}') as ClusterConfig;
    const savedMetrics = JSON.parse(persistedRow.Metrics ?? '{}') as ClusterMetrics;
    expect(savedConfig.Seed).toBe(42);
    expect(savedConfig.SilhouetteSampleSize).toBe(150);
    expect(savedMetrics.SilhouetteSampled).toBe(true);
    expect(savedMetrics.SilhouetteSampleSize).toBe(150);
    expect(savedMetrics.Seed).toBe(42);

    const reloadedConfig = await engine.LoadAnalysisConfig(analysisID!, mockUser, provider);
    expect(reloadedConfig).not.toBeNull();
    expect(reloadedConfig!.Seed).toBe(42);
    expect(reloadedConfig!.SilhouetteSampleSize).toBe(150);

    const rerunResult = await engine.ReloadAndRunAnalysis(analysisID!, source, mockUser, provider);
    expect(rerunResult).not.toBeNull();
    expect(rerunResult!.Points).toEqual(initialResult.Points);
    expect(rerunResult!.Clusters).toEqual(initialResult.Clusters);
    expect(rerunResult!.Metrics.SilhouetteScore).toBe(initialResult.Metrics.SilhouetteScore);
    expect(rerunResult!.Metrics.SilhouetteSampled).toBe(true);
    expect(rerunResult!.Metrics.SilhouetteSampleSize).toBe(150);
  });

  it('auto-generates and persists a Seed for unseeded K-Means runs so reloading reproduces exact clusters', async () => {
    const vectors = makeClusteredDataset(40, 4, 3, 123);
    const source = new InMemoryVectorSource(vectors);
    const engine = new ClusteringEngine();
    const provider = new InMemoryAnalysisStoreProvider();

    const unseededConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      NameClusters: false,
    };

    const result = await engine.RunPipeline(unseededConfig, source, mockUser);
    expect(typeof result.Config.Seed).toBe('number');
    expect(Number.isInteger(result.Config.Seed)).toBe(true);

    // Caller passes the original config (without Seed); SaveAnalysis still captures result.Config.Seed
    const analysisID = await engine.SaveAnalysis(
      result,
      unseededConfig,
      { Name: 'Auto-Seeded Run', UserID: mockUser.ID },
      mockUser,
      provider
    );
    expect(analysisID).toBeTruthy();

    const rerun = await engine.ReloadAndRunAnalysis(analysisID!, source, mockUser, provider);
    expect(rerun!.Config.Seed).toBe(result.Config.Seed);
    expect(rerun!.Points).toEqual(result.Points);
    expect(rerun!.Clusters).toEqual(result.Clusters);
    expect(rerun!.Metrics.SilhouetteScore).toBe(result.Metrics.SilhouetteScore);
  });

  it('deserializes legacy pre-seed MJ: Cluster Analysis records gracefully without errors', () => {
    const engine = new ClusteringEngine();
    const legacyConfigJson = JSON.stringify({
      EntityName: 'Contacts',
      Algorithm: 'kmeans',
      K: 5,
      DistanceMetric: 'cosine',
      MaxRecords: 200,
    });
    const legacyMetricsJson = JSON.stringify({
      SilhouetteScore: 0.61,
      ClusterCount: 5,
      ComputationTimeMs: 42,
      RecordCount: 200,
      OutlierCount: 0,
    });

    const parsedConfig = engine.ParsePersistedConfig(legacyConfigJson);
    expect(parsedConfig.EntityName).toBe('Contacts');
    expect(parsedConfig.K).toBe(5);
    expect(parsedConfig.Seed).toBeUndefined();
    expect(parsedConfig.SilhouetteSampleSize).toBeUndefined();

    const parsedMetrics = engine.ParsePersistedMetrics(legacyMetricsJson);
    expect(parsedMetrics.SilhouetteScore).toBe(0.61);
    expect(parsedMetrics.SilhouetteSampled).toBe(false);
    expect(parsedMetrics.SilhouetteSampleSize).toBeUndefined();
    expect(parsedMetrics.Seed).toBeUndefined();
  });

  it('rejects non-finite Seed values on RunPipeline', async () => {
    const vectors = makeClusteredDataset(10, 3, 2, 1);
    const engine = new ClusteringEngine();
    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      Seed: Number.NaN,
    };

    await expect(engine.RunPipeline(config, new InMemoryVectorSource(vectors), mockUser)).rejects.toThrow(
      /Seed must be a finite number/
    );
  });

  it('threads Seed through SuggestK and persists seeded DBSCAN runs without auto-seeding unseeded DBSCAN', async () => {
    const vectors = makeClusteredDataset(40, 4, 3, 321);
    const engine = new ClusteringEngine();

    const k1 = engine.SuggestK(vectors, 2, 5, 42);
    const k2 = engine.SuggestK(vectors, 2, 5, 42);
    expect(k1).toBe(k2);
    expect(k1).toBeGreaterThanOrEqual(2);

    const unseededDbscan = await engine.RunPipeline(
      {
        ...DefaultClusterConfig(),
        Algorithm: 'dbscan',
        Epsilon: 0.5,
        MinPoints: 3,
        DistanceMetric: 'euclidean',
        SkipProjection: true,
        NameClusters: false,
      },
      new InMemoryVectorSource(vectors),
      mockUser
    );
    expect(unseededDbscan.Config.Seed).toBeUndefined();
    expect(unseededDbscan.Metrics.Seed).toBeUndefined();

    const parsedEdgeConfig = engine.ParsePersistedConfig(
      JSON.stringify({ Algorithm: 'kmeans', K: 3, Seed: null, SilhouetteSampleSize: 999999 })
    );
    expect(parsedEdgeConfig.Seed).toBeUndefined();
    expect(parsedEdgeConfig.SilhouetteSampleSize).toBe(10000);
  });
});
