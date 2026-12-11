import { describe, it, expect, vi } from 'vitest';
import type express from 'express';

/**
 * When compressing a large response on the thread pool fails, the response must still go out,
 * uncompressed and with a correct Content-Length, rather than hang or error. A separate file
 * because `vi.mock` replaces `node:zlib` for the whole module graph.
 */

vi.mock('node:zlib', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:zlib')>();
    const fail = (_body: unknown, _options: unknown, callback: (err: Error | null, result: Buffer) => void): void => {
        setImmediate(() => callback(new Error('simulated compression failure'), Buffer.alloc(0)));
    };
    return { ...actual, brotliCompress: fail, gzip: fail };
});

const logError = vi.fn();
vi.mock('@memberjunction/core', () => ({ LogError: (message: string) => logError(message) }));

import { CreateCompressionAndEtagMiddleware, PrecompressedResponseCache } from '../http/compressionAndEtagMiddleware.js';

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
        return true;
    }
    public end(chunk?: unknown, cb?: unknown): this {
        this.EndCalls++;
        this.Ended = Buffer.isBuffer(chunk) ? chunk : Buffer.alloc(0);
        if (typeof cb === 'function') (cb as () => void)();
        return this;
    }
}

describe('CreateCompressionAndEtagMiddleware: compression failure', () => {
    it('sends the body uncompressed and logs the failure', async () => {
        const cache = new PrecompressedResponseCache();
        const res = new FakeResponse();
        res.setHeader('Content-Type', 'application/json');
        const req = { headers: { 'accept-encoding': 'br' }, method: 'POST', url: '/graphql', originalUrl: '/graphql' } as unknown as express.Request;
        CreateCompressionAndEtagMiddleware(cache)(req, res as unknown as express.Response, () => undefined);

        const body = JSON.stringify({ data: 'x'.repeat(200 * 1024) });
        let calledBack = false;
        (res as unknown as express.Response).end(body, () => { calledBack = true; });

        for (let i = 0; i < 100 && res.EndCalls === 0; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }

        expect(res.EndCalls).toBe(1);
        expect(res.Ended!.toString('utf8')).toBe(body);
        expect(res.getHeader('Content-Encoding')).toBeUndefined();
        expect(res.getHeader('Content-Length')).toBe(String(Buffer.byteLength(body)));
        expect(calledBack).toBe(true);
        expect(cache.Size).toBe(0);
        expect(logError).toHaveBeenCalledTimes(1);
        expect(String(logError.mock.calls[0][0])).toContain('simulated compression failure');
    });
});
