import { describe, it, expect } from 'vitest';
import { EntityInfo, EntityPermissionType, type EntityPermissionData } from '../generic/entityInfo';
import {
    RowLevelSecurityFilterInfo,
    UserInfo,
    type APIKeyRowFilterBinding,
    type RowFilterParameterBinder,
} from '../generic/securityInfo';
import { ProviderBase } from '../generic/providerBase';
import { ComputeRunQueryRLSScopeKey } from '../generic/rlsSessionIdentity';
import type { IMetadataProvider } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';

const ENTITY_ID = '10000000-0000-4000-8000-000000000001';
const TENANT_ROLE_ID = '20000000-0000-4000-8000-000000000001';
const EXEMPT_ROLE_ID = '20000000-0000-4000-8000-000000000002';
const DENY_ROLE_ID = '20000000-0000-4000-8000-000000000003';
const TENANT_FILTER_ID = '30000000-0000-4000-8000-000000000001';
const KEY_FILTER_ID = '30000000-0000-4000-8000-000000000002';
const TARGET_USER_ID = '40000000-0000-4000-8000-000000000001';
const ACTOR_T1_ID = '40000000-0000-4000-8000-000000000002';
const ACTOR_T2_ID = '40000000-0000-4000-8000-000000000003';
const API_KEY_ID = '50000000-0000-4000-8000-000000000001';

function buildFilter(id: string, name: string, filterText: string): RowLevelSecurityFilterInfo {
    return new RowLevelSecurityFilterInfo({
        ID: id,
        Name: name,
        FilterText: filterText,
    });
}

function buildPermission(overrides: Partial<EntityPermissionData>): EntityPermissionData {
    return {
        ID: '60000000-0000-4000-8000-' + Math.floor(Math.random() * 1e12).toString().padStart(12, '0'),
        EntityID: ENTITY_ID,
        RoleID: TENANT_ROLE_ID,
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        Type: 'Allow',
        ReadRLSFilterID: null,
        CreateRLSFilterID: null,
        UpdateRLSFilterID: null,
        DeleteRLSFilterID: null,
        ...overrides,
    } as EntityPermissionData;
}

function buildEntity(permissions: EntityPermissionData[]): EntityInfo {
    const filters = [
        buildFilter(
            TENANT_FILTER_ID,
            'Tenant Membership',
            "TenantID IN (SELECT TenantID FROM vwTenantUsers WHERE UserID = '{{UserID}}')"
        ),
        buildFilter(KEY_FILTER_ID, 'Key Filter', "OwnerID = '{{UserID}}'"),
    ];
    const mockProvider = {
        RowLevelSecurityFilters: filters,
        PlatformKey: 'sqlserver',
    } as unknown as IMetadataProvider;
    const entity = new EntityInfo(
        {
            ID: ENTITY_ID,
            Name: 'Tenant Records',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityPermissions: permissions,
        },
        mockProvider
    );
    return entity;
}

function buildUser(id: string, roleIds: string[]): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `User ${id.slice(-4)}`,
        Email: `u${id.slice(-4)}@example.com`,
        Type: 'User',
        IsActive: true,
        UserRoles: roleIds.map((roleId) => ({
            UserID: id,
            RoleID: roleId,
            Role: `Role-${roleId.slice(-4)}`,
        })),
    });
}

function buildBinder(): { binder: RowFilterParameterBinder; params: Array<{ Name: string; Value: string }> } {
    const params: Array<{ Name: string; Value: string }> = [];
    const binder: RowFilterParameterBinder = {
        Bind: (_token: string, value: string) => {
            const name = `p${params.length}`;
            params.push({ Name: name, Value: value });
            return `@${name}`;
        },
    };
    return { binder, params };
}

