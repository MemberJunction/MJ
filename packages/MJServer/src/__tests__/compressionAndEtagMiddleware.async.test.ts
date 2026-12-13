import { describe, it, expect } from 'vitest';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import type express from 'express';
import {
    CompressBufferWithCacheAsync,
    ComputeWeakETag,
    CreateCompressionAndEtagMiddleware,
    PrecompressedResponseCache,
    ShouldCompressAsync,
} from '../http/compressionAndEtagMiddleware.js';

/**
 * Large responses are compressed on the libuv thread pool instead of synchronously on the event
 * loop. Synchronous brotli on a 2.3 MB RunView response blocks every other request on the process
 * for about 12 ms. These cases pin that the bytes on the wire are unchanged, that the work really
 * leaves `end()`, and that the response still goes out when compression is skipped or fails.
 */

const ASYNC_BODY_BYTES = 256 * 1024;

/** A JSON body of at least `minBytes`, compressible like a real RunView response. */
function jsonBody(minBytes: number): string {
    const rows: { ID: number; Name: string; Description: string }[] = [];
    let size = 0;
    for (let i = 0; size < minBytes; i++) {
        const row = { ID: i, Name: `Row ${i}`, Description: `Description for row ${i} `.repeat(4) };
        rows.push(row);
        size += JSON.stringify(row).length;
    }
    return JSON.stringify({ data: { Results: rows } });
}

/** The brotli settings the middleware uses for dynamic responses. */
function brotliSync(body: Buffer): Buffer {
    return zlib.brotliCompressSync(body, {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
        },
    });
}

/** A minimal stand-in for an Express response that records what reaches the real `end()`. */
class FakeResponse {
    public statusCode = 200;
    public headersSent = false;
    public destroyed = false;
    public readonly Headers = new Map<string, string>();
    public Ended: Buffer | null = null;
    public EndCalls = 0;

    public getHeader(name: string): string | undefined {
        return this.Headers.get(name.toLowerCase());
    }
    public setHeader(name: string, value: string): void {
        this.Headers.set(name.toLowerCase(), value);
    }
    public removeHeader(name: string): void {
        this.Headers.delete(name.toLowerCase());
    }
    public write(): boolean {
        this.headersSent = true;
        return true;
    }
    public end(chunk?: unknown, cb?: unknown): this {
        this.EndCalls++;
        this.headersSent = true;
        this.Ended = Buffer.isBuffer(chunk) ? chunk : Buffer.alloc(0);
        if (typeof chunk === 'function') (chunk as () => void)();
        if (typeof cb === 'function') (cb as () => void)();
        return this;
    }
}

function fakeRequest(headers: Record<string, string>): express.Request {
    return { headers, method: 'POST', url: '/graphql', originalUrl: '/graphql' } as unknown as express.Request;
}

/** Runs the middleware over a fake response, then lets the caller drive `res.end()`. */
function withMiddleware(acceptEncoding: string, cache = new PrecompressedResponseCache()) {
    const res = new FakeResponse();
    res.setHeader('Content-Type', 'application/json');
    const middleware = CreateCompressionAndEtagMiddleware(cache);
    middleware(fakeRequest({ 'accept-encoding': acceptEncoding }), res as unknown as express.Response, () => undefined);
    return { res, cache, wrapped: res as unknown as express.Response };
}

/** Resolves once the fake response has reached the real `end()`; fails after five seconds. */
async function untilEnded(res: FakeResponse): Promise<void> {
    const deadline = Date.now() + 5000;
    while (res.EndCalls === 0) {
        if (Date.now() > deadline) throw new Error('response was never ended');
        await new Promise(resolve => setTimeout(resolve, 2));
    }
}

describe('ShouldCompressAsync', () => {
    it('keeps small bodies inline and moves large ones off the event loop', () => {
        expect(ShouldCompressAsync(1024)).toBe(false);
        expect(ShouldCompressAsync(64 * 1024 - 1)).toBe(false);
        expect(ShouldCompressAsync(64 * 1024)).toBe(true);
        expect(ShouldCompressAsync(10 * 1024 * 1024)).toBe(true);
    });
});

