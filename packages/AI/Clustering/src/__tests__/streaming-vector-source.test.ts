import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    CompositeKey,
    DatasetItemFilterType,
    DatasetResultType,
    DatasetStatusResultType,
    EntityInfo,
    EntityMergeOptions,
    EntityRecordNameInput,
    EntityRecordNameResult,
    GetRecordDependenciesOptions,
    ILocalStorageProvider,
    IMetadataProvider,
    InMemoryLocalStorageProvider,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    ProviderBase,
    ProviderType,
    QueryExecutionSpec,
    RecordDependency,
    RecordMergeRequest,
    RecordMergeResult,
    RunQueryParams,
    RunQueryResult,
    RunView,
    RunViewParams,
    RunViewResult,
    ScoredCandidate,
    TransactionGroupBase,
    UserInfo,
} from '@memberjunction/core';
import type { MJEntityDocumentEntity, MJEntityRecordDocumentEntity } from '@memberjunction/core-entities';
import { CreateSeededRandom } from '@memberjunction/ai-vectors-memory';
import { RegisterClass, MJGlobal } from '@memberjunction/global';
import {
    BaseClusterAlgorithm,
    ClusterConfig,
    ClusterDriverCapabilities,
    ClusterDriverContext,
    ClusterInputVector,
    ClusteringEngine,
    CosineSimilarity,
    DEFAULT_VECTOR_STREAM_PAGE_SIZE,
    DefaultClusterConfig,
    EntityDocumentVectorSource,
    InMemoryVectorSource,
    InProcessClusterDriver,
    MAX_VECTOR_STREAM_PAGE_SIZE,
    NormalizeBatchL2,
    NormalizeCentroidsL2,
    NormalizeVectorL2,
    SquaredL2Distance,
    VectorChunk,
    VectorClusterResult,
    VectorNormL2,
} from '../index';

const DOC_A = 'aaaaaaaa-1111-4000-8000-000000000001';
const DOC_B = 'aaaaaaaa-1111-4000-8000-000000000002';

function makeDeterministicRecordID(docIndex: number, rowIndex: number): string {
    const docHex = docIndex.toString(16).padStart(4, '0');
    const rowHex = rowIndex.toString(16).padStart(12, '0');
    return `00000000-0000-4000-${docHex}-${rowHex}`;
}

