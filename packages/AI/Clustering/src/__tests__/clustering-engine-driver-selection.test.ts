import { describe, it, expect, vi, afterEach } from 'vitest';
import { ProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJClusterAnalysisClusterEntity, MJClusterAnalysisEntity } from '@memberjunction/core-entities';
import { ClassRegistration, MJGlobal, RegisterClass } from '@memberjunction/global';
import { CreateSeededRandom, SimpleVectorService, VectorEntry } from '@memberjunction/ai-vectors-memory';
import {
  BaseClusterAlgorithm,
  ClusterDriverCapabilities,
  ClusterDriverContext,
  ClusteringEngine,
  ClusterNamer,
  DEFAULT_LARGE_SCALE_DRIVER_KEY,
  DEFAULT_LARGE_SCALE_THRESHOLD,
  DimensionalityReducer,
  EnsureClusterDriversRegistered,
  IN_PROCESS_CLUSTER_DRIVER_KEY,
  InMemoryVectorSource,
  InProcessClusterDriver,
  VectorClusterResult,
} from '../index';
import { ClusterConfig, ClusterInputVector, DefaultClusterConfig } from '../types';

function makeSyntheticVectors(
  perCluster: number,
  dims: number,
  clusterCount: number,
  spread: number,
  seed: number,
): ClusterInputVector[] {
  const rng = CreateSeededRandom(seed);
  const vectors: ClusterInputVector[] = [];
  for (let c = 0; c < clusterCount; c++) {
    const center = new Array<number>(dims).fill(0);
    center[c % dims] = 10 * (Math.floor(c / dims) + 1);
    for (let i = 0; i < perCluster; i++) {
      vectors.push({
        Key: `c${c}-item-${i}`,
        Label: `Cohort ${c} Item ${i}`,
        Vector: center.map((val) => val + (rng() - 0.5) * spread),
        Metadata: { cohort: c },
      });
    }
  }
  return vectors;
}

class DeterministicKMeansLargeDriver extends BaseClusterAlgorithm {
  public readonly RecordedCalls: Array<{
    VectorCount: number;
    Algorithm: ClusterConfig['Algorithm'];
    Metric: ClusterConfig['DistanceMetric'];
    Context?: ClusterDriverContext;
  }> = [];

  constructor(
    private readonly key: string,
    private readonly capabilities: ClusterDriverCapabilities,
  ) {
    super();
  }

  public override get DriverKey(): string {
    return this.key;
  }

  public override get Capabilities(): ClusterDriverCapabilities {
    return this.capabilities;
  }

  protected override async DoCluster(
    vectors: readonly ClusterInputVector[],
    config: ClusterConfig,
    context?: ClusterDriverContext,
  ): Promise<VectorClusterResult> {
    this.RecordedCalls.push({
      VectorCount: vectors.length,
      Algorithm: config.Algorithm,
      Metric: config.DistanceMetric,
      Context: context,
    });
    context?.OnProgress?.(0, `Dispatching to ${this.key}`);

    const k = Math.min(Math.max(1, config.K ?? 2), Math.max(1, vectors.length));
    const clusters = new Map<number, string[]>();
    for (let idx = 0; idx < vectors.length; idx++) {
      const bucket = idx % k;
      const existing = clusters.get(bucket) ?? [];
      existing.push(vectors[idx].Key);
      clusters.set(bucket, existing);
    }

    context?.OnProgress?.(1, `${this.key} complete`);
    return {
      Clusters: clusters,
      Metadata: {
        Metric: config.DistanceMetric,
        Iterations: 3,
        Inertia: 1.25,
        SilhouetteScore: 0.81,
        SilhouetteSampled: vectors.length > 2500,
        SilhouetteSampleSize: Math.min(vectors.length, config.SilhouetteSampleSize ?? 2500),
        ClusterDurationMs: 4.5,
        SilhouetteDurationMs: 1.5,
        ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
      },
    };
  }
}

interface OverlayEntry {
  Driver: BaseClusterAlgorithm;
  Priority: number;
}

/**
 * Strongly-typed spy overlay over `MJGlobal.Instance.ClassFactory` so individual tests
 * can simulate registered vs unregistered large-scale drivers deterministically without
 * mutating private ClassFactory fields or leaking registrations across tests.
 */
