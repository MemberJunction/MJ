/**
 * MJ#7316 — the scheduled job must count what actually happened.
 *
 * - A sync whose INSERT failed was counted as a success (the progress line showed ✓), because the
 *   job read `SyncIfChanged`'s `null` — which means both "nothing to do" and "failed" — as success.
 * - A failed load of the existing RecordGeoCode rows was swallowed into an empty map, so every
 *   record of the entity looked "missing" and was re-inserted, with no log line saying why.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSync, mockRunView, mockIndex, mockLogError, mockHasExisting } = vi.hoisted(() => ({
    mockSync: vi.fn(),
    mockRunView: vi.fn(),
    mockIndex: vi.fn(() => new Map()),
    mockLogError: vi.fn(),
    mockHasExisting: vi.fn((_map: unknown, _entity: unknown, _locationType: string) => false),
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
    MJGlobal: { Instance: { RaiseEvent: vi.fn() } },
    MJEventType: { ComponentEvent: 'ComponentEvent' },
    EscapeSQLString: (value: string) => value.replace(/'/g, "''"),
}));
vi.mock('@memberjunction/actions-base', () => ({}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));
vi.mock('@memberjunction/core', () => ({
    RunView: class { RunView = mockRunView; },
    Metadata: class {},
    LogStatus: vi.fn(),
    LogError: mockLogError,
    CompositeKey: class {},
    BaseEntity: class {},
    BaseEntityEvent: class {},
    IsKeysetPaginationOrderableType: () => true,
}));
vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@memberjunction/geo-core', () => ({
    GeoCodeSyncService: {
        // SyncIfChanged answers `null` for a failed sync — the value the job used to read as ✓.
        Instance: { Sync: mockSync, SyncIfChanged: vi.fn(async () => null) },
        IndexExistingGeoCodes: mockIndex,
        HasExistingGeoCode: mockHasExisting,
    },
}));

import type { BaseEntity, EntityInfo, UserInfo } from '@memberjunction/core';
import { ScheduledGeocodingAction } from '../custom/geo/scheduled-geocoding.action';

/** The private steps under test, reached without widening the action's real surface. */
interface ActionInternals {
    geocodeAndInvalidate(entity: BaseEntity, contextUser: UserInfo): Promise<boolean>;
    processMissingForEntity(entityInfo: EntityInfo, contextUser: UserInfo, batchSize: number, maxRows: number): Promise<{ Processed: number; Success: number }>;
}
const internals = (action: ScheduledGeocodingAction): ActionInternals => action as unknown as ActionInternals;

const user = { ID: 'user-1' } as unknown as UserInfo;
const record = {
    EntityInfo: { Name: 'Addresses' },
    PrimaryKey: {},
    InnerLoad: vi.fn(async () => true),
} as unknown as BaseEntity;

describe('ScheduledGeocodingAction — counting sync outcomes', () => {
    beforeEach(() => vi.clearAllMocks());

    it('counts a failed sync as a failure, not a ✓', async () => {
        mockSync.mockResolvedValue({ Status: 'failed', Error: "Violation of UNIQUE KEY constraint 'UQ_RecordGeoCode_EntityRecordLocation'" });
        expect(await internals(new ScheduledGeocodingAction()).geocodeAndInvalidate(record, user)).toBe(false);
    });

    it.each(['skipped', 'not_geocodable'] as const)('counts a %s record as done', async status => {
        mockSync.mockResolvedValue({ Status: status });
        expect(await internals(new ScheduledGeocodingAction()).geocodeAndInvalidate(record, user)).toBe(true);
        expect(record.InnerLoad).not.toHaveBeenCalled(); // nothing changed, nothing to invalidate
    });

    it('reloads the record to refresh caches only when new coordinates were written', async () => {
        mockSync.mockResolvedValue({ Status: 'geocoded', Result: { Latitude: 1, Longitude: 2 } });
        expect(await internals(new ScheduledGeocodingAction()).geocodeAndInvalidate(record, user)).toBe(true);
        expect(record.InnerLoad).toHaveBeenCalledOnce();
    });
});

describe('ScheduledGeocodingAction — loading existing geocodes', () => {
    beforeEach(() => vi.clearAllMocks());

    it('stops the entity with a logged error when the existing rows cannot be loaded', async () => {
        mockRunView.mockResolvedValue({ Success: false, ErrorMessage: 'timeout', Results: [] });
        const entityInfo = {
            ID: 'entity-1',
            Name: 'Addresses',
            PrimaryKeys: [{ Name: 'ID' }],
            FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
            Fields: [{ Name: 'City', ExtendedType: 'GeoCity' }],
        } as unknown as EntityInfo;

        const stats = await internals(new ScheduledGeocodingAction()).processMissingForEntity(entityInfo, user, 10, 100);

        expect(stats).toEqual({ Processed: 0, Success: 0 });
        expect(mockRunView).toHaveBeenCalledTimes(1);   // no record page was read — nothing looked "missing"
        expect(mockSync).not.toHaveBeenCalled();
        expect(mockIndex).not.toHaveBeenCalled();
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Addresses'));
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('timeout'));
    });
});

