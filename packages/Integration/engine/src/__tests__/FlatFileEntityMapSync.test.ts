import { describe, it, expect, vi } from 'vitest';
import type {
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntityMapEntity,
    MJCompanyIntegrationFieldMapEntity,
} from '@memberjunction/core-entities';
import type { FlatFileEntityDescriptor, FlatFileSavedLayout } from '@memberjunction/integration-engine-base';
import {
    FlatFileImportOrchestrator,
    SyncFlatFileLayoutToEntityMaps,
} from '../flat-file/index.js';

function makeTestUser(): UserInfo {
    const u: Pick<UserInfo, 'ID' | 'Name' | 'Email'> = {
        ID: 'USER-1111-1111-4111-8111-111111111111',
        Name: 'Sync Tester',
        Email: 'sync@example.com',
    };
    return u as UserInfo;
}

interface FakeEntityMapRecord {
    ID: string;
    CompanyIntegrationID: string;
    ExternalObjectName: string;
    ExternalObjectLabel: string;
    EntityID: string;
    SyncDirection: string;
    SyncEnabled: boolean;
    ConflictResolution: string;
    Priority: number;
    DeleteBehavior: string;
    Status: string;
    Configuration: string | null;
    Save: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string } | null;
}

interface FakeFieldMapRecord {
    ID: string;
    EntityMapID: string;
    SourceFieldName: string;
    SourceFieldLabel: string;
    DestinationFieldName: string;
    DestinationFieldLabel: string;
    Direction: string;
    TransformPipeline: string | null;
    IsKeyField: boolean;
    IsRequired: boolean;
    DefaultValue: string | null;
    Priority: number;
    Status: string;
    Save: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string } | null;
}