function installDriverOverlay(entries: readonly OverlayEntry[]): void {
  const cf = MJGlobal.Instance.ClassFactory;
  const origGetRegistration = cf.GetRegistration.bind(cf);
  const origGetAllRegistrations = cf.GetAllRegistrations.bind(cf);
  const origCreateInstance = cf.CreateInstance.bind(cf);
  const origTryCreateInstance = cf.TryCreateInstance.bind(cf);

  const byKey = new Map<string, { Entry: OverlayEntry; Reg: ClassRegistration }>();
  for (const entry of entries) {
    const reg = new ClassRegistration();
    reg.BaseClass = BaseClusterAlgorithm;
    reg.RootClass = BaseClusterAlgorithm;
    reg.SubClass = entry.Driver.constructor;
    reg.Key = entry.Driver.DriverKey;
    reg.Priority = entry.Priority;
    byKey.set(entry.Driver.DriverKey.trim().toLowerCase(), { Entry: entry, Reg: reg });
  }

  type ClassTarget = Parameters<typeof origGetRegistration>[0];
  type FactoryArg = Parameters<typeof origCreateInstance>[2];

  vi.spyOn(cf, 'GetRegistration').mockImplementation((baseClass, key) => {
    if (baseClass === BaseClusterAlgorithm && typeof key === 'string') {
      const hit = byKey.get(key.trim().toLowerCase());
      if (hit) {
        return hit.Reg;
      }
      if (key.trim().toLowerCase() === IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()) {
        return origGetRegistration(baseClass, key);
      }
      return null;
    }
    return origGetRegistration(baseClass, key);
  });

  vi.spyOn(cf, 'GetAllRegistrations').mockImplementation((baseClass, key) => {
    if (baseClass === BaseClusterAlgorithm) {
      if (typeof key === 'string') {
        const hit = byKey.get(key.trim().toLowerCase());
        return hit ? [hit.Reg] : key.trim().toLowerCase() === IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase() ? origGetAllRegistrations(baseClass, key) : [];
      }
      const inProcessRegs = origGetAllRegistrations(baseClass, IN_PROCESS_CLUSTER_DRIVER_KEY);
      return [...inProcessRegs, ...Array.from(byKey.values(), (v) => v.Reg)];
    }
    return origGetAllRegistrations(baseClass, key);
  });

  vi.spyOn(cf, 'CreateInstance').mockImplementation(<T>(baseClass: ClassTarget, key: string | null = null, ...params: FactoryArg[]): T | null => {
    if (baseClass === BaseClusterAlgorithm && typeof key === 'string') {
      const hit = byKey.get(key.trim().toLowerCase());
      if (hit) {
        return hit.Entry.Driver as T;
      }
      if (key.trim().toLowerCase() !== IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()) {
        throw new Error(cf.DescribeMissingRegistration(baseClass, key));
      }
    }
    return origCreateInstance<T>(baseClass, key, ...params);
  });

  vi.spyOn(cf, 'TryCreateInstance').mockImplementation(<T>(baseClass: ClassTarget, key: string | null = null, ...params: FactoryArg[]) => {
    if (baseClass === BaseClusterAlgorithm && typeof key === 'string') {
      const hit = byKey.get(key.trim().toLowerCase());
      if (hit) {
        return { Resolved: true, Instance: hit.Entry.Driver as T };
      }
      if (key.trim().toLowerCase() !== IN_PROCESS_CLUSTER_DRIVER_KEY.toLowerCase()) {
        return { Resolved: false, Instance: null, Reason: cf.DescribeMissingRegistration(baseClass, key) };
      }
    }
    return origTryCreateInstance<T>(baseClass, key, ...params);
  });
}

interface StoredAnalysisRow {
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

interface StoredClusterRow {
  ClusterAnalysisID: string;
  ClusterIndex: number;
  Label: string | null;
  MemberCount: number;
  Color: string | null;
  IsUserEdited: boolean;
}

class InMemoryPersistenceProvider extends ProviderBase {
  public readonly Analyses = new Map<string, StoredAnalysisRow>();
  public readonly ClusterRows: StoredClusterRow[] = [];
  private nextId = 1;

  public override async GetEntityObject<T>(entityName: string): Promise<T> {
    if (entityName === 'MJ: Cluster Analysis') {
      const data: StoredAnalysisRow = {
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
            data.ID = `analysis-${this.nextId++}`;
          }
          this.Analyses.set(data.ID, { ...data });
          return true;
        },
        Load: async (id: string) => {
          const found = this.Analyses.get(id);
          if (!found) {
            return false;
          }
          Object.assign(data, found);
          return true;
        },
      } as MJClusterAnalysisEntity;
      return entity as T;
    }

