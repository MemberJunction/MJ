/**
 * `FetchContext.RequestedSourceFields` reaches the connector on every page of a pull (MJ#6171).
 *
 * The field was on the public connector contract and nothing set it. Every connector that read it saw
 * `undefined`, fell back to its built-in property list, and never asked the vendor for a mapped custom
 * property. An unset optional field looks exactly like one that is not needed, so nothing failed.
 *
 * Asking for a field also makes it ARRIVE, so these check what the pull then does with it: what is
 * written, which row it is written to, and what lands in the overflow column.
 *
 * The first half drives the REAL engine through its public `RunSync()` with a fake connector and mocked
 * RunView/Metadata, the harness of IntegrationEngine.fetch-integrity.test.ts. The second half covers the
 * pure collector's edge cases.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CompositeKey, UserInfo } from '@memberjunction/core';
import type { ICompanyIntegrationFieldMap } from '../entity-types.js';
import {
    BaseIntegrationConnector, type ConnectionTestResult, type ExternalFieldSchema, type ExternalObjectSchema,
    type FetchBatchResult, type FetchContext,
} from '../BaseIntegrationConnector.js';
import type { ExternalRecord } from '../types.js';
import { ConnectorFactory } from '../ConnectorFactory.js';
import { IntegrationEngine } from '../IntegrationEngine.js';
import { PartitionKeyForIdentity, PartitionRollupHash } from '../HashDiff.js';
import { CollectRequestedSourceFields, type RequestableFieldMap } from '../RequestedSourceFields.js';

/** What the mocked RunView/Metadata answer. Hoisted, because `vi.mock` factories run before this file's body. */
const state = vi.hoisted(() => ({
    FieldMaps: [] as object[],
    EntityMap: {} as object,
    CompanyIntegration: {} as object,
    /** The run reads its configuration once; every later read of the same entities is an ordinary one. */
    ConfigurationRead: false,
    /** Rows already in the destination, and the record maps that point at them. */
    Contacts: [] as Array<Record<string, string>>,
    RecordMaps: [] as Array<{ ExternalSystemRecordID: string; EntityRecordID: string }>,
    /** Every `Set(field, value)` the engine made on a Contacts row. */
    Written: [] as Array<[string, unknown]>,
    /** The key of every existing Contacts row the engine loaded in order to update it. */
    Loaded: [] as string[],
    /** The system columns the Contacts table has beyond the overflow column. */
    ContactFields: [] as Array<{ Name: string }>,
    /** The watermark row, kept so that a second run in one test sees what the first one saved. */
    Watermark: null as object | null,
}));

