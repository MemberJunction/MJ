import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    EntityInfo,
    Metadata,
    RunView,
    type DatabaseProviderBase,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { ComputeContentHash } from '../ContentHash.js';
import { MatchEngine } from '../MatchEngine.js';
import { IntegrationEngine } from '../IntegrationEngine.js';
import { ConnectorFactory } from '../ConnectorFactory.js';
import { BaseIntegrationConnector } from '../BaseIntegrationConnector.js';
import { BaseRESTIntegrationConnector } from '../BaseRESTIntegrationConnector.js';
import { RunOwnershipService } from '../RunOwnershipService.js';
import type { ICompanyIntegrationEntityMap, ICompanyIntegrationFieldMap, MappedRecord } from '../types.js';

const INSTANCE_CODE_COLUMN = '__mj_integration_InstanceCode';
const mockDialect = {
    PlatformKey: 'sqlserver' as const,
    QuoteIdentifier: (n: string) => `[${n}]`,
    QuoteStringLiteral: (v: string) => `'${v.replace(/'/g, "''")}'`,
};

const mockUser = { ID: 'u-1', Name: 'Test User' } as UserInfo;

function makeSharedBlastEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'ent-blast',
        Name: 'Rasa Blasts',
        SchemaName: 'rasa',
        BaseTable: 'Blast',
        BaseView: 'vwBlasts',
        EntityFields: [
            { ID: 'f-1', Name: 'id', Type: 'int', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'f-2', Name: '__mj_integration_InstanceCode', Type: 'nvarchar', Length: 50, Sequence: 2, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'f-3', Name: 'email', Type: 'nvarchar', Length: 255, Sequence: 3, IsPrimaryKey: false, IsVirtual: false },
            { ID: 'f-4', Name: '__mj_integration_LastReconciledAt', Type: 'datetimeoffset', Sequence: 4, IsPrimaryKey: false, IsVirtual: false },
        ],
    });
}

function makeLegacyBlastEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'ent-blast-legacy',
        Name: 'Rasa Legacy Blasts',
        SchemaName: 'rasa',
        BaseTable: 'Blast',
        BaseView: 'vwBlasts',
        EntityFields: [
            { ID: 'f-1', Name: 'id', Type: 'int', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'f-2', Name: 'name', Type: 'nvarchar', Length: 255, Sequence: 2, IsPrimaryKey: false, IsVirtual: false },
        ],
    });
}