    if (entityName === 'MJ: Cluster Analysis Clusters') {
      const rowData: StoredClusterRow = {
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
          this.ClusterRows.push({ ...rowData });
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
  public override get InstanceConnectionString(): string { return 'mock://driver-selection-test'; }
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

const REMOTE_TEST_DRIVER_KEY = 'RealClassFactoryTestLargeDriver';

@RegisterClass(BaseClusterAlgorithm, REMOTE_TEST_DRIVER_KEY)
class RealClassFactoryTestLargeDriver extends DeterministicKMeansLargeDriver {
  constructor() {
    super(REMOTE_TEST_DRIVER_KEY, {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: true,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ClusteringEngine ClassFactory driver resolution (REQ-2.2.1)', () => {
  it('defaults to InProcess below or at LargeScaleThreshold and falls back to InProcess above threshold when no large-scale driver is registered', () => {
    installDriverOverlay([]);
    EnsureClusterDriversRegistered();

    const engine = new ClusteringEngine();
    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      LargeScaleThreshold: 500,
    };

    expect(DEFAULT_LARGE_SCALE_THRESHOLD).toBe(50_000);
    expect(DEFAULT_LARGE_SCALE_DRIVER_KEY).toBe('RemoteEMeans');

    const smallDriver = engine.ResolveDriver(config, 100);
    expect(smallDriver).toBeInstanceOf(InProcessClusterDriver);
    expect(smallDriver.DriverKey).toBe('InProcess');

    const boundaryDriver = engine.ResolveDriver(config, 500);
    expect(boundaryDriver.DriverKey).toBe('InProcess');

    const aboveThresholdFallback = engine.ResolveDriver(config, 501);
    expect(aboveThresholdFallback).toBeInstanceOf(InProcessClusterDriver);
    expect(aboveThresholdFallback.DriverKey).toBe('InProcess');
  });

  it('routes runs exceeding LargeScaleThreshold to registered RemoteEMeans or configured LargeScaleDriverKey while keeping <= threshold on InProcess', async () => {
    const remoteDriver = new DeterministicKMeansLargeDriver('RemoteEMeans', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: true,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });
    const customLargeDriver = new DeterministicKMeansLargeDriver('CustomDistributedDriver', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: true,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });

    installDriverOverlay([
      { Driver: remoteDriver, Priority: 1 },
      { Driver: customLargeDriver, Priority: 1 },
    ]);

    const engine = new ClusteringEngine();
    const baseConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      LargeScaleThreshold: 40,
      SkipProjection: true,
      Seed: 42,
    };

    expect(engine.ResolveDriver(baseConfig, 40).DriverKey).toBe('InProcess');
    expect(engine.ResolveDriver(baseConfig, 41).DriverKey).toBe('RemoteEMeans');

    const preferredConfig: ClusterConfig = {
      ...baseConfig,
      LargeScaleDriverKey: 'CustomDistributedDriver',
    };
    expect(engine.ResolveDriver(preferredConfig, 41).DriverKey).toBe('CustomDistributedDriver');

    // Run full pipeline above threshold and confirm RemoteEMeans handles clustering stage
    const largeCorpus = makeSyntheticVectors(20, 4, 3, 0.4, 101); // 60 vectors > 40
    const result = await engine.RunPipeline(baseConfig, new InMemoryVectorSource(largeCorpus));
    expect(result.Metrics.DriverKey).toBe('RemoteEMeans');
    expect(result.Metrics.RecordCount).toBe(60);
    expect(result.Metrics.ClusterCount).toBe(3);
    expect(remoteDriver.RecordedCalls).toHaveLength(1);
    expect(remoteDriver.RecordedCalls[0].VectorCount).toBe(60);
  });

  it('deterministically resolves multi-driver registrations and respects ClusterAlgorithm capability compatibility', () => {
    const smallCustom = new DeterministicKMeansLargeDriver('SmallInProcessCustom', {
      SupportedAlgorithms: ['kmeans', 'dbscan'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: true,
      SupportsStreaming: false,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      MaxRecommendedVectors: 50,
      ExecutionMode: 'in-process',
    });
    const workerLarge = new DeterministicKMeansLargeDriver('WorkerPoolLarge', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: false,
      SupportsStreaming: false,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'worker',
    });
    const streamingRemote = new DeterministicKMeansLargeDriver('StreamingRemoteB', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: false,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });

    installDriverOverlay([
      { Driver: smallCustom, Priority: 5 },
      { Driver: workerLarge, Priority: 1 },
      { Driver: streamingRemote, Priority: 1 },
    ]);

    const engine = new ClusteringEngine();
    const kmeansConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      LargeScaleThreshold: 25,
    };

    // Skips SmallInProcessCustom (not large-scale capable & MaxRecommendedVectors=50 < 100);
    // StreamingRemoteB beats WorkerPoolLarge on SupportsStreaming + ExecutionMode='remote'.
    expect(engine.ResolveDriver(kmeansConfig, 100).DriverKey).toBe('StreamingRemoteB');

    // When user chooses DBSCAN (which large-scale drivers do not support), falls back to InProcess
    const dbscanConfig: ClusterConfig = {
      ...kmeansConfig,
      Algorithm: 'dbscan',
      Epsilon: 0.25,
      MinPoints: 3,
    };
    expect(engine.ResolveDriver(dbscanConfig, 100).DriverKey).toBe('InProcess');

    // When AutoK is requested and registered large-scale drivers have SupportsAutoK=false, falls back to InProcess
    const autoKConfig: ClusterConfig = {
      ...kmeansConfig,
      K: undefined,
      AutoK: true,
    };
    expect(engine.ResolveDriver(autoKConfig, 100).DriverKey).toBe('InProcess');
  });

