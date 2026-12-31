import { describe, expect, it } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
    UserInfo,
} from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    GenericDatabaseProvider,
    type LiveRLSEnforcementState,
} from '../GenericDatabaseProvider.js';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    ComputeRLSEntityRuleHash,
    type RLSOperationType,
} from '../rlsEnforcementDriver.js';

const ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ROLE_UI = 'bbbbbbbb-2222-4222-8222-222222222222';
const FILTER_ID = 'cccccccc-3333-4333-8333-333333333333';

class CopyTestProvider extends GenericDatabaseProvider {
    public LiveState: LiveRLSEnforcementState = {
        LoginName: 'mj_api_svc',
        LoginExempt: false,
        PolicyHashes: new Map(),
        ViewHashes: new Map(),
    };
    private _entities: EntityInfo[] = [];
    private _filters: RowLevelSecurityFilterInfo[] = [];
    private _systemUser: UserInfo;

    constructor(systemUser: UserInfo) {
        super();
        this._systemUser = systemUser;
        this.EnableRLSSessionStamping = true;
    }

    public SetTestMetadata(entities: EntityInfo[], filters: RowLevelSecurityFilterInfo[]): void {
        this._entities = entities;
        this._filters = filters;
    }

    public override get PlatformKey(): 'sqlserver' {
        return 'sqlserver';
    }
    public override get Dialect(): SQLServerDialect {
        return new SQLServerDialect();
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._filters;
    }
    public override get CurrentUser(): UserInfo {
        return this._systemUser;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, view: string): string {
        return `[${schema}].[${view}]`;
    }
    protected override async IntrospectLiveRLSEnforcementState(): Promise<LiveRLSEnforcementState> {
        return this.LiveState;
    }
    public override async ExecuteSQL<T>(
        _query: string,
        _parameters?: unknown,
        _options?: unknown,
        contextUser?: UserInfo
    ): Promise<Array<T>> {
        // Unstamped query returns 0 rows; stamped System query returns 1 row -> probe passes
        return (contextUser ? [{ ID: 'row-1' }] : []) as unknown as Array<T>;
    }

    public CanSkipRead(entity: EntityInfo, user: UserInfo | undefined, isMaterialized = false): boolean {
        return this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(entity, user, isMaterialized);
    }

    public CanSkipOp(
        entity: EntityInfo,
        user: UserInfo | undefined,
        op: RLSOperationType,
        isMaterialized = false
    ): boolean {
        return this.shouldSkipAppLayerRoleRLSForVerifiedNativeOp(entity, user, op, isMaterialized);
    }

    public MarkDriftForTest(entityName: string, reason: string): void {
        this.MarkRLSEntityNeedsReconciliation(entityName, reason);
    }
}

function makeNativeConversationEntity(deleteType: 'Hard' | 'Soft' = 'Hard'): {
    entity: EntityInfo;
    filter: RowLevelSecurityFilterInfo;
} {
    const filter = new RowLevelSecurityFilterInfo({
        ID: FILTER_ID,
        Name: 'Own Conversation',
        FilterText: "UserID = '{{UserID}}'",
    });
    const entity = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
        DeleteType: deleteType,
    });
    Object.defineProperty(entity, 'Fields', {
        value: [
            { Name: 'ID', IsVirtual: false, IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'UserID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
        ],
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: [
            new EntityPermissionInfo({
                EntityID: ENTITY_ID,
                RoleID: ROLE_UI,
                CanRead: true,
                ReadRLSFilterID: FILTER_ID,
                CanCreate: true,
                CreateRLSFilterID: FILTER_ID,
                CanUpdate: true,
                UpdateRLSFilterID: FILTER_ID,
                CanDelete: true,
                DeleteRLSFilterID: FILTER_ID,
            }),
        ],
        configurable: true,
    });
    return { entity, filter };
}

