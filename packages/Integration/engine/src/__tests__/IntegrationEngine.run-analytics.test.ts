/** Tests that a sync run reports what the connector did for each object. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJIntegrationEntity, MJIntegrationObjectEntity } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
    ICompanyIntegrationSyncWatermark,
} from '../entity-types.js';
import type { BaseIntegrationConnector, FetchBatchResult } from '../BaseIntegrationConnector.js';
import type { ExternalRecord } from '../types.js';
import { IntegrationEngine } from '../IntegrationEngine.js';
import { ConnectorRunRecorder } from '../ConnectorRunRecorder.js';

/** A valid ISO watermark the fake connector reports on its single page. */
const PAGE_WATERMARK = '2024-06-15T12:00:00.000Z';
/** The watermark the run starts from (a prior clean incremental). */
const PRIOR_WATERMARK = '2024-06-15T09:00:00.000Z';

let mockRunViewsFn: ReturnType<typeof vi.fn>;
let mockRunViewFn: ReturnType<typeof vi.fn>;
let mockEntityInstances: Map<string, ReturnType<typeof createMockEntity>>;

const fanOutToRunView = async (params: Array<Record<string, unknown>>, contextUser?: unknown) =>
    Promise.all(params.map(p => mockRunViewFn(p, contextUser)));

function createMockEntity(overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...overrides };
    return {
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        Delete: vi.fn().mockResolvedValue(true),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Get: vi.fn((field: string) => data[field]),
        Set: vi.fn((field: string, value: unknown) => { data[field] = value; }),
        get ID() { return data['ID'] ?? 'generated-id'; },
        set ID(v: string) { data['ID'] = v; },
        get PrimaryKey() {
            return { KeyValuePairs: [{ FieldName: 'ID', Value: data['ID'] ?? 'generated-id' }] };
        },
        set CompanyIntegrationID(v: string) { data['CompanyIntegrationID'] = v; },
        set RunByUserID(v: string) { data['RunByUserID'] = v; },
        set StartedAt(v: Date) { data['StartedAt'] = v; },
        set EndedAt(v: Date | undefined) { data['EndedAt'] = v; },
        set Status(v: string) { data['Status'] = v; },
        set TotalRecords(v: number) { data['TotalRecords'] = v; },
        set ConfigData(v: string) { data['ConfigData'] = v; },
        set ErrorLog(v: string | undefined) { data['ErrorLog'] = v; },
        set CompanyIntegrationRunID(v: string) { data['CompanyIntegrationRunID'] = v; },
        set EntityID(v: string) { data['EntityID'] = v; },
        set RecordID(v: string) { data['RecordID'] = v; },
        set Action(v: string) { data['Action'] = v; },
        set IsSuccess(v: boolean) { data['IsSuccess'] = v; },
        set AnalyticsJSON(v: string | null) { data['AnalyticsJSON'] = v; },
        set ExternalSystemRecordID(v: string) { data['ExternalSystemRecordID'] = v; },
        set EntityRecordID(v: string) { data['EntityRecordID'] = v; },
        _data: data,
    };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');
    return {
        ...actual,
        RunView: class MockRunView {
            RunViews(...args: unknown[]) { return mockRunViewsFn(...args); }
            RunView(...args: unknown[]) { return mockRunViewFn(...args); }
        },
        Metadata: (() => {
            class MockMetadata {
                static Provider: Record<string, unknown>;
                get Entities() {
                    return [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }];
                }
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name);
                }
                async GetEntityObject(entityName: string) {
                    const entity = createMockEntity({ ID: `new-${entityName}-id` });
                    mockEntityInstances.set(entityName, entity);
                    return entity;
                }
            }
            MockMetadata.Provider = {
                ...createOwnershipProviderSurface(),
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                Entities: [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }],
                EntityByName(this: { Entities: Array<{ Name: string }> }, name: string) {
                    return this.Entities.find(e => e.Name === name);
                },
                GetEntityObject(...args: unknown[]) {
                    return MockMetadata.prototype.GetEntityObject.apply(new MockMetadata(), args as [string]);
                },
            };
            return MockMetadata;
        })(),
        CompositeKey: class MockCompositeKey {
            KeyValuePairs: Array<{ FieldName: string; Value: string }> = [];
        },
    };
});

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/global')>('@memberjunction/global');
    return {
        ...actual,
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    GetRegistration: vi.fn().mockReturnValue({}),
                    CreateInstance: vi.fn(),
                },
            },
        },
    };
});

const contextUser = { ID: 'user-1' } as UserInfo;