/** Progress artifacts are real files. The engine syncs without them when the store cannot be opened. */
vi.mock('@memberjunction/integration-progress-artifacts', async () => ({
    ...await vi.importActual<typeof import('@memberjunction/integration-progress-artifacts')>('@memberjunction/integration-progress-artifacts'),
    IntegrationProgressEmitter: class { constructor() { throw new Error('no artifact store in this test'); } },
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');

    const createEntity = (entityName: string) => {
        const data: Record<string, unknown> = { ID: 'generated-id' };
        const isContact = entityName === 'Contacts';
        const entity = {
            NewRecord: () => undefined,
            Save: async () => {
                if (entityName === 'MJ: Company Integration Sync Watermarks') state.Watermark = entity;
                return true;
            },
            Delete: async () => true,
            InnerLoad: async (key: CompositeKey) => {
                if (isContact) state.Loaded.push(String(key.KeyValuePairs[0].Value));
                return true;
            },
            Get: (field: string) => data[field],
            Set: (field: string, value: unknown) => {
                data[field] = value;
                if (isContact) state.Written.push([field, value]);
            },
            ID: 'generated-id',
            Dirty: true,
            Fields: isContact ? [{ Name: '__mj_integration_CustomOverflow' }, ...state.ContactFields] : [],
            PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'generated-id' }] },
        };
        return entity;
    };
    /** Evaluates the one filter shape MatchEngine writes: `"A" = 'x' AND "B" = 'y'`, OR-ed per record. */
    const matches = (row: Record<string, string>, filter: string) => filter.split(' OR ').some(clause =>
        [...clause.matchAll(/"(\w+)" = N?'([^']*)'/g)].every(([, field, value]) => row[field] === value));
    const read = async (params: { EntityName: string; ExtraFilter?: string }) => {
        const filter = params.ExtraFilter ?? '';
        const rows: Record<string, object[]> = {
            'MJ: Company Integration Field Maps': state.FieldMaps,
            'MJ: Company Integration Record Maps': state.RecordMaps.filter(m => filter.includes(`'${m.ExternalSystemRecordID}'`)),
            'MJ: Company Integration Sync Watermarks': state.Watermark ? [state.Watermark] : [],
            'Contacts': state.Contacts.filter(row => matches(row, filter)),
        };
        return { Success: true, Results: rows[params.EntityName] ?? [] };
    };
    class MockRunView {
        RunView = read;
        /** The run-configuration batch reads these four entities, in this order; any other batch fans out to `read`. */
        async RunViews(params: Array<{ EntityName: string }>) {
            if (params.some(p => p.EntityName === 'MJ: Company Integration Entity Maps') && !state.ConfigurationRead) {
                state.ConfigurationRead = true;
                return [
                    { Success: true, Results: [state.CompanyIntegration] },
                    { Success: true, Results: [state.EntityMap] },
                    { Success: true, Results: [{ ID: 'int-1', Name: 'Test', ClassName: 'TestConnector', Get: () => null }] },
                    { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
                ];
            }
            return Promise.all(params.map(read));
        }
    }
    const entities = [{ Name: 'Contacts', PrimaryKeys: [{ Name: 'ID' }], FirstPrimaryKey: { Name: 'ID' }, get Fields() { return state.ContactFields; } }];
    class MockMetadata {
        static Provider = {
            ...createOwnershipProviderSurface(),
            BeginTransaction: async () => undefined,
            CommitTransaction: async () => undefined,
            RollbackTransaction: async () => undefined,
            Entities: entities,
            EntityByName: (name: string) => entities.find(e => e.Name === name),
            GetEntityObject: async (name: string) => createEntity(name),
        };
        Entities = entities;
        EntityByName(name: string) { return entities.find(e => e.Name === name); }
        async GetEntityObject(name: string) { return createEntity(name); }
    }
    return { ...actual, RunView: MockRunView, Metadata: MockMetadata };
});

const USER = { ID: 'user-1' } as UserInfo;

/** An active pull map of `source`, with any part overridden. */
function fieldMap(source: string | null, overrides: Partial<ICompanyIntegrationFieldMap> = {}): RequestableFieldMap {
    const map: Partial<ICompanyIntegrationFieldMap> = {
        SourceFieldName: source as string,       // a blank row can carry NULL here whatever the type says
        DestinationFieldName: overrides.DestinationFieldName ?? source ?? 'Unnamed',
        Direction: 'SourceToDest',
        Status: 'Active',
        TransformPipeline: null,
        IsKeyField: false,
        Priority: 0,
        ...overrides,
    };
    return map as ICompanyIntegrationFieldMap;
}

const pipeline = (...steps: object[]): string => JSON.stringify(steps);
const custom = (Expression: string): string => pipeline({ Type: 'custom', Config: { Expression } });
const record = (id: string, fields: Record<string, unknown> = { email: `${id}@example.org` }): ExternalRecord =>
    ({ ExternalID: id, ObjectType: 'contacts', Fields: fields, IsDeleted: false });

/** What the connector was handed on one call. The list is copied when the call arrives, so later mutation cannot hide. */
interface SeenFetch {
    Cursor: string | undefined;
    Requested: string[] | undefined;
}

type FetchScript = (ctx: FetchContext, call: number) => FetchBatchResult;

/** A connector that answers each fetch from a script and records what it was asked for. */
class ScriptedConnector extends BaseIntegrationConnector {
    public readonly Seen: SeenFetch[] = [];

    constructor(private readonly script: FetchScript) { super(); }

    public async TestConnection(): Promise<ConnectionTestResult> { return { Success: true, Message: 'ok' }; }
    public async DiscoverObjects(): Promise<ExternalObjectSchema[]> { return []; }
    public async DiscoverFields(): Promise<ExternalFieldSchema[]> { return []; }

    public async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
        this.Seen.push({ Cursor: ctx.CurrentCursor, Requested: ctx.RequestedSourceFields?.slice() });
        return this.script(ctx, this.Seen.length);
    }

    /** Keeps retry pacing at 1ms. */
    public override ExtractRetryAfterMs(): number { return 1; }
}

