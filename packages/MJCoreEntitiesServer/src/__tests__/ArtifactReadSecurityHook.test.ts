import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ClearAllDataHooks,
    EntityInfo,
    EntityPermissionInfo,
    GetServerSecurityPredicates,
    IsPostRunViewProtectedEntity,
    Metadata,
    PostRunViewHook,
    RegisterDataHook,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
    GenericDatabaseProvider,
    UserCache,
    type RLSEnforcementHealthReport,
} from '@memberjunction/generic-database-provider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES,
} from '../custom/AnchoredConversationReadSecurityHook';
import {
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS,
    ARTIFACT_POST_RUN_VIEW_PROTECTED_ENTITIES,
    ArtifactPermissionPostRunViewHook,
    ArtifactPermissionPreRunViewHook,
    ArtifactPostRunViewHook,
    ArtifactPreRunViewHook,
    ArtifactVersionAttributePostRunViewHook,
    ArtifactVersionAttributePreRunViewHook,
    ArtifactVersionPostRunViewHook,
    ArtifactVersionPreRunViewHook,
    CollectionArtifactPostRunViewHook,
    CollectionArtifactPreRunViewHook,
    CollectionPermissionPostRunViewHook,
    CollectionPermissionPreRunViewHook,
    CollectionPostRunViewHook,
    CollectionPreRunViewHook,
    EnsureAnchoredConversationReadHookRegistered,
} from '../index';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const REGULAR_USER_ID = '11111111-1111-4111-8111-111111111111';

function makeUser(id: string, email: string): UserInfo {
    const user = new UserInfo(null, { ID: id, Email: email, Name: email, IsActive: true });
    Object.defineProperty(user, 'UserRoles', { value: [{ Role: 'UI' }], configurable: true });
    return user;
}

class MockProtectedQueryProvider extends GenericDatabaseProvider {
    private readonly entitiesList: EntityInfo[];
    public ExecuteSQLCalls: string[] = [];
    public FullRowsToReturn: Array<Record<string, string | number | boolean | null>> = [];

    constructor(entitiesList: EntityInfo[]) {
        super();
        this.entitiesList = entitiesList;
    }

    public override get Entities(): EntityInfo[] {
        return this.entitiesList;
    }

    public override EntityByName(entityName: string): EntityInfo | undefined {
        return this.entitiesList.find((e) => e.Name === entityName);
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        return this.entitiesList.find((e) => e.ID === entityID);
    }

    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return 'sqlserver';
    }

    public override QuoteIdentifier(identifier: string): string {
        return `[${identifier}]`;
    }

    public override QuoteSchemaAndView(schema: string, viewName: string): string {
        return `[${schema}].[${viewName}]`;
    }

    public override async ExecuteSQL<T = Record<string, string | number | boolean | null>>(
        sql: string,
    ): Promise<T[]> {
        this.ExecuteSQLCalls.push(sql);
        return this.FullRowsToReturn as unknown as T[];
    }

    protected override async ExecuteSQLBatch<T = Record<string, string | number | boolean | null>>(
        queries: Array<{ sql: string; key: string }>,
    ): Promise<Record<string, T[]>> {
        const result: Record<string, T[]> = {};
        for (const q of queries) {
            this.ExecuteSQLCalls.push(q.sql);
            result[q.key] = (
                q.key === 'count' ? [{ TotalRowCount: this.FullRowsToReturn.length }] : this.FullRowsToReturn
            ) as unknown as T[];
        }
        return result;
    }

    protected override async getBatchedServerCacheStatus(): Promise<
        Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number }>
    > {
        const out = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number }>();
        out.set(0, { success: true, maxUpdatedAt: '2026-11-15T12:00:00.000Z', rowCount: 5 });
        return out;
    }
}

function makeEntityInfo(id: string, name: string, baseView: string, trackChanges: boolean): EntityInfo {
    const info = new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: baseView,
        AllowAllRowsAPI: true,
        TrackRecordChanges: trackChanges,
        Fields: [
            { ID: `${id}-f1`, EntityID: id, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: `${id}-f2`, EntityID: id, Name: 'ArtifactID', Type: 'uniqueidentifier', Sequence: 2 },
            { ID: `${id}-f3`, EntityID: id, Name: 'Content', Type: 'nvarchar', Sequence: 3 },
            { ID: `${id}-f4`, EntityID: id, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', Sequence: 4 },
        ],
    });
    vi.spyOn(info, 'GetUserPermisions').mockReturnValue({
        CanRead: true,
        CanCreate: true,
        CanUpdate: true,
        CanDelete: true,
    });
    return info;
}