describe('Multi-instance runtime isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        IntegrationEngine.ReleaseSchemaMaintenanceLock('rasa');
    });

    it('ComputeContentHash excludes __mj_integration_InstanceCode so backfill does not force re-sync', () => {
        const withoutInstance = ComputeContentHash({ id: '144', name: 'Weekly Digest' });
        const withInstance = ComputeContentHash({
            id: '144',
            name: 'Weekly Digest',
            [INSTANCE_CODE_COLUMN]: 'sidecar',
        });
        expect(withInstance).toBe(withoutInstance);
    });

    it('MatchEngine isolates key-field fallback lookups by __mj_integration_InstanceCode', async () => {
        const entity = makeSharedBlastEntity();
        // Simulate a non-PK entity or partial PK falling back to key fields (email)
        const nonPkEntity = new EntityInfo({
            ID: 'ent-contact',
            Name: 'Rasa Contacts',
            SchemaName: 'rasa',
            BaseTable: 'Contact',
            BaseView: 'vwContacts',
            EntityFields: [
                { ID: 'c-1', Name: 'ID', Type: 'uniqueidentifier', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                { ID: 'c-2', Name: 'email', Type: 'nvarchar', Length: 255, Sequence: 2, IsPrimaryKey: false, IsVirtual: false },
                { ID: 'c-3', Name: '__mj_integration_InstanceCode', Type: 'nvarchar', Length: 50, Sequence: 3, IsPrimaryKey: false, IsVirtual: false },
            ],
        });
        const provider = {
            Entities: [entity, nonPkEntity],
            EntityByName: (n: string) => (n === 'Rasa Contacts' ? nonPkEntity : entity),
            EntityByID: (id: string) => (id === 'ent-contact' ? nonPkEntity : entity),
        } as unknown as IMetadataProvider;

        const capturedFilters: string[] = [];
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async (params) => {
            return params.map(p => {
                if (p.EntityName === 'Rasa Contacts' && p.ExtraFilter) {
                    capturedFilters.push(p.ExtraFilter);
                }
                return { Success: true, Results: [] } as never;
            });
        });

        const matchEngine = new MatchEngine();
        const record: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-1', ObjectType: 'Contact', Fields: { email: 'a@b.com' }, IsDeleted: false },
            MJEntityName: 'Rasa Contacts',
            MappedFields: { email: 'a@b.com' },
            ChangeType: 'Create',
        };
        const entityMap = {
            ID: 'em-1',
            CompanyIntegrationID: 'ci-bluecypress',
            EntityID: 'ent-contact',
            Entity: 'Rasa Contacts',
            ExternalObjectName: 'Contact',
            ConflictResolution: 'SourceWins',
        } as ICompanyIntegrationEntityMap;
        const fieldMaps: ICompanyIntegrationFieldMap[] = [{
            ID: 'fm-1',
            EntityMapID: 'em-1',
            SourceFieldName: 'email',
            DestinationFieldName: 'email',
            IsKeyField: true,
            Status: 'Active',
        } as ICompanyIntegrationFieldMap];

        await matchEngine.Resolve([record], entityMap, fieldMaps, mockUser, provider, 'bluecypress');

        expect(capturedFilters.length).toBeGreaterThan(0);
        expect(capturedFilters[0]).toContain('__mj_integration_InstanceCode');
        expect(capturedFilters[0]).toContain('bluecypress');
    });

    it('IntegrationEngine fail-closed guard blocks Shared sync against a legacy single-PK table already mapped by another connection', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return { Success: true, Results: [{ ID: 'ci-sidecar', InstanceCode: null, IsActive: true }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-sidecar', EntityID: legacy.ID }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-bluecypress', InstanceCode: 'bluecypress', StorageMode: 'Shared' } as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-2', CompanyIntegrationID: 'ci-bluecypress', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);
    });

    it('IntegrationEngine legacy guard ignores paused sibling connections (IsActive=false) on the legacy NULL-code path', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        let ciFilter = '';
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                ciFilter = params.ExtraFilter ?? '';
                return {
                    Success: true,
                    Results: [{ ID: 'ci-paused', InstanceCode: 'company_10', IsActive: false }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-paused', EntityID: legacy.ID, SyncEnabled: true }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-null', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-2', CompanyIntegrationID: 'ci-legacy-null', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).resolves.toBeUndefined();
        // Must NOT drop IsActive IS NULL rows in SQL with IsActive=1
        expect(ciFilter).not.toMatch(/IsActive\s*=\s*1/i);
    });

    it('IntegrationEngine legacy guard blocks a coded connection even when the sibling on the single-PK table is paused (IsActive=false)', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [{ ID: 'ci-paused', InstanceCode: null, IsActive: false }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-paused', EntityID: legacy.ID, SyncEnabled: true }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-coded', Integration: 'rasa', InstanceCode: 'bluecypress', StorageMode: 'Shared' } as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-2', CompanyIntegrationID: 'ci-coded', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);
    });

    it('IntegrationEngine legacy guard treats IsActive=NULL siblings as active (blocks mixed NULL + coded and coded + NULL)', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                // Simulate SQL evaluating IsActive=1 if present (which wrongly drops IsActive=null!)
                const all = [{ ID: 'ci-legacy-null-active', InstanceCode: 'company_10', IsActive: null }];
                const filtered = /IsActive\s*=\s*1/i.test(params.ExtraFilter ?? '')
                    ? all.filter(r => r.IsActive === true)
                    : all;
                return { Success: true, Results: filtered } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-legacy-null-active', EntityID: legacy.ID, SyncEnabled: true }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-1', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-1', CompanyIntegrationID: 'ci-legacy-1', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);
    });

    it('IntegrationEngine legacy guard fails closed when either entity-map or sibling-connection lookup fails', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-1', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-1', CompanyIntegrationID: 'ci-legacy-1', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        // First lookup fails
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({
            Success: false,
            ErrorMessage: 'DB timeout on entity maps',
            Results: [],
        } as unknown as Awaited<ReturnType<RunView['RunView']>>);
        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);

        // Second lookup fails
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return { Success: false, ErrorMessage: 'DB timeout on CIs', Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-other', EntityID: legacy.ID, SyncEnabled: true }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });
        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);

        // Second lookup succeeds but omits a sibling ID referenced by an active map -> fail closed
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-missing-row', EntityID: legacy.ID, SyncEnabled: true }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });
        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);
    });

    it('IntegrationEngine legacy guard grandfathers pre-#7592 NULL-code connections sharing a single-PK table when all active siblings are also NULL-code and warns about overwrite risk', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'ci-legacy-2', InstanceCode: null, IsActive: true },
                        { ID: 'ci-legacy-3', InstanceCode: null, IsActive: null },
                    ],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [
                    { CompanyIntegrationID: 'ci-legacy-2', EntityID: legacy.ID, SyncEnabled: true },
                    { CompanyIntegrationID: 'ci-legacy-3', EntityID: legacy.ID, SyncEnabled: true },
                ],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-1', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-1', CompanyIntegrationID: 'ci-legacy-1', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).resolves.toBeUndefined();
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toMatch(/overwrite/i);
        expect(warnSpy.mock.calls[0][0]).toContain('mj integrations upgrade-shared');
    });

    it('IntegrationEngine legacy guard still blocks a NULL-code connection when an active coded sibling maps the same legacy single-PK table', async () => {
        const legacy = makeLegacyBlastEntity();
        const provider = {
            Entities: [legacy],
            EntityByName: () => legacy,
            EntityByID: () => legacy,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integrations') {
                return {
                    Success: true,
                    Results: [{ ID: 'ci-coded', InstanceCode: 'company_10' }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return {
                Success: true,
                Results: [{ CompanyIntegrationID: 'ci-coded', EntityID: legacy.ID }],
            } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-1', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-1', CompanyIntegrationID: 'ci-legacy-1', EntityID: legacy.ID, Entity: legacy.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/LEGACY_SHARED_TABLE_CONFLICT/);
    });

    it('IntegrationEngine touchLastReconciledAt updates composite-PK tables with factored instance-code filter', async () => {
        const shared = makeSharedBlastEntity();
        const executedSql: string[] = [];
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
            Dialect: mockDialect,
            ExecuteSQL: vi.fn(async (sql: string) => {
                executedSql.push(sql);
                return [];
            }),
        } as unknown as DatabaseProviderBase;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const engine = new IntegrationEngine();
        const entityMap = { ID: 'em-1', Entity: 'Rasa Blasts', ExternalObjectName: 'Blast' } as ICompanyIntegrationEntityMap;

        await (engine as unknown as {
            touchLastReconciledAt: (m: ICompanyIntegrationEntityMap, ids: string[], u: UserInfo) => Promise<void>;
        }).touchLastReconciledAt(entityMap, ['101|sidecar', '102|sidecar'], mockUser);

        expect(executedSql).toHaveLength(1);
        expect(executedSql[0]).toContain("[__mj_integration_InstanceCode] = 'sidecar' AND [id] IN ('101','102')");
    });

    it('IntegrationEngine loadAllMJRecords filters by __mj_integration_InstanceCode when present', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
            Dialect: mockDialect,
        } as unknown as DatabaseProviderBase;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        let capturedFilter: string | undefined;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'Rasa Blasts') {
                capturedFilter = params.ExtraFilter;
                return { Success: true, Results: [] } as never;
            }
            return { Success: true, Results: [] } as never;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-sidecar', InstanceCode: 'sidecar', StorageMode: 'Shared' } as MJCompanyIntegrationEntity;
        const entityMap = { ID: 'em-1', EntityID: shared.ID, Entity: shared.Name } as ICompanyIntegrationEntityMap;

        await (engine as unknown as {
            loadAllMJRecords: (m: ICompanyIntegrationEntityMap, ci: MJCompanyIntegrationEntity, u: UserInfo) => Promise<unknown[]>;
        }).loadAllMJRecords(entityMap, ci, mockUser);

        expect(capturedFilter).toBeDefined();
        expect(capturedFilter).toContain('__mj_integration_InstanceCode');
        expect(capturedFilter).toContain('sidecar');
    });

    it('IntegrationEngine supports schema-level maintenance locks', () => {
        expect(IntegrationEngine.AcquireSchemaMaintenanceLock('rasa', 'Schema evolution')).toBe(true);
        expect(IntegrationEngine.AcquireSchemaMaintenanceLock('RASA', 'Duplicate')).toBe(false);
        expect(IntegrationEngine.GetSchemaMaintenanceLock('rasa')?.Reason).toBe('Schema evolution');
        IntegrationEngine.ReleaseSchemaMaintenanceLock('rasa');
        expect(IntegrationEngine.GetSchemaMaintenanceLock('rasa')).toBeUndefined();
    });

    it('BaseRESTIntegrationConnector loadParentIDs scopes entity map by CompanyIntegrationID and parent query by InstanceCode', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(IntegrationEngineBase.Instance, 'GetIntegrationObjectByID').mockReturnValue({
            ID: 'obj-blast',
            Name: 'Blast',
        } as never);

        class TestConnector extends BaseRESTIntegrationConnector {
            public override GetCachedFields() {
                return [{ Name: 'id', IsPrimaryKey: true }] as never;
            }
            public async callLoadParentIDs(ctx: unknown) {
                return (this as unknown as {
                    loadParentIDs: (id: string, u: UserInfo, f?: unknown[], c?: unknown, ctx?: unknown) => Promise<string[]>;
                }).loadParentIDs('obj-blast', mockUser, [], undefined, ctx);
            }
        }

        const capturedCalls: Array<{ entityName: string; extraFilter?: string }> = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            capturedCalls.push({ entityName: params.EntityName ?? '', extraFilter: params.ExtraFilter });
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return { Success: true, Results: [{ EntityID: shared.ID, Entity: shared.Name }] } as never;
            }
            return { Success: true, Results: [{ id: 144 }] } as never;
        });

        const connector = new TestConnector();
        const ids = await connector.callLoadParentIDs({
            CompanyIntegration: { ID: 'ci-sidecar', InstanceCode: 'sidecar', ProviderToUse: provider },
            ContextUser: mockUser,
        });

        expect(ids).toEqual(['144']);
        expect(capturedCalls[0].extraFilter).toContain("CompanyIntegrationID='ci-sidecar'");
        expect(capturedCalls[1].extraFilter).toContain("__mj_integration_InstanceCode='sidecar'");
    });

    it('MatchEngine scopes legacy NULL-code lookups with IS NULL on composite-PK tables so named instances are never overwritten', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
        } as unknown as IMetadataProvider;

        const capturedFilters: string[] = [];
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async (params) => {
            return params.map(p => {
                if (p.EntityName === 'Rasa Blasts' && p.ExtraFilter) {
                    capturedFilters.push(p.ExtraFilter);
                }
                return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            });
        });

        const matchEngine = new MatchEngine();
        const record: MappedRecord = {
            ExternalRecord: { ExternalID: '144', ObjectType: 'Blast', Fields: { id: 144 }, IsDeleted: false },
            MJEntityName: 'Rasa Blasts',
            MappedFields: { id: 144 },
            ChangeType: 'Create',
        };
        const entityMap = {
            ID: 'em-legacy',
            CompanyIntegrationID: 'ci-legacy-null',
            EntityID: shared.ID,
            Entity: shared.Name,
            ExternalObjectName: 'Blast',
            ConflictResolution: 'SourceWins',
        } as ICompanyIntegrationEntityMap;

        await matchEngine.Resolve([record], entityMap, [], mockUser, provider, null);

        expect(capturedFilters.length).toBeGreaterThan(0);
        expect(capturedFilters[0]).toMatch(/"__mj_integration_InstanceCode"\s+IS\s+NULL/i);
    });

    it('IntegrationEngine stampInstanceCodeOnMappedRecords stamps __mj_integration_InstanceCode onto mapped records', () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-sidecar', InstanceCode: 'sidecar', StorageMode: 'Shared' } as MJCompanyIntegrationEntity;
        const entityMap = { ID: 'em-1', EntityID: shared.ID, Entity: shared.Name } as ICompanyIntegrationEntityMap;
        const records: MappedRecord[] = [{
            ExternalRecord: { ExternalID: '144', ObjectType: 'Blast', Fields: { id: 144 }, IsDeleted: false },
            MJEntityName: shared.Name,
            MappedFields: { id: 144 },
            ChangeType: 'Create',
        }];

        (engine as unknown as {
            stampInstanceCodeOnMappedRecords: (r: MappedRecord[], c: MJCompanyIntegrationEntity, m: ICompanyIntegrationEntityMap) => void;
        }).stampInstanceCodeOnMappedRecords(records, ci, entityMap);

        expect(records[0].MappedFields[INSTANCE_CODE_COLUMN]).toBe('sidecar');
    });

    it('IntegrationEngine legacy guard ignores shared target entities outside the connection derived schema (cross-integration)', async () => {
        const coreContacts = new EntityInfo({
            ID: 'ent-core-contact',
            Name: 'Contacts',
            SchemaName: 'dbo',
            BaseTable: 'Contact',
            BaseView: 'vwContacts',
            EntityFields: [
                { ID: 'f-1', Name: 'ID', Type: 'uniqueidentifier', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
            ],
        });
        const provider = {
            Entities: [coreContacts],
            EntityByName: () => coreContacts,
            EntityByID: () => coreContacts,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [{ CompanyIntegrationID: 'ci-hubspot', EntityID: coreContacts.ID }],
        } as unknown as Awaited<ReturnType<RunView['RunView']>>);

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-rasa', Integration: 'rasa', InstanceCode: 'sidecar', StorageMode: 'Shared' } as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-2', CompanyIntegrationID: 'ci-rasa', EntityID: coreContacts.ID, Entity: coreContacts.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).resolves.toBeUndefined();
    });

    it('IntegrationEngine fail-closed guard blocks a NULL-code Shared connection targeting a composite-PK table', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-null', Integration: 'rasa', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const maps = [{ ID: 'em-legacy', CompanyIntegrationID: 'ci-legacy-null', EntityID: shared.ID, Entity: shared.Name }] as ICompanyIntegrationEntityMap[];

        await expect(
            (engine as unknown as {
                validateSharedSchemaSafety: (ci: MJCompanyIntegrationEntity, maps: ICompanyIntegrationEntityMap[], user: UserInfo) => Promise<void>;
            }).validateSharedSchemaSafety(ci, maps, mockUser)
        ).rejects.toThrow(/NULL_INSTANCE_CODE_COMPOSITE_PK_CONFLICT/);
    });

    it('IntegrationEngine loadAllMJRecords scopes NULL-code connections with IS NULL on composite-PK tables', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
            Dialect: mockDialect,
        } as unknown as DatabaseProviderBase;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        let capturedFilter: string | undefined;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'Rasa Blasts') {
                capturedFilter = params.ExtraFilter;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-null', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const entityMap = { ID: 'em-1', EntityID: shared.ID, Entity: shared.Name } as ICompanyIntegrationEntityMap;

        await (engine as unknown as {
            loadAllMJRecords: (m: ICompanyIntegrationEntityMap, ci: MJCompanyIntegrationEntity, u: UserInfo) => Promise<unknown[]>;
        }).loadAllMJRecords(entityMap, ci, mockUser);

        expect(capturedFilter).toBe('__mj_integration_InstanceCode IS NULL');
    });

    it('IntegrationEngine loadChangedMJRecords skips another instance rows when instanceCode is NULL on a composite-PK table', async () => {
        const shared = makeSharedBlastEntity();
        const loadedEntities: Record<string, Record<string, unknown>> = {
            '101|bluecypress': { id: 101, [INSTANCE_CODE_COLUMN]: 'bluecypress', email: 'other@bc.io' },
            '102|': { id: 102, [INSTANCE_CODE_COLUMN]: null, email: 'legacy@bc.io' },
        };
        const provider = {
            Entities: [shared],
            EntityByName: () => shared,
            EntityByID: () => shared,
            Dialect: mockDialect,
            GetEntityObject: vi.fn(async () => {
                let current: Record<string, unknown> = {};
                return {
                    InnerLoad: async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                        const lookup = key.KeyValuePairs.map(kv => kv.Value ?? '').join('|');
                        if (loadedEntities[lookup]) {
                            current = loadedEntities[lookup];
                            return true;
                        }
                        return false;
                    },
                    Get: (f: string) => current[f],
                    GetAll: () => current,
                };
            }),
        } as unknown as DatabaseProviderBase;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                { RecordID: 'id|101||__mj_integration_InstanceCode|bluecypress', Type: 'Update', ChangedAt: '2026-12-11T00:00:00Z' },
                { RecordID: 'id|102||__mj_integration_InstanceCode|', Type: 'Update', ChangedAt: '2026-12-11T00:00:00Z' },
                { RecordID: 'id|103||__mj_integration_InstanceCode|bluecypress', Type: 'Delete', ChangedAt: '2026-12-11T00:00:00Z' },
                { RecordID: 'id|104||__mj_integration_InstanceCode|', Type: 'Delete', ChangedAt: '2026-12-11T00:00:00Z' },
            ],
        } as unknown as Awaited<ReturnType<RunView['RunView']>>);

        const engine = new IntegrationEngine();
        const ci = { ID: 'ci-legacy-null', InstanceCode: null, StorageMode: 'Shared' } as unknown as MJCompanyIntegrationEntity;
        const entityMap = { ID: 'em-1', EntityID: shared.ID, Entity: shared.Name } as ICompanyIntegrationEntityMap;

        const changes = await (engine as unknown as {
            loadChangedMJRecords: (m: ICompanyIntegrationEntityMap, since: string | null, u: UserInfo, ci: MJCompanyIntegrationEntity) => Promise<Array<{ RecordID: string; Type: string }>>;
        }).loadChangedMJRecords(entityMap, null, mockUser, ci);

        expect(changes.map(c => c.RecordID)).toEqual(['102|', '104|']);
    });

    it('BaseRESTIntegrationConnector prefers ctx.CompanyIntegration.ProviderToUse over IntegrationEngineBase.Instance.ProviderToUse', async () => {
        const shared = makeSharedBlastEntity();
        const contextProvider = {
            Entities: [shared],
            EntityByName: (name: string) => (name === shared.Name ? shared : undefined),
            EntityByID: (id: string) => (id === shared.ID ? shared : undefined),
        } as unknown as IMetadataProvider;
        const emptyEngineProvider = {
            Entities: [],
            EntityByName: () => undefined,
            EntityByID: () => undefined,
        } as unknown as IMetadataProvider;

        vi.spyOn(IntegrationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(emptyEngineProvider);
        vi.spyOn(IntegrationEngineBase.Instance, 'GetIntegrationObjectByID').mockReturnValue({
            ID: 'obj-blast',
            Name: 'Blast',
        } as unknown as ReturnType<IntegrationEngineBase['GetIntegrationObjectByID']>);

        class TestConnector extends BaseRESTIntegrationConnector {
            public override GetCachedFields() {
                return [{ Name: 'id', IsPrimaryKey: true }] as unknown as ReturnType<BaseRESTIntegrationConnector['GetCachedFields']>;
            }
            public async callLoadParentIDs(ctx: unknown) {
                return (this as unknown as {
                    loadParentIDs: (id: string, u: UserInfo, f?: unknown[], c?: unknown, ctx?: unknown) => Promise<string[]>;
                }).loadParentIDs('obj-blast', mockUser, [], undefined, ctx);
            }
        }

        const capturedCalls: Array<{ entityName: string; extraFilter?: string }> = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            capturedCalls.push({ entityName: params.EntityName ?? '', extraFilter: params.ExtraFilter });
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return { Success: true, Results: [{ EntityID: shared.ID, Entity: shared.Name }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [{ id: 144 }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const connector = new TestConnector();
        await connector.callLoadParentIDs({
            CompanyIntegration: { ID: 'ci-sidecar', InstanceCode: 'sidecar', ProviderToUse: contextProvider },
            ContextUser: mockUser,
        });

        expect(capturedCalls[1].extraFilter).toContain("__mj_integration_InstanceCode='sidecar'");
    });

    it('IntegrationEngine pull pipeline stamps __mj_integration_InstanceCode onto mapped records before matching', async () => {
        const shared = makeSharedBlastEntity();
        const provider = {
            Entities: [shared],
            EntityByName: (name: string) => (name === shared.Name ? shared : undefined),
            EntityByID: (id: string) => (id === shared.ID ? shared : undefined),
            Dialect: mockDialect,
            GetEntityObject: vi.fn(async (entityName: string) => ({
                EntityInfo: entityName === shared.Name ? shared : undefined,
                ID: 'rec-1',
                NewRecord: vi.fn(),
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
                Set: vi.fn(),
                Get: vi.fn((f: string) => (f === 'ID' ? 'rec-1' : null)),
                LatestResult: { CompleteMessage: '' },
            })),
        } as unknown as DatabaseProviderBase;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);

        const capturedMapped: MappedRecord[] = [];
        vi.spyOn(MatchEngine.prototype, 'Resolve').mockImplementation(async (records) => {
            capturedMapped.push(...records);
            return records.map(r => ({
                MappedRecord: r,
                Action: 'Skip' as const,
                MatchedMJRecordID: null,
                RecordMapID: null,
            }));
        });

        const companyIntegration = {
            ID: 'ci-sidecar',
            IntegrationID: 'int-rasa',
            Integration: 'rasa',
            InstanceCode: 'sidecar',
            StorageMode: 'Shared',
            IsActive: true,
            Get: (f: string) => (f === 'ID' ? 'ci-sidecar' : null),
        } as unknown as MJCompanyIntegrationEntity;

        const entityMap = {
            ID: 'em-blast',
            CompanyIntegrationID: 'ci-sidecar',
            EntityID: shared.ID,
            Entity: shared.Name,
            ExternalObjectName: 'Blast',
            SyncDirection: 'Pull',
            SyncEnabled: true,
            Status: 'Active',
            Priority: 1,
            ConflictResolution: 'SourceWins',
            DeleteBehavior: 'SoftDelete',
            Get: (f: string) => (f === 'ID' ? 'em-blast' : null),
        } as unknown as ICompanyIntegrationEntityMap;

        vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValueOnce([
            { Success: true, Results: [companyIntegration] },
            { Success: true, Results: [entityMap] },
            { Success: true, Results: [{ ID: 'int-rasa', Name: 'rasa', ClassName: 'MockRasaConnector' }] },
            { Success: true, Results: [{ DriverClass: 'MockRasaConnector' }] },
        ] as unknown as Awaited<ReturnType<RunView['RunViews']>>);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: [{
                        ID: 'fm-id',
                        EntityMapID: 'em-blast',
                        SourceFieldName: 'id',
                        DestinationFieldName: 'id',
                        IsKeyField: true,
                        Status: 'Active',
                        Priority: 0,
                        TransformPipeline: null,
                    }],
                } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            }
            return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
        });

        const mockConnector = Object.assign(Object.create(BaseIntegrationConnector.prototype), {
            FetchChanges: vi.fn(async () => ({
                Records: [{ ExternalID: '144', ObjectType: 'Blast', Fields: { id: 144 }, IsDeleted: false }],
                HasMore: false,
            })),
        });
        vi.spyOn(ConnectorFactory, 'Resolve').mockReturnValue(mockConnector as unknown as ReturnType<typeof ConnectorFactory.Resolve>);
        vi.spyOn(RunOwnershipService.prototype, 'Claim').mockResolvedValue(true);
        vi.spyOn(RunOwnershipService.prototype, 'CheckBoundary').mockResolvedValue({ Owned: true, CancelRequested: false });
        vi.spyOn(RunOwnershipService.prototype, 'Release').mockResolvedValue(true);

        const engine = new IntegrationEngine();
        await engine.RunSync('ci-sidecar', mockUser, 'Manual', undefined, undefined, { FullSync: true });

        expect(capturedMapped).toHaveLength(1);
        expect(capturedMapped[0].MappedFields[INSTANCE_CODE_COLUMN]).toBe('sidecar');
    });
});
