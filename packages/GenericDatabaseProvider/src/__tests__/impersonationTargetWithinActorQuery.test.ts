import { describe, it, expect, beforeEach } from 'vitest';
import {
    EntityInfo,
    RowLevelSecurityFilterInfo,
    UserInfo,
    type EntityPermissionData,
    type IMetadataProvider,
} from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

const ENTITY_ID = '10000000-0000-4000-8000-000000000010';
const TENANT_ROLE_ID = '20000000-0000-4000-8000-000000000010';
const EXEMPT_ROLE_ID = '20000000-0000-4000-8000-000000000011';
const RLS_FILTER_ID = '30000000-0000-4000-8000-000000000010';
const ACTOR_ID = '40000000-0000-4000-8000-000000000010';
const TARGET_ID = '40000000-0000-4000-8000-000000000011';
const API_KEY_ID = '50000000-0000-4000-8000-000000000010';

function makeUser(id: string, roleIds: string[], type = 'User'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `U-${id.slice(-2)}`,
        Email: `u${id.slice(-2)}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: roleIds.map((roleId) => ({ UserID: id, RoleID: roleId, Role: roleId })),
    });
}

function makeScopedEntity(): EntityInfo {
    const rls = new RowLevelSecurityFilterInfo({
        ID: RLS_FILTER_ID,
        Name: 'Tenant Filter',
        FilterText: "TenantID = '{{UserID}}'",
    });
    const mockProvider = {
        RowLevelSecurityFilters: [rls],
        PlatformKey: 'sqlserver',
    } as unknown as IMetadataProvider;
    const perms: EntityPermissionData[] = [
        {
            ID: '60000000-0000-4000-8000-000000000001',
            EntityID: ENTITY_ID,
            RoleID: TENANT_ROLE_ID,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            Type: 'Allow',
            ReadRLSFilterID: RLS_FILTER_ID,
        } as unknown as EntityPermissionData,
        {
            ID: '60000000-0000-4000-8000-000000000002',
            EntityID: ENTITY_ID,
            RoleID: EXEMPT_ROLE_ID,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            Type: 'Allow',
            ReadRLSFilterID: null,
        } as unknown as EntityPermissionData,
    ];
    return new EntityInfo(
        {
            ID: ENTITY_ID,
            Name: 'Tenant Docs',
            SchemaName: 'dbo',
            BaseView: 'vwTenantDocs',
            BaseTable: 'TenantDoc',
            EntityPermissions: perms,
        },
        mockProvider
    );
}

describe('GenericDatabaseProvider — Blocker 1 saved-query targetWithinActor & exemptFromDraftScreen', () => {
    let providerStub: Record<string, unknown>;
    let entity: EntityInfo;

    beforeEach(() => {
        entity = makeScopedEntity();
        providerStub = {
            PlatformKey: 'sqlserver',
            Dialect: new SQLServerDialect(),
            Entities: [entity],
            GetProtectedRLSBaseTables: () => new Set<string>(),
            resolveQueryExecutionUser: (u: UserInfo) => u,
            requireQueryExecutionUser: (u: UserInfo) => u,
            logQueryRunRefusal: () => undefined,
            queryRunRefusalMessage: (label: string) => `Refused: ${label}`,
            findSystemOnlyEntitiesInQuery: () => [],
            findSystemOnlyEntitiesInRenderedSQL: () => [],
            findPostRunViewProtectedEntitiesInQuery: () => [],
            Authorizations: [],
            AuthorizationRoles: [],
        };
    });

    const callDraftScreen = (query: Record<string, unknown>, sql: string, user: UserInfo): string | null =>
        (GenericDatabaseProvider.prototype as unknown as {
            draftScreenRefusal(q: unknown, s: string, u: UserInfo): string | null;
            impersonationActorQueryRefusal(q: unknown, s: string, u: UserInfo): string | null;
        }).draftScreenRefusal.call(
            {
                ...providerStub,
                impersonationActorQueryRefusal: (GenericDatabaseProvider.prototype as unknown as {
                    impersonationActorQueryRefusal(q: unknown, s: string, u: UserInfo): string | null;
                }).impersonationActorQueryRefusal,
            },
            query,
            sql,
            user
        );

    const callValidate = (query: Record<string, unknown>, user: UserInfo): void =>
        (GenericDatabaseProvider.prototype as unknown as {
            ValidateQueryForExecution(q: unknown, u: UserInfo, label?: string): void;
        }).ValidateQueryForExecution.call(providerStub, query, user, String(query.ID ?? 'q'));

    const callExempt = (user: UserInfo): boolean =>
        (GenericDatabaseProvider as unknown as {
            exemptFromDraftScreen(u: UserInfo, p: unknown): boolean;
        }).exemptFromDraftScreen(user, providerStub);

    it('never exempts an impersonated session from draft screening even if User is Owner', () => {
        const owner = makeUser(TARGET_ID, [EXEMPT_ROLE_ID], 'Owner');
        expect(callExempt(owner)).toBe(true);

        owner.ImpersonationContext = {
            ActorUserID: ACTOR_ID,
            TargetUserID: TARGET_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'target',
        };
        expect(callExempt(owner)).toBe(false);
    });

    it('refuses an Approved saved query referencing an actor-scoped entity under targetWithinActor', () => {
        const scopedActor = makeUser(ACTOR_ID, [TENANT_ROLE_ID]);
        const target = makeUser(TARGET_ID, [EXEMPT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_ID,
            TargetUserID: TARGET_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = scopedActor;

        const refusal = callDraftScreen(
            { ID: 'q-1', Name: 'All Tenant Docs', Status: 'Approved', SQL: 'SELECT * FROM dbo.vwTenantDocs', Permissions: [] },
            'SELECT * FROM dbo.vwTenantDocs',
            target
        );
        expect(refusal).not.toBeNull();
    });

    it('allows an Approved saved query when the actor is genuinely unscoped and readable on all relations', () => {
        const exemptActor = makeUser(ACTOR_ID, [EXEMPT_ROLE_ID]);
        const target = makeUser(TARGET_ID, [EXEMPT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_ID,
            TargetUserID: TARGET_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = exemptActor;

        const refusal = callDraftScreen(
            { ID: 'q-2', Name: 'Safe Docs', Status: 'Approved', SQL: 'SELECT ID FROM dbo.vwTenantDocs', Permissions: [] },
            'SELECT ID FROM dbo.vwTenantDocs',
            target
        );
        expect(refusal).toBeNull();
    });

    it('fails closed in ValidateQueryForExecution on missing actor, external data source, or {{Context.*}} template', () => {
        const target = makeUser(TARGET_ID, [EXEMPT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_ID,
            TargetUserID: TARGET_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        const baseQ = { ID: 'q-3', Name: 'Q', Status: 'Approved', SQL: 'SELECT 1', UserCanRun: () => ({ canRun: true }) };
        expect(() => callValidate(baseQ, target)).toThrow(/Refused/);

        target.ImpersonationActorUser = makeUser(ACTOR_ID, [EXEMPT_ROLE_ID]);
        expect(() => callValidate({ ...baseQ, ExternalDataSourceID: 'ext-1' }, target)).toThrow(/Refused/);
        expect(() => callValidate({ ...baseQ, SQL: "SELECT * FROM dbo.vwTenantDocs WHERE Org = '{{Context.Org}}'" }, target)).toThrow(/Refused/);
    });
});