/**
 * A vendor that returns only the properties it is asked for. It knows its own names whatever the case, and
 * answers under the vendor's spelling and the requested one, as the HubSpot connector does.
 */
function selectiveVendor(row: Record<string, unknown>): FetchScript {
    return ctx => {
        const fields: Record<string, unknown> = {};
        for (const requested of ctx.RequestedSourceFields ?? []) {
            const own = Object.keys(row).find(name => name.toLowerCase() === requested.trim().toLowerCase());
            if (own !== undefined) fields[own] = fields[requested] = row[own];
        }
        return { Records: [record('ext-1', fields)], HasMore: false };
    };
}

/** Drives one full pull through `RunSync`, answering each fetch with `Fetch`. */
async function pull(options: {
    FieldMaps: RequestableFieldMap[];
    Fetch?: FetchScript;
    Configuration?: Record<string, unknown>;
    Excluded?: string[];
    DeleteBehavior?: 'DoNothing' | 'SoftDelete';
}) {
    state.ConfigurationRead = false;
    state.FieldMaps = options.FieldMaps;
    state.EntityMap = {
        ID: 'em-1', CompanyIntegrationID: 'ci-1', EntityID: 'entity-1', Entity: 'Contacts',
        ExternalObjectName: 'contacts', ConflictResolution: 'SourceWins', DeleteBehavior: options.DeleteBehavior ?? 'DoNothing',
        Configuration: options.Configuration ? JSON.stringify(options.Configuration) : null,
        Get: (field: string) => (field === 'ID' ? 'em-1' : null),
    };
    const connector = new ScriptedConnector(options.Fetch ?? (() => ({ Records: [record('1')], HasMore: false })));
    vi.spyOn(ConnectorFactory, 'Resolve').mockReturnValue(connector);
    const engine = new IntegrationEngine();
    vi.spyOn(engine, 'ResolveExcludedSourceNames').mockReturnValue(new Set(options.Excluded ?? []));
    const result = await engine.RunSync('ci-1', USER, 'Manual', undefined, undefined, { FullSync: false });
    return { seen: connector.Seen, result };
}

/** The last value written to one Contacts column, or undefined when it was never written. */
const written = (field: string): unknown => state.Written.filter(([name]) => name === field).at(-1)?.[1];
const writtenFields = (): string[] => state.Written.map(([name]) => name);
/** The overflow column of the written row, parsed. */
const overflow = (): Record<string, unknown> => JSON.parse(String(written('__mj_integration_CustomOverflow') ?? '{}'));

function resetState(): void {
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
    Object.assign(state, { Contacts: [], RecordMaps: [], Written: [], Loaded: [], ContactFields: [], Watermark: null });
    state.CompanyIntegration = {
        ID: 'ci-1', IntegrationID: 'int-1', Configuration: '{}',
        Get: (field: string) => (field === 'ID' ? 'ci-1' : null),
    };
}

function restoreMocks(): void {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
}

