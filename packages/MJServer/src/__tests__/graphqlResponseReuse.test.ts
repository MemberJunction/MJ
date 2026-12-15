import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request, type IncomingMessage, type Server } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { LocalCacheManager, EntityInfo } from '@memberjunction/core';
import { ColumnarMemo } from '../generic/columnarMemo.js';
import { ConfigureColumnarMemo, GraphQLReplyIdentity, PrepareMappedView, SerializeRowsColumnar, StringifyGraphQLResult } from '../generic/columnarWireFormat.js';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import {
    ComputeWeakETag, CreateCompressionAndEtagMiddleware, EnableGraphQLCompressionHits, PrecompressedResponseCache,
} from '../http/compressionAndEtagMiddleware.js';

describe('GraphQL response compression on repeated native Express sends', () => {
    const cache = new PrecompressedResponseCache();
    const compression = vi.fn();
    const app = express();
    let server: Server;
    let port: number;
    let sequence = 0;
    let calls = 0;
    let lastSent: Buffer | undefined;
    let marker = 'A';
    const payload = 'Grüße 🌍'.repeat(1000);
    // Stable high-entropy input keeps both codecs above the native send threshold.
    const largeRows = [{ ID: 51, Name: Array.from({ length: 3000 }, (_, i) =>
        createHash('sha256').update(String(i)).digest('base64')).join('') }];
    LocalCacheManager.FreezeSharedCachePayload({ results: largeRows });
    let wideResponse = false;
    const rows = [{ ID: 42, Name: 'A' + payload }];
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    const info = new EntityInfo({ Name: 'Test', EntityFields: [{ Name: 'ID', Type: 'int', IsPrimaryKey: true }] });
    const view = () => {
        calls++;
        const body = PrepareMappedView(rows, info)!();
        return { Success: true, ...body, ExecutionTime: 1, RowsJSON: marker === 'A' ? body.RowsJSON : JSON.stringify([[42, marker + payload]]) };
    };
    const checked = (records = rows) => {
        calls++;
        const { Columns, RowsJSON } = SerializeRowsColumnar(records, null, info);
        const item = {
            viewIndex: 0, status: 'stale', maxUpdatedAt: '2026-01-01T12:00:00Z', rowCount: 1,
            aggregateResults: null, errorMessage: null, Columns, RowsJSON, differentialData: null,
        };
        return { success: true, errorMessage: null, results: [item] };
    };
    const checkDocument = [
        '{ RunViewsWithCacheCheck { success errorMessage results { viewIndex status maxUpdatedAt rowCount',
        'aggregateResults { expression alias value error } errorMessage Columns RowsJSON',
        'differentialData { Columns RowsJSON deletedRecordIDs } } } }',
    ].join(' ');
    const api = new ApolloServer({
        typeDefs: `type Query { content: String!, RunDynamicView: View, RunViews: [View!]!, RunViewsWithCacheCheck: Checked! }
            type Checked { success:Boolean! errorMessage:String results:[CheckedItem!]! }
            type CheckedItem { viewIndex:Int! status:String! maxUpdatedAt:String rowCount:Int aggregateResults:[Aggregate!] errorMessage:String Columns:[String!] RowsJSON:String differentialData:Differential }
            type Aggregate { expression:String alias:String value:String error:String }
            type Differential { Columns:[String!] RowsJSON:String deletedRecordIDs:[String!] }
            type View { PrimaryKeyColumnIndices: [Int!], EntityID: ID, UserViewRunID: ID, RowCount: Int, TotalRowCount: Int, ErrorMessage: String, Success:Boolean!, Columns:[String!]!, RowsJSON:String!, ExecutionTime: Int! }`,
        stringifyResult: StringifyGraphQLResult,
        resolvers: { Query: { RunViewsWithCacheCheck: () => checked(wideResponse ? largeRows : rows), RunDynamicView: view, RunViews: () => [view()], content: () => { calls++; return marker + payload; } } },
    });

    beforeEach(async () => {
        ConfigureColumnarMemo(1);
        cache.Clear();
        compression.mockClear();
        calls = sequence = 0;
        wideResponse = false;
        lastSent = undefined;
        marker = 'A';
        app.set('etag', 'weak');
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback address');
        port = address.port;
    });

    afterEach(async () => {
        ConfigureColumnarMemo();
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    beforeAll(async () => {
        await api.start();
        app.use(express.json());
        app.use((req, res, next) => {
            if (req.get('x-native-end')) return next();
            const end = res.end.bind(res);
            res.end = ((...args: Parameters<typeof res.end>) => {
                lastSent = Buffer.isBuffer(args[0]) ? args[0] : undefined;
                return end(...args);
            }) as typeof res.end;
            next();
        });
        app.use(CreateCompressionAndEtagMiddleware(cache, {}, compression));
        app.use((req, res, next) => {
            res.setHeader('Vary', 'Origin');
            res.setHeader('X-MJ-Cache-Seq', String(++sequence));
            if (req.get('x-custom-fresh')) Object.defineProperty(req, 'fresh', { get: () => true });
            if (req.get('x-preset')) res.setHeader('ETag', 'W/"host"');
            if (req.get('x-observer')) {
                const end = res.end.bind(res);
                res.end = ((...args: Parameters<typeof res.end>) => {
                    res.setHeader('X-Observer', 'seen');
                    return end(...args);
                }) as typeof res.end;
            }
            if (!req.get('x-control')) EnableGraphQLCompressionHits(res, GraphQLReplyIdentity);
            if (req.get('x-host-set')) {
                const set = res.set.bind(res);
                res.set = ((field: string, value: string) => {
                    if (field.toLowerCase() === 'etag') res.setHeader('X-Tag-Set', 'yes');
                    return set(field, value);
                }) as typeof res.set;
            }
            if (req.get('x-late-coding')) req.headers['accept-encoding'] = 'identity';
            if (req.get('x-condition')) req.headers['if-none-match'] = req.get('x-condition');
            next();
        }, expressMiddleware(api));
    });
    afterAll(() => api.stop());

    async function query(encoding: string, extra: Record<string, string> = {}) {
        const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/',
            headers: { 'Content-Type': 'application/json', 'Accept-Encoding': encoding, ...extra } });
        const response = once(req, 'response') as Promise<[IncomingMessage]>;
        const document = extra['x-query'] ?? '{RunDynamicView { Columns RowsJSON ExecutionTime Success }}';
        req.end(JSON.stringify({ query: document }));
        const [res] = await response;
        const bytes = await buffer(res);
        const coding = res.statusCode === 304 ? undefined : res.headers['content-encoding'];
        const raw = coding === 'br' ? brotliDecompressSync(bytes) : coding === 'gzip' ? gunzipSync(bytes) : bytes;
        return { status: res.statusCode, headers: res.headers, raw, bytes };
    }

    it.each([
        '{RunDynamicView { Columns RowsJSON ExecutionTime Success }}',
        '{RunViews { Columns PrimaryKeyColumnIndices RowsJSON EntityID UserViewRunID RowCount TotalRowCount ExecutionTime Success ErrorMessage }}',
    ])('reuses a real Apollo view only after comparing every field of %s', async document => {
        const options = { 'x-query': document };
        const original = await query('br', options);
        const serializer = vi.spyOn(JSON, 'stringify');
        try {
            await query('br', options);
            await query('br', options);
            const times = () => serializer.mock.calls.filter(([value]) =>
                value && typeof value === 'object' && Object.hasOwn(value, 'data')).length;
            const before = times();
            expect(before).toBeGreaterThan(0);
            const hit = await query('br', options);
            expect(times()).toBe(before);
            expect(hit.raw).toEqual(original.raw);
        } finally {
            serializer.mockRestore();
        }
    });

    it.each(['br', 'gzip'])('reuses the checked refresh only after resolving and checking the entire %s response', async encoding => {
        const options = { 'x-query': checkDocument };
        const original = await query(encoding, { ...options, 'x-control': '1' });
        expect(JSON.parse(original.raw.toString()).data.RunViewsWithCacheCheck.results[0].status).toBe('stale');
        for (let i = 0; i < 3; i++) await query(encoding, options);
        const stringify = vi.spyOn(JSON, 'stringify');
        const utf8 = vi.spyOn(Buffer, 'from');
        try {
            const hit = await query(encoding, options);
            expect(stringify.mock.calls.filter(([value]) =>
                value && typeof value === 'object' && Object.hasOwn(value, 'data'))).toHaveLength(0);
            expect(utf8.mock.calls.filter(([value]) => value === original.raw.toString())).toHaveLength(0);
            expect(hit.bytes.equals(original.bytes)).toBe(true);
            expect(hit.headers.etag).toBe(original.headers.etag);
            expect(hit.headers['content-encoding']).toBe(encoding);
            expect(calls).toBe(5);
        } finally {
            stringify.mockRestore();
            utf8.mockRestore();
        }
    });

    it('does not substitute another checked result if snapshots finish out of order', () => {
        const other = [{ ID: 43, Name: 'B' + payload }];
        LocalCacheManager.FreezeSharedCachePayload({ results: other });
        const prepare = (values: typeof rows) => ({ data: { RunViewsWithCacheCheck: checked(values) } });
        const promote = (values: typeof rows) => {
            for (let i = 0; i < 3; i++) StringifyGraphQLResult(prepare(values));
            const value = prepare(values);
            const text = JSON.stringify(value) + '\n';
            const identity = GraphQLReplyIdentity(text);
            expect(identity).toBeDefined();
            return { value, text, identity };
        };
        const a = promote(rows);
        const b = promote(other);
        expect(a.identity).not.toBe(b.identity);
        expect(StringifyGraphQLResult(a.value)).toBe(a.text);
        expect(GraphQLReplyIdentity(a.text)).toBeUndefined();
        expect(GraphQLReplyIdentity(b.text)).toBe(b.identity);
        prepare(rows);
        expect(StringifyGraphQLResult(b.value)).toBe(b.text);
        expect(GraphQLReplyIdentity(b.text)).toBeUndefined();
        expect(GraphQLReplyIdentity(a.text)).toBe(a.identity);
    });

    it('keeps storage-name replies separate and declines changed cache-check fields, partial updates and other selections', () => {
        const response = (value: object) => ({ data: { RunViewsWithCacheCheck: value } });
        const native = (value: object) => JSON.stringify(value) + '\n';
        const base = checked();
        const item = base.results[0];
        const original = response(base);
        const expected = native(original);
        for (let i = 0; i < 3; i++) view();
        expect(StringifyGraphQLResult(original)).toBe(expected);
        expect(GraphQLReplyIdentity(expected)).toBeUndefined();
        checked();
        checked();
        expect(StringifyGraphQLResult(original)).toBe(expected);
        const identity = GraphQLReplyIdentity(expected);
        expect(identity).toBeDefined();
        const changed = [
            { ...item, maxUpdatedAt: null }, { ...item, rowCount: 2 }, { ...item, RowsJSON: '[]' },
            { ...item, Columns: ['ID', 'Other'] }, { ...item, status: 'current' }, { ...item, viewIndex: 1 },
            { ...item, errorMessage: 'error' }, { ...item, aggregateResults: [] },
            { ...item, status: 'differential', differentialData: { deletedRecordIDs: ['42'] } },
            { ...item, differentialData: {} }, { ...item, extra: null },
            Object.fromEntries(Object.entries(item).reverse()),
        ].map(result => response({ ...base, results: [result] }));
        for (const value of [
            ...changed, response({ ...base, success: false }), response({ ...base, errorMessage: 'error' }),
            response({ ...base, results: [item, item] }), response({ ...base, results: [] }),
            { data: { aliased: base } }, { ...original, extensions: { value: 1 } },
        ]) {
            const text = StringifyGraphQLResult(value);
            expect(text).toBe(native(value));
            expect(GraphQLReplyIdentity(text)).toBeUndefined();
        }
        const accessor = vi.fn(() => 2);
        const itemWithGetter = Object.defineProperty({ ...item }, 'rowCount', { get: accessor });
        const dynamic = response({ ...base, results: [itemWithGetter] });
        expect(StringifyGraphQLResult(dynamic)).toBe(native(response({ ...base, results: [{ ...item, rowCount: 2 }] })));
        expect(accessor).toHaveBeenCalledTimes(1);
        view();
        expect(GraphQLReplyIdentity(expected)).toBeUndefined();
        checked();
        expect(GraphQLReplyIdentity(expected)).toBe(identity);
    });

    it('reserializes changed timings, fields, rows, reordered data, aliases and extensions', () => {
        view();
        view();
        const record = view();
        const value = { data: { RunDynamicView: record } };
        const native = (v: object) => JSON.stringify(v) + '\n';
        expect(StringifyGraphQLResult(value)).toBe(native(value));
        const changed = [
            { ...record, ExecutionTime: 2 }, { ...record, Columns: ['ID', 'Other'] },
            { ...record, RowsJSON: '[[43,"View"]]' }, { ...record, Success: false },
            { RowsJSON: record.RowsJSON, Columns: record.Columns, Success: true, ExecutionTime: 1 },
            { ...record, ErrorMessage: 'later' }, { ...record, AggregateResults: [{ value: 2 }] },
        ];
        for (const other of changed) {
            const current = { data: { RunDynamicView: other } };
            expect(StringifyGraphQLResult(current)).toBe(native(current));
        }
        for (const current of [
            { data: { custom: record } }, { data: { RunDynamicView: record, sibling: 123 } },
            { ...value, errors: [{ message: 'changed' }] }, { ...value, extensions: { id: 'new' } },
        ]) expect(StringifyGraphQLResult(current)).toBe(native(current));
        let reads = 0;
        const getTime = { ...record, get ExecutionTime() { return ++reads; } };
        expect(StringifyGraphQLResult({ data: { RunDynamicView: getTime } })).toBe(native(value));
        expect(reads).toBe(1);
        const keys = ['ID', 'Name'];
        Object.defineProperty(keys, 0, { get: () => { reads++; return 'ID'; } });
        expect(StringifyGraphQLResult({ data: { RunDynamicView: { ...record, Columns: keys } } })).toBe(native(value));
        expect(reads).toBe(2);
        const withSymbol = { ...record, get [Symbol('ignored')]() { throw new Error('not a JSON key'); } };
        expect(StringifyGraphQLResult({ data: { RunDynamicView: withSymbol } })).toBe(native(value));
        const custom = { ...record, toJSON: () => ({ signed: true }) };
        expect(StringifyGraphQLResult({ data: { RunDynamicView: custom } })).toBe(native({ data: { RunDynamicView: { signed: true } } }));
        ConfigureColumnarMemo();
        expect(StringifyGraphQLResult(value)).toBe(native(value));
    });

    it('checks the batch wrapper, serializes changed timings and reads a custom item once', () => {
        view();
        view();
        const record = view();
        const result = (items: object[]) => ({ data: { RunViews: items } });
        const original = StringifyGraphQLResult(result([record]));
        expect(GraphQLReplyIdentity(original)).toBeDefined();
        for (const items of [
            [], [record, record], [{ ...record, ExecutionTime: 9 }], new Array<object>(1),
            Object.assign([record], { toJSON: () => [] }),
        ]) {
            const value = result(items);
            expect(StringifyGraphQLResult(value)).toBe(JSON.stringify(value) + '\n');
        }
        const single = { data: { RunDynamicView: record } };
        expect(StringifyGraphQLResult(single)).toBe(JSON.stringify(single) + '\n');
        let reads = 0;
        const custom = [record];
        Object.defineProperty(custom, 0, { get: () => { reads++; return record; } });
        expect(StringifyGraphQLResult(result(custom))).toBe(original);
        expect(reads).toBe(1);
    });

    it.each([false, true])('allows direct and batch hits on the same rows, batch first %s', batchFirst => {
        view();
        view();
        const record = view();
        const one = { data: { RunDynamicView: record } };
        const batch = { data: { RunViews: [record] } };
        const inputs = batchFirst ? [batch, one] : [one, batch];
        const first = inputs.map(input => GraphQLReplyIdentity(StringifyGraphQLResult(input)));
        expect(first[0]).toBeDefined();
        expect(first[1]).toBeDefined();
        expect(first[0]).not.toBe(first[1]);
        for (const [i, input] of inputs.entries()) {
            const text = StringifyGraphQLResult(input);
            expect(text).toBe(JSON.stringify(input) + '\n');
            expect(GraphQLReplyIdentity(text)).toBe(first[i]);
        }
    });

    it.each([false, true])('keeps both replies within 12 KiB without retaining the ordered names twice, batch first %s', batchFirst => {
        // This 81-column view and both final strings fit in 12 KiB. A second
        // copy of the names in each signature would take the estimate over 16 KiB.
        ConfigureColumnarMemo(12 / 1024);
        const keys = Array.from({ length: 81 }, (_, i) => i ? 'Field_name_' + i : 'ID');
        const wide = [Object.fromEntries(keys.map((key, i) => [key, i]))];
        LocalCacheManager.FreezeSharedCachePayload({ results: wide });
        const prepare = PrepareMappedView(wide, info)!;
        prepare();
        prepare();
        const record = { ...prepare(), Success: true, RowCount: 1 };
        const direct = { data: { RunDynamicView: record } };
        const batch = { data: { RunViews: [record] } };
        const inputs = batchFirst ? [batch, direct] : [direct, batch];
        const retained = inputs.map(input => GraphQLReplyIdentity(StringifyGraphQLResult(input)));
        expect(retained[0]).toBeDefined();
        expect(retained[1]).toBeDefined();
        expect(retained[0]).not.toBe(retained[1]);

        for (const columns of [null, [], keys.slice(1), [...keys].reverse(), [...keys, 'new'], ['id', ...keys.slice(1)]]) {
            const changed = { ...record, Columns: columns };
            for (const input of [{ data: { RunDynamicView: changed } }, { data: { RunViews: [changed] } }]) {
                const text = StringifyGraphQLResult(input);
                expect(text).toBe(JSON.stringify(input) + '\n');
                expect(GraphQLReplyIdentity(text)).toBeUndefined();
            }
        }
        // The caller's copy remains mutable and must never change the saved names.
        record.Columns[1] = 'changed';
        expect(StringifyGraphQLResult(batch)).toBe(JSON.stringify(batch) + '\n');
        record.Columns = [...keys];
        for (const [i, input] of inputs.entries()) {
            const text = StringifyGraphQLResult(input);
            expect(text).toBe(JSON.stringify(input) + '\n');
            expect(GraphQLReplyIdentity(text)).toBe(retained[i]);
        }
    });

    it('distinguishes omitted columns from a selected list in the same position', () => {
        view();
        view();
        const { Columns, ...rest } = view();
        const partial = { data: { RunDynamicView: rest } };
        const text = StringifyGraphQLResult(partial);
        expect(GraphQLReplyIdentity(text)).toBeDefined();
        for (const record of [{ ...rest, Columns }, { ...rest, Columns: null }]) {
            const value = { data: { RunDynamicView: record } };
            expect(StringifyGraphQLResult(value)).toBe(JSON.stringify(value) + '\n');
        }
    });

    it('can miss after another view finishes, never substitute its text, and reprimes after eviction', async () => {
        const original = await query('br');
        for (let i = 0; i < 3; i++) await query('br');
        const other = [{ ID: 43, Name: 'B' + payload }];
        LocalCacheManager.FreezeSharedCachePayload({ results: other });
        const held = { data: { RunDynamicView: view() } };
        for (let i = 0; i < 3; i++) PrepareMappedView(other, info)!();
        expect(StringifyGraphQLResult(held)).toBe(JSON.stringify(held) + '\n');
        cache.Clear();
        expect((await query('br')).raw).toEqual(original.raw);
        const gzip = await query('gzip');
        expect(gzip.headers['content-encoding']).toBe('gzip');
        expect(gzip.raw).toEqual(original.raw);
        expect(cache.Size).toBe(2);
    });

    it('charges envelope storage and drops it before displacing the original view', () => {
        const memo = new ColumnarMemo(1400);
        const encode = vi.fn(() => ({ Columns: ['ID', 'Name'], RowsJSON: '[[42,"View"]]' }));
        const serialize = vi.fn(() => 'reply');
        for (let i = 0; i < 3; i++) memo.GetOrEncode(rows, encode, true);
        expect(memo.TryStringifyView(() => ({ Text: 'key', IsBatch: false }), serialize)).toBe('reply');
        expect(memo.TryStringifyView(() => ({ Text: 'key', IsBatch: false }), serialize)).toBe('reply');
        expect(serialize).toHaveBeenCalledTimes(1);
        expect(memo.TryReserveNativeShape(600)).toBe(true);
        expect(memo.HasEncodedView(rows)).toBe(true);
        expect(memo.TryStringifyView(() => ({ Text: 'key', IsBatch: false }), serialize)).toBe('reply');
        expect(memo.TryStringifyView(() => ({ Text: 'key', IsBatch: false }), serialize)).toBe('reply');
        expect(serialize).toHaveBeenCalledTimes(3);
        expect(memo.Reserve(900)).toBe(true);
        expect(memo.TryStringifyView(() => ({ Text: 'key', IsBatch: false }), serialize)).toBeUndefined();
    });

    it.each(['br', 'gzip'])('keeps exact %s bytes, caller-specific fields, live headers and the Express validator', async encoding => {
        // Two reads admit the mapped result. The third records the envelope
        // and the fourth warms the native tag. The next read must avoid both.
        const original = await query(encoding, { 'x-control': '1' });
        for (let i = 0; i < 3; i++) await query(encoding);
        const bytes = cache.TotalBytes;
        const utf8 = vi.spyOn(Buffer, 'from');
        const second = await query(encoding).finally(() => {
            const allocations = utf8.mock.calls.filter(args => args[0] === original.raw.toString());
            utf8.mockRestore();
            expect(allocations).toHaveLength(0);
        });
        expect(second.status).toBe(200);
        expect(second.bytes.equals(original.bytes)).toBe(true);
        expect(second.headers.etag).toBe(original.headers.etag);
        expect(second.headers['content-type']).toBe(original.headers['content-type']);
        expect(second.headers['content-length']).toBe(String(second.bytes.length));
        expect(second.headers['x-mj-cache-seq']).toBe('5');
        expect(second.headers.vary).toBe('Origin, Accept-Encoding');
        expect(cache.TotalBytes).toBe(bytes);
        expect(cache.Get(`${ComputeWeakETag(second.raw)}:${encoding}`)).toEqual(second.bytes);
        expect(lastSent).toBeDefined();
        expect(lastSent).not.toBe(cache.Get(`${ComputeWeakETag(second.raw)}:${encoding}`));
        lastSent!.fill(0);
        expect((await query(encoding)).bytes).toEqual(original.bytes);
        expect(compression).toHaveBeenCalledTimes(6);
        marker = 'B';
        const changed = await query(encoding);
        expect(changed.headers.etag).not.toBe(original.headers.etag);
        expect(JSON.parse(changed.raw.toString()).data.RunDynamicView.RowsJSON).toBe(JSON.stringify([[42, 'B' + payload]]));
        expect(calls).toBe(7);
    });

    it.each(['br', 'gzip'])('avoids repeated %s buffer copies on a wide POST without a view identity', async encoding => {
        // Use a real Apollo route with the columnar memo disabled. The
        // compression cache is still keyed by a digest of the final body.
        ConfigureColumnarMemo(0);
        wideResponse = true;
        const options = { 'x-query': checkDocument, 'x-native-end': '1' };
        const cold = await query(encoding, options);
        expect(cold.bytes.length).toBeGreaterThan(64 * 1024);
        expect(GraphQLReplyIdentity(cold.raw.toString())).toBeUndefined();
        const copies = vi.spyOn(Buffer, 'from');
        try {
            for (let i = 0; i < 3; i++) {
                const hit = await query(encoding, options);
                expect(hit.bytes.equals(cold.bytes)).toBe(true);
                expect(hit.headers.etag).toBe(cold.headers.etag);
                expect(hit.headers['content-length']).toBe(String(cold.bytes.length));
            }
            expect(copies.mock.calls.some(([value, codec]) => {
                if (Buffer.isBuffer(value)) return value.equals(cold.bytes);
                return typeof value === 'string' && codec === 'latin1' && value.length === cold.bytes.length;
            })).toBe(false);
        } finally {
            copies.mockRestore();
        }
        expect(cache.TotalBytes).toBe(2 * cold.bytes.length);
        const key = `${ComputeWeakETag(cold.raw)}:${encoding}`;
        const exposed = cache.Get(key);
        expect(exposed?.equals(cold.bytes)).toBe(true);
        expect((await query(encoding, options)).bytes.equals(cold.bytes)).toBe(true);
        expect(cache.Get(key)).toBe(exposed);
        expect(cache.TotalBytes).toBe(cold.bytes.length);
    });

    it.each(['br', 'gzip'])('sends identical %s octets without a fresh binary buffer only on native HTTP', async encoding => {
        wideResponse = true;
        const options = { 'x-query': checkDocument, 'x-native-end': '1' };
        const cold = await query(encoding, { ...options, 'x-control': '1' });
        expect(cold.bytes.length).toBeGreaterThan(64 * 1024);
        expect(cold.bytes.length).toBeLessThan(256 * 1024);
        cache.Clear(); // Only the native GraphQL route can seed a private entry.
        for (let i = 0; i < 4; i++) await query(encoding, options);
        const key = `${ComputeWeakETag(cold.raw)}:${encoding}`;
        const copies = vi.spyOn(Buffer, 'from');
        try {
            const hit = await query(encoding, options);
            expect(hit.status).toBe(200);
            expect(hit.bytes.equals(cold.bytes)).toBe(true);
            expect(hit.raw.equals(cold.raw)).toBe(true);
            for (const header of ['content-type', 'content-length', 'content-encoding', 'etag', 'vary']) {
                expect(hit.headers[header]).toBe(cold.headers[header]);
            }
            expect(hit.headers['x-mj-cache-seq']).toBe('6');
            expect(copies.mock.calls.some(([value]) =>
                Buffer.isBuffer(value) && value.length === cold.bytes.length && value.equals(cold.bytes))).toBe(false);
            const fresh = await query(encoding, { ...options, 'x-custom-fresh': '1' });
            expect(fresh.status).toBe(304);
            expect(fresh.bytes.length).toBe(0);
            const observed = await query(encoding, { ...options, 'x-observer': '1' });
            expect(observed.headers['x-observer']).toBe('seen');
            expect(observed.bytes.equals(cold.bytes)).toBe(true);
            // A public Get must now yield a stable, mutable buffer and stop
            // the private optimization. It must never return the binary text.
            const retained = cache.Get(key);
            expect(retained?.equals(cold.bytes)).toBe(true);
            expect(cache.Get(key)).toBe(retained);
            const wrapped = await query(encoding, { 'x-query': checkDocument });
            expect(wrapped.bytes.equals(cold.bytes)).toBe(true);
            expect(copies.mock.calls.some(([value]) => value === retained)).toBe(true);
            expect(lastSent).toBeDefined();
            expect(lastSent).not.toBe(retained);
            lastSent!.fill(0);
            expect((await query(encoding, options)).bytes.equals(cold.bytes)).toBe(true);
        } finally {
            copies.mockRestore();
        }

    });

    it('defers conditions, custom validators, transformed handlers and uncompressed replies', async () => {
        const original = await query('br');
        for (let i = 0; i < 3; i++) await query('br');
        const late = await query('br', { 'x-late-coding': '1' });
        expect(late.headers['content-encoding']).toBeUndefined();
        expect(late.bytes).toEqual(original.raw);
        const injected = await query('br', { 'x-condition': original.headers.etag! });
        expect(injected.status).toBe(304);
        const conditional = await query('br', { 'If-None-Match': original.headers.etag! });
        expect(conditional.status).toBe(304);
        expect(conditional.bytes.length).toBe(0);
        const identity = await query('identity');
        expect(identity.headers['content-encoding']).toBeUndefined();
        expect(identity.bytes).toEqual(original.raw);
        const host = await query('br', { 'x-preset': 'yes' });
        expect(host.headers.etag).toBe('W/"host"');
        const observed = await query('br', { 'x-observer': 'yes' });
        expect(observed.headers['x-observer']).toBe('seen');
        const hostSet = await query('br', { 'x-host-set': '1' });
        expect(hostSet.headers['x-tag-set']).toBe('yes');
        app.set('etag', () => '"custom"');
        expect((await query('br')).headers.etag).toBe('"custom"');
        expect(calls).toBe(12);
    });
});