function createFakeMetadataAndRunView(options?: {
    existingEntityMaps?: FakeEntityMapRecord[];
    existingFieldMaps?: FakeFieldMapRecord[];
    failEntityMapSave?: boolean;
    failFieldMapSave?: boolean;
}) {
    const createdEntityMaps: FakeEntityMapRecord[] = [];
    const createdFieldMaps: FakeFieldMapRecord[] = [];
    const existingEntityMaps = options?.existingEntityMaps ?? [];
    const existingFieldMaps = options?.existingFieldMaps ?? [];
    let idCounter = 1;

    const entities: EntityInfo[] = [
        {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Customers',
            Fields: [
                { Name: 'CustomerCode', DisplayNameOrName: 'Customer Code', AllowsNull: false, DefaultValue: null },
                { Name: 'FullName', DisplayNameOrName: 'Full Name', AllowsNull: false, DefaultValue: null },
                { Name: 'Email', DisplayNameOrName: 'Email Address', AllowsNull: true, DefaultValue: null },
            ],
        } as unknown as EntityInfo,
    ];

    const mdProvider: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
        Entities: entities,
        GetEntityObject: vi.fn(async <T>(entityName: string) => {
            if (entityName === 'MJ: Company Integration Entity Maps') {
                const record: FakeEntityMapRecord = {
                    ID: `EM-${idCounter++}`,
                    CompanyIntegrationID: '',
                    ExternalObjectName: '',
                    ExternalObjectLabel: '',
                    EntityID: '',
                    SyncDirection: '',
                    SyncEnabled: false,
                    ConflictResolution: '',
                    Priority: 0,
                    DeleteBehavior: '',
                    Status: '',
                    Configuration: null,
                    Save: vi.fn(async () => !options?.failEntityMapSave),
                    LatestResult: options?.failEntityMapSave ? { CompleteMessage: 'DB constraint error' } : null,
                };
                createdEntityMaps.push(record);
                return record as unknown as T;
            }
            if (entityName === 'MJ: Company Integration Field Maps') {
                const record: FakeFieldMapRecord = {
                    ID: `FM-${idCounter++}`,
                    EntityMapID: '',
                    SourceFieldName: '',
                    SourceFieldLabel: '',
                    DestinationFieldName: '',
                    DestinationFieldLabel: '',
                    Direction: '',
                    TransformPipeline: null,
                    IsKeyField: false,
                    IsRequired: false,
                    DefaultValue: null,
                    Priority: 0,
                    Status: '',
                    Save: vi.fn(async () => !options?.failFieldMapSave),
                    LatestResult: options?.failFieldMapSave ? { CompleteMessage: 'Invalid field map' } : null,
                };
                createdFieldMaps.push(record);
                return record as unknown as T;
            }
            throw new Error(`Unexpected entity '${entityName}'`);
        }) as IMetadataProvider['GetEntityObject'],
    };

    const rvProvider: Pick<IRunViewProvider, 'RunView'> = {
        RunView: vi.fn(async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return {
                    Success: true,
                    Results: existingEntityMaps as unknown as T[],
                    UserViewObject: null as unknown as RunViewResult<T>['UserViewObject'],
                    RowCount: existingEntityMaps.length,
                    TotalRowCount: existingEntityMaps.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: Company Integration Field Maps') {
                return {
                    Success: true,
                    Results: existingFieldMaps as unknown as T[],
                    UserViewObject: null as unknown as RunViewResult<T>['UserViewObject'],
                    RowCount: existingFieldMaps.length,
                    TotalRowCount: existingFieldMaps.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            return {
                Success: true,
                Results: [],
                UserViewObject: null as unknown as RunViewResult<T>['UserViewObject'],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }),
    };

    return {
        mdProvider: mdProvider as IMetadataProvider,
        rvProvider: rvProvider as IRunViewProvider,
        createdEntityMaps,
        createdFieldMaps,
    };
}

function createSampleLayout(): FlatFileSavedLayout {
    return {
        LayoutID: 'layout-customers-v1',
        Name: 'Customers CSV',
        CompanyIntegrationID: 'CI-99999999-9999-4999-8999-999999999999',
        FingerprintHash: 'fp-cust-123',
        NormalizedHeaders: ['cust_code', 'full_name', 'email'],
        UpdatedAt: '2026-12-18T00:00:00Z',
        UsageCount: 1,
        MappingSpec: {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-cust-123',
            Name: 'Customers CSV',
            RejectOnValidationError: true,
            SaveLayoutForReuse: true,
            EntitySlices: [
                {
                    SliceID: 'slice-cust',
                    SourceFileName: 'customers.csv',
                    SourceSheetName: 'customers',
                    TargetEntityName: 'Customers',
                    TargetEntityID: '11111111-1111-4111-8111-111111111111',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        {
                            SourceColumn: 'CustCode',
                            DestinationField: 'CustomerCode',
                            IsKeyField: true,
                        },
                        {
                            SourceColumn: 'FullName',
                            DestinationField: 'FullName',
                            TransformPipelineJson: JSON.stringify([
                                { Type: 'custom', Config: { Expression: 'String(value).trim()' }, OnError: 'Fail' },
                            ]),
                        },
                        {
                            SourceColumn: 'Email',
                            DestinationField: 'Email',
                            DefaultValue: 'unknown@example.com',
                        },
                    ],
                },
            ],
        },
    };
}

