import { describe, it, expect, vi } from 'vitest';
import { DatabaseProviderBase, type BaseEntity, type CompositeKey, type EntityFieldInfo, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import type {
    FlatFileEntityDescriptor,
    FlatFileMappingSpec,
    FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';
import { ComputeContentHash } from '../ContentHash.js';
import {
    ComputeFlatFileExternalKeySignature,
    CreateMJFlatFileRunLogger,
    FLAT_FILE_DIRECT_RUN_TYPE,
    FlatFileConcurrentRunError,
    FlatFileImportOrchestrator,
    FlatFileIntegrationConnector,
    FlatFileRetryValidationError,
    FlatFileRunOwnershipLostError,
    MAX_SAVED_FLAT_FILE_LAYOUTS,
    ParseFlatFileSourcesFromConfig,
    ReadSavedFlatFileLayouts,
    SyncFlatFileLayoutToEntityMaps,
    UpsertSavedFlatFileLayout,
    type FlatFileExistingRecordMapEntry,
    type FlatFileLayoutStore,
    type FlatFileRecordMapStore,
    type FlatFileRecordWriteInput,
    type FlatFileRunLogger,
} from '../flat-file/index.js';

// ─── Test Helpers ────────────────────────────────────────────────────

function makeTestUser(id = 'user-001'): UserInfo {
    const user: Pick<UserInfo, 'ID' | 'Name' | 'Email'> = {
        ID: id,
        Name: 'Import Tester',
        Email: 'tester@example.com',
    };
    return user as UserInfo;
}

function makeCompanyIntegration(configJson: string | null): MJCompanyIntegrationEntity {
    const stub: Pick<MJCompanyIntegrationEntity, 'ID' | 'Configuration' | 'Name'> = {
        ID: 'CI-FLAT-001',
        Name: 'Generic Flat File Import',
        Configuration: configJson,
    };
    return stub as MJCompanyIntegrationEntity;
}

function createCommerceEntities(): FlatFileEntityDescriptor[] {
    return [
        {
            ID: '10000000-0000-4000-8000-000000000001',
            Name: 'Customers',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                { Name: 'FirstName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 50 },
                { Name: 'Email', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 100 },
            ],
        },
        {
            ID: '10000000-0000-4000-8000-000000000002',
            Name: 'Orders',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                {
                    Name: 'CustomerID',
                    Type: 'uniqueidentifier',
                    AllowsNull: false,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: '10000000-0000-4000-8000-000000000001',
                    RelatedEntityName: 'Customers',
                },
                { Name: 'OrderDate', Type: 'date', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'TotalAmount', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
            ],
        },
        {
            ID: '10000000-0000-4000-8000-000000000003',
            Name: 'Order Lines',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                {
                    Name: 'OrderID',
                    Type: 'uniqueidentifier',
                    AllowsNull: false,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: '10000000-0000-4000-8000-000000000002',
                    RelatedEntityName: 'Orders',
                },
                { Name: 'ProductSKU', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false, MaxLength: 40 },
                { Name: 'UnitPrice', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
            ],
        },
    ];
}

interface InMemoryHarness {
    DbByEntity: Map<string, Map<string, Record<string, unknown>>>;
    RecordMapsByEntity: Map<string, Map<string, FlatFileExistingRecordMapEntry>>;
    WriteOrder: string[];
    WriteCalls: FlatFileRecordWriteInput[];
    SavedConfigJson: { Value: string | null };
    RecordMapStore: FlatFileRecordMapStore;
    LayoutStore: FlatFileLayoutStore;
    RunLogger: FlatFileRunLogger;
    RunEvents: string[];
    MakeWriter: (options?: { FailExternalIdsOnce?: Set<string> }) => (input: FlatFileRecordWriteInput) => Promise<{
        Success: boolean;
        MJRecordID?: string;
        Action: 'Create' | 'Update' | 'Skip';
        ErrorMessage?: string;
    }>;
}

function createInMemoryHarness(): InMemoryHarness {
    const dbByEntity = new Map<string, Map<string, Record<string, unknown>>>();
    const recordMapsByEntity = new Map<string, Map<string, FlatFileExistingRecordMapEntry>>();
    const writeOrder: string[] = [];
    const writeCalls: FlatFileRecordWriteInput[] = [];
    const savedConfigJson: { Value: string | null } = { Value: JSON.stringify({ syncConcurrency: 4 }) };
    const runEvents: string[] = [];
    let nextIdCounter = 1;
    let runCounter = 1;

    const recordMapStore: FlatFileRecordMapStore = {
        LoadByEntity: async (_ciId, entityName) => {
            const existing = recordMapsByEntity.get(entityName.toLowerCase());
            return existing ? new Map(existing) : new Map();
        },
        Upsert: async (entry) => {
            const key = entry.EntityName.toLowerCase();
            let map = recordMapsByEntity.get(key);
            if (!map) {
                map = new Map();
                recordMapsByEntity.set(key, map);
            }
            map.set(entry.ExternalSystemRecordID.toLowerCase(), {
                EntityRecordID: entry.EntityRecordID,
                ContentHash: entry.ContentHash,
            });
        },
    };

    const layoutStore: FlatFileLayoutStore = {
        LoadLayouts: async () => ReadSavedFlatFileLayouts(savedConfigJson.Value),
        SaveLayout: async (_ciId, layout) => {
            savedConfigJson.Value = UpsertSavedFlatFileLayout(savedConfigJson.Value, layout);
        },
    };

    const runLogger: FlatFileRunLogger = {
        StartRun: async (info) => {
            const runId = `run-${runCounter++}`;
            runEvents.push(`start:${runId}:${info.RetryOfRunID ?? 'fresh'}`);
            return runId;
        },
        LogRecordDetail: async (detail) => {
            runEvents.push(`detail:${detail.EntityName}:${detail.Action}:${detail.IsSuccess}`);
        },
        FinishRun: async (info) => {
            runEvents.push(`finish:${info.RunID}:${info.Status}`);
        },
    };

    const makeWriter = (options?: { FailExternalIdsOnce?: Set<string> }) => {
        const failOnce = options?.FailExternalIdsOnce ?? new Set<string>();
        return async (input: FlatFileRecordWriteInput) => {
            writeCalls.push(input);
            if (failOnce.has(input.ExternalID)) {
                failOnce.delete(input.ExternalID);
                return {
                    Success: false,
                    Action: input.ExistingMJRecordID ? ('Update' as const) : ('Create' as const),
                    ErrorMessage: `Simulated transient failure for ${input.ExternalID}`,
                };
            }

            let table = dbByEntity.get(input.EntityName);
            if (!table) {
                table = new Map();
                dbByEntity.set(input.EntityName, table);
            }
            const isUpdate = Boolean(input.ExistingMJRecordID && table.has(input.ExistingMJRecordID));
            const mjId = isUpdate
                ? input.ExistingMJRecordID!
                : `mj-${input.EntityName.toLowerCase().replace(/\s+/g, '-')}-${nextIdCounter++}`;
            table.set(mjId, { ID: mjId, ...input.MappedFields });
            writeOrder.push(`${input.EntityName}:${input.ExternalID}`);

            return {
                Success: true,
                MJRecordID: mjId,
                Action: isUpdate ? ('Update' as const) : ('Create' as const),
            };
        };
    };

    return {
        DbByEntity: dbByEntity,
        RecordMapsByEntity: recordMapsByEntity,
        WriteOrder: writeOrder,
        WriteCalls: writeCalls,
        SavedConfigJson: savedConfigJson,
        RecordMapStore: recordMapStore,
        LayoutStore: layoutStore,
        RunLogger: runLogger,
        RunEvents: runEvents,
        MakeWriter: makeWriter,
    };
}

// ─── Connector Tests ─────────────────────────────────────────────────

describe('FlatFileIntegrationConnector', () => {
    it('supports TestConnection, DiscoverObjects, DiscoverFields, and paginated FetchChanges', async () => {
        const csv = [
            'CustomerCode,Email,LifetimeSpend',
            'C1,c1@example.com,100.00',
            'C2,c2@example.com,200.50',
            'C3,c3@example.com,300.00',
            'C4,c4@example.com,400.25',
            'C5,c5@example.com,500.00',
        ].join('\n');

        const loader = vi.fn(async () => ({ ContentText: csv }));
        const connector = new FlatFileIntegrationConnector(loader);
        const ci = makeCompanyIntegration(
            JSON.stringify({
                flatFileSources: [
                    {
                        FileName: 'customers.csv',
                        SheetName: 'Customers',
                        KeyColumns: ['CustomerCode'],
                        StoragePath: 'storage://imports/customers.csv',
                    },
                ],
            })
        );
        const user = makeTestUser();

        expect(connector.SupportsWrite).toBe(false);
        expect(connector.SupportsIncrementalSync).toBe(false);

        const conn = await connector.TestConnection(ci, user);
        expect(conn.Success).toBe(true);
        expect(conn.Message).toContain('1 sheet(s)');

        const objects = await connector.DiscoverObjects(ci, user);
        expect(objects).toHaveLength(1);
        expect(objects[0]).toMatchObject({
            Name: 'Customers',
            SupportsWrite: false,
            SupportsIncrementalSync: false,
        });

        const fields = await connector.DiscoverFields(ci, 'Customers', user);
        expect(fields.map(f => f.Name)).toEqual(['CustomerCode', 'Email', 'LifetimeSpend']);
        expect(fields[0].IsPrimaryKey).toBe(true);
        expect(fields[0].IsUniqueKey).toBe(true);
        expect(fields[0].AllowsNull).toBe(true);
        expect(fields[2].DataType).toBe('decimal');

        // Paginate 5 rows with BatchSize = 2 -> 3 pages (2, 2, 1)
        const page1 = await connector.FetchChanges({
            CompanyIntegration: ci,
            ObjectName: 'Customers',
            WatermarkValue: null,
            BatchSize: 2,
            ContextUser: user,
        });
        expect(page1.Records).toHaveLength(2);
        expect(page1.HasMore).toBe(true);
        expect(page1.NextOffset).toBe(2);
        expect(page1.SourceTotalRecords).toBe(5);
        expect(page1.Records.map(r => r.ExternalID)).toEqual(['C1', 'C2']);

        const page2 = await connector.FetchChanges({
            CompanyIntegration: ci,
            ObjectName: 'Customers',
            WatermarkValue: null,
            BatchSize: 2,
            CurrentOffset: page1.NextOffset,
            ContextUser: user,
        });
        expect(page2.Records.map(r => r.ExternalID)).toEqual(['C3', 'C4']);
        expect(page2.HasMore).toBe(true);

        const page3 = await connector.FetchChanges({
            CompanyIntegration: ci,
            ObjectName: 'Customers',
            WatermarkValue: null,
            BatchSize: 2,
            CurrentOffset: page2.NextOffset,
            ContextUser: user,
        });
        expect(page3.Records.map(r => r.ExternalID)).toEqual(['C5']);
        expect(page3.HasMore).toBe(false);
        expect(page3.NextOffset).toBeUndefined();
    });

    it('reports failure from TestConnection when no sources are configured', async () => {
        const connector = new FlatFileIntegrationConnector();
        const res = await connector.TestConnection(makeCompanyIntegration(null), makeTestUser());
        expect(res.Success).toBe(false);
    });

    it('preserves StorageAccountID and StorageAccountName when parsing flatFileSources config', () => {
        const parsed = ParseFlatFileSourcesFromConfig(
            JSON.stringify({
                flatFileSources: [
                    {
                        FileName: 'orders.xlsx',
                        StoragePath: 'imports/orders.xlsx',
                        StorageAccountID: 'ACC-1',
                        StorageAccountName: 'Primary Bucket',
                    },
                ],
            })
        );
        expect(parsed).toHaveLength(1);
        expect(parsed[0].StorageAccountID).toBe('ACC-1');
        expect(parsed[0].StorageAccountName).toBe('Primary Bucket');
    });
});

// ─── Orchestrator Tests ──────────────────────────────────────────────

describe('FlatFileImportOrchestrator', () => {
    function buildThreeLayerMappingSpec(): FlatFileMappingSpec {
        return {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-three-layer',
            Name: 'Commerce Three-Layer Import',
            RejectOnValidationError: true,
            SaveLayoutForReuse: true,
            EntitySlices: [
                {
                    SliceID: 'slice-lines',
                    SourceFileName: 'commerce.csv',
                    SourceSheetName: 'commerce',
                    TargetEntityName: 'Order Lines',
                    ExternalKeyColumns: ['LineCode'],
                    FieldMappings: [
                        { SourceColumn: 'SKU', DestinationField: 'ProductSKU' },
                        { SourceColumn: 'LinePrice', DestinationField: 'UnitPrice' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'OrderID',
                            ParentEntityName: 'Orders',
                            SourceParentKeyColumn: 'OrderCode',
                            IsRequired: true,
                        },
                    ],
                },
                {
                    SliceID: 'slice-orders',
                    SourceFileName: 'commerce.csv',
                    SourceSheetName: 'commerce',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'OrderTotal', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'CustomerID',
                            ParentEntityName: 'Customers',
                            SourceParentKeyColumn: 'CustCode',
                            IsRequired: true,
                        },
                    ],
                },
                {
                    SliceID: 'slice-customers',
                    SourceFileName: 'commerce.csv',
                    SourceSheetName: 'commerce',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        {
                            SourceColumn: 'FirstName',
                            DestinationField: 'FirstName',
                            // Exercise real MJ FieldMappingEngine / FieldTransformEngine pipeline
                            TransformPipelineJson: JSON.stringify([
                                { Type: 'custom', Config: { Expression: 'String(value).trim()' }, OnError: 'Fail' },
                            ]),
                        },
                        {
                            SourceColumn: 'Email',
                            DestinationField: 'Email',
                            TransformPipelineJson: JSON.stringify([
                                { Type: 'custom', Config: { Expression: 'String(value).toLowerCase()' }, OnError: 'Fail' },
                            ]),
                        },
                    ],
                },
            ],
        };
    }

    it('executes Customers -> Orders -> Order Lines in topological order, resolves FKs, and saves layout', async () => {
        const csv = [
            'CustCode,FirstName,Email,OrderCode,OrderDate,OrderTotal,LineCode,SKU,LinePrice',
            'CUST-1,"  Alice  ",ALICE@EXAMPLE.COM,ORD-1,2026-04-01,100.00,LINE-1,WIDGET-A,60.00',
            'CUST-1,"  Alice  ",ALICE@EXAMPLE.COM,ORD-1,2026-04-01,100.00,LINE-2,WIDGET-B,40.00',
        ].join('\n');

        const harness = createInMemoryHarness();
        const orchestrator = new FlatFileImportOrchestrator({
            RecordWriter: harness.MakeWriter(),
            RecordMapStore: harness.RecordMapStore,
            LayoutStore: harness.LayoutStore,
            RunLogger: harness.RunLogger,
        });

        const result = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'commerce.csv', ContentText: csv }],
            MappingSpec: buildThreeLayerMappingSpec(),
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });

        expect(result.Success).toBe(true);
        expect(result.RejectedByPreflight).toBe(false);
        expect(result.RecordsCreated).toBe(4); // 1 customer + 1 order + 2 lines
        expect(result.RecordsErrored).toBe(0);
        expect(result.LayoutSaved).toBe(true);

        // Topological write order: Customers before Orders before Order Lines
        expect(harness.WriteOrder).toEqual([
            'Customers:CUST-1',
            'Orders:ORD-1',
            'Order Lines:LINE-1',
            'Order Lines:LINE-2',
        ]);

        // FieldMappingEngine transforms applied
        const customers = Array.from(harness.DbByEntity.get('Customers')!.values());
        expect(customers[0]['FirstName']).toBe('Alice');
        expect(customers[0]['Email']).toBe('alice@example.com');

        // ReferenceResolver replaced external keys with created parent MJ IDs
        const customerId = customers[0]['ID'] as string;
        const orders = Array.from(harness.DbByEntity.get('Orders')!.values());
        expect(orders[0]['CustomerID']).toBe(customerId);
        const orderId = orders[0]['ID'] as string;
        const lines = Array.from(harness.DbByEntity.get('Order Lines')!.values());
        expect(lines.every(l => l['OrderID'] === orderId)).toBe(true);
    });

    it('rejects invalid input at pre-flight with ZERO writes when RejectOnValidationError is true', async () => {
        const badCsv = [
            'CustCode,FirstName,Email,OrderCode,OrderDate,OrderTotal,LineCode,SKU,LinePrice',
            'CUST-1,Alice,alice@example.com,ORD-1,bad-date,not-a-number,LINE-1,WIDGET-A,50.00',
        ].join('\n');

        const harness = createInMemoryHarness();
        const orchestrator = new FlatFileImportOrchestrator({
            RecordWriter: harness.MakeWriter(),
            RecordMapStore: harness.RecordMapStore,
            LayoutStore: harness.LayoutStore,
        });

        const result = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'commerce.csv', ContentText: badCsv }],
            MappingSpec: buildThreeLayerMappingSpec(),
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });

        expect(result.Success).toBe(false);
        expect(result.RejectedByPreflight).toBe(true);
        expect(result.DryRun.ErrorCount).toBeGreaterThan(0);
        expect(result.RecordsProcessed).toBe(0);
        expect(harness.WriteCalls).toHaveLength(0);
    });

    it('supports idempotent retry after mid-run failure with ZERO duplicates and 100% completion', async () => {
        const csv = [
            'CustCode,FirstName,Email,OrderCode,OrderDate,OrderTotal',
            'CUST-1,Alice,alice@example.com,ORD-1,2026-04-01,100.00',
            'CUST-2,Bob,bob@example.com,ORD-2,2026-04-02,200.00',
            'CUST-3,Cara,cara@example.com,ORD-3,2026-04-03,300.00',
        ].join('\n');

        const spec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-retry',
            Name: 'Customers & Orders',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 's-cust',
                    SourceFileName: 'batch.csv',
                    SourceSheetName: 'batch',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                },
                {
                    SliceID: 's-ord',
                    SourceFileName: 'batch.csv',
                    SourceSheetName: 'batch',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'OrderTotal', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        {
                            DestinationField: 'CustomerID',
                            ParentEntityName: 'Customers',
                            SourceParentKeyColumn: 'CustCode',
                            IsRequired: true,
                        },
                    ],
                },
            ],
        };

        const harness = createInMemoryHarness();
        const writer = harness.MakeWriter({ FailExternalIdsOnce: new Set(['CUST-2']) });
        const orchestrator = new FlatFileImportOrchestrator({
            RecordWriter: writer,
            RecordMapStore: harness.RecordMapStore,
            LayoutStore: harness.LayoutStore,
            RunLogger: harness.RunLogger,
        });

        // Run 1: CUST-2 fails mid-run -> ORD-2 cannot resolve CUST-2
        const run1 = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'batch.csv', ContentText: csv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });

        expect(run1.Success).toBe(false);
        expect(run1.RecordsCreated).toBe(4); // CUST-1, CUST-3, ORD-1, ORD-3
        expect(run1.RecordsErrored).toBe(2); // CUST-2 write failure + ORD-2 unresolved parent
        expect(harness.DbByEntity.get('Customers')!.size).toBe(2);
        expect(harness.DbByEntity.get('Orders')!.size).toBe(2);

        // Run 2: Idempotent retry of the exact same file -> skips 4 completed, creates 2 missing
        const run2 = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'batch.csv', ContentText: csv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            RetryOfRunID: run1.RunID,
            ContextUser: makeTestUser(),
        });

        expect(run2.Success).toBe(true);
        expect(run2.RetryOfRunID).toBe(run1.RunID);
        expect(run2.RecordsSkipped).toBe(4);
        expect(run2.RecordsCreated).toBe(2);
        expect(run2.RecordsUpdated).toBe(0);
        expect(run2.RecordsErrored).toBe(0);
        expect(harness.DbByEntity.get('Customers')!.size).toBe(3);
        expect(harness.DbByEntity.get('Orders')!.size).toBe(3);

        // Run 3: Re-import with updated email on CUST-1 -> updates 1 in place, skips 5 unchanged
        const updatedCsv = csv.replace('alice@example.com', 'alice.updated@example.com');
        const run3 = await orchestrator.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'batch.csv', ContentText: updatedCsv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });

        expect(run3.Success).toBe(true);
        expect(run3.RecordsUpdated).toBe(1);
        expect(run3.RecordsSkipped).toBe(5);
        expect(run3.RecordsCreated).toBe(0);
        expect(harness.DbByEntity.get('Customers')!.size).toBe(3);
    });

    it('round-trips saved layouts via UpsertSavedFlatFileLayout / ReadSavedFlatFileLayouts and auto-matches in PreviewImport', async () => {
        const initialConfig = JSON.stringify({ syncConcurrency: 8, customFlag: true });
        const csv = 'CustCode,FirstName,Email\nC1,Alice,alice@example.com\n';
        const harness = createInMemoryHarness();
        const orchestrator = new FlatFileImportOrchestrator({
            RecordWriter: harness.MakeWriter(),
            RecordMapStore: harness.RecordMapStore,
            LayoutStore: harness.LayoutStore,
        });

        // Initial preview computes fingerprint
        const firstPreview = await orchestrator.PreviewImport({
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        const fpHash = firstPreview.Sheets[0].Fingerprint.Hash;

        const savedLayout: FlatFileSavedLayout = {
            LayoutID: 'layout-1',
            Name: 'Monthly Customers',
            FingerprintHash: fpHash,
            NormalizedHeaders: firstPreview.Sheets[0].Fingerprint.NormalizedHeaders,
            UpdatedAt: '2026-04-01T00:00:00Z',
            UsageCount: 1,
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: fpHash,
                Name: 'Monthly Customers',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-cust',
                        SourceFileName: 'customers.csv',
                        SourceSheetName: 'customers',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['CustCode'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    },
                ],
            },
        };

        const config1 = UpsertSavedFlatFileLayout(initialConfig, savedLayout);
        const config2 = UpsertSavedFlatFileLayout(config1, savedLayout);

        const parsedConfig = JSON.parse(config2) as Record<string, unknown>;
        expect(parsedConfig['syncConcurrency']).toBe(8);
        expect(parsedConfig['customFlag']).toBe(true);

        const layouts = ReadSavedFlatFileLayouts(config2);
        expect(layouts).toHaveLength(1);
        expect(layouts[0].UsageCount).toBe(2);

        // Save into harness store and verify PreviewImport auto-matches saved layout + runs dry-run
        harness.SavedConfigJson.Value = config2;
        const matchedPreview = await orchestrator.PreviewImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(matchedPreview.MatchedSavedLayout?.LayoutID).toBe('layout-1');
        expect(matchedPreview.DryRun?.IsValid).toBe(true);
        expect(matchedPreview.DryRun?.TotalPlannedRecords).toBe(1);
    });

    it('finalizes runs on abort, keeps counts accurate on map-upsert failure, tolerates SaveLayout failures, and defaults RejectOnValidationError to true', async () => {
        const csv = 'CustCode,FirstName,Email\nC1,Alice,alice@example.com\n';
        const spec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-edge',
            Name: 'Edge Import',
            RejectOnValidationError: true,
            SaveLayoutForReuse: true,
            EntitySlices: [
                {
                    SliceID: 's-cust',
                    SourceFileName: 'customers.csv',
                    SourceSheetName: 'customers',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                },
            ],
        };

        // 1. Map upsert failure must not double-count Created + Errored
        const hMap = createInMemoryHarness();
        const mapFailOrch = new FlatFileImportOrchestrator({
            RecordWriter: hMap.MakeWriter(),
            RecordMapStore: {
                LoadByEntity: async () => new Map(),
                Upsert: async () => {
                    throw new Error('record map write failed');
                },
            },
            LayoutStore: hMap.LayoutStore,
            RunLogger: hMap.RunLogger,
        });
        const mapFailRes = await mapFailOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(mapFailRes.Success).toBe(false);
        expect(mapFailRes.RecordsProcessed).toBe(1);
        expect(mapFailRes.RecordsCreated).toBe(0);
        expect(mapFailRes.RecordsErrored).toBe(1);
        expect(hMap.RunEvents).toContain('finish:run-1:Failed');

        // 2. SaveLayout failure after clean record writes still returns Success with LayoutSaved=false
        const hLayout = createInMemoryHarness();
        const layoutFailOrch = new FlatFileImportOrchestrator({
            RecordWriter: hLayout.MakeWriter(),
            RecordMapStore: hLayout.RecordMapStore,
            LayoutStore: {
                LoadLayouts: async () => [],
                SaveLayout: async () => {
                    throw new Error('permission denied');
                },
            },
            RunLogger: hLayout.RunLogger,
        });
        const layoutFailRes = await layoutFailOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(layoutFailRes.Success).toBe(true);
        expect(layoutFailRes.LayoutSaved).toBe(false);
        expect(hLayout.RunEvents).toContain('finish:run-1:Success');

        // 3. Throwing LogRecordDetail is isolated (does NOT double-count RecordsErrored or abort import),
        //    while AbortSignal cancellation finalizes the run as 'Cancelled' with accurate committed counts.
        const hLogDrop = createInMemoryHarness();
        const logDropOrch = new FlatFileImportOrchestrator({
            RecordWriter: hLogDrop.MakeWriter(),
            RecordMapStore: hLogDrop.RecordMapStore,
            LayoutStore: hLogDrop.LayoutStore,
            RunLogger: {
                ...hLogDrop.RunLogger,
                LogRecordDetail: async () => {
                    throw new Error('run detail db drop');
                },
            },
        });
        const logDropRes = await logDropOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            MappingSpec: spec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(logDropRes.Success).toBe(true);
        expect(logDropRes.RecordsCreated).toBe(1);
        expect(logDropRes.RecordsErrored).toBe(0);
        expect(hLogDrop.RunEvents).toContain('finish:run-1:Success');

        const hAbort = createInMemoryHarness();
        const abortController = new AbortController();
        const abortOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                const res = await hAbort.MakeWriter()(input);
                abortController.abort();
                return res;
            },
            RecordMapStore: hAbort.RecordMapStore,
            LayoutStore: hAbort.LayoutStore,
            RunLogger: hAbort.RunLogger,
        });
        const twoRowCsv = 'CustCode,FirstName,Email\nC-1,Alice,a@example.com\nC-2,Bob,b@example.com\n';
        await expect(
            abortOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-FLAT-001',
                Files: [{ FileName: 'customers.csv', ContentText: twoRowCsv }],
                MappingSpec: spec,
                Entities: createCommerceEntities(),
                AbortSignal: abortController.signal,
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/cancelled/i);
        expect(hAbort.RunEvents).toContain('finish:run-1:Cancelled');

        // 4. Throwing AI provider falls back softly to heuristics
        const aiFallbackOrch = new FlatFileImportOrchestrator({
            LayoutStore: hAbort.LayoutStore,
            AiSuggestionProvider: async () => {
                throw new Error('LLM timeout');
            },
        });
        const preview = await aiFallbackOrch.PreviewImport({
            Files: [{ FileName: 'customers.csv', ContentText: csv }],
            Entities: createCommerceEntities(),
            UseAiSuggestions: true,
            ContextUser: makeTestUser(),
        });
        expect(preview.Suggestions.length).toBeGreaterThan(0);

        // 5. Missing RejectOnValidationError defaults to true & empty fingerprints do not collide
        const layouts = ReadSavedFlatFileLayouts(
            JSON.stringify({
                flatFileLayouts: [
                    {
                        LayoutID: 'L1',
                        Name: 'No Flag',
                        FingerprintHash: 'h1',
                        MappingSpec: { Version: '1.0', EntitySlices: [] },
                    },
                ],
            })
        );
        expect(layouts[0].MappingSpec.RejectOnValidationError).toBe(true);
        const upsertedEmpty = UpsertSavedFlatFileLayout(
            UpsertSavedFlatFileLayout(null, {
                LayoutID: 'A',
                Name: 'Layout A',
                FingerprintHash: 'hash-a',
                NormalizedHeaders: [],
                MappingSpec: { ...spec, LayoutFingerprintHash: 'hash-a' },
                UpdatedAt: '2026-04-01T00:00:00Z',
                UsageCount: 1,
            }),
            {
                LayoutID: 'B',
                Name: 'Layout B',
                FingerprintHash: '',
                NormalizedHeaders: [],
                MappingSpec: { ...spec, LayoutFingerprintHash: '' },
                UpdatedAt: '2026-04-02T00:00:00Z',
                UsageCount: 1,
            }
        );
        expect((JSON.parse(upsertedEmpty) as { flatFileLayouts: unknown[] }).flatFileLayouts).toHaveLength(2);

        // 6. Preserves an existing empty-hash layout when upserting another layout
        const withSecondEmpty = UpsertSavedFlatFileLayout(
            JSON.stringify({
                flatFileLayouts: [
                    {
                        LayoutID: 'E1',
                        Name: 'Empty 1',
                        FingerprintHash: '',
                        NormalizedHeaders: [],
                        MappingSpec: { ...spec, LayoutFingerprintHash: '' },
                        UpdatedAt: '2026-04-01T00:00:00Z',
                        UsageCount: 1,
                    },
                ],
            }),
            {
                LayoutID: 'E2',
                Name: 'Empty 2',
                FingerprintHash: '',
                NormalizedHeaders: [],
                MappingSpec: { ...spec, LayoutFingerprintHash: '' },
                UpdatedAt: '2026-04-02T00:00:00Z',
                UsageCount: 1,
            }
        );
        expect((JSON.parse(withSecondEmpty) as { flatFileLayouts: unknown[] }).flatFileLayouts).toHaveLength(2);

        // 7. Failed parent RecordMapStore.Upsert must not cache parent ID in memory for downstream children
        const hCascade = createInMemoryHarness();
        const cascadeSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'h-cascade',
            Name: 'Cascade',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 's-c',
                    SourceFileName: 'combo.csv',
                    SourceSheetName: 'combo',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        { SourceColumn: 'CustCode', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                },
                {
                    SliceID: 's-o',
                    SourceFileName: 'combo.csv',
                    SourceSheetName: 'combo',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderCode'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustCode', IsRequired: true },
                    ],
                },
            ],
        };
        const cascadeOrch = new FlatFileImportOrchestrator({
            RecordWriter: hCascade.MakeWriter(),
            RecordMapStore: {
                LoadByEntity: async () => new Map(),
                Upsert: async entry => {
                    if (entry.EntityName === 'Customers') {
                        throw new Error('parent map upsert failed');
                    }
                },
            },
            LayoutStore: hCascade.LayoutStore,
            RunLogger: hCascade.RunLogger,
        });
        const cascadeRes = await cascadeOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'combo.csv', ContentText: 'CustCode,Email,OrderCode,OrderDate,TotalAmount\nC1,a@b.com,O1,2026-04-01,10\n' }],
            MappingSpec: cascadeSpec,
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(cascadeRes.Success).toBe(false);
        expect(cascadeRes.Errors.some(e => e.EntityName === 'Orders' && e.ErrorCode === 'UNRESOLVED_REFERENCE')).toBe(true);
    });

    it('matches metadata IntegrationName, coerces formatted values at runtime, resolves same-batch self-refs out of order, and restores defaults & IS-A fields in defaultWriteRecord', async () => {
        // 1. Connector IntegrationName matches metadata/integrations/.flat-file-integration.json
        const connector = new FlatFileIntegrationConnector();
        expect(connector.IntegrationName).toBe('Flat File Import');

        // 2. Runtime coercion aligns currency, parens, comma ints, and yes/no booleans with pre-flight validation
        const typedEntities: FlatFileEntityDescriptor[] = [
            {
                ID: '20000000-0000-4000-8000-000000000001',
                Name: 'Accounts',
                Fields: [
                    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                    { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'Balance', Type: 'decimal', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'Adjustment', Type: 'money', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'SeatCount', Type: 'int', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'IsActive', Type: 'bit', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
                ],
            },
        ];
        const hCoerce = createInMemoryHarness();
        const coerceOrch = new FlatFileImportOrchestrator({
            RecordWriter: hCoerce.MakeWriter(),
            RecordMapStore: hCoerce.RecordMapStore,
            LayoutStore: hCoerce.LayoutStore,
        });
        const coerceRes = await coerceOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [
                {
                    FileName: 'accounts.csv',
                    ContentText: 'Code,Balance,Adjustment,SeatCount,IsActive\nA1,"$1,234.50",(45.00),"1,000",yes\n',
                },
            ],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-coerce',
                Name: 'Accounts',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-acc',
                        SourceFileName: 'accounts.csv',
                        SourceSheetName: 'accounts',
                        TargetEntityName: 'Accounts',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [
                            { SourceColumn: 'Code', DestinationField: 'Code' },
                            { SourceColumn: 'Balance', DestinationField: 'Balance' },
                            { SourceColumn: 'Adjustment', DestinationField: 'Adjustment' },
                            { SourceColumn: 'SeatCount', DestinationField: 'SeatCount' },
                            { SourceColumn: 'IsActive', DestinationField: 'IsActive' },
                        ],
                    },
                ],
            },
            Entities: typedEntities,
            ContextUser: makeTestUser(),
        });
        expect(coerceRes.Success).toBe(true);
        expect(hCoerce.WriteCalls[0].MappedFields).toMatchObject({
            Code: 'A1',
            Balance: 1234.5,
            Adjustment: -45,
            SeatCount: 1000,
            IsActive: true,
        });

        // 3. Same-batch self-referencing hierarchy succeeds even when child rows appear before parent rows
        const nodeEntities: FlatFileEntityDescriptor[] = [
            {
                ID: '30000000-0000-4000-8000-000000000001',
                Name: 'Categories',
                Fields: [
                    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                    { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, RelatedEntityName: 'Categories' },
                ],
            },
        ];
        const hTree = createInMemoryHarness();
        const treeOrch = new FlatFileImportOrchestrator({
            RecordWriter: hTree.MakeWriter(),
            RecordMapStore: hTree.RecordMapStore,
            LayoutStore: hTree.LayoutStore,
        });
        const treeRes = await treeOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [
                {
                    FileName: 'tree.csv',
                    // Grandchild (C3) -> Child (C2) -> Root (C1), intentionally reverse-ordered
                    ContentText: 'Code,ParentCode\nC3,C2\nC2,C1\nC1,\n',
                },
            ],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-tree',
                Name: 'Tree',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-cat',
                        SourceFileName: 'tree.csv',
                        SourceSheetName: 'tree',
                        TargetEntityName: 'Categories',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [{ SourceColumn: 'Code', DestinationField: 'Code' }],
                        ReferenceMappings: [
                            { DestinationField: 'ParentID', ParentEntityName: 'Categories', SourceParentKeyColumn: 'ParentCode', IsRequired: false },
                        ],
                    },
                ],
            },
            Entities: nodeEntities,
            ContextUser: makeTestUser(),
        });
        expect(treeRes.Success).toBe(true);
        expect(treeRes.RecordsCreated).toBe(3);
        expect(treeRes.RecordsErrored).toBe(0);
        expect(hTree.WriteOrder).toEqual(['Categories:C1', 'Categories:C2', 'Categories:C3']);
        const c1Id = hTree.RecordMapsByEntity.get('categories')!.get('c1')!.EntityRecordID;
        const c2Id = hTree.RecordMapsByEntity.get('categories')!.get('c2')!.EntityRecordID;
        expect(hTree.WriteCalls[1].MappedFields['ParentID']).toBe(c1Id);
        expect(hTree.WriteCalls[2].MappedFields['ParentID']).toBe(c2Id);

        // 4. defaultWriteRecord calls NewRecord() when InnerLoad returns false, allows IS-A parent fields via SetMany, and counts Create accurately
        const newRecordSpy = vi.fn();
        const setManySpy = vi.fn();
        const loggedActions: string[] = [];
        const fakePkField: Pick<EntityFieldInfo, 'Name' | 'Type'> = { Name: 'ID', Type: 'uniqueidentifier' };
        const fakeEntityInfo: Pick<EntityInfo, 'Name' | 'PrimaryKeys' | 'FirstPrimaryKey'> = {
            Name: 'Customers',
            PrimaryKeys: [fakePkField as EntityFieldInfo],
            FirstPrimaryKey: fakePkField as EntityFieldInfo,
        };
        const fakePrimaryKey: Pick<CompositeKey, 'ToCompactURLSegment'> = {
            ToCompactURLSegment: () => 'RECREATED-ID-1',
        };
        const fakeEntity: Pick<
            BaseEntity,
            'EntityInfo' | 'InnerLoad' | 'NewRecord' | 'GetFieldByName' | 'SetMany' | 'Save' | 'PrimaryKey'
        > = {
            EntityInfo: fakeEntityInfo as EntityInfo,
            InnerLoad: vi.fn(async () => false),
            NewRecord: newRecordSpy,
            // Returning undefined simulates an IS-A parent field handled by SetMany rather than GetFieldByName
            GetFieldByName: vi.fn(() => undefined),
            SetMany: setManySpy,
            Save: vi.fn(async () => true),
            PrimaryKey: fakePrimaryKey as CompositeKey,
        };
        const fakeProvider: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
            Entities: [],
            GetEntityObject: vi.fn(async () => fakeEntity as BaseEntity) as IMetadataProvider['GetEntityObject'],
        };

        const staleMap = new Map<string, FlatFileExistingRecordMapEntry>([
            ['c1', { EntityRecordID: 'DELETED-ID-1', ContentHash: 'old-hash' }],
        ]);
        const defaultWriterOrch = new FlatFileImportOrchestrator({
            MetadataProvider: fakeProvider as IMetadataProvider,
            RecordMapStore: {
                LoadByEntity: async () => new Map(staleMap),
                Upsert: async () => undefined,
            },
            LayoutStore: {
                LoadLayouts: async () => [],
                SaveLayout: async () => undefined,
            },
            RunLogger: {
                StartRun: async () => 'run-recreate-1',
                LogRecordDetail: async row => {
                    loggedActions.push(row.Action);
                },
                FinishRun: async () => undefined,
            },
        });
        const recreateRes = await defaultWriterOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'cust.csv', ContentText: 'CustCode,FirstName,Email\nC1,Alice,alice@example.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-recreate',
                Name: 'Recreate',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-c',
                        SourceFileName: 'cust.csv',
                        SourceSheetName: 'cust',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['CustCode'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    },
                ],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(recreateRes.Success).toBe(true);
        expect(newRecordSpy).toHaveBeenCalledTimes(1);
        expect(setManySpy).toHaveBeenCalledWith(
            expect.objectContaining({ FirstName: 'Alice', Email: 'alice@example.com' }),
            false
        );
        expect(recreateRes.RecordsCreated).toBe(1);
        expect(recreateRes.RecordsUpdated).toBe(0);
        expect(loggedActions).toEqual(['INSERT']);
    });

    it('skips unchanged updates via !entity.Dirty, does not blindly skip on RetryOfRunID, orders cross-slice self-refs, handles keyless rows & optional FK clearing, sets run leases, and disambiguates/caches connector sheets', async () => {
        // 1. defaultWriteRecord skips unchanged records via entity.Dirty === false (zero Save() / Upsert() calls)
        //    and applies edits on RetryOfRunID when ContentHash is undefined (standard live DB entities)
        const saveUnchanged = vi.fn(async () => true);
        const upsertSpy = vi.fn(async () => undefined);
        const fakePkField: Pick<EntityFieldInfo, 'Name' | 'Type'> = { Name: 'ID', Type: 'uniqueidentifier' };
        const fakeEntityInfo: Pick<EntityInfo, 'Name' | 'PrimaryKeys' | 'FirstPrimaryKey'> = {
            Name: 'Customers',
            PrimaryKeys: [fakePkField as EntityFieldInfo],
            FirstPrimaryKey: fakePkField as EntityFieldInfo,
        };
        let simulateDirty = false;
        const fakeEntity = {
            EntityInfo: fakeEntityInfo as EntityInfo,
            InnerLoad: vi.fn(async () => true),
            NewRecord: vi.fn(),
            GetFieldByName: vi.fn(() => undefined),
            SetMany: vi.fn(),
            Save: saveUnchanged,
            get Dirty() {
                return simulateDirty;
            },
            PrimaryKey: {
                KeyValuePairs: [{ FieldName: 'ID', Value: 'EXISTING-CUST-1' }],
                ToCompactURLSegment: () => 'EXISTING-CUST-1',
            } as unknown as CompositeKey,
        };
        const fakeProvider: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
            Entities: [],
            GetEntityObject: vi.fn(async () => fakeEntity as unknown as BaseEntity) as IMetadataProvider['GetEntityObject'],
        };
        const liveStyleMap = new Map<string, FlatFileExistingRecordMapEntry>([
            // Live DB RecordMapStore without __mj_UpdatedAt / ContentHash leaves ContentHash undefined
            ['c1', { EntityRecordID: 'EXISTING-CUST-1', ContentHash: undefined }],
        ]);
        const liveOrch = new FlatFileImportOrchestrator({
            MetadataProvider: fakeProvider as IMetadataProvider,
            RecordMapStore: {
                LoadByEntity: async () => new Map(liveStyleMap),
                Upsert: upsertSpy,
            },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
            RunLogger: {
                StartRun: async () => 'run-live-1',
                LogRecordDetail: async () => undefined,
                FinishRun: async () => undefined,
            },
        });
        const custSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-live',
            Name: 'Live Customers',
            RejectOnValidationError: true,
            EntitySlices: [
                {
                    SliceID: 's-c',
                    SourceFileName: 'cust.csv',
                    SourceSheetName: 'cust',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['CustCode'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                },
            ],
        };

        // Unchanged (Dirty === false) -> Skip without Save() or RecordMapStore.Upsert()
        simulateDirty = false;
        const skipRes = await liveOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'cust.csv', ContentText: 'CustCode,FirstName,Email\nC1,Alice,alice@example.com\n' }],
            MappingSpec: custSpec,
            Entities: createCommerceEntities(),
            RetryOfRunID: 'RUN-PREV-1',
            ContextUser: makeTestUser(),
        });
        expect(skipRes.Success).toBe(true);
        expect(skipRes.RecordsSkipped).toBe(1);
        expect(saveUnchanged).not.toHaveBeenCalled();
        expect(upsertSpy).not.toHaveBeenCalled();

        // Edited (Dirty === true) on RetryOfRunID -> MUST update (not blindly skipped!)
        simulateDirty = true;
        const editRetryRes = await liveOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'cust.csv', ContentText: 'CustCode,FirstName,Email\nC1,Alice Updated,alice@example.com\n' }],
            MappingSpec: custSpec,
            Entities: createCommerceEntities(),
            RetryOfRunID: 'RUN-PREV-1',
            ContextUser: makeTestUser(),
        });
        expect(editRetryRes.Success).toBe(true);
        expect(editRetryRes.RecordsUpdated).toBe(1);
        expect(saveUnchanged).toHaveBeenCalledTimes(1);

        // 2. Cross-slice self-referencing ordering + optional FK blank cell explicitly sets null
        const catEntities: FlatFileEntityDescriptor[] = [
            {
                ID: '30000000-0000-4000-8000-000000000001',
                Name: 'Categories',
                Fields: [
                    { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                    { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    { Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, RelatedEntityName: 'Categories' },
                ],
            },
        ];
        const hCross = createInMemoryHarness();
        const crossOrch = new FlatFileImportOrchestrator({
            RecordWriter: hCross.MakeWriter(),
            RecordMapStore: hCross.RecordMapStore,
            LayoutStore: hCross.LayoutStore,
        });
        const crossRes = await crossOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [
                { FileName: 'children.csv', ContentText: 'Code,ParentCode\nCHILD-1,ROOT-1\n' },
                { FileName: 'roots.csv', ContentText: 'Code,ParentCode\nROOT-1,\n' },
            ],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-cross',
                Name: 'Cross-Slice Tree',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-children',
                        SourceFileName: 'children.csv',
                        SourceSheetName: 'children',
                        TargetEntityName: 'Categories',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [{ SourceColumn: 'Code', DestinationField: 'Code' }],
                        ReferenceMappings: [
                            { DestinationField: 'ParentID', ParentEntityName: 'Categories', SourceParentKeyColumn: 'ParentCode', IsRequired: false },
                        ],
                    },
                    {
                        SliceID: 's-roots',
                        SourceFileName: 'roots.csv',
                        SourceSheetName: 'roots',
                        TargetEntityName: 'Categories',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [{ SourceColumn: 'Code', DestinationField: 'Code' }],
                        ReferenceMappings: [
                            { DestinationField: 'ParentID', ParentEntityName: 'Categories', SourceParentKeyColumn: 'ParentCode', IsRequired: false },
                        ],
                    },
                ],
            },
            Entities: catEntities,
            ContextUser: makeTestUser(),
        });
        expect(crossRes.Success).toBe(true);
        expect(hCross.WriteOrder).toEqual(['Categories:ROOT-1', 'Categories:CHILD-1']);
        // Blank optional FK explicitly cleared to null
        expect(hCross.WriteCalls[0].MappedFields['ParentID']).toBeNull();
        expect(hCross.WriteCalls[1].MappedFields['ParentID']).toBeTruthy();

        // 3. Keyless rows do not clobber each other or upsert empty ExternalID
        const hKeyless = createInMemoryHarness();
        const keylessUpsert = vi.fn(hKeyless.RecordMapStore.Upsert);
        const keylessOrch = new FlatFileImportOrchestrator({
            RecordWriter: hKeyless.MakeWriter(),
            RecordMapStore: { LoadByEntity: hKeyless.RecordMapStore.LoadByEntity, Upsert: keylessUpsert },
            LayoutStore: hKeyless.LayoutStore,
        });
        const keylessRes = await keylessOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'keyless.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\nBob,b@example.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-keyless',
                Name: 'Keyless',
                RejectOnValidationError: false,
                EntitySlices: [
                    {
                        SliceID: 's-k',
                        SourceFileName: 'keyless.csv',
                        SourceSheetName: 'keyless',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: [],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    },
                ],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        // Structural errors (MISSING_EXTERNAL_KEY) are enforced server-side regardless of RejectOnValidationError: false
        expect(keylessRes.Success).toBe(false);
        expect(keylessRes.RejectedByPreflight).toBe(true);
        expect(keylessRes.RecordsCreated).toBe(0);
        expect(keylessUpsert).not.toHaveBeenCalled();

        // 4. CreateMJFlatFileRunLogger sets OwnerToken + LeaseExpiresAt on StartRun and clears on FinishRun
        const runStub: Record<string, unknown> = {
            ID: 'RUN-LEASE-1',
            CompanyIntegrationID: '',
            Status: '',
            StartedAt: null,
            EndedAt: null,
            TotalRecords: 0,
            ErrorLog: null,
            RunByUserID: null,
            OwnerToken: null,
            LeaseExpiresAt: null,
            NewRecord: vi.fn(),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
            LatestResult: null,
        };
        const leaseProvider: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
            Entities: [],
            GetEntityObject: vi.fn(async () => runStub as unknown as BaseEntity) as IMetadataProvider['GetEntityObject'],
        };
        const logger = CreateMJFlatFileRunLogger(leaseProvider as IMetadataProvider);
        const startedRunId = await logger.StartRun(
            { CompanyIntegrationID: 'CI-FLAT-001', LayoutName: 'Lease Test', TotalPlannedRecords: 3 },
            makeTestUser()
        );
        expect(startedRunId).toBe('RUN-LEASE-1');
        expect(typeof runStub['OwnerToken']).toBe('string');
        expect((runStub['OwnerToken'] as string).length).toBeGreaterThan(0);
        expect(runStub['LeaseExpiresAt']).toBeInstanceOf(Date);
        await logger.FinishRun(
            {
                RunID: startedRunId,
                Status: 'Success',
                TotalRecords: 3,
                Comments: null,
                ErrorLog: null,
            },
            makeTestUser()
        );
        expect(runStub['OwnerToken']).toBeNull();
        expect(runStub['LeaseExpiresAt']).toBeNull();

        // 5. FlatFileIntegrationConnector caches loadAllSheets, supports FileName::SheetName, rejects ambiguous bare names, trims KeyColumns, and sets MaxLength=null on numeric columns
        const multiLoader = vi.fn(async (src: { FileName: string }) => ({
            ContentText: src.FileName === 'a.csv' ? 'Code,Amount\nA1,10.50\n' : 'Code,Amount\nB1,20.50\n',
        }));
        const multiConn = new FlatFileIntegrationConnector(multiLoader);
        const multiCi = makeCompanyIntegration(
            JSON.stringify({
                flatFileSources: [
                    { FileName: 'a.csv', SheetName: 'Sheet1', KeyColumns: [' code '], StoragePath: 'imports/a.csv' },
                    { FileName: 'b.csv', SheetName: 'Sheet1', KeyColumns: [' code '], StoragePath: 'imports/b.csv' },
                ],
            })
        );
        const objs = await multiConn.DiscoverObjects(multiCi, makeTestUser());
        expect(objs).toHaveLength(2);
        const aFields = await multiConn.DiscoverFields(multiCi, 'a.csv::Sheet1', makeTestUser());
        expect(aFields.find(f => f.Name === 'Code')?.IsPrimaryKey).toBe(true);
        expect(aFields.find(f => f.Name === 'Amount')?.MaxLength).toBeNull();
        // Loader called only once per source file across DiscoverObjects + DiscoverFields due to sheet cache
        expect(multiLoader).toHaveBeenCalledTimes(2);
        await expect(multiConn.DiscoverFields(multiCi, 'Sheet1', makeTestUser())).rejects.toThrow(/ambiguous/i);
    });

    it('covers Pass 5 fixes: UUID OwnerToken + HeartbeatAt + RenewLease + RunType, INSERT NOT NULL DB defaults, multi-sheet UpsertSavedFlatFileLayout coexistence, connector cache invalidation/user scoping, permission checks, and existing self-ref ordering', async () => {
        // 1. CreateMJFlatFileRunLogger emits valid UUID OwnerToken, HeartbeatAt, RunType='flat-file-direct', and RenewLease refreshes timestamps
        const runStub: Record<string, unknown> = {
            ID: '11111111-2222-4333-8444-555555555555',
            CompanyIntegrationID: '',
            Status: 'In Progress',
            StartedAt: null,
            EndedAt: null,
            TotalRecords: 0,
            ConfigData: null,
            OwnerToken: null,
            HeartbeatAt: null,
            LeaseExpiresAt: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
            LatestResult: null,
        };
        const leaseMd: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
            Entities: [],
            GetEntityObject: vi.fn(async () => runStub as unknown as BaseEntity) as IMetadataProvider['GetEntityObject'],
        };
        const logger = CreateMJFlatFileRunLogger(leaseMd as IMetadataProvider);
        const runId = await logger.StartRun(
            { CompanyIntegrationID: 'CI-FLAT-001', LayoutName: 'UUID Lease', TotalPlannedRecords: 2 },
            makeTestUser()
        );
        expect(IsValidUUID(String(runStub['OwnerToken']))).toBe(true);
        expect(runStub['HeartbeatAt']).toBeInstanceOf(Date);
        expect(JSON.parse(String(runStub['ConfigData']))).toMatchObject({ RunType: FLAT_FILE_DIRECT_RUN_TYPE });
        const initialLease = (runStub['LeaseExpiresAt'] as Date).getTime();
        await new Promise(resolve => setTimeout(resolve, 5));
        await logger.RenewLease?.(runId, makeTestUser());
        expect((runStub['LeaseExpiresAt'] as Date).getTime()).toBeGreaterThanOrEqual(initialLease);

        // 2. defaultWriteRecord omits null on INSERT for NOT NULL DB-default columns and canonicalizes field names
        const setManyPayloads: Array<Record<string, unknown>> = [];
        const entityStub = {
            EntityInfo: {
                ID: '10000000-0000-4000-8000-000000000001',
                Name: 'Items',
                PrimaryKeys: [{ Name: 'ID' }],
                IsChildType: true,
                Fields: [
                    { Name: 'ID', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: true, ReadOnly: true, IsVirtual: false },
                    { Name: 'Status', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: false, ReadOnly: false, IsVirtual: false },
                    { Name: 'Code', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: false, ReadOnly: false, IsVirtual: false },
                ],
                AllParentFields: [
                    { Name: 'ParentLabel', AllowsNull: true, HasDefaultValue: false, IsPrimaryKey: false, ReadOnly: false, IsVirtual: false },
                ],
            },
            PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'ITEM-UUID-1' }] },
            Dirty: true,
            InnerLoad: vi.fn(async () => false),
            NewRecord: vi.fn(),
            GetFieldByName: vi.fn(() => undefined),
            SetMany: vi.fn((payload: Record<string, unknown>) => {
                setManyPayloads.push(payload);
            }),
            Save: vi.fn(async () => true),
            LatestResult: null,
        };
        const writeMd: Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'> = {
            Entities: [],
            GetEntityObject: vi.fn(async () => entityStub as unknown as BaseEntity) as IMetadataProvider['GetEntityObject'],
        };
        const defaultWriterOrch = new FlatFileImportOrchestrator({
            MetadataProvider: writeMd as IMetadataProvider,
            RecordMapStore: {
                LoadByEntity: vi.fn(async () => new Map()),
                Upsert: vi.fn(async () => undefined),
            },
        });
        const insertRes = await defaultWriterOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'items.csv', ContentText: 'Code,Status,ParentLabel\nI-1,,Gold\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-items',
                Name: 'Defaults Test',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-items',
                        SourceFileName: 'items.csv',
                        SourceSheetName: 'items',
                        TargetEntityName: 'Items',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [
                            { SourceColumn: 'Code', DestinationField: 'code' },
                            { SourceColumn: 'Status', DestinationField: 'Status' },
                            { SourceColumn: 'ParentLabel', DestinationField: 'parentlabel' },
                        ],
                    },
                ],
            },
            Entities: [
                {
                    ID: '10000000-0000-4000-8000-000000000001',
                    Name: 'Items',
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
                        { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                        { Name: 'Status', Type: 'nvarchar', AllowsNull: false, HasDefault: true, IsPrimaryKey: false },
                        { Name: 'ParentLabel', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
                    ],
                },
            ],
            ContextUser: makeTestUser(),
        });
        expect(insertRes.Success).toBe(true);
        expect(setManyPayloads[0]).not.toHaveProperty('Status');
        expect(setManyPayloads[0]).toMatchObject({ Code: 'I-1', ParentLabel: 'Gold' });

        // 3. UpsertSavedFlatFileLayout preserves distinct multi-sheet layouts sharing sheets[0] FingerprintHash
        const singleLayout: FlatFileSavedLayout = {
            LayoutID: 'fp-shared',
            Name: 'Customers Only',
            FingerprintHash: 'fp-shared',
            NormalizedHeaders: ['code'],
            UpdatedAt: '2026-12-20T00:00:00Z',
            UsageCount: 1,
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-shared',
                Name: 'Customers Only',
                RejectOnValidationError: true,
                EntitySlices: [{ SliceID: 's1', SourceFileName: 'c.csv', SourceSheetName: 'c', TargetEntityName: 'Customers', ExternalKeyColumns: ['code'], FieldMappings: [] }],
            },
        };
        const multiLayoutA: FlatFileSavedLayout = {
            ...singleLayout,
            LayoutID: 'multi-aaaa',
            Name: 'Customers + Orders',
            MappingSpec: {
                ...singleLayout.MappingSpec,
                Name: 'Customers + Orders',
                EntitySlices: [
                    ...singleLayout.MappingSpec.EntitySlices,
                    { SliceID: 's2', SourceFileName: 'o.csv', SourceSheetName: 'o', TargetEntityName: 'Orders', ExternalKeyColumns: ['ord'], FieldMappings: [] },
                ],
            },
        };
        const multiLayoutB: FlatFileSavedLayout = {
            ...multiLayoutA,
            LayoutID: 'multi-bbbb',
            Name: 'Customers + Invoices',
        };
        let cfg = UpsertSavedFlatFileLayout(null, singleLayout);
        cfg = UpsertSavedFlatFileLayout(cfg, multiLayoutA);
        cfg = UpsertSavedFlatFileLayout(cfg, multiLayoutB);
        expect(ReadSavedFlatFileLayouts(cfg).map(l => l.LayoutID)).toEqual(['fp-shared', 'multi-aaaa', 'multi-bbbb']);

        // 4. FlatFileIntegrationConnector cache invalidation on SetInMemorySources, cross-user isolation, and FileName::SheetName::SliceID resolution
        const conn = new FlatFileIntegrationConnector(undefined, [{ FileName: 'a.csv', ContentText: 'Code\nOLD\n' }]);
        const emptyCi = makeCompanyIntegration(null);
        const firstBatch = await conn.FetchChanges({ CompanyIntegration: emptyCi, ObjectName: 'a.csv::a::slice-1', ContextUser: makeTestUser('user-a') });
        expect(firstBatch.Records[0].Fields['Code']).toBe('OLD');
        conn.SetInMemorySources([{ FileName: 'a.csv', ContentText: 'Code\nNEW\n' }]);
        const secondBatch = await conn.FetchChanges({ CompanyIntegration: emptyCi, ObjectName: 'a.csv::a::slice-1', ContextUser: makeTestUser('user-a') });
        expect(secondBatch.Records[0].Fields['Code']).toBe('NEW');

        const userLoader = vi.fn(async (_d: unknown, _ci: unknown, user: UserInfo) => ({
            ContentText: `Code\n${user.ID}\n`,
        }));
        const scopedConn = new FlatFileIntegrationConnector(userLoader);
        const storageCi = makeCompanyIntegration(JSON.stringify({ flatFileSources: [{ FileName: 'u.csv', StoragePath: 'imports/u.csv' }] }));
        await scopedConn.DiscoverObjects(storageCi, makeTestUser('user-1'));
        await scopedConn.DiscoverObjects(storageCi, makeTestUser('user-2'));
        expect(userLoader).toHaveBeenCalledTimes(2);

        // 5. ExecuteImport enforces CanCreate || CanUpdate permission even when MappingSpec explicitly names entity
        const readOnlyEntityInfo = {
            ID: '10000000-0000-4000-8000-000000000001',
            Name: 'Customers',
            Fields: [],
            GetUserPermisions: vi.fn(() => ({ CanRead: true, CanCreate: false, CanUpdate: false })),
        } as unknown as EntityInfo;
        const permOrch = new FlatFileImportOrchestrator({
            MetadataProvider: {
                Entities: [readOnlyEntityInfo],
                GetEntityObject: vi.fn(),
            } as unknown as IMetadataProvider,
        });
        await expect(
            permOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-FLAT-001',
                Files: [{ FileName: 'c.csv', ContentText: 'Code\nC1\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp',
                    Name: 'Perm Test',
                    RejectOnValidationError: true,
                    EntitySlices: [{ SliceID: 's1', SourceFileName: 'c.csv', SourceSheetName: 'c', TargetEntityName: 'Customers', ExternalKeyColumns: ['Code'], FieldMappings: [] }],
                },
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/Access denied/i);

        // 6. Self-referencing batch with pre-existing parent A updated to point to new child B -> orders B before A cleanly
        const hSelf = createInMemoryHarness();
        await hSelf.RecordMapStore.Upsert(
            {
                CompanyIntegrationID: 'CI-FLAT-001',
                EntityID: '55555555-5555-4555-8555-555555555555',
                EntityName: 'Categories',
                ExternalSystemRecordID: 'CAT-A',
                EntityRecordID: 'MJ-CAT-A',
                ContentHash: 'old-hash',
                Origin: 'Created',
            },
            makeTestUser()
        );
        const selfEntity: FlatFileEntityDescriptor = {
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'Categories',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
                { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, RelatedEntityName: 'Categories' },
            ],
        };
        const selfWriteOrder: string[] = [];
        const baseSelfWriter = hSelf.MakeWriter();
        const selfOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                selfWriteOrder.push(input.ExternalID);
                return baseSelfWriter(input);
            },
            RecordMapStore: hSelf.RecordMapStore,
            LayoutStore: hSelf.LayoutStore,
        });
        const selfRes = await selfOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'cats.csv', ContentText: 'Code,ParentCode\nCAT-A,CAT-B\nCAT-B,CAT-A\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-cats',
                Name: 'Self Ref Existing',
                RejectOnValidationError: true,
                EntitySlices: [
                    {
                        SliceID: 's-cats',
                        SourceFileName: 'cats.csv',
                        SourceSheetName: 'cats',
                        TargetEntityName: 'Categories',
                        ExternalKeyColumns: ['Code'],
                        FieldMappings: [{ SourceColumn: 'Code', DestinationField: 'Code' }],
                        ReferenceMappings: [{ DestinationField: 'ParentID', ParentEntityName: 'Categories', SourceParentKeyColumn: 'ParentCode', IsRequired: false }],
                    },
                ],
            },
            Entities: [selfEntity],
            ContextUser: makeTestUser(),
        });
        expect(selfRes.Success).toBe(true);
        expect(selfRes.RecordsProcessed).toBe(2);
        expect(selfRes.RecordsErrored).toBe(0);
        // Existing CAT-A's edge from CAT-B is satisfied pre-batch, so new CAT-B runs BEFORE CAT-A!
        expect(selfWriteOrder).toEqual(['CAT-B', 'CAT-A']);
    });

    it('covers Pass 6 fixes: UPDATE NOT NULL DB-default omission, fenced RenewLease/FinishRun & CancelRequestedAt, 4-segment connector object names, SKIP detail suppression, mapped-sheet saved-layout anchoring, transient FinishRun isolation, IS-A ancestor ACLs, and deleted-parent self-ref ordering', async () => {
        // 1. defaultWriteRecord omits null on UPDATE for DB-defaulted NOT NULL columns (idempotent retry never sends null to SetMany)
        const setManyCalls: Array<Record<string, unknown>> = [];
        const updateMd: IMetadataProvider = {
            Entities: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Customers',
                    PrimaryKeys: [{ Name: 'ID' }],
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, DefaultValue: 'newsequentialid()', HasDefaultValue: true, IsPrimaryKey: true, ReadOnly: true },
                        { Name: 'Code', Type: 'nvarchar', AllowsNull: false, DefaultValue: null, HasDefaultValue: false, IsPrimaryKey: false, ReadOnly: false },
                        { Name: 'Status', Type: 'nvarchar', AllowsNull: false, DefaultValue: "'Active'", HasDefaultValue: true, IsPrimaryKey: false, ReadOnly: false },
                    ],
                },
            ],
            GetEntityObject: vi.fn(async () => ({
                EntityInfo: {
                    Name: 'Customers',
                    PrimaryKeys: [{ Name: 'ID' }],
                    Fields: [
                        { Name: 'ID', AllowsNull: false, DefaultValue: 'newsequentialid()', HasDefaultValue: true, IsPrimaryKey: true, IsVirtual: false },
                        { Name: 'Code', AllowsNull: false, DefaultValue: null, HasDefaultValue: false, IsPrimaryKey: false, IsVirtual: false },
                        { Name: 'Status', AllowsNull: false, DefaultValue: "'Active'", HasDefaultValue: true, IsPrimaryKey: false, IsVirtual: false },
                    ],
                },
                PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'MJ-CUST-EXISTING' }] },
                Dirty: false,
                InnerLoad: vi.fn(async () => true),
                NewRecord: vi.fn(),
                GetFieldByName: vi.fn(() => null),
                SetMany: vi.fn((vals: Record<string, unknown>) => {
                    setManyCalls.push({ ...vals });
                }),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;

        const existingMap = new Map([['c1', { EntityRecordID: 'MJ-CUST-EXISTING' }]]);
        const updateOrch = new FlatFileImportOrchestrator({
            MetadataProvider: updateMd,
            RecordMapStore: {
                LoadByEntity: async () => new Map(existingMap),
                Upsert: vi.fn(async () => undefined),
            },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const updateRes = await updateOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'c.csv', ContentText: 'Code,Status\nC1,\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-u',
                Name: 'Update Default Test',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [
                        { SourceColumn: 'Code', DestinationField: 'Code' },
                        { SourceColumn: 'Status', DestinationField: 'Status' },
                    ],
                }],
            },
            ContextUser: makeTestUser(),
        });
        expect(updateRes.Success).toBe(true);
        expect(updateRes.RecordsSkipped).toBe(1);
        expect(setManyCalls[0]).toEqual({ Code: 'C1' });
        expect('Status' in setManyCalls[0]).toBe(false);

        // 2. CreateMJFlatFileRunLogger fences RenewLease & FinishRun on OwnerToken/Status and surfaces CancelRequestedAt, while skipping SKIP details
        const runState: Record<string, unknown> = {
            ID: 'RUN-FENCED-1',
            Status: 'In Progress',
            OwnerToken: null,
            HeartbeatAt: null,
            LeaseExpiresAt: null,
            CancelRequestedAt: null,
            LatestResult: { CompleteMessage: '' },
        };
        const detailSaveSpy = vi.fn(async () => true);
        const runSaveSpy = vi.fn(async () => true);
        const fencedMd: IMetadataProvider = {
            Entities: [],
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Company Integration Run Details') {
                    return { Save: detailSaveSpy, LatestResult: { CompleteMessage: '' } };
                }
                return Object.assign(runState, {
                    Load: vi.fn(async () => true),
                    Save: runSaveSpy,
                });
            }),
        } as unknown as IMetadataProvider;
        const fencedLogger = CreateMJFlatFileRunLogger(fencedMd);
        const startedRunId = await fencedLogger.StartRun(
            { CompanyIntegrationID: 'CI-1', LayoutName: 'L', TotalPlannedRecords: 2 },
            makeTestUser()
        );
        // SKIP detail does not hit DB
        await fencedLogger.LogRecordDetail(
            { RunID: startedRunId, EntityID: 'E1', EntityName: 'Customers', RecordID: 'R1', Action: 'SKIP', IsSuccess: true },
            makeTestUser()
        );
        expect(detailSaveSpy).not.toHaveBeenCalled();

        // CancelRequestedAt detected by RenewLease
        runState['CancelRequestedAt'] = new Date();
        const cancelRenew = await fencedLogger.RenewLease?.(startedRunId, makeTestUser());
        expect(cancelRenew).toEqual({ CancelRequested: true });

        // Reclaimed by another worker (OwnerToken changed & Status='Failed'): RenewLease reports OwnershipLost & FinishRun refuses to clobber
        runState['CancelRequestedAt'] = null;
        runState['Status'] = 'Failed';
        runState['OwnerToken'] = '99999999-9999-4999-8999-999999999999';
        const lostRenew = await fencedLogger.RenewLease?.(startedRunId, makeTestUser());
        expect(lostRenew).toEqual({ OwnershipLost: true });
        runSaveSpy.mockClear();
        await fencedLogger.FinishRun(
            { RunID: startedRunId, Status: 'Success', TotalRecords: 2, Comments: 'done' },
            makeTestUser()
        );
        expect(runSaveSpy).not.toHaveBeenCalled();
        expect(runState['Status']).toBe('Failed');

        // 3. Transient FinishRun failure on a 100%-successful import does NOT re-call FinishRun with Status='Failed'
        const hFinish = createInMemoryHarness();
        const finishStatuses: string[] = [];
        const finishOrch = new FlatFileImportOrchestrator({
            RecordWriter: hFinish.MakeWriter(),
            RecordMapStore: hFinish.RecordMapStore,
            LayoutStore: hFinish.LayoutStore,
            RunLogger: {
                StartRun: async () => 'run-transient-finish',
                LogRecordDetail: async () => undefined,
                FinishRun: async info => {
                    finishStatuses.push(info.Status);
                    throw new Error('transient finish DB blip');
                },
            },
        });
        const finishRes = await finishOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'ok.csv', ContentText: 'Code,FullName\nC1,Alice\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: '',
                Name: 'Transient Finish',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'ok.csv',
                    SourceSheetName: 'ok',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [{ SourceColumn: 'FullName', DestinationField: 'FullName' }],
                }],
            },
            Entities: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Customers',
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
                        { Name: 'FullName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    ],
                },
            ],
            ContextUser: makeTestUser(),
        });
        expect(finishRes.Success).toBe(true);
        expect(finishStatuses).toEqual(['Success']);

        // 4. Multi-sheet maybePersistSavedLayout anchors FingerprintHash/LayoutID to mapped sheets, ignoring unmapped Summary sheet
        const savedLayouts: FlatFileSavedLayout[] = [];
        const anchorOrch = new FlatFileImportOrchestrator({
            RecordWriter: hFinish.MakeWriter(),
            RecordMapStore: createInMemoryHarness().RecordMapStore,
            LayoutStore: {
                LoadLayouts: async () => [],
                SaveLayout: async (_ci, layout) => {
                    savedLayouts.push(layout);
                },
            },
        });
        const summarySheetCsv = { FileName: 'summary.csv', ContentText: 'Overview\nQ4\n' };
        const custSheetCsv = { FileName: 'cust.csv', ContentText: 'Code,FullName\nC1,Alice\n' };
        await anchorOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [summarySheetCsv, custSheetCsv],
            SaveLayoutForReuse: true,
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: '',
                Name: 'Anchored Layout',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'cust.csv',
                    SourceSheetName: 'cust',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [{ SourceColumn: 'FullName', DestinationField: 'FullName' }],
                }],
            },
            Entities: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Customers',
                    Fields: [
                        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true, IsReadOnly: true },
                        { Name: 'FullName', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                    ],
                },
            ],
            ContextUser: makeTestUser(),
        });
        expect(savedLayouts).toHaveLength(1);
        expect(savedLayouts[0].NormalizedHeaders).toEqual(['code', 'full_name']);

        // 5. FlatFileIntegrationConnector resolves 4-segment 'FileName::SheetName::SliceID::LayoutID' object names
        const connector = new FlatFileIntegrationConnector();
        connector.SetInMemorySources([{ FileName: 'customers.csv', ContentText: 'Code,Name\nC1,Alice\n' }]);
        const fields4Seg = await connector.DiscoverFields(
            { ID: 'CI-4SEG', Configuration: null } as unknown as MJCompanyIntegrationEntity,
            'customers.csv::customers::slice-1::layout-v2',
            makeTestUser()
        );
        expect(fields4Seg.map(f => f.Name)).toEqual(['Code', 'Name']);

        // 6. Acyclic self-referencing batch with pre-existing (stale) parent map STILL writes parent before child
        const hStale = createInMemoryHarness();
        await hStale.RecordMapStore.Upsert(
            {
                CompanyIntegrationID: 'CI-FLAT-001',
                EntityID: '55555555-5555-4555-8555-555555555555',
                EntityName: 'Categories',
                ExternalSystemRecordID: 'P1',
                EntityRecordID: 'STALE-DELETED-ID',
                Origin: 'Created',
            },
            makeTestUser()
        );
        const staleSelfEntity: FlatFileEntityDescriptor = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'Categories',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                { Name: 'Code', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                { Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, HasDefault: false, IsPrimaryKey: false, RelatedEntityID: '99999999-9999-4999-8999-999999999999', RelatedEntityName: 'Categories' },
            ],
        };
        const staleOrder: string[] = [];
        const baseStaleWriter = hStale.MakeWriter();
        const staleOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                staleOrder.push(input.ExternalID);
                return baseStaleWriter(input);
            },
            RecordMapStore: hStale.RecordMapStore,
            LayoutStore: hStale.LayoutStore,
        });
        await staleOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FLAT-001',
            Files: [{ FileName: 'tree.csv', ContentText: 'Code,ParentCode\nC1,P1\nP1,\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-tree',
                Name: 'Tree',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-tree',
                    SourceFileName: 'tree.csv',
                    SourceSheetName: 'tree',
                    TargetEntityName: 'Categories',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [{ SourceColumn: 'Code', DestinationField: 'Code' }],
                    ReferenceMappings: [{ DestinationField: 'ParentID', ParentEntityName: 'Categories', SourceParentKeyColumn: 'ParentCode', IsRequired: false }],
                }],
            },
            Entities: [staleSelfEntity],
            ContextUser: makeTestUser(),
        });
        expect(staleOrder).toEqual(['P1', 'C1']);

        // 7. IS-A ancestor ACL check denies access when parent entity lacks CanRead/CanCreate
        const isaDeniedMd: IMetadataProvider = {
            Entities: [
                {
                    ID: '77777777-7777-4777-8777-777777777777',
                    Name: 'Meetings',
                    IsChildType: true,
                    ParentChain: [
                        {
                            ID: '88888888-8888-4888-8888-888888888888',
                            Name: 'Products',
                            GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false }),
                        },
                    ],
                    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true }),
                    Fields: [],
                },
            ],
        } as unknown as IMetadataProvider;
        const isaAclOrch = new FlatFileImportOrchestrator({ MetadataProvider: isaDeniedMd });
        await expect(
            isaAclOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-FLAT-001',
                Files: [{ FileName: 'm.csv', ContentText: 'Code\nM1\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-m',
                    Name: 'ISA ACL',
                    RejectOnValidationError: true,
                    EntitySlices: [{ SliceID: 's-m', SourceFileName: 'm.csv', SourceSheetName: 'm', TargetEntityName: 'Meetings', ExternalKeyColumns: ['Code'], FieldMappings: [] }],
                },
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/Access denied.*Products/i);
    });

    it('rejects concurrent imports on the same CompanyIntegrationID both in-process and when CheckActiveRun reports a live-lease run', async () => {
        let releaseFirstWrite!: () => void;
        const firstWriteStarted = new Promise<void>(resolve => {
            const h = createInMemoryHarness();
            const slowOrch = new FlatFileImportOrchestrator({
                RecordWriter: async input => {
                    resolve();
                    await new Promise<void>(r => {
                        releaseFirstWrite = r;
                    });
                    return h.MakeWriter()(input);
                },
                RecordMapStore: h.RecordMapStore,
                LayoutStore: h.LayoutStore,
            });
            const spec: FlatFileMappingSpec = {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-lock',
                Name: 'Lock Test',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-c',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            };
            const firstPromise = slowOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-CONCURRENT-LOCK',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\n' }],
                MappingSpec: spec,
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            });
            void firstPromise.catch(() => undefined);
            (globalThis as Record<string, unknown>)['__firstPromise'] = firstPromise;
        });

        await firstWriteStarted;
        const secondH = createInMemoryHarness();
        const secondOrch = new FlatFileImportOrchestrator({
            RecordWriter: secondH.MakeWriter(),
            RecordMapStore: secondH.RecordMapStore,
            LayoutStore: secondH.LayoutStore,
        });
        await expect(
            secondOrch.ExecuteImport({
                CompanyIntegrationID: 'ci-concurrent-lock', // case-insensitive lock key
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nBob,b@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-lock',
                    Name: 'Lock Test 2',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(FlatFileConcurrentRunError);

        releaseFirstWrite();
        await ((globalThis as Record<string, unknown>)['__firstPromise'] as Promise<unknown>);
        delete (globalThis as Record<string, unknown>)['__firstPromise'];

        // Cross-process active-run check via RunLogger.CheckActiveRun
        const dbLockedOrch = new FlatFileImportOrchestrator({
            RecordWriter: secondH.MakeWriter(),
            RecordMapStore: secondH.RecordMapStore,
            LayoutStore: secondH.LayoutStore,
            RunLogger: {
                ...secondH.RunLogger,
                CheckActiveRun: async () => 'RUN-REMOTE-ACTIVE-1',
            },
        });
        await expect(
            dbLockedOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-CONCURRENT-LOCK',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nBob,b@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-lock',
                    Name: 'Lock Test 3',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/RUN-REMOTE-ACTIVE-1/);
    });

    it('enforces structural pre-flight errors (DANGLING_PARENT_REFERENCE) even when RejectOnValidationError is false', async () => {
        const h = createInMemoryHarness();
        const orch = new FlatFileImportOrchestrator({
            RecordWriter: h.MakeWriter(),
            RecordMapStore: h.RecordMapStore,
            LayoutStore: h.LayoutStore,
        });
        const res = await orch.ExecuteImport({
            CompanyIntegrationID: 'CI-STRUCTURAL-1',
            Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate,TotalAmount\nO1,missing@example.com,2026-01-01,20.00\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-dangling',
                Name: 'Dangling Orders',
                RejectOnValidationError: false,
                EntitySlices: [{
                    SliceID: 's-ord',
                    SourceFileName: 'orders.csv',
                    SourceSheetName: 'orders',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderNum'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [
                        { DestinationField: 'CustomerID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'CustEmail', IsRequired: true },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(res.Success).toBe(false);
        expect(res.RejectedByPreflight).toBe(true);
        expect(res.RecordsCreated).toBe(0);
        expect(h.WriteCalls).toHaveLength(0);
    });

    it('rejects retries targeting In Progress or Success runs and rejects retries whose ExternalKeyColumns changed', async () => {
        const priorSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-retry',
            Name: 'Customers',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's-c',
                SourceFileName: 'c.csv',
                SourceSheetName: 'c',
                TargetEntityName: 'Customers',
                ExternalKeyColumns: ['Email'],
                FieldMappings: [
                    { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                    { SourceColumn: 'Email', DestinationField: 'Email' },
                ],
            }],
        };
        const priorKeySig = ComputeFlatFileExternalKeySignature(priorSpec);

        const makeRunMd = (status: string, configData: string | null): IMetadataProvider => ({
            Entities: [],
            GetEntityObject: vi.fn(async () => ({
                ID: 'RUN-PRIOR-1',
                CompanyIntegrationID: 'CI-RETRY-CHECK',
                Status: status,
                ConfigData: configData,
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        }) as unknown as IMetadataProvider;

        const inProgressLogger = CreateMJFlatFileRunLogger(makeRunMd('In Progress', null));
        await expect(
            inProgressLogger.ValidateRetryRun!('CI-RETRY-CHECK', 'RUN-PRIOR-1', priorKeySig, makeTestUser())
        ).rejects.toThrow(FlatFileRetryValidationError);

        const successLogger = CreateMJFlatFileRunLogger(makeRunMd('Success', null));
        await expect(
            successLogger.ValidateRetryRun!('CI-RETRY-CHECK', 'RUN-PRIOR-1', priorKeySig, makeTestUser())
        ).rejects.toThrow(FlatFileRetryValidationError);

        const driftedLogger = CreateMJFlatFileRunLogger(
            makeRunMd('Failed', JSON.stringify({ RunType: FLAT_FILE_DIRECT_RUN_TYPE, ExternalKeySignature: priorKeySig }))
        );
        const changedSpec: FlatFileMappingSpec = {
            ...priorSpec,
            EntitySlices: [{ ...priorSpec.EntitySlices[0], ExternalKeyColumns: ['FirstName'] }],
        };
        await expect(
            driftedLogger.ValidateRetryRun!(
                'CI-RETRY-CHECK',
                'RUN-PRIOR-1',
                ComputeFlatFileExternalKeySignature(changedSpec),
                makeTestUser()
            )
        ).rejects.toThrow(/ExternalKeyColumns/i);
    });

    it('supports high-throughput BatchRecordWriter seam and collapses within-slice duplicate identities', async () => {
        const h = createInMemoryHarness();
        const batchCalls: number[] = [];
        const batchOrch = new FlatFileImportOrchestrator({
            BatchSize: 2,
            BatchRecordWriter: async input => {
                batchCalls.push(input.Records.length);
                return {
                    Results: input.Records.map((r, idx) => ({
                        ExternalID: r.ExternalID,
                        Success: true,
                        MJRecordID: `mj-batch-${batchCalls.length}-${idx}`,
                        Action: r.ExistingMJRecordID ? 'Update' : 'Create',
                    })),
                };
            },
            RecordMapStore: h.RecordMapStore,
            LayoutStore: h.LayoutStore,
        });

        const res = await batchOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-BATCH-1',
            Files: [{
                FileName: 'cust.csv',
                ContentText: 'FirstName,Email\nAlice,a@example.com\nBob,b@example.com\nCara,c@example.com\n',
            }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-batch',
                Name: 'Batch Customers',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-c',
                    SourceFileName: 'cust.csv',
                    SourceSheetName: 'cust',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });

        expect(res.Success).toBe(true);
        expect(res.RecordsCreated).toBe(3);
        expect(batchCalls).toEqual([2, 1]);
    });

    it('caps retained saved layouts at MAX_SAVED_FLAT_FILE_LAYOUTS, uses default connector content loader, and reports EntityMapSync failures', async () => {
        let cfg: string | null = null;
        for (let i = 0; i < MAX_SAVED_FLAT_FILE_LAYOUTS + 5; i++) {
            cfg = UpsertSavedFlatFileLayout(cfg, {
                LayoutID: `layout-${i}`,
                Name: `Layout ${i}`,
                FingerprintHash: `fp-${i}`,
                NormalizedHeaders: [`col_${i}`],
                UpdatedAt: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:${String(i).padStart(2, '0')}:00Z`,
                UsageCount: 1,
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: `fp-${i}`,
                    Name: `Layout ${i}`,
                    EntitySlices: [],
                },
            });
        }
        const saved = ReadSavedFlatFileLayouts(cfg);
        expect(saved).toHaveLength(MAX_SAVED_FLAT_FILE_LAYOUTS);
        expect(saved.some(l => l.LayoutID === `layout-${MAX_SAVED_FLAT_FILE_LAYOUTS + 4}`)).toBe(true);

        // Process-wide default content loader enables StoragePath on engine connector instances without per-instance SetContentLoader
        const prevDefault = FlatFileIntegrationConnector.GetDefaultContentLoader();
        try {
            FlatFileIntegrationConnector.RegisterDefaultContentLoader(async () => ({
                ContentText: 'Code,Name\nA1,Alpha\n',
            }));
            const connector = new FlatFileIntegrationConnector();
            const testResult = await connector.TestConnection(
                makeCompanyIntegration(JSON.stringify({ flatFileSources: [{ FileName: 'a.csv', StoragePath: 'imports/a.csv' }] })),
                makeTestUser()
            );
            expect(testResult.Success).toBe(true);
        } finally {
            FlatFileIntegrationConnector.RegisterDefaultContentLoader(prevDefault);
        }

        // EntityMapSync failure is surfaced via EntityMapSyncSucceeded=false and EntityMapSyncError
        const h = createInMemoryHarness();
        const syncFailOrch = new FlatFileImportOrchestrator({
            RecordWriter: h.MakeWriter(),
            RecordMapStore: h.RecordMapStore,
            LayoutStore: h.LayoutStore,
            EntityMapSyncer: async () => {
                throw new Error('entity map sync exploded');
            },
        });
        const syncFailRes = await syncFailOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-SYNC-FAIL',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-sync-fail',
                Name: 'Sync Fail',
                RejectOnValidationError: true,
                SaveLayoutForReuse: true,
                EntitySlices: [{
                    SliceID: 's-c',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(syncFailRes.LayoutSaved).toBe(true);
        expect(syncFailRes.EntityMapSyncSucceeded).toBe(false);
        expect(syncFailRes.EntityMapSyncError).toContain('entity map sync exploded');
    });

    it('covers Pass 8 fixes: strict saved-layout JSON + LayoutID preservation + timezone eviction, retry allowlist/ConfigData/RunType, batch keyed mismatch & case-insensitive dedup, post-StartRun race + pre-layout CheckOwnership, ref-key scoping, create-only hash skip, and ZIP magic detection', async () => {
        // 1. UpsertSavedFlatFileLayout throws on corrupt non-empty Configuration JSON instead of wiping unrelated keys
        expect(() =>
            UpsertSavedFlatFileLayout('{not-valid-json', {
                LayoutID: 'l-1',
                Name: 'L1',
                FingerprintHash: 'fp-1',
                NormalizedHeaders: ['a'],
                UpdatedAt: '2026-01-01T00:00:00Z',
                UsageCount: 1,
                MappingSpec: { Version: '1.0', LayoutFingerprintHash: 'fp-1', Name: 'L1', EntitySlices: [] },
            })
        ).toThrow(/malformed JSON/i);

        // Preserves existing LayoutID when matching by FingerprintHash
        const firstCfg = UpsertSavedFlatFileLayout(null, {
            LayoutID: 'existing-explicit-id',
            Name: 'Original',
            FingerprintHash: 'fp-shared',
            NormalizedHeaders: ['email'],
            UpdatedAt: '2026-01-01T00:00:00Z',
            UsageCount: 1,
            MappingSpec: { Version: '1.0', LayoutFingerprintHash: 'fp-shared', Name: 'Original', EntitySlices: [] },
        });
        const secondCfg = UpsertSavedFlatFileLayout(firstCfg, {
            LayoutID: 'fp-shared',
            Name: 'Updated',
            FingerprintHash: 'fp-shared',
            NormalizedHeaders: ['email'],
            UpdatedAt: '2026-01-02T00:00:00Z',
            UsageCount: 1,
            MappingSpec: { Version: '1.0', LayoutFingerprintHash: 'fp-shared', Name: 'Updated', EntitySlices: [] },
        });
        const layoutsAfterMerge = ReadSavedFlatFileLayouts(secondCfg);
        expect(layoutsAfterMerge).toHaveLength(1);
        expect(layoutsAfterMerge[0].LayoutID).toBe('existing-explicit-id');

        // 2. ComputeFlatFileExternalKeySignature treats '' and undefined ExternalIdSuffixFormat identically
        const makeExpSpec = (suffix?: string): FlatFileMappingSpec => ({
            Version: '1.0',
            LayoutFingerprintHash: 'fp-sig',
            Name: 'Sig',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's1',
                SourceFileName: 'a.csv',
                SourceSheetName: 'a',
                TargetEntityName: 'Orders',
                ExternalKeyColumns: ['OrderNum'],
                FieldMappings: [{ SourceColumn: 'OrderNum', DestinationField: 'OrderNumber' }],
                RowExpansion: { QuantityColumn: 'Qty', ExternalIdSuffixFormat: suffix },
            }],
        });
        expect(ComputeFlatFileExternalKeySignature(makeExpSpec(''))).toBe(
            ComputeFlatFileExternalKeySignature(makeExpSpec(undefined))
        );

        // 3. ValidateRetryRun allowlist rejects non-Failed/Cancelled statuses, corrupt ConfigData, and non-flat-file RunType
        const makeRetryMd = (status: string, configData: string | null): IMetadataProvider => ({
            Entities: [],
            GetEntityObject: async () => ({
                CompanyIntegrationID: 'CI-R',
                Status: status,
                ConfigData: configData,
                Load: async () => true,
            }),
        } as unknown as IMetadataProvider);

        await expect(
            CreateMJFlatFileRunLogger(makeRetryMd('Partial', null)).ValidateRetryRun!('CI-R', 'RUN-1', 'sig', makeTestUser())
        ).rejects.toThrow(/Only Failed or Cancelled/i);
        await expect(
            CreateMJFlatFileRunLogger(makeRetryMd('Failed', '{bad-json')).ValidateRetryRun!('CI-R', 'RUN-1', 'sig', makeTestUser())
        ).rejects.toThrow(/malformed ConfigData/i);
        await expect(
            CreateMJFlatFileRunLogger(makeRetryMd('Failed', JSON.stringify({ RunType: 'connector-sync' }))).ValidateRetryRun!(
                'CI-R',
                'RUN-1',
                'sig',
                makeTestUser()
            )
        ).rejects.toThrow(/not a direct flat-file import run/i);

        // 4. BatchRecordWriter: case-insensitive duplicate identity collapse + no positional cross-wiring when keyed result is missing
        const hBatch = createInMemoryHarness();
        const receivedBatchExtIds: string[] = [];
        const batchOrch = new FlatFileImportOrchestrator({
            BatchSize: 10,
            BatchRecordWriter: async input => {
                receivedBatchExtIds.push(...input.Records.map(r => r.ExternalID));
                // Return ONLY the first record's result (omit the second) to verify no positional mis-attribution
                return {
                    Results: [
                        {
                            ExternalID: input.Records[0].ExternalID,
                            Success: true,
                            MJRecordID: 'MJ-ONLY-FIRST',
                            Action: 'Create',
                        },
                    ],
                };
            },
            RecordMapStore: hBatch.RecordMapStore,
            LayoutStore: hBatch.LayoutStore,
        });
        const batchRes = await batchOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-BATCH-P8',
            Files: [{
                FileName: 'c.csv',
                // Case-variant duplicate 'a@example.com' / 'A@EXAMPLE.COM' collapses to 1, plus 'b@example.com' = 2 records
                ContentText: 'FirstName,Email\nAlice1,a@example.com\nAlice2,A@EXAMPLE.COM\nBob,b@example.com\n',
            }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-b8',
                Name: 'Batch P8',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-c',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    DeduplicateWithinFile: true,
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(receivedBatchExtIds).toHaveLength(2);
        expect(batchRes.RecordsCreated).toBe(1);
        expect(batchRes.RecordsErrored).toBe(1);
        expect(batchRes.Errors[0].ErrorMessage).toContain('did not return a result');

        // 5. Post-StartRun CheckActiveRun detects concurrent run started after pre-check and releases losing run before writes
        const finishedStatuses: string[] = [];
        let checkCount = 0;
        const raceOrch = new FlatFileImportOrchestrator({
            RecordWriter: vi.fn(async () => ({ Success: true, Action: 'Create' as const, MJRecordID: 'X' })),
            RecordMapStore: createInMemoryHarness().RecordMapStore,
            RunLogger: {
                CheckActiveRun: async (_ci, _u, excludeRunId) => {
                    checkCount++;
                    return excludeRunId ? 'RUN-OTHER-WINNER' : null;
                },
                StartRun: async () => 'RUN-LOSER',
                LogRecordDetail: async () => undefined,
                FinishRun: async info => {
                    finishedStatuses.push(info.Status);
                },
            },
        });
        await expect(
            raceOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-RACE-P8',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-r8',
                    Name: 'Race',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/already has an active in-progress run/i);
        expect(checkCount).toBe(2);
        expect(finishedStatuses).toEqual(['Failed']);

        // 6. CheckOwnership right before maybePersistSavedLayout prevents saving layout after ownership loss
        const saveLayoutSpy = vi.fn(async () => undefined);
        const lostLayoutOrch = new FlatFileImportOrchestrator({
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-1' }),
            RecordMapStore: createInMemoryHarness().RecordMapStore,
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: saveLayoutSpy },
            RunLogger: {
                StartRun: async () => 'RUN-LOST-BEFORE-LAYOUT',
                CheckOwnership: async () => ({ Owned: false, CancelRequested: false }),
                LogRecordDetail: async () => undefined,
                FinishRun: async () => undefined,
            },
        });
        await expect(
            lostLayoutOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-LOST-LAYOUT',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-ll',
                    Name: 'Lost Layout',
                    RejectOnValidationError: true,
                    SaveLayoutForReuse: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/lost ownership/i);
        expect(saveLayoutSpy).not.toHaveBeenCalled();

        // 7. ReferenceMappings parent keys are passed in TargetExternalIDs for read-only referenced parents
        const seenTargetIdsByEntity = new Map<string, ReadonlySet<string> | undefined>();
        const refScopeOrch = new FlatFileImportOrchestrator({
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-ORD-1' }),
            RecordMapStore: {
                LoadByEntity: async (_ci, entityName, _id, _u, opts) => {
                    seenTargetIdsByEntity.set(entityName, opts?.TargetExternalIDs);
                    if (entityName === 'Customers') {
                        return new Map([['alice@example.com', { EntityRecordID: 'MJ-CUST-1', ExternalSystemRecordID: 'ALICE@EXAMPLE.COM' }]]);
                    }
                    return new Map();
                },
                Upsert: async () => undefined,
            },
        });
        const refScopeRes = await refScopeOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-REF-SCOPE',
            Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate,TotalAmount\nORD-1,alice@example.com,2026-01-15,25\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-rs',
                Name: 'Ref Scope',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-o',
                    SourceFileName: 'orders.csv',
                    SourceSheetName: 'orders',
                    TargetEntityName: 'Orders',
                    ExternalKeyColumns: ['OrderNum'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [{
                        DestinationField: 'CustomerID',
                        ParentEntityName: 'Customers',
                        SourceParentKeyColumn: 'CustEmail',
                        IsRequired: true,
                    }],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(refScopeRes.Success).toBe(true);
        expect(seenTargetIdsByEntity.get('Customers')?.has('alice@example.com')).toBe(true);

        // 8. Create-only user can retry an unchanged row (matching ContentHash) while inserting a new row
        const existingHash = ComputeContentHash({ FirstName: 'Alice', Email: 'a@example.com' });
        const createOnlyMd: IMetadataProvider = {
            Entities: [{
                ID: 'ent-cust',
                Name: 'Customers',
                IsChildType: false,
                ParentChain: [],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false }),
            }],
        } as unknown as IMetadataProvider;
        const createOnlyOrch = new FlatFileImportOrchestrator({
            MetadataProvider: createOnlyMd,
            RecordWriter: async input => ({ Success: true, Action: 'Create', MJRecordID: `MJ-${input.ExternalID}` }),
            RecordMapStore: {
                LoadByEntity: async () => new Map([['a@example.com', { EntityRecordID: 'MJ-EXISTING-A', ContentHash: existingHash }]]),
                Upsert: async () => undefined,
            },
        });
        const createOnlyRes = await createOnlyOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-CREATE-ONLY',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\nBob,b@example.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-co',
                Name: 'Create Only',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-c',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(createOnlyRes.Success).toBe(true);
        expect(createOnlyRes.RecordsSkipped).toBe(1);
        expect(createOnlyRes.RecordsCreated).toBe(1);
    });

    it('covers Pass 9 engine fixes: PG CurrentTimestampInstant, post-StartRun error cleanup, FinishRun lease release on metrics failure, strict ValidateRetryRun, canonical ExternalID + ExistingRecordMapID, abort before layout save, and ZIP magic sniffing', async () => {
        // 1. ValidateRetryRun rejects null ConfigData, RunSync ConfigData without RunType, and sanitizes Load() throws
        const makeRunMd = (status: string, configData: string | null, throwOnLoad = false): IMetadataProvider => ({
            Entities: [],
            GetEntityObject: vi.fn(async () => ({
                ID: 'RUN-P9-1',
                CompanyIntegrationID: 'CI-P9',
                Status: status,
                ConfigData: configData,
                Load: vi.fn(async () => {
                    if (throwOnLoad) throw new Error('SENSITIVE_DB_PERMISSION_STACK_DETAIL');
                    return true;
                }),
                Save: vi.fn(async () => true),
            })),
        }) as unknown as IMetadataProvider;

        await expect(
            CreateMJFlatFileRunLogger(makeRunMd('Failed', null)).ValidateRetryRun!('CI-P9', 'RUN-P9-1', 'sig', makeTestUser())
        ).rejects.toThrow(/missing ConfigData/i);

        await expect(
            CreateMJFlatFileRunLogger(
                makeRunMd('Failed', JSON.stringify({ triggerType: 'Manual', options: null }))
            ).ValidateRetryRun!('CI-P9', 'RUN-P9-1', 'sig', makeTestUser())
        ).rejects.toThrow(/not a direct flat-file import run/i);

        try {
            await CreateMJFlatFileRunLogger(makeRunMd('Failed', null, true)).ValidateRetryRun!(
                'CI-P9',
                'RUN-P9-1',
                'sig',
                makeTestUser()
            );
            expect.unreachable('Expected FlatFileRetryValidationError');
        } catch (err) {
            expect(err).toBeInstanceOf(FlatFileRetryValidationError);
            expect((err as Error).message).not.toContain('SENSITIVE_DB_PERMISSION_STACK_DETAIL');
        }

        // 2. Post-StartRun CheckActiveRun error finalizes the claimed run inside try/catch
        let checkCount = 0;
        const finishSpy = vi.fn(async () => undefined);
        const postStartFailOrch = new FlatFileImportOrchestrator({
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-1' }),
            RecordMapStore: { LoadByEntity: async () => new Map(), Upsert: async () => undefined },
            RunLogger: {
                CheckActiveRun: async () => {
                    checkCount++;
                    if (checkCount === 2) {
                        throw new Error('Transient DB timeout during post-claim race check');
                    }
                    return null;
                },
                StartRun: async () => 'RUN-POST-START-ERR',
                LogRecordDetail: async () => undefined,
                FinishRun: finishSpy,
            },
        });
        await expect(
            postStartFailOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-POST-ERR',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,a@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-pe',
                    Name: 'Post Err',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/Transient DB timeout/i);
        expect(finishSpy).toHaveBeenCalledTimes(1);
        expect(finishSpy).toHaveBeenCalledWith(
            expect.objectContaining({ RunID: 'RUN-POST-START-ERR', Status: 'Failed' }),
            expect.anything()
        );

        // 3. CheckActiveRun uses Dialect.CurrentTimestampInstant() (e.g. NOW() on PostgreSQL)
        //    and FinishRun still calls Release() even when metrics ExecuteSQL throws.
        let capturedExtraFilter = '';
        let releaseCalled = false;
        const fakeDbProv = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            BuildParameterPlaceholder: (idx: number) => string;
            ExecuteSQL: ReturnType<typeof vi.fn>;
            RunView: ReturnType<typeof vi.fn>;
            GetEntityObject: ReturnType<typeof vi.fn>;
        };
        Object.defineProperty(fakeDbProv, 'MJCoreSchemaName', { value: '__mj', configurable: true });
        Object.defineProperty(fakeDbProv, 'Dialect', {
            value: {
                PlatformKey: 'postgresql',
                QuoteIdentifier: (s: string) => `"${s}"`,
                QuoteStringLiteral: (s: string) => `'${s}'`,
                CurrentTimestampUTC: () => "(NOW() AT TIME ZONE 'UTC')",
                CurrentTimestampInstant: () => 'NOW()',
                ProcedureCallSyntax: (schema: string, name: string, params: string[]) =>
                    `SELECT * FROM "${schema}"."${name}"(${params.join(', ')})`,
            },
            configurable: true,
        });
        fakeDbProv.BuildParameterPlaceholder = (idx: number) => `$${idx + 1}`;
        fakeDbProv.RunView = vi.fn(async (params: { ExtraFilter?: string }) => {
            capturedExtraFilter = params.ExtraFilter ?? '';
            return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
        });
        fakeDbProv.GetEntityObject = vi.fn(async () => ({
            ID: 'RUN-DB-P9',
            Save: vi.fn(async () => true),
        }));
        fakeDbProv.ExecuteSQL = vi.fn(async (sql: string) => {
            if (sql.includes('spClaimCompanyIntegrationRun')) {
                return [{ Claimed: true, FenceToken: 1, LeaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }];
            }
            if (sql.includes('UPDATE')) {
                throw new Error('Metrics update transient deadlock');
            }
            if (sql.includes('spReleaseCompanyIntegrationRun')) {
                releaseCalled = true;
                return [{ Released: true }];
            }
            return [];
        });

        const pgLogger = CreateMJFlatFileRunLogger(fakeDbProv, fakeDbProv);
        await pgLogger.CheckActiveRun!('CI-PG-TZ', makeTestUser());
        expect(capturedExtraFilter).toContain('>= NOW()');
        expect(capturedExtraFilter).not.toContain('AT TIME ZONE');

        const claimedRunId = await pgLogger.StartRun(
            { CompanyIntegrationID: 'CI-PG-TZ', LayoutName: 'PG Test', TotalPlannedRecords: 1 },
            makeTestUser()
        );
        await pgLogger.FinishRun(
            { RunID: claimedRunId, Status: 'Success', TotalRecords: 1, Comments: 'done', ErrorLog: null },
            makeTestUser()
        );
        expect(releaseCalled).toBe(true);

        // 4. Canonical ExternalID & ExistingRecordMapID forwarded to RecordWriter, and AbortSignal right before layout save stops SaveLayout
        const abortCtrl = new AbortController();
        const writerInputs: FlatFileRecordWriteInput[] = [];
        const saveLayoutSpy = vi.fn(async () => undefined);
        const canonicalOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                writerInputs.push(input);
                abortCtrl.abort();
                return { Success: true, Action: 'Update', MJRecordID: 'MJ-EXISTING-1', RecordMapPersisted: true };
            },
            RecordMapStore: {
                LoadByEntity: async () =>
                    new Map([
                        [
                            'alice@example.com',
                            {
                                EntityRecordID: 'MJ-EXISTING-1',
                                ExternalSystemRecordID: 'ALICE@EXAMPLE.COM',
                                RecordMapID: 'RM-EXISTING-99',
                            },
                        ],
                    ]),
                Upsert: async () => undefined,
            },
            LayoutStore: {
                LoadLayouts: async () => [],
                SaveLayout: saveLayoutSpy,
            },
        });
        await expect(
            canonicalOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-CANON-P9',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAliceNew,alice@example.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-canon',
                    Name: 'Canon',
                    RejectOnValidationError: true,
                    SaveLayoutForReuse: true,
                    EntitySlices: [{
                        SliceID: 's-c',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
                AbortSignal: abortCtrl.signal,
            })
        ).rejects.toThrow(/cancelled/i);
        expect(writerInputs[0]?.ExternalID).toBe('ALICE@EXAMPLE.COM');
        expect(writerInputs[0]?.ExistingRecordMapID).toBe('RM-EXISTING-99');
        expect(saveLayoutSpy).not.toHaveBeenCalled();

        // 5. Extensionless ZIP magic bytes sniffed as XLSX instead of parsed as CSV
        const zipMagicOrch = new FlatFileImportOrchestrator();
        await expect(
            zipMagicOrch.PreviewImport({
                Files: [{ FileName: 'upload_no_ext', ContentBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]) }],
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/zip|xlsx|archive|truncated/i);
    });

    it('enforces Pass 10 hardening: fail-closed UNKNOWN_ENTITY when catalog exists, atomic record-map ownership verification, create PK fallback guard, and per-row local abort / layer ownership checks', async () => {
        const custEntityId = 'a1111111-1111-4111-8111-111111111111';
        // 1. Misspelled single-slice entity fails closed with UNKNOWN_ENTITY when metadata provider has entities
        const fakeMdProvider = {
            Entities: [
                {
                    ID: custEntityId,
                    Name: 'Customers',
                    IncludeInAPI: true,
                    AllowCreateAPI: true,
                    AllowUpdateAPI: true,
                    Fields: [],
                    PrimaryKeys: [{ Name: 'ID' }],
                    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true }),
                },
            ],
        } as unknown as IMetadataProvider;
        const failClosedOrch = new FlatFileImportOrchestrator({ MetadataProvider: fakeMdProvider });
        const misspelledRes = await failClosedOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-UNKNOWN-P10',
            Files: [{ FileName: 'c.csv', ContentText: 'Code,Name\n1,Alice\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-unk-p10',
                Name: 'Typo Entity',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Custmoers',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [{ SourceColumn: 'Name', DestinationField: 'Name' }],
                }],
            },
            ContextUser: makeTestUser(),
        });
        expect(misspelledRes.Success).toBe(false);
        expect(misspelledRes.RejectedByPreflight).toBe(true);
        expect(misspelledRes.DryRun.Issues.some(i => i.Code === 'UNKNOWN_ENTITY')).toBe(true);

        // 2. Atomic writer verifies ExistingRecordMapID ownership & UUID syntax before updating, and rejects Create with no PK instead of falling back to deleted ExistingMJRecordID
        const atomicRunViewCalls: string[] = [];
        const savedMapPayloads: Array<{ CompanyIntegrationID: string; EntityID: string; ExternalSystemRecordID: string; EntityRecordID: string }> = [];
        const fakeAtomicDb = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            BeginEntityTransaction: ReturnType<typeof vi.fn>;
            CommitEntityTransaction: ReturnType<typeof vi.fn>;
            RollbackEntityTransaction: ReturnType<typeof vi.fn>;
            GetEntityObject: ReturnType<typeof vi.fn>;
            RunView: ReturnType<typeof vi.fn>;
            RunViews: ReturnType<typeof vi.fn>;
        };
        Object.defineProperty(fakeAtomicDb, 'Entities', { value: [], configurable: true });
        Object.defineProperty(fakeAtomicDb, 'SupportsEntityTransactions', { value: true, configurable: true });
        Object.defineProperty(fakeAtomicDb, 'Dialect', {
            value: {
                PlatformKey: 'sqlserver',
                QuoteIdentifier: (s: string) => `[${s}]`,
                QuoteStringLiteral: (s: string) => `N'${s.replaceAll("'", "''")}'`,
            },
            configurable: true,
        });
        const txCommit = vi.fn(async () => undefined);
        const txRollback = vi.fn(async () => undefined);
        fakeAtomicDb.BeginEntityTransaction = vi.fn(async () => ({
            Commit: txCommit,
            Rollback: txRollback,
        }));
        let runViewCallCount = 0;
        const runViewImpl = async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
            runViewCallCount++;
            atomicRunViewCalls.push(`${params.ResultType ?? ''}:${params.ExtraFilter ?? ''}`);
            // Initial LoadByEntity call (ResultType === 'simple') returns an existing map pointing to a deleted MJ record
            // and a cross-tenant RecordMapID; the in-transaction RunView lookup (ResultType === 'entity_object') returns [].
            if (params.ResultType === 'simple') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: '99999999-9999-4999-8999-999999999999',
                            EntityRecordID: 'DELETED-OLD-ID',
                            ExternalSystemRecordID: 'alice@example.com',
                        },
                    ],
                    TotalRowCount: 1,
                    RowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: true, Results: [], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
        };
        fakeAtomicDb.RunView = vi.fn(runViewImpl);
        fakeAtomicDb.RunViews = vi.fn(async (list: Array<{ EntityName: string; ExtraFilter?: string; ResultType?: string }>) =>
            Promise.all(list.map(p => runViewImpl(p)))
        );

        let simulateMissingCreatePk = false;
        let mapObjectCalls = 0;
        fakeAtomicDb.GetEntityObject = vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Company Integration Record Maps') {
                mapObjectCalls++;
                const isCandidateLoad = mapObjectCalls === 1;
                const mapObj = {
                    ID: isCandidateLoad ? '99999999-9999-4999-8999-999999999999' : '88888888-8888-4888-8888-888888888888',
                    CompanyIntegrationID: isCandidateLoad ? 'OTHER-CI-TENANT' : '',
                    EntityID: custEntityId,
                    ExternalSystemRecordID: 'wrong@example.com',
                    EntityRecordID: '',
                    Status: 'Active',
                    Origin: 'Created',
                    LastSyncedAt: new Date(),
                    Load: vi.fn(async () => true),
                    NewRecord: vi.fn(),
                    Save: vi.fn(async function (this: {
                        CompanyIntegrationID: string;
                        EntityID: string;
                        ExternalSystemRecordID: string;
                        EntityRecordID: string;
                    }) {
                        savedMapPayloads.push({
                            CompanyIntegrationID: this.CompanyIntegrationID,
                            EntityID: this.EntityID,
                            ExternalSystemRecordID: this.ExternalSystemRecordID,
                            EntityRecordID: this.EntityRecordID,
                        });
                        return true;
                    }),
                };
                return mapObj;
            }
            return {
                ProviderToUse: fakeAtomicDb,
                Dirty: true,
                EntityInfo: { Fields: [], PrimaryKeys: [{ Name: 'ID' }] },
                PrimaryKeys: [{ Name: 'ID', Value: simulateMissingCreatePk ? null : 'NEW-CUST-PK-1' }],
                PrimaryKey: {
                    KeyValuePairs: simulateMissingCreatePk ? [] : [{ FieldName: 'ID', Value: 'NEW-CUST-PK-1' }],
                },
                GetFieldByName: vi.fn(() => undefined),
                InnerLoad: vi.fn(async () => false), // Target was deleted -> falls back to Create
                NewRecord: vi.fn(),
                SetMany: vi.fn(),
                Save: vi.fn(async () => true),
            };
        });

        const atomicOrch = new FlatFileImportOrchestrator({
            MetadataProvider: fakeAtomicDb,
            RunViewProvider: fakeAtomicDb,
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const atomicSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-atomic-p10',
            Name: 'Atomic P10',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's1',
                SourceFileName: 'c.csv',
                SourceSheetName: 'c',
                TargetEntityName: 'Customers',
                TargetEntityID: custEntityId,
                ExternalKeyColumns: ['Email'],
                FieldMappings: [
                    { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                    { SourceColumn: 'Email', DestinationField: 'Email' },
                ],
            }],
        };
        // Case A: cross-tenant ExistingRecordMapID must NOT be overwritten; must fall through to in-tx RunView + NewRecord
        const safeRes = await atomicOrch.ExecuteImport({
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,alice@example.com\n' }],
            MappingSpec: atomicSpec,
            Entities: [{ ...createCommerceEntities()[0], ID: custEntityId }],
            ContextUser: makeTestUser(),
        });
        expect(safeRes.Success).toBe(true);
        expect(safeRes.RecordsCreated).toBe(1);
        expect(atomicRunViewCalls.some(c => c.startsWith('entity_object:'))).toBe(true);
        expect(savedMapPayloads[0]?.CompanyIntegrationID).toBe('11111111-1111-4111-8111-111111111111');
        expect(savedMapPayloads[0]?.ExternalSystemRecordID).toBe('alice@example.com');
        expect(savedMapPayloads[0]?.EntityRecordID).toBe('NEW-CUST-PK-1');

        // Case B: Create fallback with missing PK must FAIL + rollback instead of reusing deleted ExistingMJRecordID
        simulateMissingCreatePk = true;
        const badCreateRes = await atomicOrch.ExecuteImport({
            CompanyIntegrationID: '11111111-1111-4111-8111-111111111111',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nAlice,alice@example.com\n' }],
            MappingSpec: atomicSpec,
            Entities: [{ ...createCommerceEntities()[0], ID: custEntityId }],
            ContextUser: makeTestUser(),
        });
        expect(badCreateRes.Success).toBe(false);
        expect(badCreateRes.Errors[0]?.ErrorMessage).toContain('without a serializable primary key');
        expect(txRollback).toHaveBeenCalled();
        expect(runViewCallCount).toBeGreaterThanOrEqual(2);

        // 3. Per-row zero-DB HasLocalAbortSignal stops immediately on row 2 instead of writing 49 more rows
        let writes = 0;
        let localLost = false;
        let checkOwnershipCalls = 0;
        const hAbort = createInMemoryHarness();
        const immediateAbortOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                writes++;
                if (writes === 1) {
                    localLost = true; // Simulate background heartbeat detecting lease loss after row 1
                }
                return { Success: true, Action: 'Create', MJRecordID: `mj-${input.ExternalID}` };
            },
            RecordMapStore: hAbort.RecordMapStore,
            LayoutStore: hAbort.LayoutStore,
            RunLogger: {
                StartRun: async () => 'RUN-LOCAL-ABORT',
                HasLocalAbortSignal: () => ({ OwnershipLost: localLost, CancelRequested: false }),
                CheckOwnership: async () => {
                    checkOwnershipCalls++;
                    return { Owned: !localLost, CancelRequested: false };
                },
                LogRecordDetail: async () => undefined,
                FinishRun: async () => undefined,
            },
        });
        await expect(
            immediateAbortOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-LOCAL-ABORT',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\nB,b@x.com\nC,c@x.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-la',
                    Name: 'Local Abort',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's1',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(FlatFileRunOwnershipLostError);
        // Stopped immediately on row 2 (only 1 row written) and checked layer start ownership before writing
        expect(writes).toBe(1);
        expect(checkOwnershipCalls).toBe(1);
    });

    it('covers Pass 11 engine fixes: ReleaseLocalResources on ownership loss, whitespace entities, composite PK serialization, parent permissions, BatchRecordWriter parity, empty-SliceID sync, and DiscoverObjects cache bypass', async () => {
        // 1. ReleaseLocalResources is invoked when ownership is lost via HasLocalAbortSignal
        const releasedRunIds: string[] = [];
        const h1 = createInMemoryHarness();
        let abortNow = false;
        const releaseOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                abortNow = true;
                return { Success: true, Action: 'Create', MJRecordID: `mj-${input.ExternalID}` };
            },
            RecordMapStore: h1.RecordMapStore,
            LayoutStore: h1.LayoutStore,
            RunLogger: {
                StartRun: async () => 'RUN-RELEASE-P11',
                HasLocalAbortSignal: () => ({ OwnershipLost: abortNow, CancelRequested: false }),
                ReleaseLocalResources: runID => {
                    releasedRunIds.push(runID);
                },
                LogRecordDetail: async () => undefined,
                FinishRun: async () => undefined,
            },
        });
        await expect(
            releaseOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-RELEASE-P11',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\nB,b@x.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-rel',
                    Name: 'Release Test',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's1',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(FlatFileRunOwnershipLostError);
        expect(releasedRunIds).toEqual(['RUN-RELEASE-P11']);

        // 2. Whitespace-padded TargetEntityName & ParentEntityName still load record maps and resolve parent FKs
        const h2 = createInMemoryHarness();
        await h2.RecordMapStore.Upsert(
            {
                CompanyIntegrationID: 'CI-WS-P11',
                EntityID: 'A1111111-1111-4111-8111-111111111111',
                EntityName: 'Customers',
                ExternalSystemRecordID: 'alice@example.com',
                EntityRecordID: 'MJ-CUST-99',
                Origin: 'Created',
            },
            makeTestUser()
        );
        const writtenOrders: FlatFileRecordWriteInput[] = [];
        const wsOrch = new FlatFileImportOrchestrator({
            RecordWriter: async input => {
                writtenOrders.push(input);
                return { Success: true, Action: 'Create', MJRecordID: 'MJ-ORD-99' };
            },
            RecordMapStore: h2.RecordMapStore,
            LayoutStore: h2.LayoutStore,
        });
        const wsRes = await wsOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-WS-P11',
            Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate,TotalAmount\nO-1,alice@example.com,2026-01-15,50\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-ws',
                Name: 'Whitespace Entities',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-o',
                    SourceFileName: 'orders.csv',
                    SourceSheetName: 'orders',
                    TargetEntityName: ' Orders ',
                    ExternalKeyColumns: ['OrderNum'],
                    FieldMappings: [
                        { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                        { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                    ],
                    ReferenceMappings: [{
                        DestinationField: 'CustomerID',
                        ParentEntityName: ' Customers ',
                        SourceParentKeyColumn: 'CustEmail',
                        IsRequired: true,
                    }],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(wsRes.Success).toBe(true);
        expect(writtenOrders[0]?.MappedFields['CustomerID']).toBe('MJ-CUST-99');

        // 3. BatchRecordWriter routes self-referencing entities, rethrows ownership loss, and logs failed detail on throw
        const batchSelfCalls: string[] = [];
        const h3 = createInMemoryHarness();
        const catEntity: FlatFileEntityDescriptor = {
            ID: 'E4444444-4444-4444-8444-444444444444',
            Name: 'Categories',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true },
                { Name: 'Name', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: false },
                {
                    Name: 'ParentID',
                    Type: 'uniqueidentifier',
                    AllowsNull: true,
                    HasDefault: false,
                    IsPrimaryKey: false,
                    RelatedEntityID: 'E4444444-4444-4444-8444-444444444444',
                    RelatedEntityName: 'Categories',
                },
            ],
        };
        const selfBatchOrch = new FlatFileImportOrchestrator({
            BatchRecordWriter: async input => {
                for (const rec of input.Records) {
                    batchSelfCalls.push(`${rec.ExternalID}->${String(rec.MappedFields['ParentID'] ?? 'null')}`);
                }
                return {
                    Results: input.Records.map(r => ({
                        ExternalID: r.ExternalID,
                        Success: true,
                        Action: 'Create' as const,
                        MJRecordID: `MJ-${r.ExternalID}`,
                    })),
                };
            },
            RecordMapStore: h3.RecordMapStore,
            LayoutStore: h3.LayoutStore,
        });
        const selfBatchRes = await selfBatchOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-SELF-BATCH',
            Files: [{ FileName: 'cats.csv', ContentText: 'Code,ParentCode,Name\nCHILD,ROOT,Child\nROOT,,Root\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-sb',
                Name: 'Self Batch',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's-cat',
                    SourceFileName: 'cats.csv',
                    SourceSheetName: 'cats',
                    TargetEntityName: 'Categories',
                    ExternalKeyColumns: ['Code'],
                    FieldMappings: [{ SourceColumn: 'Name', DestinationField: 'Name' }],
                    ReferenceMappings: [{
                        DestinationField: 'ParentID',
                        ParentEntityName: 'Categories',
                        SourceParentKeyColumn: 'ParentCode',
                        IsRequired: false,
                    }],
                }],
            },
            Entities: [catEntity],
            ContextUser: makeTestUser(),
        });
        expect(selfBatchRes.Success).toBe(true);
        expect(batchSelfCalls).toEqual(['ROOT->null', 'CHILD->MJ-ROOT']);

        // BatchRecordWriter throwing error logs failed record detail; throwing FlatFileRunOwnershipLostError rethrows
        const loggedDetails: Array<{ RecordID: string; IsSuccess: boolean }> = [];
        const batchErrOrch = new FlatFileImportOrchestrator({
            BatchRecordWriter: async () => {
                throw new Error('transient batch failure');
            },
            RecordMapStore: createInMemoryHarness().RecordMapStore,
            RunLogger: {
                StartRun: async () => 'RUN-BATCH-ERR',
                LogRecordDetail: async d => {
                    loggedDetails.push({ RecordID: d.RecordID, IsSuccess: d.IsSuccess });
                },
                FinishRun: async () => undefined,
            },
        });
        const batchErrRes = await batchErrOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-BATCH-ERR',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-be',
                Name: 'Batch Err',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(batchErrRes.RecordsErrored).toBe(1);
        expect(loggedDetails).toEqual([{ RecordID: 'a@x.com', IsSuccess: false }]);

        const batchLostOrch = new FlatFileImportOrchestrator({
            BatchRecordWriter: async () => {
                throw new FlatFileRunOwnershipLostError('RUN-BATCH-LOST', 'lease lost inside batch');
            },
            RecordMapStore: createInMemoryHarness().RecordMapStore,
        });
        await expect(
            batchLostOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-BATCH-LOST',
                Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\n' }],
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-bl',
                    Name: 'Batch Lost',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: 's1',
                        SourceFileName: 'c.csv',
                        SourceSheetName: 'c',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                            { SourceColumn: 'Email', DestinationField: 'Email' },
                        ],
                    }],
                },
                Entities: createCommerceEntities(),
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(FlatFileRunOwnershipLostError);

        // 4. Parent entity Read permission enforced even when caller passes explicit Entities omitting parent,
        //    and preview skips LoadByEntity for denied parent entities
        const deniedParentEntity = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Customers',
            Fields: [{ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: true }],
            GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false }),
        } as unknown as EntityInfo;
        const allowedChildEntity = {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'Orders',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: true },
                { Name: 'CustomerID', Type: 'uniqueidentifier', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: false },
                { Name: 'OrderDate', Type: 'date', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: false },
                { Name: 'TotalAmount', Type: 'decimal', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: false },
            ],
            GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false }),
        } as unknown as EntityInfo;
        const permProvider = {
            Entities: [deniedParentEntity, allowedChildEntity],
        } as unknown as IMetadataProvider;
        const loadByEntitySpy = vi.fn(async () => new Map<string, FlatFileExistingRecordMapEntry>());
        const permOrch = new FlatFileImportOrchestrator({
            MetadataProvider: permProvider,
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-1' }),
            RecordMapStore: { LoadByEntity: loadByEntitySpy, Upsert: async () => undefined },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const orderSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-perm',
            Name: 'Perm Test',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's-o',
                SourceFileName: 'orders.csv',
                SourceSheetName: 'orders',
                TargetEntityName: 'Orders',
                ExternalKeyColumns: ['OrderNum'],
                FieldMappings: [
                    { SourceColumn: 'OrderDate', DestinationField: 'OrderDate' },
                    { SourceColumn: 'TotalAmount', DestinationField: 'TotalAmount' },
                ],
                ReferenceMappings: [{
                    DestinationField: 'CustomerID',
                    ParentEntityName: 'Customers',
                    SourceParentKeyColumn: 'CustEmail',
                    IsRequired: true,
                }],
            }],
        };
        await expect(
            permOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-PERM-P11',
                Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate,TotalAmount\nO1,a@x.com,2026-01-01,10\n' }],
                MappingSpec: orderSpec,
                Entities: [createCommerceEntities()[1]], // Explicitly omit Customers!
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/Access denied/i);

        await permOrch.PreviewImport({
            CompanyIntegrationID: 'CI-PERM-P11',
            Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate,TotalAmount\nO1,a@x.com,2026-01-01,10\n' }],
            MappingSpec: orderSpec,
            ContextUser: makeTestUser(),
        });
        expect(loadByEntitySpy).not.toHaveBeenCalled();

        // 5. Composite PK with partial null falls back to ExistingMJRecordID (not "A|1||B|null"),
        //    and composite PK containing '|' uses ToCompactURLSegment()
        let pkMode: 'partial-null' | 'pipe-in-value' = 'partial-null';
        const compProvider = {
            Entities: [{
                ID: '33333333-3333-4333-8333-333333333333',
                Name: 'CompositeItems',
                Fields: [
                    { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                    { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                    { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefaultValue: false, IsPrimaryKey: false },
                ],
                PrimaryKeys: [{ Name: 'OrgCode' }, { Name: 'ItemCode' }],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false }),
            }],
            GetEntityObject: async () => ({
                EntityInfo: {
                    Name: 'CompositeItems',
                    Fields: [
                        { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                        { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                        { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefaultValue: false, IsPrimaryKey: false },
                    ],
                    PrimaryKeys: [{ Name: 'OrgCode' }, { Name: 'ItemCode' }],
                },
                Dirty: true,
                GetFieldByName: () => null,
                NewRecord: () => undefined,
                InnerLoad: async () => true,
                SetMany: () => undefined,
                Save: async () => true,
                get PrimaryKey() {
                    if (pkMode === 'partial-null') {
                        return {
                            KeyValuePairs: [
                                { FieldName: 'OrgCode', Value: 'ORG1' },
                                { FieldName: 'ItemCode', Value: null },
                            ],
                            ToCompactURLSegment: () => 'OrgCode|ORG1||ItemCode|null',
                        } as unknown as CompositeKey;
                    }
                    return {
                        KeyValuePairs: [
                            { FieldName: 'OrgCode', Value: 'A|B' },
                            { FieldName: 'ItemCode', Value: '1' },
                        ],
                        ToCompactURLSegment: () => 'OrgCode|A|B||ItemCode|1',
                    } as unknown as CompositeKey;
                },
            } as unknown as BaseEntity),
        } as unknown as IMetadataProvider;
        const upsertedMapIds: string[] = [];
        const compOrch = new FlatFileImportOrchestrator({
            MetadataProvider: compProvider,
            RecordMapStore: {
                LoadByEntity: async () =>
                    new Map([['k1', { EntityRecordID: 'ORG1|ITEM1', ExternalSystemRecordID: 'k1' }]]),
                Upsert: async entry => {
                    upsertedMapIds.push(entry.EntityRecordID);
                },
            },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const compDesc: FlatFileEntityDescriptor = {
            ID: '33333333-3333-4333-8333-333333333333',
            Name: 'CompositeItems',
            Fields: [
                { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: true },
                { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: true },
                { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
            ],
        };
        const compSpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-comp',
            Name: 'Comp Spec',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's-comp',
                SourceFileName: 'comp.csv',
                SourceSheetName: 'comp',
                TargetEntityName: 'CompositeItems',
                ExternalKeyColumns: ['Key'],
                FieldMappings: [
                    { SourceColumn: 'OrgCode', DestinationField: 'OrgCode' },
                    { SourceColumn: 'ItemCode', DestinationField: 'ItemCode' },
                    { SourceColumn: 'Label', DestinationField: 'Label' },
                ],
            }],
        };
        const resPartial = await compOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-COMP',
            Files: [{ FileName: 'comp.csv', ContentText: 'Key,OrgCode,ItemCode,Label\nk1,ORG1,ITEM1,Hi\n' }],
            MappingSpec: compSpec,
            Entities: [compDesc],
            ContextUser: makeTestUser(),
        });
        expect(resPartial.Success).toBe(true);
        expect(upsertedMapIds[0]).toBe('ORG1|ITEM1');

        pkMode = 'pipe-in-value';
        const resPipe = await compOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-COMP',
            Files: [{ FileName: 'comp.csv', ContentText: 'Key,OrgCode,ItemCode,Label\nk2,A|B,1,Pipe\n' }],
            MappingSpec: compSpec,
            Entities: [compDesc],
            ContextUser: makeTestUser(),
        });
        expect(resPipe.Success).toBe(true);
        expect(upsertedMapIds[1]).toBe('ffck:["A|B","1"]');

        // 6. FlatFileEntityMapSync persists deterministic non-empty FlatFileSliceID and reclaims legacy empty-SliceID maps
        const savedEntityMapConfigs: string[] = [];
        const staleMap = {
            ID: 'EM-STALE-EMPTY-SLICE',
            EntityID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'legacy.csv::legacy',
            Status: 'Active',
            SyncEnabled: false,
            Configuration: JSON.stringify({
                ManagedBy: 'FlatFileImportWizard',
                FlatFileSliceID: '',
                LayoutID: 'layout-empty-slice',
                LayoutFingerprintHash: 'fp-es',
            }),
            Save: vi.fn(async () => true),
        };
        const createdEntityMap = {
            ID: 'EM-NEW-1',
            EntityID: '',
            CompanyIntegrationID: '',
            ExternalObjectName: '',
            ExternalObjectLabel: '',
            SyncDirection: '',
            ConflictResolution: '',
            DeleteBehavior: '',
            SyncEnabled: false,
            Priority: 0,
            Status: '',
            Configuration: '',
            Save: vi.fn(async function (this: { Configuration: string }) {
                savedEntityMapConfigs.push(this.Configuration);
                return true;
            }),
        };
        const syncMd = {
            Entities: [{
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Customers',
                Fields: [{ Name: 'FirstName', Type: 'nvarchar' }],
            }],
            GetEntityObject: async (name: string) =>
                name === 'MJ: Company Integration Entity Maps'
                    ? createdEntityMap
                    : { Save: async () => true },
        } as unknown as IMetadataProvider;
        const syncRv = {
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                    return { Success: true, Results: [staleMap] };
                }
                return { Success: true, Results: [] };
            },
        };
        await SyncFlatFileLayoutToEntityMaps(
            'CI-SYNC-ES',
            {
                LayoutID: 'layout-empty-slice',
                Name: 'Empty Slice Layout',
                FingerprintHash: 'fp-es',
                NormalizedHeaders: ['firstname'],
                UpdatedAt: '2026-01-01T00:00:00Z',
                UsageCount: 1,
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-es',
                    Name: 'Empty Slice Layout',
                    RejectOnValidationError: true,
                    EntitySlices: [{
                        SliceID: '   ',
                        SourceFileName: 'new.csv',
                        SourceSheetName: 'new',
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['FirstName'],
                        FieldMappings: [{ SourceColumn: 'FirstName', DestinationField: 'FirstName' }],
                    }],
                },
            },
            makeTestUser(),
            syncMd,
            syncRv as unknown as Parameters<typeof SyncFlatFileLayoutToEntityMaps>[4]
        );
        // Legacy map with empty FlatFileSliceID is now recognized as owned by this layout and deactivated,
        // while the synced map receives a deterministic non-empty FlatFileSliceID ('slice-1').
        expect(staleMap.Save).toHaveBeenCalled();
        expect(staleMap.Status).toBe('Inactive');
        expect(savedEntityMapConfigs).toHaveLength(1);
        const createdCfg = JSON.parse(savedEntityMapConfigs[0]) as Record<string, unknown>;
        expect(createdCfg['FlatFileSliceID']).toBe('slice-1');

        // 7. FlatFileIntegrationConnector.DiscoverObjects bypasses cached sheets when external storage changes
        let storageBody = 'ID,Name\n1,Old\n';
        const connector = new FlatFileIntegrationConnector(async () => ({ ContentText: storageBody }));
        const ci = makeCompanyIntegration(
            JSON.stringify({ flatFileSources: [{ FileName: 'data.csv', StoragePath: 'imports/data.csv' }] })
        );
        const firstObjs = await connector.DiscoverObjects(ci, makeTestUser());
        expect(firstObjs[0].Description).toContain('1 row(s)');
        storageBody = 'ID,Name\n1,Old\n2,New\n';
        const secondObjs = await connector.DiscoverObjects(ci, makeTestUser());
        expect(secondObjs[0].Description).toContain('2 row(s)');
    });

    it('covers Pass 12 engine fixes: fail-closed fencing tombstones, trimmed explicit entities, omitted write-target & zero-entity preview RBAC, lossless composite PKs, sibling-safe EntityMap sync, ReleaseLocalResources on FinishRun error, malformed batch results, and sheet cache TTL', async () => {
        // 1. CreateMJFlatFileRunLogger fail-closed fencing & lost-run tombstone retention
        let runRowState = {
            ID: 'RUN-TOMB-1',
            CompanyIntegrationID: 'CI-TOMB',
            Status: 'In Progress',
            OwnerToken: null as string | null,
            HeartbeatAt: null as Date | null,
            LeaseExpiresAt: null as Date | null,
            CancelRequestedAt: null as Date | null,
            EndedAt: null as Date | null,
            TotalRecords: 0,
            Comments: '',
            ErrorLog: null as string | null,
            RunByUserID: '',
            StartedAt: null as Date | null,
            ConfigData: '',
        };
        let finishSaves = 0;
        const tombProvider = {
            Entities: [],
            GetEntityObject: async () => ({
                get ID() { return runRowState.ID; },
                set ID(v: string) { runRowState.ID = v; },
                get CompanyIntegrationID() { return runRowState.CompanyIntegrationID; },
                set CompanyIntegrationID(v: string) { runRowState.CompanyIntegrationID = v; },
                get Status() { return runRowState.Status; },
                set Status(v: string) { runRowState.Status = v; },
                get OwnerToken() { return runRowState.OwnerToken; },
                set OwnerToken(v: string | null) { runRowState.OwnerToken = v; },
                get HeartbeatAt() { return runRowState.HeartbeatAt; },
                set HeartbeatAt(v: Date | null) { runRowState.HeartbeatAt = v; },
                get LeaseExpiresAt() { return runRowState.LeaseExpiresAt; },
                set LeaseExpiresAt(v: Date | null) { runRowState.LeaseExpiresAt = v; },
                get CancelRequestedAt() { return runRowState.CancelRequestedAt; },
                get EndedAt() { return runRowState.EndedAt; },
                set EndedAt(v: Date | null) { runRowState.EndedAt = v; },
                get TotalRecords() { return runRowState.TotalRecords; },
                set TotalRecords(v: number) { runRowState.TotalRecords = v; },
                get Comments() { return runRowState.Comments; },
                set Comments(v: string) { runRowState.Comments = v; },
                get ErrorLog() { return runRowState.ErrorLog; },
                set ErrorLog(v: string | null) { runRowState.ErrorLog = v; },
                get RunByUserID() { return runRowState.RunByUserID; },
                set RunByUserID(v: string) { runRowState.RunByUserID = v; },
                get StartedAt() { return runRowState.StartedAt; },
                set StartedAt(v: Date | null) { runRowState.StartedAt = v; },
                get ConfigData() { return runRowState.ConfigData; },
                set ConfigData(v: string) { runRowState.ConfigData = v; },
                Load: async () => true,
                Save: async () => {
                    if (runRowState.Status !== 'In Progress') {
                        finishSaves++;
                    }
                    return true;
                },
            }),
        } as unknown as IMetadataProvider;

        const runLogger = CreateMJFlatFileRunLogger(tombProvider);
        const startedRunId = await runLogger.StartRun(
            { CompanyIntegrationID: 'CI-TOMB', LayoutName: 'L', TotalPlannedRecords: 1 },
            makeTestUser()
        );
        // Simulate Worker B reclaiming the still-'In Progress' run with a new OwnerToken
        runRowState.OwnerToken = '99999999-9999-4999-8999-999999999999';
        const renewAfterReclaim = await runLogger.RenewLease?.(startedRunId, makeTestUser());
        expect(renewAfterReclaim?.OwnershipLost).toBe(true);
        // Tombstone must remain sticky across repeated abort checks and block FinishRun from clobbering Worker B
        expect(runLogger.HasLocalAbortSignal?.(startedRunId).OwnershipLost).toBe(true);
        expect(runLogger.HasLocalAbortSignal?.(startedRunId).OwnershipLost).toBe(true);
        expect((await runLogger.CheckOwnership?.(startedRunId, makeTestUser()))?.Owned).toBe(false);
        await runLogger.FinishRun(
            { RunID: startedRunId, Status: 'Failed', TotalRecords: 0, Comments: 'should skip', ErrorLog: null },
            makeTestUser()
        );
        expect(finishSaves).toBe(0);
        expect(runRowState.Status).toBe('In Progress');
        expect(runRowState.OwnerToken).toBe('99999999-9999-4999-8999-999999999999');

        // 2. Whitespace-padded request.Entities[i].Name trims cleanly during ExecuteImport
        const hTrim = createInMemoryHarness();
        const trimmedEntities = createCommerceEntities().map(e => ({ ...e, Name: ` ${e.Name} ` }));
        const trimOrch = new FlatFileImportOrchestrator({
            RecordWriter: hTrim.MakeWriter(),
            RecordMapStore: hTrim.RecordMapStore,
            LayoutStore: hTrim.LayoutStore,
        });
        const trimRes = await trimOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-TRIM-ENT',
            Files: [{ FileName: 'cust.csv', ContentText: 'FirstName,Email\nAda,ada@example.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-trim',
                Name: 'Trim Entity',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'cust.csv',
                    SourceSheetName: 'cust',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: trimmedEntities,
            ContextUser: makeTestUser(),
        });
        expect(trimRes.Success).toBe(true);
        expect(trimRes.RecordsCreated).toBe(1);

        // 3. RBAC: explicit Entities omitting a denied write-target still throws Access denied,
        //    AND PreviewImport skips recordMapStore.LoadByEntity when all entities are permission-filtered to 0
        const deniedAllMeta = {
            Entities: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Customers',
                    Fields: [{ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: true }],
                    GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false }),
                },
                {
                    ID: '22222222-2222-4222-8222-222222222222',
                    Name: 'Orders',
                    Fields: [{ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefaultValue: true, IsPrimaryKey: true }],
                    GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false }),
                },
            ],
        } as unknown as IMetadataProvider;
        const loadSpyZero = vi.fn(async () => new Map<string, FlatFileExistingRecordMapEntry>());
        const zeroPermOrch = new FlatFileImportOrchestrator({
            MetadataProvider: deniedAllMeta,
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-1' }),
            RecordMapStore: { LoadByEntity: loadSpyZero, Upsert: async () => undefined },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const orderOnlySpec: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-zero',
            Name: 'Zero Perm',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's-o',
                SourceFileName: 'orders.csv',
                SourceSheetName: 'orders',
                TargetEntityName: 'Orders',
                ExternalKeyColumns: ['OrderNum'],
                FieldMappings: [{ SourceColumn: 'OrderDate', DestinationField: 'OrderDate' }],
                ReferenceMappings: [{
                    DestinationField: 'CustomerID',
                    ParentEntityName: 'Customers',
                    SourceParentKeyColumn: 'CustEmail',
                    IsRequired: true,
                }],
            }],
        };
        // Explicit Entities contains only an unrelated entity, omitting denied write target 'Orders'
        const unrelatedDesc: FlatFileEntityDescriptor = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'Unrelated',
            Fields: [{ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, HasDefault: true, IsPrimaryKey: true }],
        };
        await expect(
            zeroPermOrch.ExecuteImport({
                CompanyIntegrationID: 'CI-RBAC-OMIT',
                Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate\nO1,a@x.com,2026-01-01\n' }],
                MappingSpec: orderOnlySpec,
                Entities: [unrelatedDesc],
                ContextUser: makeTestUser(),
            })
        ).rejects.toThrow(/Access denied/i);

        await zeroPermOrch.PreviewImport({
            CompanyIntegrationID: 'CI-RBAC-ZERO',
            Files: [{ FileName: 'orders.csv', ContentText: 'OrderNum,CustEmail,OrderDate\nO1,a@x.com,2026-01-01\n' }],
            MappingSpec: orderOnlySpec,
            ContextUser: makeTestUser(),
        });
        expect(loadSpyZero).not.toHaveBeenCalled();

        // 4. Composite PK lossless round-trip for trailing/leading/double pipes AND rejection of partial composite key
        const loadedCompositeKeys: Array<Array<{ FieldName: string; Value: unknown }>> = [];
        const savedCompositeIds: string[] = [];
        const pipePairs = [
            { FieldName: 'OrgCode', Value: 'a|' },
            { FieldName: 'ItemCode', Value: '|b||c' },
        ];
        const compProvider2 = {
            Entities: [{
                ID: '33333333-3333-4333-8333-333333333333',
                Name: 'CompositeItems',
                Fields: [
                    { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                    { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                    { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefaultValue: false, IsPrimaryKey: false },
                ],
                PrimaryKeys: [{ Name: 'OrgCode' }, { Name: 'ItemCode' }],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false }),
            }],
            GetEntityObject: async () => ({
                EntityInfo: {
                    Name: 'CompositeItems',
                    Fields: [
                        { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                        { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefaultValue: false, IsPrimaryKey: true },
                        { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefaultValue: false, IsPrimaryKey: false },
                    ],
                    PrimaryKeys: [{ Name: 'OrgCode' }, { Name: 'ItemCode' }],
                },
                Dirty: true,
                GetFieldByName: () => null,
                NewRecord: () => undefined,
                InnerLoad: async (ck: CompositeKey) => {
                    loadedCompositeKeys.push(ck.KeyValuePairs.map(kv => ({ FieldName: kv.FieldName, Value: kv.Value })));
                    return true;
                },
                SetMany: () => undefined,
                Save: async () => true,
                PrimaryKey: { KeyValuePairs: pipePairs } as unknown as CompositeKey,
            } as unknown as BaseEntity),
        } as unknown as IMetadataProvider;
        let existingMapForComp = new Map<string, FlatFileExistingRecordMapEntry>();
        const compOrch2 = new FlatFileImportOrchestrator({
            MetadataProvider: compProvider2,
            RecordMapStore: {
                LoadByEntity: async () => new Map(existingMapForComp),
                Upsert: async entry => {
                    savedCompositeIds.push(entry.EntityRecordID);
                    existingMapForComp.set(entry.ExternalSystemRecordID.toLowerCase(), {
                        EntityRecordID: entry.EntityRecordID,
                        ExternalSystemRecordID: entry.ExternalSystemRecordID,
                    });
                },
            },
            LayoutStore: { LoadLayouts: async () => [], SaveLayout: async () => undefined },
        });
        const compDesc2: FlatFileEntityDescriptor = {
            ID: '33333333-3333-4333-8333-333333333333',
            Name: 'CompositeItems',
            Fields: [
                { Name: 'OrgCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: true },
                { Name: 'ItemCode', Type: 'nvarchar', AllowsNull: false, HasDefault: false, IsPrimaryKey: true },
                { Name: 'Label', Type: 'nvarchar', AllowsNull: true, HasDefault: false, IsPrimaryKey: false },
            ],
        };
        const compSpec2: FlatFileMappingSpec = {
            Version: '1.0',
            LayoutFingerprintHash: 'fp-comp2',
            Name: 'Comp 2',
            RejectOnValidationError: true,
            EntitySlices: [{
                SliceID: 's-comp2',
                SourceFileName: 'comp.csv',
                SourceSheetName: 'comp',
                TargetEntityName: 'CompositeItems',
                ExternalKeyColumns: ['Key'],
                FieldMappings: [
                    { SourceColumn: 'OrgCode', DestinationField: 'OrgCode' },
                    { SourceColumn: 'ItemCode', DestinationField: 'ItemCode' },
                    { SourceColumn: 'Label', DestinationField: 'Label' },
                ],
            }],
        };
        const createPipeRes = await compOrch2.ExecuteImport({
            CompanyIntegrationID: 'CI-COMP2',
            Files: [{ FileName: 'comp.csv', ContentText: 'Key,OrgCode,ItemCode,Label\nk1,a|,|b||c,First\n' }],
            MappingSpec: compSpec2,
            Entities: [compDesc2],
            ContextUser: makeTestUser(),
        });
        expect(createPipeRes.Success).toBe(true);
        expect(savedCompositeIds[0]).toBe('ffck:["a|","|b||c"]');

        const updatePipeRes = await compOrch2.ExecuteImport({
            CompanyIntegrationID: 'CI-COMP2',
            Files: [{ FileName: 'comp.csv', ContentText: 'Key,OrgCode,ItemCode,Label\nk1,a|,|b||c,Updated\n' }],
            MappingSpec: compSpec2,
            Entities: [compDesc2],
            ContextUser: makeTestUser(),
        });
        expect(updatePipeRes.Success).toBe(true);
        expect(loadedCompositeKeys[0]).toEqual(pipePairs);

        // Partial 1-part ID must fail closed instead of binding only 1 PK column to InnerLoad
        existingMapForComp = new Map([['k1', { EntityRecordID: 'PARTIAL_ONLY', ExternalSystemRecordID: 'k1' }]]);
        const partialRes = await compOrch2.ExecuteImport({
            CompanyIntegrationID: 'CI-COMP2',
            Files: [{ FileName: 'comp.csv', ContentText: 'Key,OrgCode,ItemCode,Label\nk1,a|,|b||c,Bad\n' }],
            MappingSpec: compSpec2,
            Entities: [compDesc2],
            ContextUser: makeTestUser(),
        });
        expect(partialRes.Success).toBe(false);
        expect(partialRes.RecordsErrored).toBe(1);
        expect(loadedCompositeKeys).toHaveLength(1);

        // 5. FlatFileEntityMapSync does not steal a sibling active slice's EntityMap via fallback name matching
        const siblingMap = {
            ID: 'EM-SIB-2',
            EntityID: '11111111-1111-4111-8111-111111111111',
            ExternalObjectName: 'data.csv::data::slice-2',
            Status: 'Active',
            SyncEnabled: false,
            Configuration: JSON.stringify({
                ManagedBy: 'FlatFileImportWizard',
                FlatFileSliceID: 'slice-2',
                LayoutID: 'layout-sib',
                LayoutFingerprintHash: 'fp-sib',
            }),
            Save: vi.fn(async () => true),
        };
        const createdSibMaps: Array<{ ExternalObjectName: string; Configuration: string }> = [];
        const sibSyncMd = {
            Entities: [{
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Customers',
                Fields: [{ Name: 'FirstName', Type: 'nvarchar' }],
            }],
            GetEntityObject: async (name: string) => {
                if (name === 'MJ: Company Integration Entity Maps') {
                    const obj = {
                        ID: `EM-NEW-${createdSibMaps.length + 1}`,
                        EntityID: '',
                        CompanyIntegrationID: '',
                        ExternalObjectName: '',
                        ExternalObjectLabel: '',
                        SyncDirection: '',
                        ConflictResolution: '',
                        DeleteBehavior: '',
                        SyncEnabled: false,
                        Priority: 0,
                        Status: '',
                        Configuration: '',
                        Save: async () => {
                            createdSibMaps.push({
                                ExternalObjectName: obj.ExternalObjectName,
                                Configuration: obj.Configuration,
                            });
                            return true;
                        },
                    };
                    return obj;
                }
                return { Save: async () => true };
            },
        } as unknown as IMetadataProvider;
        const sibSyncRv = {
            RunView: async (params: { EntityName: string }) =>
                params.EntityName === 'MJ: Company Integration Entity Maps'
                    ? { Success: true, Results: [siblingMap] }
                    : { Success: true, Results: [] },
        };
        await SyncFlatFileLayoutToEntityMaps(
            'CI-SIB',
            {
                LayoutID: 'layout-sib',
                Name: 'Sibling Sync',
                FingerprintHash: 'fp-sib',
                NormalizedHeaders: ['firstname'],
                UpdatedAt: '2026-01-01T00:00:00Z',
                UsageCount: 1,
                MappingSpec: {
                    Version: '1.0',
                    LayoutFingerprintHash: 'fp-sib',
                    Name: 'Sibling Sync',
                    RejectOnValidationError: true,
                    EntitySlices: [
                        {
                            SliceID: '   ',
                            SourceFileName: 'data.csv',
                            SourceSheetName: 'data',
                            TargetEntityName: 'Customers',
                            ExternalKeyColumns: ['FirstName'],
                            FieldMappings: [{ SourceColumn: 'FirstName', DestinationField: 'FirstName' }],
                        },
                        {
                            SliceID: 'slice-2',
                            SourceFileName: 'data.csv',
                            SourceSheetName: 'data',
                            TargetEntityName: 'Customers',
                            ExternalKeyColumns: ['FirstName'],
                            FieldMappings: [{ SourceColumn: 'FirstName', DestinationField: 'FirstName' }],
                        },
                    ],
                },
            },
            makeTestUser(),
            sibSyncMd,
            sibSyncRv as unknown as Parameters<typeof SyncFlatFileLayoutToEntityMaps>[4]
        );
        // Slice 1 ('slice-1') must create its own map rather than stealing siblingMap ('slice-2')
        expect(createdSibMaps).toHaveLength(1);
        expect(JSON.parse(createdSibMaps[0].Configuration)['FlatFileSliceID']).toBe('slice-1');
        expect(JSON.parse(siblingMap.Configuration)['FlatFileSliceID']).toBe('slice-2');

        // 6. ReleaseLocalResources is invoked even when FinishRun throws
        const releasedRunIds: string[] = [];
        const finishThrowOrch = new FlatFileImportOrchestrator({
            RecordWriter: async () => ({ Success: true, Action: 'Create', MJRecordID: 'MJ-1' }),
            RecordMapStore: createInMemoryHarness().RecordMapStore,
            RunLogger: {
                StartRun: async () => 'RUN-FIN-THROW',
                LogRecordDetail: async () => undefined,
                FinishRun: async () => {
                    throw new Error('finish boom');
                },
                ReleaseLocalResources: id => {
                    releasedRunIds.push(id);
                },
            },
        });
        const finishThrowRes = await finishThrowOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-FIN-THROW',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-ft',
                Name: 'Finish Throw',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(finishThrowRes.Success).toBe(true);
        expect(releasedRunIds).toEqual(['RUN-FIN-THROW']);

        // 7. Malformed BatchRecordWriter Results never throw TypeError or cross-wire unkeyed rows
        const badBatchOrch = new FlatFileImportOrchestrator({
            BatchRecordWriter: async () => ({ Results: undefined } as unknown as { Results: [] }),
            RecordMapStore: createInMemoryHarness().RecordMapStore,
        });
        const badBatchRes = await badBatchOrch.ExecuteImport({
            CompanyIntegrationID: 'CI-BAD-BATCH',
            Files: [{ FileName: 'c.csv', ContentText: 'FirstName,Email\nA,a@x.com\n' }],
            MappingSpec: {
                Version: '1.0',
                LayoutFingerprintHash: 'fp-bb',
                Name: 'Bad Batch',
                RejectOnValidationError: true,
                EntitySlices: [{
                    SliceID: 's1',
                    SourceFileName: 'c.csv',
                    SourceSheetName: 'c',
                    TargetEntityName: 'Customers',
                    ExternalKeyColumns: ['Email'],
                    FieldMappings: [
                        { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                        { SourceColumn: 'Email', DestinationField: 'Email' },
                    ],
                }],
            },
            Entities: createCommerceEntities(),
            ContextUser: makeTestUser(),
        });
        expect(badBatchRes.Success).toBe(false);
        expect(badBatchRes.RecordsErrored).toBe(1);

        // 8. FlatFileIntegrationConnector sheet cache expires after TTL on DiscoverFields
        let fetchCount = 0;
        let ttlBody = 'ID,Name\n1,A\n';
        const ttlConnector = new FlatFileIntegrationConnector(async () => {
            fetchCount++;
            return { ContentText: ttlBody };
        });
        const ttlCi = makeCompanyIntegration(
            JSON.stringify({ flatFileSources: [{ FileName: 'ttl.csv', StoragePath: 'imports/ttl.csv' }] })
        );
        const nowSpy = vi.spyOn(Date, 'now');
        try {
            nowSpy.mockReturnValue(1_000_000);
            const f1 = await ttlConnector.DiscoverFields(ttlCi, 'ttl', makeTestUser());
            expect(f1.map(f => f.Name)).toEqual(['ID', 'Name']);
            expect(fetchCount).toBe(1);

            nowSpy.mockReturnValue(1_010_000); // within 30s TTL -> cached
            await ttlConnector.DiscoverFields(ttlCi, 'ttl', makeTestUser());
            expect(fetchCount).toBe(1);

            ttlBody = 'ID,Name,Tier\n1,A,Gold\n';
            nowSpy.mockReturnValue(1_031_000); // past 30s TTL -> refreshes
            const f2 = await ttlConnector.DiscoverFields(ttlCi, 'ttl', makeTestUser());
            expect(f2.map(f => f.Name)).toEqual(['ID', 'Name', 'Tier']);
            expect(fetchCount).toBe(2);
        } finally {
            nowSpy.mockRestore();
        }
    });
});
