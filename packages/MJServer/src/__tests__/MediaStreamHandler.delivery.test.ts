/**
 * Delivery and resource use on the `/media` routes:
 *
 *  - A stored file is shown `inline` only when its content type cannot run script. A file whose
 *    declared type is HTML or SVG would otherwise execute as a document on the API origin.
 *  - `POST /media/upload-stage` checks the signed upload token before the body parser runs, so a
 *    caller without a token cannot make the process buffer a 100 MB body.
 *  - Downloads preserve byte ranges and socket backpressure across the compression middleware.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';

const driver = vi.hoisted(() => ({ SupportsStreaming: true, GetObjectStream: vi.fn(), GetObject: vi.fn() }));
vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: class {
        async GetEntityObject() {
            return { Load: async () => true, ProviderKey: 'key', ProviderID: 'storage', Name: 'file.bin', ContentType: 'text/plain' };
        }
    },
}));
vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: { Instance: {
        Config: vi.fn(),
        GetAccountsByProviderID: () => [{ ID: 'account' }],
        GetDriver: async () => driver,
    } },
}));
vi.mock('../auth/index.js', () => ({ GetSystemUser: vi.fn() }));

import { CreateCompressionAndEtagMiddleware } from '../http/compressionAndEtagMiddleware.js';
import { ContentDispositionFor } from '../rest/mediaContentDisposition.js';
import { CreateMediaStreamRouter } from '../rest/MediaStreamHandler.js';
import { MediaAccessKeyManager } from '../rest/MediaAccessKeys.js';

describe('ContentDispositionFor', () => {
    it.each([
        ['image/png'],
        ['image/jpeg'],
        ['IMAGE/WEBP'],
        ['video/mp4'],
        ['audio/mpeg'],
        ['application/pdf'],
        ['text/plain'],
        ['text/plain; charset=utf-8'],
        ['text/vtt'],
        ['text/vtt; charset=utf-8'],
    ])('shows %s inline', (contentType) => {
        expect(ContentDispositionFor(contentType, 'file.bin')).toBe('inline; filename="file.bin"');
    });

    it.each([
        ['text/html'],
        ['text/html; charset=utf-8'],
        ['image/svg+xml'],
        ['IMAGE/SVG+XML'],
        ['application/xhtml+xml'],
        ['text/xml'],
        ['application/javascript'],
        ['application/octet-stream'],
        ['application/pdf+html'],
        ['text/plainly'],
        [' image/png'],
        [''],
    ])('sends %j as a download', (contentType) => {
        expect(ContentDispositionFor(contentType, 'file.bin')).toBe('attachment; filename="file.bin"');
    });

    it('percent-encodes the file name, so a quote in it cannot end the header value', () => {
        expect(ContentDispositionFor('text/html', 'a"; x=".html')).toBe('attachment; filename="a%22%3B%20x%3D%22.html"');
    });
});

describe('POST /media/upload-stage', () => {
    let server: http.Server | undefined;

    afterEach(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server!.close(() => resolve()));
            server = undefined;
        }
    });

    async function startApp(): Promise<number> {
        const app = express();
        app.use('/media', CreateMediaStreamRouter());
        server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
        return (server.address() as AddressInfo).port;
    }

    /**
     * Declares a 500 MB body and sends none of it. A body parser that ran first would wait for
     * those bytes, so an answer arriving at once shows the token check ran before it.
     */
    function postWithoutSendingBody(port: number, authorization?: string, contentLength = 500 * 1024 * 1024): Promise<{ status: number; body: string }> {
        return new Promise((resolve, reject) => {
            const headers: http.OutgoingHttpHeaders = { 'Content-Type': 'application/octet-stream', 'Content-Length': contentLength };
            if (authorization) headers['Authorization'] = authorization;
            const req = http.request({ host: '127.0.0.1', port, path: '/media/upload-stage', method: 'POST', headers }, (res) => {
                let body = '';
                res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
                res.on('end', () => {
                    req.destroy();
                    resolve({ status: res.statusCode ?? 0, body });
                });
            });
            req.on('error', reject);
            req.flushHeaders();
        });
    }

    it('answers 401 without waiting for the body when there is no upload token', async () => {
        const port = await startApp();

        expect((await postWithoutSendingBody(port)).status).toBe(401);
    });

    it('answers 401 without waiting for the body when the token is not a signed upload token', async () => {
        const port = await startApp();
        const readToken = MediaAccessKeyManager.Instance.Sign('FILE-1', 'USER-1').Token;

        expect((await postWithoutSendingBody(port, 'Bearer not-a-token')).status).toBe(401);
        // A token signed for reading a file is not an upload token.
        expect((await postWithoutSendingBody(port, `Bearer ${readToken}`)).status).toBe(401);
    });

    it('lets a signed upload token through to the upload handler', async () => {
        const port = await startApp();
        const uploadToken = MediaAccessKeyManager.Instance.SignUpload('USER-1').Token;

        // An empty body is the handler's own refusal, so the request got past the token check.
        const response = await postWithoutSendingBody(port, `Bearer ${uploadToken}`, 0);

        expect(response.status).toBe(400);
        expect(response.body).toContain('Empty or invalid file payload');
    });

    it('answers 413 before buffering when Content-Length exceeds token maxBytes claim (F-12)', async () => {
        const port = await startApp();
        const cappedToken = MediaAccessKeyManager.Instance.SignUpload('USER-1', 10, 1024).Token;

        // Declares 2048 bytes against a 1024-byte token and sends zero bytes: must 413 immediately.
        const response = await postWithoutSendingBody(port, `Bearer ${cappedToken}`, 2048);

        expect(response.status).toBe(413);
        expect(response.body).toContain('1024');
    });

    it('answers 413 on chunked transfer (no Content-Length) when streamed body exceeds token maxBytes (F-12)', async () => {
        const port = await startApp();
        const cappedToken = MediaAccessKeyManager.Instance.SignUpload('USER-1', 10, 256).Token;

        const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
            const req = http.request(
                {
                    host: '127.0.0.1',
                    port,
                    path: '/media/upload-stage',
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${cappedToken}`,
                        'Content-Type': 'application/pdf',
                        'Transfer-Encoding': 'chunked',
                    },
                },
                (res) => {
                    let body = '';
                    res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
                    res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
                },
            );
            req.on('error', (err: NodeJS.ErrnoException) => {
                if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') reject(err);
            });
            req.write(Buffer.alloc(512, 0x61));
            req.end();
        });

        expect(response.status).toBe(413);
        expect(response.body).toContain('256');
    });

    it('accepts a payload within the token maxBytes claim and returns an UploadToken (F-12)', async () => {
        const port = await startApp();
        const cappedToken = MediaAccessKeyManager.Instance.SignUpload('USER-1', 10, 1024).Token;
        const payload = Buffer.from('hello attachment bytes', 'utf8');

        const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
            const req = http.request(
                {
                    host: '127.0.0.1',
                    port,
                    path: '/media/upload-stage',
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${cappedToken}`,
                        'Content-Type': 'text/plain',
                        'Content-Length': payload.length,
                        'x-file-name': 'note.txt',
                    },
                },
                (res) => {
                    let body = '';
                    res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
                    res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
                },
            );
            req.on('error', reject);
            req.end(payload);
        });

        expect(response.status).toBe(200);
        const parsed = JSON.parse(response.body) as { Success: boolean; UploadToken?: string; ContentLength?: number };
        expect(parsed.Success).toBe(true);
        expect(parsed.UploadToken).toMatch(/^upt_/);
        expect(parsed.ContentLength).toBe(payload.length);
    });
});