  it('supports explicit DriverKey overrides, enforces MaxInProcessVectors ceiling, and fails loudly on invalid driver keys or capabilities', () => {
    const remoteKMeansOnly = new DeterministicKMeansLargeDriver('RemoteKMeansOnly', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['euclidean'],
      SupportsAutoK: false,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });

    installDriverOverlay([{ Driver: remoteKMeansOnly, Priority: 1 }]);
    const engine = new ClusteringEngine();

    // Explicit DriverKey selects remote driver even for small n
    const forcedRemote = engine.ResolveDriver(
      {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverKey: 'RemoteKMeansOnly',
        LargeScaleThreshold: 50_000,
      },
      10,
    );
    expect(forcedRemote.DriverKey).toBe('RemoteKMeansOnly');

    // Explicit DriverKey: 'InProcess' overrides LargeScaleThreshold even when remote driver is registered
    const forcedInProcess = engine.ResolveDriver(
      {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverKey: 'InProcess',
        LargeScaleThreshold: 5,
      },
      100,
    );
    expect(forcedInProcess.DriverKey).toBe('InProcess');

    // Unregistered explicit DriverKey throws loudly
    expect(() =>
      engine.ResolveDriver(
        {
          ...DefaultClusterConfig(),
          DriverKey: 'MissingCustomDriver',
        },
        20,
      ),
    ).toThrow(/Explicit clustering driver 'MissingCustomDriver' is not registered/);

    // Explicit DriverKey incompatible with Algorithm / DistanceMetric / AutoK throws loudly
    expect(() =>
      engine.ResolveDriver(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'dbscan',
          DriverKey: 'RemoteKMeansOnly',
        },
        20,
      ),
    ).toThrow(/does not support algorithm 'dbscan'/);