describe('SyncFlatFileLayoutToEntityMaps', () => {
    it('creates native EntityMap and FieldMap records for each mapped flat-file slice', async () => {
        const harness = createFakeMetadataAndRunView();
        const result = await SyncFlatFileLayoutToEntityMaps(
            'CI-99999999-9999-4999-8999-999999999999',
            createSampleLayout(),
            makeTestUser(),
            harness.mdProvider,
            harness.rvProvider
        );

        expect(result.SyncedEntityMapCount).toBe(1);
        expect(result.SyncedFieldMapCount).toBe(3);

        expect(harness.createdEntityMaps).toHaveLength(1);
        const em = harness.createdEntityMaps[0];
        expect(em.ExternalObjectName).toBe('customers.csv::customers');
        expect(em.SyncDirection).toBe('Pull');
        expect(em.ConflictResolution).toBe('SourceWins');
        expect(em.DeleteBehavior).toBe('DoNothing');
        expect(em.SyncEnabled).toBe(false);
        expect(em.Status).toBe('Active');
        expect(JSON.parse(em.Configuration ?? '{}')).toMatchObject({
            FlatFileSliceID: 'slice-cust',
            LayoutFingerprintHash: 'fp-cust-123',
            ExternalKeyColumns: ['CustCode'],
        });

        expect(harness.createdFieldMaps).toHaveLength(3);
        const codeField = harness.createdFieldMaps.find(f => f.DestinationFieldName === 'CustomerCode');
        expect(codeField?.IsKeyField).toBe(true);
        expect(codeField?.IsRequired).toBe(true);
        expect(codeField?.Direction).toBe('SourceToDest');

        const nameField = harness.createdFieldMaps.find(f => f.DestinationFieldName === 'FullName');
        expect(nameField?.TransformPipeline).toBe(
            JSON.stringify([{ Type: 'custom', Config: { Expression: 'String(value).trim()' }, OnError: 'Fail' }])
        );
        expect(nameField?.DestinationFieldLabel).toBe('Full Name');

        const emailField = harness.createdFieldMaps.find(f => f.DestinationFieldName === 'Email');
        expect(emailField?.IsRequired).toBe(false);
        expect(emailField?.DefaultValue).toBe('unknown@example.com');
    });

    it('updates existing EntityMap and FieldMap rows in place (case-insensitive UUID matching)', async () => {
        const existingEm: FakeEntityMapRecord = {
            ID: 'EM-EXISTING-1',
            CompanyIntegrationID: 'CI-99999999-9999-4999-8999-999999999999',
            ExternalObjectName: 'customers.csv::customers',
            ExternalObjectLabel: 'Old Label',
            // Uppercase vs lowercase UUID check via UUIDsEqual
            EntityID: '11111111-1111-4111-8111-111111111111'.toUpperCase(),
            SyncDirection: 'Pull',
            SyncEnabled: false,
            ConflictResolution: 'SourceWins',
            Priority: 99,
            DeleteBehavior: 'DoNothing',
            Status: 'Inactive',
            Configuration: null,
            Save: vi.fn(async () => true),
            LatestResult: null,
        };
        const existingFm: FakeFieldMapRecord = {
            ID: 'FM-EXISTING-1',
            EntityMapID: 'EM-EXISTING-1',
            SourceFieldName: 'CustCode',
            SourceFieldLabel: 'CustCode',
            DestinationFieldName: 'CustomerCode',
            DestinationFieldLabel: 'CustomerCode',
            Direction: 'SourceToDest',
            TransformPipeline: null,
            IsKeyField: false,
            IsRequired: false,
            DefaultValue: null,
            Priority: 9,
            Status: 'Inactive',
            Save: vi.fn(async () => true),
            LatestResult: null,
        };

        const harness = createFakeMetadataAndRunView({
            existingEntityMaps: [existingEm],
            existingFieldMaps: [existingFm],
        });

        const result = await SyncFlatFileLayoutToEntityMaps(
            'CI-99999999-9999-4999-8999-999999999999',
            createSampleLayout(),
            makeTestUser(),
            harness.mdProvider,
            harness.rvProvider
        );

        expect(result.SyncedEntityMapCount).toBe(1);
        expect(result.SyncedFieldMapCount).toBe(3);
        expect(harness.createdEntityMaps).toHaveLength(0);
        expect(existingEm.Save).toHaveBeenCalledTimes(1);
        expect(existingEm.Status).toBe('Active');
        expect(existingEm.SyncEnabled).toBe(false);

        // 1 existing field updated, 2 new fields created
        expect(existingFm.Save).toHaveBeenCalledTimes(1);
        expect(existingFm.IsKeyField).toBe(true);
        expect(existingFm.Status).toBe('Active');
        expect(harness.createdFieldMaps).toHaveLength(2);
    });

    it('throws a descriptive error when EntityMap.Save() returns false', async () => {
        const harness = createFakeMetadataAndRunView({ failEntityMapSave: true });
        await expect(
            SyncFlatFileLayoutToEntityMaps(
                'CI-99999999-9999-4999-8999-999999999999',
                createSampleLayout(),
                makeTestUser(),
                harness.mdProvider,
                harness.rvProvider
            )
        ).rejects.toThrow(/DB constraint error/);
    });

    it('invokes EntityMapSyncer from FlatFileImportOrchestrator on SaveLayoutForReuse and tolerates sync errors', async () => {
        const customersEntity: FlatFileEntityDescriptor = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Customers',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
                { Name: 'CustomerCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'FullName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'Email', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
            ],
        };

        const entityMapSyncer = vi.fn(async () => {
            throw new Error('simulated transient entity map sync failure');
        });
        const saveLayoutSpy = vi.fn(async () => undefined);

        const orchestrator = new FlatFileImportOrchestrator({
            RecordWriter: vi.fn(async () => ({
                Success: true,
                Action: 'Create' as const,
                MJRecordID: 'MJ-CUST-1',
            })),
            RecordMapStore: {
                LoadByEntity: vi.fn(async () => new Map()),
                Upsert: vi.fn(async () => undefined),
            },
            LayoutStore: {
                LoadLayouts: vi.fn(async () => []),
                SaveLayout: saveLayoutSpy,
            },
            RunLogger: {
                StartRun: vi.fn(async () => 'RUN-SYNC-1'),
                LogRecordDetail: vi.fn(async () => undefined),
                FinishRun: vi.fn(async () => undefined),
            },
            EntityMapSyncer: entityMapSyncer,
        });

        const result = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-99999999-9999-4999-8999-999999999999',
            Files: [
                {
                    FileName: 'customers.csv',
                    ContentText: 'CustCode,FullName,Email\nC1,Alice Smith,alice@example.com\n',
                },
            ],
            MappingSpec: createSampleLayout().MappingSpec,
            Entities: [customersEntity],
            SaveLayoutForReuse: true,
            ContextUser: makeTestUser(),
        });

        expect(result.Success).toBe(true);
        expect(result.LayoutSaved).toBe(true);
        expect(saveLayoutSpy).toHaveBeenCalledTimes(1);
        expect(entityMapSyncer).toHaveBeenCalledTimes(1);
        expect(entityMapSyncer.mock.calls[0][0]).toBe('CI-99999999-9999-4999-8999-999999999999');
    });

    it('throws instead of duplicating rows when RunView fails while loading existing EntityMaps', async () => {
        const harness = createFakeMetadataAndRunView();
        const failingRvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(): Promise<RunViewResult<T>> => ({
                Success: false,
                ErrorMessage: 'transient SQL error',
                Results: [],
                TotalRowCount: 0,
                ExecutionTime: 1,
                RowCount: 0,
                UserViewRunID: '',
            }),
            RunViews: async () => [],
        };

        await expect(
            SyncFlatFileLayoutToEntityMaps(
                '11111111-1111-4111-8111-111111111111',
                createSampleLayout(),
                makeTestUser(),
                harness.mdProvider,
                failingRvProvider
            )
        ).rejects.toThrow(/transient SQL error/);
    });

    it('requests IgnoreMaxRows and deactivates removed flat-file-managed EntityMaps without touching unmanaged maps', async () => {
        const harness = createFakeMetadataAndRunView();
        const managedStale = {
            ID: 'EM-STALE',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'old.csv::OldSheet',
            EntityID: '22222222-2222-4222-8222-222222222222',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({
                FlatFileSliceID: 'removed-slice',
                LayoutID: 'layout-customers-v1',
                LayoutFingerprintHash: 'fp-cust-123',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const unmanaged = {
            ID: 'EM-OTHER',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'salesforce_account',
            EntityID: '22222222-2222-4222-8222-222222222222',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({ apiVersion: 'v60' }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const runViewCalls: RunViewParams[] = [];
        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => {
                runViewCalls.push(params);
                const rows =
                    params.EntityName === 'MJ: Company Integration Entity Maps'
                        ? ([managedStale, unmanaged] as T[])
                        : [];
                return {
                    Success: true,
                    ErrorMessage: '',
                    Results: rows,
                    TotalRowCount: rows.length,
                    ExecutionTime: 1,
                    RowCount: rows.length,
                    UserViewRunID: '',
                };
            },
            RunViews: async () => [],
        };

        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            createSampleLayout(),
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        expect(runViewCalls.every(c => c.IgnoreMaxRows === true)).toBe(true);
        expect(managedStale.Status).toBe('Inactive');
        expect(managedStale.SyncEnabled).toBe(false);
        expect(managedStale.Save).toHaveBeenCalledTimes(1);
        expect(unmanaged.Status).toBe('Active');
        expect(unmanaged.Save).not.toHaveBeenCalled();
    });

    it('preserves EntityMaps belonging to other saved layouts on the same CompanyIntegration and disambiguates multi-slice same-sheet/entity collisions', async () => {
        const harness = createFakeMetadataAndRunView();
        const otherLayoutMap = {
            ID: 'EM-LAYOUT-A',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'orders.csv::orders',
            EntityID: '22222222-2222-4222-8222-222222222222',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({
                LayoutID: 'layout-orders-v1',
                FlatFileSliceID: 'slice-orders',
                LayoutFingerprintHash: 'fp-cust-123',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const sameLayoutRemovedSlice = {
            ID: 'EM-SAME-LAYOUT-STALE',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'old_customers.csv::old_customers',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({
                LayoutID: 'layout-customers-v1',
                FlatFileSliceID: 'slice-removed',
                LayoutFingerprintHash: 'fp-cust-123',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };

        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const rows =
                    params.EntityName === 'MJ: Company Integration Entity Maps'
                        ? ([otherLayoutMap, sameLayoutRemovedSlice] as T[])
                        : [];
                return {
                    Success: true,
                    ErrorMessage: '',
                    Results: rows,
                    TotalRowCount: rows.length,
                    ExecutionTime: 1,
                    RowCount: rows.length,
                    UserViewRunID: '',
                };
            },
            RunViews: async () => [],
        };

        // Two slices on the SAME sheet targeting the SAME entity must get distinct ExternalObjectName values
        const multiSliceLayout = createSampleLayout();
        multiSliceLayout.MappingSpec.EntitySlices.push({
            SliceID: 'slice-cust-secondary',
            SourceFileName: 'customers.csv',
            SourceSheetName: 'customers',
            TargetEntityName: 'Customers',
            TargetEntityID: '11111111-1111-4111-8111-111111111111',
            ExternalKeyColumns: ['Email'],
            FieldMappings: [{ SourceColumn: 'Email', DestinationField: 'Email', IsKeyField: true }],
        });

        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            multiSliceLayout,
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        // Layout A's EntityMap must remain untouched and Active!
        expect(otherLayoutMap.Status).toBe('Active');
        expect(otherLayoutMap.SyncEnabled).toBe(true);
        expect(otherLayoutMap.Save).not.toHaveBeenCalled();

        // Stale slice from the SAME layout IS deactivated
        expect(sameLayoutRemovedSlice.Status).toBe('Inactive');
        expect(sameLayoutRemovedSlice.SyncEnabled).toBe(false);
        expect(sameLayoutRemovedSlice.Save).toHaveBeenCalledTimes(1);

        // Both colliding slices created distinct ExternalObjectName entries
        const createdObjNames = harness.createdEntityMaps.map(em => em.ExternalObjectName);
        expect(createdObjNames).toEqual([
            'customers.csv::customers::slice-cust',
            'customers.csv::customers::slice-cust-secondary',
        ]);
    });

    it('covers Pass 5 fixes: preserves ::SliceID under 500-char clamp, avoids overwriting active maps owned by another layout, preserves unowned legacy maps, and merges IS-A AllParentFields', async () => {
        const harness = createFakeMetadataAndRunView();
        // Add IS-A parent field onto Customers entity metadata
        const custEntity = harness.mdProvider.Entities[0] as unknown as Record<string, unknown>;
        custEntity['IsChildType'] = true;
        custEntity['AllParentFields'] = [
            { Name: 'ParentTier', DisplayNameOrName: 'Parent Tier', AllowsNull: false, HasDefaultValue: false, DefaultValue: null, ReadOnly: false, IsVirtual: false },
        ];

        const otherOwnedSameKey = {
            ID: 'EM-OTHER-OWNED',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'customers.csv::customers',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({
                LayoutID: 'other-layout-v2',
                FlatFileSliceID: 'slice-other',
                LayoutFingerprintHash: 'fp-cust-123',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const legacyUnowned = {
            ID: 'EM-LEGACY-UNOWNED',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'legacy.csv::legacy',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({ FlatFileSliceID: 'legacy-slice' }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };

        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                ErrorMessage: '',
                Results: (params.EntityName === 'MJ: Company Integration Entity Maps'
                    ? [otherOwnedSameKey, legacyUnowned]
                    : []) as T[],
                TotalRowCount: 2,
                ExecutionTime: 1,
                RowCount: 2,
                UserViewRunID: '',
            }),
            RunViews: async () => [],
        };

        const layout = createSampleLayout();
        layout.MappingSpec.EntitySlices[0].FieldMappings.push({
            SourceColumn: 'Tier',
            DestinationField: 'ParentTier',
        });
        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            layout,
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        // Other layout's active EntityMap with the same sheet+entity was NOT overwritten, and legacy unowned map was NOT deactivated
        expect(otherOwnedSameKey.Save).not.toHaveBeenCalled();
        expect(legacyUnowned.Status).toBe('Active');
        expect(legacyUnowned.Save).not.toHaveBeenCalled();
        expect(harness.createdEntityMaps[0].ExternalObjectName).toContain('::layout-customers-v1');
        const parentTierFieldMap = harness.createdFieldMaps.find(f => f.DestinationFieldName === 'ParentTier');
        expect(parentTierFieldMap?.DestinationFieldLabel).toBe('Parent Tier');
        expect(parentTierFieldMap?.IsRequired).toBe(true);

        // 500-char clamp keeps ::SliceID suffix intact on colliding slices with >495-char base names
        const longHarness = createFakeMetadataAndRunView();
        const longLayout = createSampleLayout();
        const longName = `${'x'.repeat(495)}.csv`;
        longLayout.MappingSpec.EntitySlices[0].SourceFileName = longName;
        longLayout.MappingSpec.EntitySlices.push({
            ...longLayout.MappingSpec.EntitySlices[0],
            SliceID: 'slice-second',
        });
        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            longLayout,
            makeTestUser(),
            longHarness.mdProvider,
            longHarness.rvProvider
        );
        const longNames = longHarness.createdEntityMaps.map(em => em.ExternalObjectName);
        expect(longNames[0].length).toBeLessThanOrEqual(500);
        expect(longNames[1].length).toBeLessThanOrEqual(500);
        expect(longNames[0]).toMatch(/::slice-cust$/);
        expect(longNames[1]).toMatch(/::slice-second$/);
        expect(longNames[0]).not.toBe(longNames[1]);
    });

    it('reuses own disambiguated EntityMap instead of hijacking another layout inactive map, and never overwrites active non-flat-file EntityMaps', async () => {
        const harness = createFakeMetadataAndRunView();
        const layoutAInactive = {
            ID: 'EM-LAYOUT-A-INACTIVE',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'customers.csv::customers',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Inactive',
            SyncEnabled: false,
            Configuration: JSON.stringify({
                LayoutID: 'layout-a',
                FlatFileSliceID: 'slice-a',
                LayoutFingerprintHash: 'fp-a',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const layoutBExisting = {
            ID: 'EM-LAYOUT-B-OWN',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'customers.csv::customers::layout-customers-v1',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({
                LayoutID: 'layout-customers-v1',
                FlatFileSliceID: 'slice-cust',
                LayoutFingerprintHash: 'fp-cust-123',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const manualConnectorMap = {
            ID: 'EM-MANUAL-NON-FLATFILE',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'orders.csv::orders',
            EntityID: '22222222-2222-4222-8222-222222222222',
            Status: 'Active',
            SyncEnabled: true,
            Configuration: JSON.stringify({ CustomConnectorRule: true }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };

        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                ErrorMessage: '',
                Results: (params.EntityName === 'MJ: Company Integration Entity Maps'
                    ? [layoutAInactive, layoutBExisting, manualConnectorMap]
                    : []) as T[],
                TotalRowCount: 3,
                ExecutionTime: 1,
                RowCount: 3,
                UserViewRunID: '',
            }),
            RunViews: async () => [],
        };

        const layout = createSampleLayout();
        harness.mdProvider.Entities.push({
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'Orders',
            Fields: [
                { Name: 'OrderNumber', DisplayNameOrName: 'Order Number', AllowsNull: false, DefaultValue: null },
            ],
        } as unknown as EntityInfo);
        layout.MappingSpec.EntitySlices.push({
            SliceID: 'slice-ord',
            SourceFileName: 'orders.csv',
            SourceSheetName: 'orders',
            TargetEntityName: 'Orders',
            TargetEntityID: '22222222-2222-4222-8222-222222222222',
            ExternalKeyColumns: ['OrderNum'],
            FieldMappings: [
                { SourceColumn: 'OrderNum', DestinationField: 'OrderNumber', IsKeyField: true },
            ],
        });
        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            layout,
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        // Layout B reused its own disambiguated EntityMap instead of hijacking Layout A's inactive slot
        expect(layoutAInactive.Save).not.toHaveBeenCalled();
        expect(layoutBExisting.Save).toHaveBeenCalledTimes(1);
        expect(layoutBExisting.Status).toBe('Active');
        // Active non-flat-file EntityMap was untouched; layout B created a disambiguated map for orders
        expect(manualConnectorMap.Save).not.toHaveBeenCalled();
        expect(
            harness.createdEntityMaps.some(
                em => em.ExternalObjectName === 'orders.csv::orders::layout-customers-v1'
            )
        ).toBe(true);
    });

    it('preserves inactive configured non-flat-file EntityMaps and retries disambiguation when the layoutSuffix slot is also occupied', async () => {
        const harness = createFakeMetadataAndRunView();
        const pausedManualMap = {
            ID: 'EM-PAUSED-MANUAL',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'customers.csv::customers',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Inactive',
            SyncEnabled: false,
            Configuration: JSON.stringify({ CustomManualRule: 'keep-me' }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const collidingPrefixMap = {
            ID: 'EM-PREFIX-COLLISION',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'customers.csv::customers::layout-customers-v1',
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: false,
            Configuration: JSON.stringify({
                FlatFileSliceID: 'other-slice',
                LayoutID: 'layout-customers-v1-OTHER-LONG-ID',
                LayoutFingerprintHash: 'fp-other',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };

        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                ErrorMessage: '',
                Results: (params.EntityName === 'MJ: Company Integration Entity Maps'
                    ? [pausedManualMap, collidingPrefixMap]
                    : []) as T[],
                TotalRowCount: 2,
                ExecutionTime: 1,
                RowCount: 2,
                UserViewRunID: '',
            }),
            RunViews: async () => [],
        };

        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            createSampleLayout(),
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        expect(pausedManualMap.Save).not.toHaveBeenCalled();
        expect(collidingPrefixMap.Save).not.toHaveBeenCalled();
        expect(harness.createdEntityMaps).toHaveLength(1);
        expect(harness.createdEntityMaps[0].ExternalObjectName).not.toBe('customers.csv::customers');
        expect(harness.createdEntityMaps[0].ExternalObjectName).not.toBe('customers.csv::customers::layout-customers-v1');
    });

    it('terminates without infinite-looping on 500-char colliding SliceIDs and syncs synthetic SourceColumn="" mappings', async () => {
        const harness = createFakeMetadataAndRunView();
        const hugeSliceId = 's'.repeat(500);
        const layout = createSampleLayout();
        layout.MappingSpec.EntitySlices[0].SliceID = hugeSliceId;
        layout.MappingSpec.EntitySlices[0].FieldMappings.push(
            { SourceColumn: '', DestinationField: 'Status', DefaultValue: 'Active' },
            { SourceColumn: '', DestinationField: 'IgnoredEmpty', TransformPipelineJson: '[]', DefaultValue: null }
        );
        layout.MappingSpec.EntitySlices.push({
            ...layout.MappingSpec.EntitySlices[0],
            SliceID: hugeSliceId,
        });

        const collidingExisting = {
            ID: 'EM-EXISTING-LONG',
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: `customers.csv::customers::${'s'.repeat(198)}`,
            EntityID: '11111111-1111-4111-8111-111111111111',
            Status: 'Active',
            SyncEnabled: false,
            Configuration: JSON.stringify({
                FlatFileSliceID: 'other-slice',
                LayoutID: 'other-layout',
                LayoutFingerprintHash: 'fp-other',
            }),
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const rvProvider: IRunViewProvider = {
            RunView: async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                ErrorMessage: '',
                Results: (params.EntityName === 'MJ: Company Integration Entity Maps'
                    ? [collidingExisting]
                    : []) as T[],
                TotalRowCount: 1,
                ExecutionTime: 1,
                RowCount: 1,
                UserViewRunID: '',
            }),
            RunViews: async () => [],
        };

        await SyncFlatFileLayoutToEntityMaps(
            '11111111-1111-4111-8111-111111111111',
            layout,
            makeTestUser(),
            harness.mdProvider,
            rvProvider
        );

        expect(harness.createdEntityMaps).toHaveLength(2);
        expect(harness.createdEntityMaps[0].ExternalObjectName.length).toBeLessThanOrEqual(500);
        expect(harness.createdEntityMaps[1].ExternalObjectName.length).toBeLessThanOrEqual(500);
        expect(harness.createdEntityMaps[0].ExternalObjectName).not.toBe(
            harness.createdEntityMaps[1].ExternalObjectName
        );
        // Synthetic SourceColumn='' with DefaultValue WAS synced; empty '[]' with null default was skipped
        expect(
            harness.createdFieldMaps.some(
                fm => fm.SourceFieldName === '' && fm.DestinationFieldName === 'Status' && fm.DefaultValue === 'Active'
            )
        ).toBe(true);
        expect(harness.createdFieldMaps.some(fm => fm.DestinationFieldName === 'IgnoredEmpty')).toBe(false);
    });
});
