import { describe, it, expect } from 'vitest';
import { EntityInfo, Metadata, UserInfo } from '@memberjunction/core';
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
            Object.defineProperty(ep, 'ReadRLSFilterObject', {
                value: {
                    ID: p.filterId,
                    FilterText: p.filterText,
                    MarkupFilterText: (u: UserInfo) => p.filterText!.replace(/\{\{UserID\}\}/g, u.ID),
                },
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
});
