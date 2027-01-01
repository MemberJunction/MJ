import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseEntity, EntityInfo, UserInfo } from '@memberjunction/core';
import type { MJArchiveRunEntity } from '@memberjunction/core-entities';

// ---- Mock state ----

interface MockBaseEntity {
    ID: string;
    EntityInfo: { Name: string; ID: string };
    PrimaryKey: { KeyValuePairs: Array<{ FieldName: string; Value: string }> };
    LatestResult: { Message: string } | null;
    Get: ReturnType<typeof vi.fn>;
    Set: ReturnType<typeof vi.fn>;
    GetAll: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    InnerLoad: ReturnType<typeof vi.fn>;
    StorageMode?: string;
    DefaultMode?: string;
    Entity?: string;
    Mode?: string | null;
    DriverClass?: string | null;
    Status?: MJArchiveRunEntity['Status'];
    CompletedAt?: Date | null;
    ErrorLog?: string | null;
    Name?: string;
    TotalRecords?: number;
    ArchivedRecords?: number;
    FailedRecords?: number;
    SkippedRecords?: number;
    TotalBytesArchived?: number;
    IsActive?: boolean;
    StorageAccountID?: string | null;
}

function createMockEntity(overrides?: Partial<MockBaseEntity>): MockBaseEntity {
    const entity: MockBaseEntity = {
        ID: 'entity-1',
        EntityInfo: { Name: 'Test Entity', ID: 'entity-id-1' },
        PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'entity-1' }] },
        LatestResult: null,
        Get: vi.fn(),
        Set: vi.fn(),
        GetAll: vi.fn().mockReturnValue({}),
        Save: vi.fn().mockResolvedValue(true),
        InnerLoad: vi.fn().mockResolvedValue(true),
        ...overrides,
    };
    return readTypedFieldsThroughGet(entity, ['ID', 'IsActive', 'Status', 'StorageAccountID', 'Entity'], overrides);
}

/**
 * Generated entity getters read through `Get`, so the mock's typed fields do the same: a test that
 * stubs `Get` for a field sees the value through the property as well. An override, or a later
 * assignment, wins over `Get`.
 */
function readTypedFieldsThroughGet(
    entity: MockBaseEntity,
    fields: ReadonlyArray<keyof MockBaseEntity>,
    overrides?: Partial<MockBaseEntity>
): MockBaseEntity {
    for (const field of fields) {
        if (overrides && field in overrides) continue;
        let assigned = false;
        let value = entity[field];
        Object.defineProperty(entity, field, {
            get: () => (assigned ? value : entity.Get(field) ?? value),
            set: (next: MockBaseEntity[typeof field]) => {
                assigned = true;
                value = next;
            },
            configurable: true,
            enumerable: true,
        });
    }
    return entity;
}

// Track what RunView returns for different entity queries
let mockRunViewHandler: (params: { EntityName: string; ExtraFilter?: string }) => {
    Success: boolean;
    Results: MockBaseEntity[];
    ErrorMessage?: string;
};

// Track what Metadata.GetEntityObject returns
let mockGetEntityObjectHandler: (entityName: string) => MockBaseEntity;

interface MockRelationship {
    Type: string;
    RelatedEntityID: string;
    RelatedEntity: string;
    RelatedEntityJoinField: string;
}

interface MockEntityInfo {
    ID: string;
    Name: string;
    TrackRecordChanges: boolean;
    DeleteType: EntityInfo['DeleteType'];
    RelatedEntities: MockRelationship[];
}

let mockEntityByNameHandler: (name: string) => MockEntityInfo | undefined;

function mockEntityInfo(name: string, overrides: Partial<MockEntityInfo> = {}): MockEntityInfo {
    return { ID: `${name}-id`, Name: name, TrackRecordChanges: false, DeleteType: 'Hard', RelatedEntities: [], ...overrides };
}

function oneToMany(parent: MockEntityInfo, childName: string): MockRelationship {
    return { Type: 'One To Many', RelatedEntityID: `${childName}-id`, RelatedEntity: childName, RelatedEntityJoinField: `${parent.Name}ID` };
}

/**
 * Builds a metadata lookup for a cascade: Parent -> Child -> Grandchild, where Parent also
 * has a self reference that must be ignored. By default only the grandchild tracks Record
 * Changes; the overrides replace the child's and grandchild's settings.
 */
