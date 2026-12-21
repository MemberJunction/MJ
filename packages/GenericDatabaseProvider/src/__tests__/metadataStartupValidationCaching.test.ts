import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase.js';

const { validateRLSMockState } = vi.hoisted(() => ({
    validateRLSMockState: {
        calls: 0,
        throwMessage: null as string | null,
    },
}));

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

vi.mock('../rlsEnforcementDriver.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../rlsEnforcementDriver.js')>();
    return {
        ...actual,
        ValidateRLSRolloutAtStartup: (
            entities: Parameters<typeof actual.ValidateRLSRolloutAtStartup>[0],
            filters: Parameters<typeof actual.ValidateRLSRolloutAtStartup>[1],
            rolloutConfig: Parameters<typeof actual.ValidateRLSRolloutAtStartup>[2],
            platform: Parameters<typeof actual.ValidateRLSRolloutAtStartup>[3],
            warnFn?: Parameters<typeof actual.ValidateRLSRolloutAtStartup>[4]
        ) => {
            validateRLSMockState.calls++;
            if (validateRLSMockState.throwMessage) {
                throw new Error(validateRLSMockState.throwMessage);
            }
            return actual.ValidateRLSRolloutAtStartup(entities, filters, rolloutConfig, platform, warnFn);
        },
    };
});

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityAlternateBaseViewInfo,
    EntityInfo,
    EntityPermissionInfo,
    ProviderBase,
    ProviderConfigDataBase,
    RegisterPostRunViewProtectedEntity,
    RowLevelSecurityFilterInfo,
    SaveSQLResult,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { MJQueryEntityExtended, MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';
import { ClientClauseScreen } from '../clientClauseScreen.js';

class StartupCachingTestProvider extends GenericDatabaseProviderTestBase {
    constructor(
        private readonly platform: DatabasePlatform = 'sqlserver',
        private connectionStringOrThrow: string | (() => string) = 'mssql://localhost:1433/test_default'
    ) {
        super();
    }

    override get PlatformKey(): DatabasePlatform { return this.platform; }
    override get InstanceConnectionString(): string {
        return typeof this.connectionStringOrThrow === 'function'
            ? this.connectionStringOrThrow()
            : this.connectionStringOrThrow;
    }
    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    private seededEntities: EntityInfo[] = [];
    private seededFilters: RowLevelSecurityFilterInfo[] = [];

    public SeedEntities(entities: EntityInfo[]): void { this.seededEntities = entities; }
    public SeedFilters(filters: RowLevelSecurityFilterInfo[]): void { this.seededFilters = filters; }
    public override get Entities(): EntityInfo[] { return this.seededEntities; }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] { return this.seededFilters; }
}

const MODELS_ID = 'FD238F34-2837-EF11-86D4-6045BDEE16E6';
const CONV_ID = 'E0000000-0000-0000-0000-0000000000C1';
const ROLE_UI = 'R0000000-0000-0000-0000-000000000001';
const FILTER_ID = 'F0000000-0000-0000-0000-000000000001';
const GLOBAL_AUDIT_CACHE_KEY = 'MJ_GenericDatabaseProvider_ProtectedQueryAuditByScope';

