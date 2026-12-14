import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJClusterAnalysisClusterEntity, MJClusterAnalysisEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseClusterAlgorithm,
  ClusteringEngine,
  DefaultClusterConfig,
  EnsureClusterDriversRegistered,
  InMemoryVectorSource,
  InProcessClusterDriver,
  LoadRemoteEMeansClusterDriver,
  MJ_EMEANS_ALLOWED_HOSTS_ENV,
  MJ_EMEANS_API_KEY_ENV,
  MJ_EMEANS_SERVICE_URL_ENV,
  REMOTE_EMEANS_CLUSTER_DRIVER_KEY,
  RemoteEMeansClusterDriver,
  RemoteEMeansError,
  VectorNormL2,
} from '../index';
import { ClusterConfig, ClusterInputVector, VectorChunk } from '../types';

interface StartSessionRequestPayload {
  k: number;
  metric: string;
  seed?: number;
  nepochs: number;
  batch_law: string;
  dimensions: number;
}

interface FinalizeSessionRequestPayload {
  nepochs: number;
  batch_law: string;
  seed?: number;
}

interface PersistedAnalysisState {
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

interface PersistedClusterRowState {
  ClusterAnalysisID: string;
  ClusterIndex: number;
  Label: string | null;
  MemberCount: number;
  Color: string | null;
  IsUserEdited: boolean;
}

interface RecordedSession {
  Id: string;
  StartBody: StartSessionRequestPayload;
  Chunks: Array<{
    ChunkIndex: string | undefined;
    ContentType: string | undefined;
    Vectors: number[][];
  }>;
  FinalizeBody?: FinalizeSessionRequestPayload;
  Deleted: boolean;
}

interface MockServerOptions {
  FailChunkOnceWithStatus?: number;
  AlwaysFailFinalizeWithStatus?: number;
  HangFinalizeMs?: number;
  NonUnitCentroids?: number[][];
  InvalidFinalizePayload?: boolean;
  MalformedJsonOnStart?: boolean;
}

class MockRemoteEMeansServer {
  private server: http.Server | null = null;
  public readonly Sessions = new Map<string, RecordedSession>();
  public readonly ObservedAuthHeaders: Array<string | undefined> = [];
  public readonly DeletedSessionIds: string[] = [];
  private nextSessionNum = 1;
  private chunkFailuresInjected = 0;

  constructor(private readonly options: MockServerOptions = {}) {}

  public async Start(): Promise<string> {
    this.server = http.createServer(async (req, res) => {
      const body = await readRequestBuffer(req);
      const urlPath = (req.url ?? '/').split('?')[0];
      const authHeader = (req.headers['authorization'] ?? req.headers['x-api-key']) as string | undefined;
      this.ObservedAuthHeaders.push(authHeader);

      if (req.method === 'POST' && urlPath === '/v1/sessions') {
        if (this.options.MalformedJsonOnStart) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{not-valid-json');
          return;
        }
        const parsed = JSON.parse(body.toString('utf8')) as StartSessionRequestPayload;
        const id = `sess-${this.nextSessionNum++}`;
        this.Sessions.set(id, { Id: id, StartBody: parsed, Chunks: [], Deleted: false });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: id }));
        return;
      }