describe('ScheduledGeocodingAction — choosing the missing records', () => {
    beforeEach(() => vi.clearAllMocks());

    it('asks GeoCodeSyncService.HasExistingGeoCode, so a record with a row in the other letter case is not geocoded again', async () => {
        const entityInfo = {
            ID: 'entity-1',
            Name: 'Addresses',
            PrimaryKeys: [{ Name: 'ID' }],
            FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
            Fields: [{ Name: 'City', ExtendedType: 'GeoCity' }],
        } as unknown as EntityInfo;
        const geocoded = { EntityInfo: { Name: 'Addresses' }, InnerLoad: vi.fn(async () => true), PrimaryKey: { key: 'geocoded' } } as unknown as BaseEntity;
        const missing = { EntityInfo: { Name: 'Addresses' }, InnerLoad: vi.fn(async () => true), PrimaryKey: { key: 'missing' } } as unknown as BaseEntity;
        const existingMap = new Map();
        mockIndex.mockReturnValue(existingMap);
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })                                     // existing RecordGeoCode rows
            .mockResolvedValueOnce({ Success: true, Results: [geocoded, missing], TotalRowCount: 2 }) // first record page
            .mockResolvedValueOnce({ Success: true, Results: [], TotalRowCount: 2 });                  // end of records
        mockHasExisting.mockImplementation((_map, entity) => entity === geocoded);
        mockSync.mockResolvedValue({ Status: 'skipped' });

        const stats = await internals(new ScheduledGeocodingAction()).processMissingForEntity(entityInfo, user, 10, 100);

        expect(mockHasExisting).toHaveBeenCalledWith(existingMap, geocoded, 'Primary');
        expect(mockSync).toHaveBeenCalledTimes(1);
        expect(mockSync.mock.calls[0][0]).toBe(missing);
        expect(stats).toEqual({ Processed: 1, Success: 1 });
    });
});

/**
 * MJ#7316 heap exhaustion. To list the entities that have geocode rows, the orphan step read EVERY
 * RecordGeoCode row with `Fields: ['EntityID'], IgnoreMaxRows: true` and no `BypassCache`. On the
 * server a cacheable RunView widens `Fields` to every column so it can cache the result, so this
 * loaded all ~330k full rows (~400 MB of row data, then refused by the cache as too large) just to
 * find a handful of distinct EntityIDs. Measured on a real MJAPI: that one read took the heap from
 * ~1.1 GB past 1.5 GB and the process died in `new Set(...)` over those rows.
 */
describe('ScheduledGeocodingAction — listing the entities that have geocode rows', () => {
    beforeEach(() => vi.clearAllMocks());

    const ENTITY_A = 'AAAAAAAA-0000-0000-0000-000000000000';
    const ENTITY_B = 'BBBBBBBB-0000-0000-0000-000000000000';
    /** The distinct EntityIDs in the table, in the order the database sorts them. */
    const tableEntityIds = [ENTITY_A, ENTITY_B];

    interface CleanupInternals {
        cleanupOrphanedRecords(contextUser: UserInfo, batchSize: number, provider?: unknown): Promise<number>;
    }
    interface ReadParams { EntityName: string; Fields?: string[]; ExtraFilter?: string; MaxRows?: number; IgnoreMaxRows?: boolean; BypassCache?: boolean; OrderBy?: string }
    const cleanup = (): CleanupInternals => new ScheduledGeocodingAction() as unknown as CleanupInternals;
    const reads = (): ReadParams[] => mockRunView.mock.calls.map(c => c[0] as ReadParams);

    /** Answers like the database: an EntityID read returns the rows after the filter's lower bound. */
    function answerLikeTheTable(params: ReadParams) {
        if (params.Fields?.length === 1 && params.Fields[0] === 'EntityID') {
            const lowerBound = /EntityID > '([^']+)'/.exec(params.ExtraFilter ?? '')?.[1];
            // Several rows per entity, as a real table has thousands.
            const rows = tableEntityIds
                .filter(id => !lowerBound || id > lowerBound)
                .flatMap(id => [{ EntityID: id }, { EntityID: id }, { EntityID: id }]);
            const limited = params.IgnoreMaxRows || !params.MaxRows ? rows : rows.slice(0, params.MaxRows);
            return Promise.resolve({ Success: true, Results: limited, TotalRowCount: rows.length });
        }
        return Promise.resolve({ Success: true, Results: [], TotalRowCount: 0 }); // orphan pages: none
    }

    const provider = {
        PlatformKey: 'sqlserver',
        Entities: [{ ID: ENTITY_A }, { ID: ENTITY_B }],
        EntityByID: (id: string) => ({ ID: id, Name: `Entity ${id.slice(0, 1)}`, SchemaName: 's', BaseView: 'v', PrimaryKeys: [{ Name: 'ID' }] }),
    };

    it('never reads every RecordGeoCode row to find the entities', async () => {
        mockRunView.mockImplementation(answerLikeTheTable);

        await cleanup().cleanupOrphanedRecords(user, 10, provider);

        const entityIdReads = reads().filter(p => p.Fields?.[0] === 'EntityID');
        expect(entityIdReads.length).toBeGreaterThan(0);
        for (const read of entityIdReads) {
            expect(read.IgnoreMaxRows).not.toBe(true);
            expect(read.MaxRows).toBe(1);
            expect(read.BypassCache).toBe(true);   // a cacheable read is widened to every column
            expect(read.OrderBy).toBe('EntityID');
        }
    });

    it('still cleans up every entity that has geocode rows, once each', async () => {
        mockRunView.mockImplementation(answerLikeTheTable);

        await cleanup().cleanupOrphanedRecords(user, 10, provider);

        const orphanReads = reads().filter(p => (p.ExtraFilter ?? '').includes('NOT EXISTS'));
        expect(orphanReads.map(p => /EntityID = '([^']+)'/.exec(p.ExtraFilter ?? '')?.[1])).toEqual([ENTITY_A, ENTITY_B]);
    });

    it('stops with a logged error when the entity list cannot be read', async () => {
        mockRunView.mockResolvedValue({ Success: false, ErrorMessage: 'timeout', Results: [] });

        const removed = await cleanup().cleanupOrphanedRecords(user, 10, provider);

        expect(removed).toBe(0);
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('timeout'));
    });
});