function buildTrackedCascade(
    parentName: string,
    childOverrides: Partial<MockEntityInfo> = {},
    grandchildOverrides: Partial<MockEntityInfo> = { TrackRecordChanges: true }
): (name: string) => MockEntityInfo | undefined {
    const parent = mockEntityInfo(parentName);
    const child = mockEntityInfo('Child Entity', childOverrides);
    const grandchild = mockEntityInfo('Grandchild Entity', grandchildOverrides);
    parent.RelatedEntities = [
        { Type: 'One To Many', RelatedEntityID: parent.ID, RelatedEntity: parentName, RelatedEntityJoinField: 'ParentRunID' },
        oneToMany(parent, child.Name),
    ];
    child.RelatedEntities = [oneToMany(child, grandchild.Name)];
    const byName = new Map([parent, child, grandchild].map(e => [e.Name, e]));
    return (name: string) => byName.get(name);
}

const mockResolveArchiveDriver = vi.fn();

// Track ArchiveProcessor.ProcessEntity results
const mockProcessEntity = vi.fn();

// Track ArchiveStorageManager.Initialize
const mockStorageInitialize = vi.fn().mockResolvedValue(undefined);
const mockStorageDriver = { PutObject: vi.fn(), GetObject: vi.fn() };

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Encrypt: vi.fn().mockImplementation(async (val: string) => `$ENC$k1$iv$${val}`),
            Decrypt: vi.fn().mockImplementation(async (val: string) => val.replace(/^\$ENC\$[^$]+\$[^$]+\$/, '')),
            IsEncrypted: vi.fn().mockImplementation((val: string) => typeof val === 'string' && val.startsWith('$ENC$')),
            GetKeyMarker: vi.fn().mockReturnValue('$ENC$'),
        },
    },
}));

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: (() => {
        class MockMetadata {
            GetEntityObject = vi.fn().mockImplementation((entityName: string) =>
                Promise.resolve(mockGetEntityObjectHandler(entityName))
            );
            // Multi-provider migration: ArchiveEngine uses this.ProviderToUse, which falls back
            // to Metadata.Provider. Mirror the helper instance shape on the static Provider so
            // GetEntityObject calls find the same handler.
            static Provider: {
                GetEntityObject: (entityName: string) => Promise<unknown>;
                EntityByName: (name: string) => unknown;
            };
        }
        MockMetadata.Provider = {
            GetEntityObject: (entityName: string) =>
                Promise.resolve(mockGetEntityObjectHandler(entityName)),
            EntityByName: (name: string) => mockEntityByNameHandler(name),
        };
        return MockMetadata;
    })(),
    RunView: class MockRunView {
        RunView = vi.fn().mockImplementation((params: { EntityName: string; ExtraFilter?: string }) =>
            Promise.resolve(mockRunViewHandler(params))
        );
    },
    CompositeKey: class MockCompositeKey {
        KeyValuePairs: Array<{ FieldName: string; Value: string }>;
        constructor(pairs: Array<{ FieldName: string; Value: string }>) {
            this.KeyValuePairs = pairs ?? [];
        }
        static FromKeyValuePair(fieldName: string, value: string) {
            return new MockCompositeKey([{ FieldName: fieldName, Value: value }]);
        }
        static FromID(value: string) {
            return new MockCompositeKey([{ FieldName: 'ID', Value: value }]);
        }
    },
}));

vi.mock('@memberjunction/global', () => {
    // Minimal BaseSingleton mock for ArchiveEngine
    class MockBaseSingleton {
        private static _instances = new Map<string, unknown>();
        protected constructor() {}
        protected static getInstance<T>(): T {
            const className = this.name;
            if (!MockBaseSingleton._instances.has(className)) {
                MockBaseSingleton._instances.set(className, new (this as unknown as new () => T)());
            }
            return MockBaseSingleton._instances.get(className) as T;
        }
        public static _resetForTest(): void {
            MockBaseSingleton._instances.clear();
        }
    }

    return {
        BaseSingleton: MockBaseSingleton,
        MJGlobal: { Instance: { ClassFactory: { CreateInstance: vi.fn() } } },
        RegisterClass: () => (_target: unknown) => {},
    };
});

interface MockCounts {
    Archived: number;
    Failed: number;
    Skipped: number;
    Bytes: number;
}

/**
 * Honors the processor's contract: the counts it returns are also added to the run totals
 * passed as the sixth argument. A mock that throws adds nothing unless it adds partial counts
 * to that argument itself.
 */
