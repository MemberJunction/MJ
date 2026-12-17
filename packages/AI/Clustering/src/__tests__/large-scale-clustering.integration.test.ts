import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { MJClusterAnalysisClusterEntity, MJClusterAnalysisEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CreateSeededRandom, SimpleVectorService, VectorEntry } from '@memberjunction/ai-vectors-memory';
import {
  BaseClusterAlgorithm,
  BoundedClusterTopMSelector,
  ClampUmapSampleSize,
  ClusterConfig,
  ClusterDriverCapabilities,
  ClusterInputVector,
  ClusterMetrics,
  ClusteringEngine,
  ClusterNamer,
  ComputeVectorCentroidDistance,
  DEFAULT_REPRESENTATIVE_SAMPLE_SIZE,
  DEFAULT_UMAP_SAMPLE_SIZE,
  DefaultClusterConfig,
  DimensionalityReducer,
  IClusterVectorSource,
  InMemoryVectorSource,
  MJ_EMEANS_SERVICE_URL_ENV,
  NormalizeVectorL2,
  SeededReservoirSampler,
  SelectStratifiedUmapSample,
  VectorChunk,
  VectorClusterResult,
} from '../index';

interface TopicCohortSpec {
  readonly CohortIndex: number;
  readonly DomainEntity: string;
  readonly EntityID: string;
  readonly EntityDocumentID: string;
  readonly TopicName: string;
  readonly AxisIndex: number;
}

const MULTI_DOMAIN_COHORTS: readonly TopicCohortSpec[] = [
  {
    CohortIndex: 0,
    DomainEntity: 'MJ: Organizations',
    EntityID: '10000001-0000-4000-8000-000000000001',
    EntityDocumentID: '20000001-0000-4000-8000-000000000001',
    TopicName: 'Cloud Infrastructure & FinOps Accounts',
    AxisIndex: 0,
  },
  {
    CohortIndex: 1,
    DomainEntity: 'MJ: Contacts',
    EntityID: '10000001-0000-4000-8000-000000000002',
    EntityDocumentID: '20000001-0000-4000-8000-000000000002',
    TopicName: 'Enterprise Security & Compliance Leaders',
    AxisIndex: 3,
  },
  {
    CohortIndex: 2,
    DomainEntity: 'MJ: Knowledge Articles',
    EntityID: '10000001-0000-4000-8000-000000000003',
    EntityDocumentID: '20000001-0000-4000-8000-000000000003',
    TopicName: 'Vector Search & Retrieval Runbooks',
    AxisIndex: 6,
  },
  {
    CohortIndex: 3,
    DomainEntity: 'MJ: Products',
    EntityID: '10000001-0000-4000-8000-000000000004',
    EntityDocumentID: '20000001-0000-4000-8000-000000000004',
    TopicName: 'Autonomous Workflow Connectors',
    AxisIndex: 9,
  },
  {
    CohortIndex: 4,
    DomainEntity: 'MJ: Knowledge Articles',
    EntityID: '10000001-0000-4000-8000-000000000003',
    EntityDocumentID: '20000001-0000-4000-8000-000000000003',
    TopicName: 'Distributed Telemetry & Cost Governance',
    AxisIndex: 12,
  },
];

/**
 * Lazy, bounded-memory multi-domain vector source generating deterministic chunks on demand
 * (mirrors `EntityDocumentVectorSource.StreamVectors` keyset paging without holding 100K vectors
 * in a test array before `ClusteringEngine.RunPipeline` starts).
 */
class LazyMultiDomainVectorSource implements IClusterVectorSource {
  constructor(
    private readonly totalCount: number,
    private readonly dimensions: number = 16,
    private readonly seed: number = 2026,
    private readonly cohorts: readonly TopicCohortSpec[] = MULTI_DOMAIN_COHORTS,
  ) {}

  public async CountVectors(config: ClusterConfig): Promise<number> {
    if (config.MaxVectors !== undefined) {
      return Math.min(Math.max(0, Math.trunc(config.MaxVectors)), this.totalCount);
    }
    return this.totalCount;
  }

  public async FetchVectors(config: ClusterConfig): Promise<ClusterInputVector[]> {
    const cap = config.MaxRecords && config.MaxRecords > 0 ? Math.min(config.MaxRecords, this.totalCount) : this.totalCount;
    const out: ClusterInputVector[] = new Array(cap);
    for (let i = 0; i < cap; i++) {
      out[i] = this.makeVector(i);
    }
    return out;
  }

  public async *StreamVectors(
    config: ClusterConfig,
    pageSize: number = 2_000,
  ): AsyncGenerator<VectorChunk, void, undefined> {
    const limit = config.MaxVectors !== undefined
      ? Math.min(Math.max(0, Math.trunc(config.MaxVectors)), this.totalCount)
      : this.totalCount;
    const step = Math.max(1, Math.trunc(pageSize));
    for (let offset = 0; offset < limit; offset += step) {
      const end = Math.min(offset + step, limit);
      const chunk: ClusterInputVector[] = new Array(end - offset);
      for (let idx = offset; idx < end; idx++) {
        chunk[idx - offset] = this.makeVector(idx);
      }
      yield chunk;
    }
  }

