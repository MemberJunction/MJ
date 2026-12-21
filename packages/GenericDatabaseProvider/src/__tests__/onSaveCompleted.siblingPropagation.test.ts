import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    DeleteSQLResult,
    EntityInfo,
    EntitySaveOptions,
    PostCommitTask,
    RecordChangeSource,
    SaveContext,
    SaveSQLResult,
    SerializeCloneChangeContext,
    SerializeSyncChangeContext,
    UserInfo,
    type CloneContext,
    type PostCommitToken,
    type SyncContext,
} from '@memberjunction/core';
import { GeoCodeSyncService, type GeocodeResult } from '@memberjunction/geo-core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import type { SaveCallBinding, SaveCoercedValue, SaveSQLFragment } from '../saveTypes.js';

interface RecordedPropagationCall {
    ParentInfo: EntityInfo;
    ChangeData: { changesJSON: string; changesDescription: string };
    PkValue: string;
    UserId: string;
    ActiveChildEntityName: string | undefined;
    ExtraExecOptions: Record<string, unknown> | undefined;
    Source: RecordChangeSource;
    ChangeContext: string | null;
    IntegrationID: string | null;
}

interface RecordedAfterCommitTask {
    Task: PostCommitTask;
    Description: string;
}

interface TestEntityFieldStub {
    Name: string;
    Value: unknown;
    ResetOldValue: ReturnType<typeof vi.fn>;
}

/**
 * Concrete test subclass exercising the real GenericDatabaseProvider.OnSaveCompleted
 * and DatabaseProviderBase.OnSaveCompleted inheritance chain while capturing
 * sibling propagation calls and post-commit tasks.
 */
class TestSaveCompletedProvider extends GenericDatabaseProvider {
    private static readonly UUID_PATTERN = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i; // PostgreSQL UUID defaults
    private static readonly DEFAULT_PATTERN = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i; // PostgreSQL timestamp defaults

    public PropagationCalls: RecordedPropagationCall[] = [];
    public AfterCommitTasks: RecordedAfterCommitTask[] = [];
    public AmbientTransactionActive = false;
    public PropagationHook: (() => Promise<void>) | null = null;

    private physicalOpen = false;

    protected get UUIDFunctionPattern(): RegExp {
        return TestSaveCompletedProvider.UUID_PATTERN;
    }

    protected get DBDefaultFunctionPattern(): RegExp {
        return TestSaveCompletedProvider.DEFAULT_PATTERN;
    }

    public QuoteIdentifier(name: string): string {
        return `"${name}"`;
    }

    public QuoteSchemaAndView(schema: string, obj: string): string {
        return `"${schema}"."${obj}"`;
    }

    protected BuildChildDiscoverySQL(): string {
        return '';
    }

    protected BuildHardLinkDependencySQL(): string {
        return '';
    }

    protected BuildSoftLinkDependencySQL(): string {
        return '';
    }

    protected async GenerateSaveSQL(): Promise<SaveSQLResult> {
        return { fullSQL: '' };
    }

    protected GenerateDeleteSQL(): DeleteSQLResult {
        return { fullSQL: '' };
    }

    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null {
        return null;
    }