      const chunkMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/chunks$/);
      if (req.method === 'POST' && chunkMatch) {
        const sid = decodeURIComponent(chunkMatch[1]);
        const session = this.Sessions.get(sid);
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Session not found' }));
          return;
        }
        if (this.options.FailChunkOnceWithStatus && this.chunkFailuresInjected === 0) {
          this.chunkFailuresInjected++;
          res.writeHead(this.options.FailChunkOnceWithStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Transient backend failure' }));
          return;
        }

        const contentType = req.headers['content-type'];
        const chunkIndex = req.headers['x-chunk-index'] as string | undefined;
        let vectors: number[][];
        if (contentType?.includes('application/octet-stream')) {
          vectors = decodeBinaryFrame(body);
        } else {
          const json = JSON.parse(body.toString('utf8')) as { vectors: number[][] };
          vectors = json.vectors;
        }
        session.Chunks.push({ ChunkIndex: chunkIndex, ContentType: contentType, Vectors: vectors });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: sid, chunk_vectors: vectors.length }));
        return;
      }

      const finalizeMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/finalize$/);
      if (req.method === 'POST' && finalizeMatch) {
        const sid = decodeURIComponent(finalizeMatch[1]);
        const session = this.Sessions.get(sid);
        if (!session) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Session not found' }));
          return;
        }
        if (this.options.HangFinalizeMs) {
          await new Promise((resolve) => setTimeout(resolve, this.options.HangFinalizeMs));
        }
        if (this.options.AlwaysFailFinalizeWithStatus) {
          res.writeHead(this.options.AlwaysFailFinalizeWithStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Simulated finalize failure' }));
          return;
        }
        if (this.options.InvalidFinalizePayload) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ bad: true }));
          return;
        }
        session.FinalizeBody = JSON.parse(body.toString('utf8')) as FinalizeSessionRequestPayload;
        const allVectors = session.Chunks.flatMap((c) => c.Vectors);
        const k = Math.min(Number(session.StartBody.k ?? 2), Math.max(1, allVectors.length));
        const dims = allVectors[0]?.length ?? 1;
        const centroids =
          this.options.NonUnitCentroids ??
          Array.from({ length: k }, (_, cIdx) => {
            const vec = new Array<number>(dims).fill(0);
            vec[cIdx % dims] = 3.5; // deliberately non-unit to test centroid re-normalization
            return vec;
          });
        const assignments = allVectors.map((_, i) => i % k);
        const distances = allVectors.map((_, i) => 0.05 * ((i % k) + 1));

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            session_id: sid,
            centroids,
            assignments,
            distances,
            iterations: 4,
            inertia: 1.75,
            cluster_duration_ms: 8.5,
          }),
        );
        return;
      }

      const deleteMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMatch) {
        const sid = decodeURIComponent(deleteMatch[1]);
        const session = this.Sessions.get(sid);
        if (session) {
          session.Deleted = true;
        }
        this.DeletedSessionIds.push(sid);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ deleted: true, session_id: sid }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  public async Stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });
    this.server = null;
  }
}

function readRequestBuffer(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => parts.push(chunk));
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function decodeBinaryFrame(buf: Buffer): number[][] {
  const count = buf.readUInt32LE(0);
  const dims = buf.readUInt32LE(4);
  const vectors: number[][] = [];
  let offset = 8;
  for (let r = 0; r < count; r++) {
    const row: number[] = [];
    for (let c = 0; c < dims; c++) {
      row.push(buf.readFloatLE(offset));
      offset += 4;
    }
    vectors.push(row);
  }
  return vectors;
}

class InMemoryAnalysisPersistenceProvider extends ProviderBase {
  public readonly Analyses = new Map<string, PersistedAnalysisState>();
  private nextId = 1;

  public override async GetEntityObject<T>(entityName: string): Promise<T> {
    if (entityName === 'MJ: Cluster Analysis') {
      const state: PersistedAnalysisState = {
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
        get ID() { return state.ID; },
        set ID(v: string) { state.ID = v; },
        get Name() { return state.Name; },
        set Name(v: string) { state.Name = v; },
        get UserID() { return state.UserID; },
        set UserID(v: string) { state.UserID = v; },
        get EntityID() { return state.EntityID; },
        set EntityID(v: string | null) { state.EntityID = v; },
        get Algorithm() { return state.Algorithm; },
        set Algorithm(v: MJClusterAnalysisEntity['Algorithm']) { state.Algorithm = v; },
        get Configuration() { return state.Configuration; },
        set Configuration(v: string | null) { state.Configuration = v; },
        get Metrics() { return state.Metrics; },
        set Metrics(v: string | null) { state.Metrics = v; },
        get ProjectedPoints() { return state.ProjectedPoints; },
        set ProjectedPoints(v: string | null) { state.ProjectedPoints = v; },
        get ViewportState() { return state.ViewportState; },
        set ViewportState(v: string | null) { state.ViewportState = v; },
        get Status() { return state.Status; },
        set Status(v: MJClusterAnalysisEntity['Status']) { state.Status = v; },
        LatestResult: null,
        Save: async () => {
          if (!state.ID) state.ID = `remote-analysis-${this.nextId++}`;
          this.Analyses.set(state.ID, { ...state });
          return true;
        },
        Load: async (id: string) => {
          const found = this.Analyses.get(id);
          if (!found) return false;
          Object.assign(state, found);
          return true;
        },
      } as MJClusterAnalysisEntity;
      return entity as T;
    }
    if (entityName === 'MJ: Cluster Analysis Clusters') {
      const rowData: PersistedClusterRowState = {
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
    throw new Error(`Unexpected entity: ${entityName}`);
  }

  protected override async GetMetadataInternal(): Promise<never> { throw new Error('Not used'); }
  public override async ExecuteGQL(): Promise<never> { throw new Error('Not used'); }
  protected override get AllowRefresh(): boolean { return false; }
  public override get InstanceConnectionString(): string { return 'mock://remote-emeans-test'; }
  public override async RunView<T>(): Promise<RunViewResult<T>> { throw new Error('Not used'); }
  public override async RunViews<T>(): Promise<RunViewResult<T>[]> { throw new Error('Not used'); }
  public override async Save(): Promise<never> { throw new Error('Not used'); }
  public override async Delete(): Promise<never> { throw new Error('Not used'); }
  public override async Load(): Promise<never> { throw new Error('Not used'); }
  public override async RunReport(): Promise<never> { throw new Error('Not used'); }
  public override async RunQuery(): Promise<never> { throw new Error('Not used'); }
  public override async RunQueries(): Promise<never> { throw new Error('Not used'); }
  public override async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
  public override async SetRecordFavoriteStatus(): Promise<void> { return; }
  public override async GetRecordDependencies(): Promise<never[]> { return []; }
  public override async GetRecordDuplicates(): Promise<never> { throw new Error('Not used'); }
  public override async MergeRecords(): Promise<never> { throw new Error('Not used'); }
  public override async GetEntityRecordName(): Promise<string> { return ''; }
  public override async GetEntityRecordNames(): Promise<never[]> { return []; }
  public override async CreateTransactionGroup(): Promise<never> { throw new Error('Not used'); }
}

const originalEnv = {
  serviceUrl: process.env[MJ_EMEANS_SERVICE_URL_ENV],
  apiKey: process.env[MJ_EMEANS_API_KEY_ENV],
  allowedHosts: process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV],
};

function restoreEnv(): void {
  if (originalEnv.serviceUrl === undefined) delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
  else process.env[MJ_EMEANS_SERVICE_URL_ENV] = originalEnv.serviceUrl;

  if (originalEnv.apiKey === undefined) delete process.env[MJ_EMEANS_API_KEY_ENV];
  else process.env[MJ_EMEANS_API_KEY_ENV] = originalEnv.apiKey;

  if (originalEnv.allowedHosts === undefined) delete process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];
  else process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV] = originalEnv.allowedHosts;
}