  private makeVector(index: number): ClusterInputVector {
    const cohort = this.cohorts[index % this.cohorts.length];
    const rng = CreateSeededRandom((this.seed + Math.imul(index + 1, 2654435761)) >>> 0);
    const vec = new Array<number>(this.dimensions);
    for (let d = 0; d < this.dimensions; d++) {
      vec[d] = (rng() - 0.5) * 0.08;
    }
    vec[cohort.AxisIndex % this.dimensions] += 1.0;
    const unitVec = NormalizeVectorL2(vec);

    return {
      Key: `rec-${String(index).padStart(6, '0')}`,
      Label: `${cohort.TopicName} #${index}`,
      Vector: unitVec,
      Metadata: {
        EntityID: cohort.EntityID,
        EntityName: cohort.DomainEntity,
        EntityDocumentID: cohort.EntityDocumentID,
        TopicCohort: cohort.CohortIndex,
      },
    };
  }
}

/**
 * Compact typed-array in-process mock e-means HTTP server implementing the
 * `/v1/sessions -> /v1/sessions/:id/chunks -> /v1/sessions/:id/finalize` protocol.
 * Stores streamed vectors in flat `Float32Array` chunks (no `number[][]` JS array explosion)
 * and runs deterministic seeded K-Means++ + Lloyd refinement on typed arrays so 100K+
 * end-to-end runs finish rapidly inside the Vitest process with minimal heap footprint.
 */
class CompactMockEMeansServer {
  private server: http.Server | null = null;
  public readonly StartedSessions: Array<{ SessionId: string; K: number; Metric: string; Seed?: number }> = [];
  public TotalVectorsUploaded = 0;
  public TotalChunksUploaded = 0;

  private readonly sessions = new Map<
    string,
    {
      K: number;
      Metric: 'cosine' | 'euclidean';
      Seed?: number;
      Dimensions: number;
      Chunks: Float32Array[];
      TotalVectors: number;
    }
  >();
  private nextId = 1;