function makeBinaryVector(values: number[]): string {
    return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

function buildMockRecordRows(
    docId: string,
    docIndex: number,
    count: number,
    dims: number,
    seed: number,
): Array<Partial<MJEntityRecordDocumentEntity>> {
    const rng = CreateSeededRandom(seed);
    const rows: Array<Partial<MJEntityRecordDocumentEntity>> = new Array(count);
    for (let i = 0; i < count; i++) {
        const vec = new Array<number>(dims);
        for (let d = 0; d < dims; d++) {
            vec[d] = (rng() - 0.5) * 10;
        }
        rows[i] = {
            ID: makeDeterministicRecordID(docIndex, i + 1),
            RecordID: `rec-${docIndex}-${i + 1}`,
            EntityID: 'eeeeeeee-0000-4000-8000-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: docId,
            VectorBinary: makeBinaryVector(vec),
            VectorJSON: null,
        };
    }
    return rows;
}

/**
 * Installs a keyset-aware `RunView.prototype.RunView` mock supporting `AfterKey`,
 * `OrderBy: 'ID ASC'`, `MaxRows`, and `EntityDocumentID` filtering, capturing every
 * query params snapshot for strict assertions.
 */
function installKeysetRunViewMock(
    docs: Array<Partial<MJEntityDocumentEntity>>,
    recordsByDoc: Map<string, Array<Partial<MJEntityRecordDocumentEntity>>>,
): RunViewParams[] {
    const capturedRecordParams: RunViewParams[] = [];

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Entity Documents') {
            return {
                Success: true,
                Results: docs as MJEntityDocumentEntity[],
                RowCount: docs.length,
                TotalRowCount: docs.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }

        if (params.EntityName === 'MJ: Entity Record Documents') {
            capturedRecordParams.push(params);
            const filter = String(params.ExtraFilter ?? '');
            let matchedDocId: string | null = null;
            for (const docId of recordsByDoc.keys()) {
                if (filter.includes(`'${docId}'`)) {
                    matchedDocId = docId;
                    break;
                }
            }
            const sourceRows = matchedDocId ? (recordsByDoc.get(matchedDocId) ?? []) : [];
            const sorted = [...sourceRows].sort((a, b) => String(a.ID).localeCompare(String(b.ID)));

            const afterId = params.AfterKey?.KeyValuePairs?.[0]?.Value
                ? String(params.AfterKey.KeyValuePairs[0].Value)
                : null;
            const filtered = afterId ? sorted.filter((r) => String(r.ID).localeCompare(afterId) > 0) : sorted;
            const maxRows = params.MaxRows && params.MaxRows > 0 ? params.MaxRows : 5000;
            const page = filtered.slice(0, maxRows);

            return {
                Success: true,
                Results: page as MJEntityRecordDocumentEntity[],
                RowCount: page.length,
                TotalRowCount: params.SkipTotalRowCount ? 0 : filtered.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }

        return {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    });

    return capturedRecordParams;
}

class RefusingOrAcceptingProvider extends ProviderBase {
    public readonly ScreenedClauses: string[] = [];
    private readonly storage = new InMemoryLocalStorageProvider();
    private readonly currentUser = new UserInfo(undefined, {
        ID: 'user-stream-1',
        Name: 'Stream Test User',
        Email: 'stream-test@example.com',
        Type: 'User',
        IsActive: true,
    });

    public override EntityByName(name: string): EntityInfo {
        return new EntityInfo({ Name: name });
    }

    public ScreenClientClause(clause: string): void {
        this.ScreenedClauses.push(clause);
        if (clause.toUpperCase().includes('DROP')) {
            throw new Error('Disallowed SQL filter');
        }
    }

    protected override get AllowRefresh(): boolean {
        return false;
    }

    public override get ProviderType(): ProviderType {
        return 'Database';
    }

    public override get DatabaseConnection(): object {
        return {};
    }

    public override get InstanceConnectionString(): string {
        return 'mock://streaming-vector-source-test';
    }

    public override get LocalStorageProvider(): ILocalStorageProvider {
        return this.storage;
    }

    protected override get Metadata(): IMetadataProvider {
        return this;
    }

    protected override async GetCurrentUser(): Promise<UserInfo> {
        return this.currentUser;
    }

    protected override async InternalGetEntityRecordName(): Promise<string> {
        return '';
    }

    protected override async InternalGetEntityRecordNames(_info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        return [];
    }

    public override async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }

    public override async SetRecordFavoriteStatus(): Promise<void> {
        return;
    }

    protected override async InternalRunView<T>(_params: RunViewParams): Promise<RunViewResult<T>> {
        throw new Error('Not used in test');
    }

    protected override async InternalRunViews<T>(_params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        throw new Error('Not used in test');
    }

    protected override async InternalRunQuery(_params: RunQueryParams): Promise<RunQueryResult> {
        throw new Error('Not used in test');
    }

    protected override async InternalRunQueries(_params: RunQueryParams[]): Promise<RunQueryResult[]> {
        throw new Error('Not used in test');
    }

    protected override async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        return [];
    }

    protected override async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('Not used in test');
    }

    public override async GetRecordDependencies(
        _entityName: string,
        _compositeKey: CompositeKey,
        _contextUser?: UserInfo | GetRecordDependenciesOptions,
        _options?: GetRecordDependenciesOptions,
    ): Promise<RecordDependency[]> {
        return [];
    }

    public override async GetRecordDuplicates(_params: PotentialDuplicateRequest): Promise<PotentialDuplicateResponse> {
        throw new Error('Not used in test');
    }

    public override async MergeRecords(
        _request: RecordMergeRequest,
        _contextUser?: UserInfo,
        _options?: EntityMergeOptions,
    ): Promise<RecordMergeResult> {
        throw new Error('Not used in test');
    }

    public override async GetDatasetByName(
        _datasetName: string,
        _itemFilters?: DatasetItemFilterType[],
    ): Promise<DatasetResultType> {
        throw new Error('Not used in test');
    }

    public override async GetDatasetStatusByName(
        _datasetName: string,
        _itemFilters?: DatasetItemFilterType[],
    ): Promise<DatasetStatusResultType> {
        throw new Error('Not used in test');
    }

    public override async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('Not used in test');
    }
}

const STREAMING_TEST_DRIVER_KEY = 'StreamingIncrementTestDriver';

@RegisterClass(BaseClusterAlgorithm, STREAMING_TEST_DRIVER_KEY)
class StreamingIncrementTestDriver extends BaseClusterAlgorithm {
    public MaxObservedChunkSize = 0;
    public ChunksProcessed = 0;