describe('CompressBufferWithCacheAsync', () => {
    it('produces the same brotli bytes as the synchronous path', async () => {
        const body = Buffer.from(jsonBody(ASYNC_BODY_BYTES));
        const compressed = await CompressBufferWithCacheAsync(body, 'br', null, new PrecompressedResponseCache());
        expect(compressed.equals(brotliSync(body))).toBe(true);
    });

    it('produces the same gzip bytes as the synchronous path', async () => {
        const body = Buffer.from(jsonBody(ASYNC_BODY_BYTES));
        const compressed = await CompressBufferWithCacheAsync(body, 'gzip', null, new PrecompressedResponseCache());
        expect(compressed.equals(zlib.gzipSync(body, { level: 6 }))).toBe(true);
    });

    it('stores the result under the ETag and serves it from the cache next time', async () => {
        const body = Buffer.from(jsonBody(ASYNC_BODY_BYTES));
        const etag = ComputeWeakETag(body);
        const cache = new PrecompressedResponseCache();

        const first = await CompressBufferWithCacheAsync(body, 'br', etag, cache);
        const second = await CompressBufferWithCacheAsync(body, 'br', etag, cache);

        expect(cache.Size).toBe(1);
        expect(second).toBe(first);
    });

    it('does not cache when there is no ETag', async () => {
        const cache = new PrecompressedResponseCache();
        await CompressBufferWithCacheAsync(Buffer.from(jsonBody(ASYNC_BODY_BYTES)), 'gzip', null, cache);
        expect(cache.Size).toBe(0);
    });
});

describe('CreateCompressionAndEtagMiddleware: large responses', () => {
    it('returns from end() before compressing, then sends the compressed body', async () => {
        const body = jsonBody(ASYNC_BODY_BYTES);
        const { res, wrapped } = withMiddleware('br, gzip');

        const returned = wrapped.end(body);

        // Nothing has been sent yet: the compression is running on the thread pool.
        expect(returned).toBe(wrapped);
        expect(res.EndCalls).toBe(0);

        await untilEnded(res);
        expect(res.EndCalls).toBe(1);
        expect(res.getHeader('Content-Encoding')).toBe('br');
        expect(res.getHeader('Content-Length')).toBe(String(res.Ended!.byteLength));
        expect(res.getHeader('ETag')).toBe(ComputeWeakETag(Buffer.from(body)));
        expect(res.getHeader('Vary')).toBe('Accept-Encoding');
        expect(zlib.brotliDecompressSync(res.Ended!).toString('utf8')).toBe(body);
    });

    it('calls the end() callback once the body is sent', async () => {
        const { res, wrapped } = withMiddleware('gzip');
        let calledBack = false;

        wrapped.end(jsonBody(ASYNC_BODY_BYTES), () => { calledBack = true; });
        expect(calledBack).toBe(false);

        await untilEnded(res);
        expect(calledBack).toBe(true);
        expect(res.getHeader('Content-Encoding')).toBe('gzip');
    });

    it('refuses a write after end() while compression is in flight, as Node does', async () => {
        const { res, wrapped } = withMiddleware('br');
        wrapped.end(jsonBody(ASYNC_BODY_BYTES));

        let writeError: Error | null | undefined;
        const accepted = wrapped.write('late', (err) => { writeError = err; });

        expect(accepted).toBe(false);
        expect(writeError).toBeInstanceOf(Error);
        await untilEnded(res);
        expect(res.EndCalls).toBe(1);
    });

    it('treats a second end() as a no-op', async () => {
        const { res, wrapped } = withMiddleware('br');
        wrapped.end(jsonBody(ASYNC_BODY_BYTES));
        wrapped.end('ignored');

        await untilEnded(res);
        await new Promise(resolve => setImmediate(resolve));
        expect(res.EndCalls).toBe(1);
    });

    it('sends nothing once the client has gone away', async () => {
        const { res, wrapped } = withMiddleware('br');
        wrapped.end(jsonBody(ASYNC_BODY_BYTES));
        res.destroyed = true;

        // Give the thread pool time to finish.
        await CompressBufferWithCacheAsync(Buffer.from('x'.repeat(ASYNC_BODY_BYTES)), 'br', null, new PrecompressedResponseCache());
        await new Promise(resolve => setImmediate(resolve));

        expect(res.EndCalls).toBe(0);
    });

    it('serves a repeat of the same body from the precompressed cache', async () => {
        const body = jsonBody(ASYNC_BODY_BYTES);
        const cache = new PrecompressedResponseCache();

        const first = withMiddleware('br', cache);
        first.wrapped.end(body);
        await untilEnded(first.res);

        const second = withMiddleware('br', cache);
        second.wrapped.end(body);
        await untilEnded(second.res);

        expect(cache.Size).toBe(1);
        expect(second.res.Ended!.equals(first.res.Ended!)).toBe(true);
    });
});