vi.mock('../ArchiveProcessor', () => ({
    ArchiveProcessor: class MockArchiveProcessor {
        ProcessEntity = async (...args: unknown[]): Promise<MockCounts> => {
            const result = (await mockProcessEntity(...args)) as MockCounts;
            const runTotals = args[5] as MockCounts | undefined;
            if (runTotals && result) {
                runTotals.Archived += result.Archived;
                runTotals.Failed += result.Failed;
                runTotals.Skipped += result.Skipped;
                runTotals.Bytes += result.Bytes;
            }
            return result;
        };
    },
}));

vi.mock('../ArchiveStorageManager', () => ({
    ArchiveStorageManager: class MockArchiveStorageManager {
        Initialize = mockStorageInitialize;
        Driver = mockStorageDriver;
    },
}));

vi.mock('../ArchiveRecovery', () => ({
    ArchiveRecovery: class MockArchiveRecovery {},
}));

vi.mock('../ArchiveDriverResolver', () => ({
    ResolveArchiveDriver: (...args: unknown[]) => mockResolveArchiveDriver(...args),
}));

// ---- Run fixtures ----

/**
 * Sets up one active configuration (Purge by default) with one entity configuration and
 * returns the run and entity-configuration mocks.
 */
function setupPurgeRun(
    configEntityOverrides: Partial<MockBaseEntity> = {},
    configOverrides: Partial<MockBaseEntity> = {}
): { archiveRunRecord: MockBaseEntity; configEntityRecord: MockBaseEntity } {
    const configRecord = createMockEntity({
        ID: 'config-1',
        Name: 'Purge Config',
        StorageMode: 'Purge',
        DefaultMode: 'StripFields',
        ...configOverrides,
    });
    configRecord.InnerLoad.mockResolvedValue(true);
    configRecord.Get.mockImplementation((field: string) => {
        if (field === 'IsActive') return true;
        if (field === 'Status') return 'Idle';
        if (field === 'Name') return 'Purge Config';
        if (field === 'StorageAccountID') return 'storage-account-1';
        return null;
    });

    const archiveRunRecord = createMockEntity({ ID: 'run-1' });
    const configEntityRecord = createMockEntity({
        ID: 'ce-1',
        Entity: 'MJ: AI Prompt Runs',
        Mode: null,
        DriverClass: null,
        ...configEntityOverrides,
    });

    mockGetEntityObjectHandler = (entityName: string) => {
        if (entityName === 'MJ: Archive Configurations') return configRecord;
        if (entityName === 'MJ: Archive Runs') return archiveRunRecord;
        return createMockEntity();
    };
    mockRunViewHandler = (params) => params.EntityName === 'MJ: Archive Configuration Entities'
        ? { Success: true, Results: [configEntityRecord] }
        : { Success: true, Results: [] };

    return { archiveRunRecord, configEntityRecord };
}

function expectRefusedBeforeRun(archiveRunRecord: MockBaseEntity): void {
    expect(archiveRunRecord.Save).not.toHaveBeenCalled();
    expect(mockStorageInitialize).not.toHaveBeenCalled();
    expect(mockProcessEntity).not.toHaveBeenCalled();
}

// ---- Tests ----

