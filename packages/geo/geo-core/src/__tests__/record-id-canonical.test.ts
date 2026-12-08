/**
 * MJ#7316 — one canonical RecordID for RecordGeoCode, whoever writes it.
 *
 * Two writers built `RecordGeoCode.RecordID` from a key with `String(value)`:
 * - the save path from the in-memory entity, whose new ID is a lower-case `uuidv4()`;
 * - the scheduled job from rows SQL Server returned, where a `uniqueidentifier` is upper case.
 * The job keyed its "already geocoded?" map by that raw string. A JavaScript `Map` is case-sensitive
 * and SQL Server's unique key is not, so every save-time row looked missing, the INSERT hit
 * `UQ_RecordGeoCode_EntityRecordLocation`, the fallback re-geocoded an already settled row, and the
 * run still counted it as a success — on every run.
 *
 * The canonical form is LOWER case for UUID columns, because PostgreSQL's view join compares
 * `CAST(uuid AS varchar)` (lower case) to `RecordID` case-sensitively. Non-UUID string keys keep
 * their exact case: on a case-sensitive database 'abc' and 'ABC' are different records.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRunViewFn, mockGetEntityObject, rowFactory } = vi.hoisted(() => {
    /** Every RecordGeoCode object handed out, so a test can see what was written. */
    const created: Array<Record<string, unknown>> = [];
    const rowFactory = {
        created,
        /** What the next `Save()` on a NEW row returns (an INSERT). */
        insertSucceeds: true,
    };
    const mockGetEntityObject = vi.fn(async () => {
        const row: Record<string, unknown> = {
            ID: 'rgc-new',
            EntityID: '', RecordID: '', LocationType: '', Status: '', RetryCount: 0,
            SourceFieldHash: null, GeocodedAt: null, ErrorMessage: '',
            LatestResult: { CompleteMessage: 'Violation of UNIQUE KEY constraint' },
            __isNew: false,
            NewRecord() { row.__isNew = true; },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                if (row.__isNew) {
                    row.__isNew = false;
                    return rowFactory.insertSucceeds;
                }
                return true;
            }),
        };
        created.push(row);
        return row;
    });
    return { mockRunViewFn: vi.fn(), mockGetEntityObject, rowFactory };
});