    expect(() =>
      engine.ResolveDriver(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'cosine',
          DriverKey: 'RemoteKMeansOnly',
        },
        20,
      ),
    ).toThrow(/does not support distance metric 'cosine'/);

    expect(() =>
      engine.ResolveDriver(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: undefined,
          AutoK: true,
          DistanceMetric: 'euclidean',
          DriverKey: 'RemoteKMeansOnly',
        },
        20,
      ),
    ).toThrow(/does not support automatic K selection/);

    // MaxInProcessVectors blocks fallback to InProcess when no compatible large-scale driver exists
    expect(() =>
      engine.ResolveDriver(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'dbscan',
          DistanceMetric: 'euclidean',
          LargeScaleThreshold: 50,
          MaxInProcessVectors: 100,
        },
        150,
      ),
    ).toThrow(/exceeds MaxInProcessVectors \(100\)/);

    // MaxInProcessVectors does NOT block when a compatible remote large-scale driver is selected
    const routedPastInProcessCap = engine.ResolveDriver(
      {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 3,
        DistanceMetric: 'euclidean',
        LargeScaleThreshold: 50,
        MaxInProcessVectors: 100,
      },
      150,
    );
    expect(routedPastInProcessCap.DriverKey).toBe('RemoteKMeansOnly');

    // Input validation for invalid numeric bounds
    expect(() => engine.ResolveDriver(DefaultClusterConfig(), -1)).toThrow(/non-negative finite number/);
    expect(() =>
      engine.ResolveDriver({ ...DefaultClusterConfig(), LargeScaleThreshold: -5 }, 10),
    ).toThrow(/LargeScaleThreshold/);
    expect(() =>
      engine.ResolveDriver({ ...DefaultClusterConfig(), MaxInProcessVectors: 0 }, 10),
    ).toThrow(/MaxInProcessVectors/);
  });

  it('resolves a real @RegisterClass(BaseClusterAlgorithm, ...) driver directly through ClassFactory without spies', () => {
    const engine = new ClusteringEngine();
    const resolved = engine.ResolveDriver(
      {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 3,
        DistanceMetric: 'euclidean',
        LargeScaleThreshold: 10,
        LargeScaleDriverKey: REMOTE_TEST_DRIVER_KEY,
      },
      25,
    );
    expect(resolved).toBeInstanceOf(RealClassFactoryTestLargeDriver);
    expect(resolved.DriverKey).toBe(REMOTE_TEST_DRIVER_KEY);
  });
});