function createMockCompanyIntegration(): MJCompanyIntegrationEntity {
    return {
        Get: vi.fn((field: string) => {
            if (field === 'ID') return 'ci-1';
            if (field === 'Configuration') return '{}';
            return null;
        }),
        IntegrationID: 'int-1',
    } as unknown as MJCompanyIntegrationEntity;
}

const rec = (id: string, name: string): ExternalRecord =>
    ({ ExternalID: id, ObjectType: 'Contact', Fields: { Name: name }, IsDeleted: false });

/**
 * TWO pages — the only shape that reaches the MID-RUN progress write (it is gated on `HasMore`), so
 * it is the only way to pin the arithmetic that write uses rather than the final one.
 */
function twoPageConnector(first: ExternalRecord[], second: ExternalRecord[]): BaseIntegrationConnector {
    let calls = 0;
    return {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (): Promise<FetchBatchResult> => {
            calls++;
            return calls === 1
                ? { Records: first, HasMore: true, NextPage: 2, NewWatermarkValue: PAGE_WATERMARK }
                : { Records: second, HasMore: false, NewWatermarkValue: PAGE_WATERMARK };
        }),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,
    } as unknown as BaseIntegrationConnector;
}

/** ONE page, `HasMore: false` — the shape that never wrote the counter at all. */
function singlePageConnector(records: ExternalRecord[]): BaseIntegrationConnector {
    return {
        TestConnection: vi.fn(),
        DiscoverObjects: vi.fn(),
        DiscoverFields: vi.fn(),
        FetchChanges: vi.fn().mockImplementation(async (): Promise<FetchBatchResult> =>
            ({ Records: records, HasMore: false, NewWatermarkValue: PAGE_WATERMARK })),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: () => undefined,
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,   // non-keyset → timestamp watermark path
    } as unknown as BaseIntegrationConnector;
}

/**
 * Wires the run and returns the captured watermark row plus every RecordsSynced value written to it.
 * `nameMaxLength` gives the destination column a width, which is how a record is made to SKIP (a
 * value wider than its column is a per-record skip, never truncation).
 */
function wireRun(opts: { poisonName?: string; nameMaxLength?: number } = {}) {
    const companyIntegration = createMockCompanyIntegration();
    const integration = {
        ID: 'int-1',
        Get: vi.fn((f: string) => f === 'ID' ? 'int-1' : null),
        Name: 'Test',
        ClassName: 'TestConnector',
    } as unknown as MJIntegrationEntity;

    mockRunViewsFn.mockResolvedValueOnce([
        { Success: true, Results: [companyIntegration] },
        {
            Success: true,
            Results: [{
                Get: vi.fn((f: string) => f === 'ID' ? 'em-1' : null),
                CompanyIntegrationID: 'ci-1',
                EntityID: 'entity-1',
                ConflictResolution: 'SourceWins',
                DeleteBehavior: 'SoftDelete',
                Entity: 'Contacts',
                ExternalObjectName: 'contacts',
            } as unknown as ICompanyIntegrationEntityMap],
        },
        { Success: true, Results: [integration] },
        { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
    ]);

    const recordsSyncedWrites: number[] = [];
    const existingWatermark = {
        ID: 'wm-1',
        EntityMapID: 'em-1',
        Direction: 'Pull' as const,
        WatermarkType: 'Timestamp' as const,
        WatermarkValue: PRIOR_WATERMARK as string | null,
        LastSyncAt: new Date(PRIOR_WATERMARK),
        RecordsSynced: 0,
        Get: vi.fn(),
        Save: vi.fn().mockImplementation(async function (this: { RecordsSynced: number }) {
            recordsSyncedWrites.push(this.RecordsSynced);
            return true;
        }),
    } as unknown as ICompanyIntegrationSyncWatermark;

    mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
        const entityName = params['EntityName'] as string;
        if (entityName === 'MJ: Company Integration Field Maps') {
            return {
                Success: true,
                Results: [{
                    SourceFieldName: 'Name',
                    DestinationFieldName: 'Name',
                    TransformPipeline: null,
                    IsKeyField: false,
                    Status: 'Active',
                    Priority: 0,
                } as unknown as ICompanyIntegrationFieldMap],
            };
        }
        if (entityName === 'MJ: Company Integration Sync Watermarks') {
            return { Success: true, Results: [existingWatermark] };
        }
        return { Success: true, Results: [] };   // no record maps / no key matches → all creates
    });

    return { existingWatermark, recordsSyncedWrites, opts };
}