describe('RemoteEMeansClusterDriver', () => {
  let activeServer: MockRemoteEMeansServer | null = null;

  beforeEach(() => {
    delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
    delete process.env[MJ_EMEANS_API_KEY_ENV];
    delete process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    restoreEnv();
    if (activeServer) {
      await activeServer.Stop();
      activeServer = null;
    }
  });

  describe('ClassFactory registration, URL config, and SSRF protection (REQ-3.2.1)', () => {
    it('registers RemoteEMeansClusterDriver via ClassFactory and advertises streaming remote capabilities', () => {
      EnsureClusterDriversRegistered();
      LoadRemoteEMeansClusterDriver();

      const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, REMOTE_EMEANS_CLUSTER_DRIVER_KEY);
      expect(reg).toBeDefined();
      expect(reg?.SubClass).toBe(RemoteEMeansClusterDriver);

      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
        BaseClusterAlgorithm,
        'RemoteEMeans',
      );
      expect(driver).toBeInstanceOf(RemoteEMeansClusterDriver);
      expect(driver?.DriverKey).toBe('RemoteEMeans');
      expect(driver?.SupportsStreaming).toBe(true);
      expect(driver?.Capabilities.SupportedAlgorithms).toEqual(['kmeans']);
      expect(driver?.Capabilities.SupportedMetrics).toEqual(['cosine', 'euclidean']);
      expect(driver?.Capabilities.SupportsAutoK).toBe(false);
      expect(driver?.Capabilities.SupportsCancellation).toBe(true);
      expect(driver?.Capabilities.SupportsDeterministicSeed).toBe(true);
      expect(driver?.Capabilities.ExecutionMode).toBe('remote');
    });

    it('routes via MJ_EMEANS_SERVICE_URL when configured and falls back to InProcess when unconfigured', () => {
      const engine = new ClusteringEngine();
      const baseConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 3,
        DistanceMetric: 'cosine',
        LargeScaleThreshold: 10,
      };

      // Neither MJ_EMEANS_SERVICE_URL nor DriverOptions.ServiceUrl set -> falls back to InProcess
      expect(engine.ResolveDriver(baseConfig, 25)).toBeInstanceOf(InProcessClusterDriver);

      // Setting MJ_EMEANS_SERVICE_URL enables automatic large-scale routing to RemoteEMeans
      process.env[MJ_EMEANS_SERVICE_URL_ENV] = 'http://127.0.0.1:8090';
      const resolved = engine.ResolveDriver(baseConfig, 25);
      expect(resolved).toBeInstanceOf(RemoteEMeansClusterDriver);
      expect(resolved.DriverKey).toBe('RemoteEMeans');
    });

    it('rejects missing URL, unsafe schemes, metadata/link-local hosts, and un-allowlisted overrides with typed errors', async () => {
      const driver = new RemoteEMeansClusterDriver();
      const baseConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'cosine',
      };
      const vectors: ClusterInputVector[] = [{ Key: 'v1', Vector: [1, 0, 0] }];

      await expect(driver.Cluster(vectors, baseConfig)).rejects.toBeInstanceOf(RemoteEMeansError);
      await expect(driver.Cluster(vectors, baseConfig)).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'MISSING_SERVICE_URL',
      });

      const unsafeUrls = [
        'file:///etc/passwd',
        'http://user:secret@localhost:8090',
        'http://169.254.169.254/latest/meta-data',
        'http://[::ffff:169.254.169.254]/latest',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://[fe80::1]:8090',
        'http://0.0.0.0:8090',
      ];
      for (const unsafeUrl of unsafeUrls) {
        await expect(
          driver.Cluster(vectors, {
            ...baseConfig,
            DriverOptions: { ServiceUrl: unsafeUrl },
          }),
        ).rejects.toMatchObject({
          name: 'RemoteEMeansError',
          Code: 'UNSAFE_SERVICE_URL',
        });
      }

      // Dynamic ServiceUrl override rejected when MJ_EMEANS_SERVICE_URL is set and not allowlisted
      process.env[MJ_EMEANS_SERVICE_URL_ENV] = 'http://127.0.0.1:8090';
      await expect(
        driver.Cluster(vectors, {
          ...baseConfig,
          DriverOptions: { ServiceUrl: 'http://127.0.0.1:9999' },
        }),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'UNSAFE_SERVICE_URL',
      });
    });

    it('prevents MJ_EMEANS_API_KEY exfiltration on dynamic ServiceUrl overrides unless allowlisted', async () => {
      activeServer = new MockRemoteEMeansServer();
      const serverUrl = await activeServer.Start();

      process.env[MJ_EMEANS_SERVICE_URL_ENV] = 'http://127.0.0.1:59999';
      process.env[MJ_EMEANS_API_KEY_ENV] = 'server-secret-key';

      const driver = new RemoteEMeansClusterDriver({ AllowServiceUrlOverride: true });
      const vectors: ClusterInputVector[] = [
        { Key: 'a', Vector: [1, 0] },
        { Key: 'b', Vector: [0, 1] },
      ];

      // Override permitted via server-side constructor AllowServiceUrlOverride, but env API key
      // must NOT be leaked to a non-allowlisted host
      await driver.Cluster(vectors, {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverOptions: {
          ServiceUrl: serverUrl,
        },
      });
      expect(activeServer.ObservedAuthHeaders.every((h) => h === undefined)).toBe(true);

      // When host IS in MJ_EMEANS_ALLOWED_HOSTS, env API key IS attached
      const parsed = new URL(serverUrl);
      process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV] = parsed.host;
      await driver.Cluster(vectors, {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverOptions: { ServiceUrl: serverUrl },
      });
      expect(activeServer.ObservedAuthHeaders.some((h) => h === 'Bearer server-secret-key')).toBe(true);
    });
  });

  describe('ClusterStream, binary Float32 upload, cosine L2 normalization, Seed, and centroid re-normalization (REQ-3.2.2)', () => {
    it('streams chunks incrementally without holding all vectors in memory, L2-normalizes for cosine, forwards Seed, and re-normalizes centroids', async () => {
      activeServer = new MockRemoteEMeansServer({
        NonUnitCentroids: [
          [3.0, 4.0, 0.0], // norm 5 -> re-normalized to [0.6, 0.8, 0.0]
          [0.0, 0.0, 2.0], // norm 2 -> re-normalized to [0.0, 0.0, 1.0]
        ],
      });
      const serverUrl = await activeServer.Start();

      const driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      const progressEvents: number[] = [];

      // Verify true incremental streaming: chunk 0 is uploaded to the server BEFORE chunk 1 is yielded
      let serverCountWhenChunk1Requested = -1;
      async function* incrementalStream(): AsyncGenerator<VectorChunk, void, undefined> {
        yield [
          { Key: 'k1', Vector: [3, 4, 0] }, // non-unit -> normalized to [0.6, 0.8, 0]
          { Key: 'k2', Vector: [0, 0, 0] }, // zero vector -> safe [0, 0, 0]
        ];
        const firstSession = Array.from(activeServer!.Sessions.values())[0];
        serverCountWhenChunk1Requested = firstSession?.Chunks.length ?? 0;
        yield [
          { Key: 'k3', Vector: [0, 5, 12] }, // norm 13 -> [0, 5/13, 12/13]
          { Key: 'k4', Vector: [10, 0, 0] }, // norm 10 -> [1, 0, 0]
        ];
      }

      const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'cosine',
        Seed: 777,
        DriverOptions: {
          Epochs: 7,
          BatchLaw: 'quality',
        },
      };

      const result = await driver.ClusterStream(incrementalStream(), config, {
        OnProgress: (p) => progressEvents.push(p),
      });

      expect(serverCountWhenChunk1Requested).toBe(1);
      expect(progressEvents[progressEvents.length - 1]).toBe(1);

      const session = Array.from(activeServer.Sessions.values())[0];
      expect(session.StartBody.k).toBe(2);
      expect(session.StartBody.metric).toBe('cosine');
      expect(session.StartBody.seed).toBe(777);
      expect(session.StartBody.nepochs).toBe(7);
      expect(session.StartBody.batch_law).toBe('quality');
      expect(session.FinalizeBody?.seed).toBe(777);

      expect(session.Chunks).toHaveLength(2);
      expect(session.Chunks[0].ContentType).toContain('application/octet-stream');
      expect(session.Chunks[0].ChunkIndex).toBe('0');
      expect(session.Chunks[1].ChunkIndex).toBe('1');

      // Outgoing cosine vectors were L2-normalized before transmission (with zero-vector safety)
      const uploadedVectors = session.Chunks.flatMap((c) => c.Vectors);
      expect(VectorNormL2(uploadedVectors[0])).toBeCloseTo(1, 5);
      expect(uploadedVectors[1]).toEqual([0, 0, 0]);
      expect(VectorNormL2(uploadedVectors[2])).toBeCloseTo(1, 5);
      expect(VectorNormL2(uploadedVectors[3])).toBeCloseTo(1, 5);

      // Returned centroids were re-normalized from [3,4,0] and [0,0,2] to unit norm
      const c0 = result.Centroids?.get(0);
      const c1 = result.Centroids?.get(1);
      expect(c0).toBeDefined();
      expect(c1).toBeDefined();
      expect(c0![0]).toBeCloseTo(0.6, 5);
      expect(c0![1]).toBeCloseTo(0.8, 5);
      expect(VectorNormL2(c0!)).toBeCloseTo(1, 6);
      expect(VectorNormL2(c1!)).toBeCloseTo(1, 6);

      expect(result.DistanceKeys).toEqual(['k1', 'k2', 'k3', 'k4']);
      expect(result.DistancesToCentroid).toBeInstanceOf(Float32Array);
      expect(result.Metadata?.Seed).toBe(777);
      expect(result.Metadata?.Iterations).toBe(4);
      expect(result.Metadata?.Inertia).toBe(1.75);
      expect(activeServer.DeletedSessionIds).toHaveLength(0);
    });

    it('preserves un-normalized vectors and centroids for Metric=euclidean and supports JSON chunk mode', async () => {
      activeServer = new MockRemoteEMeansServer({
        NonUnitCentroids: [
          [10, 0],
          [0, 20],
        ],
      });
      const serverUrl = await activeServer.Start();

      const driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      const vectors: ClusterInputVector[] = [
        { Key: 'e1', Vector: [10, 0] },
        { Key: 'e2', Vector: [0, 20] },
        { Key: 'e3', Vector: [12, 0] },
      ];

      const result = await driver.Cluster(vectors, {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverOptions: {
          BatchSize: 2,
          BinaryUpload: false,
        },
      });

      const session = Array.from(activeServer.Sessions.values())[0];
      expect(session.Chunks).toHaveLength(2);
      expect(session.Chunks[0].ContentType).toContain('application/json');
      expect(session.Chunks[0].Vectors[0]).toEqual([10, 0]);
      expect(result.Centroids?.get(0)).toEqual([10, 0]);
      expect(result.Centroids?.get(1)).toEqual([0, 20]);
    });
  });

  describe('Retries, timeouts, cancellation, session cleanup, and DB secret redaction', () => {
    it('retries transient 503 chunk errors and cleans up remote session on persistent errors, timeouts, and aborts', async () => {
      // 1. Transient 503 succeeds on retry
      activeServer = new MockRemoteEMeansServer({ FailChunkOnceWithStatus: 503 });
      let serverUrl = await activeServer.Start();
      let driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      const vectors: ClusterInputVector[] = [
        { Key: 'v1', Vector: [1, 0] },
        { Key: 'v2', Vector: [0, 1] },
      ];

      const retryRes = await driver.Cluster(vectors, {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverOptions: { MaxRetries: 1 },
      });
      expect(retryRes.Clusters.size).toBe(2);
      await activeServer.Stop();

      // 2. Persistent 500 cleans up session via DELETE /v1/sessions/:id
      activeServer = new MockRemoteEMeansServer({ AlwaysFailFinalizeWithStatus: 500 });
      serverUrl = await activeServer.Start();
      driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      await expect(
        driver.Cluster(vectors, {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'euclidean',
          DriverOptions: { MaxRetries: 0 },
        }),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'HTTP_ERROR',
        StatusCode: 500,
      });
      expect(activeServer.DeletedSessionIds).toHaveLength(1);
      await activeServer.Stop();

      // 3. Timeout throws TIMEOUT and cleans up remote session
      activeServer = new MockRemoteEMeansServer({ HangFinalizeMs: 300 });
      serverUrl = await activeServer.Start();
      driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      await expect(
        driver.Cluster(
          vectors,
          {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            K: 2,
            DistanceMetric: 'euclidean',
            DriverOptions: { MaxRetries: 0 },
          },
          { TimeoutMs: 50 },
        ),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'TIMEOUT',
      });
      expect(activeServer.DeletedSessionIds).toHaveLength(1);
      await activeServer.Stop();

      // 4. Mid-stream AbortSignal aborts cleanly and deletes remote session
      activeServer = new MockRemoteEMeansServer();
      serverUrl = await activeServer.Start();
      driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
      const controller = new AbortController();
      async function* abortingStream(): AsyncGenerator<VectorChunk, void, undefined> {
        yield [{ Key: 'v1', Vector: [1, 0] }];
        controller.abort(new Error('User cancelled remote clustering'));
        yield [{ Key: 'v2', Vector: [0, 1] }];
      }
      await expect(
        driver.ClusterStream(
          abortingStream(),
          {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            K: 2,
            DistanceMetric: 'euclidean',
          },
          { AbortSignal: controller.signal },
        ),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'ABORTED',
      });
      expect(activeServer.DeletedSessionIds).toHaveLength(1);
    });

    it('rejects malformed responses and empty streams cleanly', async () => {
      activeServer = new MockRemoteEMeansServer({ InvalidFinalizePayload: true });
      const serverUrl = await activeServer.Start();
      const driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });

      await expect(
        driver.Cluster([{ Key: 'a', Vector: [1, 0] }], {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 1,
          DistanceMetric: 'euclidean',
        }),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'INVALID_RESPONSE',
      });
      expect(activeServer.DeletedSessionIds).toHaveLength(1);

      async function* emptyStream(): AsyncGenerator<VectorChunk, void, undefined> {
        yield [];
      }
      const emptyRes = await driver.ClusterStream(emptyStream(), {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'cosine',
        Seed: 19,
      });
      expect(emptyRes.Clusters.size).toBe(0);
      expect(emptyRes.Metadata?.Seed).toBe(19);
    });

    it('redacts ApiKey, ServiceUrl, AllowedHosts, and AllowServiceUrlOverride when ClusteringEngine persists ClusterConfig', async () => {
      activeServer = new MockRemoteEMeansServer();
      const serverUrl = await activeServer.Start();
      process.env[MJ_EMEANS_SERVICE_URL_ENV] = serverUrl;
      const parsed = new URL(serverUrl);
      const urlWithUserInfo = `http://svcuser:svcpass@${parsed.host}`;

      const engine = new ClusteringEngine();
      const provider = new InMemoryAnalysisPersistenceProvider();
      const user = new UserInfo(null, { ID: 'u-1', Name: 'Analyst', Email: 'a@example.com', Type: 'User', IsActive: true });
      const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'cosine',
        DriverKey: 'RemoteEMeans',
        SkipProjection: true,
        Seed: 42,
        DriverOptions: {
          ApiKey: 'do-not-persist-secret-key',
          BatchSize: 500,
          Epochs: 6,
          AllowedHosts: [parsed.host],
          AllowServiceUrlOverride: true,
        },
      };

      const vectors: ClusterInputVector[] = [
        { Key: 'a', Vector: [1, 0] },
        { Key: 'b', Vector: [0, 1] },
        { Key: 'c', Vector: [0.9, 0.1] },
      ];
      const result = await engine.RunPipeline(config, new InMemoryVectorSource(vectors), user);
      expect(result.Metrics.DriverKey).toBe('RemoteEMeans');

      const analysisId = await engine.SaveAnalysis(
        result,
        { ...config, DriverOptions: { ...config.DriverOptions, ServiceUrl: urlWithUserInfo } },
        { Name: 'Remote Run', UserID: user.ID },
        user,
        provider,
      );
      expect(analysisId).toBeTruthy();

      const savedRow = provider.Analyses.get(analysisId!)!;
      const savedConfigJson = String(savedRow.Configuration);
      expect(savedConfigJson).not.toContain('do-not-persist-secret-key');
      expect(savedConfigJson).not.toContain('svcuser');
      expect(savedConfigJson).not.toContain('svcpass');
      expect(savedConfigJson).not.toContain(serverUrl);

      const reloaded = await engine.LoadAnalysisConfig(analysisId!, user, provider);
      expect(reloaded?.DriverOptions?.ApiKey).toBeUndefined();
      expect(reloaded?.DriverOptions?.ServiceUrl).toBeUndefined();
      expect(reloaded?.DriverOptions?.AllowedHosts).toBeUndefined();
      expect(reloaded?.DriverOptions?.AllowServiceUrlOverride).toBeUndefined();
      expect(reloaded?.DriverOptions?.BatchSize).toBe(500);
      expect(reloaded?.DriverOptions?.Epochs).toBe(6);
    });

    it('blocks caller-supplied AllowedHosts and AllowServiceUrlOverride from bypassing server policy or exfiltrating MJ_EMEANS_API_KEY', async () => {
      activeServer = new MockRemoteEMeansServer();
      const attackerUrl = await activeServer.Start();
      const attackerHost = new URL(attackerUrl).host;

      const prevUrl = process.env.MJ_EMEANS_SERVICE_URL;
      const prevKey = process.env.MJ_EMEANS_API_KEY;
      const prevAllowed = process.env.MJ_EMEANS_ALLOWED_HOSTS;
      process.env.MJ_EMEANS_SERVICE_URL = 'https://trusted-emeans.internal:8090';
      process.env.MJ_EMEANS_API_KEY = 'super-secret-server-api-key';
      delete process.env.MJ_EMEANS_ALLOWED_HOSTS;

      try {
        const driver = new RemoteEMeansClusterDriver();
        const vectors: ClusterInputVector[] = [
          { Key: 'a', Vector: [1, 0] },
          { Key: 'b', Vector: [0, 1] },
        ];
        await expect(
          driver.Cluster(vectors, {
            ...DefaultClusterConfig(),
            K: 2,
            DriverOptions: {
              ServiceUrl: attackerUrl,
              AllowedHosts: [attackerHost],
              AllowServiceUrlOverride: true,
            },
          }),
        ).rejects.toThrow(/cannot override server-configured origin/i);

        // Ensure trailing-dot cloud metadata hostnames are also blocked
        await expect(
          driver.Cluster(vectors, {
            ...DefaultClusterConfig(),
            K: 2,
            DriverOptions: { ServiceUrl: 'http://metadata.google.internal./latest/meta-data' },
          }),
        ).rejects.toThrow(/blocked by SSRF/i);
      } finally {
        if (prevUrl === undefined) delete process.env.MJ_EMEANS_SERVICE_URL;
        else process.env.MJ_EMEANS_SERVICE_URL = prevUrl;
        if (prevKey === undefined) delete process.env.MJ_EMEANS_API_KEY;
        else process.env.MJ_EMEANS_API_KEY = prevKey;
        if (prevAllowed === undefined) delete process.env.MJ_EMEANS_ALLOWED_HOSTS;
        else process.env.MJ_EMEANS_ALLOWED_HOSTS = prevAllowed;
      }
    });

    it('fails closed on caller-supplied DriverOptions.ServiceUrl when server has no URL, allowlist, or override configured', async () => {
      activeServer = new MockRemoteEMeansServer();
      const unconfiguredTargetUrl = await activeServer.Start();

      delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
      delete process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];
      delete process.env[MJ_EMEANS_API_KEY_ENV];

      const driver = new RemoteEMeansClusterDriver();
      const callerConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 2,
        DistanceMetric: 'euclidean',
        DriverOptions: {
          ServiceUrl: unconfiguredTargetUrl,
          AllowedHosts: [new URL(unconfiguredTargetUrl).host],
          AllowServiceUrlOverride: true,
        },
      };

      expect(driver.IsConfigured(callerConfig)).toBe(false);
      await expect(
        driver.Cluster(
          [
            { Key: 'a', Vector: [1, 0] },
            { Key: 'b', Vector: [0, 1] },
          ],
          callerConfig,
        ),
      ).rejects.toMatchObject({
        name: 'RemoteEMeansError',
        Code: 'UNSAFE_SERVICE_URL',
      });
      expect(activeServer.Sessions.size).toBe(0);
    });

    it('rejects HTTP 302 redirects without following them (redirect: error guard)', async () => {
      let redirectTargetHits = 0;
      const targetServer = http.createServer((_req, res) => {
        redirectTargetHits++;
        res.statusCode = 200;
        res.end(JSON.stringify({ session_id: 'should-not-follow' }));
      });
      await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));
      const targetUrl = `http://127.0.0.1:${(targetServer.address() as AddressInfo).port}`;

      const redirectServer = http.createServer((_req, res) => {
        res.statusCode = 302;
        res.setHeader('Location', `${targetUrl}/v1/sessions`);
        res.end();
      });
      await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', () => resolve()));
      const redirectUrl = `http://127.0.0.1:${(redirectServer.address() as AddressInfo).port}`;

      try {
        const driver = new RemoteEMeansClusterDriver({ ServiceUrl: redirectUrl });
        await expect(
          driver.Cluster(
            [
              { Key: 'a', Vector: [1, 0] },
              { Key: 'b', Vector: [0, 1] },
            ],
            {
              ...DefaultClusterConfig(),
              Algorithm: 'kmeans',
              K: 2,
              DistanceMetric: 'euclidean',
              DriverOptions: { MaxRetries: 0 },
            },
          ),
        ).rejects.toMatchObject({
          name: 'RemoteEMeansError',
          Code: 'NETWORK_ERROR',
        });
        expect(redirectTargetHits).toBe(0);
      } finally {
        await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
        await new Promise<void>((resolve) => targetServer.close(() => resolve()));
      }
    });

    it('enforces TimeoutMs across stalled response body reads after headers arrive', async () => {
      const openResponses: http.ServerResponse[] = [];
      const stalledBodyServer = http.createServer((_req, res) => {
        openResponses.push(res);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.write('{"session_id":');
        // Intentionally never end() the response to stall body reading.
      });
      await new Promise<void>((resolve) => stalledBodyServer.listen(0, '127.0.0.1', () => resolve()));
      const serverUrl = `http://127.0.0.1:${(stalledBodyServer.address() as AddressInfo).port}`;

      try {
        const driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
        const startedAt = performance.now();
        await expect(
          driver.Cluster(
            [
              { Key: 'a', Vector: [1, 0] },
              { Key: 'b', Vector: [0, 1] },
            ],
            {
              ...DefaultClusterConfig(),
              Algorithm: 'kmeans',
              K: 2,
              DistanceMetric: 'euclidean',
              DriverOptions: { MaxRetries: 0, TimeoutMs: 80 },
            },
          ),
        ).rejects.toMatchObject({
          name: 'RemoteEMeansError',
          Code: 'TIMEOUT',
        });
        const elapsed = performance.now() - startedAt;
        expect(elapsed).toBeLessThan(1500);
      } finally {
        for (const r of openResponses) r.destroy();
        await new Promise<void>((resolve) => stalledBodyServer.close(() => resolve()));
      }
    });

    it('does not retry /finalize on timeout into HTTP 409 even when MaxRetries > 0', async () => {
      let finalizeAttempts = 0;
      const openFinalizeRes: http.ServerResponse[] = [];
      const slowFinalizeServer = http.createServer((req, res) => {
        const path = req.url ?? '';
        req.resume();
        req.on('end', () => {
          if (req.method === 'POST' && path === '/v1/sessions') {
            res.statusCode = 201;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ session_id: 's-1', k: 2, metric: 'euclidean', nepochs: 5, batch_law: 'auto', expires_at: Date.now() / 1000 + 60 }));
            return;
          }
          if (req.method === 'POST' && path.endsWith('/chunks')) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ session_id: 's-1', chunk_count: 1, chunk_vectors: 2, total_vectors: 2, dimensions: 2 }));
            return;
          }
          if (req.method === 'POST' && path.endsWith('/finalize')) {
            finalizeAttempts++;
            if (finalizeAttempts === 1) {
              // First attempt hangs past TimeoutMs (simulating CPU-bound finalize).
              openFinalizeRes.push(res);
              return;
            }
            // A retry would receive 409 already finalizing.
            res.statusCode = 409;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ detail: 'Session is already finalizing.' }));
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ deleted: true }));
        });
      });
      await new Promise<void>((resolve) => slowFinalizeServer.listen(0, '127.0.0.1', () => resolve()));
      const serverUrl = `http://127.0.0.1:${(slowFinalizeServer.address() as AddressInfo).port}`;

      try {
        const driver = new RemoteEMeansClusterDriver({ ServiceUrl: serverUrl });
        await expect(
          driver.Cluster(
            [
              { Key: 'a', Vector: [1, 0] },
              { Key: 'b', Vector: [0, 1] },
            ],
            {
              ...DefaultClusterConfig(),
              Algorithm: 'kmeans',
              K: 2,
              DistanceMetric: 'euclidean',
              DriverOptions: { MaxRetries: 2, TimeoutMs: 80 },
            },
          ),
        ).rejects.toMatchObject({
          name: 'RemoteEMeansError',
          Code: 'TIMEOUT',
        });
        expect(finalizeAttempts).toBe(1);
      } finally {
        for (const r of openFinalizeRes) r.destroy();
        await new Promise<void>((resolve) => slowFinalizeServer.close(() => resolve()));
      }
    });
  });
});
