/**
 * @fileoverview Unit tests for {@link CanonVectorSyncService}:
 *   - `EnsureCanonConceptsIndexedForGraph` (pre-existing + edited concepts synced, steady-state 0 rows, missing doc throws)
 *   - `SyncSingleGraphConceptVector` (silent no-op when unconfigured, syncs when configured)
 *   - `EnsureCanonGroundingTargetsIndexed` (missing/stale grounding targets synced with template rendering, steady-state 0 rows)
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as MJCore from '@memberjunction/core';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    type MJEntityDocumentEntity,
    type MJVectorDatabaseEntity,
    type MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import type { VectorDBBase, VectorRecord } from '@memberjunction/ai-vectordb';
import {
    CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
    CANON_GROUNDING_ENTITY_DOCUMENT_NAMES,
    CanonEmbeddingConfigResolver,
    DEFAULT_CANON_VECTOR_SETTINGS,
    type CanonEmbeddingConfigResolved,
} from '../graph/CanonEmbeddingConfig.js';
import {
    DeleteCanonConceptVector,
    EnsureCanonConceptsIndexedForGraph,
    EnsureCanonGroundingTargetsIndexed,
    InvalidateCanonVectorSyncCache,
    RenderGroundingTargetEmbeddingText,
    RenderSimpleCanonTemplate,
    SyncSingleGraphConceptVector,
    type SyncableGraphConceptRecord,
} from '../graph/CanonVectorSyncService.js';
import {
    EmbedSingleTextForCanon,
    QueryGroundingCandidatesByVector,
    UpsertCanonEntityRecordDocument,
} from '../graph/CanonVectorStore.js';

const USER = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000001', Name: 'Syncer', Email: 'sync@test.mj' });
const GRAPH_ID = '20000000-0000-4000-8000-000000000001';
const VECTOR_INDEX_ID = '30000000-0000-4000-8000-000000000001';
const CONCEPTS_DOC_ID = '40000000-0000-4000-8000-000000000001';
const ENTITIES_DOC_ID = '40000000-0000-4000-8000-000000000002';
const QUERIES_DOC_ID = '40000000-0000-4000-8000-000000000003';
const MODEL_ID = '50000000-0000-4000-8000-000000000001';
const PROMPT_ID = '60000000-0000-4000-8000-000000000001';

function ok<T>(rows: T[]): RunViewResult<T> {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
}

function makeResolvedConfig(
    upsertedBatches: VectorRecord[][],
    deletedBatches: VectorRecord[][] = [],
): CanonEmbeddingConfigResolved {
    return {
        Ok: true,
        Prompt: { ID: PROMPT_ID, Name: 'Canon Embedding' } as MJAIPromptEntityExtended,
        ModelID: MODEL_ID,
        Dimensions: 4,
        VectorIndex: { ID: VECTOR_INDEX_ID, Name: 'canon_idx', EmbeddingModelID: MODEL_ID } as MJVectorIndexEntity,
        VectorDatabase: { ID: 'vdb-1', Name: 'Colocated', ClassKey: 'TestDB' } as MJVectorDatabaseEntity,
        VectorDB: {
            IsReadOnly: false,
            CreateRecords: async (records: VectorRecord[]) => {
                upsertedBatches.push(records);
                return { success: true, message: '', data: { upsertedCount: records.length } };
            },
            DeleteRecords: async (records: VectorRecord[]) => {
                deletedBatches.push(records);
                return { success: true, message: '', data: { deletedCount: records.length } };
            },
        } as unknown as VectorDBBase,
        IndexName: 'canon_idx',
        ProviderConfig: undefined,
        Settings: DEFAULT_CANON_VECTOR_SETTINGS,
    };
}

interface SavedERDRecord {
    EntityID: string;
    EntityDocumentID: string;
    RecordID: string;
    DocumentText: string;
    VectorID: string;
    VectorIndexID: string;
    EntityRecordUpdatedAt: Date;
}

function makeSyncProvider(options: {
    platformKey?: string;
    staleConcepts?: SyncableGraphConceptRecord[];
    staleGroundingByEntity?: Record<string, Array<Record<string, unknown>>>;
    erdSaveShouldFail?: boolean;
}): {
    provider: IMetadataProvider;
    runViewCalls: RunViewParams[];
    savedERDs: SavedERDRecord[];
} {
    const runViewCalls: RunViewParams[] = [];
    const savedERDs: SavedERDRecord[] = [];
    const entities = [
        { ID: 'ent-concepts', Name: 'MJ: Graph Concepts', SchemaName: '__mj', BaseView: 'vwGraphConcepts' },
        { ID: 'ent-erd', Name: 'MJ: Entity Record Documents', SchemaName: '__mj', BaseView: 'vwEntityRecordDocuments' },
        { ID: 'ent-entities', Name: 'MJ: Entities', SchemaName: '__mj', BaseView: 'vwEntities' },
        { ID: 'ent-queries', Name: 'MJ: Queries', SchemaName: '__mj', BaseView: 'vwQueries' },
    ];
    let conceptsQueue = [...(options.staleConcepts ?? [])];
    const groundingQueues = new Map<string, Array<Record<string, unknown>>>(
        Object.entries(options.staleGroundingByEntity ?? {}).map(([k, v]) => [k, [...v]]),
    );

    const provider = {
        PlatformKey: options.platformKey ?? 'sqlserver',
        Entities: entities,
        Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
        CurrentUser: USER,
        EntityByName: (name: string) => entities.find((e) => e.Name === name),
        RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Graph Concepts') {
                const rows = conceptsQueue;
                conceptsQueue = [];
                return ok(rows as unknown as T[]);
            }
            if (params.EntityName === 'MJ: Entity Record Documents') {
                return ok([] as T[]);
            }
            const q = groundingQueues.get(params.EntityName);
            if (q) {
                groundingQueues.set(params.EntityName, []);
                return ok(q as unknown as T[]);
            }
            return ok([] as T[]);
        },
        GetEntityObject: async () => {
            const draft: Record<string, unknown> = {};
            return {
                NewRecord: () => {},
                set EntityID(v: string) { draft.EntityID = v; },
                set RecordID(v: string) { draft.RecordID = v; },
                set DocumentText(v: string) { draft.DocumentText = v; },
                set VectorID(v: string) { draft.VectorID = v; },
                set VectorJSON(v: string) { draft.VectorJSON = v; },
                set VectorBinary(v: string) { draft.VectorBinary = v; },
                set VectorIndexID(v: string) { draft.VectorIndexID = v; },
                set EntityRecordUpdatedAt(v: Date) { draft.EntityRecordUpdatedAt = v; },
                set EntityDocumentID(v: string) { draft.EntityDocumentID = v; },
                Save: async () => {
                    if (options.erdSaveShouldFail) {
                        return false;
                    }
                    savedERDs.push(draft as unknown as SavedERDRecord);
                    return true;
                },
                LatestResult: { CompleteMessage: options.erdSaveShouldFail ? 'save failed' : 'ok' },
            };
        },
    } as unknown as IMetadataProvider;

    return { provider, runViewCalls, savedERDs };
}

function mockEntityDocuments(docs: Array<Partial<MJEntityDocumentEntity>>): void {
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'EntityDocuments', 'get').mockReturnValue(
        docs as MJEntityDocumentEntity[],
    );
}

describe('CanonVectorSyncService', () => {
    beforeEach(() => {
        InvalidateCanonVectorSyncCache();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        InvalidateCanonVectorSyncCache();
    });

    it('EnsureCanonConceptsIndexedForGraph syncs pre-existing/edited concepts with NOT EXISTS diff filter and returns 0 rows on steady state', async () => {
        mockEntityDocuments([
            {
                ID: CONCEPTS_DOC_ID,
                Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
                EntityID: 'ent-concepts',
                Entity: 'MJ: Graph Concepts',
                Status: 'Active',
                TemplateID: null,
                Configuration: JSON.stringify({ vectorIdStrategy: 'hash' }),
            },
        ]);

        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? []).map((_, idx) => [1, idx, 0, 0]),
            PromptRunID: null,
            TokensUsed: 5,
            Cost: 0.0002,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        }));

        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        const { provider, runViewCalls, savedERDs } = makeSyncProvider({
            platformKey: 'postgresql',
            staleConcepts: [
                {
                    ID: 'c0000000-0000-4000-8000-000000000001',
                    GraphID: GRAPH_ID,
                    Name: 'Dues Grace Period',
                    ConceptType: 'Policy',
                    ConceptTypeID: 'ct-1',
                    Synonyms: JSON.stringify(['Grace Window']),
                    Description: '60-day renewal grace period.',
                    Specification: null,
                    Status: 'Approved',
                    __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
                },
            ],
        });

        const first = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider);
        expect(first).toEqual({ SyncedCount: 1, SkippedFromCache: false, CostUSD: 0.0002, CostUnknown: false, FailedCount: 0, HitPageCap: false });
        expect(embedSpy).toHaveBeenCalledTimes(1);
        expect(embedSpy).toHaveBeenCalledWith(expect.objectContaining({ ModelID: MODEL_ID, Dimensions: 4 }));
        expect(upsertedBatches).toHaveLength(1);
        expect(upsertedBatches[0][0].metadata?.['GraphID']).toBe(GRAPH_ID.toLowerCase());
        expect(savedERDs).toHaveLength(1);
        expect(savedERDs[0].DocumentText).toContain('Dues Grace Period (Policy)');

        // Verify PostgreSQL NOT EXISTS diff query (bounded MaxRows, never IgnoreMaxRows)
        const conceptQuery = runViewCalls.find((c) => c.EntityName === 'MJ: Graph Concepts');
        expect(conceptQuery?.IgnoreMaxRows).not.toBe(true);
        expect(conceptQuery?.ExtraFilter).toContain('NOT EXISTS');
        expect(conceptQuery?.ExtraFilter).toContain('"__mj"."vwEntityRecordDocuments"');

        // Cached second call skips DB query completely
        const cached = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider);
        expect(cached).toEqual({ SyncedCount: 0, SkippedFromCache: true, CostUSD: 0, CostUnknown: false, FailedCount: 0, HitPageCap: false });

        // Forced steady-state re-check sees 0 stale rows and makes 0 embedding calls
        const steady = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider, undefined, { Force: true });
        expect(steady).toEqual({ SyncedCount: 0, SkippedFromCache: false, CostUSD: 0, CostUnknown: false, FailedCount: 0, HitPageCap: false });
        expect(embedSpy).toHaveBeenCalledTimes(1);
    });

    it('EnsureCanonConceptsIndexedForGraph throws clearly when Canon Graph Concepts Entity Document is missing', async () => {
        mockEntityDocuments([]);
        const { provider } = makeSyncProvider({});
        const config = makeResolvedConfig([]);
        await expect(EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider)).rejects.toThrow(
            /Canon Graph Concepts/,
        );
    });

    it('SyncSingleGraphConceptVector is a silent no-op when Canon embedding is unconfigured and syncs when configured', async () => {
        const concept: SyncableGraphConceptRecord = {
            ID: 'c0000000-0000-4000-8000-000000000009',
            GraphID: GRAPH_ID,
            Name: 'Refund Eligibility',
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: null,
            Description: 'Edited description text.',
            Specification: null,
            Status: 'Approved',
            __mj_UpdatedAt: new Date(),
        };

        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding');
        vi.spyOn(CanonEmbeddingConfigResolver, 'Resolve').mockResolvedValueOnce({
            Ok: false,
            Code: 'VECTOR_INDEX_UNCONFIGURED',
            UserMessage: 'not configured',
            AdminDetail: 'empty',
            Settings: DEFAULT_CANON_VECTOR_SETTINGS,
        });

        const logErrSpy = vi.spyOn(MJCore, 'LogError').mockImplementation(() => {});
        const { provider } = makeSyncProvider({});
        const unconfiguredRes = await SyncSingleGraphConceptVector(concept, USER, provider);
        expect(unconfiguredRes).toEqual({ Synced: false, SkippedUnconfigured: true, CostUSD: 0, CostUnknown: false });
        expect(embedSpy).not.toHaveBeenCalled();
        expect(logErrSpy).toHaveBeenCalledWith(expect.stringContaining('VECTOR_INDEX_UNCONFIGURED'));

        // Now configured -> embeds, upserts vector, and saves ERD
        mockEntityDocuments([
            {
                ID: CONCEPTS_DOC_ID,
                Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
                EntityID: 'ent-concepts',
                Entity: 'MJ: Graph Concepts',
                Status: 'Active',
                TemplateID: null,
                Configuration: null,
            },
        ]);
        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        vi.spyOn(CanonEmbeddingConfigResolver, 'Resolve').mockResolvedValueOnce(config);
        embedSpy.mockResolvedValueOnce({ Success: true, Vectors: [[0.5, 0.5, 0, 0]], PromptRunID: null, TokensUsed: 4, Cost: 0.0003, ErrorMessage: null, ExecutionTimeMs: 1 });

        const { provider: provider2, savedERDs } = makeSyncProvider({});
        const configuredRes = await SyncSingleGraphConceptVector(concept, USER, provider2);
        expect(configuredRes.Synced).toBe(true);
        expect(configuredRes.SkippedUnconfigured).toBe(false);
        expect(configuredRes.CostUSD).toBeCloseTo(0.0003, 6);
        expect(configuredRes.CostUnknown).toBe(false);
        expect(upsertedBatches).toHaveLength(1);
        expect(savedERDs).toHaveLength(1);
        expect(savedERDs[0].DocumentText).toContain('Edited description text.');
    });

    it('EnsureCanonGroundingTargetsIndexed syncs missing grounding targets with .njk-matching text and returns 0 on steady state', async () => {
        mockEntityDocuments([
            {
                ID: ENTITIES_DOC_ID,
                Name: CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Entities'],
                EntityID: 'ent-entities',
                Entity: 'MJ: Entities',
                Status: 'Active',
                TemplateID: null,
                Configuration: null,
            },
            {
                ID: QUERIES_DOC_ID,
                Name: CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Queries'],
                EntityID: 'ent-queries',
                Entity: 'MJ: Queries',
                Status: 'Active',
                TemplateID: null,
                Configuration: null,
            },
        ]);

        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? []).map(() => [0.25, 0.75, 0, 0]),
            PromptRunID: null,
            TokensUsed: 5,
            Cost: 0.0001,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        }));

        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        const { provider, savedERDs } = makeSyncProvider({
            staleGroundingByEntity: {
                'MJ: Entities': [
                    { ID: 'e1', SchemaName: '__mj', Name: 'MJ: Users', Description: 'Application users.', __mj_UpdatedAt: new Date() },
                ],
                'MJ: Queries': [
                    {
                        ID: 'q1',
                        Name: 'Active Members',
                        Category: 'Membership',
                        UserQuestion: 'Who is active?',
                        Description: 'Lists active members.',
                        __mj_UpdatedAt: new Date(),
                    },
                ],
            },
        });

        const res = await EnsureCanonGroundingTargetsIndexed('schema-and-queries', config, USER, provider);
        expect(res).toEqual({ SyncedCount: 2, DocumentCount: 2, SkippedFromCache: false, CostUSD: 0.0002, CostUnknown: false, HitPageCap: false });
        expect(embedSpy).toHaveBeenCalledTimes(2);
        expect(savedERDs.map((e) => e.DocumentText)).toEqual([
            'Entity: __mj.MJ: Users\nApplication users.',
            'Query: Active Members (Category: Membership)\nQuestion: Who is active?\nLists active members.',
        ]);

        // Verify template renderer for ABV / Action / Skill as well
        expect(
            RenderGroundingTargetEmbeddingText('MJ: Entity Alternate Base Views', {
                ID: 'abv-1',
                Entity: 'Members',
                DisplayName: 'Active Members View',
                Name: 'vwActive',
                SchemaName: 'dbo',
                ViewName: 'vwActiveMembers',
                Description: 'Filtered members.',
                __mj_UpdatedAt: new Date(),
            }),
        ).toBe('Alternate Base View: Members — Active Members View (dbo.vwActiveMembers)\nFiltered members.');
    });

    it('QueryGroundingCandidatesByVector reports non-silent IndexEmpty warning when grounding index has 0 rows (finding 122)', async () => {
        const warnings: string[] = [];
        const { provider } = makeSyncProvider({});
        const config: CanonEmbeddingConfigResolved = {
            ...makeResolvedConfig([]),
            VectorDB: {
                IsReadOnly: false,
                MetadataFilteredQuery: async () => ({ success: true, message: '', data: { matches: [] } }),
            } as unknown as VectorDBBase,
        };

        const res = await QueryGroundingCandidatesByVector({
            Vector: [1, 0, 0, 0],
            GroundingMode: 'schema-and-queries',
            TopK: 5,
            OverfetchFactor: 2,
            MinScore: 0.35,
            Config: config,
            GroundingDocuments: [
                { ID: ENTITIES_DOC_ID, Name: 'Canon Grounding — Entities', EntityID: 'ent-entities', EntityName: 'MJ: Entities', TemplateID: null, VectorIdStrategy: 'hash' },
            ],
            ContextUser: USER,
            Provider: provider,
            LogWarning: (m) => warnings.push(m),
        });

        expect(res.Selected).toEqual([]);
        expect(res.IndexEmpty).toBe(true);
        expect(res.WarningMessage).toContain('0 indexed grounding rows');
        expect(warnings).toHaveLength(1);
    });

    it('UpsertCanonEntityRecordDocument throws when Save() returns false (finding 130)', async () => {
        const { provider } = makeSyncProvider({ erdSaveShouldFail: true });
        await expect(
            UpsertCanonEntityRecordDocument({
                EntityID: 'ent-concepts',
                EntityDocumentID: CONCEPTS_DOC_ID,
                RecordID: 'rec-1',
                DocumentText: 'Concept text',
                VectorID: 'vec-1',
                Vector: [0.5, 0.5, 0, 0],
                VectorIndexID: VECTOR_INDEX_ID,
                ContextUser: USER,
                Provider: provider,
            }),
        ).rejects.toThrow(/save failed/);
    });

    it('DeleteCanonConceptVector removes both vector record and matching MJ: Entity Record Documents row (finding 121)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: null, Configuration: JSON.stringify({ vectorIdStrategy: 'hash' }) },
        ]);
        const deletedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig([], deletedBatches);
        const deletedERDIDs: string[] = [];
        const provider = {
            ...makeSyncProvider({}).provider,
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    return ok([{ ID: 'erd-row-1', Delete: async () => { deletedERDIDs.push('erd-row-1'); return true; }, LatestResult: { CompleteMessage: 'ok' } }] as unknown as T[]);
                }
                return ok([] as T[]);
            },
        } as unknown as IMetadataProvider;

        const res = await DeleteCanonConceptVector('c0000000-0000-4000-8000-000000000077', GRAPH_ID, USER, provider, config);
        expect(res).toEqual({ DeletedVector: true, DeletedERDCount: 1, SkippedUnconfigured: false });
        expect(deletedBatches).toHaveLength(1);
        expect(deletedBatches[0]).toHaveLength(1);
        expect(deletedERDIDs).toEqual(['erd-row-1']);
    });

    it('falls back to per-concept embedding so 1 bad concept logs an error and does not block sibling concepts (finding 121)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: null, Configuration: null },
        ]);
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            if ((params.Texts ?? []).some((t) => t.includes('POISON'))) {
                return { Success: false, Vectors: [], PromptRunID: null, TokensUsed: 0, Cost: 0, ErrorMessage: 'invalid unicode payload', ExecutionTimeMs: 1 };
            }
            return { Success: true, Vectors: (params.Texts ?? []).map(() => [0.5, 0.5, 0, 0]), PromptRunID: null, TokensUsed: 3, Cost: 0.0004, ErrorMessage: null, ExecutionTimeMs: 1 };
        });

        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        const { provider, savedERDs } = makeSyncProvider({
            staleConcepts: [
                { ID: 'c0000000-0000-4000-8000-000000000011', GraphID: GRAPH_ID, Name: 'Bad Concept', ConceptType: 'Policy', ConceptTypeID: 'ct-1', Synonyms: null, Description: 'POISON payload', Specification: null, Status: 'Approved', __mj_UpdatedAt: new Date() },
                { ID: 'c0000000-0000-4000-8000-000000000012', GraphID: GRAPH_ID, Name: 'Healthy Concept', ConceptType: 'Policy', ConceptTypeID: 'ct-1', Synonyms: null, Description: 'Good policy.', Specification: null, Status: 'Approved', __mj_UpdatedAt: new Date() },
            ],
        });

        const res = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider);
        expect(res.SyncedCount).toBe(1);
        expect(res.FailedCount).toBe(1);
        expect(res.CostUSD).toBeCloseTo(0.0004, 6);
        expect(savedERDs.map((e) => e.RecordID)).toEqual(['c0000000-0000-4000-8000-000000000012']);
    });

    it('logs an error and leaves freshness cache unset when hitting MaxPages with more rows remaining (finding 121)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: null, Configuration: null },
        ]);
        const logErrSpy = vi.spyOn(MJCore, 'LogError').mockImplementation(() => {});
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? []).map(() => [0.5, 0.5, 0, 0]),
            PromptRunID: null,
            TokensUsed: 1,
            Cost: 0.0001,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        }));
        let pageNum = 0;
        const base = makeSyncProvider({});
        const fullPageProvider = {
            ...base.provider,
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    pageNum++;
                    const rows = Array.from({ length: 100 }, (_, i) => ({
                        ID: `c0000000-0000-4000-8000-${String(pageNum * 1000 + i).padStart(12, '0')}`,
                        GraphID: GRAPH_ID,
                        Name: `Concept ${pageNum}-${i}`,
                        ConceptType: 'Policy',
                        ConceptTypeID: 'ct-1',
                        Synonyms: null,
                        Description: 'desc',
                        Specification: null,
                        Status: 'Approved',
                        __mj_UpdatedAt: new Date(),
                    }));
                    return ok(rows as unknown as T[]);
                }
                return ok([] as T[]);
            },
        } as unknown as IMetadataProvider;

        const config = makeResolvedConfig([]);
        const first = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, fullPageProvider, undefined, { MaxPages: 1 });
        expect(first.HitPageCap).toBe(true);
        expect(first.SyncedCount).toBe(100);
        expect(logErrSpy).toHaveBeenCalledWith(expect.stringContaining('reached page ceiling'));

        // Freshness cache MUST NOT be marked fresh -> next non-forced call queries again instead of returning SkippedFromCache!
        const second = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, fullPageProvider, undefined, { MaxPages: 1 });
        expect(second.SkippedFromCache).toBe(false);
    });

    it('marks CostUnknown: true when AIEmbeddingRunner omits Cost (finding 142)', async () => {
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValueOnce({
            Success: true,
            Vectors: [[1, 0, 0, 0]],
            PromptRunID: null,
            TokensUsed: 5,
            Cost: undefined as unknown as number,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        });
        const config = makeResolvedConfig([]);
        const { provider } = makeSyncProvider({});
        const res = await EmbedSingleTextForCanon('test', config, USER, provider);
        expect(res.CostUnknown).toBe(true);
        expect(res.CostUSD).toBe(0);
    });

    it('RenderSimpleCanonTemplate matches all 5 shipped metadata/entity-documents/templates/*-canon.njk files byte-for-byte (finding 147)', () => {
        const templatesDir = resolve(__dirname, '../../../../../metadata/entity-documents/templates');
        const cases: Array<{ Entity: string; File: string; Row: Record<string, string | null | Date> }> = [
            { Entity: 'MJ: Entities', File: 'mj-entities-canon.njk', Row: { ID: '1', SchemaName: '__mj', Name: 'MJ: Users', Description: 'User rows.', __mj_UpdatedAt: new Date() } },
            { Entity: 'MJ: Entity Alternate Base Views', File: 'mj-abv-canon.njk', Row: { ID: '2', Entity: 'Members', DisplayName: 'Active Members', Name: 'vwAct', SchemaName: 'dbo', ViewName: 'vwActiveMembers', Description: 'Filtered.', __mj_UpdatedAt: new Date() } },
            { Entity: 'MJ: Queries', File: 'mj-queries-canon.njk', Row: { ID: '3', Name: 'Open AR', Category: 'Finance', UserQuestion: 'What is open AR?', Description: 'Open receivables.', __mj_UpdatedAt: new Date() } },
            { Entity: 'MJ: Actions', File: 'mj-actions-canon.njk', Row: { ID: '4', Name: 'Send Invoice', Category: 'Billing', Description: 'Dispatches invoice.', __mj_UpdatedAt: new Date() } },
            { Entity: 'MJ: AI Skills', File: 'mj-ai-skills-canon.njk', Row: { ID: '5', Name: 'SQL Audit', Category: 'Data', Description: 'Audits SQL.', __mj_UpdatedAt: new Date() } },
        ];
        for (const c of cases) {
            const njk = readFileSync(resolve(templatesDir, c.File), 'utf8');
            const fromTemplate = RenderGroundingTargetEmbeddingText(c.Entity, c.Row as never, njk);
            const fromFallback = RenderGroundingTargetEmbeddingText(c.Entity, c.Row as never);
            expect(fromTemplate, `Template drift detected for ${c.File}`).toBe(fromFallback);
            expect(RenderSimpleCanonTemplate(njk, c.Row as Record<string, string | null>)).toBe(fromFallback);
        }
    });
});