  public async Start(): Promise<string> {
    this.server = http.createServer(async (req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];
      const body = await readHttpBuffer(req);

      if (req.method === 'POST' && urlPath === '/v1/sessions') {
        const parsed = JSON.parse(body.toString('utf8')) as {
          k: number;
          metric: 'cosine' | 'euclidean';
          seed?: number;
          dimensions?: number;
        };
        const sid = `mock-emeans-sess-${this.nextId++}`;
        this.sessions.set(sid, {
          K: Math.max(1, Math.trunc(parsed.k)),
          Metric: parsed.metric,
          Seed: parsed.seed,
          Dimensions: parsed.dimensions ?? 0,
          Chunks: [],
          TotalVectors: 0,
        });
        this.StartedSessions.push({ SessionId: sid, K: parsed.k, Metric: parsed.metric, Seed: parsed.seed });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: sid }));
        return;
      }

      const chunkMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/chunks$/);
      if (req.method === 'POST' && chunkMatch) {
        const sid = decodeURIComponent(chunkMatch[1]);
        const sess = this.sessions.get(sid);
        if (!sess) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Session not found' }));
          return;
        }
        const count = body.readUInt32LE(0);
        const dims = body.readUInt32LE(4);
        if (sess.Dimensions === 0) {
          sess.Dimensions = dims;
        }
        const floats = new Float32Array(count * dims);
        for (let i = 0; i < floats.length; i++) {
          floats[i] = body.readFloatLE(8 + i * 4);
        }
        sess.Chunks.push(floats);
        sess.TotalVectors += count;
        this.TotalVectorsUploaded += count;
        this.TotalChunksUploaded++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: sid, chunk_vectors: count, total_vectors: sess.TotalVectors }));
        return;
      }

      const finalizeMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/finalize$/);
      if (req.method === 'POST' && finalizeMatch) {
        const sid = decodeURIComponent(finalizeMatch[1]);
        const sess = this.sessions.get(sid);
        if (!sess) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Session not found' }));
          return;
        }
        const finalizePayload = JSON.parse(body.toString('utf8')) as { seed?: number };
        const effectiveSeed = finalizePayload.seed ?? sess.Seed ?? 42;
        const result = solveCompactKMeans(sess.Chunks, sess.TotalVectors, sess.Dimensions, sess.K, sess.Metric, effectiveSeed);
        sess.Chunks.length = 0;
        this.sessions.delete(sid);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      const deleteMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMatch) {
        const sid = decodeURIComponent(deleteMatch[1]);
        this.sessions.delete(sid);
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

function readHttpBuffer(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => parts.push(chunk));
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function solveCompactKMeans(
  chunks: readonly Float32Array[],
  n: number,
  dims: number,
  kRequested: number,
  metric: 'cosine' | 'euclidean',
  seed: number,
): {
  centroids: number[][];
  assignments: number[];
  distances: number[];
  iterations: number;
  inertia: number;
  cluster_duration_ms: number;
} {
  const start = performance.now();
  const k = Math.min(kRequested, Math.max(1, n));
  const data = new Float32Array(n * dims);
  let writeOffset = 0;
  for (const chunk of chunks) {
    data.set(chunk, writeOffset);
    writeOffset += chunk.length;
  }

  // Deterministic furthest-first / seeded initialization over a bounded sample of rows
  const rng = CreateSeededRandom(seed);
  const centroids = new Float64Array(k * dims);
  const firstRow = Math.floor(rng() * n);
  for (let d = 0; d < dims; d++) {
    centroids[d] = data[firstRow * dims + d];
  }

  const probeCount = Math.min(n, 1_000);
  for (let c = 1; c < k; c++) {
    let bestRow = 0;
    let bestDist = -1;
    for (let p = 0; p < probeCount; p++) {
      const r = probeCount === n ? p : Math.floor(rng() * n);
      let minDist = Infinity;
      const rOff = r * dims;
      for (let prev = 0; prev < c; prev++) {
        const dist = sqDistF32F64(data, rOff, centroids, prev * dims, dims);
        if (dist < minDist) {
          minDist = dist;
        }
      }
      if (minDist > bestDist) {
        bestDist = minDist;
        bestRow = r;
      }
    }
    for (let d = 0; d < dims; d++) {
      centroids[c * dims + d] = data[bestRow * dims + d];
    }
  }

  // 4 fast Lloyd refinement passes on typed arrays (keeps 100K clustering < 200ms)
  const assignments = new Int32Array(n);
  const counts = new Int32Array(k);
  const accum = new Float64Array(k * dims);
  const maxIters = 4;
  let inertia = 0;

  for (let iter = 0; iter < maxIters; iter++) {
    counts.fill(0);
    accum.fill(0);
    inertia = 0;
    for (let r = 0; r < n; r++) {
      const rOff = r * dims;
      let bestC = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const dSq = sqDistF32F64(data, rOff, centroids, c * dims, dims);
        if (dSq < bestDist) {
          bestDist = dSq;
          bestC = c;
        }
      }
      assignments[r] = bestC;
      counts[bestC]++;
      inertia += bestDist;
      const cOff = bestC * dims;
      for (let d = 0; d < dims; d++) {
        accum[cOff + d] += data[rOff + d];
      }
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue;
      const cOff = c * dims;
      for (let d = 0; d < dims; d++) {
        centroids[cOff + d] = accum[cOff + d] / counts[c];
      }
      if (metric === 'cosine') {
        let normSq = 0;
        for (let d = 0; d < dims; d++) normSq += centroids[cOff + d] * centroids[cOff + d];
        const norm = Math.sqrt(normSq) || 1;
        for (let d = 0; d < dims; d++) centroids[cOff + d] /= norm;
      }
    }
  }

  const distances = new Array<number>(n);
  const outAssignments = new Array<number>(n);
  for (let r = 0; r < n; r++) {
    const c = assignments[r];
    outAssignments[r] = c;
    const dSq = sqDistF32F64(data, r * dims, centroids, c * dims, dims);
    distances[r] = metric === 'cosine' ? Math.max(0, dSq / 2) : Math.sqrt(Math.max(0, dSq));
  }

  const outCentroids: number[][] = [];
  for (let c = 0; c < k; c++) {
    const row = new Array<number>(dims);
    for (let d = 0; d < dims; d++) {
      row[d] = centroids[c * dims + d];
    }
    outCentroids.push(row);
  }

  return {
    centroids: outCentroids,
    assignments: outAssignments,
    distances,
    iterations: maxIters,
    inertia,
    cluster_duration_ms: Math.max(0.1, performance.now() - start),
  };
}

