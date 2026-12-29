/**
 * @fileoverview Unit tests for Canon's single embedding configuration resolver (D64),
 * throttled administrator notification, isolated rejected-concept check,
 * semantic concept search provider fail-closed behavior, and static source check verifying
 * zero hardcoded embedding model names or vector dimensions in production code.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    CANON_SEARCH_SETTING_KEYS,
    DEFAULT_CANON_SEARCH_SETTINGS,
    type MJVectorDatabaseEntity,
    type MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import { ContentVectorInfrastructure } from '@memberjunction/content-autotagging';
import { NotificationEngine } from '@memberjunction/notifications';
import { UUIDSet } from '@memberjunction/global';
import type { VectorDBBase } from '@memberjunction/ai-vectordb';
import { WorkingRecord, WorkingRecordIdentity, type StageContext } from '@memberjunction/content-pipeline-base';
import {
    CANON_EMBEDDING_NOTIFICATION_TYPE_NAME,
    CANON_VECTOR_SETTING_KEYS,
    CanonEmbeddingConfigResolver,
    DEFAULT_CANON_VECTOR_SETTINGS,
    IsCanonEmbeddingConfigResolved,
    LoadRejectedConceptIDs,
    LookupRejectedConceptsByNameOrSynonym,
    NormalizeRejectedConceptLookupKey,
    NotifyAdminsCanonEmbeddingUnconfigured,
    ReadCanonVectorSettings,
    ResetCanonAdminNoticeThrottleForTests,
} from '../../graph/CanonEmbeddingConfig.js';
import { CanonSemanticConceptSearchProvider } from '../../graph/CanonSemanticConceptSearchProvider.js';
import { EntityGraphOverlayStore } from '../../stages/EntityGraphOverlayStore.js';
import { GRAPH_STAGE, GraphStage, type GraphStageExecutionSummary, type IGraphOverlayStore } from '../../stages/GraphStage.js';
import { ShouldRequireCanonEmbeddingConfig } from '../../stages/GraphStageVectorAdapter.js';

const USER = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000001', Name: 'Runner', Email: 'runner@test.mj' });
const ADMIN_1 = '10000000-0000-4000-8000-0000000000A1';
const ADMIN_2 = '10000000-0000-4000-8000-0000000000A2';
const ADMIN_ROLE = '10000000-0000-4000-8000-0000000000R1';
const PROMPT_ID = '20000000-0000-4000-8000-000000000001';
const MODEL_ID = '30000000-0000-4000-8000-000000000001';
const OTHER_MODEL_ID = '30000000-0000-4000-8000-000000000002';
const VECTOR_DB_ID = '40000000-0000-4000-8000-000000000001';
const VECTOR_INDEX_ID = '50000000-0000-4000-8000-000000000001';
const GRAPH_ID = '60000000-0000-4000-8000-000000000001';

function ok<T>(rows: T[]): RunViewResult<T> {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
}

function makeProvider(rowsByEntity: Record<string, unknown[]> = {}, failEntity?: string): IMetadataProvider {
    const entities = [{ ID: '70000000-0000-4000-8000-000000000001', Name: 'MJ: Graph Concepts' }];
    return {
        Entities: entities,
        Applications: [{ ID: '80000000-0000-4000-8000-000000000001', Name: 'Knowledge Hub' }],
        CurrentUser: USER,
        EntityByName: (name: string) => entities.find((e) => e.Name === name),
        RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
            if (failEntity && params.EntityName === failEntity) {
                return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'db down' };
            }
            return ok((rowsByEntity[params.EntityName] ?? []) as T[]);
        },
    } as Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser' | 'EntityByName'> as IMetadataProvider;
}

function setupAIEngineMocks(options: {
    prompt?: Partial<MJAIPromptEntityExtended> | null;
    promptModelIDs?: string[];
    hasCredentials?: boolean;
    vectorIndex?: Partial<MJVectorIndexEntity> | null;
    vectorDatabase?: Partial<MJVectorDatabaseEntity> | null;
    isReadOnlyDB?: boolean;
    settingOverrides?: Record<string, string>;
}): void {
    const prompt = options.prompt === null
        ? null
        : ({
              ID: PROMPT_ID,
              Name: DEFAULT_CANON_VECTOR_SETTINGS.EmbeddingPromptName,
              Status: 'Active',
              RequireSpecificModels: true,
              ...options.prompt,
          } as MJAIPromptEntityExtended);

    const promptModels = (options.promptModelIDs ?? [MODEL_ID]).map((modelID, idx) => ({
        ID: `pm-${idx}`,
        PromptID: PROMPT_ID,
        ModelID: modelID,
        Status: 'Active',
        Priority: 10 - idx,
    }));

    const vectorIndex = options.vectorIndex === null
        ? null
        : ({
              ID: VECTOR_INDEX_ID,
              Name: 'Canon Shared Index',
              EmbeddingModelID: MODEL_ID,
              VectorDatabaseID: VECTOR_DB_ID,
              Dimensions: 64,
              ProviderConfig: null,
              ...options.vectorIndex,
          } as MJVectorIndexEntity);

    const vectorDatabase = options.vectorDatabase === null
        ? null
        : ({
              ID: VECTOR_DB_ID,
              Name: 'Writable Vector DB',
              ClassKey: 'TestVectorDB',
              ...options.vectorDatabase,
          } as MJVectorDatabaseEntity);

    vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
        if (options.settingOverrides && key in options.settingOverrides) {
            return options.settingOverrides[key];
        }
        if (key === CANON_VECTOR_SETTING_KEYS.VectorIndexID) {
            return vectorIndex ? vectorIndex.ID : '';
        }
        return undefined;
    });

    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue(prompt ? [prompt] : []);
    vi.spyOn(AIEngine.Instance, 'PromptModelsByPromptID', 'get').mockReturnValue(
        new Map(prompt ? [[prompt.ID, promptModels as never]] : []),
    );
    vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
        { ID: MODEL_ID, Name: 'Configured Canon Embed Model' } as never,
        { ID: OTHER_MODEL_ID, Name: 'Other Embed Model' } as never,
    ]);
    vi.spyOn(AIEngine.Instance, 'VectorIndexes', 'get').mockReturnValue(vectorIndex ? [vectorIndex] : []);
    vi.spyOn(AIEngine.Instance, 'VectorDatabases', 'get').mockReturnValue(vectorDatabase ? [vectorDatabase] : []);
    vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);
    vi.spyOn(AIEngine.Instance, 'ConfigurationParams', 'get').mockReturnValue([]);
    vi.spyOn(AIEngine.Instance, 'GetProviderIndexName').mockReturnValue('canon-shared-index');

    vi.spyOn(AIEmbeddingRunner.prototype, 'PreviewModelSelection').mockReturnValue(
        (options.promptModelIDs ?? [MODEL_ID]).map((modelID) => ({
            ModelID: modelID,
            ModelName: 'Configured Canon Embed Model',
            DriverClass: 'ConfiguredEmbedDriver',
            HasCredentials: options.hasCredentials !== false,
        })),
    );

    vi.spyOn(ContentVectorInfrastructure.prototype, 'CreateVectorDB').mockResolvedValue({
        IsReadOnly: options.isReadOnlyDB === true,
    } as VectorDBBase);
}

describe('CanonEmbeddingConfigResolver & D64 Fail-Closed Behavior', () => {
    beforeEach(() => {
        ResetCanonAdminNoticeThrottleForTests();
        GraphStage.SetDefaultStore(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ResetCanonAdminNoticeThrottleForTests();
    });

    it('resolves cleanly when prompt, RequireSpecificModels, credentials, and writable matching index are configured', async () => {
        setupAIEngineMocks({});
        const res = await CanonEmbeddingConfigResolver.Resolve(USER, makeProvider());
        expect(IsCanonEmbeddingConfigResolved(res)).toBe(true);
        if (IsCanonEmbeddingConfigResolved(res)) {
            expect(res.ModelID).toBe(MODEL_ID);
            expect(res.Dimensions).toBe(64);
            expect(res.IndexName).toBe('canon-shared-index');
            expect(res.VectorDB.IsReadOnly).toBe(false);
        }
    });

    it('fails closed on missing prompt, non-strict prompt, missing model binding, missing credentials, missing index, model mismatch, and read-only DB', async () => {
        const provider = makeProvider();

        setupAIEngineMocks({ prompt: null });
        let res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('PROMPT_MISSING');

        vi.restoreAllMocks();
        setupAIEngineMocks({ prompt: { RequireSpecificModels: false } });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('PROMPT_NOT_STRICT');

        vi.restoreAllMocks();
        setupAIEngineMocks({ promptModelIDs: [] });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('NO_PROMPT_MODEL');

        vi.restoreAllMocks();
        setupAIEngineMocks({ hasCredentials: false });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('NO_CREDENTIALS');

        vi.restoreAllMocks();
        setupAIEngineMocks({ vectorIndex: null, settingOverrides: { [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: '' } });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('VECTOR_INDEX_UNCONFIGURED');

        vi.restoreAllMocks();
        setupAIEngineMocks({ vectorIndex: { EmbeddingModelID: OTHER_MODEL_ID } });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('VECTOR_INDEX_MODEL_MISMATCH');

        vi.restoreAllMocks();
        setupAIEngineMocks({ isReadOnlyDB: true });
        res = await CanonEmbeddingConfigResolver.Resolve(USER, provider);
        expect(res.Ok).toBe(false);
        if (!IsCanonEmbeddingConfigResolved(res)) expect(res.Code).toBe('VECTOR_DB_READ_ONLY');
    });

    it('stops GraphStage immediately with Outcome.Fatal, sends throttled admin notice, writes 0 rows, and makes 0 LLM calls when unconfigured', async () => {
        setupAIEngineMocks({ hasCredentials: false });
        const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            deliveryChannels: { inApp: true, email: true, sms: false },
        });
        vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);

        const provider = makeProvider({
            'MJ: Roles': [{ ID: ADMIN_ROLE }],
            'MJ: User Roles': [{ UserID: ADMIN_1 }, { UserID: ADMIN_2 }],
            'MJ: Users': [
                { ID: ADMIN_1, IsActive: true },
                { ID: ADMIN_2, IsActive: false },
            ],
            'MJ: User Notifications': [],
        });

        let extractorCalled = false;
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/doc', 'ITEM-1'));
        record.Propose('Title', 'Policy Doc');
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'chunk-1', 'CHUNK-1'));
        chunk.Propose('Text', 'Grace period is 60 days.');
        record.AddChild(chunk);

        const ctx: StageContext = {
            ContextUser: USER,
            Provider: provider,
            Configuration: {
                GraphOverlay: { Enabled: true, GraphID: GRAPH_ID },
                GraphOverlayStore: new EntityGraphOverlayStore(),
                ModelExtractor: {
                    CanResolveModel: async () => {
                        extractorCalled = true;
                        return { Resolved: true };
                    },
                    ExtractSection: async () => {
                        extractorCalled = true;
                        return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                    },
                },
            },
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
            Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
            ResolveAccess: async () => null,
        };

        const outcome1 = await new GraphStage().Run(record, ctx);
        expect(outcome1.Status).toBe('Failed');
        expect(extractorCalled).toBe(false);
        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        expect(summary?.UnavailableReason).toContain('credentials');
        expect(summary?.PersistedConceptCount).toBe(0);
        expect(summary?.ModelCallCount).toBe(0);

        // Only active Admin 1 notified; inactive Admin 2 skipped.
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(sendSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: ADMIN_1,
                typeNameOrId: CANON_EMBEDDING_NOTIFICATION_TYPE_NAME,
                resourceRecordId: GRAPH_ID,
            }),
            USER,
        );

        // Second item in the same batch is throttled -> still 1 admin notice total!
        const outcome2 = await new GraphStage().Run(record, ctx);
        expect(outcome2.Status).toBe('Failed');
        expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('NotifyAdminsCanonEmbeddingUnconfigured falls back to contextUser when no active Administrator exists and never throws on notification errors', async () => {
        setupAIEngineMocks({ prompt: null });
        const failure = await CanonEmbeddingConfigResolver.Resolve(USER, makeProvider());
        expect(IsCanonEmbeddingConfigResolved(failure)).toBe(false);
        if (IsCanonEmbeddingConfigResolved(failure)) return;

        vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
        const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockRejectedValue(new Error('smtp offline'));

        const res = await NotifyAdminsCanonEmbeddingUnconfigured({
            Failure: failure,
            GraphID: GRAPH_ID,
            ContextUser: USER,
            Provider: makeProvider({ 'MJ: Roles': [] }),
        });
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ userId: USER.ID }), USER);
        expect(res.NotifiedUserIDs).toEqual([]);
    });

    it('CanonSemanticConceptSearchProvider fails closed and notifies admins when unconfigured (D64, zero fallback)', async () => {
        setupAIEngineMocks({ vectorIndex: null, settingOverrides: { [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: '' } });
        vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
        const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            deliveryChannels: { inApp: true, email: false, sms: false },
        });

        const searchProvider = new CanonSemanticConceptSearchProvider();
        const result = await searchProvider.SearchConcepts({
            QueryText: 'grace period',
            GraphIDs: [GRAPH_ID],
            TopK: 10,
            MinScore: 0.35,
            ContextUser: USER,
            Provider: makeProvider({ 'MJ: Roles': [] }),
        });

        expect(result.Ok).toBe(false);
        expect(result.Hits).toEqual([]);
        expect(result.UnavailableReason).toContain(CANON_VECTOR_SETTING_KEYS.VectorIndexID);
        expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    it('CanonSemanticConceptSearchProvider excludes Rejected concepts via LoadRejectedConceptIDs (D68)', async () => {
        const visibleID = '90000000-0000-4000-8000-000000000010';
        const rejectedID = '90000000-0000-4000-8000-000000000011';
        setupAIEngineMocks({});
        vi.spyOn(ContentVectorInfrastructure.prototype, 'CreateVectorDB').mockResolvedValue({
            IsReadOnly: false,
            MetadataFilteredQuery: async () => ({
                success: true,
                message: '',
                data: {
                    matches: [
                        { id: 'v1', score: 0.92, metadata: { RecordID: `ID|${visibleID}`, GraphID: GRAPH_ID } },
                        { id: 'v2', score: 0.95, metadata: { RecordID: `ID|${rejectedID}`, GraphID: GRAPH_ID } },
                    ],
                },
            }),
        } as unknown as VectorDBBase);
        vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
            Success: true,
            Vectors: [[1, 0, 0, 0]],
            PromptRunID: null,
            TokensUsed: 3,
            Cost: 0.0001,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
        });

        const provider = makeProvider({
            'MJ: Entity Documents': [{ ID: 'doc-1', Name: 'Canon Graph Concepts', EntityID: 'ent-1', Entity: 'MJ: Graph Concepts', Status: 'Active', TemplateID: 'tpl-1', Configuration: null }],
            'MJ: Graph Concepts': [{ ID: rejectedID }],
        });

        const searchProvider = new CanonSemanticConceptSearchProvider();
        const result = await searchProvider.SearchConcepts({
            QueryText: 'grace period',
            GraphIDs: [GRAPH_ID],
            TopK: 10,
            MinScore: 0.35,
            ContextUser: USER,
            Provider: provider,
        });

        expect(result.Ok).toBe(true);
        expect(result.Hits.map((h) => h.ConceptID)).toEqual([visibleID]);
    });

    it('LoadRejectedConceptIDs requires RunView (throws without fallback), queries authoritative DB, handles tab/newline Name & whitespace-padded Synonyms on SQL Server & PostgreSQL, and NEVER treats Deprecated as rejected (D68 / Findings 123, 127, 167, 171, 178)', async () => {
        const rejectedConceptID = '90000000-0000-4000-8000-000000000001';
        const deprecatedConceptID = '90000000-0000-4000-8000-000000000002';
        const activeConceptID = '90000000-0000-4000-8000-000000000004';
        const dbRejectedID = '90000000-0000-4000-8000-000000000005';
        const tabPaddedRejectedID = '90000000-0000-4000-8000-000000000006';
        const runViewCalls: RunViewParams[] = [];
        const dbProvider = {
            ...makeProvider({}),
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return ok([{ ID: dbRejectedID }] as unknown as T[]);
                }
                return ok([] as T[]);
            },
        } as IMetadataProvider;

        // 1. Finding 167: When provider supports RunView, MUST query MJ: Graph Concepts as authoritative DB source of truth
        const authoritativeSet = await LoadRejectedConceptIDs(
            GRAPH_ID,
            [dbRejectedID, rejectedConceptID, deprecatedConceptID, activeConceptID],
            dbProvider,
            USER,
        );
        expect(runViewCalls).toHaveLength(1);
        expect(runViewCalls[0].EntityName).toBe('MJ: Graph Concepts');
        expect(String(runViewCalls[0].ExtraFilter)).toContain("Status='Rejected'");
        expect(authoritativeSet.Has(dbRejectedID)).toBe(true);
        expect(authoritativeSet.Has(rejectedConceptID)).toBe(false);
        expect(authoritativeSet.Has(deprecatedConceptID)).toBe(false);
        expect(authoritativeSet.Has(activeConceptID)).toBe(false);

        // 2. Finding 178: Provider WITHOUT RunView MUST THROW unconditionally (zero silent empty fallback!)
        const inMemoryProvider = {
            Entities: [],
            Applications: [],
            CurrentUser: USER,
        } as unknown as IMetadataProvider;
        await expect(LoadRejectedConceptIDs(GRAPH_ID, [rejectedConceptID], inMemoryProvider, USER)).rejects.toThrow(/RunView/i);
        await expect(LoadRejectedConceptIDs(GRAPH_ID, [], inMemoryProvider, USER)).rejects.toThrow(/RunView/i);

        // 3. D68(a) + Finding 171: LookupRejectedConceptsByNameOrSynonym trims spaces/tabs/CR/LF on Name
        //    AND matches whitespace-padded Synonyms on BOTH SQL Server and PostgreSQL while rejecting partial substrings in JS
        const ssCalls: RunViewParams[] = [];
        const ssSynProvider = {
            ...makeProvider({}),
            PlatformKey: 'sqlserver',
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                ssCalls.push(params);
                return ok([
                    {
                        ID: rejectedConceptID,
                        Name: 'Banned Penalty Rule',
                        Synonyms: JSON.stringify(['  Late Fee Ban \t\n ', '\t100%_off [vip]\r\n']),
                        Status: 'Rejected',
                    },
                    {
                        ID: tabPaddedRejectedID,
                        Name: '\t\n  Old Policy \r\n',
                        Synonyms: null,
                        Status: 'Rejected',
                    },
                    // Substring false positive that SQL LIKE pre-filter matches — JS exact trim+lowercase check MUST exclude it!
                    {
                        ID: activeConceptID,
                        Name: 'Unrelated Rejected',
                        Synonyms: JSON.stringify(['Late Fee Ban Extended', 'Nested "late fee ban" Text']),
                        Status: 'Rejected',
                    },
                ] as unknown as T[]);
            },
        } as IMetadataProvider;
        const bySynonym = await LookupRejectedConceptsByNameOrSynonym(
            GRAPH_ID,
            ['LATE FEE BAN', '100%_off [vip]', 'Old Policy'],
            ssSynProvider,
            USER,
        );
        expect(bySynonym.map((m) => m.ConceptID)).toEqual([rejectedConceptID, tabPaddedRejectedID]);
        expect(ssCalls).toHaveLength(1);
        expect(ssCalls[0].MaxRows).toBeUndefined();
        expect(ssCalls[0].IgnoreMaxRows).not.toBe(true);
        const ssFilter = String(ssCalls[0].ExtraFilter);
        expect(ssFilter).toContain(
            "LOWER(TRIM(CHAR(9) + CHAR(10) + CHAR(13) + ' ' FROM [Name])) IN ('late fee ban', '100%_off [vip]', 'old policy')",
        );
        expect(ssFilter).toContain(`LOWER([Synonyms]) LIKE '%late fee ban%'`);
        expect(ssFilter).toContain(`LOWER([Synonyms]) LIKE '%100[%][_]off [[]vip]%'`);
        expect(ssFilter).not.toContain(`LIKE '%"late fee ban"%'`);

        // Finding 188: NormalizeRejectedConceptLookupKey trims ONLY leading/trailing ASCII whitespace and preserves internal tabs/newlines
        expect(NormalizeRejectedConceptLookupKey(' \t\r\nFoo\tBar\nBaz \t\r\n')).toBe('foo\tbar\nbaz');
        expect(NormalizeRejectedConceptLookupKey('Foo\tBar')).not.toBe(NormalizeRejectedConceptLookupKey('Foo Bar'));

        const pgCalls: RunViewParams[] = [];
        const pgSynProvider = {
            ...makeProvider({}),
            PlatformKey: 'postgresql',
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                pgCalls.push(params);
                return ok([
                    {
                        ID: rejectedConceptID,
                        Name: '\t\r\n  Banned Penalty Rule \t',
                        Synonyms: JSON.stringify(['  a\\b 50%_off \t\n ']),
                        Status: 'Rejected',
                    },
                    // Partial substring false positive MUST be excluded in JS on PostgreSQL too
                    {
                        ID: activeConceptID,
                        Name: 'Banned Penalty Rule Extended',
                        Synonyms: JSON.stringify(['a\\b 50%_off extra']),
                        Status: 'Rejected',
                    },
                ] as unknown as T[]);
            },
        } as IMetadataProvider;
        const byPgName = await LookupRejectedConceptsByNameOrSynonym(GRAPH_ID, ['banned penalty rule', 'a\\b 50%_off'], pgSynProvider, USER);
        expect(byPgName.map((m) => m.ConceptID)).toEqual([rejectedConceptID]);
        expect(pgCalls).toHaveLength(1);
        expect(pgCalls[0].MaxRows).toBeUndefined();
        expect(pgCalls[0].IgnoreMaxRows).not.toBe(true);
        const pgFilter = String(pgCalls[0].ExtraFilter);
        expect(pgFilter).toContain(`LOWER(BTRIM("Name", E' \\t\\r\\n')) IN ('banned penalty rule', 'a\\b 50%_off')`);
        expect(pgFilter).toContain(`LOWER("Synonyms") LIKE '%banned penalty rule%'`);
        expect(pgFilter).toContain(`LOWER("Synonyms") LIKE '%a\\\\\\\\b 50\\%\\_off%'`);
        expect(pgFilter).not.toContain(`LIKE '%"banned penalty rule"%'`);

        // 3b. Finding 178 & 180: invalid/non-UUID IDs and missing RunView THROW explicitly (NEVER silently return empty!)
        await expect(LoadRejectedConceptIDs('not-a-uuid', [rejectedConceptID], dbProvider, USER)).rejects.toThrow(/invalid GraphID/i);
        await expect(LoadRejectedConceptIDs('', [rejectedConceptID], dbProvider, USER)).rejects.toThrow(/invalid GraphID/i);
        await expect(LoadRejectedConceptIDs(GRAPH_ID, ['CONCEPT-NON-UUID'], dbProvider, USER)).rejects.toThrow(/invalid concept ID/i);
        await expect(LookupRejectedConceptsByNameOrSynonym('not-a-uuid', ['Late Fee Ban'], ssSynProvider, USER)).rejects.toThrow(/invalid GraphID/i);
        await expect(LookupRejectedConceptsByNameOrSynonym(GRAPH_ID, ['Late Fee Ban'], inMemoryProvider, USER)).rejects.toThrow(/RunView/i);
        await expect(LookupRejectedConceptsByNameOrSynonym(GRAPH_ID, [], inMemoryProvider, USER)).rejects.toThrow(/RunView/i);

        // 4. Finding 127: unused CoverageAmbiguousWeight is removed; canon.search.* single source of truth remains intact
        expect('CoverageAmbiguousWeight' in CANON_VECTOR_SETTING_KEYS).toBe(false);
        expect('CoverageAmbiguousWeight' in DEFAULT_CANON_VECTOR_SETTINGS).toBe(false);
        expect(CANON_VECTOR_SETTING_KEYS.SearchTopK).toBe(CANON_SEARCH_SETTING_KEYS.TopK);
        expect(CANON_VECTOR_SETTING_KEYS.SearchMinScore).toBe(CANON_SEARCH_SETTING_KEYS.MinScore);
        expect(CANON_VECTOR_SETTING_KEYS.SearchAmbiguousWeight).toBe(CANON_SEARCH_SETTING_KEYS.AmbiguousWeight);
        expect(DEFAULT_CANON_VECTOR_SETTINGS.SearchTopK).toBe(DEFAULT_CANON_SEARCH_SETTINGS.TopK);
        expect(DEFAULT_CANON_VECTOR_SETTINGS.SearchMinScore).toBe(DEFAULT_CANON_SEARCH_SETTINGS.MinScore);
        expect(DEFAULT_CANON_VECTOR_SETTINGS.SearchAmbiguousWeight).toBe(DEFAULT_CANON_SEARCH_SETTINGS.AmbiguousWeight);
    });

    it('GraphStage returns Outcome.Retry without persisting Fatal when RunView fails reading ContentSource.Configuration (Finding 183)', async () => {
        const fatalSpy = vi.fn(async () => {});
        const store: IGraphOverlayStore = {
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            SaveGraphItemFatal: fatalSpy,
            UpsertConcept: async () => 'c1',
            UpsertEdges: async () => 0,
        };
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/retry-src', 'ITEM-RETRY-1'));
        record.SetExtension('Pipeline', 'contentSourceID', '90000000-0000-4000-8000-000000000099');

        const ctx: StageContext = {
            ContextUser: USER,
            Provider: makeProvider({}, 'MJ: Content Sources'),
            Configuration: {
                GraphOverlay: { Enabled: true, GraphID: GRAPH_ID },
                GraphOverlayStore: store,
            },
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
            Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
            ResolveAccess: async () => null,
        };

        const outcome = await new GraphStage().Run(record, ctx);
        expect(outcome.Status).toBe('Retry');
        expect(outcome.Message).toMatch(/failed to read ContentSource/i);
        expect(fatalSpy).not.toHaveBeenCalled();
    });

    it('surfaces failed RunView reads in loadVectorIndex and does not fall back to contextUser when admin role lookup fails (finding 130)', async () => {
        setupAIEngineMocks({
            vectorIndex: null,
            settingOverrides: { [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: VECTOR_INDEX_ID },
        });
        await expect(
            CanonEmbeddingConfigResolver.Resolve(USER, makeProvider({}, 'MJ: Vector Indexes')),
        ).rejects.toThrow(/failed to read MJ: Vector Indexes/);

        vi.restoreAllMocks();
        setupAIEngineMocks({ prompt: null });
        const failure = await CanonEmbeddingConfigResolver.Resolve(USER, makeProvider());
        expect(IsCanonEmbeddingConfigResolved(failure)).toBe(false);
        if (IsCanonEmbeddingConfigResolved(failure)) return;

        vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
        const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            deliveryChannels: { inApp: true, email: false, sms: false },
        });
        const res = await NotifyAdminsCanonEmbeddingUnconfigured({
            Failure: failure,
            GraphID: GRAPH_ID,
            ContextUser: USER,
            Provider: makeProvider({}, 'MJ: Roles'),
        });
        expect(sendSpy).not.toHaveBeenCalled();
        expect(res.NotifiedUserIDs).toEqual([]);
    });

    it('ReadCanonVectorSettings rethrows DB errors instead of swallowing them and reads dedicated canon.search.* settings independently from prompt settings (finding 147)', async () => {
        vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockRejectedValueOnce(new Error('app settings db offline'));
        await expect(ReadCanonVectorSettings(USER, makeProvider())).rejects.toThrow(/app settings db offline/);

        vi.restoreAllMocks();
        vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
            if (key === CANON_VECTOR_SETTING_KEYS.PromptConceptTopK) return '25';
            if (key === CANON_VECTOR_SETTING_KEYS.PromptConceptMinScore) return '0.65';
            if (key === CANON_VECTOR_SETTING_KEYS.SearchTopK) return '7';
            if (key === CANON_VECTOR_SETTING_KEYS.SearchMinScore) return '0.42';
            if (key === CANON_VECTOR_SETTING_KEYS.SearchAmbiguousWeight) return '0.3';
            return undefined;
        });

        const settings = await ReadCanonVectorSettings(USER, makeProvider());
        expect(settings.PromptConceptTopK).toBe(25);
        expect(settings.PromptConceptMinScore).toBeCloseTo(0.65, 6);
        expect(settings.SearchTopK).toBe(7);
        expect(settings.SearchMinScore).toBeCloseTo(0.42, 6);
        expect(settings.SearchAmbiguousWeight).toBeCloseTo(0.3, 6);
    });

    it('ShouldRequireCanonEmbeddingConfig enforces D64 even on custom IGraphOverlayStore unless CanonVectorAdapter is explicitly injected (finding 147)', () => {
        const customStore: IGraphOverlayStore = {
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            UpsertConcept: async () => 'c1',
            UpsertEdges: async () => 0,
        };
        const baseCtx: StageContext = {
            ContextUser: USER,
            Provider: makeProvider(),
            Configuration: {},
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
            Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
            ResolveAccess: async () => null,
        };
        expect(ShouldRequireCanonEmbeddingConfig(customStore, baseCtx)).toBe(true);
        expect(ShouldRequireCanonEmbeddingConfig(customStore, { ...baseCtx, IsTest: true })).toBe(false);
        expect(
            ShouldRequireCanonEmbeddingConfig(customStore, {
                ...baseCtx,
                Configuration: {
                    CanonVectorAdapter: {
                        FetchChunkVectors: async () => new Map(),
                        QueryConceptCandidates: async () => [],
                        SyncConceptVector: async () => [],
                    },
                },
            }),
        ).toBe(false);
    });
});

describe('Static Source Check: Zero Hardcoded Embedding Models or Dimensions in Production Code (D64)', () => {
    function collectTsFiles(dir: string): string[] {
        const out: string[] = [];
        for (const entry of readdirSync(dir)) {
            const full = join(dir, entry);
            const st = statSync(full);
            if (st.isDirectory()) {
                if (entry === '__tests__' || entry === 'evaluation') {
                    continue;
                }
                out.push(...collectTsFiles(full));
            } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
                out.push(full);
            }
        }
        return out;
    }

    function stripComments(source: string): string {
        return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    }

    it('contains zero hardcoded embedding model names or vector dimensions in packages/ContentPipeline/engine/src', () => {
        const engineSrcDir = resolve(__dirname, '../..');
        const files = collectTsFiles(engineSrcDir);
        expect(files.length).toBeGreaterThan(5);

        const forbiddenPatterns: Array<{ Label: string; Regex: RegExp }> = [
            { Label: 'gemini-embedding model name', Regex: /gemini-embedding/i },
            { Label: 'gte-small model name', Regex: /gte-small/i },
            { Label: 'text-embedding model name', Regex: /text-embedding/i },
            { Label: 'hardcoded 3072 dimension', Regex: /\b3072\b/ },
            { Label: 'hardcoded 384 dimension', Regex: /\b384\b/ },
        ];

        const violations: string[] = [];
        for (const file of files) {
            const raw = readFileSync(file, 'utf8');
            const codeOnly = stripComments(raw);
            for (const { Label, Regex } of forbiddenPatterns) {
                if (Regex.test(codeOnly)) {
                    violations.push(`${file}: ${Label}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