describe('P0-P3-1 Artifact & Anchored Conversation PostRunView Protection', () => {
    const sysUser = makeUser(SYSTEM_USER_ID, 'system@example.com');
    const regularUser = makeUser(REGULAR_USER_ID, 'user@example.com');

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && UUIDsEqual(u.ID, SYSTEM_USER_ID)),
        );
    });

    afterEach(() => {
        ClearAllDataHooks();
        EnsureAnchoredConversationReadHookRegistered();
        vi.restoreAllMocks();
    });

    it('registers all 9 artifact/collection entities and 4 anchored conversation entities at module load', () => {
        expect(ARTIFACT_POST_RUN_VIEW_PROTECTED_ENTITIES).toHaveLength(9);
        for (const entityName of ARTIFACT_POST_RUN_VIEW_PROTECTED_ENTITIES) {
            expect(IsPostRunViewProtectedEntity(entityName)).toBe(true);
        }

        expect(ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES).toEqual([
            'MJ: Conversations',
            'MJ: Comments',
            'MJ: Field Suggestions',
            'MJ: Conversation Details',
        ]);
        for (const entityName of ANCHORED_CONVERSATION_POST_RUN_VIEW_PROTECTED_ENTITIES) {
            expect(IsPostRunViewProtectedEntity(entityName)).toBe(true);
        }
    });

    it('fails closed on Aggregates against PostRunView-protected entities in InternalRunView and RunViewsWithCacheCheck', async () => {
        const provider = new MockProtectedQueryProvider([
            makeEntityInfo('e-av', 'MJ: Artifact Versions', 'vwArtifactVersions', true),
            makeEntityInfo('e-conv', 'MJ: Conversations', 'vwConversations', true),
        ]);
        const mdSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const internalRes = await provider.InternalRunView(
            {
                EntityName: 'MJ: Artifact Versions',
                Aggregates: [{ expression: 'MAX([Content])' }],
                ResultType: 'simple',
            },
            regularUser,
        );
        expect(internalRes.Success).toBe(false);
        expect(internalRes.ErrorMessage).toMatch(/aggregate/i);
        expect(internalRes.ErrorMessage).toMatch(/PostRunView-protected/i);
        expect(provider.ExecuteSQLCalls).toHaveLength(0);

        const cacheCheckRes = await provider.RunViewsWithCacheCheck(
            [
                {
                    params: {
                        EntityName: 'MJ: Conversations',
                        Aggregates: [{ expression: 'MAX([Content])' }],
                        ResultType: 'simple',
                    },
                },
            ],
            regularUser,
        );
        expect(cacheCheckRes.success).toBe(true);
        expect(cacheCheckRes.results).toHaveLength(1);
        expect(cacheCheckRes.results[0]?.status).toBe('error');
        expect(cacheCheckRes.results[0]?.errorMessage).toMatch(/aggregate/i);
        expect(provider.ExecuteSQLCalls).toHaveLength(0);

        mdSpy.mockRestore();
    });

    it('bypasses differential SQL in RunViewsWithCacheCheck for PostRunView-protected entities and applies PostRunView hooks', async () => {
        ClearAllDataHooks();
        const allowedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const deniedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

        const provider = new MockProtectedQueryProvider([
            makeEntityInfo('e-av', 'MJ: Artifact Versions', 'vwArtifactVersions', true),
        ]);
        provider.FullRowsToReturn = [
            { ID: allowedId, ArtifactID: '11111111-1111-4111-8111-111111111111', Content: 'allowed' },
            { ID: deniedId, ArtifactID: '22222222-2222-4222-8222-222222222222', Content: 'secret' },
        ];
        const mdSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const hook: PostRunViewHook = async (
            _params: RunViewParams,
            results: RunViewResult,
        ): Promise<RunViewResult> => {
            const kept = (results.Results as Array<{ ID?: string }>).filter((r) => r.ID === allowedId);
            return {
                ...results,
                Results: kept,
                RowCount: kept.length,
                TotalRowCount: kept.length,
            };
        };
        RegisterDataHook('PostRunView', hook);

        const res = await provider.RunViewsWithCacheCheck<{ ID: string; Content: string }>(
            [
                {
                    params: {
                        EntityName: 'MJ: Artifact Versions',
                        ResultType: 'simple',
                    },
                    cacheStatus: {
                        maxUpdatedAt: '2026-11-14T00:00:00.000Z',
                        rowCount: 1,
                    },
                },
            ],
            regularUser,
        );

        mdSpy.mockRestore();

        expect(res.success).toBe(true);
        expect(res.results).toHaveLength(1);
        const item = res.results[0];
        expect(item?.status).toBe('stale');
        expect(item?.differentialData).toBeUndefined();
        expect(item?.results).toHaveLength(1);
        expect(item?.results?.[0]?.ID).toBe(allowedId);
        expect(item?.rowCount).toBe(1);
        // Must have queried the base view directly rather than differential RecordChanges SQL
        expect(provider.ExecuteSQLCalls.some((sql) => sql.includes('vwArtifactVersions'))).toBe(true);
        expect(provider.ExecuteSQLCalls.some((sql) => sql.includes('RecordChanges'))).toBe(false);
    });

    it('Slice 4 Native RLS Bypass: gates all 7 Artifact & Collection read hooks on RecordGrant + delegate safety + RoleFilter allow-list and fails closed when unmigrated or called directly', async () => {
        const ROLE_UI_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
        const uiUser = new UserInfo(null, {
            ID: REGULAR_USER_ID,
            Email: 'ui@example.com',
            Name: 'ui@example.com',
            IsActive: true,
            UserRoles: [{ UserID: REGULAR_USER_ID, RoleID: ROLE_UI_ID, Role: 'UI' }],
        });

        const buildRlsEntity = (
            id: string,
            name: string,
            baseView: string,
            filterId: string,
            recordAccessModel: EntityInfo['RecordAccessModel']
        ): EntityInfo => {
            const info = makeEntityInfo(id, name, baseView, true);
            Object.defineProperty(info, 'RecordAccessModel', { value: recordAccessModel, configurable: true });
            Object.defineProperty(info, 'Permissions', {
                value: [
                    new EntityPermissionInfo({
                        ID: `${id}-perm`,
                        EntityID: id,
                        RoleID: ROLE_UI_ID,
                        Type: 'Allow',
                        CanRead: true,
                        ReadRLSFilterID: filterId,
                    }),
                ],
                configurable: true,
            });
            return info;
        };

        const notetakerEntity = makeEntityInfo('e-ns', 'MJ: Notetaker Sessions', 'vwNotetakerSessions', true);
        Object.defineProperty(notetakerEntity, 'RecordAccessModel', { value: 'RecordGrant', configurable: true });

        const unmigratedDealEntity = makeEntityInfo('e-deal', 'Legacy Deals', 'vwDeals', false);
        Object.defineProperty(unmigratedDealEntity, 'RecordAccessModel', { value: 'Catalog', configurable: true });

        const hookMatrix = [
            {
                id: 'e-art',
                name: 'MJ: Artifacts',
                baseView: 'vwArtifacts',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACTS,
                model: 'RecordGrant' as const,
                pre: ArtifactPreRunViewHook,
                post: ArtifactPostRunViewHook,
                sampleRow: { ID: 'a1', Name: 'Art' },
            },
            {
                id: 'e-ver',
                name: 'MJ: Artifact Versions',
                baseView: 'vwArtifactVersions',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_VERSIONS,
                model: 'Catalog' as const,
                pre: ArtifactVersionPreRunViewHook,
                post: ArtifactVersionPostRunViewHook,
                sampleRow: { ID: 'v1', ArtifactID: 'a1' },
            },
            {
                id: 'e-va',
                name: 'MJ: Artifact Version Attributes',
                baseView: 'vwArtifactVersionAttributes',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_VERSION_ATTRIBUTES,
                model: 'Catalog' as const,
                pre: ArtifactVersionAttributePreRunViewHook,
                post: ArtifactVersionAttributePostRunViewHook,
                sampleRow: { ID: 'va1', ArtifactVersionID: 'v1' },
            },
            {
                id: 'e-ap',
                name: 'MJ: Artifact Permissions',
                baseView: 'vwArtifactPermissions',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_PERMISSIONS,
                model: 'Catalog' as const,
                pre: ArtifactPermissionPreRunViewHook,
                post: ArtifactPermissionPostRunViewHook,
                sampleRow: { ID: 'ap1', ArtifactID: 'a1' },
            },
            {
                id: 'e-col',
                name: 'MJ: Collections',
                baseView: 'vwCollections',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.COLLECTIONS,
                model: 'RecordGrant' as const,
                pre: CollectionPreRunViewHook,
                post: CollectionPostRunViewHook,
                sampleRow: { ID: 'c1', Name: 'Col' },
            },
            {
                id: 'e-cp',
                name: 'MJ: Collection Permissions',
                baseView: 'vwCollectionPermissions',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.COLLECTION_PERMISSIONS,
                model: 'Catalog' as const,
                pre: CollectionPermissionPreRunViewHook,
                post: CollectionPermissionPostRunViewHook,
                sampleRow: { ID: 'cp1', CollectionID: 'c1' },
            },
            {
                id: 'e-ca',
                name: 'MJ: Collection Artifacts',
                baseView: 'vwCollectionArtifacts',
                filterId: ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.COLLECTION_ARTIFACTS,
                model: 'Catalog' as const,
                pre: CollectionArtifactPreRunViewHook,
                post: CollectionArtifactPostRunViewHook,
                sampleRow: { ID: 'ca1', CollectionID: 'c1', ArtifactVersionID: 'v1' },
            },
        ];

        const entityList = [
            ...hookMatrix.map((m) => buildRlsEntity(m.id, m.name, m.baseView, m.filterId, m.model)),
            notetakerEntity,
            unmigratedDealEntity,
        ];
        const provider = new MockProtectedQueryProvider(entityList);
        Object.defineProperty(provider, 'ProviderType', { value: 'Database', configurable: true });
        provider.EnableRLSSessionStamping = true;
        provider.RLSEnforcementRolloutConfig = { Mode: 'all' };
        const healthyReport: RLSEnforcementHealthReport = {
            Status: 'healthy',
            Mode: 'all',
            ActivePolicyCount: 10,
            MissingEntities: [],
            UnexpectedPolicyTables: [],
            DriftedEntities: [],
            LoginName: 'mj_app_svc',
            LoginExempt: false,
            UnstampedProbeRan: true,
            UnstampedProbePassed: true,
            UnstampedProbeStatus: 'passed',
            Errors: [],
            Warnings: [],
        };
        Object.defineProperty(provider, 'LastRLSEnforcementHealthReport', { value: healthyReport, configurable: true });

        const delegateKeysSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'GetRegisteredDelegateEntityKeys')
            .mockReturnValue(['mj: notetaker sessions']);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistrationsByRootClass').mockReturnValue([]);
        const resolvePermSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions');
        const resolvePermBatchSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch');
        const resolveColSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions');
        const resolveColBatchSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissionsBatch');
        const buildColSetSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'TryBuildReadableCollectionIdSet')
            .mockResolvedValue(new Set());

        for (const item of hookMatrix) {
            const preParams = await item.pre(
                { EntityName: item.name, Fields: ['ID'], ResultType: 'simple' },
                uiUser,
                provider
            );
            expect(GetServerSecurityPredicates(preParams)).toEqual(['1 = 1']);
            expect(preParams.Fields).toEqual(['ID']);

            const postRes = await item.post(
                preParams,
                {
                    Success: true,
                    Results: [item.sampleRow],
                    RowCount: 1,
                    TotalRowCount: 42,
                    UserViewObject: null,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                },
                uiUser,
                provider
            );
            expect(postRes.Results).toEqual([item.sampleRow]);
            expect(postRes.TotalRowCount).toBe(42);
        }
        expect(resolvePermSpy).not.toHaveBeenCalled();
        expect(resolvePermBatchSpy).not.toHaveBeenCalled();
        expect(resolveColSpy).not.toHaveBeenCalled();
        expect(resolveColBatchSpy).not.toHaveBeenCalled();
        expect(buildColSetSpy).not.toHaveBeenCalled();

        // Direct PostRunView call WITHOUT PreRunView MUST fail closed and invoke legacy ACL resolution!
        resolvePermBatchSpy.mockImplementation(async (_p, ids) =>
            new Map(
                ids.map((id) => [
                    id,
                    {
                        ArtifactID: id,
                        CanRead: false,
                        CanEdit: false,
                        CanDelete: false,
                        CanShare: false,
                        Source: 'Owner',
                        Reason: 'Denied',
                    },
                ])
            )
        );
        const unguardedPost = await ArtifactPostRunViewHook(
            { EntityName: 'MJ: Artifacts', ResultType: 'simple' },
            {
                Success: true,
                Results: [{ ID: '00000000-0000-4000-8000-000000000099', Name: 'Art' }],
                RowCount: 1,
                TotalRowCount: 1,
                UserViewObject: null,
                ExecutionTime: 1,
                ErrorMessage: '',
            },
            uiUser,
            provider
        );
        expect(resolvePermBatchSpy).toHaveBeenCalledTimes(1);
        expect(unguardedPost.Results).toHaveLength(0);

        // Unmigrated custom delegate refuses Native RLS bypass on ArtifactPreRunViewHook and falls back to SQL predicate builder
        delegateKeysSpy.mockReturnValue(['mj: notetaker sessions', 'legacy deals']);
        const fallbackParams = await ArtifactPreRunViewHook(
            { EntityName: 'MJ: Artifacts', ResultType: 'simple' },
            uiUser,
            provider
        );
        expect(buildColSetSpy).toHaveBeenCalled();
        expect(GetServerSecurityPredicates(fallbackParams)[0]).not.toBe('1 = 1');
    });
});