/** Real HTTP socket, router and compression stack. Storage alone controls when EOF arrives. */
describe('GET /media/:fileId delivery through the compression middleware', () => {
    let server: http.Server;
    let port: number;
    let stream: PassThrough;
    let closed: Promise<void>;
    const token = MediaAccessKeyManager.Instance.Sign('FILE-1', 'USER-1').Token;

    beforeEach(async () => {
        stream = new PassThrough();
        driver.SupportsStreaming = true;
        driver.GetObjectStream.mockReset().mockResolvedValue({ Stream: stream });
        const app = express();
        app.use(CreateCompressionAndEtagMiddleware());
        app.use('/media', (_req, res, next) => {
            closed = new Promise<void>(resolve => res.once('close', resolve));
            next();
        }, CreateMediaStreamRouter({ CheckFilePermission: async () => true }));
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        port = (server.address() as AddressInfo).port;
    });

    afterEach(async () => {
        server.closeAllConnections();
        stream.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    function request(range?: string): http.ClientRequest {
        const headers: http.OutgoingHttpHeaders = { 'Accept-Encoding': 'br, gzip' };
        if (range) headers.Range = range;
        return http.get({ host: '127.0.0.1', port, path: `/media/FILE-1?token=${token}`, headers });
    }

    async function response(range?: string): Promise<http.IncomingMessage> {
        return new Promise((resolve, reject) => request(range).once('response', resolve).once('error', reject));
    }

    it.each(['application/pdf', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'audio/mpeg'])(
        'delivers %s before EOF and lets a large write pause the source', async contentType => {
            // Exceed the socket high-water mark. The final bytes are withheld until the client sees data.
            const first = Buffer.alloc(256 * 1024, 37);
            const tail = Buffer.from('end');
            const paused = vi.fn();
            stream.on('pause', () => { if (!stream.readableEnded) paused(); });
            driver.GetObjectStream.mockResolvedValue({ Stream: stream, ContentType: contentType, ContentLength: first.length + tail.length });
            stream.write(first);
            const res = await response();
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toBe(contentType);
            expect(res.headers['content-disposition']).toBe(ContentDispositionFor(contentType, 'file.bin'));
            expect(res.headers['content-encoding']).toBeUndefined();
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => {
                if (!chunks.length) stream.end(tail);
                chunks.push(chunk);
            });
            await once(res, 'end');
            expect(paused).toHaveBeenCalled();
            expect(Buffer.concat(chunks).equals(Buffer.concat([first, tail]))).toBe(true);
        }
    );

    it.each([true, false])('delivers exact byte ranges for text with streaming=%s', async streaming => {
        const file = Buffer.from('prefix' + 'abcdef'.repeat(1024) + 'suffix');
        const slice = file.subarray(6, file.length - 6);
        const end = 6 + slice.length - 1;
        driver.SupportsStreaming = streaming;
        driver.GetObject.mockResolvedValue(file);
        driver.GetObjectStream.mockResolvedValue({
            Stream: stream, ContentType: 'text/plain', ContentLength: slice.length,
            ContentRange: { Start: 6, End: end, Total: file.length },
        });
        stream.end(slice);
        const res = await response(`bytes=6-${end}`);
        expect(res.statusCode).toBe(206);
        expect(res.headers['content-range']).toBe(`bytes 6-${end}/${file.length}`);
        expect(res.headers['content-length']).toBe(String(slice.length));
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.headers['cache-control']).toBe('private, no-store');
        expect((await buffer(res)).equals(slice)).toBe(true);
        if (streaming) {
            expect(driver.GetObjectStream).toHaveBeenCalledWith({ fullPath: 'key', Range: { Start: 6, End: end } });
        }
    });

    it('preserves 416 and the file size on an unsatisfiable buffered range', async () => {
        driver.SupportsStreaming = false;
        driver.GetObject.mockResolvedValue(Buffer.from('abc'));
        const res = await response('bytes=3-');
        expect(res.statusCode).toBe(416);
        expect(res.headers['content-range']).toBe('bytes */3');
        expect((await buffer(res)).length).toBe(0);
    });

    it('closes a stream opened after the client has already left', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let opening!: () => void;
        const waiting = new Promise<void>(resolve => { opening = resolve; });
        driver.GetObjectStream.mockImplementation(async () => {
            opening();
            await gate;
            return { Stream: stream };
        });
        const req = request();
        req.on('error', () => { /* intentional client abort */ });
        await waiting;
        req.destroy();
        await closed;
        const destroyed = once(stream, 'close');
        release();
        await destroyed;
        expect(stream.destroyed).toBe(true);
    });

    it('closes an open source when a client disconnects during delivery', async () => {
        stream.write('first');
        const res = await response();
        const destroyed = once(stream, 'close');
        res.destroy();
        await destroyed;
        expect(stream.destroyed).toBe(true);
    });

    it('returns a 500 if opening storage fails before headers', async () => {
        driver.GetObjectStream.mockRejectedValue(new Error('open failed'));
        const res = await response();
        expect(res.statusCode).toBe(500);
        expect((await buffer(res)).length).toBe(0);
    });

    it('aborts an incomplete body on a storage read error after headers', async () => {
        stream.write('first');
        const res = await response();
        const body = buffer(res);
        stream.destroy(new Error('read failed'));
        await expect(body).rejects.toThrow();
        expect(res.complete).toBe(false);
    });
});
