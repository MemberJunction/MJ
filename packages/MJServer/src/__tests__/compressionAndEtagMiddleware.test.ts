import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import * as zlib from 'node:zlib';
import { CreateCompressionAndEtagMiddleware, PrecompressedResponseCache } from '../http/compressionAndEtagMiddleware.js';

// Pause the actual codec at dispatch, so concurrent requests and disconnects are deterministic.
const codec = vi.hoisted(() => ({
    Jobs: new Array<(error?: Error) => void>(),
    Starts: 0,
    Hold: false,
    Throw: false,
}));
vi.mock('node:zlib', async importOriginal => {
    const real = await importOriginal<typeof zlib>();
    return {
        ...real,
        brotliCompress(body: Buffer, opts: zlib.BrotliOptions, cb: (error: Error | null, bytes?: Buffer) => void) {
            codec.Starts++;
            if (codec.Throw) throw new Error('setup failed');
            const run = (error?: Error) => error ? cb(error) : real.brotliCompress(body, opts, cb);
            if (codec.Hold) codec.Jobs.push(run);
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

    beforeEach(() => {
        codec.Jobs.length = 0;
        codec.Starts = 0;
        codec.Hold = false;
        codec.Throw = false;
        cache = new PrecompressedResponseCache();
        closed = [];
        callbacks = [];
        received = [];
    });

    afterEach(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    async function listen(settings: Settings = {}): Promise<void> {
        const app = express();
        app.use(CreateCompressionAndEtagMiddleware(cache, settings));
        app.get(/.*/, (req, res) => {
            const path = req.path;
            received.push(path);
            res.once('close', () => closed.push(path));
            res.setHeader('Content-Type', 'application/json');
            if (path.startsWith('/custom')) res.setHeader('ETag', 'W/"route-local-revision"');
            const body = path === '/small' ? JSON.stringify({ data: large.slice(0, 2048) }) : payload(path);
            res.write(body.slice(0, 10));
            res.end(body.slice(10), () => callbacks.push(path));
            if (path === '/twice') res.end(() => callbacks.push('second'));
        });
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        port = address.port;
    }

    function request(path: string, encoding = 'br', etag?: string, signal?: AbortSignal) {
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
            expect(Number(res.headers['content-length'])).toBe(bytes.length);
            const decoded = encoding === 'br' ? zlib.brotliDecompressSync(bytes) : zlib.gunzipSync(bytes);
            return { status: res.statusCode, body: decoded.toString(), etag: res.headers.etag };
        });
    }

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
        expect(await b).toEqual(first);
        expect(callbacks).toEqual(['/pair', '/pair']);
        expect((await request('/pair', 'gzip')).body).toEqual(first.body);
        expect((await request('/pair')).body).toEqual(first.body);
        expect(await request('/pair', 'br', first.etag)).toMatchObject({ status: 304, body: '' });
        expect(codec.Starts).toBe(1);
        expect(cache.Size).toBe(2);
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
