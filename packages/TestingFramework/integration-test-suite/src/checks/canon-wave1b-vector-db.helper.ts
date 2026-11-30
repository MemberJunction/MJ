/**
 * @fileoverview Minimal real `VectorDBBase` implementation + deterministic `BaseEmbeddings` driver
 * used by `canon-wave1b-extraction.W1B_V7` so the FULL production `CanonEmbeddingConfigResolver` ->
 * `BuildProductionCanonVectorAdapter` -> `EnsureCanonConceptsIndexedForGraph` -> `GraphStage` ->
 * `MJ: Entity Record Documents` pipeline executes end-to-end without a stub adapter even on hosts
 * lacking SQL Server 2025 native `VECTOR` or the PostgreSQL `pgvector` extension.
 */

import { BaseEmbeddings, EmbedTextParams, EmbedTextResult, EmbedTextsParams, EmbedTextsResult, ModelUsage } from '@memberjunction/ai';
import {
    BaseRequestParams,
    BaseResponse,
    IndexDescription,
    IndexList,
    ListVectorIDsResult,
    MetadataFilterCondition,
    QueryOptions,
    QueryResponse,
    RecordMetadata,
    ScoredRecord,
    SharedIndexFilterOptions,
    VectorDBBase,
    VectorRecord,
} from '@memberjunction/ai-vectordb';
import { CosineSimilarity } from '@memberjunction/content-pipeline';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DEFAULT_TEST_EMBEDDING_DIMENSIONS, DeterministicHashEmbedding } from './canon-wave1b-extraction-vector-adapter';

export const W1B_V7_EMBEDDING_DRIVER = 'CanonW1BV7DeterministicEmbeddings';
export const W1B_V7_VECTOR_DB_CLASS = 'CanonW1BV7WritableVectorDB';

/** Zero-network deterministic `BaseEmbeddings` driver for `W1B_V7`. */
@RegisterClass(BaseEmbeddings, W1B_V7_EMBEDDING_DRIVER)
export class CanonW1BV7DeterministicEmbeddings extends BaseEmbeddings {
    private readonly hasher = new DeterministicHashEmbedding(DEFAULT_TEST_EMBEDDING_DIMENSIONS);

    public constructor(apiKey: string) {
        super(apiKey || 'test-local');
    }

    public override get RequiresAPIKey(): boolean {
        return false;
    }

    public override get SupportsBatchEmbeddings(): boolean {
        return true;
    }

    public override async EmbedText(params: EmbedTextParams): Promise<EmbedTextResult> {
        return {
            object: 'object',
            model: params.model,
            vector: this.hasher.EmbedTextSync(params.text),
            ModelUsage: new ModelUsage(1, 0),
        };
    }

    protected override async embedBatch(params: EmbedTextsParams): Promise<EmbedTextsResult> {
        return {
            object: 'list',
            model: params.model,
            vectors: params.texts.map((t) => this.hasher.EmbedTextSync(t)),
            ModelUsage: new ModelUsage(params.texts.length, 0),
        };
    }

    public override async GetEmbeddingModels(): Promise<Array<{ id: string; name: string }>> {
        return [{ id: 'w1b-v7-det', name: 'W1B V7 Deterministic' }];
    }
}

interface StoredIndex {
    readonly Records: Map<string, VectorRecord<RecordMetadata>>;
}

const SHARED_INDEXES = new Map<string, StoredIndex>();

function ok(data?: unknown): BaseResponse {
    return { success: true, message: 'OK', data };
}

function matchesCondition(meta: RecordMetadata | undefined, cond: MetadataFilterCondition): boolean {
    const raw = meta?.[cond.Field];
    if (cond.Operator === 'eq') {
        if (typeof raw === 'string' && typeof cond.Value === 'string') {
            return UUIDsEqual(raw, cond.Value) || raw.trim().toLowerCase() === cond.Value.trim().toLowerCase();
        }
        return raw === cond.Value;
    }
    if (cond.Operator === 'in' && Array.isArray(cond.Value)) {
        return cond.Value.some((v) =>
            typeof raw === 'string' && typeof v === 'string'
                ? UUIDsEqual(raw, v) || raw.trim().toLowerCase() === v.trim().toLowerCase()
                : raw === v,
        );
    }
    return true;
}

function matchesSharedFilter(meta: RecordMetadata | undefined, filter: SharedIndexFilterOptions | undefined): boolean {
    if (!filter) return true;
    if (filter.EntityDocumentIDs && filter.EntityDocumentIDs.length > 0) {
        const docID = typeof meta?.['EntityDocumentID'] === 'string' ? meta['EntityDocumentID'] : '';
        if (!filter.EntityDocumentIDs.some((id) => UUIDsEqual(id, docID))) {
            return false;
        }
    }
    if (filter.ExtraConditions && filter.ExtraConditions.length > 0) {
        for (const cond of filter.ExtraConditions) {
            if (!matchesCondition(meta, cond)) return false;
        }
    }
    return true;
}

/**
 * Writable in-process `VectorDBBase` implementation backed by cosine similarity and real
 * `SharedIndexFilterOptions` filtering. Used by `W1B_V7` when the host DB lacks native vector
 * storage (SQL Server 2022 or PG without `pgvector`) so the full production `CanonVectorStore`
 * and `CanonVectorSyncService` run without any stubbed `ICanonVectorPipelineAdapter`.
 */