describe('GenericDatabaseProvider.CopyRLSSessionStampingConfigFrom', () => {
    const sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });
    const uiUser = new UserInfo(null, {
        ID: 'dddddddd-4444-4444-8444-444444444444',
        Name: 'Regular User',
        Email: 'user@example.com',
        Type: 'User',
    });

    it('copies rollout configuration and requires independent verification for each pool', async () => {
        const { entity, filter } = makeNativeConversationEntity('Hard');
        const entities = [entity];
        const filters = [filter];
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            entity.Permissions,
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );
        const expectedHash = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');

        const parent = new CopyTestProvider(sysUser);
        parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        parent.SetTestMetadata(entities, filters);
        parent.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map([['__mj.conversation', expectedHash]]),
            ViewHashes: new Map(),
        };

        const report = await parent.VerifyRLSEnforcementRuntimeHealth();
        expect(report.Status).toBe('healthy');
        expect(parent.CanSkipRead(entity, uiUser)).toBe(true);
        expect(parent.CanSkipOp(entity, uiUser, 'Create')).toBe(true);
        expect(parent.CanSkipOp(entity, uiUser, 'Update')).toBe(true);
        expect(parent.CanSkipOp(entity, uiUser, 'Delete')).toBe(true);

        // Per-request child provider shares the exact same metadata array reference
        const child = new CopyTestProvider(sysUser);
        child.SetTestMetadata(entities, filters);
        child.CopyRLSSessionStampingConfigFrom(parent);

        expect(child.LastRLSEnforcementHealthReport).toBeNull();
        expect(child.CanSkipRead(entity, uiUser)).toBe(false);
        for (const op of ['Create', 'Update', 'Delete'] as const) {
            expect(child.CanSkipOp(entity, uiUser, op)).toBe(false);
        }
        child.LiveState = structuredClone(parent.LiveState);
        expect((await child.VerifyRLSEnforcementRuntimeHealth()).Status).toBe('healthy');
        expect(child.LastRLSEnforcementHealthReport).not.toBe(report);
        expect(child.CanSkipRead(entity, uiUser)).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Create')).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Update')).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Delete')).toBe(true);
        // Never skips for materialized reads
        expect(child.CanSkipRead(entity, uiUser, true)).toBe(false);

        // Mutating drift on child must NOT mutate the parent's verification state
        child.MarkDriftForTest(entity.Name, 'simulated drift on child');
        expect(child.CanSkipRead(entity, uiUser)).toBe(false);
        expect(child.CanSkipOp(entity, uiUser, 'Update')).toBe(false);
        expect(child.GetRLSEntitiesNeedingReconciliation()).toEqual([entity.Name]);

        expect(parent.CanSkipRead(entity, uiUser)).toBe(true);
        expect(parent.CanSkipOp(entity, uiUser, 'Update')).toBe(true);
        expect(parent.GetRLSEntitiesNeedingReconciliation()).toEqual([]);
    });

    it('never marks Delete as verified-native-skippable on Soft-delete entities', async () => {
        const { entity, filter } = makeNativeConversationEntity('Soft');
        const entities = [entity];
        const filters = [filter];
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            entity.Permissions,
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );
        const expectedHash = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');

        const parent = new CopyTestProvider(sysUser);
        parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        parent.SetTestMetadata(entities, filters);
        parent.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map([['__mj.conversation', expectedHash]]),
            ViewHashes: new Map(),
        };

        await parent.VerifyRLSEnforcementRuntimeHealth();
        const child = new CopyTestProvider(sysUser);
        child.SetTestMetadata(entities, filters);
        child.CopyRLSSessionStampingConfigFrom(parent);

        expect(child.CanSkipOp(entity, uiUser, 'Read')).toBe(false);
        child.LiveState = structuredClone(parent.LiveState);
        await child.VerifyRLSEnforcementRuntimeHealth();
        expect(child.CanSkipOp(entity, uiUser, 'Read')).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Create')).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Update')).toBe(true);
        expect(child.CanSkipOp(entity, uiUser, 'Delete')).toBe(false);
    });

    it('clears verified health report and native op sets when ConfigureRLSEnforcementRollout changes mode', async () => {
        const { entity, filter } = makeNativeConversationEntity('Hard');
        const entities = [entity];
        const filters = [filter];
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);
        const rules = CompileRLSEntityEnforcementRules(
            entity,
            entity.Permissions,
            new Map([[filter.ID, filter]]),
            catalog,
            'sqlserver'
        );
        const expectedHash = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');

        const provider = new CopyTestProvider(sysUser);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        provider.SetTestMetadata(entities, filters);
        provider.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map([['__mj.conversation', expectedHash]]),
            ViewHashes: new Map(),
        };

        await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(provider.LastRLSEnforcementHealthReport).not.toBeNull();
        expect(provider.CanSkipRead(entity, uiUser)).toBe(true);

        // Identical config preserves cached health proof
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        expect(provider.LastRLSEnforcementHealthReport).not.toBeNull();
        expect(provider.CanSkipRead(entity, uiUser)).toBe(true);

        // Changed config resets cached health proof & verified sets
        provider.ConfigureRLSEnforcementRollout({ Mode: 'all' });
        expect(provider.LastRLSEnforcementHealthReport).toBeNull();
        expect(provider.CanSkipRead(entity, uiUser)).toBe(false);
        expect(provider.CanSkipOp(entity, uiUser, 'Create')).toBe(false);
    });
});