function buildModelsEntity(userViewMaxRows: number | null): EntityInfo {
    return new EntityInfo({
        ID: MODELS_ID,
        Name: 'MJ: AI Models',
        SchemaName: '__mj',
        BaseTable: 'AIModel',
        BaseView: 'vwAIModels',
        UserViewMaxRows: userViewMaxRows,
        Fields: [{ ID: 'f-m1', EntityID: MODELS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
}

function buildConvEntity(
    permissionFilterId?: string,
    options?: {
        baseView?: string;
        altViews?: Array<Partial<EntityAlternateBaseViewInfo>>;
        permType?: 'Allow' | 'Deny';
        canUpdate?: boolean;
    }
): EntityInfo {
    return new EntityInfo({
        ID: CONV_ID,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: options?.baseView ?? 'vwConversations',
        EntityAlternateBaseViews: options?.altViews,
        Permissions: [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                Type: options?.permType ?? 'Allow',
                CanRead: true,
                CanUpdate: options?.canUpdate ?? false,
                ...(permissionFilterId ? { ReadRLSFilterID: permissionFilterId } : {}),
            }),
        ],
        Fields: [
            { ID: 'f-c1', EntityID: CONV_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'f-c2', EntityID: CONV_ID, Sequence: 2, Name: 'UserID', Type: 'uniqueidentifier' },
        ],
    });
}

function makeApprovedQuery(id: string, name: string, sql: string): MJQueryEntityExtended {
    const q = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
    Object.defineProperties(q, {
        ID: { value: id, enumerable: true, configurable: true },
        Name: { value: name, enumerable: true, configurable: true },
        SQL: { value: sql, enumerable: true, configurable: true },
        Status: { value: 'Approved', enumerable: true, configurable: true },
        SecurityMode: { value: 'Invoker', enumerable: true, configurable: true },
        ExternalDataSourceID: { value: null, enumerable: true, configurable: true },
        Permissions: { value: [] as MJQueryPermissionEntity[], enumerable: true, configurable: true },
        QueryPermissions: { value: [] as MJQueryPermissionEntity[], enumerable: true, configurable: true },
        QueryEntities: { value: [], enumerable: true, configurable: true },
        GetPlatformSQL: { value: () => sql, configurable: true },
    });
    return q;
}

describe('GenericDatabaseProvider startup validation & query audit caching on Config/Refresh', () => {
    beforeEach(() => {
        validateRLSMockState.calls = 0;
        validateRLSMockState.throwMessage = null;
        const store = MJGlobal.Instance.GetGlobalObjectStore();
        if (store && GLOBAL_AUDIT_CACHE_KEY in store) {
            delete store[GLOBAL_AUDIT_CACHE_KEY];
        }
        vi.spyOn(ProviderBase.prototype, 'Config').mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('compares canonical rollout settings and preserves the complete validation check on changes', async () => {
        const provider = new StartupCachingTestProvider('sqlserver');
        provider.SeedEntities([buildModelsEntity(null), buildConvEntity(FILTER_ID)]);
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "UserID = '{{UserID}}'" }),
        ]);
        const run = () => provider.Config(new ProviderConfigDataBase({}));
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'sensitive', EntityOverrides: { 'MJ: AI Models': 'off', 'MJ: Conversations': 'on' },
        });
        await run();
        expect(validateRLSMockState.calls).toBe(1);
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'sensitive', AllowBootstrapEntities: false,
            EntityOverrides: { 'MJ: Conversations': 'on', 'MJ: AI Models': 'off' },
        });
        await run();
        expect(validateRLSMockState.calls).toBe(1);
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'sensitive', EntityOverrides: { 'MJ: Conversations': 'off', 'MJ: AI Models': 'off' },
        });
        await run();
        expect(validateRLSMockState.calls).toBe(2);
        provider.ConfigureRLSEnforcementRollout({
            Mode: 'sensitive', AllowBootstrapEntities: true,
            EntityOverrides: { 'MJ: Conversations': 'off', 'MJ: AI Models': 'off' },
        });
        await run();
        expect(validateRLSMockState.calls).toBe(3);
    });

    it('skips redundant ValidateRLSRolloutAtStartup across metadata-only Config refreshes and re-validates on RLS changes', async () => {
        const provider = new StartupCachingTestProvider('sqlserver');
        provider.SeedEntities([buildModelsEntity(null), buildConvEntity(FILTER_ID)]);
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "UserID = '{{UserID}}'" }),
        ]);

        // Simulate MJServer startup explicit validation after ConfigureRLSEnforcementRollout
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        provider.ValidateRLSEnforcementRolloutAtStartup();
        expect(validateRLSMockState.calls).toBe(1);

        // Metadata-only Config() refresh (UserViewMaxRows: null -> 3) + equivalent ConfigureRLSEnforcementRollout
        // (as SQLServerDataProvider.Config performs after super.Config): RLS inputs unchanged -> 0 extra validations
        provider.SeedEntities([buildModelsEntity(3), buildConvEntity(FILTER_ID)]);
        await provider.Config(new ProviderConfigDataBase({}));
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive', EntityOverrides: {} });
        expect(validateRLSMockState.calls).toBe(1);

        // Repeated Config() refresh with reordered filter/permission arrays: still 0 extra validations
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: 'F0000000-0000-0000-0000-000000000002', Name: 'All', FilterText: '1 = 1' }),
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "UserID = '{{UserID}}'" }),
        ]);
        const convReordered = buildConvEntity(FILTER_ID);
        convReordered.Permissions.push(
            new EntityPermissionInfo({ EntityID: CONV_ID, RoleID: 'R0000000-0000-0000-0000-000000000002', CanRead: true })
        );
        provider.SeedEntities([buildModelsEntity(null), convReordered]);
        provider.ValidateRLSEnforcementRolloutAtStartup(); // baseline with 2 filters + 2 permissions
        expect(validateRLSMockState.calls).toBe(2);

        convReordered.Permissions.reverse();
        provider.SeedFilters([...provider.RowLevelSecurityFilters].reverse());
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(2);

        // Permission changes must trigger re-validation: *RLSFilterID swap, Can* flag toggle, and Type ('Allow' -> 'Deny')
        provider.SeedEntities([buildModelsEntity(null), buildConvEntity('F0000000-0000-0000-0000-000000000002')]);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(3);

        provider.SeedEntities([buildModelsEntity(null), buildConvEntity('F0000000-0000-0000-0000-000000000002', { canUpdate: true })]);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(4);

        provider.SeedEntities([buildModelsEntity(null), buildConvEntity(FILTER_ID, { permType: 'Deny', canUpdate: true })]);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(5);

        // RLS filter text changes: signature differs -> re-validates automatically
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "ID = '{{UserID}}'" }),
        ]);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(6);

        // Subsequent unchanged Config() skips again
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(6);

        // A validation that throws is NOT cached: calling Config() again with identical metadata throws again
        validateRLSMockState.throwMessage = 'Invalid RLS configuration';
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "Broken = '{{UserID}}'" }),
        ]);
        await expect(provider.Config(new ProviderConfigDataBase({}))).rejects.toThrow('Invalid RLS configuration');
        expect(validateRLSMockState.calls).toBe(7);

        await expect(provider.Config(new ProviderConfigDataBase({}))).rejects.toThrow('Invalid RLS configuration');
        expect(validateRLSMockState.calls).toBe(8);

        // Once the error condition clears, Config() succeeds and caches cleanly again
        validateRLSMockState.throwMessage = null;
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(9);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(9);

        // Toggling rollout Mode 'off' clears lastValidatedRLSSignature so re-enabling re-validates
        provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(9);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(10);

        // Explicit ConfigureRLSEnforcementRollout with changed settings invalidates signature -> next Config() re-validates
        provider.ConfigureRLSEnforcementRollout({ Mode: 'all', AllowBootstrapEntities: true });
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(11);

        // Direct explicit call always runs even when unchanged
        provider.ValidateRLSEnforcementRolloutAtStartup();
        expect(validateRLSMockState.calls).toBe(12);
    });

    it('tracks query/entity changes on a long-lived provider, resets on empty, isolates by connection, and deduplicates identical secondary ticks', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        const scanSpy = vi.spyOn(ClientClauseScreen, 'FindPostRunViewProtectedEntities');
        const queryA = makeApprovedQuery('q-audit-cache-1', 'ApprovedProtectedReportA', 'SELECT ID FROM __mj.vwConversations');
        const queryB = makeApprovedQuery('q-audit-cache-2', 'ApprovedProtectedReportB', 'SELECT ID FROM __mj.vwConversationsAlt');
        let currentQueries: MJQueryEntityExtended[] = [queryA];
        const stubQueryEngine = Object.defineProperty(
            Object.create(QueryEngine.prototype) as QueryEngine,
            'Queries',
            { get: () => currentQueries, configurable: true }
        );
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue(stubQueryEngine);

        // (a) Long-lived primary provider skips when unchanged, then re-audits on Config() after query mutation
        const primaryDbA = new StartupCachingTestProvider('sqlserver', 'mssql://localhost:1433/dbA');
        primaryDbA.SeedEntities([buildConvEntity()]);
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(1);

        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(1);

        // Fresh secondary provider on the SAME DB skips identical audit
        const secondaryDbA = new StartupCachingTestProvider('sqlserver', 'mssql://localhost:1433/dbA');
        secondaryDbA.SeedEntities([buildConvEntity()]);
        await secondaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(1);

        // (d) Distinct connection string on the same platform MUST NOT suppress audit
        const primaryDbB = new StartupCachingTestProvider('sqlserver', 'mssql://localhost:1433/dbB');
        primaryDbB.SeedEntities([buildConvEntity()]);
        await primaryDbB.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(2);

        // Mutating Approved query list triggers re-audit on the SAME long-lived provider
        currentQueries = [queryA, queryB];
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(4);

        // Repeating unchanged Config() on the same provider skips again
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(4);

        // (b) Mutating protected entity BaseView / AlternateBaseViews triggers re-audit on the same provider
        primaryDbA.SeedEntities([
            buildConvEntity(undefined, {
                baseView: 'vwConversations',
                altViews: [
                    {
                        ID: 'abv-conv-1',
                        EntityID: CONV_ID,
                        Name: 'AltConversations',
                        SchemaName: '__mj',
                        ViewName: 'vwConversationsAlt',
                        Status: 'Active',
                    },
                ],
            }),
        ]);
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(6);

        // (c) Clearing queries clears cached signature so re-adding the exact same query re-audits
        currentQueries = [];
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(6);

        primaryDbA.SeedEntities([buildConvEntity()]);
        currentQueries = [queryA, queryB];
        await primaryDbA.Config(new ProviderConfigDataBase({}));
        expect(scanSpy).toHaveBeenCalledTimes(8);

        // Throwing InstanceConnectionString getter (e.g., uninitialized sql pool) degrades safely without throwing
        const unpooledProvider = new StartupCachingTestProvider('sqlserver', () => {
            throw new TypeError("Cannot read properties of undefined (reading 'config')");
        });
        unpooledProvider.SeedEntities([buildConvEntity()]);
        await expect(unpooledProvider.Config(new ProviderConfigDataBase({}))).resolves.toBe(true);
        expect(scanSpy).toHaveBeenCalledTimes(10);

        // Explicit calls with warnFn/queries always run directly without polluting process cache
        const logged: string[] = [];
        const direct = primaryDbA.LogUnscopedProtectedEntityQueriesAtStartup(currentQueries, (msg) => logged.push(msg));
        expect(direct).toHaveLength(1);
        expect(logged).toHaveLength(1);
    });
});
