import { describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, EntityInfo, type CompositeKey, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJCompanyIntegrationRunEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { MemberJunctionConnector } from '../peer-sync/MemberJunctionConnector.js';
import { SchemaPlanner } from '../peer-sync/SchemaPlanner.js';
import type { PeerApplyBatchRequest, PeerApplyRecordResult, PeerRecordChangeEntry } from '../peer-sync/types.js';
import { RecordMapBatch } from '../RecordMapBatch.js';
import type { ICompanyIntegrationEntityMap } from '../entity-types.js';

const local = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const remote = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const entityID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const integrationID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const mapName = 'MJ: Company Integration Record Maps';
const watermarkName = 'MJ: Company Integration Sync Watermarks';
const changedAt = '2026-10-14T12:00:00.000Z';
const entityMap: ICompanyIntegrationEntityMap = {
    ID: 'map', Entity: 'Contacts', EntityID: entityID, CompanyIntegrationID: integrationID, ExternalObjectName: 'Contacts',
    ExternalObjectLabel: null, Status: 'Active', SyncEnabled: true, SyncDirection: 'Push', Priority: 1,
    MatchStrategy: null, ConflictResolution: 'SourceWins', DeleteBehavior: 'DoNothing', Configuration: null, Get: () => null,
};

function pair(source: string, destination: string | null, status: PeerApplyRecordResult['Status'] = 'Updated'): PeerApplyRecordResult {
    return { SourceRecordID: source, DestinationRecordID: destination, Status: status, MatchedBy: null, ErrorMessage: null, ConflictingFields: [] };
}

function mapping(key: string, source: string, destination: string) {
    return { ID: key, CompanyIntegrationID: integrationID, EntityID: entityID, EntityRecordID: source, ExternalSystemRecordID: destination };
}

function contacts(user: UserInfo) {
    const info = new EntityInfo({
        ID: entityID, Name: 'Contacts', SchemaName: 'crm', BaseTable: 'Contact', BaseView: 'vwContacts',
        Fields: [{ ID: 'contact-pk', EntityID: entityID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
    });
    vi.spyOn(info, 'GetUserPermisions').mockReturnValue({
        ID: 'permission', User: user, Entity: info, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(info, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');
    return info;
}

function fixture(results: PeerApplyRecordResult[]) {
    const user = { ID: local, Name: 'Sync user' } as UserInfo;
    const info = contacts(user);
    const changes: PeerRecordChangeEntry[] = results.map((r, i) => ({
        ID: 'change-' + String(i).padStart(5, '0'), EntityID: entityID, EntityName: 'Contacts', RecordID: r.SourceRecordID,
        Type: 'Update', Source: 'Internal', ChangedAt: changedAt, ChangesJSON: null, FullRecordJSON: null,
    }));
    const rows: ReturnType<typeof mapping>[] = [];
    const reads: RunViewParams[] = [];
    const events: string[] = [];
    const saved: ReturnType<typeof mapping>[] = [];
    const watermarks: Array<{ WatermarkValue: string; RecordsSynced: number }> = [];
    const failure = { read: false, scalar: false, load: false, saveAt: -1, watermark: false, cursorRead: false, cursorLoad: false };
    return { user, info, changes, rows, reads, events, saved, watermarks, failure };
}

type Fixture = ReturnType<typeof fixture>;

function fixtureReader({ user, changes, rows, reads, failure, watermarks }: Fixture, platform: 'sqlserver' | 'postgresql') {
    return vi.fn(async (params: RunViewParams, current: UserInfo) => {
        expect(current).toBe(user);
        if (params.EntityName === 'MJ: Record Changes') return { Success: true, Results: changes };
        if (params.EntityName === watermarkName) {
            if (failure.cursorRead) return { Success: false, Results: [], ErrorMessage: 'watermark read refused' };
            const prior = watermarks.at(-1);
            return { Success: true, Results: prior ? [{ ID: 'cursor', ...prior }] : [] };
        }
        expect(params.EntityName).toBe(mapName);
        reads.push(params);
        if (failure.read || (failure.scalar && params.MaxRows === 1)) {
            return { Success: false, Results: [], ErrorMessage: 'read refused' };
        }
        // Simulate case/accent-insensitive and binary comparisons. A scalar read observes earlier saves.
        const literals = Array.from(String(params.ExtraFilter).matchAll(/'((?:''|[^'])*)'/g), m => m[1].replaceAll("''", "'"));
        expect(literals.slice(0, 2)).toEqual([integrationID, entityID]);
        const key = (value: string) => platform === 'sqlserver'
            ? value.toLowerCase().trimEnd().normalize('NFD').replace(/\p{Mark}/gu, '')
            : value;
        const keys = new Set(literals.slice(2).map(key));
        const matches = rows.filter(row => keys.has(key(row.ExternalSystemRecordID)));
        return { Success: true, Results: matches.slice(0, params.MaxRows ?? matches.length).map(row => ({ ...row })) };
    });
}

function watermarkEntity({ failure, events, watermarks }: Fixture) {
    const wm = {
        WatermarkValue: '', RecordsSynced: 0, NewRecord: () => true,
        InnerLoad: async () => !failure.cursorLoad,
        LatestResult: { CompleteMessage: 'watermark refused' },
        Save: async () => {
            if (failure.watermark) return false;
            events.push('cursor');
            watermarks.push({ WatermarkValue: wm.WatermarkValue, RecordsSynced: wm.RecordsSynced });
            return true;
        },
    };
    return wm;
}

function fixtureWriter(state: Fixture) {
    const { user, failure, events, rows, saved } = state;
    return vi.fn(async (name: string, current: UserInfo) => {
        expect(current).toBe(user);
        if (name === watermarkName) return watermarkEntity(state);
        expect(name).toBe(mapName);
        const record = {
            ID: '', CompanyIntegrationID: '', EntityID: '', ExternalSystemRecordID: '', EntityRecordID: '',
            LatestResult: { CompleteMessage: 'map refused' },
            NewRecord: () => { record.ID = 'insert-' + rows.length; return true; },
            InnerLoad: async (pk: CompositeKey) => {
                const previous = rows.find(row => UUIDsEqual(row.ID, String(pk.KeyValuePairs[0].Value)));
                if (!previous || failure.load) return false;
                Object.assign(record, previous);
                return true;
            },
            Save: async () => {
                await Promise.resolve();
                if (saved.length === failure.saveAt) return false;
                const { ID, CompanyIntegrationID, EntityID, ExternalSystemRecordID, EntityRecordID } = record;
                const row = { ID, CompanyIntegrationID, EntityID, ExternalSystemRecordID, EntityRecordID };
                const index = rows.findIndex(entry => UUIDsEqual(entry.ID, ID));
                rows[index < 0 ? rows.length : index] = row;
                saved.push(row);
                events.push(EntityRecordID);
                return true;
            },
        };
        return record;
    });
}

/** Drive RunPipeline all the way through schema planning, coalescing and the actual RunView objects. */
function peer(results: PeerApplyRecordResult[], platform: 'sqlserver' | 'postgresql' = 'sqlserver') {
    const state = fixture(results);
    const { info, user, events } = state;
    const runView = fixtureReader(state, platform);
    const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
    Object.defineProperties(provider, {
        PlatformKey: { value: platform }, Entities: { value: [info] }, EntityByName: { value: () => info },
        EntityByID: { value: () => info }, GetEntityObject: { value: fixtureWriter(state) }, RunView: { value: runView },
    });
    const count = (status: PeerApplyRecordResult['Status']) => results.filter(r => r.Status === status).length;
    const apply = vi.fn(async (req: PeerApplyBatchRequest) => {
        expect(req.Changes.map(c => c.SourceRecordID)).toEqual(results.map(r => r.SourceRecordID));
        events.push('remote');
        return { PairingID: req.PairingID, EntityName: req.EntityName, Results: results, CreatedCount: count('Created'),
            UpdatedCount: count('Updated'), DeletedCount: count('Deleted'), ErrorCount: count('Error'),
            SkippedCount: count('Skipped'), QuarantinedCount: count('Quarantined'), ConflictCount: count('Conflict') };
    });
    const connector = new MemberJunctionConnector({
        LocalInstanceID: local, LocalMJCoreVersion: '6.3.0', MetadataProvider: provider, RunViewProvider: provider,
        Transport: {
            GetManifest: vi.fn().mockResolvedValue({ InstanceID: remote, MJCoreVersion: '6.3.0' }),
            GetSchemaFingerprint: vi.fn().mockResolvedValue([new SchemaPlanner().BuildEntityFingerprint(info)]),
            ApplyChangeBatch: apply, FlushDeferredForeignKeys: vi.fn().mockResolvedValue({ errorCount: 0, errors: [], updatedCount: 0 }),
            FetchChangeBatch: vi.fn(), PreviewSchemaPlan: vi.fn(), NotifyChangeBatch: vi.fn(),
        },
    });
    const run = () => connector.RunPipeline({
        CompanyIntegration: { ID: integrationID, Configuration: JSON.stringify({ BatchSize: results.length }) } as MJCompanyIntegrationEntity,
        Run: { ID: 'run' } as MJCompanyIntegrationRunEntity, ContextUser: user, EntityMaps: [entityMap],
        FieldMapsByEntityMapID: new Map(), FullSync: false,
    });
    return { ...state, run, connector, runView };
}

describe('Outbound peer record maps', () => {
    it.each(['sqlserver', 'postgresql'] as const)('reads 500 unchanged pairs once per chunk on %s and repeats safely', async platform => {
        const pairs = Array.from({ length: 500 }, (_, i) => pair(i ? 'local-' + i : local.toUpperCase(), 'remote-' + i));
        const p = peer(pairs, platform);
        p.rows.push(...pairs.map((r, i) => mapping('m-' + i, i ? r.SourceRecordID : local, 'remote-' + i)).reverse());
        await p.run();
        const expected = Math.ceil(pairs.length / RecordMapBatch.ChunkSize);
        expect(p.reads).toHaveLength(expected);
        expect(p.reads[0]).toMatchObject({
            Fields: ['ID', 'ExternalSystemRecordID', 'EntityRecordID'], IgnoreMaxRows: true, BypassCache: true,
            ResultType: 'simple', SkipTotalRowCount: true,
        });
        expect(p.reads[0].ExtraFilter).toContain(platform === 'sqlserver' ? "[ExternalSystemRecordID] IN (N'remote-0'" : '"ExternalSystemRecordID" IN (\'remote-0\'');
        expect(p.watermarks).toEqual([{ WatermarkValue: JSON.stringify({ ChangedAt: changedAt, ChangeID: 'change-00499' }), RecordsSynced: 500 }]);
        await p.run();
        expect(p.reads).toHaveLength(2 * expected);
        expect(p.saved).toEqual([]);
        expect(p.runView.mock.calls.every(([params]) => params.SkipTotalRowCount)).toBe(true);
    });

    it('chunks the overflow, binds the local provider when a separate reader was not supplied and leaves no cross-run cache', async () => {
        const pairs = Array.from({ length: RecordMapBatch.ChunkSize + 1 }, (_, i) => pair('local-' + i, 'remote-' + i));
        const p = peer(pairs);
        p.connector.ConfigureDependencies({ RunViewProvider: undefined });
        p.rows.push(...pairs.map((r, i) => mapping('m-' + i, r.SourceRecordID, 'remote-' + i)));
        await p.run();
        expect(p.reads).toHaveLength(2);
        expect(p.saved).toHaveLength(0);
    });

    it('preserves write direction and order, resolves duplicate destinations against prior writes and counts refusals', async () => {
        const p = peer([
            pair('old', 'same'), pair('new', "Ω'new", 'Created'), pair('first', 'twice'), pair('changed', 'target'),
            pair('last', 'twice'), pair('deleted', 'gone', 'Deleted'), pair('ignored', 'skip', 'Skipped'),
            pair('conflict', 'blocked', 'Conflict'), pair('quarantined', 'x', 'Quarantined'), pair('missing', null),
        ]);
        p.rows.push(mapping('map-1', 'old', 'same'), mapping('map-2', 'prior', 'target'));
        const result = await p.run();
        expect(result).toMatchObject({ Success: false, RecordsErrored: 1, RecordsSkipped: 2, RecordsDeleted: 1 });
        expect(p.saved).toEqual([
            mapping('insert-2', 'new', "Ω'new"), mapping('insert-3', 'first', 'twice'),
            mapping('map-2', 'changed', 'target'), mapping('insert-3', 'last', 'twice'),
        ]);
        expect(p.events).toEqual(['remote', 'new', 'first', 'changed', 'last', 'cursor']);
        expect(p.watermarks[0].RecordsSynced).toBe(10);
        expect(p.reads.some(r => String(r.ExtraFilter).includes("N'Ω''new'"))).toBe(true);
    });

    it('lets the database resolve an existing external key whose stored spelling differs on SQL Server', async () => {
        const p = peer([pair('local', 'Aa|BB'), pair('final', 'aa|bb')]);
        p.rows.push(mapping('original', 'other', 'aA|Bb'));
        await p.run();
        expect(p.saved).toEqual([mapping('original', 'local', 'aA|Bb'), mapping('original', 'final', 'aA|Bb')]);
        expect(p.reads.every(r => r.SkipTotalRowCount && r.BypassCache)).toBe(true);
    });

    it('re-reads ambiguous text keys in order when the database treats accents as equivalent', async () => {
        const p = peer([pair('first', 'Café'), pair('next', 'Cafe')]);
        await p.run();
        expect(p.rows).toEqual([mapping('insert-0', 'next', 'Café')]);
        expect(p.events).toEqual(['remote', 'first', 'next', 'cursor']);
    });

    it('does not treat a refused scalar disambiguation read as an insert', async () => {
        const p = peer([pair('source', 'lower')]);
        p.rows.push(mapping('existing', 'other', 'LOWER'));
        p.failure.scalar = true;
        await expect(p.run()).rejects.toThrow(/read refused/);
        expect(p.events).toEqual(['remote']);
    });

    it('retains the injected reader and never falls back to another connection', async () => {
        const p = peer([pair('source', 'destination')]);
        const reader: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
        const read = vi.fn(p.runView);
        Object.defineProperty(reader, 'RunView', { value: read });
        p.connector.ConfigureDependencies({ RunViewProvider: reader });
        await p.run();
        expect(read).toHaveBeenCalledTimes(4);
        expect(p.saved).toEqual([mapping('insert-0', 'source', 'destination')]);
    });

    it('leaves the previous cursor and count untouched when the next watermark cannot load', async () => {
        const p = peer([pair('source', 'destination')]);
        await p.run();
        p.failure.cursorLoad = true;
        await expect(p.run()).rejects.toThrow(/load peer push watermark/);
        expect(p.watermarks).toHaveLength(1);
        expect(p.watermarks[0].RecordsSynced).toBe(1);
        expect(p.saved).toHaveLength(1);
    });

    it('keeps case-sensitive external text and composite keys distinct on PostgreSQL', async () => {
        const p = peer([pair('A|1', 'Aa|BB'), pair('B|2', 'aa|bb'), pair('C|3', 'Aa|Bb')], 'postgresql');
        p.rows.push(mapping('original', 'X|2', 'aa|bb'));
        await p.run();
        expect(p.rows).toEqual([mapping('original', 'B|2', 'aa|bb'), mapping('insert-1', 'A|1', 'Aa|BB'), mapping('insert-2', 'C|3', 'Aa|Bb')]);
    });

    it('preserves successful mappings but holds the cursor when the remote reports an error', async () => {
        const p = peer([pair('source', 'destination'), pair('rejected', 'x', 'Error')]);
        expect((await p.run()).Success).toBe(false);
        expect(p.events).toEqual(['remote', 'source']);
        expect(p.watermarks).toEqual([]);
    });

    it.each(['read', 'load', 'watermark', 'cursorRead'] as const)('propagates a failed %s without advancing the cursor', async operation => {
        const p = peer([pair('source', 'remote')]);
        p.rows.push(mapping('existing', 'old', 'remote'));
        p.failure[operation] = true;
        await expect(p.run()).rejects.toThrow(/refused|load/i);
        expect(p.watermarks).toEqual([]);
        if (operation !== 'watermark') expect(p.saved).toEqual([]);
    });

    it('repairs an interrupted local write on replay without rewriting an already successful pair', async () => {
        const results = [pair('one', 'A', 'Created'), pair('two', 'B', 'Created')];
        const p = peer(results);
        p.failure.saveAt = 1;
        await expect(p.run()).rejects.toThrow(/map refused/);
        expect(p.watermarks).toEqual([]);
        expect(p.events).toEqual(['remote', 'one']);
        results.forEach(r => { r.Status = 'Updated'; });
        p.failure.saveAt = -1;
        await p.run();
        expect(p.events).toEqual(['remote', 'one', 'remote', 'two', 'cursor']);
        expect(p.rows).toEqual([mapping('insert-0', 'one', 'A'), mapping('insert-1', 'two', 'B')]);
        expect(p.watermarks[0].RecordsSynced).toBe(2);
    });
});
