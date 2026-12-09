import { describe, expect, it } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    GetInternalRLSSessionStampSkipMode,
    RLSSessionContext,
    RowLevelSecurityFilterInfo,
    UserInfo,
    type InternalRLSSessionStampSkipMode,
} from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    GenericDatabaseProvider,
    type LiveRLSEnforcementState,
} from '../GenericDatabaseProvider';
import {
    ComputeRLSEntityRuleHash,
    CompileRLSEntityEnforcementRules,
    BuildRLSFilterCatalogFromMetadata,
} from '../rlsEnforcementDriver';

/**
 * Minimal concrete GenericDatabaseProvider subclass exposing controlled live catalog state
 * and recording every SQL statement issued by VerifyRLSEnforcementRuntimeHealth.
 */
class ProbeTestProvider extends GenericDatabaseProvider {
    public readonly ExecutedProbeSQLs: Array<{
        SQL: string;
        ContextUserID: string | null;
        SkipMode: InternalRLSSessionStampSkipMode | null;
    }> = [];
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

    public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return `[${schemaName}].[${objectName}]`;
    }

    protected override async IntrospectLiveRLSEnforcementState(): Promise<LiveRLSEnforcementState> {
        return this.LiveState;
    }

    public override async ExecuteSQL<T>(
        query: string,
        _parameters?: unknown,
        options?: unknown,
        contextUser?: UserInfo
    ): Promise<Array<T>> {
        const skipMode = GetInternalRLSSessionStampSkipMode(options);
        if (this.EnableRLSSessionStamping && skipMode === null) {
            this.ResolveRLSSessionStamp(contextUser, `test-probe:${query}`);
        }
        this.ExecutedProbeSQLs.push({
            SQL: query,
            ContextUserID: contextUser?.ID ?? null,
            SkipMode: skipMode,
        });
        // Simulate a real SQL Server View-layer Read entity:
        // - BaseTable has NO Read FILTER predicate (only Native Delete BLOCK), so unstamped SELECT on BaseTable would leak!
        // - BaseView carries the View-layer Read filter, so unstamped SELECT on BaseView returns 0 rows and System returns 1 row.
        if (query.includes('[vwAgentChannelParticipants]') || query.includes('[vwViewOnlyWidgets]')) {
            return (contextUser ? [{ ID: 'row-1' }] : []) as unknown as Array<T>;
        }
        // Unstamped BaseTable read leaks a row if erroneously probed!
        return [{ ID: 'leaked-row' }] as unknown as Array<T>;
    }
}