/** Installs the data-entity behaviour (poison record fails Save; optional column width). */
async function withEntityBehaviour<T>(
    opts: { poisonName?: string; nameMaxLength?: number },
    connector: BaseIntegrationConnector,
    body: () => Promise<T>,
): Promise<T> {
    const { Metadata: MockMetadataClass } = await import('@memberjunction/core');
    const origGetEntity = MockMetadataClass.prototype.GetEntityObject;
    MockMetadataClass.prototype.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
        const entity = createMockEntity({});
        mockEntityInstances.set(entityName, entity);
        if (entityName === 'Contacts') {
            if (opts.nameMaxLength !== undefined) {
                (entity as unknown as { Fields: unknown }).Fields = [
                    { Name: 'Name', EntityFieldInfo: { Type: 'nvarchar', MaxLength: opts.nameMaxLength } },
                ];
            }
            if (opts.poisonName !== undefined) {
                entity.Save = vi.fn().mockImplementation(async () =>
                    (entity._data['Name'] as string) !== opts.poisonName);
            }
        }
        return entity;
    });
    const { ConnectorFactory } = await import('../ConnectorFactory.js');
    const resolveOrig = ConnectorFactory.Resolve;
    ConnectorFactory.Resolve = vi.fn().mockReturnValue(connector);
    try {
        return await body();
    } finally {
        ConnectorFactory.Resolve = resolveOrig;
        MockMetadataClass.prototype.GetEntityObject = origGetEntity;
    }
}