describe('IntegrationEngine: RequestedSourceFields on the fetch context', () => {
    beforeEach(resetState);
    afterEach(restoreMocks);

    it('carries the mapped source fields, key fields included', async () => {
        const { seen, result } = await pull({
            FieldMaps: [
                fieldMap('orgCode', { IsKeyField: true }), fieldMap('memberNo', { IsKeyField: true }), fieldMap('custom_tier'),
            ],
        });

        expect(seen).toEqual([{ Cursor: undefined, Requested: ['orgCode', 'memberNo', 'custom_tier'] }]);
        expect(result.RecordsCreated).toBe(1);
    });

    it('lets a vendor that returns only what it is asked for deliver a mapped field and a combine source', async () => {
        const { result } = await pull({
            FieldMaps: [
                fieldMap('tier', { DestinationFieldName: 'Tier' }),
                fieldMap('first', {
                    DestinationFieldName: 'FullName',
                    TransformPipeline: pipeline({ Type: 'combine', Config: { SourceFields: ['first', 'last'], Separator: ' ' } }),
                }),
            ],
            Fetch: selectiveVendor({ tier: 'Gold', first: 'Ada', last: 'Lovelace', unrelated: 'x' }),
        });

        expect(result.RecordsCreated).toBe(1);
        expect(written('Tier')).toBe('Gold');
        expect(written('FullName')).toBe('Ada Lovelace');
    });

    describe('a connector that edits the list it is handed', () => {
        const mapped = [fieldMap('email'), fieldMap('custom_tier')];
        const unnamed = [fieldMap('  ')];
        const pushOwn = (ctx: FetchContext) => { ctx.RequestedSourceFields?.push('junk'); ctx.RequestedSourceFields?.sort().reverse(); };
        const fillUnset = (ctx: FetchContext) => { ctx.RequestedSourceFields ??= ['vendorDefault']; };
        const cases = [
            { list: 'a set list', FieldMaps: mapped, Edit: pushOwn, Requested: ['email', 'custom_tier'] },
            { list: 'an unset list', FieldMaps: unnamed, Edit: fillUnset, Requested: undefined },
        ];

        it.each(cases.flatMap(c => ['on', 'off'].map(prefetch => ({ ...c, prefetch }))))(
            'does not change what later pages ask for: $list, prefetch $prefetch', async ({ prefetch, FieldMaps, Edit, Requested }) => {
                vi.stubEnv('MJ_INTEGRATION_PREFETCH', prefetch);
                const { seen, result } = await pull({
                    FieldMaps,
                    Fetch: (ctx, call) => {
                        Edit(ctx);
                        const Records = [record(String(call))];
                        return call < 3 ? { Records, HasMore: true, NextCursor: `page-${call + 1}` } : { Records, HasMore: false };
                    },
                });

                expect(seen).toEqual([
                    { Cursor: undefined, Requested }, { Cursor: 'page-2', Requested }, { Cursor: 'page-3', Requested },
                ]);
                expect(result.RecordsCreated).toBe(3);
            });

        it.each(cases)('does not change what a retry asks for: $list', async ({ FieldMaps, Edit, Requested }) => {
            const { seen, result } = await pull({
                FieldMaps,
                Fetch: (ctx, call) => {
                    Edit(ctx);
                    if (call === 1) throw new Error('429 Too Many Requests');
                    return { Records: [record('1')], HasMore: false };
                },
            });

            expect(seen.map(s => s.Requested)).toEqual([Requested, Requested]);
            expect(result.RecordsCreated).toBe(1);
        });
    });

    it('adds the record filter and source delete fields, which need no field map', async () => {
        const { seen } = await pull({
            FieldMaps: [fieldMap('email')],
            Configuration: {
                recordFilter: [{ field: 'accountType', notIn: ['Heading'] }],
                sourceDeleteField: 'delete_flag', sourceDeleteValue: 1,
            },
        });

        expect(new Set(seen[0].Requested)).toEqual(new Set(['email', 'accountType', 'delete_flag']));
    });

    it('looks a padded name up exactly as it was requested, in a combine step and in the filter', async () => {
        const Fetch: FetchScript = ctx => ({
            // Answers under the requested name only, so a trimmed request would leave both lookups blank.
            Records: [record('ext-1', Object.fromEntries((ctx.RequestedSourceFields ?? []).map(
                name => [name, { first: 'Ada', last: 'Lovelace', kind: 'person' }[name.trim()]])))],
            HasMore: false,
        });
        const { seen, result } = await pull({
            FieldMaps: [fieldMap('first', {
                DestinationFieldName: 'FullName',
                TransformPipeline: pipeline({ Type: 'combine', Config: { SourceFields: ['first', ' last '], Separator: ' ' } }),
            })],
            Configuration: { recordFilter: [{ field: ' kind ', in: ['person'] }] },
            Fetch,
        });

        expect(seen[0].Requested).toEqual(['first', ' last ', ' kind ']);
        expect(result).toMatchObject({ RecordsCreated: 1, RecordsSkipped: 0 });
        expect(written('FullName')).toBe('Ada Lovelace');
    });
});

