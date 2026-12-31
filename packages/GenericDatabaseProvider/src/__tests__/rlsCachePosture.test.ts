import { describe, it, expect } from 'vitest';
import { EntityInfo, Metadata, RowLevelSecurityFilterInfo, UserInfo } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { BuildRLSViewGraph } from '../rlsViewGraph';
import { ComputeRLSCachePosture } from '../rlsCachePosture';

const ROLE_SYSTEM = '11111111-1111-4111-8111-111111111111';
const ROLE_UI = '22222222-2222-4222-8222-222222222222';
const ROLE_DEV = '33333333-3333-4333-8333-333333333333';
const FILTER_OWN_USER = '44444444-4444-4444-8444-444444444444';
const FILTER_SHARED_STATUS = '55555555-5555-4555-8555-555555555555';
const FILTER_CASCADE_REF = '66666666-6666-4666-8666-666666666666';
const FILTER_VOLATILE_NOW = '77777777-7777-4777-8777-777777777777';

function makeUser(id: string, email: string, roleIds: string[], type: 'Owner' | 'User' = 'User'): UserInfo {
    return new UserInfo(Metadata.Provider, {
        ID: id,
        Email: email,
        Name: email,
        Type: type,
        UserRoles: roleIds.map(rid => ({ UserID: id, RoleID: rid, Role: rid })),
    });
}

function makeEntity(opts: {
    id: string;
    name: string;
    baseTable: string;
    baseView: string;
    permissions: Array<{
        roleId: string;
        canRead: boolean;
        filterId?: string;
        filterText?: string;
        platformVariants?: string | null;
        type?: 'Allow' | 'Deny';
    }>;
}): EntityInfo {
    const ent = new EntityInfo({
        ID: opts.id,
        Name: opts.name,
        SchemaName: '__mj',
        BaseTable: opts.baseTable,
        BaseView: opts.baseView,
        EntityPermissions: opts.permissions.map((p, idx) => ({
            ID: `${opts.id}-p${idx}`,
            EntityID: opts.id,
            RoleID: p.roleId,
            CanRead: p.canRead,
            Type: p.type ?? 'Allow',
            ReadRLSFilterID: p.filterId ?? null,
        })),
    });
    // Attach ReadRLSFilter info objects directly for pure unit tests
    for (let i = 0; i < opts.permissions.length; i++) {
        const p = opts.permissions[i];
        if (p.filterId && p.filterText) {
            const ep = ent.Permissions[i];
            const filterInfo = new RowLevelSecurityFilterInfo({
                ID: p.filterId,
                Name: `Filter-${p.filterId}`,
                FilterText: p.filterText,
                PlatformVariants: p.platformVariants ?? null,
            });
            Object.defineProperty(ep, 'ReadRLSFilterObject', {
                value: filterInfo,
                configurable: true,
            });
        }
    }
    return ent;
}

