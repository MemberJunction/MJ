/**
 * @fileoverview Unit tests for {@link CanonVectorSyncService}:
 *   - `EnsureCanonConceptsIndexedForGraph` (pre-existing + edited concepts synced, steady-state 0 rows, missing doc throws)
 *   - `SyncSingleGraphConceptVector` (silent no-op when unconfigured, syncs when configured)
 *   - `EnsureCanonGroundingTargetsIndexed` (missing/stale grounding targets synced with template rendering, steady-state 0 rows)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    EnsureCanonConceptsIndexedForGraph,
    EnsureCanonGroundingTargetsIndexed,
    InvalidateCanonVectorSyncCache,
    RenderGroundingTargetEmbeddingText,
    SyncSingleGraphConceptVector,
    type SyncableGraphConceptRecord,
} from '../graph/CanonVectorSyncService.js';
import {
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

function makeResolvedConfig(upsertedBatches: VectorRecord[][]): CanonEmbeddingConfigResolved {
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
            ExecutionTimeMS: 1,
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
        expect(first).toEqual({ SyncedCount: 1, SkippedFromCache: false });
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
        expect(cached).toEqual({ SyncedCount: 0, SkippedFromCache: true });

        // Forced steady-state re-check sees 0 stale rows and makes 0 embedding calls
        const steady = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider, undefined, { Force: true });
        expect(steady).toEqual({ SyncedCount: 0, SkippedFromCache: false });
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

        const { provider } = makeSyncProvider({});
        const unconfiguredRes = await SyncSingleGraphConceptVector(concept, USER, provider);
        expect(unconfiguredRes).toEqual({ Synced: false, SkippedUnconfigured: true });
        expect(embedSpy).not.toHaveBeenCalled();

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
        embedSpy.mockResolvedValueOnce({ Success: true, Vectors: [[0.5, 0.5, 0, 0]], ExecutionTimeMS: 1 });

        const { provider: provider2, savedERDs } = makeSyncProvider({});
        const configuredRes = await SyncSingleGraphConceptVector(concept, USER, provider2);
        expect(configuredRes.Synced).toBe(true);
        expect(configuredRes.SkippedUnconfigured).toBe(false);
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
            ExecutionTimeMS: 1,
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
        expect(res).toEqual({ SyncedCount: 2, DocumentCount: 2, SkippedFromCache: false });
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
});
