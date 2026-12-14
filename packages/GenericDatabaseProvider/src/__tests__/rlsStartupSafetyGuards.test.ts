import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo, UserInfo } from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    AssertRLSEnforcementStartupHealth,
    GenericDatabaseProvider,
    type RLSLiveEnforcementState,
    type RLSLiveIntrospectionOptions,
} from '../GenericDatabaseProvider';
import { BuildRLSFilterCatalogFromMetadata, CompileRLSEntityEnforcementRules, ComputeRLSEntityRuleHash } from '../rlsEnforcementDriver';

class StartupSafetyTestProvider extends GenericDatabaseProvider {
    public LiveState: RLSLiveEnforcementState = {
        LoginName: 'mj_api_svc',
        LoginExempt: false,
        ActivePolicyCount: 0,
        PolicyHashes: new Map(),
        ViewHashes: new Map(),
        ExistingIndexSignatures: new Set(),
    };
    private _entities: EntityInfo[] = [];
    private _filters: RowLevelSecurityFilterInfo[] = [];
    private _sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });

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
        return this._sysUser;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return `[${schemaName}].[${objectName}]`;
    }
    public LastIntrospectionOptions: RLSLiveIntrospectionOptions | undefined;
    protected override async IntrospectLiveRLSEnforcementState(
        _bypassRoleName?: string,
        options?: RLSLiveIntrospectionOptions
    ): Promise<RLSLiveEnforcementState> {
        this.LastIntrospectionOptions = options;
        return this.LiveState;
    }
    public override async ExecuteSQL<T>(): Promise<Array<T>> {
        return [];
    }
}

function makeSensitiveConversationEntity(): { entity: EntityInfo; filter: RowLevelSecurityFilterInfo } {
    const entityId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const roleId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const filterId = 'cccccccc-3333-4333-8333-333333333333';
    const filter = new RowLevelSecurityFilterInfo({
        ID: filterId,
        Name: 'OwnerOnly',
        FilterText: "UserID = '{{UserID}}'",
    });
    const entity = new EntityInfo({
        ID: entityId,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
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
                EntityID: entityId,
                RoleID: roleId,
                CanRead: true,
                ReadRLSFilterID: filterId,
            }),
        ],
        configurable: true,
    });
    return { entity, filter };
}

