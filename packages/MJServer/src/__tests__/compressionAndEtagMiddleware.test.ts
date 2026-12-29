import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { FormatCurrentServerTimingHeader, RecordServerTiming, RunWithServerTiming } from '../observability/serverTiming.js';
import { AsyncResource } from 'node:async_hooks';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import * as zlib from 'node:zlib';
import { CreateCompressionAndEtagMiddleware, PrecompressedResponseCache } from '../http/compressionAndEtagMiddleware.js';

// Pause the actual codec at dispatch, so concurrent requests and disconnects are deterministic.
const codec = vi.hoisted(() => ({
    Jobs: new Array<(error?: Error) => void>(),
    SyncLevels: new Array<number>(),
    SyncOutputs: new Array<Buffer>(),
    Starts: 0,
    Hold: false,
    Throw: false,
}));
vi.mock('node:zlib', async importOriginal => {
    const real = await importOriginal<typeof zlib>();
    return {
        ...real,
        brotliCompressSync(body: Buffer, opts: zlib.BrotliOptions) {
            codec.SyncLevels.push(Number(opts.params?.[real.constants.BROTLI_PARAM_QUALITY]));
            return codec.SyncOutputs.shift() ?? real.brotliCompressSync(body, opts);
        },
        gzipSync(body: Buffer, opts: zlib.ZlibOptions) {
            codec.SyncLevels.push(Number(opts.level));
            return codec.SyncOutputs.shift() ?? real.gzipSync(body, opts);
        },
        brotliCompress(body: Buffer, opts: zlib.BrotliOptions, cb: (error: Error | null, bytes?: Buffer) => void) {
            codec.Starts++;
            if (codec.Throw) throw new Error('setup failed');
            const run = (error?: Error) => error ? cb(error) : real.brotliCompress(body, opts, cb);
            if (codec.Hold) codec.Jobs.push(AsyncResource.bind(run));
            else run();
        },
    };
});

const large = 'x'.repeat(256 * 1024);
const payload = (path: string) => JSON.stringify({ path, large });
type Settings = NonNullable<Parameters<typeof CreateCompressionAndEtagMiddleware>[1]>;