describe('ComputeRLSCachePosture', () => {
    const sqlDialect = new SQLServerDialect();
    const pgDialect = new PostgreSQLDialect();

    const publicEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000001',
        name: 'MJ: Public Items',
        baseTable: 'PublicItem',
        baseView: 'vwPublicItems',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            { roleId: ROLE_UI, canRead: true },
            { roleId: ROLE_DEV, canRead: true },
        ],
    });

    const artifactEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000002',
        name: 'MJ: Conversation Artifacts',
        baseTable: 'ConversationArtifact',
        baseView: 'vwConversationArtifacts',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            { roleId: ROLE_UI, canRead: true, filterId: FILTER_OWN_USER, filterText: "UserID = '{{UserID}}'" },
            // ROLE_DEV intentionally has NO read grant on ConversationArtifact
        ],
    });

    const versionEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000003',
        name: 'MJ: Conversation Artifact Versions',
        baseTable: 'ConversationArtifactVersion',
        baseView: 'vwConversationArtifactVersions',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            { roleId: ROLE_UI, canRead: true },
            { roleId: ROLE_DEV, canRead: true },
        ],
    });

    const sharedFilterEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000004',
        name: 'MJ: Shared Filtered Items',
        baseTable: 'SharedFilteredItem',
        baseView: 'vwSharedFilteredItems',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            { roleId: ROLE_UI, canRead: true, filterId: FILTER_SHARED_STATUS, filterText: "Status = 'Published'" },
        ],
    });

    const cascadeParentEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000005',
        name: 'MJ: Cascade Parent',
        baseTable: 'CascadeParent',
        baseView: 'vwCascadeParents',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            {
                roleId: ROLE_UI,
                canRead: true,
                filterId: FILTER_CASCADE_REF,
                filterText: 'ArtifactID IN (SELECT ID FROM __mj.ConversationArtifact)',
            },
        ],
    });

    const volatileEntity = makeEntity({
        id: 'E0000000-0000-4000-8000-000000000006',
        name: 'MJ: Volatile Items',
        baseTable: 'VolatileItem',
        baseView: 'vwVolatileItems',
        permissions: [
            { roleId: ROLE_SYSTEM, canRead: true },
            { roleId: ROLE_UI, canRead: true, filterId: FILTER_VOLATILE_NOW, filterText: 'ExpiresAt > NOW()' },
        ],
    });

    const entities = [publicEntity, artifactEntity, versionEntity, sharedFilterEntity, cascadeParentEntity, volatileEntity];
    const verifiedAll = new Set(entities.map(e => e.Name));

    const sqlGraph = BuildRLSViewGraph(
        {
            Platform: 'sqlserver',
            CatalogStamp: 'stamp-v1',
            Edges: [
                { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'V', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'U' },
                { SrcSchema: '__mj', SrcObject: 'vwConversationArtifacts', SrcType: 'V', RefSchema: '__mj', RefObject: 'ConversationArtifact', RefType: 'U' },
                { SrcSchema: '__mj', SrcObject: 'vwConversationArtifactVersions', SrcType: 'V', RefSchema: '__mj', RefObject: 'ConversationArtifactVersion', RefType: 'U' },
                { SrcSchema: '__mj', SrcObject: 'vwConversationArtifactVersions', SrcType: 'V', RefSchema: '__mj', RefObject: 'ConversationArtifact', RefType: 'U' },
                { SrcSchema: '__mj', SrcObject: 'vwSharedFilteredItems', SrcType: 'V', RefSchema: '__mj', RefObject: 'SharedFilteredItem', RefType: 'U' },
                { SrcSchema: '__mj', SrcObject: 'vwVolatileItems', SrcType: 'V', RefSchema: '__mj', RefObject: 'VolatileItem', RefType: 'U' },
            ],
            Policies: [
                { TableSchema: '__mj', TableName: 'ConversationArtifact', PolicyName: 'sp_rls_ConversationArtifact', IsMJPolicy: true },
                { TableSchema: '__mj', TableName: 'SharedFilteredItem', PolicyName: 'sp_rls_SharedFilteredItem', IsMJPolicy: true },
                { TableSchema: '__mj', TableName: 'VolatileItem', PolicyName: 'sp_rls_VolatileItem', IsMJPolicy: true },
            ],
            Annotations: [],
        },
        entities
    );

    const sysUser = makeUser('AAAA0000-0000-4000-8000-000000000001', 'sys@test.local', [ROLE_SYSTEM]);
    const devUser = makeUser('AAAA0000-0000-4000-8000-000000000002', 'dev@test.local', [ROLE_DEV]);
    const uiAlice = makeUser('AAAA0000-0000-4000-8000-000000000003', 'alice@test.local', [ROLE_UI]);
    const uiBob = makeUser('AAAA0000-0000-4000-8000-000000000004', 'bob@test.local', [ROLE_UI]);

    it('P0-1: separates no-read-grant user from exempt user on joined protected table (vwConversationArtifactVersions)', () => {
        const sql = 'SELECT ID FROM __mj.vwConversationArtifactVersions';
        const sysPosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: sql,
            IsCallerNarrowed: false,
        });
        const devPosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: devUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: sql,
            IsCallerNarrowed: false,
        });

        expect(sysPosture.Kind).toBe('exempt-everywhere');
        expect(devPosture.Kind).toBe('filtered');
        expect(devPosture.PostureKey).toContain('(1=0)');
        expect(sysPosture.PostureKey).not.toBe(devPosture.PostureKey);
    });

    it('gives distinct explicit keys for nothing-protected vs exempt-everywhere and includes CatalogStamp', () => {
        const pubPosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwPublicItems',
            IsCallerNarrowed: false,
        });
        const exemptPosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwConversationArtifacts',
            IsCallerNarrowed: false,
        });

        expect(pubPosture.Kind).toBe('nothing-protected');
        expect(exemptPosture.Kind).toBe('exempt-everywhere');
        expect(pubPosture.PostureKey).toBe('nothing-protected|stamp:stamp-v1');
        expect(exemptPosture.PostureKey).toBe('exempt-everywhere|stamp:stamp-v1');
        expect(pubPosture.PostureKey).not.toBe(exemptPosture.PostureKey);
    });

    it('shares posture key for two users with identical non-user-specific filters and splits on own-value filters', () => {
        const sharedA = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwSharedFilteredItems',
            IsCallerNarrowed: false,
        });
        const sharedB = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiBob,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwSharedFilteredItems',
            IsCallerNarrowed: false,
        });
        expect(sharedA.Kind).toBe('filtered');
        expect(sharedA.PostureKey).toBe(sharedB.PostureKey);

        const ownA = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwConversationArtifacts',
            IsCallerNarrowed: false,
        });
        const ownB = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiBob,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwConversationArtifacts',
            IsCallerNarrowed: false,
        });
        expect(ownA.Kind).toBe('filtered');
        expect(ownB.Kind).toBe('filtered');
        expect(ownA.PostureKey).not.toBe(ownB.PostureKey);
    });

    it('P0-2: falls back to per-user when a protected entity is unverified or marked drifted', () => {
        const unverified = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: new Set(), // empty: unverified
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwConversationArtifacts',
            IsCallerNarrowed: false,
        });
        expect(unverified.Kind).toBe('per-user');
        expect(unverified.PerUserReason).toBe('unverified-or-drifted-policy');

        const drifted = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(['MJ: Conversation Artifacts']),
            RenderedSQL: 'SELECT ID FROM __mj.vwConversationArtifacts',
            IsCallerNarrowed: false,
        });
        expect(drifted.Kind).toBe('per-user');
        expect(drifted.PerUserReason).toBe('unverified-or-drifted-policy');
    });

    it('P1: cascades RLS policies on PostgreSQL when filter reads another protected table', () => {
        const pgGraph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-stamp-1',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwCascadeParents', SrcType: 'v', RefSchema: '__mj', RefObject: 'CascadeParent', RefType: 'r' },
                ],
                Policies: [
                    { TableSchema: '__mj', TableName: 'CascadeParent', PolicyName: 'pol_rls_cascadeparent_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'ConversationArtifact', PolicyName: 'pol_rls_conversationartifact_select', IsMJPolicy: true },
                ],
                Annotations: [],
            },
            entities
        );

        const alicePG = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM __mj."vwCascadeParents"',
            IsCallerNarrowed: false,
        });
        const bobPG = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiBob,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM __mj."vwCascadeParents"',
            IsCallerNarrowed: false,
        });

        expect(alicePG.Kind).toBe('filtered');
        expect(alicePG.ProtectedEntities).toContain('MJ: Cascade Parent');
        expect(alicePG.ProtectedEntities).toContain('MJ: Conversation Artifacts');
        expect(alicePG.PostureKey).not.toBe(bobPG.PostureKey);
    });

    it('falls back to per-user when rendered SQL or effective filter uses volatile/session functions, or undeclared view', () => {
        const volatileSQL = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: "SELECT ID FROM __mj.vwPublicItems WHERE CreatedAt > GETDATE()",
            IsCallerNarrowed: false,
        });
        expect(volatileSQL.Kind).toBe('per-user');
        expect(volatileSQL.PerUserReason).toBe('sql-session-or-volatile-fn');

        const volatileFilter = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwVolatileItems',
            IsCallerNarrowed: false,
        });
        expect(volatileFilter.Kind).toBe('per-user');
        expect(volatileFilter.PerUserReason).toBe('filter-session-or-volatile-fn');

        // Exempt user on volatile entity does NOT run the volatile filter, so stays exempt-everywhere
        const exemptOnVolatile = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwVolatileItems',
            IsCallerNarrowed: false,
        });
        expect(exemptOnVolatile.Kind).toBe('exempt-everywhere');

        // Undeclared non-entity view stays per-user
        const undeclared = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwUndeclaredCustomView',
            IsCallerNarrowed: false,
        });
        expect(undeclared.Kind).toBe('per-user');
        expect(undeclared.PerUserReason).toBe('unresolvable-sql-relation');
    });

    it('MUST FIX 2: resolves shipped Widget-Pinned Agents and Feedback Reviewer filters on PostgreSQL and fails closed on unparseable filters', () => {
        const ROLE_WIDGET_GUEST = '4B790B85-FEBA-4AA2-ACE4-E4A70EB9C292';
        const ROLE_FEEDBACK = '7F1C4E92-5A8B-4D31-9C24-E6A8F1D203B1';

        const widgetInstanceEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000001',
            name: 'MJ: Conversation Widget Instances',
            baseTable: 'ConversationWidgetInstance',
            baseView: 'vwConversationWidgetInstances',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                { roleId: ROLE_WIDGET_GUEST, canRead: true, filterId: 'F1000001', filterText: "[OwnerID] = '{{UserID}}'", platformVariants: JSON.stringify({ FilterText: { postgresql: "\"OwnerID\" = '{{UserID}}'" } }) },
            ],
        });

        const aiAgentEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000002',
            name: 'MJ: AI Agents',
            baseTable: 'AIAgent',
            baseView: 'vwAIAgents',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                {
                    roleId: ROLE_WIDGET_GUEST,
                    canRead: true,
                    filterId: 'D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F',
                    filterText: "[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [__mj].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N'Active' AND [cwi].[PinnedAgentID] IS NOT NULL)",
                    platformVariants: JSON.stringify({
                        FilterText: {
                            postgresql: "\"ID\" IN (SELECT cwi.\"PinnedAgentID\" FROM \"__mj\".\"ConversationWidgetInstance\" cwi WHERE cwi.\"Status\" = 'Active' AND cwi.\"PinnedAgentID\" IS NOT NULL)",
                        },
                    }),
                },
            ],
        });

        const convDetailRatingEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000003',
            name: 'MJ: Conversation Detail Ratings',
            baseTable: 'ConversationDetailRating',
            baseView: 'vwConversationDetailRatings',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                { roleId: ROLE_FEEDBACK, canRead: true, filterId: 'F1000003', filterText: "[UserID] = '{{UserID}}'", platformVariants: JSON.stringify({ FilterText: { postgresql: "\"UserID\" = '{{UserID}}'" } }) },
            ],
        });

        const convDetailEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000004',
            name: 'MJ: Conversation Details',
            baseTable: 'ConversationDetail',
            baseView: 'vwConversationDetails',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                {
                    roleId: ROLE_FEEDBACK,
                    canRead: true,
                    filterId: '2CA99705-B7DE-411F-BEE7-B8DD7D68C085',
                    filterText: "(([UserRating] IS NOT NULL OR [ID] IN (SELECT [cdr].[ConversationDetailID] FROM [__mj].[ConversationDetailRating] [cdr])) AND EXISTS (SELECT 1 FROM [__mj].[Conversation] [c] WHERE [c].[ID] = [ConversationID] AND [c].[__mj_DeletedAt] IS NULL))",
                    platformVariants: JSON.stringify({
                        FilterText: {
                            postgresql: "((\"UserRating\" IS NOT NULL OR \"ID\" IN (SELECT cdr.\"ConversationDetailID\" FROM \"__mj\".\"ConversationDetailRating\" cdr)) AND EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" c WHERE c.\"ID\" = \"ConversationID\" AND c.\"__mj_DeletedAt\" IS NULL))",
                        },
                    }),
                },
            ],
        });

        const convEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000005',
            name: 'MJ: Conversations',
            baseTable: 'Conversation',
            baseView: 'vwConversations',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                {
                    roleId: ROLE_FEEDBACK,
                    canRead: true,
                    filterId: '660E87E4-3ABE-4EE9-98D1-59BF630D3149',
                    filterText: "(([ID] IN (SELECT [cd].[ConversationID] FROM [__mj].[ConversationDetail] [cd] WHERE [cd].[UserRating] IS NOT NULL) OR [ID] IN (SELECT [cd2].[ConversationID] FROM [__mj].[ConversationDetail] [cd2] INNER JOIN [__mj].[ConversationDetailRating] [cdr] ON [cdr].[ConversationDetailID] = [cd2].[ID])))",
                    platformVariants: JSON.stringify({
                        FilterText: {
                            postgresql: "((\"ID\" IN (SELECT cd.\"ConversationID\" FROM \"__mj\".\"ConversationDetail\" cd WHERE cd.\"UserRating\" IS NOT NULL) OR \"ID\" IN (SELECT cd2.\"ConversationID\" FROM \"__mj\".\"ConversationDetail\" cd2 INNER JOIN \"__mj\".\"ConversationDetailRating\" cdr ON cdr.\"ConversationDetailID\" = cd2.\"ID\")))",
                        },
                    }),
                },
            ],
        });

        const brokenFilterEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000006',
            name: 'MJ: Broken Filter Items',
            baseTable: 'BrokenFilterItem',
            baseView: 'vwBrokenFilterItems',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                {
                    roleId: ROLE_UI,
                    canRead: true,
                    filterId: 'F1000006',
                    filterText: 'INVALID (( SQL ??? SELECT FROM',
                },
            ],
        });

        const unquotedTokenEntity = makeEntity({
            id: 'E1000000-0000-4000-8000-000000000007',
            name: 'MJ: Unquoted Token Cascade',
            baseTable: 'UnquotedTokenCascade',
            baseView: 'vwUnquotedTokenCascade',
            permissions: [
                { roleId: ROLE_SYSTEM, canRead: true },
                {
                    roleId: ROLE_UI,
                    canRead: true,
                    filterId: 'F1000007',
                    filterText: '"OwnerID" = {{UserID}} OR "ID" IN (SELECT "ID" FROM "__mj"."ConversationWidgetInstance")',
                },
            ],
        });

        const pgEntities = [
            widgetInstanceEntity,
            aiAgentEntity,
            convDetailRatingEntity,
            convDetailEntity,
            convEntity,
            brokenFilterEntity,
            unquotedTokenEntity,
        ];
        const pgVerified = new Set(pgEntities.map(e => e.Name));
        const pgGraph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-cascade-v1',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwAIAgents', SrcType: 'v', RefSchema: '__mj', RefObject: 'AIAgent', RefType: 'r' },
                    { SrcSchema: '__mj', SrcObject: 'vwConversations', SrcType: 'v', RefSchema: '__mj', RefObject: 'Conversation', RefType: 'r' },
                    { SrcSchema: '__mj', SrcObject: 'vwConversationDetails', SrcType: 'v', RefSchema: '__mj', RefObject: 'ConversationDetail', RefType: 'r' },
                    { SrcSchema: '__mj', SrcObject: 'vwBrokenFilterItems', SrcType: 'v', RefSchema: '__mj', RefObject: 'BrokenFilterItem', RefType: 'r' },
                    { SrcSchema: '__mj', SrcObject: 'vwUnquotedTokenCascade', SrcType: 'v', RefSchema: '__mj', RefObject: 'UnquotedTokenCascade', RefType: 'r' },
                ],
                Policies: [
                    { TableSchema: '__mj', TableName: 'AIAgent', PolicyName: 'pol_rls_aiagent_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'ConversationWidgetInstance', PolicyName: 'pol_rls_cwi_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'Conversation', PolicyName: 'pol_rls_conv_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'ConversationDetail', PolicyName: 'pol_rls_cd_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'ConversationDetailRating', PolicyName: 'pol_rls_cdr_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'BrokenFilterItem', PolicyName: 'pol_rls_broken_select', IsMJPolicy: true },
                    { TableSchema: '__mj', TableName: 'UnquotedTokenCascade', PolicyName: 'pol_rls_unquoted_select', IsMJPolicy: true },
                ],
                Annotations: [],
            },
            pgEntities
        );

        const guestA = makeUser('BBBB0000-0000-4000-8000-000000000001', 'guest-a@test.local', [ROLE_WIDGET_GUEST]);
        const guestB = makeUser('BBBB0000-0000-4000-8000-000000000002', 'guest-b@test.local', [ROLE_WIDGET_GUEST]);

        // 1) Widget-Pinned Agents must cascade to ConversationWidgetInstance on PostgreSQL
        const agentPostureA = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: guestA,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwAIAgents"',
            IsCallerNarrowed: false,
        });
        const agentPostureB = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: guestB,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwAIAgents"',
            IsCallerNarrowed: false,
        });
        expect(agentPostureA.ProtectedEntities).toContain('MJ: Conversation Widget Instances');
        expect(agentPostureA.PostureKey).not.toBe(agentPostureB.PostureKey);

        // 2) Feedback Reviewer: Rated Conversations must cascade to ConversationDetail + ConversationDetailRating
        const reviewerA = makeUser('CCCC0000-0000-4000-8000-000000000001', 'rev-a@test.local', [ROLE_FEEDBACK]);
        const reviewerB = makeUser('CCCC0000-0000-4000-8000-000000000002', 'rev-b@test.local', [ROLE_FEEDBACK]);
        const convPostureA = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: reviewerA,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwConversations"',
            IsCallerNarrowed: false,
        });
        const convPostureB = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: reviewerB,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwConversations"',
            IsCallerNarrowed: false,
        });
        expect(convPostureA.ProtectedEntities).toContain('MJ: Conversation Details');
        expect(convPostureA.ProtectedEntities).toContain('MJ: Conversation Detail Ratings');
        expect(convPostureA.PostureKey).not.toBe(convPostureB.PostureKey);

        // 3) Feedback Reviewer: Rated Conversation Details must cascade to Conversation + ConversationDetailRating
        const detailPostureA = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: reviewerA,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwConversationDetails"',
            IsCallerNarrowed: false,
        });
        expect(detailPostureA.ProtectedEntities).toContain('MJ: Conversations');
        expect(detailPostureA.ProtectedEntities).toContain('MJ: Conversation Detail Ratings');

        // 4) Unquoted {{UserID}} token in a filter still resolves its referenced table
        const unquotedPosture = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwUnquotedTokenCascade"',
            IsCallerNarrowed: false,
        });
        expect(unquotedPosture.ProtectedEntities).toContain('MJ: Conversation Widget Instances');

        // 5) Unparseable filter fails closed to per-user
        const brokenPosture = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: pgEntities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: pgVerified,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT "ID" FROM "__mj"."vwBrokenFilterItems"',
            IsCallerNarrowed: false,
        });
        expect(brokenPosture.Kind).toBe('per-user');
    });

    it('Lower Priority (a): falls back to per-user when rendered SQL calls an unresolved schema-qualified scalar function', () => {
        const posture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: sysUser,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID, dbo.fnSecretLookup(ID) AS Secret FROM __mj.vwPublicItems',
            IsCallerNarrowed: false,
        });
        expect(posture.Kind).toBe('per-user');
    });

    it('Still Open (composed queries): includes child query protected entity in posture key even when absent from parent QueryEntities', () => {
        // Rendered SQL of a composed query expands the child query into a CTE reading vwConversationArtifacts,
        // while parent RootRelations only lists vwPublicItems.
        const composedSQL = `
            WITH __cte_ChildQuery AS (
                SELECT ID, UserID FROM __mj.vwConversationArtifacts
            )
            SELECT p.ID
            FROM __mj.vwPublicItems p
            INNER JOIN __cte_ChildQuery c ON c.ID = p.ID
        `;
        const alicePosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: composedSQL,
            RootRelations: ['__mj.vwPublicItems'],
            IsCallerNarrowed: false,
        });
        const bobPosture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiBob,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: composedSQL,
            RootRelations: ['__mj.vwPublicItems'],
            IsCallerNarrowed: false,
        });

        expect(alicePosture.Kind).toBe('filtered');
        expect(alicePosture.ProtectedEntities).toContain('MJ: Conversation Artifacts');
        expect(alicePosture.PostureKey).not.toBe(bobPosture.PostureKey);
    });

    it('Review Item 2 (SQL Server): apostrophe in bracket-quoted column alias does not hide SESSION_CONTEXT()', () => {
        const sql = "SELECT Name AS [Role's Name], CONVERT(nvarchar(100), SESSION_CONTEXT(N'mj.user_id')) AS Me FROM __mj.vwPublicItems";
        const posture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: sqlGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: sql,
            IsCallerNarrowed: false,
        });
        expect(posture.Kind).toBe('per-user');
    });

    it('Review Item 2 (PostgreSQL): apostrophe in double-quoted column alias does not hide current_setting()', () => {
        const pgGraph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-stamp-item2',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'v', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'r' },
                ],
                Policies: [],
                Annotations: [],
            },
            entities
        );
        const sql = `SELECT "Name" AS "Role's Name", current_setting('mj.user_id', true) AS "Me" FROM "__mj"."vwPublicItems"`;
        const posture = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: sql,
            IsCallerNarrowed: false,
        });
        expect(posture.Kind).toBe('per-user');
    });

    it('Review Item 3 (PostgreSQL): unqualified custom function and double-quoted current_setting() fail closed to per-user, while safe built-ins still share', () => {
        const pgGraph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-stamp-item3',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'v', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'r' },
                ],
                Policies: [],
                Annotations: [],
            },
            entities
        );

        const unqualifiedFn = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT "Name", current_mj_user() AS "Me" FROM "__mj"."vwPublicItems"`,
            IsCallerNarrowed: false,
        });
        expect(unqualifiedFn.Kind).toBe('per-user');

        const quotedBuiltin = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT "Name", "current_setting"('mj.user_id', true) AS "Me" FROM "__mj"."vwPublicItems"`,
            IsCallerNarrowed: false,
        });
        expect(quotedBuiltin.Kind).toBe('per-user');

        const safeBuiltins = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT COUNT(*) AS "Cnt", LOWER(COALESCE("Name", '')) AS "LowerName", CAST("ID" AS VARCHAR(50)) AS "IdStr" FROM "__mj"."vwPublicItems" GROUP BY "Name", "ID"`,
            IsCallerNarrowed: false,
        });
        expect(safeBuiltins.Kind).toBe('nothing-protected');
    });

    it('Review Item 1 (SQL Server): incomplete policy visibility across unreadable user schemas fails closed to per-user', () => {
        const incompleteGraph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: 'stamp-incomplete-1',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'V', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'U' },
                ],
                Policies: [],
                Annotations: [],
                ReadableSchemas: ['__mj'],
                UnreadablePolicySchemas: ['security', 'dbo'],
            },
            entities
        );
        expect(incompleteGraph.HasIncompletePolicyVisibility).toBe(true);
        const posture = ComputeRLSCachePosture({
            Platform: 'sqlserver',
            Dialect: sqlDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: incompleteGraph,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: 'SELECT ID FROM __mj.vwPublicItems',
            IsCallerNarrowed: false,
        });
        expect(posture.Kind).toBe('per-user');
        expect(posture.PerUserReason).toBe('incomplete-policy-visibility');
    });

    it('Follow-up 1 (PostgreSQL): SQL-Server-only built-in names like isnull/len/iif/year/datediff fail closed on PostgreSQL', () => {
        const pgGraph = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-stamp-followup1',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'v', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'r' },
                ],
                Policies: [],
                Annotations: [],
            },
            entities
        );
        for (const sql of [
            `SELECT "Name", isnull("Name", '') AS "Me" FROM "__mj"."vwPublicItems"`,
            `SELECT "Name", len("Name") AS "Me" FROM "__mj"."vwPublicItems"`,
            `SELECT "Name", iif(1=1, 'a', 'b') AS "Me" FROM "__mj"."vwPublicItems"`,
            `SELECT "Name", year("CreatedAt") AS "Me" FROM "__mj"."vwPublicItems"`,
            `SELECT "Name", datediff('day', "CreatedAt", "CreatedAt") AS "Me" FROM "__mj"."vwPublicItems"`,
        ]) {
            const posture = ComputeRLSCachePosture({
                Platform: 'postgresql',
                Dialect: pgDialect,
                Entities: entities,
                User: uiAlice,
                ViewGraph: pgGraph,
                VerifiedNativeReadEntities: verifiedAll,
                VerifiedViewReadEntities: new Set(),
                DriftEntities: new Set(),
                RenderedSQL: sql,
                IsCallerNarrowed: false,
            });
            expect(posture.Kind, `Expected per-user on PG for: ${sql}`).toBe('per-user');
        }
    });

    it('Follow-up 2 (PostgreSQL): dot-notation composite-arg function calls and custom functions shadowing built-ins fail closed to per-user', () => {
        const pgGraphWithCustomFns = BuildRLSViewGraph(
            {
                Platform: 'postgresql',
                CatalogStamp: 'pg-stamp-followup2',
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwPublicItems', SrcType: 'v', RefSchema: '__mj', RefObject: 'PublicItem', RefType: 'r' },
                ],
                Policies: [],
                Annotations: [],
                CustomFunctions: [
                    { FuncName: 'n5_who', TakesSingleCompositeArg: true },
                    { FuncName: 'lower', TakesSingleCompositeArg: false },
                ],
            },
            entities
        );

        // Dot-notation function call (`r.n5_who` without parentheses)
        const dotCall = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraphWithCustomFns,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT r."Name", r.n5_who AS "Me" FROM "__mj"."vwPublicItems" r`,
            IsCallerNarrowed: false,
        });
        expect(dotCall.Kind).toBe('per-user');

        // Custom function shadowing a real PostgreSQL built-in (`lower`)
        const shadowedBuiltin = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraphWithCustomFns,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT lower("Name") AS "Me" FROM "__mj"."vwPublicItems"`,
            IsCallerNarrowed: false,
        });
        expect(shadowedBuiltin.Kind).toBe('per-user');

        // Normal column access on alias `r` still shares cleanly
        const normalColumn = ComputeRLSCachePosture({
            Platform: 'postgresql',
            Dialect: pgDialect,
            Entities: entities,
            User: uiAlice,
            ViewGraph: pgGraphWithCustomFns,
            VerifiedNativeReadEntities: verifiedAll,
            VerifiedViewReadEntities: new Set(),
            DriftEntities: new Set(),
            RenderedSQL: `SELECT r."Name" FROM "__mj"."vwPublicItems" r`,
            IsCallerNarrowed: false,
        });
        expect(normalColumn.Kind).toBe('nothing-protected');
    });
});