describe('IntegrationEngine — connector run summary', () => {
    let engine: IntegrationEngine;

    beforeEach(() => {
        engine = new IntegrationEngine();
        mockEntityInstances = new Map();
        mockRunViewFn = vi.fn();
        mockRunViewsFn = vi.fn(fanOutToRunView);
        (IntegrationEngine as Record<string, unknown>)['activeSyncs'] = new Map();
    });

    it('reports one object result with its record counts, direction and mode', async () => {
        const connector = singlePageConnector([rec('ext-1', 'A'), rec('ext-2', 'B')]);
        wireRun();

        const result = await withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));

        expect(result.Analytics?.Objects).toHaveLength(1);
        expect(result.Analytics?.Objects[0]).toMatchObject({
            ObjectName: 'contacts',
            Direction: 'Pull',
            Mode: 'Incremental',
            RecordsCreated: 2,
            RecordsErrored: 0,
            Incomplete: false,
            FailureCause: null,
        });
        expect(result.Analytics?.FailureCause).toBeNull();
    });

    it('reports the error classes and the cause of an object with record errors', async () => {
        const connector = singlePageConnector([rec('ext-1', 'A'), rec('ext-2', 'POISON')]);
        wireRun();

        const result = await withEntityBehaviour({ poisonName: 'POISON' }, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: true }));

        const object = result.Analytics?.Objects[0];
        expect(object?.Mode).toBe('Full');
        expect(object?.RecordsErrored).toBe(1);
        expect(Object.values(object?.ErrorClasses ?? {}).reduce((a, b) => a + (b ?? 0), 0)).toBe(1);
        expect(object?.FailureCause).not.toBeNull();
        expect(result.Analytics?.FailureCause).toBe(object?.FailureCause);
    });

    it('marks an object whose fetch stopped early as incomplete', async () => {
        const connector = singlePageConnector([]);
        (connector.FetchChanges as ReturnType<typeof vi.fn>).mockImplementation(async (): Promise<FetchBatchResult> =>
            ({ Records: [rec('ext-1', 'A')], HasMore: false, NewWatermarkValue: PAGE_WATERMARK, SourceTotalRecords: 10 }));
        wireRun();

        const result = await withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));

        expect(result.Analytics?.Objects[0].Incomplete).toBe(true);
    });

    it('reports an object whose fetch threw, with the cause from the HTTP status of the error', async () => {
        const connector = singlePageConnector([]);
        (connector.FetchChanges as ReturnType<typeof vi.fn>).mockRejectedValue(
            new Error('HTTP 401 from https://api.test/contacts: {"error":"invalid_token"}'));
        wireRun();

        const result = await withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));

        expect(result.Analytics?.Objects).toHaveLength(1);
        expect(result.Analytics?.Objects[0]).toMatchObject({
            ObjectName: 'contacts',
            Incomplete: true,
            ErrorClasses: { CONNECTOR_ERROR: 1 },
            FailureCause: 'credential',
        });
        expect(result.Analytics?.FailureCause).toBe('credential');
    });

    it('reports an object whose sync threw as one errored, incomplete object', async () => {
        const connector = singlePageConnector([rec('ext-1', 'A')]);
        wireRun();
        const routeRunView = mockRunViewFn.getMockImplementation()!;
        mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) =>
            params['EntityName'] === 'MJ: Company Integration Field Maps'
                ? { Success: false, Results: [], ErrorMessage: 'connection reset' }
                : routeRunView(params));

        const result = await withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));

        expect(result.Analytics?.Objects).toHaveLength(1);
        expect(result.Analytics?.Objects[0]).toMatchObject({
            ObjectName: 'contacts',
            RecordsErrored: 1,
            Incomplete: true,
        });
        expect(result.Analytics?.Objects[0].FailureCause).not.toBeNull();
    });

    it('stores the run summary in the AnalyticsJSON column of the run row', async () => {
        const connector = singlePageConnector([rec('ext-1', 'A')]);
        wireRun();

        const result = await withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));

        const run = mockEntityInstances.get('MJ: Company Integration Runs');
        expect(JSON.parse(run?._data['AnalyticsJSON'] as string)).toEqual(result.Analytics);
    });

    it('reports the undeclared source fields of a declared object as drift', async () => {
        const base = IntegrationEngineBase.Instance;
        const spies = [
            vi.spyOn(base, 'GetSharedIntegrationObjectID').mockReturnValue('obj-shared-1'),
            vi.spyOn(base, 'GetIntegrationObject').mockImplementation((_id: string, name: string) =>
                name === 'contacts' ? ({ ID: 'obj-scoped-1' } as MJIntegrationObjectEntity) : undefined),
            vi.spyOn(base, 'GetDeclaredFieldsForDrift').mockImplementation((objectID: string) =>
                objectID === 'obj-scoped-1' ? [{ Name: 'Name', SharedFieldID: 'field-shared-1' }] : []),
        ];
        const record: ExternalRecord = { ...rec('ext-1', 'A'), Fields: { Name: 'A', nickname: 'Al' } };
        const connector = singlePageConnector([record]);
        wireRun();

        try {
            await withEntityBehaviour({}, connector, () =>
                engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));
        } finally {
            spies.forEach(s => s.mockRestore());
        }

        const run = mockEntityInstances.get('MJ: Company Integration Runs');
        const analytics = JSON.parse(run?._data['AnalyticsJSON'] as string);
        expect(analytics.Drift).toMatchObject([{ ObjectID: 'obj-shared-1', UndeclaredFieldNames: ['nickname'] }]);
    });

    it('keeps the object successful when the drift step throws', async () => {
        const base = IntegrationEngineBase.Instance;
        const spies = [
            vi.spyOn(base, 'GetSharedIntegrationObjectID').mockReturnValue('obj-shared-1'),
            vi.spyOn(base, 'GetIntegrationObject').mockImplementation((_id: string, name: string) =>
                name === 'contacts' ? ({ ID: 'obj-scoped-1' } as MJIntegrationObjectEntity) : undefined),
            vi.spyOn(base, 'GetDeclaredFieldsForDrift').mockImplementation(() => { throw new Error('drift lookup failed'); }),
        ];
        const connector = singlePageConnector([rec('ext-1', 'A')]);
        wireRun();

        let result: Awaited<ReturnType<IntegrationEngine['RunSync']>> | undefined;
        try {
            result = await withEntityBehaviour({}, connector, () =>
                engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));
        } finally {
            spies.forEach(s => s.mockRestore());
        }

        expect(result?.Analytics?.Objects).toHaveLength(1);
        expect(result?.Analytics?.Objects[0]).toMatchObject({ RecordsCreated: 1, RecordsErrored: 0, Incomplete: false });
    });

    it('keeps the object successful when observing source fields throws', async () => {
        const spy = vi.spyOn(ConnectorRunRecorder.prototype, 'ObserveSourceFields')
            .mockImplementation(() => { throw new Error('observe failed'); });
        const connector = singlePageConnector([rec('ext-1', 'A')]);
        wireRun();

        let result: Awaited<ReturnType<IntegrationEngine['RunSync']>> | undefined;
        try {
            result = await withEntityBehaviour({}, connector, () =>
                engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false }));
        } finally {
            spy.mockRestore();
        }

        expect(result?.Analytics?.Objects).toHaveLength(1);
        expect(result?.Analytics?.Objects[0]).toMatchObject({ RecordsCreated: 1, RecordsErrored: 0, Incomplete: false });
    });

    it('stores the summary with the run failure cause when the run fails', async () => {
        const connector = singlePageConnector([]);
        (connector as unknown as { RunPipeline: () => Promise<never> }).RunPipeline = async () => {
            throw new Error('HTTP 503 from https://api.test/pipeline: unavailable');
        };
        wireRun();

        await expect(withEntityBehaviour({}, connector, () =>
            engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: false })))
            .rejects.toThrow('HTTP 503');

        const run = mockEntityInstances.get('MJ: Company Integration Runs');
        expect(run?._data['Status']).toBe('Failed');
        expect(JSON.parse(run?._data['AnalyticsJSON'] as string).FailureCause).toBe('vendor');
    });
});