describe('VerifyRLSEnforcementRuntimeHealth startup safety guards (#7528)', () => {
    it('flags misconfigured when active policies exist while mode=off even if PolicyHashes is empty due to CatalogWarning', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity, filter } = makeSensitiveConversationEntity();
        provider.SetTestMetadata([entity], [filter]);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
        provider.LiveState = {
            LoginName: 'MJ_Connect',
            LoginExempt: false,
            ActivePolicyCount: 64,
            PolicyHashes: new Map(),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
            CatalogWarning: 'lacks VIEW DEFINITION',
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.ActivePolicyCount).toBe(64);
        expect(report.Status).toBe('misconfigured');
        expect(report.Errors.some((e) => e.includes('64 active MJ RLS polic(ies)') && e.includes('0 rows'))).toBe(true);
        expect(report.FixHint).toContain('mj rls reconcile --mode off');
    });

    it('surfaces HasElevatedDDLPrivilege on report and marks status degraded so verified-native optimization stays disabled', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity, filter } = makeSensitiveConversationEntity();
        provider.SetTestMetadata([entity], [filter]);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        provider.LiveState = {
            LoginName: 'dbo',
            LoginExempt: false,
            ActivePolicyCount: 1,
            PolicyHashes: new Map([['__mj.conversation', null]]),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
            HasElevatedDDLPrivilege: true,
            ElevatedDDLPrivilegeReason: "SQL Server 'db_owner'/'dbo' database ownership",
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.HasElevatedDDLPrivilege).toBe(true);
        expect(report.ElevatedDDLPrivilegeReason).toContain('db_owner');
        expect(report.Status).not.toBe('healthy');
        expect(report.Warnings.some((w) => w.includes("login 'dbo'") && w.includes('db_owner'))).toBe(true);
    });

    it('allows startup when mode=off has an entityOverride=on (stamping active and policy exists)', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity, filter } = makeSensitiveConversationEntity();
        provider.SetTestMetadata([entity], [filter]);
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'off',
            EntityOverrides: { 'MJ: Conversations': 'on' },
        });
        expect(provider.EnableRLSSessionStamping).toBe(true);
        provider.LiveState = {
            LoginName: 'MJ_Connect',
            LoginExempt: false,
            ActivePolicyCount: 1,
            PolicyHashes: new Map([['__mj.conversation', null]]),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.ActivePolicyCount).toBe(1);
        expect(report.UnexpectedPolicyTables).toEqual([]);
        expect(() =>
            AssertRLSEnforcementStartupHealth(report, {
                Mode: 'off',
                EnableRLSSessionStamping: provider.EnableRLSSessionStamping,
                StrictStartupCheck: true,
                BypassRoleName: 'mj_rls_bypass',
            })
        ).not.toThrow();
    });

    it('throws FATAL when active policies exist and EnableRLSSessionStamping is false even if Mode=sensitive', () => {
        const logError = vi.fn();
        expect(() =>
            AssertRLSEnforcementStartupHealth(
                {
                    Status: 'misconfigured',
                    Mode: 'sensitive',
                    ActivePolicyCount: 3,
                    MissingEntities: [],
                    UnexpectedPolicyTables: [],
                    DriftedEntities: [],
                    LoginName: 'MJ_Connect',
                    LoginExempt: false,
                    UnstampedProbeRan: false,
                    UnstampedProbePassed: false,
                    UnstampedProbeStatus: 'skipped',
                    Errors: ['3 active policies'],
                    Warnings: [],
                },
                {
                    Mode: 'sensitive',
                    EnableRLSSessionStamping: false,
                    StrictStartupCheck: false,
                    BypassRoleName: 'mj_rls_bypass',
                },
                logError
            )
        ).toThrow(/FATAL regardless of strictStartupCheck[\s\S]*3 active MJ RLS polic\(ies\)/);
    });

    it('refuses startup on CatalogWarning under StrictStartupCheck=true and warns when StrictStartupCheck=false', () => {
        const report = {
            Status: 'degraded' as const,
            Mode: 'sensitive' as const,
            ActivePolicyCount: 0,
            MissingEntities: [],
            UnexpectedPolicyTables: [],
            DriftedEntities: [],
            LoginName: 'MJ_Connect',
            LoginExempt: false,
            UnstampedProbeRan: false,
            UnstampedProbePassed: false,
            UnstampedProbeStatus: 'skipped' as const,
            Errors: [],
            Warnings: ['lacks VIEW DEFINITION on [__mj]'],
            CatalogWarning: "SQL Server login 'MJ_Connect' lacks VIEW DEFINITION on schema(s) [__mj].",
            FixHint: 'Run `GRANT VIEW DEFINITION ON SCHEMA::[__mj] TO [MJ_Connect];`',
        };

        expect(() =>
            AssertRLSEnforcementStartupHealth(report, {
                Mode: 'sensitive',
                EnableRLSSessionStamping: true,
                StrictStartupCheck: true,
                BypassRoleName: 'mj_rls_bypass',
            })
        ).toThrow(/MJAPI startup refused: RLS catalog inspection cannot verify database security policies[\s\S]*VIEW DEFINITION/);

        const logError = vi.fn();
        expect(() =>
            AssertRLSEnforcementStartupHealth(
                report,
                {
                    Mode: 'sensitive',
                    EnableRLSSessionStamping: true,
                    StrictStartupCheck: false,
                    BypassRoleName: 'mj_rls_bypass',
                },
                logError
            )
        ).not.toThrow();
        expect(logError).toHaveBeenCalledTimes(1);
        expect(logError.mock.calls[0][0]).toContain('CRITICAL WARNING');
        expect(logError.mock.calls[0][0]).toContain('VIEW DEFINITION');
    });

    it('reports unreadable non-core schema visibility explicitly instead of blaming MissingEntities / mj rls reconcile', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity: convEntity, filter } = makeSensitiveConversationEntity();
        const customEntityId = 'dddddddd-4444-4444-8444-444444444444';
        const customEntity = new EntityInfo({
            ID: customEntityId,
            Name: 'Tickets',
            SchemaName: 'acme',
            BaseTable: 'Ticket',
            BaseView: 'vwTickets',
        });
        Object.defineProperty(customEntity, 'Fields', {
            value: [
                { Name: 'ID', IsVirtual: false, IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
                { Name: 'UserID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            ],
            configurable: true,
        });
        Object.defineProperty(customEntity, 'Permissions', {
            value: [
                new EntityPermissionInfo({
                    EntityID: customEntityId,
                    RoleID: 'bbbbbbbb-2222-4222-8222-222222222222',
                    CanRead: true,
                    ReadRLSFilterID: filter.ID,
                }),
            ],
            configurable: true,
        });

        const catalog = BuildRLSFilterCatalogFromMetadata([convEntity, customEntity]);
        const filtersById = new Map([[filter.ID.toLowerCase(), filter]]);
        const convRules = CompileRLSEntityEnforcementRules(
            convEntity,
            convEntity.Permissions,
            filtersById,
            catalog,
            'sqlserver',
            [convEntity, customEntity]
        );
        const convHash = ComputeRLSEntityRuleHash(convRules, 'mj_rls_bypass');

        provider.SetTestMetadata([convEntity, customEntity], [filter]);
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'sensitive',
            EntityOverrides: { Tickets: 'on' },
        });
        provider.LiveState = {
            LoginName: 'MJ_Connect',
            LoginExempt: false,
            ActivePolicyCount: 1,
            PolicyHashes: new Map([['__mj.conversation', convHash]]),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
            UnreadableSchemas: ['acme'],
            CatalogWarning: "SQL Server login 'MJ_Connect' lacks VIEW DEFINITION on schema(s) [acme].",
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.Status).toBe('misconfigured');
        expect(report.MissingEntities).toEqual([]);
        expect(report.DriftedEntities).toEqual([]);
        expect(report.Errors.some((e) => e.includes('schema(s) [acme]') && e.includes('Tickets') && e.includes('VIEW DEFINITION'))).toBe(true);
        expect(report.FixHint).toContain('GRANT VIEW DEFINITION ON SCHEMA::[acme] TO [MJ_Connect];');
        expect(report.FixHint).not.toContain('mj rls reconcile');
    });

    describe('which schemas the catalog check inspects', () => {
        function makeEntity(name: string, schema: string, extra: { VirtualEntity?: boolean; ExternalDataSourceID?: string } = {}): EntityInfo {
            const e = new EntityInfo({ ID: `eeeeeeee-0000-4000-8000-${name.padStart(12, '0')}`, Name: name, SchemaName: schema, BaseTable: name, BaseView: `vw${name}` });
            Object.assign(e, extra);
            Object.defineProperty(e, 'Fields', { value: [], configurable: true });
            Object.defineProperty(e, 'Permissions', { value: [], configurable: true });
            return e;
        }

        function setUp(rollout: Parameters<GenericDatabaseProvider['ConfigureRLSEnforcementRollout']>[0]): StartupSafetyTestProvider {
            const provider = new StartupSafetyTestProvider();
            const { entity, filter } = makeSensitiveConversationEntity();
            provider.SetTestMetadata(
                [
                    entity,
                    makeEntity('Ticket', 'acme'),
                    makeEntity('Snow', 'snowflake_db', { ExternalDataSourceID: 'ffffffff-0000-4000-8000-000000000001' }),
                    makeEntity('Virt', 'virtual_schema', { VirtualEntity: true }),
                ],
                [filter]
            );
            provider.ConfigureRLSEnforcementRollout(rollout);
            return provider;
        }

        it('inspects every schema holding a stored entity when stamping is off, so a leftover policy in a custom schema is not missed', async () => {
            const provider = setUp({ Mode: 'off' });
            expect(provider.EnableRLSSessionStamping).toBe(false);
            await provider.VerifyRLSEnforcementRuntimeHealth();
            expect([...(provider.LastIntrospectionOptions?.TargetSchemas ?? [])].sort()).toEqual(['__mj', 'acme']);
        });

        it('inspects only the schemas of enforced entities when stamping is on', async () => {
            const provider = setUp({ Mode: 'sensitive' });
            expect(provider.EnableRLSSessionStamping).toBe(true);
            await provider.VerifyRLSEnforcementRuntimeHealth();
            expect(provider.LastIntrospectionOptions?.TargetSchemas).toEqual(['__mj']);
        });
    });
});