describe('ArchiveEngine', () => {
    let ArchiveEngine: typeof import('../ArchiveEngine').ArchiveEngine;
    const contextUser = { ID: 'user-1' } as unknown as UserInfo;

    beforeEach(async () => {
        vi.clearAllMocks();

        // Reset singleton for test isolation
        const globalMock = await import('@memberjunction/global');
        (globalMock.BaseSingleton as unknown as { _resetForTest: () => void })._resetForTest();

        // Default handlers
        mockRunViewHandler = () => ({
            Success: true,
            Results: [],
        });

        mockGetEntityObjectHandler = () => createMockEntity();
        mockEntityByNameHandler = (name: string) => mockEntityInfo(name);
        mockResolveArchiveDriver.mockReturnValue({ SupportsPurge: true });

        // clearAllMocks keeps implementations, so a test's rejection would leak into the next
        // test; reset these two to their defaults.
        mockStorageInitialize.mockReset().mockResolvedValue(undefined);
        mockProcessEntity.mockReset().mockResolvedValue({
            Archived: 0,
            Failed: 0,
            Skipped: 0,
            Bytes: 0,
        });

        const mod = await import('../ArchiveEngine');
        ArchiveEngine = mod.ArchiveEngine;
    });

    describe('Singleton', () => {
        it('should return the same instance on repeated access', () => {
            const instance1 = ArchiveEngine.Instance;
            const instance2 = ArchiveEngine.Instance;
            expect(instance1).toBe(instance2);
        });

        it('should be an instance of ArchiveEngine', () => {
            expect(ArchiveEngine.Instance).toBeInstanceOf(ArchiveEngine);
        });
    });

    describe('RunArchive', () => {
        it('should load config, create run, process entities, and finalize with totals', async () => {
            // Setup: config loads successfully
            const configRecord = createMockEntity({ ID: 'config-1', StorageMode: 'Store' });
            configRecord.InnerLoad.mockResolvedValue(true);
            configRecord.Get.mockImplementation((field: string) => {
                if (field === 'ID') return 'config-1';
                if (field === 'IsActive') return true;
                if (field === 'Status') return 'Idle';
                if (field === 'Name') return 'Test Config';
                if (field === 'StorageAccountID') return 'storage-account-1';
                if (field === 'RootPath') return 'archives';
                if (field === 'DefaultBatchSize') return 100;
                if (field === 'DefaultMode') return 'StripFields';
                return null;
            });

            const archiveRunRecord = createMockEntity({ ID: 'run-1' });
            archiveRunRecord.Get.mockImplementation((field: string) => {
                if (field === 'ID') return 'run-1';
                return null;
            });

            const configEntityRecord = createMockEntity({ ID: 'config-entity-1' });
            configEntityRecord.Get.mockImplementation((field: string) => {
                if (field === 'EntityName') return 'Test Entity';
                return null;
            });

            mockGetEntityObjectHandler = (entityName: string) => {
                if (entityName === 'MJ: Archive Configurations') return configRecord;
                if (entityName === 'MJ: Archive Runs') return archiveRunRecord;
                return createMockEntity();
            };

            mockRunViewHandler = (params) => {
                if (params.EntityName === 'MJ: Archive Configuration Entities') {
                    return {
                        Success: true,
                        Results: [configEntityRecord],
                    };
                }
                return { Success: true, Results: [] };
            };

            mockProcessEntity.mockResolvedValue({
                Archived: 10,
                Failed: 1,
                Skipped: 3,
                Bytes: 5000,
            });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.ArchiveRunId).toBe('run-1');
            expect(result.ArchivedRecords).toBe(10);
            expect(result.FailedRecords).toBe(1);
            expect(result.SkippedRecords).toBe(3);
            expect(result.TotalRecords).toBe(14);
            expect(result.TotalBytesArchived).toBe(5000);
            // Has failures, so Success should be false
            expect(result.Success).toBe(false);

            // Verify run was finalized
            expect(archiveRunRecord.Set).toHaveBeenCalledWith('Status', 'PartialSuccess');
            expect(archiveRunRecord.Set).toHaveBeenCalledWith('ArchivedRecords', 10);
            expect(archiveRunRecord.Set).toHaveBeenCalledWith('FailedRecords', 1);
            expect(archiveRunRecord.Save).toHaveBeenCalled();
            expect(archiveRunRecord.StorageMode).toBe('Store');
            expect(mockStorageInitialize).toHaveBeenCalledOnce();
        });

        it('should return success true when all records archive without failures', async () => {
            const configRecord = createMockEntity({ ID: 'config-1' });
            configRecord.InnerLoad.mockResolvedValue(true);
            configRecord.Get.mockImplementation((field: string) => {
                if (field === 'IsActive') return true;
                if (field === 'Status') return 'Idle';
                if (field === 'Name') return 'Test Config';
                if (field === 'StorageAccountID') return 'storage-account-1';
                return null;
            });

            const archiveRunRecord = createMockEntity({ ID: 'run-1' });
            const configEntityRecord = createMockEntity({ ID: 'config-entity-1' });
            configEntityRecord.Get.mockReturnValue('Test Entity');

            mockGetEntityObjectHandler = (entityName: string) => {
                if (entityName === 'MJ: Archive Configurations') return configRecord;
                if (entityName === 'MJ: Archive Runs') return archiveRunRecord;
                return createMockEntity();
            };

            mockRunViewHandler = (params) => {
                if (params.EntityName === 'MJ: Archive Configuration Entities') {
                    return { Success: true, Results: [configEntityRecord] };
                }
                return { Success: true, Results: [] };
            };

            mockProcessEntity.mockResolvedValue({
                Archived: 5,
                Failed: 0,
                Skipped: 2,
                Bytes: 2500,
            });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(true);
            expect(result.ArchivedRecords).toBe(5);
            expect(result.FailedRecords).toBe(0);

            // Verify run was finalized as Complete (not PartialSuccess)
            expect(archiveRunRecord.Set).toHaveBeenCalledWith('Status', 'Complete');
        });

        it('should process multiple entities and aggregate totals', async () => {
            const configRecord = createMockEntity({ ID: 'config-1' });
            configRecord.InnerLoad.mockResolvedValue(true);
            configRecord.Get.mockImplementation((field: string) => {
                if (field === 'IsActive') return true;
                if (field === 'Status') return 'Idle';
                if (field === 'Name') return 'Test Config';
                if (field === 'StorageAccountID') return 'storage-account-1';
                return null;
            });

            const archiveRunRecord = createMockEntity({ ID: 'run-1' });

            const entity1 = createMockEntity({ ID: 'ce-1' });
            entity1.Get.mockReturnValue('Entity One');
            const entity2 = createMockEntity({ ID: 'ce-2' });
            entity2.Get.mockReturnValue('Entity Two');

            mockGetEntityObjectHandler = (entityName: string) => {
                if (entityName === 'MJ: Archive Configurations') return configRecord;
                if (entityName === 'MJ: Archive Runs') return archiveRunRecord;
                return createMockEntity();
            };

            mockRunViewHandler = (params) => {
                if (params.EntityName === 'MJ: Archive Configuration Entities') {
                    return { Success: true, Results: [entity1, entity2] };
                }
                return { Success: true, Results: [] };
            };

            let processCallCount = 0;
            mockProcessEntity.mockImplementation(() => {
                processCallCount++;
                if (processCallCount === 1) {
                    return Promise.resolve({ Archived: 5, Failed: 0, Skipped: 1, Bytes: 1000 });
                }
                return Promise.resolve({ Archived: 3, Failed: 2, Skipped: 0, Bytes: 800 });
            });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.ArchivedRecords).toBe(8);
            expect(result.FailedRecords).toBe(2);
            expect(result.SkippedRecords).toBe(1);
            expect(result.TotalBytesArchived).toBe(1800);
            expect(result.TotalRecords).toBe(11);
            expect(mockProcessEntity).toHaveBeenCalledTimes(2);
        });
    });

    describe('Error handling', () => {
        it('should return failure when configuration is not found', async () => {
            const configRecord = createMockEntity({ ID: 'config-1' });
            configRecord.InnerLoad.mockResolvedValue(false);

            mockGetEntityObjectHandler = () => configRecord;

            const result = await ArchiveEngine.Instance.RunArchive('nonexistent-id', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('not found');
            expect(result.TotalRecords).toBe(0);
            expect(result.ArchivedRecords).toBe(0);
        });

        it('should return failure when no entity configurations are found', async () => {
            const configRecord = createMockEntity({ ID: 'config-1' });
            configRecord.InnerLoad.mockResolvedValue(true);
            configRecord.Get.mockImplementation((field: string) => {
                if (field === 'IsActive') return true;
                if (field === 'Status') return 'Idle';
                if (field === 'Name') return 'Test Config';
                return null;
            });

            mockGetEntityObjectHandler = (entityName: string) => {
                if (entityName === 'MJ: Archive Configurations') return configRecord;
                return createMockEntity();
            };

            mockRunViewHandler = (params) => {
                if (params.EntityName === 'MJ: Archive Configuration Entities') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            };

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('No entity configurations');
            expect(result.TotalRecords).toBe(0);
        });

        it('should return failure when configuration has no StorageAccountID', async () => {
            const configRecord = createMockEntity({ ID: 'config-1' });
            configRecord.InnerLoad.mockResolvedValue(true);
            // StorageAccountID returns null/falsy but config is active
            configRecord.Get.mockImplementation((field: string) => {
                if (field === 'IsActive') return true;
                if (field === 'Status') return 'Idle';
                if (field === 'Name') return 'Test Config';
                return null;
            });

            const archiveRunRecord = createMockEntity({ ID: 'run-1' });
            const configEntityRecord = createMockEntity({ ID: 'ce-1' });

            mockGetEntityObjectHandler = (entityName: string) => {
                if (entityName === 'MJ: Archive Configurations') return configRecord;
                if (entityName === 'MJ: Archive Runs') return archiveRunRecord;
                return createMockEntity();
            };

            mockRunViewHandler = (params) => {
                if (params.EntityName === 'MJ: Archive Configuration Entities') {
                    return { Success: true, Results: [configEntityRecord] };
                }
                return { Success: true, Results: [] };
            };

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('StorageAccountID');
        });

        describe('Run finalization on a thrown error', () => {
            type RunSnapshot = Pick<MockBaseEntity,
                'Status' | 'CompletedAt' | 'ErrorLog' | 'ArchivedRecords' | 'FailedRecords' | 'SkippedRecords' | 'TotalRecords' | 'TotalBytesArchived'>;

            /** Records the run's fields at the moment of each Save call. */
            function captureSaves(archiveRunRecord: MockBaseEntity): RunSnapshot[] {
                const snapshots: RunSnapshot[] = [];
                archiveRunRecord.Save.mockImplementation(() => {
                    const { Status, CompletedAt, ErrorLog, ArchivedRecords, FailedRecords, SkippedRecords, TotalRecords, TotalBytesArchived } = archiveRunRecord;
                    snapshots.push({ Status, CompletedAt, ErrorLog, ArchivedRecords, FailedRecords, SkippedRecords, TotalRecords, TotalBytesArchived });
                    return Promise.resolve(true);
                });
                return snapshots;
            }

            function expectRunFailed(snapshots: RunSnapshot[], message: string): RunSnapshot {
                expect(snapshots).toHaveLength(2);
                const failed = snapshots[1];
                expect(failed.Status).toBe('Failed');
                expect(failed.CompletedAt).toBeInstanceOf(Date);
                expect(failed.ErrorLog).toContain(message);
                return failed;
            }

            it('should mark the run Failed when entity processing throws', async () => {
                const { archiveRunRecord } = setupPurgeRun({}, { StorageMode: 'Store' });
                const snapshots = captureSaves(archiveRunRecord);
                mockProcessEntity.mockRejectedValue(new Error('Invalid FieldConfiguration JSON'));

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Invalid FieldConfiguration JSON');
                expect(result.ArchiveRunId).toBe('run-1');
                expect(result.StorageMode).toBe('Store');
                expectRunFailed(snapshots, 'Invalid FieldConfiguration JSON');
            });

            it('should mark the run Failed when storage initialization throws', async () => {
                const { archiveRunRecord } = setupPurgeRun({}, { StorageMode: 'Store' });
                const snapshots = captureSaves(archiveRunRecord);
                mockStorageInitialize.mockRejectedValue(new Error('Storage account not found'));

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Storage account not found');
                expect(result.ArchiveRunId).toBe('run-1');
                expect(mockProcessEntity).not.toHaveBeenCalled();
                expectRunFailed(snapshots, 'Storage account not found');
            });

            it('should keep the counts of entities processed before the error on the Failed run', async () => {
                const { archiveRunRecord, configEntityRecord } = setupPurgeRun();
                const secondEntity = createMockEntity({ ID: 'ce-2', Entity: 'MJ: Second Entity', Mode: null, DriverClass: null });
                mockRunViewHandler = (params) => params.EntityName === 'MJ: Archive Configuration Entities'
                    ? { Success: true, Results: [configEntityRecord, secondEntity] }
                    : { Success: true, Results: [] };
                const snapshots = captureSaves(archiveRunRecord);
                mockProcessEntity
                    .mockResolvedValueOnce({ Archived: 7, Failed: 1, Skipped: 2, Bytes: 512 })
                    .mockRejectedValueOnce(new Error('Second entity failed'));

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.ErrorMessage).toBe('Second entity failed');
                expect(result.ArchivedRecords).toBe(7);
                expect(result.FailedRecords).toBe(1);
                expect(result.SkippedRecords).toBe(2);
                expect(result.TotalRecords).toBe(10);
                expect(result.TotalBytesArchived).toBe(512);
                const failed = expectRunFailed(snapshots, 'Second entity failed');
                expect(failed.ArchivedRecords).toBe(7);
                expect(failed.FailedRecords).toBe(1);
                expect(failed.SkippedRecords).toBe(2);
                expect(failed.TotalRecords).toBe(10);
                expect(failed.TotalBytesArchived).toBe(512);
            });

            it('should keep the counts an entity reached before it threw on the Failed run', async () => {
                const { archiveRunRecord } = setupPurgeRun();
                const snapshots = captureSaves(archiveRunRecord);
                mockProcessEntity.mockImplementationOnce((...args: unknown[]) => {
                    // Two pages were purged before the third page failed to load.
                    const runTotals = args[5] as MockCounts | undefined;
                    if (runTotals) {
                        runTotals.Archived += 200;
                    }
                    return Promise.reject(new Error('Failed to load records for entity "MJ: AI Prompt Runs": timeout'));
                });

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.ErrorMessage).toContain('timeout');
                expect(result.ArchivedRecords).toBe(200);
                const failed = expectRunFailed(snapshots, 'timeout');
                expect(failed.ArchivedRecords).toBe(200);
                expect(failed.TotalRecords).toBe(200);
            });

            it('should return the original error when the Failed status cannot be saved', async () => {
                const { archiveRunRecord } = setupPurgeRun({}, { StorageMode: 'Store' });
                archiveRunRecord.Save.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
                mockProcessEntity.mockRejectedValue(new Error('Driver exploded'));

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.ErrorMessage).toBe('Driver exploded');
                expect(result.ArchiveRunId).toBe('run-1');
                expect(archiveRunRecord.Save).toHaveBeenCalledTimes(2);
            });

            it('should return the original error when saving the Failed status throws', async () => {
                const { archiveRunRecord } = setupPurgeRun({}, { StorageMode: 'Store' });
                archiveRunRecord.Save.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('db down'));
                mockProcessEntity.mockRejectedValue(new Error('Driver exploded'));

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toBe('Driver exploded');
                expect(result.ArchiveRunId).toBe('run-1');
                expect(archiveRunRecord.Save).toHaveBeenCalledTimes(2);
            });

            it('should not mark any run Failed when the run row cannot be created', async () => {
                const { archiveRunRecord } = setupPurgeRun({}, { StorageMode: 'Store' });
                archiveRunRecord.Save.mockResolvedValueOnce(false);

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Failed to create ArchiveRun record');
                expect(result.ArchiveRunId).toBe('');
                expect(result.StorageMode).toBe('Store');
                expect(archiveRunRecord.Save).toHaveBeenCalledOnce();
                expect(mockProcessEntity).not.toHaveBeenCalled();
            });
        });
    });

    describe('StorageMode Purge', () => {
        it('should run without a storage account and pass no storage manager to the processor', async () => {
            const { archiveRunRecord } = setupPurgeRun();
            mockProcessEntity.mockResolvedValue({ Archived: 4, Failed: 0, Skipped: 0, Bytes: 0 });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(true);
            expect(result.ArchivedRecords).toBe(4);
            expect(mockStorageInitialize).not.toHaveBeenCalled();
            expect(mockProcessEntity.mock.calls[0][3]).toBeNull();
            expect(archiveRunRecord.StorageMode).toBe('Purge');
            expect(result.StorageMode).toBe('Purge');
        });

        it('should refuse an entity in ArchiveOnly mode', async () => {
            setupPurgeRun({ Mode: 'ArchiveOnly' });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('ArchiveOnly');
            expect(result.StorageMode).toBe('Purge');
            expect(mockProcessEntity).not.toHaveBeenCalled();
        });

        it('should refuse an entity that inherits ArchiveOnly from the configuration', async () => {
            setupPurgeRun({ Mode: null }, { DefaultMode: 'ArchiveOnly' });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('ArchiveOnly');
        });

        it('should refuse an entity that tracks Record Changes', async () => {
            setupPurgeRun();
            mockEntityByNameHandler = (name: string) => mockEntityInfo(name, { TrackRecordChanges: true });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('tracks Record Changes');
            expect(mockProcessEntity).not.toHaveBeenCalled();
        });

        it('should refuse an entity that is missing from metadata', async () => {
            setupPurgeRun();
            mockEntityByNameHandler = () => undefined;

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('not found in metadata');
        });

        it('should refuse an entity whose driver does not support purge', async () => {
            setupPurgeRun({ DriverClass: 'CustomDriver' });
            mockResolveArchiveDriver.mockReturnValue({ SupportsPurge: false });

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('does not support StorageMode Purge');
            expect(mockResolveArchiveDriver).toHaveBeenCalledWith('CustomDriver');
        });

        it('should refuse an entity whose DriverClass is not registered', async () => {
            const { archiveRunRecord } = setupPurgeRun({ DriverClass: 'MissingDriver' });
            mockResolveArchiveDriver.mockReturnValue(null);

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('Archive driver "MissingDriver" for entity "MJ: AI Prompt Runs" is not registered');
            expectRefusedBeforeRun(archiveRunRecord);
        });

        it('should refuse the whole run when any one entity is blocked', async () => {
            const { archiveRunRecord, configEntityRecord } = setupPurgeRun();
            const blockedEntity = createMockEntity({ ID: 'ce-2', Entity: 'MJ: Blocked Entity', Mode: 'ArchiveOnly', DriverClass: null });
            mockRunViewHandler = (params) => params.EntityName === 'MJ: Archive Configuration Entities'
                ? { Success: true, Results: [configEntityRecord, blockedEntity] }
                : { Success: true, Results: [] };

            const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('"MJ: Blocked Entity" uses ArchiveOnly');
            expectRefusedBeforeRun(archiveRunRecord);
        });

        describe('HardDelete cascade', () => {
            it('should refuse when a level-2 dependent entity tracks Record Changes', async () => {
                const { archiveRunRecord } = setupPurgeRun({ Mode: 'HardDelete' });
                mockEntityByNameHandler = buildTrackedCascade('MJ: AI Prompt Runs');

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Entity "MJ: AI Prompt Runs" cannot be purged with HardDelete');
                expect(result.ErrorMessage).toContain('dependent entity "Grandchild Entity" tracks Record Changes');
                expectRefusedBeforeRun(archiveRunRecord);
            });

            it('should refuse when a dependent entity is missing from metadata', async () => {
                const { archiveRunRecord } = setupPurgeRun({ Mode: 'HardDelete' });
                const parent = mockEntityInfo('MJ: AI Prompt Runs');
                parent.RelatedEntities = [oneToMany(parent, 'Unknown Child')];
                mockEntityByNameHandler = (name: string) => (name === parent.Name ? parent : undefined);

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('dependent entity "Unknown Child" was not found in metadata');
                expectRefusedBeforeRun(archiveRunRecord);
            });

            it('should refuse an entity that uses soft delete', async () => {
                const { archiveRunRecord } = setupPurgeRun({ Mode: 'HardDelete' });
                mockEntityByNameHandler = (name: string) => mockEntityInfo(name, { DeleteType: 'Soft' });

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Entity "MJ: AI Prompt Runs" uses soft delete, so HardDelete would keep its rows');
                expectRefusedBeforeRun(archiveRunRecord);
            });

            it('should refuse when a level-1 dependent entity uses soft delete', async () => {
                const { archiveRunRecord } = setupPurgeRun({ Mode: 'HardDelete' });
                mockEntityByNameHandler = buildTrackedCascade('MJ: AI Prompt Runs', { DeleteType: 'Soft' }, {});

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(false);
                expect(result.ErrorMessage).toContain('Entity "MJ: AI Prompt Runs" cannot be purged with HardDelete');
                expect(result.ErrorMessage).toContain('dependent entity "Child Entity" uses soft delete');
                expectRefusedBeforeRun(archiveRunRecord);
            });

            it('should allow a soft-delete entity in StripFields mode', async () => {
                setupPurgeRun({ Mode: 'StripFields' });
                mockEntityByNameHandler = (name: string) => mockEntityInfo(name, { DeleteType: 'Soft' });

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(true);
                expect(mockProcessEntity).toHaveBeenCalledOnce();
            });

            it('should allow a soft-delete dependent when StorageMode is Store', async () => {
                setupPurgeRun({ Mode: 'HardDelete' }, { StorageMode: 'Store' });
                mockEntityByNameHandler = buildTrackedCascade('MJ: AI Prompt Runs', { DeleteType: 'Soft' }, {});

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(mockProcessEntity).toHaveBeenCalledOnce();
                expect(result.ErrorMessage).toBeUndefined();
            });

            it('should allow the same cascade in StripFields mode', async () => {
                setupPurgeRun({ Mode: 'StripFields' });
                mockEntityByNameHandler = buildTrackedCascade('MJ: AI Prompt Runs');

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(result.Success).toBe(true);
                expect(mockProcessEntity).toHaveBeenCalledOnce();
            });

            it('should allow the same cascade when StorageMode is Store', async () => {
                setupPurgeRun({ Mode: 'HardDelete' }, { StorageMode: 'Store' });
                mockEntityByNameHandler = buildTrackedCascade('MJ: AI Prompt Runs');

                const result = await ArchiveEngine.Instance.RunArchive('config-1', contextUser);

                expect(mockProcessEntity).toHaveBeenCalledOnce();
                expect(mockStorageInitialize).toHaveBeenCalledOnce();
                expect(result.ErrorMessage).toBeUndefined();
            });
        });
    });
});
