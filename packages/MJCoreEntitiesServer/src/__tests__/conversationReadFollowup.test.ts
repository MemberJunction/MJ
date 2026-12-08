import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    EntityInfo,
    EntityPermissionInfo,
    GetServerSecurityPredicates,
    IMetadataProvider,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS,
    IsInheritingFolderAccess,
    IsInheritingFolderAccessInSQL,
    MJResourcePermissionEntity,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import {
    AnchoredConversationPostRunViewHook,
    AttachSupportComplianceAccessContext,
    BuildConversationReadableSqlPredicate,
    CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS,
    ConversationPostRunViewHook,
    ConversationPreRunViewHook,
    CountReadableAnchoredMatchesKeyset,
    GetAnchoredCountMaxKeysetPages,
    GetConversationAnchoredPreResolutionStats,
    GetPendingSplitAnchoredCount,
    GetResolvedSupportComplianceScope,
    GetSupportComplianceAccessContext,
    IsConversationNativeRlsBypassed,
    IsConversationSqlScopedExact,
    IsInternalConversationSecurityQuery,
    ResetAnchoredOverflowLogForTest,
    ResetConversationAnchoredPreResolutionStats,
    ResolveSupportComplianceReadScope,
    RunWithConversationReadSecurityCache,
    SetAnchoredCountMaxKeysetPages,
    SetAnchoredPrecomputeLimit,
    SUPPORT_COMPLIANCE_ROLE_NAME,
} from '../index';
import type { RLSEnforcementHealthReport } from '@memberjunction/generic-database-provider';
import { SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const USER_S_ID = '33333333-3333-4333-8333-333333333333';
const SYSTEM_USER_ID = '99999999-9999-4999-8999-999999999999';
const CONV_A1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CONV_A2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const CONV_SHARED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const FOLDER_SHARED_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
const ROLE_UI_ID = '10000000-0000-4000-8000-000000000001';
const ROLE_DEV_ID = '10000000-0000-4000-8000-000000000002';
const ROLE_INT_ID = '10000000-0000-4000-8000-000000000003';
const ROLE_SUP_ID = '9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02';

function makeEntity(name: string, schema: string, baseView: string, baseTable: string, id: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: schema,
        BaseView: baseView,
        BaseTable: baseTable,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
    });
}