class CacheProbeProvider extends ProviderBase {
    public ExposeCallerScope(user: UserInfo | undefined): string {
        return this.ComputeRunViewDedupContextScope(user) ?? '';
    }
    public ExposeIsNarrowed(user: UserInfo | undefined): boolean {
        return (this as unknown as { isCallerNarrowedForRLSCache(u?: UserInfo): boolean }).isCallerNarrowedForRLSCache(user);
    }
    public ExposeComputeRLS(params: RunViewParams, user?: UserInfo): string {
        return this.ComputeRunViewRLSWhereClause(params, user);
    }
    // Unused abstract stubs for isolated cache-key unit probe
    protected override async InternalRunView(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunViews(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunQuery(): Promise<never> { throw new Error('unused'); }
    protected override async InternalExecuteSQL(): Promise<never> { throw new Error('unused'); }
    public override async CreateTransactionGroup(): Promise<never> { throw new Error('unused'); }
    public override async GetCurrentUser(): Promise<never> { throw new Error('unused'); }
    public override get ProviderType(): never { return 'Database' as never; }
}

describe('EntityInfo — Impersonation scopeMode (target vs targetWithinActor)', () => {
    it('keeps default target mode completely unchanged when ScopeMode is unset or target', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        const baseline = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '');

        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'target',
        };
        const targetMode = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '');

        expect(targetMode).toBe(baseline);
        expect(targetMode).toContain(TARGET_USER_ID);
        expect(targetMode).not.toContain(ACTOR_T1_ID);
    });

    it('intersects target AND actor RLS clauses under targetWithinActor', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const actor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = actor;

        const clause = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '');
        expect(clause).toContain(TARGET_USER_ID);
        expect(clause).toContain(ACTOR_T1_ID);
        expect(clause).toContain(' AND ');
        expect(clause).not.toContain(' OR ');
    });

    it('binds both target and actor parameters separately in parameterized mode', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const actor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = actor;

        const { binder, params } = buildBinder();
        const clause = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '', binder);

        expect(clause).toContain('@p0');
        expect(clause).toContain('@p1');
        expect(params).toEqual([
            { Name: 'p0', Value: TARGET_USER_ID },
            { Name: 'p1', Value: ACTOR_T1_ID },
        ]);
    });

    it('applies no extra actor clause when actor is authorized and genuinely RLS-exempt', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
            buildPermission({ RoleID: EXEMPT_ROLE_ID, ReadRLSFilterID: null }),
        ]);
        const staffActor = buildUser(ACTOR_T1_ID, [EXEMPT_ROLE_ID]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = staffActor;

        const clause = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '');
        expect(clause).toContain(TARGET_USER_ID);
        expect(clause).not.toContain(ACTOR_T1_ID);
    });

    it('constrains an RLS-exempt target by the scoped actor ceiling', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
            buildPermission({ RoleID: EXEMPT_ROLE_ID, ReadRLSFilterID: null }),
        ]);
        const scopedActor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        const exemptTarget = buildUser(TARGET_USER_ID, [EXEMPT_ROLE_ID]);
        exemptTarget.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        exemptTarget.ImpersonationActorUser = scopedActor;

        const clause = entity.GetEffectiveRowFilterWhereClause(exemptTarget, EntityPermissionType.Read, '');
        expect(clause).toContain(ACTOR_T1_ID);
    });

    it('still enforces the actor ceiling even when SkipRoleClause is true (native DB RLS)', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const actor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = actor;

        const clause = entity.GetEffectiveRowFilterWhereClause(
            target,
            EntityPermissionType.Read,
            '',
            undefined,
            undefined,
            { SkipRoleClause: true, HasNativePolicy: true }
        );
        expect(clause).toContain(ACTOR_T1_ID);
    });

    it('fails closed to (1=0) when ImpersonationActorUser is missing or carries nested impersonation', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        expect(entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '')).toBe('(1=0)');

        const nestedActor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        nestedActor.ImpersonationContext = {
            ActorUserID: ACTOR_T2_ID,
            TargetUserID: ACTOR_T1_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
        };
        target.ImpersonationActorUser = nestedActor;
        expect(entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '')).toBe('(1=0)');
    });

    it('fails closed to (1=0) when actor lacks entity permission or holds Deny', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID, CanUpdate: false }),
            buildPermission({ RoleID: DENY_ROLE_ID, CanRead: true, Type: 'Deny' }),
        ]);
        const noPermActor = buildUser(ACTOR_T1_ID, []);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = noPermActor;
        expect(entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '')).toBe('(1=0)');

        const deniedActor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID, DENY_ROLE_ID]);
        target.ImpersonationActorUser = deniedActor;
        expect(entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '')).toBe('(1=0)');
    });

    it('composes target role RLS, APIKeyRowFilters, and actor ceiling with AND', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const actor = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);
        const target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        const keyFilter: APIKeyRowFilterBinding = {
            EntityID: ENTITY_ID,
            PermissionType: 'Read',
            FilterID: KEY_FILTER_ID,
        };
        target.APIKeyRowFilters = [keyFilter];
        target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        target.ImpersonationActorUser = actor;

        const clause = entity.GetEffectiveRowFilterWhereClause(target, EntityPermissionType.Read, '');
        expect(clause).toContain(`OwnerID = '${TARGET_USER_ID}'`);
        expect(clause).toContain(TARGET_USER_ID);
        expect(clause).toContain(ACTOR_T1_ID);
        expect(clause.split(' AND ').length).toBeGreaterThanOrEqual(3);
    });

    it('isolates cache scope segments and RunView fingerprints across actor/target/scopeMode pairs', () => {
        const entity = buildEntity([
            buildPermission({ RoleID: TENANT_ROLE_ID, ReadRLSFilterID: TENANT_FILTER_ID }),
        ]);
        const probe = new CacheProbeProvider();
        (probe as unknown as { EntityByName(name: string): EntityInfo | undefined }).EntityByName = (name) =>
            name === 'Tenant Records' ? entity : undefined;

        const normalTarget = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        const impActor1TargetMode = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor1TargetMode.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'target',
        };
        const impActor1Bounded = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor1Bounded.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        impActor1Bounded.ImpersonationActorUser = buildUser(ACTOR_T1_ID, [TENANT_ROLE_ID]);

        const impActor2Bounded = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor2Bounded.ImpersonationContext = {
            ActorUserID: ACTOR_T2_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        impActor2Bounded.ImpersonationActorUser = buildUser(ACTOR_T2_ID, [TENANT_ROLE_ID]);

        expect(probe.ExposeIsNarrowed(normalTarget)).toBe(false);
        expect(probe.ExposeIsNarrowed(impActor1TargetMode)).toBe(true);
        expect(probe.ExposeIsNarrowed(impActor1Bounded)).toBe(true);

        const scopeSet = new Set([
            probe.ExposeCallerScope(normalTarget),
            probe.ExposeCallerScope(impActor1TargetMode),
            probe.ExposeCallerScope(impActor1Bounded),
            probe.ExposeCallerScope(impActor2Bounded),
        ]);
        expect(scopeSet.size).toBe(4);

        const params = { EntityName: 'Tenant Records' } as RunViewParams;
        const rlsSet = new Set([
            probe.ExposeComputeRLS(params, normalTarget),
            probe.ExposeComputeRLS(params, impActor1Bounded),
            probe.ExposeComputeRLS(params, impActor2Bounded),
        ]);
        expect(rlsSet.size).toBe(3);
    });

    it('isolates ComputeRunQueryRLSScopeKey across non-impersonated, target, and targetWithinActor sessions', () => {
        const plain = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        const impActor1Target = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor1Target.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'target',
        };
        const impActor1Bounded = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor1Bounded.ImpersonationContext = {
            ActorUserID: ACTOR_T1_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };
        const impActor2Bounded = buildUser(TARGET_USER_ID, [TENANT_ROLE_ID]);
        impActor2Bounded.ImpersonationContext = {
            ActorUserID: ACTOR_T2_ID,
            TargetUserID: TARGET_USER_ID,
            APIKeyID: API_KEY_ID,
            Mode: 'ViewAs',
            ScopeMode: 'targetWithinActor',
        };

        const keys = new Set([
            ComputeRunQueryRLSScopeKey(plain),
            ComputeRunQueryRLSScopeKey(impActor1Target),
            ComputeRunQueryRLSScopeKey(impActor1Bounded),
            ComputeRunQueryRLSScopeKey(impActor2Bounded),
        ]);
        expect(keys.size).toBe(4);
    });
});
