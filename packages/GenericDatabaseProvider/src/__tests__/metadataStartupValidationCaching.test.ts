import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase.js';

const { validateRLSMockState } = vi.hoisted(() => ({
    validateRLSMockState: {
        calls: 0,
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
            return actual.ValidateRLSRolloutAtStartup(entities, filters, rolloutConfig, platform, warnFn);
        },
    };
});

import {
    DatabasePlatform,
    DeleteSQLResult,
    EntityInfo,
    EntityPermissionInfo,
    ProviderBase,
    ProviderConfigDataBase,
    RegisterPostRunViewProtectedEntity,
    RowLevelSecurityFilterInfo,
    SaveSQLResult,
} from '@memberjunction/core';
import { MJQueryEntityExtended, MJQueryPermissionEntity, QueryEngine } from '@memberjunction/core-entities';
import { ClientClauseScreen } from '../clientClauseScreen.js';

class StartupCachingTestProvider extends GenericDatabaseProviderTestBase {
    constructor(private readonly platform: DatabasePlatform = 'sqlserver') {
        super();
    }

    override get PlatformKey(): DatabasePlatform { return this.platform; }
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

function buildConvEntity(permissionFilterId?: string): EntityInfo {
    return new EntityInfo({
        ID: CONV_ID,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
        Permissions: [
            new EntityPermissionInfo({
                EntityID: CONV_ID,
                RoleID: ROLE_UI,
                CanRead: true,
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
        vi.spyOn(ProviderBase.prototype, 'Config').mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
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

        // RLS filter text changes: signature differs -> re-validates automatically
        provider.SeedFilters([
            new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Own', FilterText: "ID = '{{UserID}}'" }),
        ]);
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(3);

        // Subsequent unchanged Config() skips again
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(3);

        // Explicit ConfigureRLSEnforcementRollout invalidates signature -> next Config() re-validates
        provider.ConfigureRLSEnforcementRollout({ Mode: 'all', AllowBootstrapEntities: true });
        await provider.Config(new ProviderConfigDataBase({}));
        expect(validateRLSMockState.calls).toBe(4);

        // Direct explicit call always runs even when unchanged
        provider.ValidateRLSEnforcementRolloutAtStartup();
        expect(validateRLSMockState.calls).toBe(5);
    });

    it('deduplicates LogUnscopedProtectedEntityQueriesAtStartup across fresh provider instances until protected queries/entities change', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        const scanSpy = vi.spyOn(ClientClauseScreen, 'FindPostRunViewProtectedEntities');
        let currentQueries: MJQueryEntityExtended[] = [
            makeApprovedQuery('q-audit-cache-1', 'ApprovedProtectedReportA', 'SELECT ID FROM __mj.vwConversations'),
        ];
        const stubQueryEngine = Object.defineProperty(
            Object.create(QueryEngine.prototype) as QueryEngine,
            'Queries',
            { get: () => currentQueries, configurable: true }
        );
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue(stubQueryEngine);

        const entities = [buildConvEntity()];

        const providerA = new StartupCachingTestProvider('postgresql');
        providerA.SeedEntities(entities);
        await providerA.Config(new ProviderConfigDataBase({}));
        const callsAfterA = scanSpy.mock.calls.length;
        expect(callsAfterA).toBe(1);

        // Fresh secondary provider (e.g., 5s ScheduledJobsService tick) with identical metadata + queries skips re-parsing
        const providerB = new StartupCachingTestProvider('postgresql');
        providerB.SeedEntities(entities);
        await providerB.Config(new ProviderConfigDataBase({}));
        expect(scanSpy.mock.calls.length).toBe(callsAfterA);

        // Mutating Approved query list triggers re-audit once
        currentQueries = [
            ...currentQueries,
            makeApprovedQuery('q-audit-cache-2', 'ApprovedProtectedReportB', 'SELECT ID FROM __mj.vwConversations'),
        ];
        const providerC = new StartupCachingTestProvider('postgresql');
        providerC.SeedEntities(entities);
        await providerC.Config(new ProviderConfigDataBase({}));
        expect(scanSpy.mock.calls.length).toBe(callsAfterA + 2);

        // Next fresh provider skips again once cached
        const providerD = new StartupCachingTestProvider('postgresql');
        providerD.SeedEntities(entities);
        await providerD.Config(new ProviderConfigDataBase({}));
        expect(scanSpy.mock.calls.length).toBe(callsAfterA + 2);

        // Explicit calls with warnFn/queries always run directly
        const logged: string[] = [];
        providerD.LogUnscopedProtectedEntityQueriesAtStartup(currentQueries, (msg) => logged.push(msg));
        expect(logged).toHaveLength(1);
    });
});