vi.mock('@memberjunction/core', () => {
    class MockMetadata {
        GetEntityObject = mockGetEntityObject;
    }
    class MockRunView {
        RunView = mockRunViewFn;
    }
    return {
        BaseEntity: class {},
        EntityFieldInfo: class {},
        EntityInfo: class {},
        Metadata: MockMetadata,
        RunView: MockRunView,
        UserInfo: class {},
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

vi.mock('@memberjunction/global', () => ({
    BaseSingleton: class {
        static getInstance() { return new this(); }
    },
    RegisterClass: () => (target: unknown) => target,
    MJGlobal: { Instance: { ClassFactory: { CreateInstance: () => null } } },
    EscapeSQLString: (s: string) => s.replace(/'/g, "''"),
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJRecordGeoCodeEntity: class {},
    GeoDataEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            ResolveCountry: () => ({ ID: 'country-us', Latitude: 39.8, Longitude: -98.5 }),
            ResolveState: () => null,
        },
    },
}));

import { GeoCodeSyncService } from '../GeoCodeSyncService';
import { ComputeGeoSourceHash } from '../hash';
import { PERMANENT_SKIP_RETRY_COUNT, type ExistingGeoCodeInfo } from '../types';
import type { BaseEntity, EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';

const LOWER = 'abcd1234-0000-4000-8000-00000000beef';
const UPPER = LOWER.toUpperCase();

/** A primary-key field whose canonical form follows the real `EntityFieldInfo.FormatCanonicalValue`. */
function keyField(name: string, isUuid: boolean): EntityFieldInfo {
    return {
        Name: name,
        IsUniqueIdentifier: isUuid,
        FormatCanonicalValue: (v: unknown) => {
            const text = String(v ?? '').trim();
            return isUuid ? text.toLowerCase() : text;
        },
    } as unknown as EntityFieldInfo;
}

function entityInfo(primaryKeys: EntityFieldInfo[]): EntityInfo {
    return {
        ID: 'entity-123',
        Name: 'Addresses',
        SupportsGeoCoding: true,
        PrimaryKeys: primaryKeys,
        Fields: [{ Name: 'Country', ExtendedType: 'GeoCountry', IsVirtual: false }] as EntityFieldInfo[],
    } as unknown as EntityInfo;
}

function entity(info: EntityInfo, keyValues: unknown[], fields: Record<string, unknown> = { Country: 'US' }): BaseEntity {
    return {
        EntityInfo: info,
        Get: (name: string) => fields[name] ?? null,
        PrimaryKey: {
            KeyValuePairs: info.PrimaryKeys.map((pk, i) => ({ FieldName: pk.Name, Value: keyValues[i] })),
            ToString: () => keyValues.join(','),
        },
        ProviderToUse: undefined,
    } as unknown as BaseEntity;
}

const user = { ID: 'user-1' } as unknown as UserInfo;
const MAPPINGS = [{ LocationType: 'Primary', Fields: ['Country'] }];

/** The row the scheduled job loads for an existing geocode (ResultType 'simple'). */
function storedRow(recordID: string, hash: string, status = 'success', retryCount = 0): ExistingGeoCodeInfo {
    return { ID: 'rgc-existing', RecordID: recordID, LocationType: 'Primary', SourceFieldHash: hash, Status: status, RetryCount: retryCount };
}

describe('GeoCodeSyncService.BuildRecordID', () => {
    it('gives the save path and the scheduled job the same RecordID for one GUID-keyed record', () => {
        const info = entityInfo([keyField('ID', true)]);
        const fromSave = GeoCodeSyncService.BuildRecordID(entity(info, [LOWER]));  // uuidv4(), in memory
        const fromJob = GeoCodeSyncService.BuildRecordID(entity(info, [UPPER]));   // SQL Server RunView row
        expect(fromSave).toBe(fromJob);
    });

    it('is lower case for a UUID key, so the PostgreSQL view join (uuid::text) matches it', () => {
        const info = entityInfo([keyField('ID', true)]);
        expect(GeoCodeSyncService.BuildRecordID(entity(info, [UPPER]))).toBe(LOWER);
    });

    it('keeps the exact case of a non-UUID string key', () => {
        const info = entityInfo([keyField('Code', false)]);
        expect(GeoCodeSyncService.BuildRecordID(entity(info, ['AbC-1']))).toBe('AbC-1');
    });

    it("joins a composite key with '||', canonicalizing only its UUID parts", () => {
        const info = entityInfo([keyField('TenantID', true), keyField('Code', false)]);
        expect(GeoCodeSyncService.BuildRecordID(entity(info, [UPPER, 'AbC']))).toBe(`${LOWER}||AbC`);
    });

    it.each([
        ['null', null],
        ['undefined', undefined],
        ['blank', '  '],
    ])('refuses a %s key value instead of writing an empty RecordID', (_label, value) => {
        const info = entityInfo([keyField('TenantID', true), keyField('Code', false)]);
        expect(() => GeoCodeSyncService.BuildRecordID(entity(info, [UPPER, value]))).toThrow(/Code/);
    });
});

describe('GeoCodeSyncService.IndexExistingGeoCodes / HasExistingGeoCode', () => {
    const info = entityInfo([keyField('ID', true)]);

    it('finds a lower-case save-time row for the upper-case record the job read from SQL Server', () => {
        // The production case: ~1,260 rows like this were selected as "missing" on every run.
        const index = GeoCodeSyncService.IndexExistingGeoCodes(info, [storedRow(LOWER, 'h')]);
        expect(GeoCodeSyncService.HasExistingGeoCode(index, entity(info, [UPPER]), 'Primary')).toBe(true);
    });

    it('finds a legacy upper-case row for a lower-case in-memory record (no data migration needed)', () => {
        const index = GeoCodeSyncService.IndexExistingGeoCodes(info, [storedRow(UPPER, 'h')]);
        expect(GeoCodeSyncService.HasExistingGeoCode(index, entity(info, [LOWER]), 'Primary')).toBe(true);
    });

    it('escapes a quote in a non-UUID key when the save path looks up its row by SQL', async () => {
        const strInfo = entityInfo([keyField('Code', false)]);
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });

        // No map: the save-time (single-record) path, which queries RecordGeoCode by filter.
        await GeoCodeSyncService.Instance.Sync(entity(strInfo, ["O'BRIEN"]), user, MAPPINGS);

        const filter = (mockRunViewFn.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain("RecordID='O''BRIEN'");
    });

    it('does not merge two non-UUID keys that differ only in case', () => {
        const strInfo = entityInfo([keyField('Code', false)]);
        const index = GeoCodeSyncService.IndexExistingGeoCodes(strInfo, [storedRow('abc', 'h')]);
        expect(GeoCodeSyncService.HasExistingGeoCode(index, entity(strInfo, ['ABC']), 'Primary')).toBe(false);
    });
});

describe('GeoCodeSyncService.Sync (batch mode, the scheduled job)', () => {
    const info = entityInfo([keyField('ID', true)]);

    beforeEach(() => {
        vi.clearAllMocks();
        rowFactory.created.length = 0;
        rowFactory.insertSucceeds = true;
    });

    it('skips a settled save-time row instead of inserting a duplicate', async () => {
        const record = entity(info, [UPPER]);
        const hash = ComputeGeoSourceHash(record, ['Country']);
        const index = GeoCodeSyncService.IndexExistingGeoCodes(info, [storedRow(LOWER, hash)]);

        const outcome = await GeoCodeSyncService.Instance.Sync(record, user, MAPPINGS, index);

        expect(outcome.Status).toBe('skipped');
        expect(mockGetEntityObject).not.toHaveBeenCalled(); // no INSERT attempted, nothing loaded
    });

    it('writes a lower-case RecordID when it creates a row for an upper-case key', async () => {
        const outcome = await GeoCodeSyncService.Instance.Sync(entity(info, [UPPER]), user, MAPPINGS, new Map());

        expect(outcome.Status).toBe('geocoded');
        expect(rowFactory.created[0].RecordID).toBe(LOWER);
    });

    it('does not re-geocode a settled row that the INSERT fallback found (race with another writer)', async () => {
        const record = entity(info, [UPPER]);
        const hash = ComputeGeoSourceHash(record, ['Country']);
        rowFactory.insertSucceeds = false; // another writer created the row first
        const settled = { ...storedRow(LOWER, hash), Save: vi.fn(async () => true) };
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [settled] });

        const outcome = await GeoCodeSyncService.Instance.Sync(record, user, MAPPINGS, new Map());

        expect(outcome.Status).toBe('skipped');
        expect(settled.Save).not.toHaveBeenCalled(); // not marked pending, not geocoded again
    });

    it('reports a failed create as a failure, not as "nothing to do"', async () => {
        rowFactory.insertSucceeds = false;
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] }); // fallback finds nothing

        const outcome = await GeoCodeSyncService.Instance.Sync(entity(info, [UPPER]), user, MAPPINGS, new Map());

        expect(outcome.Status).toBe('failed');
    });

    it("carries the database's reason in the outcome and logs the failure once", async () => {
        const { LogError } = await import('@memberjunction/core');
        vi.mocked(LogError).mockClear();
        rowFactory.insertSucceeds = false;
        mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });

        const outcome = await GeoCodeSyncService.Instance.Sync(entity(info, [UPPER]), user, MAPPINGS, new Map());

        expect(outcome.Status).toBe('failed');
        expect(outcome.Error).toContain('Violation of UNIQUE KEY constraint');
        expect(vi.mocked(LogError)).toHaveBeenCalledTimes(1);
    });

    it('still re-attempts a transient failure on an existing row', async () => {
        const record = entity(info, [UPPER]);
        const hash = ComputeGeoSourceHash(record, ['Country']);
        const index = GeoCodeSyncService.IndexExistingGeoCodes(info, [storedRow(LOWER, hash, 'failed', 1)]);

        const outcome = await GeoCodeSyncService.Instance.Sync(record, user, MAPPINGS, index);

        expect(outcome.Status).toBe('geocoded');
    });

    it('treats a permanently not-geocodable row with the same hash as settled', async () => {
        const record = entity(info, [UPPER]);
        const hash = ComputeGeoSourceHash(record, ['Country']);
        const index = GeoCodeSyncService.IndexExistingGeoCodes(info, [storedRow(LOWER, hash, 'failed', PERMANENT_SKIP_RETRY_COUNT)]);

        const outcome = await GeoCodeSyncService.Instance.Sync(record, user, MAPPINGS, index);

        expect(outcome.Status).toBe('skipped');
    });
});