    public override get DriverKey(): string {
        return STREAMING_TEST_DRIVER_KEY;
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

    protected override async DoCluster(
        vectors: readonly ClusterInputVector[],
        config: ClusterConfig,
        context?: ClusterDriverContext,
    ): Promise<VectorClusterResult> {
        async function* singleChunk(): AsyncGenerator<VectorChunk, void, undefined> {
            if (vectors.length > 0) {
                yield [...vectors];
            }
        }
        return this.ClusterStream(singleChunk(), config, context);
    }

    public override async ClusterStream(
        vectorStream: AsyncIterable<VectorChunk>,
        config: ClusterConfig,
        context?: ClusterDriverContext,
    ): Promise<VectorClusterResult> {
        this.ValidateStreamCall(config, context);
        this.MaxObservedChunkSize = 0;
        this.ChunksProcessed = 0;

        const k = Math.min(Math.max(1, Math.trunc(config.K ?? 2)), 8);
        const clusters = new Map<number, string[]>();
        const centroidSums = new Map<number, number[]>();
        const clusterCounts = new Map<number, number>();
        const distanceKeys: string[] = [];
        const distances: number[] = [];

        let dims = 0;
        for await (const rawChunk of vectorStream) {
            this.ThrowIfAborted(context?.AbortSignal);
            this.ChunksProcessed++;
            if (rawChunk.length > this.MaxObservedChunkSize) {
                this.MaxObservedChunkSize = rawChunk.length;
            }

            const chunk = config.DistanceMetric === 'cosine' ? NormalizeBatchL2(rawChunk) : rawChunk;
            for (const item of chunk) {
                if (dims === 0) {
                    dims = item.Vector.length;
                }
                // Deterministic bucket assignment based on dominant coordinate sign/index
                let bestAxis = 0;
                let bestMag = -1;
                for (let d = 0; d < item.Vector.length; d++) {
                    const mag = Math.abs(item.Vector[d]);
                    if (mag > bestMag) {
                        bestMag = mag;
                        bestAxis = d;
                    }
                }
                const clusterIdx = bestAxis % k;
                const bucket = clusters.get(clusterIdx) ?? [];
                bucket.push(item.Key);
                clusters.set(clusterIdx, bucket);

                const sum = centroidSums.get(clusterIdx) ?? new Array<number>(dims).fill(0);
                for (let d = 0; d < dims; d++) {
                    sum[d] += item.Vector[d];
                }
                centroidSums.set(clusterIdx, sum);
                clusterCounts.set(clusterIdx, (clusterCounts.get(clusterIdx) ?? 0) + 1);

                distanceKeys.push(item.Key);
                distances.push(0);
            }
        }

        const rawCentroids = new Map<number, number[]>();
        for (const [clusterId, sum] of centroidSums.entries()) {
            const count = clusterCounts.get(clusterId) ?? 1;
            rawCentroids.set(
                clusterId,
                sum.map((v) => v / count),
            );
        }

        const centroids = config.DistanceMetric === 'cosine' ? NormalizeCentroidsL2(rawCentroids) : rawCentroids;
        context?.OnProgress?.(1, `Streamed ${this.ChunksProcessed} chunks`);

        return {
            Clusters: clusters,
            Centroids: centroids,
            DistancesToCentroid: Float32Array.from(distances),
            DistanceKeys: distanceKeys,
            Metadata: {
                Metric: config.DistanceMetric,
                Iterations: 1,
                ClusterDurationMs: 1,
            },
        };
    }
}

class NonStreamingTestDriver extends BaseClusterAlgorithm {
    public override get DriverKey(): string {
        return 'NonStreamingTestDriver';
    }
    public override get Capabilities(): ClusterDriverCapabilities {
        return {
            SupportedAlgorithms: ['kmeans'],
            SupportedMetrics: ['euclidean'],
            SupportsAutoK: false,
            SupportsStreaming: false,
            SupportsCancellation: true,
            SupportsDeterministicSeed: true,
            ExecutionMode: 'in-process',
        };
    }
    protected override async DoCluster(): Promise<VectorClusterResult> {
        return { Clusters: new Map() };
    }
    public TestValidateStream(config: ClusterConfig, context?: ClusterDriverContext): void {
        this.ValidateStreamCall(config, context);
    }
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Slice 3.1: Keyset StreamVectors, L2/Cosine Normalization, and BaseClusterAlgorithm Streaming', () => {
    const mockUser = new UserInfo(undefined, {
        ID: 'user-stream-1',
        Name: 'Stream Test User',
        Email: 'stream-test@example.com',
        Type: 'User',
        IsActive: true,
    });