describe('Response compression over HTTP', () => {
    let server: http.Server;
    let port: number;
    let cache: PrecompressedResponseCache;
    let closed: string[];
    let callbacks: string[];
    let received: string[];
    let delayed: express.Response | undefined;

    beforeEach(() => {
        codec.Jobs.length = 0;
        codec.Starts = 0;
        codec.SyncLevels.length = 0;
        codec.SyncOutputs.length = 0;
        codec.Hold = false;
        codec.Throw = false;
        cache = new PrecompressedResponseCache();
        closed = [];
        callbacks = [];
        received = [];
        delayed = undefined;
    });

    afterEach(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    async function listen(settings: Settings = {}): Promise<void> {
        // Client reads can finish before Node calls end/close callbacks on the server.
        // Keep late notifications on their own listener, even after the next beforeEach.
        const completedResponses = callbacks;
        const closedResponses = closed;
        const app = express();
        app.use((req, res, next) => RunWithServerTiming(() => {
            const writeHead = res.writeHead.bind(res);
            RecordServerTiming('auth', Number(req.query.timing ?? 0));
            res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
                res.setHeader('Server-Timing', FormatCurrentServerTimingHeader() ?? '');
                return writeHead(...args);
            }) as typeof res.writeHead;
            next();
        }));
        app.use(CreateCompressionAndEtagMiddleware(cache, settings, ms => RecordServerTiming('compress', ms)));
        app.get(/.*/, (req, res) => {
            const path = req.path;
            received.push(path);
            res.once('close', () => closedResponses.push(path));
            res.setHeader('Content-Type', 'application/json');
            if (path.startsWith('/custom')) res.setHeader('ETag', 'W/"route-local-revision"');
            const body = path === '/small' ? JSON.stringify({ data: large.slice(0, 2048) }) : payload(path);
            res.write(body.slice(0, 10));
            if (path === '/abandoned') {
                delayed = res;
                return;
            }
            res.end(body.slice(10), () => completedResponses.push(path));
            if (path === '/twice') res.end(() => completedResponses.push('second'));
        });
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        port = address.port;
    }

    function request(path: string, encoding = 'br', etag?: string, signal?: AbortSignal, chunked = false) {
        return new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get({
                host: '127.0.0.1', port, path, signal, agent: false,
                headers: { 'Accept-Encoding': encoding, ...(etag ? { 'If-None-Match': etag } : {}) },
            }, resolve).on('error', reject);
        }).then(async res => {
            const bytes = await buffer(res);
            if (res.statusCode === 304) return { status: res.statusCode, body: bytes.toString(), etag: res.headers.etag };
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-encoding']).toBe(encoding);
            expect(res.headers.vary).toContain('Accept-Encoding');
            if (chunked) {
                expect(res.headers['transfer-encoding']).toBe('chunked');
                expect(res.headers['content-length']).toBeUndefined();
            } else {
                expect(Number(res.headers['content-length'])).toBe(bytes.length);
            }
            if (!chunked) expect(res.headers['server-timing']).toContain('compress;dur=');
            const decoded = encoding === 'br' ? zlib.brotliDecompressSync(bytes) : zlib.gunzipSync(bytes);
            return { status: res.statusCode, body: decoded.toString(), etag: res.headers.etag, timing: String(res.headers['server-timing']).split(',')[0] };
        });
    }

    it('skips late writes, ETag and compression when the client has already gone away', async () => {
        await listen({ maxConcurrent: 0 });
        const abort = new AbortController();
        const pending = expect(request('/abandoned', 'br', undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
        await vi.waitFor(() => expect(delayed).toBeDefined());
        abort.abort();
        await pending;
        await vi.waitFor(() => expect(closed).toContain('/abandoned'));

        const response = delayed;
        if (!response) throw new Error('Expected an abandoned response');
        expect(response.destroyed).toBe(true);
        expect(response.headersSent).toBe(false);
        const written = vi.fn();
        const ended = vi.fn();
        const accepted = response.write(large, written);
        response.end(large, ended);
        await Promise.resolve();

        expect(codec.SyncLevels).toEqual([]);
        expect(codec.Starts).toBe(0);
        expect(response.getHeader('ETag')).toBeUndefined();
        expect(accepted).toBe(false);
        expect(written).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
        expect(ended).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    });

    it.each([
        { encoding: 'br', maxConcurrent: 0 },
        { encoding: 'gzip', maxConcurrent: 0 },
        { encoding: 'br', maxConcurrent: 1 },
        { encoding: 'gzip', maxConcurrent: 1 },
    ])('retains only the encoded bytes for $encoding with maxConcurrent=$maxConcurrent', async ({ encoding, maxConcurrent }) => {
        await listen({ maxConcurrent, asyncMinBytes: 1 });
        const first = await request('/small', encoding);
        const key = `${first.etag}:${encoding}`;
        const cached = cache.Get(key);
        expect(cached).toBeDefined();
        expect(cached!.buffer.byteLength).toBe(cached!.byteLength);
        expect(cache.TotalBytes).toBe(cached!.byteLength);
        expect(cache.Size).toBe(1);
        expect((await request('/small', encoding)).body).toBe(first.body);
        expect(cache.Get(key)).toBe(cached);
        expect(await request('/small', encoding, first.etag)).toMatchObject({ status: 304, body: '' });
        expect(codec.SyncLevels).toHaveLength(maxConcurrent === 0 ? 1 : 0);
    });

    it.each([0, 7])('keeps exact output and detaches a codec slice at offset %i', async offset => {
        await listen({ maxConcurrent: 0 });
        const body = JSON.stringify({ data: large.slice(0, 2048) });
        const encoded = zlib.brotliCompressSync(Buffer.from(body), {});
        const result = Buffer.alloc(encoded.length + offset).subarray(offset);
        encoded.copy(result);
        codec.SyncOutputs.push(result);
        const first = await request('/small');
        const retained = cache.Get(`${first.etag}:br`);
        expect(retained).toEqual(encoded);
        expect(retained === result).toBe(offset === 0);
        expect(retained!.buffer.byteLength).toBe(encoded.length);
        if (offset) result.fill(0);
        expect((await request('/small')).body).toBe(body);
    });

    it('keeps the original allocation for ordinary GETs even at the native GraphQL size', async () => {
        await listen({ maxConcurrent: 0 });
        const body = JSON.stringify({ data: large.slice(0, 2048) });
        // Feed the codec a valid gzip member padded with an optional comment.
        const raw = zlib.gzipSync(Buffer.from(body), {});
        const comment = Buffer.alloc(65536, 65);
        const encoded = Buffer.concat([raw.subarray(0, 10), comment, Buffer.from([0]), raw.subarray(10)]);
        encoded[3] |= 16;
        codec.SyncOutputs.push(encoded);
        const first = await request('/small', 'gzip');
        expect(first.body).toBe(body);
        expect(cache.Get(`${first.etag}:gzip`) === encoded).toBe(true);
    });

    it('forwards an oversized codec result without copying or admitting it', async () => {
        await listen({ maxConcurrent: 0 });
        const result = Buffer.alloc(8 * 1024 * 1024 + 2).subarray(1);
        const copy = vi.spyOn(result, 'copy');
        codec.SyncOutputs.push(result);
        const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: '/small', agent: false, headers: { 'Accept-Encoding': 'br' } },
                resolve).on('error', reject);
        });
        expect((await buffer(response)).byteLength).toBe(result.length);
        expect(cache.Size).toBe(0);
        expect(copy).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(callbacks).toEqual(['/small']));
    });

    it('shares exact bodies and preserves independent callbacks, gzip and conditional reads', async () => {
        await listen();
        codec.Hold = true;
        const a = request('/pair');
        const b = request('/pair');
        await vi.waitFor(() => expect(received).toHaveLength(2));
        expect(codec.Starts).toBe(1);
        expect(callbacks).toEqual([]);
        codec.Jobs.shift()?.();
        const first = await a;
        expect(first.body).toBe(payload('/pair'));
        expect((await b).body).toEqual(first.body);
        expect(callbacks).toEqual(['/pair', '/pair']);
        expect((await request('/pair', 'gzip')).body).toEqual(first.body);
        expect((await request('/pair')).body).toEqual(first.body);
        expect(await request('/pair', 'br', first.etag)).toMatchObject({ status: 304, body: '' });
        expect(codec.Starts).toBe(1);
        expect(cache.Size).toBe(2);
    });

    it('writes headers in each request context for shared and queued responses', async () => {
        await listen({ maxConcurrent: 1 });
        codec.Hold = true;
        const first = request('/shared?timing=11');
        await vi.waitFor(() => expect(codec.Jobs).toHaveLength(1));
        const duplicate = request('/shared?timing=22');
        const queued = request('/distinct?timing=33');
        await vi.waitFor(() => expect(received).toHaveLength(3));
        codec.Hold = false;
        codec.Jobs.shift()?.();
        const replies = await Promise.all([first, duplicate, queued]);
        expect(replies.map(r => r.timing)).toEqual(['auth;dur=11', 'auth;dur=22', 'auth;dur=33']);
        expect(codec.Starts).toBe(2);
    });

    it('shares a full byte reservation with duplicate callers and releases it exactly once', async () => {
        await listen({ maxConcurrent: 1, maxPendingBytes: payload('/a').length });
        codec.Hold = true;
        const burst = Array.from({ length: 10 }, () => request('/a'));
        await vi.waitFor(() => expect(received).toHaveLength(10));
        codec.Hold = false;
        codec.Jobs.shift()?.();
        const replies = await Promise.all(burst);
        expect(replies.every(r => r.body === payload('/a'))).toBe(true);
        expect(codec.Starts).toBe(1);
        expect(codec.SyncLevels).toEqual([]);
        expect(callbacks).toHaveLength(10);
        await request('/b');
        expect(codec.Starts).toBe(2);
    });

    it.each(['br', 'gzip'])('streams oversized %s responses when a worker is free', async encoding => {
        await listen({ maxConcurrent: 1, maxPendingBytes: payload('/a').length });
        const streamed = await request('/oversize?timing=44', encoding, undefined, undefined, true);
        expect(streamed.body).toBe(payload('/oversize'));
        expect(streamed.timing).toBe('auth;dur=44');
        expect(codec.SyncLevels).toEqual([]);
        expect(cache.Size).toBe(0);
        expect((await request('/oversize', encoding, streamed.etag)).status).toBe(304);
        await request('/b');
        expect(codec.Starts).toBe(1);
        expect(callbacks).toEqual(['/oversize', '/oversize', '/b']);
    });

    it('does not reuse bytes across routes with the same application validator', async () => {
        await listen();
        const a = await request('/custom-a');
        const b = await request('/custom-b');
        expect(a.etag).toBe(b.etag);
        expect(a.body).toBe(payload('/custom-a'));
        expect(b.body).toBe(payload('/custom-b'));
    });

    it('limits active jobs, skips disconnected queued clients and releases the byte budget', async () => {
        await listen({ maxConcurrent: 1, maxPendingBytes: 2 * payload('/a').length });
        codec.Hold = true;
        const active = request('/a');
        await vi.waitFor(() => expect(codec.Starts).toBe(1));
        const abort = new AbortController();
        const queued = expect(request('/b', 'br', undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
        await vi.waitFor(() => expect(received).toHaveLength(2));
        // With both reservations used, the third response still uses the requested encoding.
        expect((await request('/c')).body).toBe(payload('/c'));
        expect(codec.Starts).toBe(1);
        abort.abort();
        await queued;
        await vi.waitFor(() => expect(closed).toContain('/b'));
        codec.Hold = false;
        codec.Jobs.shift()?.();
        expect((await active).body).toBe(payload('/a'));
        expect((await request('/d')).body).toBe(payload('/d'));
        expect(codec.Starts).toBe(2);
        expect(cache.Size).toBe(3);
        expect(codec.SyncLevels).toEqual([1]);
    });

    it('uses fast gzip only while both budgets are full', async () => {
        await listen({ maxConcurrent: 1, maxPendingBytes: payload('/a').length });
        codec.Hold = true;
        const active = request('/a');
        await vi.waitFor(() => expect(codec.Starts).toBe(1));
        const overflow = await request('/overflow', 'gzip');
        codec.Jobs.shift()?.();
        await active;
        expect(overflow.body).toBe(payload('/overflow'));
        expect(codec.SyncLevels).toEqual([1]);
    });

    it('does not let an aborted subscriber prevent delivery to another caller', async () => {
        await listen();
        codec.Hold = true;
        const abort = new AbortController();
        const aborted = expect(request('/same', 'br', undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
        const live = request('/same');
        await vi.waitFor(() => expect(received).toHaveLength(2));
        abort.abort();
        await aborted;
        await vi.waitFor(() => expect(closed).toContain('/same'));
        codec.Jobs.shift()?.();
        expect((await live).body).toBe(payload('/same'));
        expect(callbacks).toEqual(['/same']);
        expect(codec.Starts).toBe(1);
    });

    it('recovers from codec initialization and asynchronous failures without caching a failed body', async () => {
        await listen({ maxConcurrent: 1 });
        codec.Throw = true;
        await expect(request('/fail')).rejects.toMatchObject({ code: 'ECONNRESET' });
        codec.Throw = false;
        codec.Hold = true;
        const failed = expect(request('/fail')).rejects.toMatchObject({ code: 'ECONNRESET' });
        await vi.waitFor(() => expect(codec.Jobs).toHaveLength(1));
        const next = request('/next');
        await vi.waitFor(() => expect(received).toHaveLength(3));
        expect(codec.Starts).toBe(2);
        codec.Hold = false;
        codec.Jobs.shift()?.(new Error('compression failed'));
        await failed;
        expect((await next).body).toBe(payload('/next'));
        expect(cache.Size).toBe(1);
        expect((await request('/fail')).body).toBe(payload('/fail'));
        expect(codec.Starts).toBe(4);
    });

    it('retains synchronous compression when offload is disabled', async () => {
        await listen({ maxConcurrent: 0 });
        expect((await request('/large')).body).toBe(payload('/large'));
        expect(codec.Starts).toBe(0);
        expect(codec.SyncLevels).toEqual([4]);
    });

    it('keeps small responses synchronous and sends a deferred body only once', async () => {
        await listen();
        expect((await request('/small')).body).toContain('xxx');
        expect(codec.Starts).toBe(0);
        expect((await request('/twice')).body).toBe(payload('/twice'));
        expect(callbacks.slice().sort()).toEqual(['/small', '/twice', 'second']);
        expect(codec.Starts).toBe(1);
    });
});