describe('CreateCompressionAndEtagMiddleware: small responses stay synchronous', () => {
    it('compresses a body under the threshold before end() returns', () => {
        const body = jsonBody(4 * 1024);
        const { res, wrapped } = withMiddleware('br');

        wrapped.end(body);

        expect(res.EndCalls).toBe(1);
        expect(res.getHeader('Content-Encoding')).toBe('br');
        expect(zlib.brotliDecompressSync(res.Ended!).toString('utf8')).toBe(body);
    });

    it('hands calls made after a synchronous end() to Node unchanged', () => {
        // The write-after-end guard covers only the window while a body is compressed off-thread.
        const { res, wrapped } = withMiddleware('br');
        wrapped.end(jsonBody(4 * 1024));

        expect(wrapped.write('late')).toBe(true);
        wrapped.end('again');
        expect(res.EndCalls).toBe(2);
    });

    it('sends a body under the compression threshold as is', () => {
        const { res, wrapped } = withMiddleware('br');

        wrapped.end('{"ok":true}');

        expect(res.EndCalls).toBe(1);
        expect(res.getHeader('Content-Encoding')).toBeUndefined();
        expect(res.Ended!.toString('utf8')).toBe('{"ok":true}');
    });
});

describe('CreateCompressionAndEtagMiddleware over HTTP', () => {
    it('serves large bodies compressed, and 304 on a matching If-None-Match, without compressing', async () => {
        const cache = new PrecompressedResponseCache();
        const middleware = CreateCompressionAndEtagMiddleware(cache);
        const body = jsonBody(ASYNC_BODY_BYTES);

        const server = http.createServer((req, res) => {
            middleware(req as never, res as never, () => {
                res.setHeader('Content-Type', 'application/json');
                res.statusCode = 200;
                res.end(body);
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected AddressInfo');

        const request = (headers: Record<string, string>) =>
            new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
                const req = http.request({ host: '127.0.0.1', port: address.port, path: '/graphql', method: 'GET', headers }, (res) => {
                    const chunks: Buffer[] = [];
                    res.on('data', (c: Buffer) => chunks.push(c));
                    res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
                });
                req.on('error', reject);
                req.end();
            });

        try {
            const br = await request({ 'Accept-Encoding': 'br' });
            expect(br.status).toBe(200);
            expect(br.headers['content-encoding']).toBe('br');
            expect(Number(br.headers['content-length'])).toBe(br.body.byteLength);
            expect(zlib.brotliDecompressSync(br.body).toString('utf8')).toBe(body);

            const gz = await request({ 'Accept-Encoding': 'gzip' });
            expect(gz.headers['content-encoding']).toBe('gzip');
            expect(zlib.gunzipSync(gz.body).toString('utf8')).toBe(body);

            const cachedEntries = cache.Size;
            const notModified = await request({ 'Accept-Encoding': 'br', 'If-None-Match': String(br.headers['etag']) });
            expect(notModified.status).toBe(304);
            expect(notModified.body.byteLength).toBe(0);
            expect(cache.Size).toBe(cachedEntries);
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });
});