    protected BuildSiblingRecordChangeSQL(): string {
        return '';
    }

    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `LIMIT ${maxRows} OFFSET ${startRow}`;
    }

    protected CoerceSaveFieldValue(): SaveCoercedValue {
        throw new Error('Not supported in TestSaveCompletedProvider');
    }

    protected RenderSaveCallBinding(): SaveCallBinding {
        throw new Error('Not supported in TestSaveCompletedProvider');
    }

    protected WrapSaveCallForResult(): SaveSQLFragment {
        throw new Error('Not supported in TestSaveCompletedProvider');
    }

    protected ProjectSaveCallToDatestamps(): SaveSQLFragment {
        throw new Error('Not supported in TestSaveCompletedProvider');
    }

    protected WrapSaveCallWithRecordChange(): SaveSQLFragment {
        throw new Error('Not supported in TestSaveCompletedProvider');
    }

    protected override get HasPhysicalTransaction(): boolean {
        return this.physicalOpen;
    }

    protected override async BeginPhysicalTransaction(): Promise<void> {
        this.physicalOpen = true;
    }

    protected override async CommitPhysicalTransaction(): Promise<void> {
        this.physicalOpen = false;
    }

    protected override async RollbackPhysicalTransaction(): Promise<void> {
        this.physicalOpen = false;
    }

    public override async ExecuteSQL<T>(): Promise<Array<T>> {
        return [];
    }

    protected override IsCallerInAmbientTransaction(): boolean {
        return this.AmbientTransactionActive;
    }

    public override RunAfterCommit(task: PostCommitTask, description: string = 'post-commit task', _token?: PostCommitToken): void {
        this.AfterCommitTasks.push({ Task: task, Description: description });
    }

    protected override async PropagateRecordChangesToSiblings(
        parentInfo: EntityInfo,
        changeData: { changesJSON: string; changesDescription: string },
        pkValue: string,
        userId: string,
        activeChildEntityName: string | undefined,
        extraExecOptions?: Record<string, unknown>,
        source: RecordChangeSource = 'Internal',
        changeContext: string | null = null,
        integrationID: string | null = null,
    ): Promise<void> {
        this.PropagationCalls.push({
            ParentInfo: parentInfo,
            ChangeData: changeData,
            PkValue: pkValue,
            UserId: userId,
            ActiveChildEntityName: activeChildEntityName,
            ExtraExecOptions: extraExecOptions,
            Source: source,
            ChangeContext: changeContext,
            IntegrationID: integrationID,
        });
        if (this.PropagationHook) {
            await this.PropagationHook();
        }
    }

    public async CallOnSaveCompleted(
        entity: BaseEntity,
        saveSQLResult: SaveSQLResult,
        user: UserInfo,
        options: EntitySaveOptions,
        context: SaveContext,
    ): Promise<Record<string, unknown> | null> {
        return this.OnSaveCompleted(entity, saveSQLResult, user, options, context);
    }
}

function createEntityStub(config?: {
    name?: string;
    allowMultipleSubtypes?: boolean;
    trackRecordChanges?: boolean;
    pkValue?: string;
    cloneContext?: CloneContext | null;
    syncContext?: SyncContext | null;
}): { Entity: BaseEntity; Fields: TestEntityFieldStub[]; LatField: TestEntityFieldStub; LngField: TestEntityFieldStub } {
    const info = new EntityInfo();
    info.Name = config?.name ?? 'Parties';
    info.AllowMultipleSubtypes = config?.allowMultipleSubtypes ?? true;
    info.TrackRecordChanges = config?.trackRecordChanges ?? true;

    const pk = new CompositeKey([{ FieldName: 'ID', Value: config?.pkValue ?? '11111111-2222-3333-4444-555555555555' }]);
    const latField: TestEntityFieldStub = { Name: '__mj_Latitude', Value: null, ResetOldValue: vi.fn() };
    const lngField: TestEntityFieldStub = { Name: '__mj_Longitude', Value: null, ResetOldValue: vi.fn() };
    const fields = [latField, lngField];

    const entity = {
        EntityInfo: info,
        PrimaryKey: pk,
        Fields: fields,
        CloneContext: config?.cloneContext ?? null,
        SyncContext: config?.syncContext ?? null,
    } as BaseEntity;

    return { Entity: entity, Fields: fields, LatField: latField, LngField: lngField };
}

function createOverlappingSaveSQLResult(): SaveSQLResult {
    return {
        fullSQL: 'UPDATE Parties SET Name = @Name',
        extraData: {
            overlappingChangeData: {
                changesJSON: '{"Name":{"Old":"A","New":"B"}}',
                changesDescription: 'Changed Name from A to B',
            },
        },
    };
}

function createSaveContext(geoSyncNeeded: boolean): SaveContext {
    return {
        IsNew: false,
        Fields: [],
        State: geoSyncNeeded ? { geoSyncNeeded: true } : {},
    };
}