@RegisterClass(VectorDBBase, W1B_V7_VECTOR_DB_CLASS)
export class CanonW1BV7WritableVectorDB extends VectorDBBase {
    public constructor(apiKey: string) {
        super(apiKey || 'test-local');
    }

    public override get IsReadOnly(): boolean {
        return false;
    }

    public override async ListIndexes(): Promise<IndexList> {
        return { indexes: [...SHARED_INDEXES.keys()].map((name) => ({ name })) } as IndexList;
    }

    public override async GetIndex(params: BaseRequestParams): Promise<BaseResponse> {
        return SHARED_INDEXES.has(params.id) ? ok({ name: params.id }) : { success: false, message: 'Index not found', data: null };
    }

    public override async CreateIndex(params: { id: string }): Promise<BaseResponse> {
        SHARED_INDEXES.set(params.id, { Records: new Map() });
        return ok({ id: params.id });
    }

    public override async DeleteIndex(params: BaseRequestParams): Promise<BaseResponse> {
        SHARED_INDEXES.delete(params.id);
        return ok();
    }

    public override async EditIndex(): Promise<BaseResponse> {
        return ok();
    }

    public async GetIndexDescription(params: BaseRequestParams): Promise<IndexDescription> {
        return { name: params.id } as IndexDescription;
    }

    public override async ListVectorIDs(): Promise<ListVectorIDsResult> {
        const all: string[] = [];
        for (const idx of SHARED_INDEXES.values()) {
            all.push(...idx.Records.keys());
        }
        return { IDs: all };
    }

    public override async QueryIndex(params: QueryOptions): Promise<BaseResponse> {
        const indexId = 'id' in params && typeof params.id === 'string' ? params.id : '';
        const idx = SHARED_INDEXES.get(indexId);
        if (!idx) return { success: false, message: `Index '${indexId}' not found`, data: null };
        const queryVector = 'vector' in params && Array.isArray(params.vector) ? params.vector : [];
        const filterObj = params.filter as SharedIndexFilterOptions | undefined;
        const matches: ScoredRecord[] = [];
        for (const rec of idx.Records.values()) {
            if (!matchesSharedFilter(rec.metadata, filterObj)) continue;
            matches.push({
                id: rec.id,
                score: CosineSimilarity(queryVector, rec.values),
                values: rec.values,
                metadata: rec.metadata,
            });
        }
        matches.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
        const response: QueryResponse = { matches: matches.slice(0, params.topK), namespace: '' };
        return ok(response);
    }

    public override async MetadataFilteredQuery(
        params: QueryOptions & { metadataFilter: SharedIndexFilterOptions },
    ): Promise<BaseResponse> {
        return this.QueryIndex({ ...params, filter: params.metadataFilter });
    }

    public override async CreateRecord(record: VectorRecord<RecordMetadata>, indexName?: string): Promise<BaseResponse> {
        return this.CreateRecords([record], indexName);
    }

    public override async CreateRecords(records: VectorRecord<RecordMetadata>[], indexName?: string): Promise<BaseResponse> {
        const key = indexName ?? '';
        let idx = SHARED_INDEXES.get(key);
        if (!idx) {
            idx = { Records: new Map() };
            SHARED_INDEXES.set(key, idx);
        }
        for (const rec of records) {
            idx.Records.set(rec.id, { id: rec.id, values: [...rec.values], metadata: rec.metadata ? { ...rec.metadata } : undefined });
        }
        return ok({ count: records.length });
    }

    public override async GetRecord(params: BaseRequestParams): Promise<BaseResponse> {
        const data = params.data as { indexName?: string; id?: string } | undefined;
        const idx = SHARED_INDEXES.get(data?.indexName ?? params.id);
        const rec = idx?.Records.get(data?.id ?? params.id);
        return rec ? ok(rec) : { success: false, message: 'Not found', data: null };
    }

    public override async GetRecords(params: BaseRequestParams): Promise<BaseResponse> {
        const data = params.data as { indexName?: string; ids?: string[] } | undefined;
        const idx = SHARED_INDEXES.get(data?.indexName ?? params.id);
        const ids = Array.isArray(data?.ids) ? data.ids : [];
        const records: VectorRecord<RecordMetadata>[] = [];
        for (const id of ids) {
            const rec = idx?.Records.get(id);
            if (rec) records.push(rec);
        }
        return ok(records);
    }

    public override async UpdateRecord(record: VectorRecord<RecordMetadata>, indexName?: string): Promise<BaseResponse> {
        return this.CreateRecords([record], indexName);
    }

    public override async UpdateRecords(records: VectorRecord<RecordMetadata>[], indexName?: string): Promise<BaseResponse> {
        return this.CreateRecords(records, indexName);
    }

    public override async DeleteRecord(record: VectorRecord<RecordMetadata>, indexName?: string): Promise<BaseResponse> {
        return this.DeleteRecords([record], indexName);
    }

    public override async DeleteRecords(records: VectorRecord<RecordMetadata>[], indexName?: string): Promise<BaseResponse> {
        const idx = SHARED_INDEXES.get(indexName ?? '');
        for (const rec of records) idx?.Records.delete(rec.id);
        return ok();
    }

    public override async DeleteAllRecords(indexName?: string): Promise<BaseResponse> {
        SHARED_INDEXES.get(indexName ?? '')?.Records.clear();
        return ok();
    }
}

void CanonW1BV7DeterministicEmbeddings;
void CanonW1BV7WritableVectorDB;