function makeUser(
    id: string,
    name: string,
    roles: Array<{ id: string; name: string }>,
    type: 'User' | 'Owner' = 'User',
    provider: IMetadataProvider | null = null
): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '.')}@test.local`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r) => ({ UserID: id, RoleID: r.id, Role: r.name })),
    });
}

function makeProvider(options?: {
    PlatformKey?: 'sqlserver' | 'postgresql';
    GetEntityObject?: (entityName: string, user?: UserInfo) => Promise<Record<string, unknown>>;
}): IMetadataProvider {
    const entities = [
        makeEntity('MJ: Conversations', '__mj', 'vwConversations', 'Conversation', 'e0000000-0000-4000-8000-000000000001'),
        makeEntity('MJ: Conversation Details', '__mj', 'vwConversationDetails', 'ConversationDetail', 'e0000000-0000-4000-8000-000000000002'),
        makeEntity('MJ: Conversation Detail Attachments', '__mj', 'vwConversationDetailAttachments', 'ConversationDetailAttachment', 'e0000000-0000-4000-8000-000000000003'),
        makeEntity('MJ: Comments', '__mj', 'vwComments', 'Comment', 'e0000000-0000-4000-8000-000000000004'),
        makeEntity('MJ: Projects', '__mj', 'vwProjects', 'Project', 'e0000000-0000-4000-8000-000000000005'),
        makeEntity('MJ: Agent Channel Participants', '__mj', 'vwAgentChannelParticipants', 'AgentChannelParticipant', 'e0000000-0000-4000-8000-000000000006'),
    ];
    const provider = {
        ProviderType: 'Database',
        PlatformKey: options?.PlatformKey ?? 'sqlserver',
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        AuditLogTypes: [{ ID: 'audit-type-1', Name: 'Conversation Support Read' }],
        Roles: [
            { ID: ROLE_UI_ID, Name: 'UI' },
            { ID: ROLE_DEV_ID, Name: 'Developer' },
            { ID: ROLE_INT_ID, Name: 'Integration' },
            { ID: ROLE_SUP_ID, Name: SUPPORT_COMPLIANCE_ROLE_NAME },
        ],
        GetEntityObject: options?.GetEntityObject,
    } as unknown as IMetadataProvider;
    return provider;
}

describe('Wave 1 Follow-up (Items 1-3, 5, 6): SQL readable-set predicate, count_only/paging, Support audit, and role grants', () => {
    const userA = makeUser(USER_A_ID, 'Alice', [{ id: ROLE_UI_ID, name: 'UI' }]);
    const userB = makeUser(USER_B_ID, 'Bob', [{ id: ROLE_UI_ID, name: 'UI' }]);
    const userS = makeUser(USER_S_ID, 'Support', [{ id: ROLE_SUP_ID, name: SUPPORT_COMPLIANCE_ROLE_NAME }]);
    const sysUser = makeUser(SYSTEM_USER_ID, 'System', [{ id: ROLE_UI_ID, name: 'UI' }], 'Owner');

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER_ID);
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Permissions: [
                {
                    ResourceTypeID: CONVERSATIONS_RESOURCE_TYPE_ID,
                    ResourceRecordID: CONV_SHARED_ID,
                    Type: 'User',
                    UserID: USER_B_ID,
                    PermissionLevel: 'View',
                    Status: 'Approved',
                    StartSharingAt: null,
                    EndSharingAt: null,
                } as unknown as MJResourcePermissionEntity,
                {
                    ResourceTypeID: PROJECTS_RESOURCE_TYPE_ID,
                    ResourceRecordID: FOLDER_SHARED_ID,
                    Type: 'User',
                    UserID: USER_B_ID,
                    PermissionLevel: 'View',
                    Status: 'Approved',
                    StartSharingAt: null,
                    EndSharingAt: null,
                } as unknown as MJResourcePermissionEntity,
            ],
        } as unknown as ResourcePermissionEngine);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }),
        } as unknown as RunView);
    });

    it('Items 1-3: attaches exact SQL readable-set predicate across SQL Server and PostgreSQL for conversations, IS-A descendants, direct children, and detail grandchildren', async () => {
        const CHANNEL_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
        const OWNED_PROJECT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: RunViewParams) => {
                if (p.EntityName === 'MJ: Agent Channel Participants') {
                    return { Success: true, Results: [{ AgentChannelID: CHANNEL_ID }], RowCount: 1, TotalRowCount: 1 };
                }
                if (p.EntityName === 'MJ: Projects') {
                    return { Success: true, Results: [{ ID: OWNED_PROJECT_ID }], RowCount: 1, TotalRowCount: 1 };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }),
        } as unknown as RunView);

        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const provider = makeProvider({ PlatformKey: platform });
            const convPred = await BuildConversationReadableSqlPredicate(
                provider,
                userB,
                'MJ: Conversations',
                'family',
                { EntityName: 'MJ: Conversations', ResultType: 'simple' }
            );
            expect(convPred.IsExact).toBe(true);
            expect(convPred.SQL).toContain(USER_B_ID);
            expect(convPred.SQL).toContain(CONV_SHARED_ID);
            expect(convPred.SQL).toContain(FOLDER_SHARED_ID);
            expect(convPred.SQL).toContain(OWNED_PROJECT_ID);
            expect(convPred.SQL).toContain(CHANNEL_ID);
            expect(convPred.SQL).toContain(BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL);
            // Pre-resolved IN lists avoid inline subquery OR-branches so PG retains BitmapOr index scans
            expect(convPred.SQL).not.toContain('vwProjects');
            expect(convPred.SQL).not.toContain('vwAgentChannelParticipants');

            const detailPred = await BuildConversationReadableSqlPredicate(
                provider,
                userB,
                'MJ: Conversation Details',
                'direct-child',
                { EntityName: 'MJ: Conversation Details', ResultType: 'simple' }
            );
            expect(detailPred.IsExact).toBe(true);
            expect(detailPred.SQL).toContain(platform === 'postgresql' ? '"ConversationID" IN (SELECT _mj_c."ID"' : '[ConversationID] IN (SELECT _mj_c.[ID]');

            const attachPred = await BuildConversationReadableSqlPredicate(
                provider,
                userB,
                'MJ: Conversation Detail Attachments',
                'detail-child',
                { EntityName: 'MJ: Conversation Detail Attachments', ResultType: 'simple' }
            );
            expect(attachPred.IsExact).toBe(true);
            expect(attachPred.SQL).toContain(platform === 'postgresql' ? '"ConversationDetailID" IN (SELECT _mj_cd."ID"' : '[ConversationDetailID] IN (SELECT _mj_cd.[ID]');
        }
    });

    it('Item 1: preserves ResultType count_only (above UserViewMaxRows) when exact SQL predicate is attached, and still fails closed if PreRunView was bypassed', async () => {
        const provider = makeProvider({ PlatformKey: 'sqlserver' });
        const userAWithProvider = makeUser(USER_A_ID, 'Alice', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);
        const inputParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ResultType: 'count_only',
        };

        const scoped = await ConversationPreRunViewHook(inputParams, userAWithProvider, provider);
        expect(scoped.ResultType).toBe('count_only');
        expect(IsConversationSqlScopedExact(scoped)).toBe(true);
        expect(GetServerSecurityPredicates(scoped).length).toBe(1);

        // Simulated DB COUNT(*) returning 1,250 (well above typical UserViewMaxRows=1000)
        const dbCountResult: RunViewResult = {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 1250,
            UserViewObject: null,
            ExecutionTime: 2,
            ErrorMessage: '',
        };
        const afterConvHook = await ConversationPostRunViewHook(scoped, dbCountResult, userAWithProvider, provider);
        expect(afterConvHook.TotalRowCount).toBe(1250);
        const afterAnchoredHook = await AnchoredConversationPostRunViewHook(scoped, afterConvHook, userAWithProvider);
        expect(afterAnchoredHook.TotalRowCount).toBe(1250);

        // Defense-in-depth: if PreRunView was bypassed (no SQL-scoped exact marker), both hooks zero out TotalRowCount
        const unguardedConv = await ConversationPostRunViewHook(inputParams, dbCountResult, userAWithProvider, provider);
        expect(unguardedConv.TotalRowCount).toBe(0);
        const unguardedAnchored = await AnchoredConversationPostRunViewHook(inputParams, dbCountResult, userAWithProvider);
        expect(unguardedAnchored.TotalRowCount).toBe(0);
    });

    it('Item 2: preserves true paged TotalRowCount (e.g. 50 of 150) when SQL predicate is exact and PostRunView removes 0 rows, while still clamping if PostRunView removes a row', async () => {
        const provider = makeProvider({ PlatformKey: 'postgresql' });
        const pagedParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            MaxRows: 50,
            StartRow: 0,
            ResultType: 'simple',
        };
        const scoped = await ConversationPreRunViewHook(pagedParams, userA, provider);
        expect(IsConversationSqlScopedExact(scoped)).toBe(true);

        const ownPageRows = [
            {
                ID: CONV_A1_ID,
                UserID: USER_A_ID,
                ParentID: null,
                RootParentID: null,
                ProjectID: null,
                AdditionalData: null,
                AnchorType: null,
                LinkedEntityID: null,
                LinkedRecordID: null,
                AnchorKey: null,
                AnchorMetadata: null,
                TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                ExternalID: null,
            },
            {
                ID: CONV_A2_ID,
                UserID: USER_A_ID,
                ParentID: null,
                RootParentID: null,
                ProjectID: null,
                AdditionalData: null,
                AnchorType: null,
                LinkedEntityID: null,
                LinkedRecordID: null,
                AnchorKey: null,
                AnchorMetadata: null,
                TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                ExternalID: null,
            },
        ];
        const pagedRes: RunViewResult = {
            Success: true,
            Results: ownPageRows,
            RowCount: 2,
            TotalRowCount: 150,
            UserViewObject: null,
            ExecutionTime: 3,
            ErrorMessage: '',
        };
        const postExact = await ConversationPostRunViewHook(scoped, pagedRes, userA, provider);
        expect(postExact.RowCount).toBe(2);
        expect(postExact.TotalRowCount).toBe(150);

        // If an unauthorized row somehow slipped into Results (removedCount > 0), PostRunView drops it and clamps TotalRowCount
        const mixedRes: RunViewResult = {
            ...pagedRes,
            Results: [
                ownPageRows[0],
                { ...ownPageRows[1], UserID: USER_B_ID },
            ],
        };
        const postRemoved = await ConversationPostRunViewHook(scoped, mixedRes, userA, provider);
        expect(postRemoved.RowCount).toBe(1);
        expect(postRemoved.TotalRowCount).toBe(1);
    });

    it('Item 5: Support & Compliance access is never ambient or audited on count_only, requires explicit scope, rejects OR bypasses, and writes ONE batched audit row with stated reason', async () => {
        const auditSaved: Array<Record<string, unknown>> = [];
        const provider = makeProvider({
            PlatformKey: 'sqlserver',
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Audit Logs') {
                    const row: Record<string, unknown> = {
                        NewRecord: vi.fn(),
                        Save: vi.fn().mockImplementation(async () => {
                            auditSaved.push({ ...row });
                            return true;
                        }),
                    };
                    return row;
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        });

        const tsql = new SQLServerDialect();
        const pg = new PostgreSQLDialect();

        // Ambient list read, count_only, and OR 1=1 bypass MUST resolve to null scope
        expect(ResolveSupportComplianceReadScope({ EntityName: 'MJ: Conversations', ExtraFilter: '' }, tsql, 'family')).toBeNull();
        expect(ResolveSupportComplianceReadScope({ EntityName: 'MJ: Conversations', ExtraFilter: `ID = '${CONV_A1_ID}'`, ResultType: 'count_only' }, tsql, 'family')).toBeNull();
        expect(ResolveSupportComplianceReadScope({ EntityName: 'MJ: Conversations', ExtraFilter: `ID = '${CONV_A1_ID}' OR 1 = 1` }, tsql, 'family')).toBeNull();
        expect(ResolveSupportComplianceReadScope({ EntityName: 'MJ: Conversations', ExtraFilter: `"ID" = '${CONV_A1_ID}' OR 1 = 1` }, pg, 'family')).toBeNull();

        const otherRows = [
            {
                ID: CONV_A1_ID,
                UserID: USER_A_ID,
                ParentID: null,
                RootParentID: null,
                ProjectID: null,
                AdditionalData: null,
                AnchorType: null,
                LinkedEntityID: null,
                LinkedRecordID: null,
                AnchorKey: null,
                AnchorMetadata: null,
                TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                ExternalID: null,
            },
            {
                ID: CONV_A2_ID,
                UserID: USER_A_ID,
                ParentID: null,
                RootParentID: null,
                ProjectID: null,
                AdditionalData: null,
                AnchorType: null,
                LinkedEntityID: null,
                LinkedRecordID: null,
                AnchorKey: null,
                AnchorMetadata: null,
                TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                ExternalID: null,
            },
        ];

        // 1. Ambient unscoped RunView by Support & Compliance returns 0 other-user rows and writes 0 audit rows
        const ambientParams = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversations', ExtraFilter: '', ResultType: 'simple' },
            userS,
            provider
        );
        const ambientResult = await ConversationPostRunViewHook(
            ambientParams,
            { Success: true, Results: otherRows, RowCount: 2, TotalRowCount: 2, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
            userS,
            provider
        );
        expect(ambientResult.Results).toHaveLength(0);
        expect(auditSaved).toHaveLength(0);

        // 2. Explicitly scoped RunView with stated reason returns both rows and writes ONE batched audit row
        const scopedInput = AttachSupportComplianceAccessContext(
            { EntityName: 'MJ: Conversations', ExtraFilter: `UserID = '${USER_A_ID}'`, ResultType: 'simple' },
            { Reason: 'Compliance ticket #8841', OwnerUserID: USER_A_ID }
        );
        const scopedParams = await ConversationPreRunViewHook(scopedInput, userS, provider);
        expect(GetServerSecurityPredicates(scopedParams)[0]).toContain(USER_A_ID);

        const scopedResult = await ConversationPostRunViewHook(
            scopedParams,
            { Success: true, Results: otherRows, RowCount: 2, TotalRowCount: 2, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
            userS,
            provider
        );
        expect(scopedResult.Results).toHaveLength(2);
        expect(auditSaved).toHaveLength(1);
        const details = JSON.parse(String(auditSaved[0]['Details'])) as {
            reason: string;
            scopeType: string;
            conversationCount: number;
            conversationIds: string[];
        };
        expect(details.reason).toBe('Compliance ticket #8841');
        expect(details.scopeType).toBe('owner-user');
        expect(details.conversationCount).toBe(2);
        expect(details.conversationIds).toEqual([CONV_A1_ID, CONV_A2_ID]);

        // 4. Empty out-of-range page (StartRow: 999999) under Support & Compliance scope must NOT
        //    disclose TotalRowCount without writing an audit row.
        const emptySupportParams: RunViewParams = {
            EntityName: 'MJ: Conversations',
            ExtraFilter: `UserID = '${USER_A_ID}'`,
            StartRow: 999999,
            MaxRows: 1,
            ResultType: 'simple',
        };
        AttachSupportComplianceAccessContext(emptySupportParams, { Reason: 'Out-of-range page probe' });
        const emptyHooked = await ConversationPreRunViewHook(emptySupportParams, userS, provider);
        const emptyResult = await ConversationPostRunViewHook(
            emptyHooked,
            {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 42,
                UserViewObject: null,
                ExecutionTime: 1,
                ErrorMessage: '',
            },
            userS,
            provider
        );
        expect(emptyResult.TotalRowCount).toBe(0);
        expect(auditSaved).toHaveLength(1);
    });

    it('Item 6: confirms conversation-family role matrix for Developer-only, Integration-only, UI+Developer, Owner, and API-key/MCP/Slack/Teams principals', async () => {
        const metadataPath = resolve(__dirname, '../../../../metadata/entity-permissions/.conversation-family-permissions.json');
        const entries = JSON.parse(readFileSync(metadataPath, 'utf8')) as Array<{
            fields: {
                EntityID: string;
                RoleID: string;
                Type: 'Allow' | 'Deny';
                CanRead: boolean;
                CanCreate: boolean;
                CanUpdate: boolean;
                CanDelete: boolean;
            };
        }>;

        const roleIdFor = (ref: string): string => {
            if (ref.includes('Developer')) return ROLE_DEV_ID;
            if (ref.includes('Integration')) return ROLE_INT_ID;
            return ref;
        };

        const buildEntityWithShippedPerms = (entityName: string, entityId: string): EntityInfo => {
            const entity = makeEntity(entityName, '__mj', 'vwTest', 'Test', entityId);
            const shipped = entries
                .filter((e) => e.fields.EntityID === `@lookup:MJ: Entities.Name=${entityName}`)
                .map(
                    (e) =>
                        new EntityPermissionInfo({
                            EntityID: entityId,
                            RoleID: roleIdFor(e.fields.RoleID),
                            Type: e.fields.Type,
                            CanRead: e.fields.CanRead,
                            CanCreate: e.fields.CanCreate,
                            CanUpdate: e.fields.CanUpdate,
                            CanDelete: e.fields.CanDelete,
                        })
                );
            // Plus standard UI full CRUD grant
            shipped.push(
                new EntityPermissionInfo({
                    EntityID: entityId,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                })
            );
            Object.defineProperty(entity, 'Permissions', { value: shipped, configurable: true });
            return entity;
        };

        const convEntity = buildEntityWithShippedPerms('MJ: Conversations', 'e0000000-0000-4000-8000-000000000001');
        const detailEntity = buildEntityWithShippedPerms('MJ: Conversation Details', 'e0000000-0000-4000-8000-000000000002');

        const devOnly = makeUser('44444444-4444-4444-8444-444444444441', 'DevOnly', [{ id: ROLE_DEV_ID, name: 'Developer' }]);
        const intOnly = makeUser('44444444-4444-4444-8444-444444444442', 'IntOnly', [{ id: ROLE_INT_ID, name: 'Integration' }]);
        const uiAndDev = makeUser('44444444-4444-4444-8444-444444444443', 'HumanDev', [
            { id: ROLE_UI_ID, name: 'UI' },
            { id: ROLE_DEV_ID, name: 'Developer' },
        ]);
        const apiKeyUiPrincipal = makeUser('44444444-4444-4444-8444-444444444444', 'ApiKeyBotUI', [
            { id: ROLE_UI_ID, name: 'UI' },
            { id: ROLE_INT_ID, name: 'Integration' },
        ]);
        const supportCompliance = makeUser('44444444-4444-4444-8444-444444444445', 'ComplianceUser', [
            { id: ROLE_SUP_ID, name: 'Support & Compliance' },
        ]);

        for (const entity of [convEntity, detailEntity]) {
            // D5 behaviour change: Developer-only and Integration-only hold ZERO default grants on conversation family
            expect(entity.GetUserPermisions(devOnly)).toMatchObject({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false });
            expect(entity.GetUserPermisions(intOnly)).toMatchObject({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false });

            // Human developers holding UI+Developer and API-key/MCP/Slack/Teams users holding UI retain chat CRUD
            expect(entity.GetUserPermisions(uiAndDev)).toMatchObject({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true });
            expect(entity.GetUserPermisions(apiKeyUiPrincipal)).toMatchObject({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true });
            // Support & Compliance retains read-only permission (scoped + audited in conversation hooks)
            expect(entity.GetUserPermisions(supportCompliance)).toMatchObject({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false });
        }

        // System/Owner principals with Type='Owner' are treated as system users in conversation hooks
        const ownerPrincipal = makeUser('44444444-4444-4444-8444-444444444446', 'SystemOwner', [], 'Owner');
        const ownerParams: RunViewParams = { EntityName: 'MJ: Conversations', ResultType: 'count_only' };
        await ConversationPreRunViewHook(ownerParams, ownerPrincipal);
        expect(GetServerSecurityPredicates(ownerParams)).toHaveLength(0);
    });

    it('F1.1 + F1.3: narrows anchored candidate query to readable LinkedEntityIDs, skips when AnchorType IS NULL, and caches once per request+user', async () => {
        ResetConversationAnchoredPreResolutionStats();
        const readableEntId = 'e1000000-0000-4000-8000-000000000010';
        const unreadableEntId = 'e1000000-0000-4000-8000-000000000020';
        const provider = makeProvider('sqlserver');
        const readableEnt = makeEntity('ReadableEntity', '__mj', 'vwReadable', 'Readable', readableEntId);
        Object.defineProperty(readableEnt, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: readableEntId, RoleID: ROLE_UI_ID, Type: 'Allow', CanRead: true })],
            configurable: true,
        });
        const unreadableEnt = makeEntity('SecretEntity', '__mj', 'vwSecret', 'Secret', unreadableEntId);
        Object.defineProperty(unreadableEnt, 'Permissions', {
            value: [new EntityPermissionInfo({ EntityID: unreadableEntId, RoleID: ROLE_SUP_ID, Type: 'Allow', CanRead: true })],
            configurable: true,
        });
        provider.Entities.push(readableEnt, unreadableEnt);
        const userA = makeUser(USER_A_ID, 'UserA', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);

        const executedFilters: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: RunViewParams) => {
                if (p.EntityName === 'MJ: Conversations') {
                    executedFilters.push(String(p.ExtraFilter ?? ''));
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }),
        } as unknown as RunView);

        // 1. AnchorType IS NULL skips anchored pre-resolution completely (0 queries)
        await BuildConversationReadableSqlPredicate(provider, userA, 'MJ: Conversations', 'family', {
            EntityName: 'MJ: Conversations',
            ExtraFilter: "AnchorType IS NULL AND UserID = '" + USER_A_ID + "'",
            ResultType: 'simple',
        });
        expect(executedFilters).toHaveLength(0);

        // 2. Pinned unreadable LinkedEntityID skips anchored pre-resolution completely (0 queries)
        await BuildConversationReadableSqlPredicate(provider, userA, 'MJ: Conversations', 'family', {
            EntityName: 'MJ: Conversations',
            ExtraFilter: `LinkedEntityID = '${unreadableEntId}'`,
            ResultType: 'simple',
        });
        expect(executedFilters).toHaveLength(0);

        // 3. Request-scoped cache executes candidate query AT MOST ONCE across multiple RunViews for same user,
        //    and narrows LinkedEntityID IN (<readable entities>) excluding SecretEntity!
        await RunWithConversationReadSecurityCache(async () => {
            await BuildConversationReadableSqlPredicate(provider, userA, 'MJ: Conversations', 'family', {
                EntityName: 'MJ: Conversations',
                ResultType: 'simple',
            });
            await BuildConversationReadableSqlPredicate(provider, userA, 'MJ: Conversation Details', 'direct-child', {
                EntityName: 'MJ: Conversation Details',
                ResultType: 'simple',
            });
            await BuildConversationReadableSqlPredicate(provider, userA, 'MJ: Conversations', 'family', {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID = '${CONV_A1_ID}'`,
                ResultType: 'simple',
            });
        });

        expect(executedFilters).toHaveLength(1);
        expect(executedFilters[0]).toContain(readableEntId);
        expect(executedFilters[0]).not.toContain(unreadableEntId);
        const stats = GetConversationAnchoredPreResolutionStats();
        expect(stats.CandidateQueryCount).toBe(1);
        expect(stats.CacheHitCount).toBe(2);
        expect(stats.SkippedByFilterCount).toBe(2);
    });

    it('F1.2 + F1.4: on anchored overflow, logs once per process, splits count_only into exact non-anchored SQL + keyset anchored count, and keeps paged reads exact', async () => {
        ResetAnchoredOverflowLogForTest();
        ResetConversationAnchoredPreResolutionStats();
        SetAnchoredPrecomputeLimit(2);
        try {
            const readableEntId = 'e2000000-0000-4000-8000-000000000010';
            const provider = makeProvider('sqlserver');
            const readableEnt = new EntityInfo({
                ID: readableEntId,
                Name: 'ReadableTarget',
                SchemaName: '__mj',
                BaseView: 'vwReadableTarget',
                BaseTable: 'ReadableTarget',
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                AllowDeleteAPI: true,
                Fields: [
                    { ID: 'f-rt-id', EntityID: readableEntId, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                ],
                Permissions: [
                    { EntityID: readableEntId, RoleID: ROLE_UI_ID, Type: 'Allow', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
                ],
            });
            provider.Entities.push(readableEnt);
            const userB = makeUser(USER_B_ID, 'UserB', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);

            const anch1 = 'f1000000-0000-4000-8000-000000000001';
            const anch2 = 'f1000000-0000-4000-8000-000000000002';
            const anch3 = 'f1000000-0000-4000-8000-000000000003';
            const allAnchored = [
                { ID: anch1, LinkedEntityID: readableEntId, LinkedRecordID: 'rec-ok-1', AnchorType: 'Record' as const, AnchorKey: null, AnchorMetadata: null },
                { ID: anch2, LinkedEntityID: readableEntId, LinkedRecordID: 'rec-deny-2', AnchorType: 'Record' as const, AnchorKey: null, AnchorMetadata: null },
                { ID: anch3, LinkedEntityID: readableEntId, LinkedRecordID: 'rec-ok-3', AnchorType: 'Record' as const, AnchorKey: null, AnchorMetadata: null },
            ];

            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: RunViewParams) => {
                    if (p.EntityName === 'MJ: Agent Channel Participants' || p.EntityName === 'MJ: Projects') {
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
                    }
                    if (p.EntityName === 'ReadableTarget') {
                        const f = String(p.ExtraFilter ?? '');
                        const ok = f.includes('rec-ok-1') || f.includes('rec-ok-3');
                        return { Success: true, Results: ok ? [{ ID: 'ok' }] : [], RowCount: ok ? 1 : 0, TotalRowCount: ok ? 1 : 0 };
                    }
                    if (p.ResultType === 'count_only') {
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: allAnchored.length };
                    }
                    // Keyset paging simulation on allAnchored sorted by ID ASC
                    const afterVal = p.AfterKey?.KeyValuePairs?.[0]?.Value;
                    const remaining = afterVal ? allAnchored.filter((r) => r.ID > String(afterVal)) : allAnchored;
                    const page = p.MaxRows ? remaining.slice(0, p.MaxRows) : remaining;
                    return { Success: true, Results: page, RowCount: page.length, TotalRowCount: allAnchored.length };
                }),
            } as unknown as RunView);

            // 1. count_only on overflow keeps ResultType='count_only', attaches NonAnchoredSQL + PendingSplitAnchoredCount
            const countParams: RunViewParams = { EntityName: 'MJ: Conversations', ResultType: 'count_only' };
            const hookedCount = await ConversationPreRunViewHook(countParams, userB, provider);
            expect(hookedCount.ResultType).toBe('count_only');
            expect(IsConversationSqlScopedExact(hookedCount)).toBe(true);
            expect(GetPendingSplitAnchoredCount(hookedCount)?.MainQueryIsNonAnchoredOnly).toBe(true);

            // PostRunView adds exact keyset-paged anchored readable count (2 of 3) to SQL non-anchored count (7) -> 9
            const splitRes = await ConversationPostRunViewHook(
                hookedCount,
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 7, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
                userB,
                provider
            );
            expect(splitRes.TotalRowCount).toBe(9);

            // 2. Paged read on overflow gets exact SQL predicate with keyset-resolved readable IDs (anch1, anch3)
            const pagedParams: RunViewParams = { EntityName: 'MJ: Conversations', MaxRows: 5, StartRow: 0, ResultType: 'simple' };
            const hookedPaged = await ConversationPreRunViewHook(pagedParams, userB, provider);
            expect(IsConversationSqlScopedExact(hookedPaged)).toBe(true);
            const sqlPred = GetServerSecurityPredicates(hookedPaged)[0];
            expect(sqlPred).toContain(anch1);
            expect(sqlPred).toContain(anch3);
            expect(sqlPred).not.toContain(anch2);
            expect(GetConversationAnchoredPreResolutionStats().OverflowCount).toBe(2);
        } finally {
            SetAnchoredPrecomputeLimit(null);
        }
    });

    it('F2: folder-inheritance SQL predicate agrees with IsInheritingFolderAccess for every INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS entry and PostRunView drops near-miss strings', async () => {
        const provider = makeProvider('sqlserver');
        const userB = makeUser(USER_B_ID, 'UserB', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 })),
        } as unknown as RunView);

        const pred = await BuildConversationReadableSqlPredicate(provider, userB, 'MJ: Conversations', 'family', {
            EntityName: 'MJ: Conversations',
            ResultType: 'simple',
        });

        // Every canonical spelling appears in SQL predicate and agrees between JSON parser and SQL matcher
        for (const spelling of INHERIT_FOLDER_ACCESS_TRUE_SPELLINGS) {
            expect(pred.SQL.toLowerCase()).toContain(spelling.toLowerCase());
            const validJson = `{${spelling}}`;
            expect(IsInheritingFolderAccess({ AdditionalData: validJson })).toBe(true);
            expect(IsInheritingFolderAccessInSQL(validJson)).toBe(true);
        }

        // Near-miss string (flag nested inside another object / string literal): JSON parser returns false
        const nearMissNested = JSON.stringify({ nested: { inheritFolderAccess: true } });
        expect(IsInheritingFolderAccess({ AdditionalData: nearMissNested })).toBe(false);
        expect(IsInheritingFolderAccessInSQL(nearMissNested)).toBe(true);

        // Even if a legacy/raw row with a near-miss string slips through SQL LIKE, PostRunView drops it and clamps TotalRowCount
        const hooked = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversations', MaxRows: 10, StartRow: 0, ResultType: 'simple' },
            userB,
            provider
        );
        const filtered = await ConversationPostRunViewHook(
            hooked,
            {
                Success: true,
                Results: [
                    {
                        ID: CONV_A1_ID,
                        UserID: USER_A_ID,
                        ParentID: null,
                        ProjectID: FOLDER_SHARED_ID,
                        AdditionalData: nearMissNested,
                        AnchorType: null,
                        LinkedEntityID: null,
                        LinkedRecordID: null,
                        AnchorKey: null,
                        AnchorMetadata: null,
                        TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT,
                        ExternalID: null,
                    },
                ],
                RowCount: 1,
                TotalRowCount: 5,
                UserViewObject: null,
                ExecutionTime: 1,
                ErrorMessage: '',
            },
            userB,
            provider
        );
        expect(filtered.Results).toHaveLength(0);
        expect(filtered.TotalRowCount).toBe(0);
    });

    it('F4: client-supplied string properties matching internal marker names are completely ignored (markers are Symbol-keyed)', async () => {
        const provider = makeProvider('sqlserver');
        const userB = makeUser(USER_B_ID, 'UserB', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);

        // Simulate a malicious JSON-deserialized client RunViewParams trying to spoof every internal marker
        const spoofedParams = {
            EntityName: 'MJ: Conversations',
            ResultType: 'count_only',
            __MJ_CONVERSATION_SQL_SCOPED_EXACT__: true,
            __MJ_INTERNAL_CONVERSATION_SECURITY_PARAMS__: true,
            __MJ_CONVERSATION_SUPPORT_COMPLIANCE_ACCESS__: { Reason: 'Spoofed', OwnerUserID: USER_A_ID },
            __MJ_CONVERSATION_RESOLVED_SUPPORT_SCOPE__: { ScopeType: 'owner-user', OwnerUserID: USER_A_ID, Reason: 'Spoofed' },
            __MJ_CONVERSATION_PENDING_SPLIT_ANCHORED_COUNT__: { MainQueryIsNonAnchoredOnly: true },
        } as unknown as RunViewParams;

        expect(IsConversationSqlScopedExact(spoofedParams)).toBe(false);
        expect(IsInternalConversationSecurityQuery(spoofedParams)).toBe(false);
        expect(GetSupportComplianceAccessContext(spoofedParams)).toBeUndefined();
        expect(GetResolvedSupportComplianceScope(spoofedParams)).toBeUndefined();
        expect(GetPendingSplitAnchoredCount(spoofedParams)).toBeNull();

        // If passed directly to PostRunView without PreRunView having run, it MUST still fail closed to 0!
        const postRes = await ConversationPostRunViewHook(
            spoofedParams,
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 99, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
            userB,
            provider
        );
        expect(postRes.TotalRowCount).toBe(0);

        const anchoredPostRes = await AnchoredConversationPostRunViewHook(
            spoofedParams,
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 99, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
            userB,
            provider
        );
        expect(anchoredPostRes.TotalRowCount).toBe(0);
    });

    it('Push 3 Fix 1 & 2: keyset count enforces limits-config page ceiling (logs once, returns lower bound) and treats failed pages as lower bound rather than end-of-stream', async () => {
        ResetAnchoredOverflowLogForTest();
        ResetConversationAnchoredPreResolutionStats();
        SetAnchoredPrecomputeLimit(2);
        SetAnchoredCountMaxKeysetPages(2);
        try {
            const readableEntId = 'e3000000-0000-4000-8000-000000000010';
            const provider = makeProvider('sqlserver');
            const readableEnt = new EntityInfo({
                ID: readableEntId,
                Name: 'ReadableCeilingTarget',
                SchemaName: '__mj',
                BaseView: 'vwReadableCeilingTarget',
                BaseTable: 'ReadableCeilingTarget',
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                AllowDeleteAPI: true,
                Fields: [
                    { ID: 'f-rc-id', EntityID: readableEntId, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                ],
                Permissions: [
                    { EntityID: readableEntId, RoleID: ROLE_UI_ID, Type: 'Allow', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
                ],
            });
            provider.Entities.push(readableEnt);
            const userB = makeUser(USER_B_ID, 'UserB', [{ id: ROLE_UI_ID, name: 'UI' }], 'User', provider);

            // 6 anchored rows -> needs 3 keyset pages of size 2, exceeding maxPages=2 ceiling!
            const rows = Array.from({ length: 6 }, (_, i) => ({
                ID: `f2000000-0000-4000-8000-00000000000${i + 1}`,
                LinkedEntityID: readableEntId,
                LinkedRecordID: `rec-${i + 1}`,
                AnchorType: 'Record' as const,
                AnchorKey: null,
                AnchorMetadata: null,
            }));

            let pageCalls = 0;
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: RunViewParams) => {
                    if (p.EntityName === 'ReadableCeilingTarget') {
                        return { Success: true, Results: [{ ID: 'ok' }], RowCount: 1, TotalRowCount: 1 };
                    }
                    if (p.ResultType === 'count_only') {
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: rows.length };
                    }
                    pageCalls++;
                    const afterVal = p.AfterKey?.KeyValuePairs?.[0]?.Value;
                    const remaining = afterVal ? rows.filter((r) => r.ID > String(afterVal)) : rows;
                    const page = p.MaxRows ? remaining.slice(0, p.MaxRows) : remaining;
                    return { Success: true, Results: page, RowCount: page.length, TotalRowCount: rows.length };
                }),
            } as unknown as RunView);

            // 1. Page ceiling hit: stops at 2 pages (4 rows <= truth 6), flags IsLowerBound=true
            const ceilingRes = await CountReadableAnchoredMatchesKeyset(
                provider,
                userB,
                'MJ: Conversations',
                'family',
                { EntityName: 'MJ: Conversations', ResultType: 'count_only' },
                'AnchorType IS NOT NULL',
                async () => new Map()
            );
            expect(pageCalls).toBe(2);
            expect(ceilingRes).toEqual({ Count: 4, IsLowerBound: true, Reason: 'ceiling' });

            // Through ConversationPostRunViewHook, non-anchored SQL count (10) + anchored lower bound (4) = 14 with TotalRowCountIsLowerBound=true
            const hooked = await ConversationPreRunViewHook(
                { EntityName: 'MJ: Conversations', ResultType: 'count_only' },
                userB,
                provider
            );
            const postCeiling = await ConversationPostRunViewHook(
                hooked,
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 10, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
                userB,
                provider
            );
            expect(postCeiling.TotalRowCount).toBe(14);
            expect(postCeiling.TotalRowCountIsLowerBound).toBe(true);

            // 2. Failed second page: returns partial count so far (2) with IsLowerBound=true and Reason='page-error'
            let errPageCalls = 0;
            vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (p: RunViewParams) => {
                    if (p.EntityName === 'ReadableCeilingTarget') {
                        return { Success: true, Results: [{ ID: 'ok' }], RowCount: 1, TotalRowCount: 1 };
                    }
                    errPageCalls++;
                    if (errPageCalls === 2) {
                        return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: 'Simulated transient timeout' };
                    }
                    return { Success: true, Results: rows.slice(0, 2), RowCount: 2, TotalRowCount: rows.length };
                }),
            } as unknown as RunView);

            const errRes = await CountReadableAnchoredMatchesKeyset(
                provider,
                userB,
                'MJ: Conversations',
                'family',
                { EntityName: 'MJ: Conversations', ResultType: 'count_only' },
                'AnchorType IS NOT NULL',
                async () => new Map()
            );
            expect(errRes).toEqual({ Count: 2, IsLowerBound: true, Reason: 'page-error' });

            // Default ceiling comes from LimitsConfigResolver (25) when override is cleared
            SetAnchoredCountMaxKeysetPages(null);
            expect(GetAnchoredCountMaxKeysetPages()).toBe(25);
        } finally {
            SetAnchoredPrecomputeLimit(null);
            SetAnchoredCountMaxKeysetPages(null);
        }
    });

    it('Slice 4 Native RLS Bypass: skips legacy conversation pre-resolution while enforcing O(1) AnchorType=Field FLS with zero target DB queries and preserving Support audit & fail-closed guards', async () => {
        const EMPLOYEES_ENTITY_ID = 'e5000000-0000-4000-8000-000000000001';
        const employeesEntity = new EntityInfo({
            ID: EMPLOYEES_ENTITY_ID,
            Name: 'Employees',
            SchemaName: 'dbo',
            BaseTable: 'Employee',
            BaseView: 'vwEmployees',
            Fields: [
                { ID: 'ef1', EntityID: EMPLOYEES_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'ef2', EntityID: EMPLOYEES_ENTITY_ID, Name: 'Salary', Type: 'money', Sequence: 2 },
                { ID: 'ef3', EntityID: EMPLOYEES_ENTITY_ID, Name: 'Title', Type: 'nvarchar', Sequence: 3 },
            ],
            FieldPermissions: [
                { ID: 'fp1', EntityID: EMPLOYEES_ENTITY_ID, FieldName: 'Salary', RoleID: ROLE_UI_ID, CanRead: false, CanUpdate: false },
            ],
        });
        Object.defineProperty(employeesEntity, 'FieldLevelSecurityApplies', { value: true, configurable: true });
        vi.spyOn(employeesEntity, 'GetDeniedReadFields').mockReturnValue(new Set(['salary']));

        const healthyReport: RLSEnforcementHealthReport = {
            Status: 'healthy',
            Mode: 'sensitive',
            ActivePolicyCount: 15,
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

        const needingReconcile: string[] = [];
        const convEntity = makeEntity('MJ: Conversations', '__mj', 'vwConversations', 'Conversation', 'e0000000-0000-4000-8000-000000000001');
        Object.defineProperty(convEntity, 'RecordAccessModel', { value: 'RecordGrant', configurable: true });
        Object.defineProperty(convEntity, 'Permissions', {
            value: [
                new EntityPermissionInfo({
                    ID: 'ep-ui-conv',
                    EntityID: convEntity.ID,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS[0],
                }),
            ],
            configurable: true,
        });

        const detailEntity = makeEntity('MJ: Conversation Details', '__mj', 'vwConversationDetails', 'ConversationDetail', 'e0000000-0000-4000-8000-000000000002');
        Object.defineProperty(detailEntity, 'Permissions', {
            value: [
                new EntityPermissionInfo({
                    ID: 'ep-ui-det',
                    EntityID: detailEntity.ID,
                    RoleID: ROLE_UI_ID,
                    Type: 'Allow',
                    CanRead: true,
                    ReadRLSFilterID: CONVERSATION_SUBSUMED_READ_RLS_FILTER_IDS[1],
                }),
            ],
            configurable: true,
        });

        const allEntities = [convEntity, detailEntity, employeesEntity];
        const provider = {
            ProviderType: 'Database',
            PlatformKey: 'sqlserver',
            EnableRLSSessionStamping: true,
            RLSEnforcementRolloutConfig: { Mode: 'sensitive' },
            LastRLSEnforcementHealthReport: healthyReport,
            GetRLSEntitiesNeedingReconciliation: () => needingReconcile,
            Entities: allEntities,
            EntityByName: (name: string) => allEntities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => allEntities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
            AuditLogTypes: [{ ID: 'audit-type-1', Name: 'Conversation Support Read' }],
            Roles: [
                { ID: ROLE_UI_ID, Name: 'UI' },
                { ID: ROLE_SUP_ID, Name: SUPPORT_COMPLIANCE_ROLE_NAME },
            ],
        } as unknown as IMetadataProvider;

        const queriedEntities: string[] = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: RunViewParams) => {
                if (p.EntityName) {
                    queriedEntities.push(p.EntityName);
                }
                if (p.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: CONV_A1_ID,
                                LinkedEntityID: EMPLOYEES_ENTITY_ID,
                                AnchorType: 'Field',
                                AnchorKey: 'Salary',
                                AnchorMetadata: null,
                            },
                            {
                                ID: CONV_A2_ID,
                                LinkedEntityID: EMPLOYEES_ENTITY_ID,
                                AnchorType: 'Field',
                                AnchorKey: 'Title',
                                AnchorMetadata: null,
                            },
                        ],
                        RowCount: 2,
                        TotalRowCount: 2,
                    };
                }
                throw new Error(`Unexpected DB query to ${p.EntityName}`);
            }),
        } as unknown as RunView);

        // 1. PreRunView bypasses legacy SQL builder, sets NativeRlsBypassed, widens only FLS fields on narrow query
        const convPre = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversations', Fields: ['ID', 'Name'], ResultType: 'simple' },
            userB,
            provider
        );
        expect(IsConversationNativeRlsBypassed(convPre)).toBe(true);
        expect(IsConversationSqlScopedExact(convPre)).toBe(true);
        expect(GetServerSecurityPredicates(convPre)).toEqual(['1 = 1']);
        expect(convPre.Fields).toContain('AnchorType');
        expect(queriedEntities).toHaveLength(0);

        // 2. PostRunView chain keeps non-restricted row & strips synthetic columns while hiding Salary FLS row with ZERO target DB queries
        const rawConvRows = [
            {
                ID: CONV_A1_ID,
                Name: 'Hidden Salary Thread',
                AnchorType: 'Field',
                LinkedEntityID: EMPLOYEES_ENTITY_ID,
                AnchorKey: 'Salary',
                AnchorMetadata: null,
            },
            {
                ID: CONV_A2_ID,
                Name: 'Visible Title Thread',
                AnchorType: 'Field',
                LinkedEntityID: EMPLOYEES_ENTITY_ID,
                AnchorKey: 'Title',
                AnchorMetadata: null,
            },
        ];
        const afterConvPost = await ConversationPostRunViewHook(
            convPre,
            { Success: true, Results: rawConvRows, RowCount: 2, TotalRowCount: 2, UserViewObject: null, ExecutionTime: 1, ErrorMessage: '' },
            userB,
            provider
        );
        const afterAnchoredPost = await AnchoredConversationPostRunViewHook(convPre, afterConvPost, userB, provider);
        expect(queriedEntities).toHaveLength(0);
        expect(afterAnchoredPost.Results).toEqual([{ ID: CONV_A2_ID, Name: 'Visible Title Thread' }]);
        expect(afterAnchoredPost.TotalRowCount).toBe(1);

        // 3. Conversation Details FLS check queries ONLY MJ: Conversations (never Employees!) and preserves caller Fields
        const detPre = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversation Details', Fields: ['ID', 'Message'], ResultType: 'simple' },
            userB,
            provider
        );
        expect(IsConversationNativeRlsBypassed(detPre)).toBe(true);
        const afterDetConv = await ConversationPostRunViewHook(
            detPre,
            {
                Success: true,
                Results: [
                    { ID: 'd1', ConversationID: CONV_A1_ID, Message: 'Secret salary comment' },
                    { ID: 'd2', ConversationID: CONV_A2_ID, Message: 'Visible title comment' },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                UserViewObject: null,
                ExecutionTime: 1,
                ErrorMessage: '',
            },
            userB,
            provider
        );
        const afterDetAnchored = await AnchoredConversationPostRunViewHook(detPre, afterDetConv, userB, provider);
        expect(queriedEntities).toEqual(['MJ: Conversations']);
        expect(afterDetAnchored.Results).toEqual([{ ID: 'd2', Message: 'Visible title comment' }]);

        // 4. Support & Compliance never enters Native RLS bypass path
        const supPre = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversations', ExtraFilter: '', ResultType: 'simple' },
            userS,
            provider
        );
        expect(IsConversationNativeRlsBypassed(supPre)).toBe(false);

        // 5. Runtime drift between PreRunView and PostRunView fails closed (refuses bypass in PostRunView)
        const preBeforeDrift = await ConversationPreRunViewHook(
            { EntityName: 'MJ: Conversations', ResultType: 'count_only' },
            userB,
            provider
        );
        expect(IsConversationNativeRlsBypassed(preBeforeDrift)).toBe(true);
        needingReconcile.push('MJ: Conversations');
        // Now PostRunView falls back to legacy check and drops empty/unverified count_only=5 (since PreRunView was Native-only, not exact predicate)
        //Wait: since MarkConversationSqlScopedExact is true, empty array preserves count ONLY if not Support; on non-empty unowned row, legacy ACL drops it!
        const nonEmptyRes: RunViewResult = {
            Success: true,
            Results: [{ ID: CONV_A1_ID, UserID: USER_A_ID, ParentID: null, RootParentID: null, ProjectID: null, AdditionalData: null, AnchorType: null, LinkedEntityID: null, LinkedRecordID: null, AnchorKey: null, AnchorMetadata: null, TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.CHAT, ExternalID: null }],
            RowCount: 1,
            TotalRowCount: 1,
            UserViewObject: null,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const afterDriftConv = await ConversationPostRunViewHook(preBeforeDrift, nonEmptyRes, userB, provider);
        expect(afterDriftConv.Results).toHaveLength(0);
    });
});