describe('IntegrationEngine: what a pull does with the fields it asked for', () => {
    beforeEach(resetState);
    afterEach(restoreMocks);

    it('keeps pull dependencies separate from writes and excluded aliases', async () => {
        const { seen, result } = await pull({
            FieldMaps: [
                fieldMap('legacy_tier', {
                    DestinationFieldName: 'Tier',
                    TransformPipeline: custom("fields.upgraded ? (fields)['tier'] ?? '' : value"),
                }),
                fieldMap('outbound', { DestinationFieldName: 'LocalOnly', Direction: 'DestToSource' }),
                fieldMap('Private_Note', { DestinationFieldName: 'Note' }),
            ],
            Configuration: {
                recordFilter: [{ field: 'outbound', in: ['stale'] }, { field: 'PRIVATE_NOTE', notIn: ['drop'] }],
            },
            Excluded: ['private_note'],
            Fetch: selectiveVendor({ legacy_tier: 'Silver', upgraded: true, tier: 'Gold', outbound: 'stale', private_note: 'secret' }),
        });

        expect(seen[0].Requested).toEqual(['legacy_tier', 'upgraded', 'tier', 'outbound', 'PRIVATE_NOTE']);
        expect(result.RecordsCreated).toBe(1);
        expect(written('Tier')).toBe('Gold');
        expect(writtenFields()).not.toContain('LocalOnly');
        expect(writtenFields()).not.toContain('Note');
        expect(Object.keys(overflow()).sort()).toEqual(['tier', 'upgraded']);
        expect(JSON.stringify(state.Written)).not.toMatch(/secret|stale/);
    });

    it.each(['private_note', 'Private_Note'])('still filters on an excluded field, spelled %s', async field => {
        const { result } = await pull({
            FieldMaps: [fieldMap('email')],
            Configuration: { recordFilter: [{ field, notIn: ['secret'] }] },
            Excluded: ['private_note'],
            Fetch: selectiveVendor({ email: 'a@example.org', private_note: 'secret' }),
        });

        expect(result).toMatchObject({ RecordsCreated: 0, RecordsSkipped: 1 });
        expect(state.Written).toEqual([]);
    });

    it('does not ask for an excluded field in any spelling', async () => {
        const { seen } = await pull({
            FieldMaps: [fieldMap('email'), fieldMap('preferences'), fieldMap('Preferences', { DestinationFieldName: 'P2' })],
            Excluded: ['preferences'],
        });

        expect(seen[0].Requested).toEqual(['email']);
    });

    it('does not let text inside a string literal into the request or the overflow column', async () => {
        const { seen } = await pull({
            FieldMaps: [fieldMap('email', { TransformPipeline: custom("value ?? 'fields.private_note'") })],
            Fetch: selectiveVendor({ email: 'a@example.org', private_note: 'secret' }),
        });

        expect(seen[0].Requested).toEqual(['email']);
        expect(overflow()).toEqual({});
    });

    describe('a nested answer to a flattened name', () => {
        const nested: FetchScript = () => ({
            Records: [record('ext-1', { profile: { city: 'NY', note: 'secret' } })], HasMore: false,
        });

        it.each(['profile_note', ' PROFILE_NOTE '])('excludes nested siblings after flattening (excluded as "%s")', async excluded => {
            const { seen } = await pull({
                FieldMaps: [fieldMap('profile_city', { DestinationFieldName: 'City' }), fieldMap('profile_note', { DestinationFieldName: 'Note' })],
                Excluded: [excluded],
                Fetch: nested,
            });

            expect(seen[0].Requested).toEqual(['profile_city']);
            expect(written('City')).toBe('NY');
            expect(writtenFields()).not.toContain('Note');
            expect(JSON.stringify(state.Written)).not.toContain('secret');
        });

        it('keeps an unmapped excluded nested sibling out of overflow', async () => {
            await pull({
                FieldMaps: [fieldMap('profile_city', { DestinationFieldName: 'City' })],
                Excluded: ['profile_note'],
                Fetch: nested,
            });

            expect(written('City')).toBe('NY');
            expect(overflow()).toEqual({});
        });
    });

    it('keeps a second spelling of a push-only field out of overflow', async () => {
        const { seen } = await pull({
            FieldMaps: [fieldMap('email'), fieldMap('outbound', { DestinationFieldName: 'LocalOnly', Direction: 'DestToSource' })],
            Configuration: { recordFilter: [{ field: 'Outbound', in: ['stale'] }] },
            Fetch: selectiveVendor({ email: 'a@example.org', outbound: 'stale' }),
        });

        expect(seen[0].Requested).toEqual(['email', 'Outbound']);
        expect(written('email')).toBe('a@example.org');
        expect(overflow()).toEqual({});
        expect(JSON.stringify(state.Written)).not.toContain('stale');
    });

    it.each([
        ['COALESCE(value, fields).tier', { tier: 'Gold' }, ['legacy', 'tier'], 'Gold'],
        ['(fields && fields.tags).length', { tags: ['a', 'b'], length: 99 }, ['legacy', 'tags'], 2],
    ])('asks for exactly what %s reads, and writes its result', async (expression, row, requested, expected) => {
        const { seen } = await pull({
            FieldMaps: [fieldMap('legacy', { DestinationFieldName: 'Result', TransformPipeline: custom(expression) })],
            Fetch: selectiveVendor(row),
        });

        expect(seen[0].Requested).toEqual(requested);
        expect(written('Result')).toBe(expected);
    });

    it('tombstones a record whose delete flag flips while its mapped fields stay the same, in partition reconcile', async () => {
        state.ContactFields = [{ Name: '__mj_integration_IsTombstoned' }];
        let gone = 0;
        const run = () => pull({
            FieldMaps: [fieldMap('email')],
            Configuration: { partitionReconcile: true, sourceDeleteField: 'gone', sourceDeleteValue: 1 },
            DeleteBehavior: 'SoftDelete',
            Fetch: () => ({ Records: [record('ext-1', { email: 'a@example.org', gone })], HasMore: false }),
        });

        expect((await run()).result.RecordsCreated).toBe(1);
        expect(written('__mj_integration_IsTombstoned')).toBe(false);
        state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];

        // Nothing changed: the partition is skipped, so the next result comes from the flag alone.
        state.Written = [];
        expect((await run()).result).toMatchObject({ RecordsProcessed: 1, RecordsSkipped: 1 });
        expect(state.Written).toEqual([]);

        gone = 1;
        expect((await run()).result.RecordsUpdated).toBe(1);
        expect(state.Loaded).toEqual(['linked']);
        expect(written('__mj_integration_IsTombstoned')).toBe(true);

        gone = 0;
        expect((await run()).result.RecordsUpdated).toBe(1);
        expect(written('__mj_integration_IsTombstoned')).toBe(false);
    });

    describe('partition reconcile with a source delete flag', () => {
        const run = (gone: Record<string, number>, partitionCount?: number) => pull({
            FieldMaps: [fieldMap('email')],
            Configuration: { partitionReconcile: true, partitionCount, sourceDeleteField: 'gone', sourceDeleteValue: 1 },
            DeleteBehavior: 'SoftDelete',
            Fetch: () => ({ Records: Object.entries(gone).map(([id, flag]) => record(id, { email: 'same@example.org', gone: flag })), HasMore: false }),
        });
        const tombstones = () => state.Written.filter(([name]) => name === '__mj_integration_IsTombstoned').map(([, value]) => value);

        beforeEach(() => {
            state.ContactFields = [{ Name: '__mj_integration_IsTombstoned' }];
        });

        it('applies both when one record is deleted and its identical twin in the same partition is revived', async () => {
            await run({ A: 0, B: 1 }, 1);
            state.RecordMaps = [{ ExternalSystemRecordID: 'A', EntityRecordID: 'row-a' }, { ExternalSystemRecordID: 'B', EntityRecordID: 'row-b' }];
            state.Written = [];

            const { result } = await run({ A: 1, B: 0 }, 1);

            expect(result).toMatchObject({ RecordsUpdated: 2, RecordsSkipped: 0 });
            expect(state.Loaded).toEqual(['row-a', 'row-b']);
            expect(tombstones()).toEqual([true, false]);
        });

        it('applies a revival over a snapshot saved before rollups knew about deletion, then skips again', async () => {
            await run({ 'ext-1': 1 });
            state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];
            // That version hashed the mapped fields alone, so the deleted record rolled up exactly like a live one.
            const liveRollup = PartitionRollupHash([{ email: 'same@example.org' }], fields => fields);
            Object.assign(state.Watermark ?? {}, { WatermarkValue: JSON.stringify({ [PartitionKeyForIdentity('ext-1')]: liveRollup }) });
            state.Written = [];

            expect((await run({ 'ext-1': 0 })).result).toMatchObject({ RecordsUpdated: 1, RecordsSkipped: 0 });
            expect(state.Loaded).toEqual(['linked']);
            expect(tombstones()).toEqual([false]);

            expect((await run({ 'ext-1': 0 })).result).toMatchObject({ RecordsUpdated: 0, RecordsSkipped: 1 });
        });

        it('keeps the snapshot of a map with no delete flag valid', async () => {
            const plain = () => pull({ FieldMaps: [fieldMap('email')], Configuration: { partitionReconcile: true } });
            await plain();
            const stored = { [PartitionKeyForIdentity('1')]: PartitionRollupHash([{ email: '1@example.org' }], fields => fields) };

            expect(state.Watermark).toMatchObject({ WatermarkValue: JSON.stringify(stored) });
            expect((await plain()).result.RecordsSkipped).toBe(1);
        });
    });

    it('fetches and writes nothing for a map whose field maps are all push-only, without failing the run', async () => {
        const { seen, result } = await pull({
            FieldMaps: [fieldMap('outbound', { DestinationFieldName: 'LocalOnly', Direction: 'DestToSource' })],
        });

        expect(seen).toEqual([]);
        expect(state.Written).toEqual([]);
        expect(result.Errors).toEqual([]);
        expect(result).toMatchObject({ Success: true, RecordsProcessed: 0 });
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS'));
    });

    describe.each([
        ['streamed', {}],
        ['partition reconcile', { partitionReconcile: true }],
    ])('matching on a composite key (%s)', (_mode, Configuration) => {
        const key = (source: string, overrides: Partial<ICompanyIntegrationFieldMap> = {}) => fieldMap(source, { IsKeyField: true, ...overrides });
        const tier = fieldMap('tier', { DestinationFieldName: 'Tier' });

        beforeEach(() => {
            state.Contacts = [{ ID: 'other', org: 'A', member: '1' }, { ID: 'linked', org: 'A', member: '2' }];
        });

        it('updates the linked row, not the first row sharing half the key', async () => {
            state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];
            const { result } = await pull({
                FieldMaps: [key('org'), key('member'), tier], Configuration,
                Fetch: selectiveVendor({ org: 'A', tier: 'Gold' }),
            });

            expect(state.Loaded).toEqual(['linked']);
            expect(written('Tier')).toBe('Gold');
            expect(result.RecordsUpdated).toBe(1);
        });

        it('retains the link for an empty key component', async () => {
            state.Contacts = [{ ID: 'other', org: 'A', member: '' }, { ID: 'linked', org: 'A', member: '2' }];
            state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];
            const { result } = await pull({
                FieldMaps: [key('org'), key('member', { TransformPipeline: custom("value ?? ''") }), tier], Configuration,
                Fetch: selectiveVendor({ org: 'A', tier: 'Gold' }),
            });

            expect(state.Loaded).toEqual(['linked']);
            expect(written('Tier')).toBe('Gold');
            expect(result.RecordsUpdated).toBe(1);
        });

        it('retains the link when a key component with a default is excluded', async () => {
            state.Contacts = [{ ID: 'other', org: 'A', member: 'unknown' }, { ID: 'linked', org: 'A', member: '2' }];
            state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];
            const withDefault = pipeline({ Type: 'direct', Config: { DefaultValue: 'unknown' } });
            const { result } = await pull({
                FieldMaps: [key('org'), key('profile_member', { DestinationFieldName: 'member', TransformPipeline: withDefault }), tier], Configuration,
                Excluded: ['profile_member'],
                Fetch: () => ({ Records: [record('ext-1', { org: 'A', profile: { member: '2' }, tier: 'Gold' })], HasMore: false }),
            });

            expect(state.Loaded).toEqual(['linked']);
            expect(writtenFields()).not.toContain('member');
            expect(result.RecordsUpdated).toBe(1);
        });

        it('treats a push-only key part as missing, so the rest of the key matches nothing', async () => {
            state.RecordMaps = [{ ExternalSystemRecordID: 'ext-1', EntityRecordID: 'linked' }];
            await pull({
                FieldMaps: [key('org'), key('member', { Direction: 'DestToSource' }), tier], Configuration,
                Fetch: selectiveVendor({ org: 'A', member: '1', tier: 'Gold' }),
            });

            expect(state.Loaded).toEqual(['linked']);
        });

        it('adopts the row that matches the whole key', async () => {
            const { result } = await pull({
                FieldMaps: [key('org'), key('member'), tier], Configuration,
                Fetch: selectiveVendor({ org: 'A', member: '2', tier: 'Gold' }),
            });

            expect(state.Loaded).toEqual(['linked']);
            expect(result.RecordsUpdated).toBe(1);
        });

        it('creates a row when half a key arrives and no record map exists', async () => {
            const { result } = await pull({
                FieldMaps: [key('org'), key('member'), tier], Configuration,
                Fetch: selectiveVendor({ org: 'A', tier: 'Gold' }),
            });

            expect(state.Loaded).toEqual([]);
            expect(result.RecordsCreated).toBe(1);
        });
    });
});