describe('ClusteringEngine pipeline orchestration & small-n backward compatibility (REQ-2.2.2)', () => {
  const mockUser = new UserInfo(null, {
    ID: 'user-driver-test-1',
    Name: 'Pipeline Analyst',
    Email: 'pipeline@example.com',
    Type: 'User',
    IsActive: true,
  });

  it('preserves full pipeline (source adapter -> driver.Cluster -> UMAP project -> LLM name -> persist) and forwards ClusterDriverContext', async () => {
    const remoteDriver = new DeterministicKMeansLargeDriver('RemoteEMeans', {
      SupportedAlgorithms: ['kmeans'],
      SupportedMetrics: ['cosine', 'euclidean'],
      SupportsAutoK: true,
      SupportsStreaming: true,
      SupportsCancellation: true,
      SupportsDeterministicSeed: true,
      ExecutionMode: 'remote',
    });
    installDriverOverlay([{ Driver: remoteDriver, Priority: 1 }]);

    const namerSpy = vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async (clusters) => {
      for (const c of clusters) {
        c.Label = `LLM Theme ${c.Index + 1}`;
      }
    });

    const vectors = makeSyntheticVectors(10, 6, 3, 0.4, 202); // 30 vectors
    const progressEvents: number[] = [];
    const engine = new ClusteringEngine();
    const provider = new InMemoryPersistenceProvider();
    const config: ClusterConfig = {
      ...DefaultClusterConfig(),
      EntityName: 'MJ: Companies',
      EntityID: 'ent-comp-1',
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      LargeScaleThreshold: 20, // forces RemoteEMeans
      MaxInProcessVectors: 25, // allowed because RemoteEMeans handles it
      Dimensions: 2,
      SkipProjection: false,
      NameClusters: true,
      Seed: 42,
    };

    const result = await engine.RunPipeline(config, new InMemoryVectorSource(vectors), mockUser, {
      OnProgress: (p) => progressEvents.push(p),
    });

    expect(remoteDriver.RecordedCalls).toHaveLength(1);
    expect(remoteDriver.RecordedCalls[0].Context?.ContextUser?.ID).toBe(mockUser.ID);
    expect(progressEvents).toEqual([0, 1]);

    // UMAP projection ran on all 30 points
    expect(result.Points).toHaveLength(30);
    for (const pt of result.Points) {
      expect(Number.isFinite(pt.X)).toBe(true);
      expect(Number.isFinite(pt.Y)).toBe(true);
    }

    // LLM naming ran after projection
    expect(namerSpy).toHaveBeenCalledTimes(1);
    expect(result.Clusters.map((c) => c.Label)).toEqual(['LLM Theme 1', 'LLM Theme 2', 'LLM Theme 3']);
    expect(result.Metrics.DriverKey).toBe('RemoteEMeans');
    expect(result.Metrics.StageTimingsMs).toBeDefined();
    expect(result.Metrics.StageTimingsMs!.UmapMs).toBeGreaterThan(0);

    // Persist and verify Configuration + Metrics round-trip
    const analysisId = await engine.SaveAnalysis(
      result,
      config,
      { Name: 'Remote Driver Pipeline', UserID: mockUser.ID },
      mockUser,
      provider,
    );
    expect(analysisId).toBeTruthy();

    const loadedConfig = await engine.LoadAnalysisConfig(analysisId!, mockUser, provider);
    expect(loadedConfig?.LargeScaleThreshold).toBe(20);
    expect(loadedConfig?.MaxInProcessVectors).toBe(25);
    expect(loadedConfig?.DriverKey).toBeUndefined();

    const persistedRow = provider.Analyses.get(analysisId!)!;
    const parsedMetrics = engine.ParsePersistedMetrics(persistedRow.Metrics);
    expect(parsedMetrics.DriverKey).toBe('RemoteEMeans');
    expect(provider.ClusterRows).toHaveLength(3);
  });

  it('yields identical small-n K-Means, AutoK, and DBSCAN assignments, projections, and persisted structure as baseline SimpleVectorService', async () => {
    installDriverOverlay([]);
    EnsureClusterDriversRegistered();

    const engine = new ClusteringEngine();
    const reducer = new DimensionalityReducer();
    const provider = new InMemoryPersistenceProvider();

    // 1. Small-n K-Means parity
    const kmVectors = makeSyntheticVectors(10, 6, 3, 0.5, 404);
    const kmConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      EntityName: 'MJ: Companies',
      Algorithm: 'kmeans',
      K: 3,
      DistanceMetric: 'euclidean',
      Dimensions: 2,
      Seed: 42,
      SilhouetteSampleSize: 25,
      NameClusters: false,
    };

    const kmResult = await engine.RunPipeline(kmConfig, new InMemoryVectorSource(kmVectors), mockUser);
    expect(kmResult.Metrics.DriverKey).toBe('InProcess');

    const directSvc = new SimpleVectorService();
    const entries: VectorEntry[] = kmVectors.map((v) => ({
      key: v.Key,
      vector: v.Vector,
      metadata: v.Metadata ?? {},
    }));
    directSvc.LoadVectors(entries);
    const directKm = await directSvc.KMeansClusterAsync(3, 100, 'euclidean', 0.0001, {
      Seed: 42,
      SilhouetteSampleSize: 25,
      CollectTimings: true,
    });
    const directProjected = reducer.Reduce(new Map(kmVectors.map((v) => [v.Key, v.Vector])), 2, 42);

    const expectedKeyToCluster = new Map<string, number>();
    directKm.clusters.forEach((keys, clusterId) => {
      for (const k of keys) expectedKeyToCluster.set(k, clusterId);
    });

    for (const pt of kmResult.Points) {
      expect(pt.ClusterIndex).toBe(expectedKeyToCluster.get(pt.Key));
      const coord = directProjected.get(pt.Key)!;
      expect(pt.X).toBe(coord[0]);
      expect(pt.Y).toBe(coord[1]);
    }
    expect(kmResult.Metrics.SilhouetteScore).toBe(directKm.metadata?.silhouetteScore);
    expect(kmResult.Metrics.SilhouetteSampled).toBe(directKm.metadata?.silhouetteSampled);
    expect(kmResult.Metrics.SilhouetteSampled).toBe(true);
    expect(kmResult.Metrics.SilhouetteSampleSize).toBe(25);
    expect(kmResult.Metrics.Seed).toBe(42);

    const savedId = await engine.SaveAnalysis(
      kmResult,
      kmConfig,
      { Name: 'Small-N Parity Analysis', UserID: mockUser.ID },
      mockUser,
      provider,
    );
    expect(savedId).toBeTruthy();

    const reloaded = await engine.ReloadAndRunAnalysis(savedId!, new InMemoryVectorSource(kmVectors), mockUser, provider);
    expect(reloaded?.Points).toEqual(kmResult.Points);
    expect(reloaded?.Clusters).toEqual(kmResult.Clusters);
    expect(reloaded?.Metrics.SilhouetteScore).toBe(kmResult.Metrics.SilhouetteScore);

    // 2. Small-n AutoK (X-Means) parity
    const autoKConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      K: undefined,
      AutoK: true,
      Strategy: 'xmeans',
      DistanceMetric: 'euclidean',
      SkipProjection: true,
      Seed: 77,
      NameClusters: false,
    };
    const autoKResult = await engine.RunPipeline(autoKConfig, new InMemoryVectorSource(kmVectors), mockUser);
    const directAutoK = directSvc.XMeansCluster('euclidean', { Seed: 77, CollectTimings: true });
    expect(autoKResult.Clusters.length).toBe(directAutoK.clusters.size);
    expect(autoKResult.Metrics.SilhouetteScore).toBe(directAutoK.metadata?.silhouetteScore);

    // 3. Small-n DBSCAN parity (including outliers)
    const dbVectors: ClusterInputVector[] = [
      { Key: 'a1', Vector: [1, 0.01, 0] },
      { Key: 'a2', Vector: [1, -0.01, 0] },
      { Key: 'a3', Vector: [0.99, 0.02, 0] },
      { Key: 'b1', Vector: [0, 1, 0.01] },
      { Key: 'b2', Vector: [0.01, 1, -0.01] },
      { Key: 'b3', Vector: [-0.01, 0.99, 0.02] },
      { Key: 'outlier-1', Vector: [0, 0, 1] },
    ];
    const dbConfig: ClusterConfig = {
      ...DefaultClusterConfig(),
      Algorithm: 'dbscan',
      Epsilon: 0.1,
      MinPoints: 3,
      DistanceMetric: 'cosine',
      SkipProjection: true,
      Seed: 42,
      NameClusters: false,
    };
    const dbResult = await engine.RunPipeline(dbConfig, new InMemoryVectorSource(dbVectors), mockUser);
    const dbDirectSvc = new SimpleVectorService();
    dbDirectSvc.LoadVectors(dbVectors.map((v) => ({ key: v.Key, vector: v.Vector, metadata: {} })));
    const directDb = await dbDirectSvc.DBSCANClusterAsync(0.1, 3, 'cosine', undefined, { Seed: 42, CollectTimings: true });

    expect(dbResult.Metrics.OutlierCount).toBe(directDb.outliers?.length ?? 0);
    expect(dbResult.Points.find((p) => p.Key === 'outlier-1')?.ClusterIndex).toBe(-1);
    expect(dbResult.Metrics.SilhouetteScore).toBe(directDb.metadata?.silhouetteScore);

    // 4. Legacy persisted config/metrics without driver fields deserialize cleanly
    const legacyConfig = engine.ParsePersistedConfig(JSON.stringify({ Algorithm: 'kmeans', K: 3 }));
    expect(legacyConfig.DriverKey).toBeUndefined();
    expect(legacyConfig.LargeScaleDriverKey).toBeUndefined();
    expect(legacyConfig.LargeScaleThreshold).toBeUndefined();
    expect(legacyConfig.MaxInProcessVectors).toBeUndefined();

    const legacyMetrics = engine.ParsePersistedMetrics(JSON.stringify({ SilhouetteScore: 0.75, ClusterCount: 3 }));
    expect(legacyMetrics.DriverKey).toBeUndefined();
  });

  it('respects default MaxRecords=500 and stays on InProcess even when MJ_EMEANS_SERVICE_URL is set and CountVectors exceeds threshold', async () => {
    const prevUrl = process.env.MJ_EMEANS_SERVICE_URL;
    process.env.MJ_EMEANS_SERVICE_URL = 'http://127.0.0.1:59999';
    try {
      const engine = new ClusteringEngine();
      const smallVectors = makeSyntheticVectors(5, 4, 2, 0.2, 11);
      let streamCalled = false;
      let countCalled = false;

      const sourceWithHugeCount = {
        FetchVectors: async () => smallVectors,
        CountVectors: async () => {
          countCalled = true;
          return 100_000;
        },
        StreamVectors: async function* () {
          streamCalled = true;
          yield smallVectors;
        },
      };

      // DefaultClusterConfig() sets MaxRecords=500 and leaves MaxVectors, LargeScaleThreshold, DriverKey unset
      const result = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          K: 2,
          SkipProjection: true,
          NameClusters: false,
          Seed: 42,
        },
        sourceWithHugeCount,
        mockUser,
      );

      expect(result.Metrics.DriverKey).toBe(IN_PROCESS_CLUSTER_DRIVER_KEY);
      expect(result.Metrics.RecordCount).toBe(smallVectors.length);
      expect(streamCalled).toBe(false);
      expect(countCalled).toBe(false);
    } finally {
      if (prevUrl === undefined) delete process.env.MJ_EMEANS_SERVICE_URL;
      else process.env.MJ_EMEANS_SERVICE_URL = prevUrl;
    }
  });
});
