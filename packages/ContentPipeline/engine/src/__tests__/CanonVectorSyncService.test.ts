/**
 * @fileoverview Unit tests for {@link CanonVectorSyncService}:
 *   - `EnsureCanonConceptsIndexedForGraph` (real TemplateEngineServer rendering, DocumentText=null privacy, NOT EXISTS diff, steady-state 0 rows)
 *   - Pre-batch `MaxCostPerRunUSD` cap stopping cleanly BEFORE exceeding budget (Finding 142)
 *   - Per-(ConceptID, UpdatedAtMs) embed failure cooldown backoff preventing 30s retry storms (Finding 121)
 *   - `SyncSingleGraphConceptVector` + post-save hook spend reporting (Finding 142)
 *   - `EnsureCanonGroundingTargetsIndexed` rendering all 5 `*-canon.njk` files via real `TemplateEngineServer` (Findings 147 & 159)
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as MJCore from '@memberjunction/core';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    type MJEntityDocumentEntity,
    type MJGraphConceptEntity,
    type MJTemplateContentEntity,
    type MJTemplateEntityExtended,
    type MJVectorDatabaseEntity,
    type MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import type { VectorDBBase, VectorRecord } from '@memberjunction/ai-vectordb';
import { GetGlobalObjectStore, NormalizeUUID } from '@memberjunction/global';
import {
    ContentPipelineStartup,
    GetPostSaveConceptVectorSyncCostTracker,
} from '../ContentPipelineStartup.js';
import {
    CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
    CANON_GROUNDING_ENTITY_DOCUMENT_NAMES,
    CanonEmbeddingConfigResolver,
    DEFAULT_CANON_VECTOR_SETTINGS,
    type CanonEmbeddingConfigResolved,
} from '../graph/CanonEmbeddingConfig.js';
import {
    DeleteCanonConceptVector,
    EMBED_FAILED_VECTOR_ID_PREFIX,
    EnsureCanonConceptsIndexedForGraph,
    EnsureCanonGroundingTargetsIndexed,
    GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY,
    InvalidateCanonVectorSyncCache,
    RegisterCanonGraphConceptVectorSyncHook,
    RegisterPostSaveConceptVectorSyncSpendReporter,
    ResetCanonConceptEmbedFailureCooldownForTests,
    SyncSingleGraphConceptVector,
    type SyncableGraphConceptRecord,
} from '../graph/CanonVectorSyncService.js';
import {
    BuildConceptTemplateData,
    EmbedSingleTextForCanon,
    QueryGroundingCandidatesByVector,
    RenderCanonConceptRecordText,
    RenderCanonTemplateText,
    UpsertCanonEntityRecordDocument,
} from '../graph/CanonVectorStore.js';
import type { SynthesizedGraphConcept } from '@memberjunction/content-pipeline-base';
import { CreateGraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';

const USER = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000001', Name: 'Syncer', Email: 'sync@test.mj' });
const GRAPH_ID = '20000000-0000-4000-8000-000000000001';
const VECTOR_INDEX_ID = '30000000-0000-4000-8000-000000000001';
const CONCEPTS_DOC_ID = '40000000-0000-4000-8000-000000000001';
const ENTITIES_DOC_ID = '40000000-0000-4000-8000-000000000002';
const QUERIES_DOC_ID = '40000000-0000-4000-8000-000000000003';
const MODEL_ID = '50000000-0000-4000-8000-000000000001';
const PROMPT_ID = '60000000-0000-4000-8000-000000000001';
const CONCEPTS_TEMPLATE_ID = '70000000-0000-4000-8000-000000000001';
const ENTITIES_TEMPLATE_ID = '70000000-0000-4000-8000-000000000002';
const QUERIES_TEMPLATE_ID = '70000000-0000-4000-8000-000000000003';

const TEMPLATES_DIR = resolve(__dirname, '../../../../../metadata/entity-documents/templates');
const SHIPPED_TEMPLATES: Readonly<Record<string, string>> = {
    [CONCEPTS_TEMPLATE_ID]: readFileSync(resolve(TEMPLATES_DIR, 'mj-graph-concepts-canon.njk'), 'utf8'),
    [ENTITIES_TEMPLATE_ID]: readFileSync(resolve(TEMPLATES_DIR, 'mj-entities-canon.njk'), 'utf8'),
    [QUERIES_TEMPLATE_ID]: readFileSync(resolve(TEMPLATES_DIR, 'mj-queries-canon.njk'), 'utf8'),
};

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
    DocumentText: string | null;
    VectorID: string;
    VectorJSON: string | null;
    VectorBinary: string | null;
    VectorIndexID: string;
    EntityRecordUpdatedAt: Date;
}

function makeSyncProvider(options: {
    platformKey?: string;
    staleConcepts?: SyncableGraphConceptRecord[];
    persistStaleConceptsAcrossCalls?: boolean;
    staleGroundingByEntity?: Record<string, Array<Record<string, unknown>>>;
    conceptTypes?: Array<{ ID: string; Name: string }>;
    erdSaveShouldFail?: boolean;
    templatesByID?: Record<string, string>;
}): {
    provider: IMetadataProvider;
    runViewCalls: RunViewParams[];
    savedERDs: SavedERDRecord[];
} {
    const runViewCalls: RunViewParams[] = [];
    const savedERDs: SavedERDRecord[] = [];
    const templates = { ...SHIPPED_TEMPLATES, ...(options.templatesByID ?? {}) };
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
            if (params.EntityName === 'MJ: Template Contents') {
                const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                const matched = Object.entries(templates).find(([id]) => filter.toLowerCase().includes(id.toLowerCase()));
                if (matched) {
                    return ok([{ ID: `tc-${matched[0]}`, IsActive: true, Priority: 1, TemplateText: matched[1] }] as unknown as T[]);
                }
                return ok([] as T[]);
            }
            if (params.EntityName === 'MJ: Graph Concepts') {
                const rows = conceptsQueue;
                if (!options.persistStaleConceptsAcrossCalls) {
                    conceptsQueue = [];
                }
                return ok(rows as unknown as T[]);
            }
            if (params.EntityName === 'MJ: Graph Concept Types') {
                return ok((options.conceptTypes ?? []) as unknown as T[]);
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
                set DocumentText(v: string | null) { draft.DocumentText = v; },
                set VectorID(v: string) { draft.VectorID = v; },
                set VectorJSON(v: string | null) { draft.VectorJSON = v; },
                set VectorBinary(v: string | null) { draft.VectorBinary = v; },
                set VectorIndexID(v: string) { draft.VectorIndexID = v; },
                set EntityRecordUpdatedAt(v: Date) { draft.EntityRecordUpdatedAt = v; },
                set EntityDocumentID(v: string) { draft.EntityDocumentID = v; },
                Save: async () => {
                    if (options.erdSaveShouldFail) return false;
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
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'EntityDocuments', 'get').mockReturnValue(docs as MJEntityDocumentEntity[]);
    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(TemplateEngineServer.Instance, 'Templates', 'get').mockReturnValue([]);
}

describe('CanonVectorSyncService', () => {
    beforeEach(() => {
        InvalidateCanonVectorSyncCache();
        ResetCanonConceptEmbedFailureCooldownForTests();
        RegisterPostSaveConceptVectorSyncSpendReporter(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        InvalidateCanonVectorSyncCache();
        ResetCanonConceptEmbedFailureCooldownForTests();
        RegisterPostSaveConceptVectorSyncSpendReporter(null);
    });

    it('EnsureCanonConceptsIndexedForGraph renders via TemplateEngineServer, stores DocumentText = null for privacy (Finding 147), and returns 0 on steady state', async () => {
        mockEntityDocuments([
            {
                ID: CONCEPTS_DOC_ID,
                Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
                EntityID: 'ent-concepts',
                Entity: 'MJ: Graph Concepts',
                Status: 'Active',
                TemplateID: CONCEPTS_TEMPLATE_ID,
                Configuration: JSON.stringify({ vectorIdStrategy: 'hash' }),
            },
        ]);

        const embeddedTexts: string[] = [];
        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            embeddedTexts.push(...(params.Texts ?? []));
            return {
                Success: true,
                Vectors: (params.Texts ?? []).map((_, idx) => [1, idx, 0, 0]),
                PromptRunID: null,
                TokensUsed: 5,
                Cost: 0.0002,
                ErrorMessage: null,
                ExecutionTimeMs: 1,
            };
        });

        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        const { provider, runViewCalls, savedERDs } = makeSyncProvider({
            platformKey: 'postgresql',
            staleConcepts: [
                {
                    ID: 'c0000000-0000-4000-8000-000000000001',
                    GraphID: GRAPH_ID,
                    Name: 'Dues & Grace Period',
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
        expect(first).toEqual({
            SyncedCount: 1,
            SkippedFromCache: false,
            CostUSD: 0.0002,
            CostUnknown: false,
            FailedCount: 0,
            HitPageCap: false,
            StoppedAtCostCap: false,
        });
        expect(embedSpy).toHaveBeenCalledTimes(1);
        expect(embedSpy).toHaveBeenCalledWith(expect.objectContaining({ ModelID: MODEL_ID, Dimensions: 4 }));
        // Finding 159: matches EntityVectorSyncer byte-for-byte (raw JSON Synonyms + default TemplateEngineServer escaping + exact output)
        expect(embeddedTexts[0]).toBe('Dues &amp; Grace Period (Policy)\nAliases: [&quot;Grace Window&quot;]\n60-day renewal grace period.\n');
        expect(upsertedBatches).toHaveLength(1);
        expect(upsertedBatches[0][0].metadata?.['GraphID']).toBe(GRAPH_ID.toLowerCase());
        expect(savedERDs).toHaveLength(1);
        // Finding 147 privacy: Canon Graph Concepts ERD rows ALWAYS write DocumentText = null
        expect(savedERDs[0].DocumentText).toBeNull();

        const conceptQuery = runViewCalls.find((c) => c.EntityName === 'MJ: Graph Concepts');
        expect(conceptQuery?.IgnoreMaxRows).not.toBe(true);
        expect(conceptQuery?.ExtraFilter).toContain('NOT EXISTS');
        expect(conceptQuery?.ExtraFilter).toContain('"__mj"."vwEntityRecordDocuments"');
        expect(conceptQuery?.ExtraFilter).toContain('erd."EntityRecordUpdatedAt" >= "vwGraphConcepts"."__mj_UpdatedAt"');

        const cached = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider);
        expect(cached).toEqual({
            SyncedCount: 0,
            SkippedFromCache: true,
            CostUSD: 0,
            CostUnknown: false,
            FailedCount: 0,
            HitPageCap: false,
            StoppedAtCostCap: false,
        });

        const steady = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider, undefined, { Force: true });
        expect(steady).toEqual({
            SyncedCount: 0,
            SkippedFromCache: false,
            CostUSD: 0,
            CostUnknown: false,
            FailedCount: 0,
            HitPageCap: false,
            StoppedAtCostCap: false,
        });
        expect(embedSpy).toHaveBeenCalledTimes(1);
    });

    it('EnsureCanonConceptsIndexedForGraph throws clearly when Canon Graph Concepts Entity Document or Template is missing', async () => {
        mockEntityDocuments([]);
        const { provider } = makeSyncProvider({});
        const config = makeResolvedConfig([]);
        await expect(EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider)).rejects.toThrow(/Canon Graph Concepts/);

        vi.restoreAllMocks();
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: null, Configuration: null },
        ]);
        await expect(EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider)).rejects.toThrow(/no TemplateID/);
    });

    it('SyncSingleGraphConceptVector logs on unconfigured, stores DocumentText = null, and surfaces post-save hook spend (Findings 142 & 147)', async () => {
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

        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
        ]);
        const upsertedBatches: VectorRecord[][] = [];
        const config = makeResolvedConfig(upsertedBatches);
        vi.spyOn(CanonEmbeddingConfigResolver, 'Resolve').mockResolvedValue(config);
        embedSpy.mockResolvedValue({ Success: true, Vectors: [[0.5, 0.5, 0, 0]], PromptRunID: null, TokensUsed: 4, Cost: 0.0003, ErrorMessage: null, ExecutionTimeMs: 1 });

        const reportedSpends: Array<{ ID: string; CostUSD: number }> = [];
        RegisterPostSaveConceptVectorSyncSpendReporter((c, res) => reportedSpends.push({ ID: c.ID, CostUSD: res.CostUSD }));
        RegisterCanonGraphConceptVectorSyncHook();

        const { provider: provider2, savedERDs } = makeSyncProvider({});
        const hook = GetGlobalObjectStore()[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] as (c: MJGraphConceptEntity, u: UserInfo, p: IMetadataProvider) => Promise<void>;
        await hook(concept as MJGraphConceptEntity, USER, provider2);

        expect(upsertedBatches).toHaveLength(1);
        expect(savedERDs).toHaveLength(1);
        expect(savedERDs[0].DocumentText).toBeNull();
        expect(reportedSpends).toEqual([{ ID: concept.ID, CostUSD: 0.0003 }]);
    });

    it('EnsureCanonGroundingTargetsIndexed renders all 5 shipped *-canon.njk templates via real TemplateEngineServer (Findings 147 & 159)', async () => {
        mockEntityDocuments([
            { ID: ENTITIES_DOC_ID, Name: CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Entities'], EntityID: 'ent-entities', Entity: 'MJ: Entities', Status: 'Active', TemplateID: ENTITIES_TEMPLATE_ID, Configuration: null },
            { ID: QUERIES_DOC_ID, Name: CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Queries'], EntityID: 'ent-queries', Entity: 'MJ: Queries', Status: 'Active', TemplateID: QUERIES_TEMPLATE_ID, Configuration: null },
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
                'MJ: Entities': [{ ID: 'e1', SchemaName: '__mj', Name: 'MJ: Users', Description: 'Application users.', __mj_UpdatedAt: new Date() }],
                'MJ: Queries': [{ ID: 'q1', Name: 'Active Members', Category: 'Membership', UserQuestion: 'Who is active?', Description: 'Lists active members.', __mj_UpdatedAt: new Date() }],
            },
        });

        const res = await EnsureCanonGroundingTargetsIndexed('schema-and-queries', config, USER, provider);
        expect(res).toEqual({
            SyncedCount: 2,
            DocumentCount: 2,
            SkippedFromCache: false,
            CostUSD: 0.0002,
            CostUnknown: false,
            HitPageCap: false,
            StoppedAtCostCap: false,
        });
        expect(embedSpy).toHaveBeenCalledTimes(2);
        expect(savedERDs.map((e) => e.DocumentText)).toEqual([
            'Entity: __mj.MJ: Users\nApplication users.\n',
            'Query: Active Members (Category: Membership)\nQuestion: Who is active?\nLists active members.\n',
        ]);

        // Verify all 5 shipped grounding .njk templates render cleanly through MJ's real TemplateEngineServer
        const cases: Array<{ File: string; Row: Record<string, string | null>; Expected: string }> = [
            { File: 'mj-entities-canon.njk', Row: { SchemaName: '__mj', Name: 'MJ: Users', Description: 'User & role rows.' }, Expected: 'Entity: __mj.MJ: Users\nUser &amp; role rows.\n' },
            { File: 'mj-abv-canon.njk', Row: { Entity: 'Members', DisplayName: 'Active Members', Name: 'vwAct', SchemaName: 'dbo', ViewName: 'vwActiveMembers', Description: 'Filtered.' }, Expected: 'Alternate Base View: Members — Active Members (dbo.vwActiveMembers)\nFiltered.\n' },
            { File: 'mj-queries-canon.njk', Row: { Name: 'Open AR', Category: 'Finance', UserQuestion: 'What is open AR?', Description: 'Open receivables.' }, Expected: 'Query: Open AR (Category: Finance)\nQuestion: What is open AR?\nOpen receivables.\n' },
            { File: 'mj-actions-canon.njk', Row: { Name: 'Send Invoice', Category: 'Billing', Description: 'Dispatches invoice.' }, Expected: 'Action: Send Invoice (Category: Billing)\nDispatches invoice.\n' },
            { File: 'mj-ai-skills-canon.njk', Row: { Name: 'SQL Audit', Category: 'Data', Description: 'Audits SQL.' }, Expected: 'AI Skill: SQL Audit (Category: Data)\nAudits SQL.\n' },
        ];
        for (const c of cases) {
            const njk = readFileSync(resolve(TEMPLATES_DIR, c.File), 'utf8');
            const rendered = await RenderCanonTemplateText(
                { Template: null, TemplateContent: null, TemplateContentID: `tc-${c.File}`, TemplateText: njk },
                c.Row,
                USER,
            );
            expect(rendered, `TemplateEngineServer output mismatch for ${c.File}`).toBe(c.Expected);
        }
    });

    it('checks MaxCostPerRunUSD BEFORE every EMBED_BATCH_SIZE batch and stops large backfills cleanly without blowing the cap (Finding 142)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
        ]);
        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
            Success: true,
            Vectors: (params.Texts ?? []).map(() => [0.5, 0.5, 0, 0]),
            PromptRunID: null,
            TokensUsed: 32,
            Cost: 0.01,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        }));

        const staleConcepts: SyncableGraphConceptRecord[] = Array.from({ length: 64 }, (_, i) => ({
            ID: `c0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
            GraphID: GRAPH_ID,
            Name: `Bulk Concept ${i}`,
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: null,
            Description: `Bulk description ${i}`,
            Specification: null,
            Status: 'Approved',
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
        }));

        const tracker = CreateGraphExtractionCostTracker();
        const config = makeResolvedConfig([]);
        const { provider } = makeSyncProvider({ staleConcepts });

        const res = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider, undefined, {
            CostTracker: tracker,
            SpendKey: 'bulk-source',
            MaxCostPerRunUSD: 0.01,
        });

        // Batch 1 (32 concepts) costs $0.01 -> pre-batch check BEFORE batch 2 stops immediately!
        expect(embedSpy).toHaveBeenCalledTimes(1);
        expect(res.SyncedCount).toBe(32);
        expect(res.StoppedAtCostCap).toBe(true);
        expect(res.CostUSD).toBeCloseTo(0.01, 6);
        expect(tracker.GetSpend('bulk-source')).toBeCloseTo(0.01, 6);

        // Freshness cache must NOT be marked fresh when stopped at cost cap
        const nextWithZeroBudget = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, provider, undefined, {
            CostTracker: tracker,
            SpendKey: 'bulk-source',
            MaxCostPerRunUSD: 0.01,
        });
        expect(nextWithZeroBudget.SkippedFromCache).toBe(false);
        expect(embedSpy).toHaveBeenCalledTimes(1);
    });

    it('persists durable row-side embed-failure marker in MJ: Entity Record Documents across process restarts and automatically retries when __mj_UpdatedAt advances (Finding 121)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
        ]);
        const embedSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            if ((params.Texts ?? []).some((t) => t.includes('POISON'))) {
                return { Success: false, Vectors: [], PromptRunID: null, TokensUsed: 0, Cost: 0, ErrorMessage: 'invalid unicode payload', ExecutionTimeMs: 1 };
            }
            return { Success: true, Vectors: (params.Texts ?? []).map(() => [0.5, 0.5, 0, 0]), PromptRunID: null, TokensUsed: 3, Cost: 0.0004, ErrorMessage: null, ExecutionTimeMs: 1 };
        });

        const updatedAtV1 = new Date('2026-01-01T00:00:00Z');
        const badConcept: SyncableGraphConceptRecord = {
            ID: 'c0000000-0000-4000-8000-000000000011',
            GraphID: GRAPH_ID,
            Name: 'Bad Concept',
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: null,
            Description: 'POISON payload',
            Specification: null,
            Status: 'Approved',
            __mj_UpdatedAt: updatedAtV1,
        };
        const healthyConcept: SyncableGraphConceptRecord = {
            ID: 'c0000000-0000-4000-8000-000000000012',
            GraphID: GRAPH_ID,
            Name: 'Healthy Concept',
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: null,
            Description: 'Good policy.',
            Specification: null,
            Status: 'Approved',
            __mj_UpdatedAt: updatedAtV1,
        };

        // Stateful ERD table simulating the SQL NOT EXISTS (... AND erd.EntityRecordUpdatedAt >= c.__mj_UpdatedAt) predicate.
        const erdTable = new Map<string, SavedERDRecord>();
        let liveConcepts: SyncableGraphConceptRecord[] = [badConcept, healthyConcept];
        const base = makeSyncProvider({});
        const statefulProvider = {
            ...base.provider,
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Template Contents') {
                    return ok([{ ID: 'tc-concepts', IsActive: true, Priority: 1, TemplateText: SHIPPED_TEMPLATES[CONCEPTS_TEMPLATE_ID] }] as unknown as T[]);
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const stale = liveConcepts.filter((c) => {
                        const existing = erdTable.get(c.ID);
                        if (!existing) return true;
                        const cMs = c.__mj_UpdatedAt instanceof Date ? c.__mj_UpdatedAt.getTime() : Date.parse(String(c.__mj_UpdatedAt));
                        return existing.EntityRecordUpdatedAt.getTime() < cMs;
                    });
                    return ok(stale as unknown as T[]);
                }
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                    const found = [...erdTable.values()].find((r) => filter.toLowerCase().includes(r.RecordID.toLowerCase()));
                    if (found && params.ResultType === 'entity_object') {
                        const draft = { ...found };
                        return ok([{
                            set EntityID(v: string) { draft.EntityID = v; },
                            set RecordID(v: string) { draft.RecordID = v; },
                            set DocumentText(v: string | null) { draft.DocumentText = v; },
                            set VectorID(v: string) { draft.VectorID = v; },
                            set VectorJSON(v: string | null) { draft.VectorJSON = v; },
                            set VectorBinary(v: string | null) { draft.VectorBinary = v; },
                            set VectorIndexID(v: string) { draft.VectorIndexID = v; },
                            set EntityRecordUpdatedAt(v: Date) { draft.EntityRecordUpdatedAt = v; },
                            set EntityDocumentID(v: string) { draft.EntityDocumentID = v; },
                            Save: async () => { erdTable.set(draft.RecordID, draft); return true; },
                            LatestResult: { CompleteMessage: 'ok' },
                        }] as unknown as T[]);
                    }
                    return ok([] as T[]);
                }
                return ok([] as T[]);
            },
            GetEntityObject: async () => {
                const draft: Partial<SavedERDRecord> = {};
                return {
                    NewRecord: () => {},
                    set EntityID(v: string) { draft.EntityID = v; },
                    set RecordID(v: string) { draft.RecordID = v; },
                    set DocumentText(v: string | null) { draft.DocumentText = v; },
                    set VectorID(v: string) { draft.VectorID = v; },
                    set VectorJSON(v: string | null) { draft.VectorJSON = v; },
                    set VectorBinary(v: string | null) { draft.VectorBinary = v; },
                    set VectorIndexID(v: string) { draft.VectorIndexID = v; },
                    set EntityRecordUpdatedAt(v: Date) { draft.EntityRecordUpdatedAt = v; },
                    set EntityDocumentID(v: string) { draft.EntityDocumentID = v; },
                    Save: async () => { erdTable.set(draft.RecordID!, draft as SavedERDRecord); return true; },
                    LatestResult: { CompleteMessage: 'ok' },
                };
            },
        } as unknown as IMetadataProvider;

        const config = makeResolvedConfig([]);

        // Call 1: batch fails -> per-concept fallback writes durable ERD failure marker for badConcept and syncs healthyConcept!
        const res1 = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, statefulProvider);
        expect(res1.SyncedCount).toBe(1);
        expect(res1.FailedCount).toBe(1);
        expect(res1.CostUSD).toBeCloseTo(0.0004, 6);

        const failedMarker = erdTable.get(badConcept.ID);
        expect(failedMarker).toBeDefined();
        expect(failedMarker?.VectorJSON).toBeNull();
        expect(failedMarker?.VectorBinary).toBeNull();
        expect(failedMarker?.DocumentText).toBeNull();
        expect(failedMarker?.VectorID).toBe(`${EMBED_FAILED_VECTOR_ID_PREFIX}${badConcept.ID}`);
        expect(failedMarker?.EntityRecordUpdatedAt.getTime()).toBe(updatedAtV1.getTime());

        const healthyMarker = erdTable.get(healthyConcept.ID);
        expect(healthyMarker?.VectorJSON).not.toBeNull();
        const callsAfterFirst = embedSpy.mock.calls.length;

        // Call 2: simulate FULL PROCESS RESTART (clear BOTH freshness cache AND in-process cooldown map) ->
        // durable ERD marker prevents re-embedding/re-paying for badConcept until its row is edited!
        InvalidateCanonVectorSyncCache(GRAPH_ID);
        ResetCanonConceptEmbedFailureCooldownForTests();
        const res2 = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, statefulProvider);
        expect(res2.SyncedCount).toBe(0);
        expect(res2.FailedCount).toBe(0);
        expect(embedSpy.mock.calls.length).toBe(callsAfterFirst);

        // Call 3: concept is edited (__mj_UpdatedAt advances + clean description) -> automatically retried & succeeds!
        InvalidateCanonVectorSyncCache(GRAPH_ID);
        ResetCanonConceptEmbedFailureCooldownForTests();
        const updatedAtV2 = new Date('2026-01-01T00:05:00Z');
        liveConcepts = [
            { ...badConcept, Description: 'Cleaned description.', __mj_UpdatedAt: updatedAtV2 },
            healthyConcept,
        ];
        const res3 = await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, config, USER, statefulProvider);
        expect(res3.SyncedCount).toBe(1);
        expect(res3.FailedCount).toBe(0);
        const recoveredERD = erdTable.get(badConcept.ID);
        expect(recoveredERD?.VectorJSON).toBe(JSON.stringify([0.5, 0.5, 0, 0]));
        expect(recoveredERD?.VectorBinary).not.toBeNull();
        expect(recoveredERD?.VectorID).not.toContain(EMBED_FAILED_VECTOR_ID_PREFIX);
        expect(recoveredERD?.EntityRecordUpdatedAt.getTime()).toBe(updatedAtV2.getTime());
    });

    it('renders concept text byte-for-byte identically to EntityVectorSyncer across raw entity rows and unsaved candidate concepts (Finding 159)', async () => {
        const conceptTemplateText = SHIPPED_TEMPLATES[CONCEPTS_TEMPLATE_ID];
        const rawRow = {
            ID: 'c0000000-0000-4000-8000-000000000099',
            GraphID: GRAPH_ID,
            Name: 'Dues & Renewal <Grace> Period',
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: JSON.stringify(['Grace Window', 'Late "Dues" Buffer']),
            Description: 'Applies for 60 days after billing & before suspension.',
            Specification: 'Section 4.2: days <= 60',
            Status: 'Approved' as const,
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
        };

        // 1. EntityVectorSyncer exact render path (RenderTemplate with raw entity row and default options)
        const fakeContent = { ID: 'tc-canon-concepts', TemplateText: conceptTemplateText, IsActive: true } as unknown as MJTemplateContentEntity;
        const fakeTemplate = {
            ID: CONCEPTS_TEMPLATE_ID,
            Name: 'Canon Graph Concepts',
            Params: [],
            Content: [fakeContent],
            GetParametersForContent: () => [],
        } as unknown as MJTemplateEntityExtended;
        TemplateEngineServer.Instance.SetupNunjucks();
        const evsRender = await TemplateEngineServer.Instance.RenderTemplate(fakeTemplate, fakeContent, rawRow, true, true, { ContextUser: USER });
        expect(evsRender.Success).toBe(true);

        // 2. CanonVectorSyncService render path (EnsureCanonConceptsIndexedForGraph)
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
        ]);
        const canonSyncedTexts: string[] = [];
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
            canonSyncedTexts.push(...(params.Texts ?? []));
            return { Success: true, Vectors: (params.Texts ?? []).map(() => [0.5, 0.5, 0, 0]), PromptRunID: null, TokensUsed: 5, Cost: 0.0001, ErrorMessage: null, ExecutionTimeMs: 1 };
        });
        const { provider } = makeSyncProvider({ staleConcepts: [rawRow] });
        await EnsureCanonConceptsIndexedForGraph(GRAPH_ID, makeResolvedConfig([]), USER, provider, undefined, { Force: true });
        expect(canonSyncedTexts).toHaveLength(1);
        expect(canonSyncedTexts[0]).toBe(evsRender.Output);

        // 3. Unsaved candidate concept path (array Synonyms + mismatched-case ConceptType -> canonical MJ: Graph Concept Types.Name)
        const unsavedCandidate: SynthesizedGraphConcept = {
            Name: rawRow.Name,
            ConceptType: 'policy' as SynthesizedGraphConcept['ConceptType'],
            ConceptTypeID: rawRow.ConceptTypeID,
            Synonyms: ['Grace Window', 'Late "Dues" Buffer'],
            Description: rawRow.Description,
            Specification: rawRow.Specification,
            AuthorityTier: null,
            AuthorityTierID: null,
            Confidence: 0.9,
        };
        const candidateRenderedWithLoadedTypes = await RenderCanonTemplateText(
            { Template: null, TemplateContent: null, TemplateContentID: 'tc-canon-concepts', TemplateText: conceptTemplateText },
            BuildConceptTemplateData(unsavedCandidate, [{ ID: 'ct-1', Name: 'Policy' }]),
            USER,
        );
        expect(candidateRenderedWithLoadedTypes).toBe(evsRender.Output);
        expect(candidateRenderedWithLoadedTypes).toBe(canonSyncedTexts[0]);

        // 4. RenderCanonConceptRecordText resolves canonical ConceptType via provider MJ: Graph Concept Types even with ConceptTypeID omitted
        const { provider: ctProvider } = makeSyncProvider({
            conceptTypes: [{ ID: 'ct-1', Name: 'Policy' }],
        });
        const renderedViaProvider = await RenderCanonConceptRecordText(
            { ...unsavedCandidate, ConceptType: 'pOlIcY' as SynthesizedGraphConcept['ConceptType'], ConceptTypeID: null },
            USER,
            ctProvider,
        );
        expect(renderedViaProvider).toBe(evsRender.Output);
        expect(renderedViaProvider).toBe(canonSyncedTexts[0]);
    });

    it('ContentPipelineStartup wires RegisterPostSaveConceptVectorSyncSpendReporter into shared production cost tracker (Finding 142)', async () => {
        const concept: SyncableGraphConceptRecord = {
            ID: 'c0000000-0000-4000-8000-000000000142',
            GraphID: GRAPH_ID,
            Name: 'Startup Tracked Concept',
            ConceptType: 'Policy',
            ConceptTypeID: 'ct-1',
            Synonyms: null,
            Description: 'Tracked post-save spend.',
            Specification: null,
            Status: 'Approved',
            __mj_UpdatedAt: new Date(),
        };
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
        ]);
        const config = makeResolvedConfig([]);
        vi.spyOn(CanonEmbeddingConfigResolver, 'Resolve').mockResolvedValue(config);
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true,
            Vectors: [[0.5, 0.5, 0, 0]],
            PromptRunID: null,
            TokensUsed: 4,
            Cost: 0.0007,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        });
        const logStatusSpy = vi.spyOn(MJCore, 'LogStatus').mockImplementation(() => {});

        await ContentPipelineStartup.Instance.HandleStartup();
        const tracker = GetPostSaveConceptVectorSyncCostTracker();
        const beforeSpend = tracker.GetSpend(NormalizeUUID(GRAPH_ID));

        const { provider } = makeSyncProvider({});
        const hook = GetGlobalObjectStore()[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] as (c: MJGraphConceptEntity, u: UserInfo, p: IMetadataProvider) => Promise<void>;
        await hook(concept as MJGraphConceptEntity, USER, provider);

        expect(tracker.GetSpend(NormalizeUUID(GRAPH_ID)) - beforeSpend).toBeCloseTo(0.0007, 6);
        expect(logStatusSpy).toHaveBeenCalledWith(expect.stringContaining('[CanonPostSaveVectorSpend]'));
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
                { ID: ENTITIES_DOC_ID, Name: 'Canon Grounding — Entities', EntityID: 'ent-entities', EntityName: 'MJ: Entities', TemplateID: ENTITIES_TEMPLATE_ID, VectorIdStrategy: 'hash' },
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
                DocumentText: null,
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
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: JSON.stringify({ vectorIdStrategy: 'hash' }) },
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

    it('logs an error and leaves freshness cache unset when hitting MaxPages with more rows remaining (finding 121)', async () => {
        mockEntityDocuments([
            { ID: CONCEPTS_DOC_ID, Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME, EntityID: 'ent-concepts', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: CONCEPTS_TEMPLATE_ID, Configuration: null },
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
                if (params.EntityName === 'MJ: Template Contents') {
                    return ok([{ ID: 'tc-concepts', IsActive: true, Priority: 1, TemplateText: SHIPPED_TEMPLATES[CONCEPTS_TEMPLATE_ID] }] as unknown as T[]);
                }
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

    it('Finding 159: loadCanonicalConceptTypes throws on failed RunView and resolves inactive concept types identically across unsaved and persisted concepts', async () => {
        mockEntityDocuments([
            {
                ID: CONCEPTS_DOC_ID,
                Name: CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
                EntityID: 'ent-concepts',
                Entity: 'MJ: Graph Concepts',
                Status: 'Active',
                TemplateID: CONCEPTS_TEMPLATE_ID,
                Configuration: null,
            },
        ]);

        // (a) Failed RunView on MJ: Graph Concept Types MUST throw (never silently return [])
        const base = makeSyncProvider({});
        const failingTypesProvider = {
            ...base.provider,
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'concept types table offline' };
                }
                return (base.provider as unknown as { RunView: <R>(p: RunViewParams) => Promise<RunViewResult<R>> }).RunView<T>(params);
            },
        } as unknown as IMetadataProvider;
        await expect(
            RenderCanonConceptRecordText(
                { Name: 'Archival Rule', ConceptType: 'legacystandard', Description: 'Desc' },
                USER,
                failingTypesProvider,
            ),
        ).rejects.toThrow(/loadCanonicalConceptTypes failed.*concept types table offline/i);

        // (b) Inactive concept type renders identically across unsaved candidate and persisted vwGraphConcepts concept, with NO Status='Active' filter
        const inactiveTypeID = '80000000-0000-4000-8000-000000000099';
        const { provider: inactiveProvider, runViewCalls } = makeSyncProvider({
            conceptTypes: [{ ID: inactiveTypeID, Name: 'LegacyStandard' }],
        });
        const unsavedRendered = await RenderCanonConceptRecordText(
            { Name: 'Archival Rule', ConceptType: 'legacystandard', ConceptTypeID: inactiveTypeID, Synonyms: ['Old Std'], Description: 'Archived.' },
            USER,
            inactiveProvider,
        );
        const persistedRendered = await RenderCanonConceptRecordText(
            { Name: 'Archival Rule', ConceptType: 'LegacyStandard', ConceptTypeID: inactiveTypeID, Synonyms: JSON.stringify(['Old Std']), Description: 'Archived.' },
            USER,
            inactiveProvider,
        );
        expect(unsavedRendered).toBe(persistedRendered);
        expect(unsavedRendered).toContain('Archival Rule (LegacyStandard)');
        const typeQueries = runViewCalls.filter((c) => c.EntityName === 'MJ: Graph Concept Types');
        expect(typeQueries.length).toBeGreaterThanOrEqual(2);
        for (const q of typeQueries) {
            expect(String(q.ExtraFilter ?? '')).not.toMatch(/Status|IsActive/i);
        }
    });
});