function createGeocodeResult(): GeocodeResult {
    return {
        Latitude: 37.7749,
        Longitude: -122.4194,
        Precision: 'exact',
        CountryID: 'country-us',
        StateProvinceID: 'state-ca',
        Source: 'google',
    };
}

function stubSuperOnSaveCompleted(returnValue: Record<string, unknown> | null): {
    Spy: ReturnType<typeof vi.fn>;
    Restore: () => void;
} {
    const descriptor = Object.getOwnPropertyDescriptor(DatabaseProviderBase.prototype, 'OnSaveCompleted');
    if (!descriptor || typeof descriptor.value !== 'function') {
        throw new Error('Expected DatabaseProviderBase.prototype.OnSaveCompleted to be a function');
    }
    const spy = vi.fn().mockResolvedValue(returnValue);
    Object.defineProperty(DatabaseProviderBase.prototype, 'OnSaveCompleted', {
        ...descriptor,
        value: spy,
    });
    return {
        Spy: spy,
        Restore: () => {
            Object.defineProperty(DatabaseProviderBase.prototype, 'OnSaveCompleted', descriptor);
        },
    };
}

const mockUser = {
    ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    Name: 'Integration Test User',
    Email: 'tester@example.com',
} as UserInfo;

describe('GenericDatabaseProvider.OnSaveCompleted', () => {
    let provider: TestSaveCompletedProvider;
    let syncIfChangedSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        provider = new TestSaveCompletedProvider();
        syncIfChangedSpy = vi.spyOn(GeoCodeSyncService.Instance, 'SyncIfChanged').mockResolvedValue(createGeocodeResult());
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('ISA overlapping-subtype sibling propagation', () => {
        it('invokes PropagateRecordChangesToSiblings exactly once when overlappingChangeData is present', async () => {
            const { Entity } = createEntityStub();
            const saveSQLResult = createOverlappingSaveSQLResult();
            const options = new EntitySaveOptions();
            options.ISAActiveChildEntityName = 'Customers';

            const patches = await provider.CallOnSaveCompleted(Entity, saveSQLResult, mockUser, options, createSaveContext(false));

            expect(patches).toBeNull();
            expect(provider.PropagationCalls).toHaveLength(1);
            expect(provider.PropagationCalls[0]).toEqual({
                ParentInfo: Entity.EntityInfo,
                ChangeData: {
                    changesJSON: '{"Name":{"Old":"A","New":"B"}}',
                    changesDescription: 'Changed Name from A to B',
                },
                PkValue: '11111111-2222-3333-4444-555555555555',
                UserId: mockUser.ID,
                ActiveChildEntityName: 'Customers',
                ExtraExecOptions: undefined,
                Source: 'Internal',
                ChangeContext: null,
                IntegrationID: null,
            });
            expect(syncIfChangedSpy).not.toHaveBeenCalled();
        });

        it('forwards CloneContext provenance exactly once when cloning an overlapping-subtype entity', async () => {
            const cloneContext: CloneContext = {
                CloneLogID: 'clone-log-1',
                SourceEntityName: 'Parties',
                SourceRecordID: 'src-1',
                RootEntityName: 'Parties',
                RootSourceRecordID: 'src-1',
                RootTargetRecordID: 'dst-1',
                Depth: 0,
                Route: 'RootSave',
                FieldChangeSummary: [{ Kind: 'Scalar', Fields: ['Name'] }],
                Reason: 'Duplicate check',
            };
            const { Entity } = createEntityStub({ cloneContext });

            await provider.CallOnSaveCompleted(Entity, createOverlappingSaveSQLResult(), mockUser, new EntitySaveOptions(), createSaveContext(false));

            expect(provider.PropagationCalls).toHaveLength(1);
            expect(provider.PropagationCalls[0].Source).toBe('Clone');
            expect(provider.PropagationCalls[0].ChangeContext).toBe(SerializeCloneChangeContext(cloneContext));
            expect(provider.PropagationCalls[0].IntegrationID).toBeNull();
        });

        it('forwards SyncContext provenance and IntegrationID exactly once when syncing an overlapping-subtype entity', async () => {
            const syncContext: SyncContext = {
                OriginDeploymentID: 'deploy-origin-1',
                PairingID: 'pair-1',
                RunID: 'run-1',
                OriginChangeIDs: ['chg-1', 'chg-2'],
                OriginUserEmail: 'origin@example.com',
                IntegrationID: 'int-99',
            };
            const { Entity } = createEntityStub({ syncContext });

            await provider.CallOnSaveCompleted(Entity, createOverlappingSaveSQLResult(), mockUser, new EntitySaveOptions(), createSaveContext(false));

            expect(provider.PropagationCalls).toHaveLength(1);
            expect(provider.PropagationCalls[0].Source).toBe('Sync');
            expect(provider.PropagationCalls[0].ChangeContext).toBe(SerializeSyncChangeContext(syncContext));
            expect(provider.PropagationCalls[0].IntegrationID).toBe('int-99');
        });

        it('invokes PropagateRecordChangesToSiblings exactly once when non-ambient geocoding is also needed', async () => {
            const { Entity } = createEntityStub();

            const patches = await provider.CallOnSaveCompleted(
                Entity,
                createOverlappingSaveSQLResult(),
                mockUser,
                new EntitySaveOptions(),
                createSaveContext(true),
            );

            expect(provider.PropagationCalls).toHaveLength(1);
            expect(syncIfChangedSpy).toHaveBeenCalledTimes(1);
            expect(patches).toEqual({
                __mj_Latitude: 37.7749,
                __mj_Longitude: -122.4194,
            });
        });

        it('calls PropagateRecordChangesToSiblings 0 times when overlappingChangeData is absent', async () => {
            const { Entity } = createEntityStub();

            await provider.CallOnSaveCompleted(Entity, { fullSQL: 'UPDATE Parties SET Name = @Name' }, mockUser, new EntitySaveOptions(), createSaveContext(false));

            expect(provider.PropagationCalls).toHaveLength(0);
        });

        it('calls PropagateRecordChangesToSiblings 0 times when AllowMultipleSubtypes is false', async () => {
            const { Entity } = createEntityStub({ allowMultipleSubtypes: false, trackRecordChanges: true });

            await provider.CallOnSaveCompleted(Entity, createOverlappingSaveSQLResult(), mockUser, new EntitySaveOptions(), createSaveContext(false));

            expect(provider.PropagationCalls).toHaveLength(0);
        });

        it('calls PropagateRecordChangesToSiblings 0 times when TrackRecordChanges is false', async () => {
            const { Entity } = createEntityStub({ allowMultipleSubtypes: true, trackRecordChanges: false });

            await provider.CallOnSaveCompleted(Entity, createOverlappingSaveSQLResult(), mockUser, new EntitySaveOptions(), createSaveContext(false));

            expect(provider.PropagationCalls).toHaveLength(0);
        });
    });

    describe('geocoding behavior and patch merging', () => {
        it('runs non-ambient geocoding in parallel with super.OnSaveCompleted sibling propagation', async () => {
            const { Entity } = createEntityStub();
            let resolvePropagation!: () => void;
            const propagationGate = new Promise<void>(resolve => {
                resolvePropagation = resolve;
            });
            let resolveGeo!: (value: GeocodeResult) => void;
            const geoGate = new Promise<GeocodeResult>(resolve => {
                resolveGeo = resolve;
            });

            provider.PropagationHook = async () => {
                await propagationGate;
            };
            syncIfChangedSpy.mockImplementation(async () => geoGate);

            const completionPromise = provider.CallOnSaveCompleted(
                Entity,
                createOverlappingSaveSQLResult(),
                mockUser,
                new EntitySaveOptions(),
                createSaveContext(true),
            );

            try {
                // Both operations must be in flight concurrently before either gate resolves.
                await Promise.resolve();
                expect(syncIfChangedSpy).toHaveBeenCalledTimes(1);
                expect(provider.PropagationCalls).toHaveLength(1);
            } finally {
                resolvePropagation();
                resolveGeo(createGeocodeResult());
            }
            const patches = await completionPromise;

            expect(patches).toEqual({
                __mj_Latitude: 37.7749,
                __mj_Longitude: -122.4194,
            });
        });

        it('merges __mj_Latitude and __mj_Longitude onto superPatches with geo coordinates taking precedence', async () => {
            const { Entity } = createEntityStub();
            const superStub = stubSuperOnSaveCompleted({ CustomField: 'preserved', __mj_Latitude: 0 });
            try {
                const patches = await provider.CallOnSaveCompleted(
                    Entity,
                    createOverlappingSaveSQLResult(),
                    mockUser,
                    new EntitySaveOptions(),
                    createSaveContext(true),
                );

                expect(superStub.Spy).toHaveBeenCalledTimes(1);
                expect(patches).toEqual({
                    CustomField: 'preserved',
                    __mj_Latitude: 37.7749,
                    __mj_Longitude: -122.4194,
                });
            } finally {
                superStub.Restore();
            }
        });

        it('returns superPatches unchanged when geocoding rejects or returns null', async () => {
            const { Entity } = createEntityStub();
            const superStub = stubSuperOnSaveCompleted({ CustomField: 'kept' });
            try {
                syncIfChangedSpy.mockRejectedValueOnce(new Error('Geocoder timeout'));

                const patchesOnError = await provider.CallOnSaveCompleted(
                    Entity,
                    createOverlappingSaveSQLResult(),
                    mockUser,
                    new EntitySaveOptions(),
                    createSaveContext(true),
                );
                expect(patchesOnError).toEqual({ CustomField: 'kept' });

                syncIfChangedSpy.mockResolvedValueOnce(null);
                const patchesOnNull = await provider.CallOnSaveCompleted(
                    Entity,
                    createOverlappingSaveSQLResult(),
                    mockUser,
                    new EntitySaveOptions(),
                    createSaveContext(true),
                );
                expect(patchesOnNull).toEqual({ CustomField: 'kept' });
            } finally {
                superStub.Restore();
            }
        });

        it('defers geocoding via RunAfterCommit inside an ambient transaction while propagating siblings once synchronously', async () => {
            const { Entity, LatField, LngField } = createEntityStub({ name: 'Companies' });
            provider.AmbientTransactionActive = true;

            const patches = await provider.CallOnSaveCompleted(
                Entity,
                createOverlappingSaveSQLResult(),
                mockUser,
                new EntitySaveOptions(),
                createSaveContext(true),
            );

            expect(patches).toBeNull();
            expect(provider.PropagationCalls).toHaveLength(1);
            expect(syncIfChangedSpy).not.toHaveBeenCalled();
            expect(provider.AfterCommitTasks).toHaveLength(1);
            expect(provider.AfterCommitTasks[0].Description).toBe('GeoCodeSyncService(Companies)');

            // Execute the deferred post-commit task and confirm entity fields are updated cleanly.
            await provider.AfterCommitTasks[0].Task();
            expect(syncIfChangedSpy).toHaveBeenCalledTimes(1);
            expect(LatField.Value).toBe(37.7749);
            expect(LatField.ResetOldValue).toHaveBeenCalledTimes(1);
            expect(LngField.Value).toBe(-122.4194);
            expect(LngField.ResetOldValue).toHaveBeenCalledTimes(1);
        });

        it('swallows deferred geocoding failures without throwing and leaves coordinate fields untouched', async () => {
            const { Entity, LatField, LngField } = createEntityStub({ name: 'Companies' });
            provider.AmbientTransactionActive = true;
            syncIfChangedSpy.mockRejectedValueOnce(new Error('Network unavailable'));

            await provider.CallOnSaveCompleted(
                Entity,
                createOverlappingSaveSQLResult(),
                mockUser,
                new EntitySaveOptions(),
                createSaveContext(true),
            );

            expect(provider.AfterCommitTasks).toHaveLength(1);
            await expect(provider.AfterCommitTasks[0].Task()).resolves.toBeUndefined();
            expect(LatField.Value).toBeNull();
            expect(LngField.Value).toBeNull();
            expect(LatField.ResetOldValue).not.toHaveBeenCalled();
            expect(LngField.ResetOldValue).not.toHaveBeenCalled();
        });
    });
});