    describe('REQ-3.1.1: EntityDocumentVectorSource.StreamVectors keyset AfterKey pagination', () => {
        it('streams >5,000 records cleanly across multiple keyset AfterKey pages with ResultType simple while preserving FetchVectors defaults', async () => {
            const totalRows = 12_500;
            const rows = buildMockRecordRows(DOC_A, 1, totalRows, 4, 42);
            const captured = installKeysetRunViewMock(
                [{ ID: DOC_A, Name: 'Large Corpus', AIModelID: 'embed-model-1' }],
                new Map([[DOC_A, rows]]),
            );

            const source = new EntityDocumentVectorSource(mockUser);
            const streamConfig: ClusterConfig = {
                ...DefaultClusterConfig(), // Carries MaxRecords: 500 — StreamVectors must NOT truncate at 500 or 5000
                EntityDocumentID: DOC_A,
            };

            const chunks: VectorChunk[] = [];
            const seenKeys = new Set<string>();
            for await (const chunk of source.StreamVectors(streamConfig, 2_000)) {
                chunks.push(chunk);
                for (const item of chunk) {
                    expect(seenKeys.has(item.Key)).toBe(false);
                    seenKeys.add(item.Key);
                }
            }

            // 12,500 / 2,000 = 7 pages (6 x 2000 + 1 x 500)
            expect(chunks.map((c) => c.length)).toEqual([2000, 2000, 2000, 2000, 2000, 2000, 500]);
            expect(seenKeys.size).toBe(totalRows);
            expect(captured).toHaveLength(7);

            // Page 1 omits AfterKey; pages 2..7 pass CompositeKey.FromID(lastRow.ID) and ResultType: 'simple'
            expect(captured[0].AfterKey).toBeUndefined();
            expect(captured[0].ResultType).toBe('simple');
            expect(captured[0].OrderBy).toBe('ID ASC');
            expect(captured[0].BypassCache).toBe(true);
            expect(captured[0].SkipTotalRowCount).toBe(true);
            expect(captured[0].IncludeBinaryFields).toBe(true);
            expect(captured[0].MaxRows).toBe(2000);
            expect(captured[0].Fields).not.toContain('DocumentText');

            for (let pageIdx = 1; pageIdx < captured.length; pageIdx++) {
                const expectedCursor = rows[pageIdx * 2000 - 1].ID;
                expect(captured[pageIdx].AfterKey).toBeInstanceOf(CompositeKey);
                expect(captured[pageIdx].AfterKey?.GetValueByFieldName('ID')).toBe(expectedCursor);
                expect(captured[pageIdx].ResultType).toBe('simple');
                expect(captured[pageIdx].OrderBy).toBe('ID ASC');
            }

            // Verify FetchVectors preserves its legacy default small-n limits (500 when using DefaultClusterConfig, 5000 when unset)
            captured.length = 0;
            const defaultFetched = await source.FetchVectors({
                ...DefaultClusterConfig(),
                EntityDocumentID: DOC_A,
            });
            expect(defaultFetched).toHaveLength(500);
            expect(captured[0].MaxRows).toBe(500);
            expect(captured[0].AfterKey).toBeUndefined();

            captured.length = 0;
            const fallbackFetched = await source.FetchVectors({
                ...DefaultClusterConfig(),
                MaxRecords: 0,
                EntityDocumentID: DOC_A,
            });
            expect(fallbackFetched).toHaveLength(5000);
            expect(captured[0].MaxRows).toBe(5000);
        });

        it('clamps pageSize above 5000, honors optional MaxVectors ceiling, and halts RunView calls on early break', async () => {
            const rows = buildMockRecordRows(DOC_A, 1, 6_200, 3, 7);
            const captured = installKeysetRunViewMock(
                [{ ID: DOC_A, Name: 'Corpus', AIModelID: 'embed-model-1' }],
                new Map([[DOC_A, rows]]),
            );

            const source = new EntityDocumentVectorSource(mockUser);

            // 1. Page size > MAX_VECTOR_STREAM_PAGE_SIZE (5000) clamps to 5000
            const clampedChunks: VectorChunk[] = [];
            for await (const chunk of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentID: DOC_A }, 25_000)) {
                clampedChunks.push(chunk);
            }
            expect(DEFAULT_VECTOR_STREAM_PAGE_SIZE).toBe(2000);
            expect(MAX_VECTOR_STREAM_PAGE_SIZE).toBe(5000);
            expect(clampedChunks.map((c) => c.length)).toEqual([5000, 1200]);
            expect(captured.map((p) => p.MaxRows)).toEqual([5000, 5000]);

            // 2. MaxVectors ceiling stops cleanly at 2500 with bounded final page size
            captured.length = 0;
            const cappedVectors: ClusterInputVector[] = [];
            for await (const chunk of source.StreamVectors(
                { ...DefaultClusterConfig(), EntityDocumentID: DOC_A, MaxVectors: 2_500 },
                2_000,
            )) {
                cappedVectors.push(...chunk);
            }
            expect(cappedVectors).toHaveLength(2500);
            expect(captured.map((p) => p.MaxRows)).toEqual([2000, 500]);

            // 3. MaxVectors: 0 yields nothing and issues zero RunView record queries
            captured.length = 0;
            const zeroChunks: VectorChunk[] = [];
            for await (const chunk of source.StreamVectors(
                { ...DefaultClusterConfig(), EntityDocumentID: DOC_A, MaxVectors: 0 },
                2_000,
            )) {
                zeroChunks.push(chunk);
            }
            expect(zeroChunks).toHaveLength(0);
            expect(captured).toHaveLength(0);

            // 4. Early break after first chunk issues no further RunView queries
            captured.length = 0;
            for await (const chunk of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentID: DOC_A }, 1_000)) {
                expect(chunk).toHaveLength(1000);
                break;
            }
            expect(captured).toHaveLength(1);
        });

        it('streams across multiple compatible EntityDocumentIDs, skips invalid rows safely, screens Filter, and rejects dimensionality drift or stalled cursors', async () => {
            const doc1Rows = buildMockRecordRows(DOC_A, 1, 5, 3, 11);
            // Corrupt row 3 in DOC_A (non-finite binary and missing JSON)
            doc1Rows[2] = {
                ...doc1Rows[2],
                VectorBinary: makeBinaryVector([Number.NaN, 1, 2]),
                VectorJSON: null,
            };
            const doc2Rows = buildMockRecordRows(DOC_B, 2, 4, 3, 22);

            const provider = new RefusingOrAcceptingProvider();
            const captured = installKeysetRunViewMock(
                [
                    { ID: DOC_A, Name: 'Doc A', AIModelID: 'model-1' },
                    { ID: DOC_B, Name: 'Doc B', AIModelID: 'model-1' },
                ],
                new Map([
                    [DOC_A, doc1Rows],
                    [DOC_B, doc2Rows],
                ]),
            );

            const source = new EntityDocumentVectorSource(mockUser, provider);
            const streamed: ClusterInputVector[] = [];
            for await (const chunk of source.StreamVectors(
                { ...DefaultClusterConfig(), EntityDocumentIDs: [DOC_A, DOC_B], Filter: "Entity = 'MJ: Companies'" },
                2,
            )) {
                streamed.push(...chunk);
            }

            // 4 valid from DOC_A + 4 valid from DOC_B = 8 total
            expect(streamed).toHaveLength(8);
            expect(provider.ScreenedClauses).toEqual(["Entity = 'MJ: Companies'"]);
            expect(captured.some((p) => String(p.ExtraFilter).includes("Entity = 'MJ: Companies'"))).toBe(true);

            // Unsafe Filter rejected by ScreenClientClause before any record query runs
            await expect(async () => {
                for await (const _ of source.StreamVectors(
                    { ...DefaultClusterConfig(), EntityDocumentIDs: [DOC_A], Filter: '1=1; DROP TABLE Users' },
                    2,
                )) {
                    // noop
                }
            }).rejects.toThrow(/Disallowed SQL filter/);

            // Reject invalid pageSize / MaxVectors
            await expect(async () => {
                for await (const _ of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentID: DOC_A }, 0)) {
                    // noop
                }
            }).rejects.toThrow(/pageSize/);

            await expect(async () => {
                for await (const _ of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentID: DOC_A, MaxVectors: -1 })) {
                    // noop
                }
            }).rejects.toThrow(/MaxVectors/);

            // Reject cross-chunk dimensionality mismatch
            const mismatchedDoc2 = buildMockRecordRows(DOC_B, 2, 2, 5, 33);
            installKeysetRunViewMock(
                [
                    { ID: DOC_A, Name: 'Doc A', AIModelID: 'model-1' },
                    { ID: DOC_B, Name: 'Doc B', AIModelID: 'model-1' },
                ],
                new Map([
                    [DOC_A, doc1Rows],
                    [DOC_B, mismatchedDoc2],
                ]),
            );
            await expect(async () => {
                for await (const _ of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentIDs: [DOC_A, DOC_B] }, 10)) {
                    // noop
                }
            }).rejects.toThrow(/differing dimensionality/);

            // Guard against a stalled AfterKey cursor (broken provider ignoring AfterKey)
            vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
                Success: true,
                Results: doc1Rows.slice(0, 2) as MJEntityRecordDocumentEntity[],
                RowCount: 2,
                TotalRowCount: 5,
                ExecutionTime: 1,
                ErrorMessage: '',
            });
            await expect(async () => {
                for await (const _ of source.StreamVectors({ ...DefaultClusterConfig(), EntityDocumentID: DOC_A }, 2)) {
                    // noop
                }
            }).rejects.toThrow(/cursor stalled/);
        });

        it('supports StreamVectors on InMemoryVectorSource and preserves MaxVectors in ClusteringEngine.ParsePersistedConfig', async () => {
            const vectors: ClusterInputVector[] = Array.from({ length: 15 }, (_, idx) => ({
                Key: `mem-${idx}`,
                Vector: [idx + 1, 0, 0],
            }));
            const memSource = new InMemoryVectorSource(vectors);
            const chunks: VectorChunk[] = [];
            for await (const chunk of memSource.StreamVectors({ ...DefaultClusterConfig(), MaxVectors: 7 }, 3)) {
                chunks.push(chunk);
            }
            expect(chunks.map((c) => c.length)).toEqual([3, 3, 1]);

            const engine = new ClusteringEngine();
            const parsed = engine.ParsePersistedConfig(JSON.stringify({ ...DefaultClusterConfig(), MaxVectors: 25_000 }));
            expect(parsed.MaxVectors).toBe(25_000);
        });
    });

    describe('REQ-3.1.2: L2 unit-vector normalization & centroid re-normalization', () => {
        it('normalizes non-zero number[] and Float32Array vectors to unit L2 norm with zero-vector safety and no NaN', () => {
            const numVec = [3, 4, 0];
            const normNum = NormalizeVectorL2(numVec);
            expect(Array.isArray(normNum)).toBe(true);
            expect(normNum[0]).toBeCloseTo(0.6, 12);
            expect(normNum[1]).toBeCloseTo(0.8, 12);
            expect(normNum[2]).toBe(0);
            expect(VectorNormL2(normNum)).toBeCloseTo(1, 12);
            // Pure: original input untouched
            expect(numVec).toEqual([3, 4, 0]);

            const f32Vec = new Float32Array([0, -5, 12]);
            const normF32 = NormalizeVectorL2(f32Vec);
            expect(normF32).toBeInstanceOf(Float32Array);
            expect(normF32[1]).toBeCloseTo(-5 / 13, 6);
            expect(normF32[2]).toBeCloseTo(12 / 13, 6);
            expect(VectorNormL2(normF32)).toBeCloseTo(1, 6);

            // Zero-vector safety: zero arrays stay zero with zero NaNs
            const zeroNum = NormalizeVectorL2([0, 0, 0, 0]);
            expect(zeroNum).toEqual([0, 0, 0, 0]);
            expect(zeroNum.every((v) => Number.isFinite(v) && !Number.isNaN(v))).toBe(true);
            expect(VectorNormL2(zeroNum)).toBe(0);

            const zeroF32 = NormalizeVectorL2(new Float32Array([0, 0, 0]));
            expect(zeroF32).toBeInstanceOf(Float32Array);
            expect(Array.from(zeroF32)).toEqual([0, 0, 0]);

            expect(NormalizeVectorL2([])).toEqual([]);
            expect(CosineSimilarity([0, 0, 0], [1, 2, 3])).toBe(0);

            // Extreme magnitude scaling safety (no float64 overflow/underflow)
            const huge = NormalizeVectorL2([1e200, 1e200]);
            expect(VectorNormL2(huge)).toBeCloseTo(1, 12);
            expect(huge[0]).toBeCloseTo(Math.SQRT1_2, 12);

            const tiny = NormalizeVectorL2([1e-200, 1e-200]);
            expect(VectorNormL2(tiny)).toBeCloseTo(1, 12);
            expect(tiny[0]).toBeCloseTo(Math.SQRT1_2, 12);

            // Reject non-finite values
            expect(() => NormalizeVectorL2([1, Number.NaN, 0])).toThrow(/non-finite/);
            expect(() => NormalizeVectorL2([1, Number.POSITIVE_INFINITY, 0])).toThrow(/non-finite/);
        });

        it('guarantees unit-normalized vectors produce identical nearest-centroid ordering under L2 distance and cosine similarity', () => {
            // Query and centroids with vastly different raw norms so unnormalized L2 disagrees with cosine
            const rawQuery = [10, 1, 0.5];
            const rawCentroids = [
                [0.1, 0.01, 0.005], // Collinear with query (highest cosine ~ 1.0, far raw L2 because short)
                [9.5, 2.5, 0.5],    // Close raw L2 magnitude to query, lower cosine
                [2.0, 8.0, 4.0],    // Different direction
                [0, 0, 0],          // Zero centroid edge case
            ];

            const unitQuery = NormalizeVectorL2(rawQuery);
            const unitCentroids = NormalizeCentroidsL2(rawCentroids);

            // Verify raw L2 would pick centroid 1 instead of centroid 0 (demonstrating why normalization is required)
            const rawL2Closest = rawCentroids
                .map((c, idx) => ({ idx, dist: SquaredL2Distance(rawQuery, c) }))
                .sort((a, b) => a.dist - b.dist)[0].idx;
            expect(rawL2Closest).toBe(1);

            // Rank unit-normalized centroids by squared L2 distance ascending
            const l2Rank = unitCentroids
                .map((c, idx) => ({ idx, dist: SquaredL2Distance(unitQuery, c) }))
                .sort((a, b) => a.dist - b.dist)
                .map((entry) => entry.idx);

            // Rank centroids by cosine similarity descending (excluding zero centroid where L2=1 vs cos=0)
            const nonZeroL2Rank = unitCentroids
                .slice(0, 3)
                .map((c, idx) => ({ idx, dist: SquaredL2Distance(unitQuery, c) }))
                .sort((a, b) => a.dist - b.dist)
                .map((entry) => entry.idx);

            const cosineRank = rawCentroids
                .slice(0, 3)
                .map((c, idx) => ({ idx, sim: CosineSimilarity(rawQuery, c) }))
                .sort((a, b) => b.sim - a.sim)
                .map((entry) => entry.idx);

            expect(nonZeroL2Rank).toEqual(cosineRank);
            expect(nonZeroL2Rank[0]).toBe(0);
            // Zero centroid stays zero and yields L2^2 = 1.0, no NaN
            expect(l2Rank).toHaveLength(4);
            expect(unitCentroids[3]).toEqual([0, 0, 0]);

            // Verify exact identity ||u - v||^2 === 2 - 2 * cos(u, v) on unit vectors
            for (let i = 0; i < 3; i++) {
                const sqDist = SquaredL2Distance(unitQuery, unitCentroids[i]);
                const cosSim = CosineSimilarity(unitQuery, unitCentroids[i]);
                expect(sqDist).toBeCloseTo(2 - 2 * cosSim, 11);
            }
        });

        it('normalizes ClusterInputVector batches in-flight and re-normalizes centroid Maps after averaging', () => {
            const batch: ClusterInputVector[] = [
                { Key: 'k1', Label: 'First', Vector: [3, 4], Metadata: { group: 'A' } },
                { Key: 'k2', Label: 'Zero', Vector: [0, 0], Metadata: { group: 'B' } },
            ];
            const normalizedBatch = NormalizeBatchL2(batch);
            expect(normalizedBatch[0].Key).toBe('k1');
            expect(normalizedBatch[0].Label).toBe('First');
            expect(normalizedBatch[0].Metadata).toEqual({ group: 'A' });
            expect(VectorNormL2(normalizedBatch[0].Vector)).toBeCloseTo(1, 12);
            expect(normalizedBatch[1].Vector).toEqual([0, 0]);

            // Averaging two unit vectors yields sub-unit norm (< 1); NormalizeCentroidsL2 restores norm = 1
            const u1 = NormalizeVectorL2([1, 0, 0]);
            const u2 = NormalizeVectorL2([0, 1, 0]);
            const averaged = [0, 1, 2].map((d) => (u1[d] + u2[d]) / 2);
            expect(VectorNormL2(averaged)).toBeLessThan(0.75);

            const centroidMap = new Map<number, number[]>([
                [0, averaged],
                [1, [0, 0, 0]],
            ]);
            const renormMap = NormalizeCentroidsL2(centroidMap);
            expect(VectorNormL2(renormMap.get(0)!)).toBeCloseTo(1, 12);
            expect(renormMap.get(1)).toEqual([0, 0, 0]);

            const f32Map = new Map<number, Float32Array>([[0, new Float32Array([0, 6, 8])]]);
            const renormF32Map = NormalizeCentroidsL2(f32Map);
            expect(renormF32Map.get(0)).toBeInstanceOf(Float32Array);
            expect(VectorNormL2(renormF32Map.get(0)!)).toBeCloseTo(1, 6);
        });
    });

    describe('REQ-3.1.3: BaseClusterAlgorithm optional ClusterStream and SupportsStreaming capability', () => {
        it('exposes SupportsStreaming=false without ClusterStream on InProcessClusterDriver and streams incrementally on streaming drivers', async () => {
            const inProcess = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
                BaseClusterAlgorithm,
                'InProcess',
            );
            expect(inProcess).toBeInstanceOf(InProcessClusterDriver);
            expect(inProcess?.SupportsStreaming).toBe(false);
            expect(inProcess?.Capabilities.SupportsStreaming).toBe(false);
            expect(inProcess?.ClusterStream).toBeUndefined();

            // Build >5,000 entity rows and pipe EntityDocumentVectorSource.StreamVectors -> StreamingIncrementTestDriver.ClusterStream
            const total = 6_000;
            const rows = buildMockRecordRows(DOC_A, 1, total, 4, 99);
            installKeysetRunViewMock(
                [{ ID: DOC_A, Name: 'Streamed Corpus', AIModelID: 'embed-model-1' }],
                new Map([[DOC_A, rows]]),
            );

            const source = new EntityDocumentVectorSource(mockUser);
            const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseClusterAlgorithm>(
                BaseClusterAlgorithm,
                STREAMING_TEST_DRIVER_KEY,
            ) as StreamingIncrementTestDriver;

            expect(driver.SupportsStreaming).toBe(true);
            expect(driver.Capabilities.SupportsStreaming).toBe(true);
            expect(typeof driver.ClusterStream).toBe('function');

            const config: ClusterConfig = {
                ...DefaultClusterConfig(),
                EntityDocumentID: DOC_A,
                Algorithm: 'kmeans',
                K: 4,
                DistanceMetric: 'cosine',
            };

            const progress: number[] = [];
            const result = await driver.ClusterStream(source.StreamVectors(config, 1_500), config, {
                OnProgress: (p) => progress.push(p),
            });

            expect(driver.ChunksProcessed).toBe(4);
            expect(driver.MaxObservedChunkSize).toBe(1500);
            expect(progress).toEqual([1]);

            let assignedTotal = 0;
            result.Clusters.forEach((members) => {
                assignedTotal += members.length;
            });
            expect(assignedTotal).toBe(total);
            expect(result.DistancesToCentroid?.length).toBe(total);
            expect(result.DistanceKeys?.length).toBe(total);

            // Returned centroids are re-normalized to unit L2 norm for downstream cosine scoring
            result.Centroids?.forEach((centroid) => {
                const norm = VectorNormL2(centroid);
                expect(norm === 0 || Math.abs(norm - 1) < 1e-6).toBe(true);
            });
        });

        it('enforces AbortSignal, ValidateContext, ValidateConfig, and SupportsStreaming inside ValidateStreamCall', async () => {
            const nonStreaming = new NonStreamingTestDriver();
            const validConfig: ClusterConfig = {
                ...DefaultClusterConfig(),
                Algorithm: 'kmeans',
                K: 2,
                DistanceMetric: 'euclidean',
            };

            expect(nonStreaming.SupportsStreaming).toBe(false);
            expect(() => nonStreaming.TestValidateStream(validConfig)).toThrow(/SupportsStreaming=false/);

            const streaming = new StreamingIncrementTestDriver();
            const aborted = new AbortController();
            aborted.abort(new Error('Stream cancelled by caller'));

            await expect(
                streaming.ClusterStream(
                    (async function* () {
                        yield [];
                    })(),
                    validConfig,
                    { AbortSignal: aborted.signal },
                ),
            ).rejects.toThrow(/Stream cancelled by caller/);

            await expect(
                streaming.ClusterStream(
                    (async function* () {
                        yield [];
                    })(),
                    validConfig,
                    { TimeoutMs: 0 },
                ),
            ).rejects.toThrow(/TimeoutMs/);

            await expect(
                streaming.ClusterStream(
                    (async function* () {
                        yield [];
                    })(),
                    { ...validConfig, Algorithm: 'dbscan' },
                ),
            ).rejects.toThrow(/does not support algorithm 'dbscan'/);
        });
    });
});