function makeViewReadEntity(opts: {
    entityName?: string;
    baseTable?: string;
    baseView?: string;
    includeNativeDelete?: boolean;
    virtualWrites?: boolean;
}): {
    entity: EntityInfo;
    filter: RowLevelSecurityFilterInfo;
} {
    const entityId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const roleId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const filterId = 'cccccccc-3333-4333-8333-333333333333';

    // Virtual column filter forces Read to View layer on SQL Server (and writes to Application layer when applied to writes).
    const filter = new RowLevelSecurityFilterInfo({
        ID: filterId,
        Name: 'Virtual Column Read Filter',
        FilterText: "UserEmail = '{{UserEmail}}'",
    });
    const entity = new EntityInfo({
        ID: entityId,
        Name: opts.entityName ?? 'MJ: Agent Channel Participants',
        SchemaName: '__mj',
        BaseTable: opts.baseTable ?? 'AgentChannelParticipant',
        BaseView: opts.baseView ?? 'vwAgentChannelParticipants',
    });
    Object.defineProperty(entity, 'Fields', {
        value: [
            { Name: 'ID', IsVirtual: false, IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'UserID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'UserEmail', IsVirtual: true, IsPrimaryKey: false, SQLFullType: 'NVARCHAR(255)', Type: 'nvarchar' },
        ],
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: [
            new EntityPermissionInfo({
                EntityID: entityId,
                RoleID: roleId,
                CanRead: true,
                ReadRLSFilterID: filterId,
                CanCreate: Boolean(opts.virtualWrites),
                CreateRLSFilterID: opts.virtualWrites ? filterId : null,
                CanUpdate: Boolean(opts.virtualWrites),
                UpdateRLSFilterID: opts.virtualWrites ? filterId : null,
                CanDelete: Boolean(opts.includeNativeDelete || opts.virtualWrites),
                DeleteRLSFilterID: opts.virtualWrites ? filterId : null,
            }),
        ],
        configurable: true,
    });
    return { entity, filter };
}

describe('VerifyRLSEnforcementRuntimeHealth View-layer probe target', () => {
    const sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });

    it('probes BaseView (not BaseTable) for a hybrid View-Read + Native-Write entity', async () => {
        const { entity, filter } = makeViewReadEntity({ includeNativeDelete: true });
        const filtersById = new Map([[filter.ID.toLowerCase(), filter]]);
        const catalog = BuildRLSFilterCatalogFromMetadata([entity]);
        const rules = CompileRLSEntityEnforcementRules(entity, entity.Permissions, filtersById, catalog, 'sqlserver', [entity]);
        const expectedHash = ComputeRLSEntityRuleHash(rules);

        const provider = new ProbeTestProvider(sysUser);
        provider.SetTestMetadata([entity], [filter]);
        provider.RLSEnforcementRolloutConfig = { Mode: 'sensitive', AllowBootstrapEntities: false };
        provider.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map([['__mj.agentchannelparticipant', expectedHash]]),
            ViewHashes: new Map([['__mj.vwagentchannelparticipants', expectedHash]]),
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.Status).toBe('healthy');
        expect(report.Errors).toEqual([]);
        expect(report.UnstampedProbeRan).toBe(true);
        expect(report.UnstampedProbePassed).toBe(true);
        expect(report.UnstampedProbeStatus).toBe('passed');
        // Must have probed BaseView, never BaseTable
        expect(provider.ExecutedProbeSQLs.length).toBeGreaterThanOrEqual(2);
        expect(provider.ExecutedProbeSQLs.every(c => c.SQL.includes('[vwAgentChannelParticipants]'))).toBe(true);
        expect(provider.ExecutedProbeSQLs.some(c => c.SQL.includes('[AgentChannelParticipant]'))).toBe(false);
    });

    it('includes pure View-only entities (no BaseTable security policy) in the unstamped probe and probes BaseView', async () => {
        const { entity, filter } = makeViewReadEntity({
            entityName: 'View Only Widgets',
            baseTable: 'ViewOnlyWidget',
            baseView: 'vwViewOnlyWidgets',
            includeNativeDelete: false,
            virtualWrites: true,
        });
        const filtersById = new Map([[filter.ID.toLowerCase(), filter]]);
        const catalog = BuildRLSFilterCatalogFromMetadata([entity]);
        const rules = CompileRLSEntityEnforcementRules(entity, entity.Permissions, filtersById, catalog, 'sqlserver', [entity]);
        const expectedHash = ComputeRLSEntityRuleHash(rules);

        const provider = new ProbeTestProvider(sysUser);
        provider.SetTestMetadata([entity], [filter]);
        provider.RLSEnforcementRolloutConfig = { Mode: 'all', AllowBootstrapEntities: false };
        provider.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map(), // pure View-only: no BaseTable policy
            ViewHashes: new Map([['__mj.vwviewonlywidgets', expectedHash]]),
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.Status).toBe('healthy');
        expect(report.Errors).toEqual([]);
        expect(report.UnstampedProbeRan).toBe(true);
        expect(report.UnstampedProbePassed).toBe(true);
        expect(report.UnstampedProbeStatus).toBe('passed');
        expect(provider.ExecutedProbeSQLs.every(c => c.SQL.includes('[vwViewOnlyWidgets]'))).toBe(true);
    });

    it('marks the intentional startup unstamped probe clear-only so it does not trip OnUnstampedRLSStatement, while real unstamped queries still fire it', async () => {
        const { entity, filter } = makeViewReadEntity({ includeNativeDelete: true });
        const filtersById = new Map([[filter.ID.toLowerCase(), filter]]);
        const catalog = BuildRLSFilterCatalogFromMetadata([entity]);
        const rules = CompileRLSEntityEnforcementRules(entity, entity.Permissions, filtersById, catalog, 'sqlserver', [entity]);
        const expectedHash = ComputeRLSEntityRuleHash(rules);

        const provider = new ProbeTestProvider(sysUser);
        provider.SetTestMetadata([entity], [filter]);
        provider.RLSEnforcementRolloutConfig = { Mode: 'sensitive', AllowBootstrapEntities: false };
        provider.LiveState = {
            LoginName: 'mj_api_svc',
            LoginExempt: false,
            PolicyHashes: new Map([['__mj.agentchannelparticipant', expectedHash]]),
            ViewHashes: new Map([['__mj.vwagentchannelparticipants', expectedHash]]),
        };

        const observedUnstamped: string[] = [];
        provider.OnUnstampedRLSStatement = (label: string) => {
            observedUnstamped.push(label);
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.Status).toBe('healthy');
        expect(report.UnstampedProbePassed).toBe(true);
        expect(observedUnstamped).toEqual([]);
        const unstampedProbeCall = provider.ExecutedProbeSQLs.find(c => c.ContextUserID === null);
        expect(unstampedProbeCall).toBeDefined();
        expect(unstampedProbeCall?.SkipMode).toBe('clear-only');

        // A genuine unstamped query WITHOUT clear-only skip MUST still trip OnUnstampedRLSStatement!
        await RLSSessionContext.Instance.RunWithoutUser(() =>
            provider.ExecuteSQL('SELECT 1 FROM [__mj].[vwAgentChannelParticipants]', undefined, { description: 'genuine unstamped query' }, undefined)
        );
        expect(observedUnstamped.length).toBe(1);
    });
});