describe('CollectRequestedSourceFields', () => {
    const collect = (...maps: RequestableFieldMap[]) => CollectRequestedSourceFields({ FieldMaps: maps });

    it('is undefined, never an empty array, when there is nothing to ask for', () => {
        expect(collect()).toBeUndefined();
        expect(collect(fieldMap(''), fieldMap(null))).toBeUndefined();
        expect(CollectRequestedSourceFields({ FieldMaps: [], RecordFilter: [], SourceDeleteField: null })).toBeUndefined();
    });

    it('takes pull and two-way maps, not inactive or push-only ones', () => {
        const combineElsewhere = pipeline({ Type: 'combine', Config: { SourceFields: ['other'], Separator: '' } });
        expect(collect(
            fieldMap('pulled'),
            fieldMap('both', { Direction: 'Both' }),
            fieldMap('pushed', { Direction: 'DestToSource', TransformPipeline: combineElsewhere }),
            fieldMap('off', { Status: 'Inactive', TransformPipeline: combineElsewhere }),
        )).toEqual(['pulled', 'both']);
    });

    it('skips blanks and removes duplicates, keeping the first position', () => {
        expect(collect(fieldMap('email'), fieldMap('name'), fieldMap('\t'), fieldMap(null), fieldMap('email')))
            .toEqual(['email', 'name']);
    });

    it('keeps surrounding spaces, because the value is looked up by the exact name', () => {
        expect(collect(fieldMap(' email '), fieldMap('email'))).toEqual([' email ', 'email']);
    });

    it('keeps the maps\' own spelling, including two that differ only in case', () => {
        expect(collect(fieldMap('Custom_Tier'), fieldMap('custom_tier'))).toEqual(['Custom_Tier', 'custom_tier']);
    });

    it('includes the fields combine and custom steps read, at any position in the pipeline', () => {
        expect(collect(fieldMap('first', {
            TransformPipeline: pipeline(
                { Type: 'coerce', Config: { TargetType: 'string' } },
                { Type: 'combine', Config: { SourceFields: ['first', ' last '], Separator: ' ' } },
                { Type: 'custom', Config: { Expression: "value + (fields)['suffix']" } },
            ),
        }))).toEqual(['first', ' last ', 'suffix']);
    });

    it('adds nothing for steps that see only the mapped value', () => {
        expect(collect(fieldMap('status', {
            TransformPipeline: pipeline(
                { Type: 'lookup', Config: { Map: { a: 'fields.x' }, Default: 'fields.y' } },
                { Type: 'split', Config: { Delimiter: ',', Index: 0 } },
                { Type: 'jsonpath', Config: { Path: '$.fields.z' } },
            ),
        }))).toEqual(['status']);
    });

    it.each([
        ['not JSON', '{oops'],
        ['not an array', '{"Type":"combine"}'],
        ['null step', '[null]'],
        ['steps without Config', '[{"Type":"combine"},{"Type":"custom"}]'],
        ['wrong Config types', '[{"Type":"combine","Config":{"SourceFields":"a"}},{"Type":"custom","Config":{"Expression":5}}]'],
        ['non-text source fields', '[{"Type":"combine","Config":{"SourceFields":[null,7,""]}}]'],
    ])('never throws on a malformed pipeline: %s', (_name, TransformPipeline) => {
        expect(collect(fieldMap('email', { TransformPipeline }))).toEqual(['email']);
    });

    it('drops excluded fields, except one the record filter tests before they are stripped', () => {
        expect(CollectRequestedSourceFields({
            FieldMaps: [fieldMap('email'), fieldMap('Blob'), fieldMap('Type'), fieldMap(' blob ')],
            RecordFilter: [{ Field: 'type', In: new Set(['A']) }],
            SourceDeleteField: 'Gone',
            ExcludedSourceNames: new Set(['blob', 'type', 'gone']),
        })).toEqual(['email', 'type']);
    });
});
