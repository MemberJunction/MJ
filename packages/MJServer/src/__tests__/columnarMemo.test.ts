import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EntityInfo, InMemoryLocalStorageProvider, LocalCacheManager, ProjectRowsToFields, ProjectEntityValueRowsForUser, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { RedisLocalStorageProvider, TwoTierCacheStorageProvider } from '@memberjunction/redis-provider';
import { ColumnarMemo } from '../generic/columnarMemo.js';
import { BindColumnarMetadata, COLUMNAR_OMITTED_SENTINEL, ConfigureColumnarMemo, SerializeRowsColumnar, PrepareMappedView } from '../generic/columnarWireFormat.js';

const cache = LocalCacheManager.Instance;
const entity = (key: string, type = 'int') => new EntityInfo({
    Name: 'MJ: Entity Fields',
    EntityFields: [{ Name: key, Type: type, IsPrimaryKey: true }]
});

async function cacheRows<T extends object>(rows: T[]): Promise<T[]> {
    await cache.SetRunViewResult('test-result', { EntityName: 'MJ: Entity Fields' }, rows, '2026-01-01T00:00:00Z');
    expect(LocalCacheManager.IsFullyFrozenResultArray(rows)).toBe(true);
    return rows;
}

describe('SerializeRowsColumnar on a shared L1 result', () => {
    beforeAll(async () => {
        ConfigureColumnarMemo(1);
        await cache.Initialize(new InMemoryLocalStorageProvider(), { enabled: true, evictionSweepIntervalMs: 0 });
    });

    it('reuses a checked subset only if the exact protected result reaches the raw encoder', async () => {
        const date = Object.assign(new Date('2026-01-01T00:00:00Z'), { nanosecondsDelta: 0.0001 });
        const source = await cacheRows([{ ID: 1, Updated: date, Private: 'omit' }]);
        const project = () => ProjectRowsToFields(source, ['ID', 'Updated'], { PreserveFrozen: true });
        const rows = project();
        const run = () => SerializeRowsColumnar(rows, null, null);
        const first = run();
        expect(first.Columns).toEqual(['ID', 'Updated']);
        expect(project()).toBe(rows);
        expect(run()).toEqual(first);
        expect(LocalCacheManager.IsFullyFrozenResultArray(rows)).toBe(false);
        expect(PrepareMappedView(rows, entity('ID'))).toBeUndefined();
        const stringify = vi.spyOn(JSON, 'stringify');
        try {
            const hit = run();
            expect(stringify).not.toHaveBeenCalled();
            expect(hit).toEqual(first);
        } finally {
            stringify.mockRestore();
        }
        const masked = [{ ID: 1 }];
        expect(SerializeRowsColumnar(masked, null, null).Columns).toEqual(['ID']);
        date.setTime(date.getTime() + 1000);
        expect(project()).toBe(rows);
        expect(run().RowsJSON).toBe(JSON.stringify([[1, date]]));
        expect(run().RowsJSON).not.toBe(first.RowsJSON);
    });

    it('requires fixed scalar data and does not re-arm a rejected checked projection', () => {
        const memo = new ColumnarMemo(8192);
        const nested = Object.freeze({ ID: Object.freeze({ value: 1 }) });
        const getter = vi.fn(() => 1);
        for (const items of [
            [{ ID: 1 }], Object.freeze([{ ID: 1 }]), Object.freeze([nested]),
            Object.freeze([Object.freeze({ ID: new Uint8Array([1]) })]),
            Object.freeze([Object.freeze({ get ID() { return getter(); } })]),
        ]) {
            const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
            for (let i = 0; i < 4; i++) {
                memo.NoteRepeatedProjection(items);
                memo.GetOrEncode(items, encode);
            }
            expect(encode).toHaveBeenCalledTimes(4);
            expect(memo.HasEncodedView(items)).toBe(false);
        }
        expect(getter).not.toHaveBeenCalled();
    });

    it('keeps the first hot subset when two cannot fit together', () => {
        const rotate = vi.fn();
        const memo = new ColumnarMemo(1024, rotate);
        const first = Object.freeze([Object.freeze({ ID: 'a'.repeat(240) })]);
        const second = Object.freeze([Object.freeze({ ID: 'b'.repeat(240) })]);
        const encode = vi.fn((id: string) => ({ Columns: ['ID'], RowsJSON: JSON.stringify([[id]]) }));
        for (let i = 0; i < 5; i++) {
            for (const rows of [first, second]) {
                memo.NoteRepeatedProjection(rows);
                const body = memo.GetOrEncode(rows, () => encode(rows[0].ID));
                expect(body.RowsJSON).toBe(JSON.stringify([[rows[0].ID]]));
            }
        }
        expect(rotate).not.toHaveBeenCalled();
        expect(encode).toHaveBeenCalledTimes(6);
        expect(memo.HasEncodedView(first)).toBe(true);
        expect(memo.HasEncodedView(second)).toBe(false);
    });

    it('declines a normalized copy that would displace the already encoded source', async () => {
        const rotate = vi.fn();
        const memo = new ColumnarMemo(1024, rotate);
        const rows = await cacheRows([{ ID: 1 }]);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
        memo.GetOrEncode(rows, encode);
        memo.GetOrEncode(rows, encode);
        expect(memo.Reserve(900, [{ ID: 1 }], rows)).toBe(false);
        expect(rotate).not.toHaveBeenCalled();
        expect(memo.HasEncodedView(rows)).toBe(true);
        expect(memo.Reserve(500, [{ ID: 1 }], rows)).toBe(true);
        memo.GetOrEncode(rows, encode);
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('charges checked copies only to free space and never clears an incumbent to store a new key', async () => {
        const rotate = vi.fn();
        const memo = new ColumnarMemo(1024, rotate);
        const source = await cacheRows([{ ID: 1 }]);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
        memo.GetOrEncode(source, encode);
        memo.GetOrEncode(source, encode);
        expect(memo.TryReserveCheckedProjection(500, source)).toBe(true);
        expect(memo.TryReserveCheckedProjection(500, source)).toBe(false);
        expect(rotate).not.toHaveBeenCalled();
        memo.GetOrEncode(source, encode);
        expect(encode).toHaveBeenCalledTimes(2);
    });

    it('returns collected space only to the generation that paid for it', () => {
        const releases: (() => void)[] = [];
        const registries = new Set<object>();
        class DeferredReleases<T> {
            constructor(private readonly cleanup: (value: T) => void) {}
            register(_target: object, value: T): void {
                registries.add(this);
                releases.push(() => this.cleanup(value));
            }
        }
        vi.stubGlobal('FinalizationRegistry', DeferredReleases);
        try {
            const rotate = vi.fn();
            const memo = new ColumnarMemo(1024, rotate);
            const owner = {};
            expect(memo.TryReserveCheckedProjection(800, owner)).toBe(true);
            expect(memo.TryReserveCheckedProjection(300, owner)).toBe(false);
            expect(releases).toHaveLength(1);
            releases.shift()!();
            expect(memo.TryReserveCheckedProjection(900, owner)).toBe(true);
            expect(memo.Reserve(1000)).toBe(true);
            expect(rotate).toHaveBeenCalledTimes(1);
            releases.shift()!();
            expect(memo.TryReserveCheckedProjection(25, owner)).toBe(false);
            expect(memo.TryReserveCheckedProjection(24, owner)).toBe(true);
            // The source can outlive many rotations. Even in that case, old
            // registrations must not accumulate on the active registry.
            expect(registries.size).toBe(2);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('credits collected replies once, ignoring prior releases after a reply-only flush', async () => {
        const pending: { Owner: object; Release: () => void }[] = [];
        class ControlledRegistry<T> {
            constructor(private readonly release: (charge: T) => void) {}
            register(owner: object, charge: T): void {
                pending.push({ Owner: owner, Release: () => this.release(charge) });
            }
        }
        const rows = await cacheRows([{ ID: 1 }]);
        vi.stubGlobal('FinalizationRegistry', ControlledRegistry);
        try {
            for (const flush of [false, true]) {
                pending.length = 0;
                const rotate = vi.fn();
                const memo = new ColumnarMemo(4096, rotate);
                const read = () => memo.GetOrEncode(rows, () => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
                for (let i = 0; i < 3; i++) read();
                const reply = (n: number) => memo.TryStringifyView(() => ({ Text: 'A', IsBatch: true }), () => 'x'.repeat(n));
                const text = reply(700);
                expect(text).toBeDefined();
                expect(pending).toHaveLength(1);
                const identity = memo.ReplyIdentity(text!);
                expect(identity).toBeDefined();
                expect(pending[0].Owner).not.toBe(identity);
                expect(memo.TryReserveCheckedProjection(2000, rows)).toBe(false);
                if (flush) {
                    expect(memo.Reserve(2000)).toBe(true);
                    expect(memo.ReplyIdentity(text!)).toBeUndefined();
                    expect(reply(120)).toHaveLength(120);
                    pending[0].Release();
                    expect(memo.TryReserveCheckedProjection(1000, rows)).toBe(false);
                } else {
                    pending[0].Release();
                    expect(memo.TryReserveCheckedProjection(2000, rows)).toBe(true);
                    // The reply counter must also be reduced. Otherwise Reserve
                    // would subtract those same bytes again before rotating.
                    expect(memo.Reserve(2000)).toBe(true);
                    expect(rotate).toHaveBeenCalledExactlyOnceWith();
                }
                if (flush) expect(rotate).not.toHaveBeenCalled();
            }
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('only lends spare bytes to native type checks on admitted views', async () => {
        const memo = new ColumnarMemo(1024);
        const rows = await cacheRows([{ ID: 1 }]);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
        expect(memo.HasEncodedView(rows)).toBe(false);
        memo.GetOrEncode(rows, encode, true);
        expect(memo.HasEncodedView(rows)).toBe(false);
        memo.GetOrEncode(rows, encode, true);
        expect(memo.HasEncodedView(rows)).toBe(true);
        expect(memo.TryReserveNativeShape(500)).toBe(true);
        expect(memo.TryReserveNativeShape(500)).toBe(false);
        memo.GetOrEncode(rows, encode, true);
        expect(encode).toHaveBeenCalledTimes(2);
        memo.Reserve(1024);
        expect(memo.HasEncodedView(rows)).toBe(false);
        expect(new ColumnarMemo(0).TryReserveNativeShape(1)).toBe(false);
    });

    afterAll(async () => {
        ConfigureColumnarMemo(0);
        await cache.ClearAll();
    });

    it('reuses only the encoded tuples and returns fresh metadata for each caller', async () => {
        const rows = await cacheRows([{ ID: 1, Name: 'one', Empty: undefined, Visible: false, Parent: null }]);
        const first = entity('ID');
        const next = entity('name');
        const initial = SerializeRowsColumnar(rows, 'a', first);
        const repeated = SerializeRowsColumnar(rows, 'a', first);
        expect(repeated).toEqual(initial);
        expect(repeated.PrimaryKeyColumnIndices).toEqual([0]);
        repeated.Columns.length = 0;
        repeated.PrimaryKeyColumnIndices.push(2);
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            const hit = SerializeRowsColumnar(rows, 'b', next);
            expect(encode).not.toHaveBeenCalled();
            expect(hit).toEqual({ ...initial, EntityID: 'b', PrimaryKeyColumnIndices: [1] });
            hit.Columns.pop();
            expect(SerializeRowsColumnar(rows, null, null).Columns).toEqual(initial.Columns);
        } finally {
            encode.mockRestore();
        }
    });

    it('only reuses the peer array that survives field projection for the requesting user', async () => {
        const redis = new RedisLocalStorageProvider({ options: { lazyConnect: true, enableOfflineQueue: false } });
        const peer = new TwoTierCacheStorageProvider(redis);
        const slot = { results: [{ ID: 1, Notes: 'restricted' }], maxUpdatedAt: '2026-01-01T00:00:00Z' };
        const fetch = vi.spyOn(redis.Client, 'eval').mockResolvedValueOnce(['s', JSON.stringify(slot), -1]);
        const info = new EntityInfo({
            ID: 'records', Name: 'Records', EnableFieldLevelSecurity: true,
            Fields: [
                { ID: 'key', Name: 'ID', Type: 'int', IsPrimaryKey: true },
                { ID: 'notes', Name: 'Notes', Type: 'nvarchar',
                    EntityFieldPermissions: [{ EntityFieldID: 'notes', RoleID: 'reader', ReadAccess: 'Allow' }] },
            ],
        });
        const metadata = { Entities: [info], EntityByID: () => info };
        const user = (role: string) => new UserInfo(undefined, { ID: role, UserRoles: [new UserRoleInfo({ RoleID: role })] });
        const read = async (caller: UserInfo) => {
            const result = await peer.GetItem<typeof slot>('view', 'RunViewCache');
            const rows = ProjectEntityValueRowsForUser(metadata, info, result!.results, caller)!;
            return SerializeRowsColumnar(rows, info.ID, info);
        };
        const reader = user('reader');
        try {
            const first = await read(reader);
            expect(first.RowsJSON).toBe('[[1,"restricted"]]');
            expect(await read(reader)).toEqual(first);
            const encode = vi.spyOn(JSON, 'stringify');
            expect(await read(reader)).toEqual(first);
            expect(encode).not.toHaveBeenCalled();
            encode.mockRestore();
            const limited = await read(user('limited'));
            expect(limited.Columns).toEqual(['ID']);
            expect(limited.RowsJSON).toBe('[[1]]');
            expect(await read(reader)).toEqual(first);
            expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
            peer.Dispose();
        }
    });

    it('rechecks a frozen Date after its internal timestamp changes', async () => {
        const when = new Date('2026-01-01T00:00:00Z');
        // Tedious attaches the SQL sub-millisecond remainder as a non-enumerable data property.
        Object.defineProperty(when, 'nanosecondsDelta', { value: 0.0001 });
        const rows = await cacheRows([{ When: when }]);
        const read = () => SerializeRowsColumnar(rows, null, null).RowsJSON;
        expect(read()).toEqual(read());
        expect(Object.isFrozen(when)).toBe(true);
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            read();
            expect(encode).not.toHaveBeenCalled();
        } finally {
            encode.mockRestore();
        }
        when.setUTCFullYear(2027);
        expect(read()).toBe('[["2027-01-01T00:00:00.000Z"]]');
        when.setTime(NaN);
        expect(read()).toBe('[[null]]');
    });

    it('bypasses dates with custom serialization', async () => {
        let output = 'original';
        const when = new Date();
        Object.defineProperty(when, 'toJSON', { value: () => output });
        const rows = await cacheRows([{ When: when }]);
        const read = () => SerializeRowsColumnar(rows, null, null).RowsJSON;
        expect(read()).toBe(read());
        output = 'changed';
        expect(read()).toBe('[["changed"]]');
    });

    it('does not carry a field across a projection, a newly cached result or a sparse row', async () => {
        const all = await cacheRows([{ ID: 1, Notes: 'withheld' }]);
        for (let i = 0; i < 3; i++) SerializeRowsColumnar(all, 'a', null);
        const projected = all.map(({ ID }) => ({ ID }));
        expect(SerializeRowsColumnar(projected, 'a', null).RowsJSON).toBe('[[1]]');
        const replacement = await cacheRows([{ ID: 1, Notes: 'new' }, { ID: 2 }]);
        for (let i = 0; i < 3; i++) {
            expect(SerializeRowsColumnar(replacement, 'a', null).RowsJSON)
                .toBe(`[[1,"new"],[2,"${COLUMNAR_OMITTED_SENTINEL}"]]`);
        }
    });

    it('bypasses mutable rows, shallow freezes, getters and nested objects with custom serialization', async () => {
        const row = { Quantity: 1 };
        const shallow = Object.freeze([row]);
        let count = 0;
        const accessors = await cacheRows([{ get Quantity() { return ++count; } }]);
        const nested = await cacheRows([{ Quantity: { toJSON: () => row.Quantity } }]);
        count = 0;
        for (let n = 1; n <= 4; n++) {
            row.Quantity = n;
            for (const rows of [shallow, accessors, nested]) {
                expect(SerializeRowsColumnar(rows, null, null).RowsJSON).toBe(`[[${n}]]`);
            }
        }
    });

    it('observes changes to binary cells with or without binary metadata', async () => {
        const bytes = new Uint8Array([1, 2]);
        const rows = await cacheRows([{ Data: bytes }]);
        const binary = entity('Data', 'varbinary');
        for (const info of [null, binary]) {
            const read = () => SerializeRowsColumnar(rows, null, info).RowsJSON;
            const first = read();
            expect(read()).toBe(first);
            bytes[0]++;
            expect(read()).not.toBe(first);
        }
    });

    it('rotates normalized copies and encoded bodies together, without displacing entries on an oversize request', () => {
        const rotated = vi.fn();
        const memo = new ColumnarMemo(1024, rotated);
        expect(memo.Reserve(700)).toBe(true);
        expect(memo.Reserve(1025)).toBe(false);
        expect(memo.Reserve(324)).toBe(true);
        expect(rotated).not.toHaveBeenCalled();
        expect(memo.Reserve(1)).toBe(true);
        expect(rotated).toHaveBeenCalledTimes(1);
    });

    it('reclaims dataset space for projected views without rotating other views', async () => {
        const dataset = await cacheRows([{ Title: 'a'.repeat(330) }]);
        const rows = await cacheRows([{ ID: 1 }]);
        const rotated = vi.fn();
        const memo = new ColumnarMemo(1024, rotated);
        memo.GetOrEncodeDataset(dataset);
        memo.GetOrEncodeDataset(dataset);
        expect(memo.TryReserveNativeShape(200)).toBe(false);
        expect(memo.TryReserveNativeShape(200, rows)).toBe(true);
        expect(memo.TryReserveNativeShape(825, rows)).toBe(false);
        expect(memo.TryReserveNativeShape(824)).toBe(true);
        expect(rotated).not.toHaveBeenCalled();
    });

    it('keeps a projected recordset when a conversion or encoding would evict its own input', async () => {
        const rows = await cacheRows([{ ID: 1 }]);
        const converted = [{ ID: '1' }];
        const rotated = vi.fn();
        const memo = new ColumnarMemo(520, rotated);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: '[[1]]' }));
        expect(memo.TryReserveNativeShape(100)).toBe(true);
        expect(memo.TryReserveNativeShape(200, rows)).toBe(true);
        for (let i = 0; i < 10; i++) {
            expect(memo.Reserve(300, converted, rows)).toBe(false);
            memo.GetOrEncode(rows, encode, true);
        }
        expect(rotated).not.toHaveBeenCalled();
        expect(encode).toHaveBeenCalledTimes(10);
        expect(memo.Reserve(220, converted, rows)).toBe(true);
        expect(memo.Reserve(1)).toBe(true);
        expect(rotated).toHaveBeenCalledTimes(1);
    });

    it('keeps the source normalization when its encoded body cannot fit beside it', async () => {
        const rows = await cacheRows([{ ID: 1 }]);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: 'x'.repeat(220) }));
        const row = vi.fn(() => [{ Data: 'x'.repeat(220) }]);
        const rotated = vi.fn();
        const memo = new ColumnarMemo(1024, rotated);
        expect(memo.Reserve(700, rows)).toBe(true);
        for (let i = 0; i < 5; i++) {
            memo.GetOrEncode(rows, encode, true);
            memo.GetOrEncodeRows(rows, row, (_, Data) => ({ Data }));
        }
        expect(rotated).not.toHaveBeenCalled();
        expect(encode).toHaveBeenCalledTimes(5);
        expect(row).toHaveBeenCalledTimes(5);
        expect(memo.Reserve(325)).toBe(true);
        expect(rotated).toHaveBeenCalledTimes(1);
    });

    it('honors a zero budget and retires old entries when a new body fills the allowance', async () => {
        const first = await cacheRows([{ ID: 1 }]);
        const second = await cacheRows([{ ID: 2 }]);
        const disabled = new ColumnarMemo(0);
        const bounded = new ColumnarMemo(1024);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: 'x'.repeat(250) }));
        for (let i = 0; i < 3; i++) disabled.GetOrEncode(first, encode);
        expect(encode).toHaveBeenCalledTimes(3);
        encode.mockClear();
        for (const rows of [first, second]) {
            for (let i = 0; i < 3; i++) bounded.GetOrEncode(rows, encode);
        }
        expect(encode).toHaveBeenCalledTimes(4);
        bounded.GetOrEncode(first, encode);
        expect(encode).toHaveBeenCalledTimes(5);
    });

    it('maps positions once and reads values in original order without changing the raw view', async () => {
        const reads: string[] = [];
        const rows = await cacheRows([1, 2].map(id => ({
            get __mj_Start() { reads.push('start'); return id; },
            get ID() { reads.push('id'); return id; },
            Label: '',
            get __mj_End() { reads.push('end'); return null; },
            Empty: undefined,
        })));
        reads.length = 0;
        const mapper = vi.spyOn(FieldMapper.prototype, 'MapFields');
        try {
            const body = PrepareMappedView(rows, entity('ID'))!();
            expect(mapper).toHaveBeenCalledTimes(1);
            expect(reads).toEqual(['start', 'id', 'end', 'start', 'id', 'end']);
            expect(body.Columns).toEqual(['ID', 'Label', 'Empty', '_mj__Start', '_mj__End']);
            expect(JSON.parse(body.RowsJSON)).toEqual([1, 2].map(id => [id, '', COLUMNAR_OMITTED_SENTINEL, id, null]));
            expect(Object.keys(rows[0])).toEqual(['__mj_Start', 'ID', 'Label', '__mj_End', 'Empty']);
        } finally {
            mapper.mockRestore();
        }
    });

    it('falls back before reading any getter when the last row has different keys or order', async () => {
        for (const last of [{ ID: 2, __mj_End: true }, { __mj_Start: 7, ID: 2 }]) {
            let calls = 0;
            const rows = await cacheRows([{ ID: 1, get __mj_Start() { return ++calls; } }, last]);
            calls = 0;
            const body = PrepareMappedView(rows, entity('ID'))!();
            expect(calls).toBe(1);
            expect(JSON.parse(body.RowsJSON)).toEqual('__mj_End' in last
                ? [[1, 1, COLUMNAR_OMITTED_SENTINEL], [2, COLUMNAR_OMITTED_SENTINEL, true]]
                : [[1, 1], [2, 7]]);
        }
    });

    it('preserves overwrite order on collisions, symbol access and sparse row slots', async () => {
        for (const row of [{ __mj_A: 2, _mj__A: 1 }, { _mj__A: 1, __mj_A: 2 }]) {
            const rows = await cacheRows([row]);
            expect(PrepareMappedView(rows, entity('ID'))!()).toEqual({ Columns: ['_mj__A'], RowsJSON: '[[2]]' });
        }
        let calls = 0;
        const rows = await cacheRows([{ __mj_A: 4, get [Symbol('extra')]() { return ++calls; } }]);
        calls = 0;
        expect(PrepareMappedView(rows, entity('ID'))!().RowsJSON).toBe('[[4]]');
        expect(calls).toBe(1);
        const sparse = [{ __mj_A: 3 }];
        sparse.length = 2;
        LocalCacheManager.FreezeSharedCachePayload({ results: sparse });
        expect(JSON.parse(PrepareMappedView(sparse, entity('ID'))!().RowsJSON)).toEqual([[3], [COLUMNAR_OMITTED_SENTINEL]]);
    });

    it('keeps mapped views and raw cache checks separate for the same frozen array', async () => {
        const date = new Date('2026-02-01T00:00:00Z');
        const rows = await cacheRows([{ __mj_UpdatedAt: date, ID: 1, Name: 'sample' }]);
        const info = entity('ID');
        const mapped = () => PrepareMappedView(rows, info)!();
        const raw = () => SerializeRowsColumnar(rows, info.ID, info);
        for (let pass = 0; pass < 2; pass++) {
            expect(mapped().Columns).toEqual(['ID', 'Name', '_mj__UpdatedAt']);
            expect(raw().Columns).toEqual(['__mj_UpdatedAt', 'ID', 'Name']);
        }
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            const hit = mapped();
            const separate = raw();
            expect(encode).not.toHaveBeenCalled();
            expect(hit.RowsJSON).toBe('[[1,"sample","2026-02-01T00:00:00.000Z"]]');
            expect(separate.RowsJSON).toBe('[["2026-02-01T00:00:00.000Z",1,"sample"]]');
            expect(BindColumnarMetadata(hit, 'other', entity('Name')).PrimaryKeyColumnIndices).toEqual([1]);
            hit.Columns.pop();
        } finally {
            encode.mockRestore();
        }
        expect(mapped().Columns).toEqual(['ID', 'Name', '_mj__UpdatedAt']);
        date.setUTCFullYear(2027);
        expect(mapped().RowsJSON).toContain('2027-02-01');
        expect(raw().RowsJSON).toContain('2027-02-01');
        expect(Object.keys(rows[0])).toEqual(['__mj_UpdatedAt', 'ID', 'Name']);
    });

    it('falls back for missing metadata, API encryption, binary fields and new projections', async () => {
        const rows = await cacheRows([{ ID: 1, Notes: 'private' }]);
        const secure = new EntityInfo({ Name: 'Protected', EntityFields: [{ Name: 'Notes', Type: 'nvarchar', Encrypt: true }] });
        for (const info of [undefined, secure, entity('Notes', 'varbinary')]) {
            expect(PrepareMappedView(rows, info)).toBeUndefined();
        }
        expect(PrepareMappedView(rows.map(({ ID }) => ({ ID })), entity('ID'))).toBeUndefined();
    });

    it('never admits getters and retains mapping order, sparse cells and alias collision semantics', async () => {
        let revision = 1;
        const rows = await cacheRows([
            { ID: 1, _mj__Flag: 'old', get __mj_Flag() { return revision; } },
            { ID: 2, Extra: true },
        ]);
        for (revision = 1; revision <= 4; revision++) {
            const body = PrepareMappedView(rows, entity('ID'))!();
            expect(body.Columns).toEqual(['ID', '_mj__Flag', 'Extra']);
            expect(JSON.parse(body.RowsJSON)).toEqual([[1, revision, COLUMNAR_OMITTED_SENTINEL], [2, COLUMNAR_OMITTED_SENTINEL, true]]);
        }
    });

    it('accounts for both representations against a single worker budget', async () => {
        const rows = await cacheRows([{ ID: 1 }]);
        const memo = new ColumnarMemo(1024);
        const encode = vi.fn(() => ({ Columns: ['ID'], RowsJSON: 'x'.repeat(250) }));
        for (const mapped of [true, false]) {
            for (let i = 0; i < 3; i++) memo.GetOrEncode(rows, encode, mapped);
        }
        expect(encode).toHaveBeenCalledTimes(4);
        memo.GetOrEncode(rows, encode, true);
        expect(encode).toHaveBeenCalledTimes(5);
    });

    it('skips a payload larger than the configured per-worker allowance', async () => {
        const rows = await cacheRows([{ Text: 'x'.repeat(1024 * 1024) }]);
        const read = () => SerializeRowsColumnar(rows, null, null);
        read();
        read();
        const encode = vi.spyOn(JSON, 'stringify');
        try {
            read();
            expect(encode).toHaveBeenCalled();
        } finally {
            encode.mockRestore();
        }
    });
});
