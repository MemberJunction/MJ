import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RegisterClassEx } from '@memberjunction/global';
import { ProviderBase } from '../generic/providerBase';
import { WellKnownUserSource } from '../generic/wellKnownUserSource';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import { AllMetadata, IMetadataProvider, ProviderType, RunViewResult } from '../generic/interfaces';
import { RunViewParams } from '../views/runView';

const SYSTEM_USER = { ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', Name: 'System', Email: 'system@memberjunction.com' } as unknown as UserInfo;
const RESTRICTED_USER = { ID: 'aaaaaaaa-1111-2222-3333-444444444444', Name: 'Restricted', Email: 'restricted@example.com' } as unknown as UserInfo;

const ORDERS_ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const FIELD_CUSTOMER_ID = '22222222-2222-2222-2222-222222222201';
const IDX_ID = '33333333-3333-3333-3333-333333333301';

let systemUserBehavior: 'system' | 'null' = 'system';

@RegisterClassEx(WellKnownUserSource, { priority: 20, skipNullKeyWarning: true })
class TestProviderWellKnownUserSource extends WellKnownUserSource {
    public override async GetSystemUser(_provider: IMetadataProvider): Promise<UserInfo | null> {
        return systemUserBehavior === 'system' ? SYSTEM_USER : null;
    }
}

class StubIndexProvider extends ProviderBase {
    public ProviderTypeValue: ProviderType = ProviderType.Database;
    public RunViewsCalls: Array<{ params: RunViewParams[]; contextUser?: UserInfo }> = [];
    public NextRunViewsResult: () => Promise<RunViewResult[]>;

    constructor() {
        super();
        this.NextRunViewsResult = async () => [
            {
                Success: true,
                Results: [
                    {
                        ID: IDX_ID,
                        EntityID: ORDERS_ENTITY_ID,
                        Name: 'IX_Orders_CustomerID',
                        IndexType: 'BTree',
                        NativeType: 'NONCLUSTERED',
                        IsUnique: false,
                        IsPrimaryKey: false,
                        IsClustered: false,
                        FilterDefinition: null,
                        HasExpressions: false,
                        Source: 'Database',
                        Status: 'Active',
                        Description: null,
                    },
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            } as unknown as RunViewResult,
            {
                Success: true,
                Results: [
                    {
                        ID: '44444444-4444-4444-4444-444444444401',
                        EntityIndexID: IDX_ID,
                        EntityFieldID: FIELD_CUSTOMER_ID,
                        Expression: null,
                        Sequence: 1,
                        Role: 'Key',
                        SortDirection: 'ASC',
                    },
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            } as unknown as RunViewResult,
        ];
    }

    public get ProviderType(): ProviderType {
        return this.ProviderTypeValue;
    }

    public SeedMetadata(currentUser: UserInfo | null = null): EntityInfo {
        const orders = new EntityInfo({
            ID: ORDERS_ENTITY_ID,
            Name: 'Orders',
            SchemaName: 'dbo',
            BaseTable: 'Orders',
            EntityFields: [{ ID: FIELD_CUSTOMER_ID, EntityID: ORDERS_ENTITY_ID, Name: 'CustomerID', Sequence: 1 }],
        });
        const indicesEntity = new EntityInfo({
            ID: '11111111-1111-1111-1111-111111111190',
            Name: 'MJ: Entity Indices',
            SchemaName: '__mj',
            BaseTable: 'EntityIndex',
            EntityFields: [],
        });
        const indexFieldsEntity = new EntityInfo({
            ID: '11111111-1111-1111-1111-111111111191',
            Name: 'MJ: Entity Index Fields',
            SchemaName: '__mj',
            BaseTable: 'EntityIndexField',
            EntityFields: [],
        });
        const md = new AllMetadata();
        md.AllEntities = [orders, indicesEntity, indexFieldsEntity];
        md.CurrentUser = currentUser;
        this.UpdateLocalMetadata(md);
        return orders;
    }

    public override async RunViews<T = Record<string, unknown>>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        this.RunViewsCalls.push({ params, contextUser });
        return (await this.NextRunViewsResult()) as unknown as RunViewResult<T>[];
    }

    // Minimal abstract stubs not exercised by EnsureEntityIndexesLoaded
    protected async GetCurrentUser(): Promise<UserInfo> { return SYSTEM_USER; }
    protected get AllowRefresh(): boolean { return false; }
    public get DatabaseConnection(): unknown { return null; }
    public get InstanceConnectionString(): string { return 'mssql://test/entity-indexes'; }
    public async Config(): Promise<boolean> { return true; }
    protected async InternalRunView(): Promise<RunViewResult> { throw new Error('unused'); }
    protected async InternalRunViews(): Promise<RunViewResult[]> { throw new Error('unused'); }
    protected async InternalRunQuery(): Promise<never> { throw new Error('unused'); }
    protected async InternalRunQueries(): Promise<never> { throw new Error('unused'); }
    protected async InternalExecuteQueryFromSpec(): Promise<never> { throw new Error('unused'); }
    public async Load(): Promise<Record<string, unknown>> { return {}; }
    public async Save(): Promise<Record<string, unknown>> { return {}; }
    public async Delete(): Promise<boolean> { return true; }
    public async GetRecordChanges(): Promise<never[]> { return []; }
    public async GetEntityRecordName(): Promise<string> { return ''; }
    public async GetEntityRecordNames(): Promise<never[]> { return []; }
    public async GetDatasetByName(): Promise<never> { throw new Error('unused'); }
    public async GetDatasetStatusByName(): Promise<never> { throw new Error('unused'); }
    public async ExecuteGQL(): Promise<never> { throw new Error('unused'); }
    public async GetRecordDependencies(): Promise<never[]> { return []; }
    public async GetRecordDuplicates(): Promise<never> { throw new Error('unused'); }
    public async MergeRecords(): Promise<never> { throw new Error('unused'); }
    public async CreateTransactionGroup(): Promise<never> { throw new Error('unused'); }
    public async GetEntityDependencies(): Promise<never[]> { return []; }
    public async FullTextSearch(): Promise<never> { throw new Error('unused'); }
    public async SearchEntities(): Promise<never> { throw new Error('unused'); }
    public async InvokeRemoteOperation(): Promise<never> { throw new Error('unused'); }
}

describe('ProviderBase.EnsureEntityIndexesLoaded (Finding 285)', () => {
    const savedCooldown = ProviderBase.EntityIndexesFailureCooldownMs;

    beforeEach(() => {
        systemUserBehavior = 'system';
        ProviderBase.EntityIndexesFailureCooldownMs = 30000;
    });

    afterEach(() => {
        ProviderBase.EntityIndexesFailureCooldownMs = savedCooldown;
        vi.restoreAllMocks();
    });

    it('loads index metadata as the MJ system user on Database providers even when first called by a restricted user', async () => {
        const provider = new StubIndexProvider();
        provider.ProviderTypeValue = ProviderType.Database;
        const orders = provider.SeedMetadata(null);

        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);

        expect(provider.EntityIndexesLoaded).toBe(true);
        expect(provider.RunViewsCalls).toHaveLength(1);
        expect(provider.RunViewsCalls[0].contextUser?.ID).toBe(SYSTEM_USER.ID);
        expect(orders.Indexes).toHaveLength(1);
        expect(orders.Indexes[0].Name).toBe('IX_Orders_CustomerID');
        expect(orders.Indexes[0].KeyFields).toHaveLength(1);

        // Subsequent calls are zero-cost no-ops
        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);
        expect(provider.RunViewsCalls).toHaveLength(1);
    });

    it('uses caller contextUser on Network providers', async () => {
        const provider = new StubIndexProvider();
        provider.ProviderTypeValue = ProviderType.Network;
        provider.SeedMetadata(RESTRICTED_USER);

        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);

        expect(provider.EntityIndexesLoaded).toBe(true);
        expect(provider.RunViewsCalls).toHaveLength(1);
        expect(provider.RunViewsCalls[0].contextUser?.ID).toBe(RESTRICTED_USER.ID);
    });

    it('remembers a failed load during cooldown to avoid retry storms, then recovers after cooldown or metadata refresh', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const provider = new StubIndexProvider();
        provider.ProviderTypeValue = ProviderType.Database;
        provider.SeedMetadata(null);

        let shouldFail = true;
        const okLoader = provider.NextRunViewsResult;
        provider.NextRunViewsResult = async () => {
            if (shouldFail) {
                return [
                    { Success: false, Results: [], ErrorMessage: 'transient db timeout' } as unknown as RunViewResult,
                    { Success: false, Results: [], ErrorMessage: 'transient db timeout' } as unknown as RunViewResult,
                ];
            }
            return okLoader();
        };

        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);
        expect(provider.EntityIndexesLoaded).toBe(false);
        expect(provider.RunViewsCalls).toHaveLength(1);
        expect(errorSpy).toHaveBeenCalled();

        // Immediate retry within cooldown does NOT hammer RunViews again
        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);
        expect(provider.RunViewsCalls).toHaveLength(1);

        // Once backend recovers and metadata refreshes (or cooldown elapses), load succeeds cleanly
        shouldFail = false;
        const refreshedOrders = provider.SeedMetadata(null);
        await provider.EnsureEntityIndexesLoaded(RESTRICTED_USER);
        expect(provider.EntityIndexesLoaded).toBe(true);
        expect(provider.RunViewsCalls).toHaveLength(2);
        expect(refreshedOrders.Indexes).toHaveLength(1);
    });

    it('restores a legacy metadata snapshot whose entity objects have no Indexes field without throwing (Finding 292)', () => {
        const provider = new StubIndexProvider();
        const legacySnapshot = {
            AllEntities: [
                {
                    ID: ORDERS_ENTITY_ID,
                    Name: 'Orders',
                    SchemaName: 'dbo',
                    BaseTable: 'Orders',
                },
            ],
            AllApplications: [],
            AllRoles: [],
            AllRowLevelSecurityFilters: [],
            AllAuditLogTypes: [],
            AllAuthorizations: [],
            AllQueryCategories: [],
            AllQueries: [],
            AllQueryFields: [],
            AllQueryPermissions: [],
            AllQueryParameters: [],
            AllQueryEntities: [],
            AllQuerySQLs: [],
            AllLibraries: [],
            AllExplorerNavigationItems: [],
            AllEntityFieldValueLists: [],
            AllEntityFieldValues: [],
            CurrentUser: SYSTEM_USER,
        } as unknown as AllMetadata;

        expect(() => (provider as unknown as { UpdateLocalMetadata: (m: AllMetadata) => void }).UpdateLocalMetadata(legacySnapshot)).not.toThrow();
        expect(provider.EntityIndexesLoaded).toBe(false);
    });
});