function sqDistF32F64(a: Float32Array, aOff: number, b: Float64Array, bOff: number, dims: number): number {
  let sum = 0;
  for (let d = 0; d < dims; d++) {
    const diff = a[aOff + d] - b[bOff + d];
    sum += diff * diff;
  }
  return sum;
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

class InMemoryPersistenceStore extends ProviderBase {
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
          if (!data.ID) data.ID = `large-scale-analysis-${this.nextId++}`;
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
  public override get InstanceConnectionString(): string { return 'mock://large-scale-test'; }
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

const originalServiceUrl = process.env[MJ_EMEANS_SERVICE_URL_ENV];

describe('Large-Scale Clustering: Sampled UMAP, Centroid-Nearest Naming & 100K+ Streaming Integration', () => {
  let mockServer: CompactMockEMeansServer | null = null;
  const mockUser = new UserInfo(null, {
    ID: 'km-steward-1',
    Name: 'Enterprise Knowledge Manager',
    Email: 'km@example.com',
    Type: 'User',
    IsActive: true,
  });

  beforeEach(() => {
    delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalServiceUrl === undefined) {
      delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
    } else {
      process.env[MJ_EMEANS_SERVICE_URL_ENV] = originalServiceUrl;
    }
    if (mockServer) {
      await mockServer.Stop();
      mockServer = null;
    }
  });

  describe('REQ-3.3.1: Sampled UMAP projection on centroids plus deterministic seeded point sample', () => {
    it('runs UMAP on centroids + seeded stratified point sample when n exceeds UmapSampleSize and records ProjectionSampled=true', async () => {
      expect(DEFAULT_UMAP_SAMPLE_SIZE).toBe(5_000);
      expect(ClampUmapSampleSize()).toBe(5_000);
      expect(ClampUmapSampleSize(1)).toBe(2);
      expect(ClampUmapSampleSize(999_999)).toBe(50_000);

      const vectors: ClusterInputVector[] = [];
      const rng = CreateSeededRandom(42);
      const numClusters = 4;
      const totalN = 480;
      for (let i = 0; i < totalN; i++) {
        const c = i % numClusters;
        const vec = [0, 0, 0, 0, 0, 0];
        vec[c] = 10;
        for (let d = 0; d < vec.length; d++) {
          vec[d] += (rng() - 0.5) * 0.4;
        }
        vectors.push({ Key: `pt-${i}`, Label: `Point ${i}`, Vector: vec, Metadata: { cohort: c } });
      }

      const reduceSpy = vi.spyOn(DimensionalityReducer.prototype, 'Reduce');
      const engine = new ClusteringEngine();
      const provider = new InMemoryPersistenceStore();

      const sampledConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: numClusters,
        DistanceMetric: 'euclidean',
        MaxRecords: 1_000,
        UmapSampleSize: 80,
        Seed: 1234,
        NameClusters: false,
      };

      const run1 = await engine.RunPipeline(sampledConfig, new InMemoryVectorSource(vectors), mockUser);
      const run2 = await engine.RunPipeline(sampledConfig, new InMemoryVectorSource(vectors), mockUser);

      // Reducer received ONLY 80 sampled points + 4 cluster centroids (84 inputs), never all 480 vectors
      expect(reduceSpy).toHaveBeenCalledTimes(2);
      const firstMap = reduceSpy.mock.calls[0][0];
      expect(firstMap.size).toBe(80 + numClusters);

      expect(run1.Metrics.ProjectionSampled).toBe(true);
      expect(run1.Metrics.ProjectionSampleSize).toBe(80);
      expect(run1.Metrics.RecordCount).toBe(totalN);
      expect(run1.Points).toHaveLength(80);
      expect(run1.Clusters.reduce((sum, c) => sum + c.MemberCount, 0)).toBe(totalN);

      // Every cluster has representation in the stratified sample
      const representedClusters = new Set(run1.Points.map((p) => p.ClusterIndex));
      expect(representedClusters.size).toBe(numClusters);

      // Deterministic seed replay produces identical sampled UMAP coordinates
      expect(run1.Points).toEqual(run2.Points);
      expect(run1.Clusters).toEqual(run2.Clusters);

      // Persistence & reload preserve UmapSampleSize, ProjectionSampled, and ProjectionSampleSize
      const analysisId = await engine.SaveAnalysis(
        run1,
        sampledConfig,
        { Name: 'Sampled UMAP Analysis', UserID: mockUser.ID },
        mockUser,
        provider,
      );
      expect(analysisId).toBeTruthy();
      const persisted = provider.Analyses.get(analysisId!)!;
      const parsedMetrics: ClusterMetrics = engine.ParsePersistedMetrics(persisted.Metrics);
      expect(parsedMetrics.ProjectionSampled).toBe(true);
      expect(parsedMetrics.ProjectionSampleSize).toBe(80);

      const reloadedConfig = await engine.LoadAnalysisConfig(analysisId!, mockUser, provider);
      expect(reloadedConfig?.UmapSampleSize).toBe(80);

      // Small-n (<= UmapSampleSize) keeps ProjectionSampled=false and projects all points without centroid landmarks
      reduceSpy.mockClear();
      const unsampledConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 3,
        DistanceMetric: 'euclidean',
        MaxRecords: 60,
        Seed: 1234,
        NameClusters: false,
      };
      const unsampled = await engine.RunPipeline(unsampledConfig, new InMemoryVectorSource(vectors.slice(0, 60)), mockUser);
      expect(reduceSpy.mock.calls[0][0].size).toBe(60);
      expect(unsampled.Metrics.ProjectionSampled).toBe(false);
      expect(unsampled.Metrics.ProjectionSampleSize).toBe(60);
      expect(unsampled.Points).toHaveLength(60);

      // Reject invalid UmapSampleSize / RepresentativeSampleSize
      await expect(
        engine.RunPipeline({ ...unsampledConfig, UmapSampleSize: 0 }, new InMemoryVectorSource(vectors.slice(0, 20)), mockUser),
      ).rejects.toThrow(/UmapSampleSize/);
      await expect(
        engine.RunPipeline(
          { ...unsampledConfig, RepresentativeSampleSize: Number.NaN },
          new InMemoryVectorSource(vectors.slice(0, 20)),
          mockUser,
        ),
      ).rejects.toThrow(/RepresentativeSampleSize/);
    });
  });

  describe('REQ-3.3.2: Bounded-memory centroid-nearest representative selection for LLM naming', () => {
    it('selects top-m nearest-to-centroid members via bounded per-cluster heaps in O(k * m) memory', async () => {
      // Direct BoundedClusterTopMSelector & SeededReservoirSampler invariants
      const selector = new BoundedClusterTopMSelector(3);
      for (let i = 0; i < 1_000; i++) {
        selector.Offer({
          Key: `item-${i}`,
          Label: `Item ${i}`,
          ClusterIndex: i % 2,
          Distance: 1000 - i, // best items appear at the very end
          Metadata: {},
        });
      }
      expect(selector.TotalRetainedCount).toBe(6); // strictly O(k * m) = 2 * 3
      const topByCluster = selector.GetTopByCluster();
      expect(topByCluster.get(0)?.map((c) => c.Key)).toEqual(['item-998', 'item-996', 'item-994']);
      expect(topByCluster.get(1)?.map((c) => c.Key)).toEqual(['item-999', 'item-997', 'item-995']);

      // Ignores outliers and non-finite distances
      selector.Offer({ Key: 'noise', Label: 'Noise', ClusterIndex: -1, Distance: 0.001, Metadata: {} });
      selector.Offer({ Key: 'bad', Label: 'Bad', ClusterIndex: 0, Distance: Number.NaN, Metadata: {} });
      expect(selector.TotalRetainedCount).toBe(6);

      // SeededReservoirSampler bounded memory & reproducibility
      const resA = new SeededReservoirSampler<number>(50, 99);
      const resB = new SeededReservoirSampler<number>(50, 99);
      for (let i = 0; i < 5_000; i++) {
        resA.Add(i);
        resB.Add(i);
      }
      expect(resA.TotalSeen).toBe(5_000);
      expect(resA.Items()).toHaveLength(50);
      expect(resA.Items()).toEqual(resB.Items());

      // Pipeline test: place far-edge points FIRST and true centroid-nearest representatives at the END
      mockServer = new CompactMockEMeansServer();
      const serverUrl = await mockServer.Start();

      const repPerCluster = 4;
      const farCountPerCluster = 1_500;
      const corpus: ClusterInputVector[] = [];
      for (let i = 0; i < farCountPerCluster; i++) {
        const sign = i % 2 === 0 ? 1 : -1;
        corpus.push({
          Key: `c0-far-${i}`,
          Label: `Far Edge Alpha ${i}`,
          Vector: NormalizeVectorL2([1.0, sign * 0.45, 0.0, 0.0]),
          Metadata: { kind: 'far' },
        });
        corpus.push({
          Key: `c1-far-${i}`,
          Label: `Far Edge Beta ${i}`,
          Vector: NormalizeVectorL2([0.0, 0.0, sign * 0.45, 1.0]),
          Metadata: { kind: 'far' },
        });
      }
      for (let i = 0; i < repPerCluster; i++) {
        corpus.push({
          Key: `c0-near-${i}`,
          Label: `Core Alpha Anchor ${i}`,
          Vector: NormalizeVectorL2([1.0, 0.002 * (i + 1), 0.0, 0.0]),
          Metadata: { kind: 'near' },
        });
        corpus.push({
          Key: `c1-near-${i}`,
          Label: `Core Beta Anchor ${i}`,
          Vector: NormalizeVectorL2([0.0, 0.0, 0.002 * (i + 1), 1.0]),
          Metadata: { kind: 'near' },
        });
      }

      // Mock AIEngineBase + AIPromptRunner so real ClusterNamer builds the prompt payload from representatives
      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      Object.defineProperty(AIEngineBase.Instance, 'Prompts', {
        configurable: true,
        get: () => [{ Name: 'Name Clusters' }],
      });
      let capturedPromptClusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }> = [];
      vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async (params) => {
        const data = params.data as { clusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }> };
        capturedPromptClusters = data.clusters;
        return {
          success: true,
          result: {
            labels: data.clusters.map((c) => ({
              clusterIndex: c.clusterIndex,
              label: c.sampleLabels[0]?.includes('Alpha') ? 'Alpha Core Theme' : 'Beta Core Theme',
            })),
          },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>;
      });

      const prevServiceUrl = process.env.MJ_EMEANS_SERVICE_URL;
      process.env.MJ_EMEANS_SERVICE_URL = serverUrl;
      const engine = new ClusteringEngine();
      let result;
      try {
        result = await engine.RunPipeline(
          {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            K: 2,
            DistanceMetric: 'cosine',
            DriverKey: 'RemoteEMeans',
            UmapSampleSize: 200,
            RepresentativeSampleSize: repPerCluster,
            NameClusters: true,
            Seed: 42,
            DriverOptions: { BatchSize: 500 },
          },
          new InMemoryVectorSource(corpus),
          mockUser,
        );
      } finally {
        if (prevServiceUrl === undefined) delete process.env.MJ_EMEANS_SERVICE_URL;
        else process.env.MJ_EMEANS_SERVICE_URL = prevServiceUrl;
      }

      expect(result.Metrics.RecordCount).toBe(corpus.length);
      expect(result.Metrics.ProjectionSampled).toBe(true);
      expect(capturedPromptClusters).toHaveLength(2);
      for (const sample of capturedPromptClusters) {
        expect(sample.sampleLabels).toHaveLength(repPerCluster);
        // Every label fed to LLM naming MUST be one of the centroid-nearest anchors placed at the end
        for (const label of sample.sampleLabels) {
          expect(label).toMatch(/^Core (Alpha|Beta) Anchor/);
        }
      }
      expect(result.Clusters.map((c) => c.Label).sort()).toEqual(['Alpha Core Theme', 'Beta Core Theme']);
      expect(ComputeVectorCentroidDistance([1, 0], [1, 0], 'cosine')).toBeCloseTo(0, 6);
    });

    it('falls back to bounded streaming Centroids scan when a streaming driver omits DistancesToCentroid', async () => {
      class CentroidOnlyStreamingDriver extends BaseClusterAlgorithm {
        public override get DriverKey(): string {
          return 'CentroidOnlyStreamingTest';
        }
        public override get Capabilities(): ClusterDriverCapabilities {
          return {
            SupportedAlgorithms: ['kmeans'],
            SupportedMetrics: ['cosine', 'euclidean'],
            SupportsAutoK: false,
            SupportsStreaming: true,
            SupportsCancellation: true,
            SupportsDeterministicSeed: true,
            ExecutionMode: 'remote',
          };
        }
        protected override async DoCluster(vectors: readonly ClusterInputVector[], config: ClusterConfig): Promise<VectorClusterResult> {
          async function* oneChunk(): AsyncGenerator<VectorChunk, void, undefined> {
            yield vectors.slice();
          }
          return this.ClusterStream(oneChunk(), config);
        }
        public override async ClusterStream(
          vectorStream: AsyncIterable<VectorChunk>,
          config: ClusterConfig,
        ): Promise<VectorClusterResult> {
          this.ValidateStreamCall(config);
          const c0: string[] = [];
          const c1: string[] = [];
          for await (const chunk of vectorStream) {
            for (const item of chunk) {
              if (item.Vector[0] >= item.Vector[1]) c0.push(item.Key);
              else c1.push(item.Key);
            }
          }
          return {
            Clusters: new Map<number, string[]>([
              [0, c0],
              [1, c1],
            ]),
            Centroids: new Map<number, number[]>([
              [0, [1, 0]],
              [1, [0, 1]],
            ]),
            // Intentionally omit DistancesToCentroid & DistanceKeys to exercise streaming Centroids fallback
            Metadata: { Metric: config.DistanceMetric, SilhouetteScore: 0.91 },
          };
        }
      }

      const driver = new CentroidOnlyStreamingDriver();
      const cf = MJGlobal.Instance.ClassFactory;
      const origGetReg = cf.GetRegistration.bind(cf);
      const origCreate = cf.CreateInstance.bind(cf);
      vi.spyOn(cf, 'GetRegistration').mockImplementation((base, key) => {
        if (base === BaseClusterAlgorithm && key === 'CentroidOnlyStreamingTest') {
          return { BaseClass: BaseClusterAlgorithm, RootClass: BaseClusterAlgorithm, SubClass: CentroidOnlyStreamingDriver, Key: 'CentroidOnlyStreamingTest', Priority: 1 } as ReturnType<typeof origGetReg>;
        }
        return origGetReg(base, key);
      });
      vi.spyOn(cf, 'CreateInstance').mockImplementation(<T>(base: Parameters<typeof origCreate>[0], key: string | null = null, ...args: Parameters<typeof origCreate>[2][]): T | null => {
        if (base === BaseClusterAlgorithm && key === 'CentroidOnlyStreamingTest') {
          return driver as T;
        }
        return origCreate<T>(base, key, ...args);
      });

      const farAndNear: ClusterInputVector[] = [
        ...Array.from({ length: 400 }, (_, i) => ({
          Key: `far-0-${i}`,
          Label: `Outer Ring 0 #${i}`,
          Vector: NormalizeVectorL2([1, 0.5]),
        })),
        ...Array.from({ length: 400 }, (_, i) => ({
          Key: `far-1-${i}`,
          Label: `Outer Ring 1 #${i}`,
          Vector: NormalizeVectorL2([0.5, 1]),
        })),
        { Key: 'near-0-best', Label: 'Exact Center 0', Vector: [1, 0] },
        { Key: 'near-0-second', Label: 'Second Center 0', Vector: NormalizeVectorL2([1, 0.02]) },
        { Key: 'near-1-best', Label: 'Exact Center 1', Vector: [0, 1] },
        { Key: 'near-1-second', Label: 'Second Center 1', Vector: NormalizeVectorL2([0.02, 1]) },
      ];

      let passedNamingPoints: Array<{ ClusterIndex: number; Label: string }> = [];
      vi.spyOn(ClusterNamer.prototype, 'NameClusters').mockImplementation(async (clusters, points) => {
        passedNamingPoints = points.map((p) => ({ ClusterIndex: p.ClusterIndex, Label: p.Label }));
        for (const c of clusters) {
          c.Label = `Named ${c.Index}`;
        }
      });

      const engine = new ClusteringEngine();
      const res = await engine.RunPipeline(
        {
          ...DefaultClusterConfig(),
          Algorithm: 'kmeans',
          K: 2,
          DistanceMetric: 'cosine',
          DriverKey: 'CentroidOnlyStreamingTest',
          UmapSampleSize: 50,
          RepresentativeSampleSize: 2,
          NameClusters: true,
          Seed: 42,
        },
        new InMemoryVectorSource(farAndNear),
        mockUser,
      );

      expect(res.Metrics.DriverKey).toBe('CentroidOnlyStreamingTest');
      expect(res.Metrics.ProjectionSampled).toBe(true);
      expect(passedNamingPoints.filter((p) => p.ClusterIndex === 0).map((p) => p.Label)).toEqual([
        'Exact Center 0',
        'Second Center 0',
      ]);
      expect(passedNamingPoints.filter((p) => p.ClusterIndex === 1).map((p) => p.Label)).toEqual([
        'Exact Center 1',
        'Second Center 1',
      ]);
    });
  });

  describe('REQ-3.3.3: Multi-domain seeded integration & 100K+ scale streaming end-to-end verification', () => {
    it('streams 100K multi-domain vectors with Auto-K, deterministic Seed, sampled UMAP, centroid-nearest naming, bounded heap, and unchanged small-n defaults', async () => {
      mockServer = new CompactMockEMeansServer();
      const serverUrl = await mockServer.Start();
      process.env[MJ_EMEANS_SERVICE_URL_ENV] = serverUrl;

      const engine = new ClusteringEngine();
      const provider = new InMemoryPersistenceStore();
      const source100K = new LazyMultiDomainVectorSource(100_000, 16, 2026, MULTI_DOMAIN_COHORTS);

      // Mock ClusterNamer prompt execution to verify representative domain labels across >=3 entities
      let receivedRepresentativeBatches: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }> = [];
      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      Object.defineProperty(AIEngineBase.Instance, 'Prompts', {
        configurable: true,
        get: () => [{ Name: 'Name Clusters' }],
      });
      vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async (params) => {
        const data = params.data as { clusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }> };
        receivedRepresentativeBatches = data.clusters;
        return {
          success: true,
          result: {
            labels: data.clusters.map((c) => ({
              clusterIndex: c.clusterIndex,
              label: `Domain Cluster ${c.clusterIndex + 1}`,
            })),
          },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>;
      });

      // 1. 100K streaming run with Auto-K (K omitted!), default UmapSampleSize=5000, NameClusters=true
      const heapBefore = process.memoryUsage().heapUsed;
      const autoK100KConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: undefined, // Auto-K without picking K!
        AutoK: true,
        Strategy: 'xmeans',
        MinK: 2,
        MaxK: 8,
        DistanceMetric: 'cosine',
        LargeScaleThreshold: 50_000,
        SilhouetteSampleSize: 1_500,
        // Use default UmapSampleSize (5,000) to verify default 5K sampled UMAP at 100K scale
        NameClusters: true,
        Seed: 42,
        DriverOptions: { BatchSize: 2_500 },
      };

      const run1 = await engine.RunPipeline(autoK100KConfig, source100K, mockUser);
      const heapAfter = process.memoryUsage().heapUsed;
      const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024);

      expect(run1.Metrics.DriverKey).toBe('RemoteEMeans');
      expect(run1.Metrics.RecordCount).toBe(100_000);
      expect(run1.Metrics.ClusterCount).toBe(5);
      expect(run1.Clusters).toHaveLength(5);
      expect(run1.Clusters.reduce((acc, c) => acc + c.MemberCount, 0)).toBe(100_000);
      expect(run1.Metrics.ProjectionSampled).toBe(true);
      expect(run1.Metrics.ProjectionSampleSize).toBe(5_000);
      expect(run1.Points).toHaveLength(5_000);
      expect(run1.Metrics.SilhouetteSampled).toBe(true);
      expect(run1.Metrics.SilhouetteScore).toBeGreaterThan(0.5);
      expect(run1.Metrics.StageTimingsMs).toBeDefined();
      expect(run1.Metrics.StageTimingsMs!.UmapMs).toBeGreaterThan(0);
      expect(run1.Metrics.StageTimingsMs!.TotalMs).toBeGreaterThan(0);

      // Verify multi-domain coverage across >= 3 entity domains in projected points
      const observedEntities = new Set(
        run1.Points.map((p) => String(p.Metadata.EntityName ?? '')).filter((name) => name.length > 0),
      );
      expect(observedEntities.size).toBeGreaterThanOrEqual(3);
      expect(observedEntities.has('MJ: Organizations')).toBe(true);
      expect(observedEntities.has('MJ: Contacts')).toBe(true);
      expect(observedEntities.has('MJ: Knowledge Articles')).toBe(true);

      // Verify LLM naming received bounded top-12 centroid-nearest representatives for every cluster
      expect(receivedRepresentativeBatches).toHaveLength(5);
      for (const batch of receivedRepresentativeBatches) {
        expect(batch.sampleLabels.length).toBe(DEFAULT_REPRESENTATIVE_SAMPLE_SIZE);
      }

      // Bounded Node heap growth across 100K vectors + 5K UMAP + in-process mock HTTP server (no OOM;
      // umap-js allocates ~225 MB of transient GC-eligible k-NN scratch during a 5,000-point fit).
      expect(heapDeltaMb).toBeLessThan(400);

      // Persist compactly (ProjectedPoints holds 5K sampled points, not 100K)
      const savedId = await engine.SaveAnalysis(
        run1,
        autoK100KConfig,
        { Name: '100K Multi-Domain Auto-K Analysis', UserID: mockUser.ID },
        mockUser,
        provider,
      );
      expect(savedId).toBeTruthy();

      // 2. Deterministic Seed replay on 100K corpus (using fast UmapSampleSize=300 to also verify tight streaming heap delta)
      const replayConfig: ClusterConfig = {
        ...autoK100KConfig,
        UmapSampleSize: 300,
        NameClusters: false,
      };
      const replayHeapBefore = process.memoryUsage().heapUsed;
      const replayA = await engine.RunPipeline(replayConfig, source100K, mockUser);
      const replayHeapDeltaMb = (process.memoryUsage().heapUsed - replayHeapBefore) / (1024 * 1024);
      expect(replayHeapDeltaMb).toBeLessThan(120);
      const replayB = await engine.RunPipeline(replayConfig, source100K, mockUser);
      expect(replayA.Metrics.ClusterCount).toBe(5);
      expect(replayA.Clusters).toEqual(replayB.Clusters);
      expect(replayA.Points).toEqual(replayB.Points);
      expect(replayA.Metrics.SilhouetteScore).toBe(replayB.Metrics.SilhouetteScore);
      expect(replayA.Metrics.ProjectionSampled).toBe(true);
      expect(replayA.Metrics.ProjectionSampleSize).toBe(300);

      // 3. Unchanged small-n defaults: even with MJ_EMEANS_SERVICE_URL set, small corpus (<= 50K)
      //    uses InProcessClusterDriver, honors MaxRecords, sets ProjectionSampled=false, and matches SimpleVectorService
      const smallSource = new LazyMultiDomainVectorSource(400, 16, 777, MULTI_DOMAIN_COHORTS);
      const smallConfig: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'kmeans',
        K: 4,
        DistanceMetric: 'euclidean',
        MaxRecords: 120,
        Seed: 42,
        NameClusters: false,
      };
      const smallResult = await engine.RunPipeline(smallConfig, smallSource, mockUser);
      expect(smallResult.Metrics.DriverKey).toBe('InProcess');
      expect(smallResult.Metrics.RecordCount).toBe(120);
      expect(smallResult.Metrics.ProjectionSampled).toBe(false);
      expect(smallResult.Metrics.ProjectionSampleSize).toBe(120);
      expect(smallResult.Points).toHaveLength(120);

      const directVectors = await smallSource.FetchVectors(smallConfig);
      const directSvc = new SimpleVectorService();
      const entries: VectorEntry[] = directVectors.map((v) => ({
        key: v.Key,
        vector: v.Vector,
        metadata: v.Metadata ?? {},
      }));
      directSvc.LoadVectors(entries);
      const directResult = await directSvc.KMeansClusterAsync(4, 100, 'euclidean', 0.0001, { Seed: 42 });
      expect(smallResult.Metrics.SilhouetteScore).toBe(directResult.metadata?.silhouetteScore);
    }, 30_000);
  });
});
