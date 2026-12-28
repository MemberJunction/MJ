/**
 * Security & resource-bound tests for `GET /media/:fileId`:
 * - Bounded per-request HTTP Range chunk cap (`MAX_MEDIA_RANGE_CHUNK_BYTES = 16 MiB` and custom caps)
 *   across both streaming and buffered storage drivers.
 * - 60-second TTL cached per-(user, file) permission re-check hook halting playback mid-stream
 *   within 60s when permissions are revoked, without caching denials or leaking across users/files.
 * - Default permission re-check failing closed for missing/inactive users, unreadable `MJ: Files`
 *   rows, or `StorageAccessEvaluator` refusals.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';

const mocks = vi.hoisted(() => ({
    driver: {
        SupportsStreaming: true,
        GetObjectStream: vi.fn(),
        GetObjectMetadata: vi.fn(),
        GetObject: vi.fn(),
    },
    fileLoad: vi.fn(),
    resolveFileObject: vi.fn(),
    assertTrackedObjectsReadable: vi.fn(),
    userById: vi.fn(),
}));

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: class {
        async GetEntityObject() {
            return {
                Load: mocks.fileLoad,
                ProviderKey: 'media/icf-briefing.mp4',
                ProviderID: '11111111-1111-4111-8111-111111111111',
                Name: 'icf-briefing.mp4',
                ContentType: 'video/mp4',
            };
        }
    },
}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: {
        Instance: {
            Config: vi.fn(),
            GetAccountsByProviderID: () => [{ ID: 'account-1' }],
            GetDriver: async () => mocks.driver,
            ResolveFileObject: mocks.resolveFileObject,
        },
    },
    StorageAccessEvaluator: {
        Instance: {
            AssertTrackedObjectsReadable: mocks.assertTrackedObjectsReadable,
        },
    },
    StorageObjectKeyOf: (f: { ProviderKey?: string | null; Name: string }) => f.ProviderKey || f.Name,
}));

vi.mock('../auth/index.js', () => ({
    GetSystemUser: vi.fn(async () => ({ ID: 'sys' })),
    GetUserByID: vi.fn(async (id: string) => mocks.userById(id)),
}));

import {
    ClampOpenRangeToMaxBytes,
    ClampRangeToMaxBytes,
    ClassifyMediaRangeHeader,
    ResolveSuffixRange,
} from '../rest/mediaRange.js';
import {
    CreateMediaStreamRouter,
    MAX_MEDIA_RANGE_CHUNK_BYTES,
    MEDIA_PERMISSION_CACHE_TTL_MS,
    MediaPermissionCache,
    type MediaStreamRouterOptions,
} from '../rest/MediaStreamHandler.js';
import { MediaAccessKeyManager } from '../rest/MediaAccessKeys.js';

const CLAIRE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const FILE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const FILE_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

describe('mediaRange chunk clamping helpers', () => {
    it('exports 16 MiB default Range cap and 60s default permission cache TTL', () => {
        expect(MAX_MEDIA_RANGE_CHUNK_BYTES).toBe(16 * 1024 * 1024);
        expect(MEDIA_PERMISSION_CACHE_TTL_MS).toBe(60_000);
    });

    it('clamps open-ended and oversized streaming ranges to maxChunkBytes', () => {
        expect(ClampOpenRangeToMaxBytes({ start: 0 }, 1024)).toEqual({ start: 0, end: 1023 });
        expect(ClampOpenRangeToMaxBytes({ start: 500, end: 5000 }, 1024)).toEqual({ start: 500, end: 1523 });
        expect(ClampOpenRangeToMaxBytes({ start: 500, end: 900 }, 1024)).toEqual({ start: 500, end: 900 });
    });

    it('clamps closed buffered ranges to maxChunkBytes', () => {
        expect(ClampRangeToMaxBytes({ start: 0, end: 9999 }, 1024)).toEqual({ start: 0, end: 1023 });
        expect(ClampRangeToMaxBytes({ start: 100, end: 500 }, 1024)).toEqual({ start: 100, end: 500 });
    });

    it('classifies single, suffix, multi-range, and invalid Range headers and resolves clamped suffix ranges', () => {
        expect(ClassifyMediaRangeHeader('bytes=0-100')).toEqual({ Kind: 'single', Start: 0, End: 100 });
        expect(ClassifyMediaRangeHeader('bytes=500-')).toEqual({ Kind: 'single', Start: 500 });
        expect(ClassifyMediaRangeHeader('bytes=-500')).toEqual({ Kind: 'suffix', SuffixLength: 500 });
        expect(ClassifyMediaRangeHeader('bytes=0-100, 200-300')).toEqual({ Kind: 'multi' });
        expect(ClassifyMediaRangeHeader('bytes=-0')).toEqual({ Kind: 'invalid' });
        expect(ClassifyMediaRangeHeader('bytes=500-100')).toEqual({ Kind: 'invalid' });
        expect(ClassifyMediaRangeHeader('items=0-100')).toEqual({ Kind: 'invalid' });

        expect(ResolveSuffixRange(500, 16_384, 4096)).toEqual({ start: 15_884, end: 16_383 });
        expect(ResolveSuffixRange(10_000, 16_384, 4096)).toEqual({ start: 6_384, end: 10_479 });
        expect(ResolveSuffixRange(500, 0, 4096)).toBeUndefined();
    });
});

describe('MediaPermissionCache', () => {
    it('caches positive grants for TTL, expires cleanly, and isolates by user and file', () => {
        let nowMs = 1_000;
        const cache = new MediaPermissionCache(60_000, () => nowMs);

        expect(cache.GetAllowed(CLAIRE_ID, FILE_A)).toBeNull();
        cache.SetAllowed(CLAIRE_ID, FILE_A);

        expect(cache.GetAllowed(CLAIRE_ID.toUpperCase(), FILE_A.toUpperCase())).toBe(true);
        expect(cache.GetAllowed(OTHER_USER_ID, FILE_A)).toBeNull();
        expect(cache.GetAllowed(CLAIRE_ID, FILE_B)).toBeNull();

        nowMs += 59_999;
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A)).toBe(true);

        nowMs += 1;
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A)).toBeNull();
    });

    it('supports targeted (user, file) and per-user invalidation', () => {
        const cache = new MediaPermissionCache(60_000, () => 10_000);
        cache.SetAllowed(CLAIRE_ID, FILE_A);
        cache.SetAllowed(CLAIRE_ID, FILE_B);
        cache.SetAllowed(OTHER_USER_ID, FILE_A);

        cache.Invalidate(CLAIRE_ID, FILE_A);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A)).toBeNull();
        expect(cache.GetAllowed(CLAIRE_ID, FILE_B)).toBe(true);
        expect(cache.GetAllowed(OTHER_USER_ID, FILE_A)).toBe(true);

        cache.Invalidate(CLAIRE_ID);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_B)).toBeNull();
        expect(cache.GetAllowed(OTHER_USER_ID, FILE_A)).toBe(true);
    });

    it('isolates cached decisions across distinct session contexts sharing one userId and invalidates cleanly', () => {
        const cache = new MediaPermissionCache(60_000, () => 10_000);
        const guestACtx = {
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'sid-a',
            SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444401' }],
            MagicLinkScope: { ResourceType: 'Artifact', ResourceID: FILE_A },
        };
        const guestBCtx = {
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'sid-b',
            SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444401' }],
            MagicLinkScope: { ResourceType: 'Artifact', ResourceID: FILE_B },
        };

        cache.SetAllowed(CLAIRE_ID, FILE_A, guestACtx);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestACtx)).toBe(true);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestBCtx)).toBeNull();
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A)).toBeNull();

        cache.SetAllowed(CLAIRE_ID, FILE_A, guestBCtx);
        cache.Invalidate(CLAIRE_ID, FILE_A, guestACtx);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestACtx)).toBeNull();
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestBCtx)).toBe(true);

        // Invalidate without sessionContext clears all session variants for (userId, fileId)
        cache.SetAllowed(CLAIRE_ID, FILE_A, guestACtx);
        cache.Invalidate(CLAIRE_ID, FILE_A);
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestACtx)).toBeNull();
        expect(cache.GetAllowed(CLAIRE_ID, FILE_A, guestBCtx)).toBeNull();
    });
});

describe('GET /media/:fileId Range cap and 60s cached revocation hook', () => {
    let server: http.Server | undefined;
    let port = 0;

    async function startRouter(options?: MediaStreamRouterOptions): Promise<void> {
        const app = express();
        app.use('/media', CreateMediaStreamRouter(options));
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        port = (server.address() as AddressInfo).port;
    }

    async function getMedia(fileId: string, token: string, range?: string): Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        body: Buffer;
    }> {
        const headers: http.OutgoingHttpHeaders = {};
        if (range) headers.Range = range;
        const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: `/media/${fileId}?token=${token}`, headers })
                .once('response', resolve)
                .once('error', reject);
        });
        const body = await buffer(res);
        return { status: res.statusCode ?? 0, headers: res.headers, body };
    }

    beforeEach(() => {
        mocks.driver.SupportsStreaming = true;
        mocks.driver.GetObjectStream.mockReset();
        mocks.driver.GetObjectMetadata.mockReset();
        mocks.driver.GetObject.mockReset();
        mocks.fileLoad.mockReset().mockResolvedValue(true);
        mocks.resolveFileObject.mockReset().mockResolvedValue({ Driver: mocks.driver, ObjectKey: 'media/icf-briefing.mp4' });
        mocks.assertTrackedObjectsReadable.mockReset().mockResolvedValue(undefined);
        mocks.userById.mockReset().mockReturnValue({ ID: CLAIRE_ID, IsActive: true, Email: 'claire.dubois@icf.example' });
    });

    afterEach(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server!.close(() => resolve()));
            server = undefined;
        }
    });

    it('caps open-ended and oversized Range requests on the streaming path', async () => {
        const chunkCap = 4096;
        const fullPayload = Buffer.alloc(16_384, 0x42);
        mocks.driver.GetObjectStream.mockImplementation(async ({ Range }: { Range?: { Start: number; End?: number } }) => {
            const start = Range?.Start ?? 0;
            const end = Math.min(Range?.End ?? fullPayload.length - 1, fullPayload.length - 1);
            const slice = fullPayload.subarray(start, end + 1);
            const s = new PassThrough();
            s.end(slice);
            return {
                Stream: s,
                ContentType: 'video/mp4',
                ContentLength: slice.length,
                ContentRange: { Start: start, End: end, Total: fullPayload.length },
            };
        });

        await startRouter({
            MaxRangeChunkBytes: chunkCap,
            CheckFilePermission: async () => true,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;

        // Open-ended Range: bytes=0- must be clamped to 0..4095 (4096 bytes)
        const openRes = await getMedia(FILE_A, token, 'bytes=0-');
        expect(openRes.status).toBe(206);
        expect(openRes.headers['content-range']).toBe('bytes 0-4095/16384');
        expect(openRes.body.length).toBe(chunkCap);
        expect(mocks.driver.GetObjectStream).toHaveBeenLastCalledWith({
            fullPath: 'media/icf-briefing.mp4',
            Range: { Start: 0, End: 4095 },
        });

        // Oversized explicit Range: bytes=1000-15000 must be clamped to 1000..5095 (4096 bytes)
        const oversizedRes = await getMedia(FILE_A, token, 'bytes=1000-15000');
        expect(oversizedRes.status).toBe(206);
        expect(oversizedRes.headers['content-range']).toBe('bytes 1000-5095/16384');
        expect(oversizedRes.body.length).toBe(chunkCap);
    });

    it('caps open-ended and oversized Range requests on the buffered fallback path', async () => {
        const chunkCap = 2048;
        const fullPayload = Buffer.alloc(10_000, 0x55);
        mocks.driver.SupportsStreaming = false;
        mocks.driver.GetObject.mockResolvedValue(fullPayload);

        await startRouter({
            MaxRangeChunkBytes: chunkCap,
            CheckFilePermission: async () => true,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;
        const res = await getMedia(FILE_A, token, 'bytes=500-');
        expect(res.status).toBe(206);
        expect(res.headers['content-range']).toBe('bytes 500-2547/10000');
        expect(res.headers['content-length']).toBe(String(chunkCap));
        expect(res.body.length).toBe(chunkCap);
    });

    it('stops playback mid-stream with 403 once the 60-second permission cache expires after revocation', async () => {
        let nowMs = 100_000;
        let hasAccess = true;
        const checkPermission = vi.fn(async () => hasAccess);

        mocks.driver.SupportsStreaming = false;
        mocks.driver.GetObject.mockResolvedValue(Buffer.alloc(8192, 0x33));

        await startRouter({
            MaxRangeChunkBytes: 1024,
            PermissionCacheTtlMs: MEDIA_PERMISSION_CACHE_TTL_MS,
            CheckFilePermission: checkPermission,
            Now: () => nowMs,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;

        // Chunk 1 at t=0: allowed, permission check called once
        const chunk1 = await getMedia(FILE_A, token, 'bytes=0-1023');
        expect(chunk1.status).toBe(206);
        expect(checkPermission).toHaveBeenCalledTimes(1);

        // Permission revoked at t=10s; chunk 2 at t=30s hits cache (within 60s TTL)
        hasAccess = false;
        nowMs += 30_000;
        const chunk2 = await getMedia(FILE_A, token, 'bytes=1024-2047');
        expect(chunk2.status).toBe(206);
        expect(checkPermission).toHaveBeenCalledTimes(1);

        // At t=60s (TTL elapsed): re-check runs, observes revocation, and halts playback with 403!
        nowMs += 30_000;
        const chunk3 = await getMedia(FILE_A, token, 'bytes=2048-3071');
        expect(chunk3.status).toBe(403);
        expect(checkPermission).toHaveBeenCalledTimes(2);
        expect(chunk3.body.length).toBe(0);

        // Denials are not cached: re-granting access immediately allows playback again
        hasAccess = true;
        const chunk4 = await getMedia(FILE_A, token, 'bytes=2048-3071');
        expect(chunk4.status).toBe(206);
        expect(checkPermission).toHaveBeenCalledTimes(3);
    });

    it('default permission re-check fails closed when user is missing/inactive or file load is denied', async () => {
        mocks.driver.SupportsStreaming = false;
        mocks.driver.GetObject.mockResolvedValue(Buffer.from('media-bytes'));
        await startRouter();

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;

        // Case 1: missing user → 403
        mocks.userById.mockReturnValue(undefined);
        expect((await getMedia(FILE_A, token, 'bytes=0-5')).status).toBe(403);

        // Case 2: inactive user → 403
        mocks.userById.mockReturnValue({ ID: CLAIRE_ID, IsActive: false });
        expect((await getMedia(FILE_A, token, 'bytes=0-5')).status).toBe(403);

        // Case 3: active user, MJ: Files Load returns false (RLS revoked) → 403
        mocks.userById.mockReturnValue({ ID: CLAIRE_ID, IsActive: true });
        mocks.fileLoad.mockResolvedValue(false);
        expect((await getMedia(FILE_A, token, 'bytes=0-5')).status).toBe(403);

        // Case 4: active user, MJ: Files Load succeeds, storage access succeeds → 206
        mocks.fileLoad.mockResolvedValue(true);
        const okRes = await getMedia(FILE_A, token, 'bytes=0-4');
        expect(okRes.status).toBe(206);
        expect(okRes.body.toString()).toBe('media');
    });

    it('resolves and clamps suffix Range requests (bytes=-N) against object size on the streaming path', async () => {
        const chunkCap = 4096;
        const fullPayload = Buffer.alloc(16_384, 0x6b);
        mocks.driver.GetObjectMetadata.mockResolvedValue({
            name: 'icf-briefing.mp4',
            path: 'media',
            fullPath: 'media/icf-briefing.mp4',
            size: fullPayload.length,
            contentType: 'video/mp4',
            lastModified: new Date(),
            isDirectory: false,
        });
        mocks.driver.GetObjectStream.mockImplementation(async ({ Range }: { Range?: { Start: number; End?: number } }) => {
            const start = Range?.Start ?? 0;
            const end = Math.min(Range?.End ?? fullPayload.length - 1, fullPayload.length - 1);
            const slice = fullPayload.subarray(start, end + 1);
            const s = new PassThrough();
            s.end(slice);
            return {
                Stream: s,
                ContentType: 'video/mp4',
                ContentLength: slice.length,
                ContentRange: { Start: start, End: end, Total: fullPayload.length },
            };
        });

        await startRouter({
            MaxRangeChunkBytes: chunkCap,
            CheckFilePermission: async () => true,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;

        // Suffix within cap: bytes=-500 -> exact tail 15884-16383/16384
        const smallSuffix = await getMedia(FILE_A, token, 'bytes=-500');
        expect(smallSuffix.status).toBe(206);
        expect(smallSuffix.headers['content-range']).toBe('bytes 15884-16383/16384');
        expect(smallSuffix.body.length).toBe(500);
        expect(mocks.driver.GetObjectStream).toHaveBeenLastCalledWith({
            fullPath: 'media/icf-briefing.mp4',
            Range: { Start: 15_884, End: 16_383 },
        });

        // Suffix exceeding cap: bytes=-10000 -> starts at 6384, clamped to 4096 bytes (6384-10479/16384)
        const largeSuffix = await getMedia(FILE_A, token, 'bytes=-10000');
        expect(largeSuffix.status).toBe(206);
        expect(largeSuffix.headers['content-range']).toBe('bytes 6384-10479/16384');
        expect(largeSuffix.body.length).toBe(chunkCap);
        expect(mocks.driver.GetObjectStream).toHaveBeenLastCalledWith({
            fullPath: 'media/icf-briefing.mp4',
            Range: { Start: 6_384, End: 10_479 },
        });

        // Unsatisfiable bytes=-0 -> 416 without opening stream
        mocks.driver.GetObjectStream.mockClear();
        const zeroSuffix = await getMedia(FILE_A, token, 'bytes=-0');
        expect(zeroSuffix.status).toBe(416);
        expect(mocks.driver.GetObjectStream).not.toHaveBeenCalled();
    });

    it('rejects unsupported multi-range headers on the streaming path with 416 instead of falling back to 200', async () => {
        await startRouter({
            MaxRangeChunkBytes: 4096,
            CheckFilePermission: async () => true,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;
        const multiRes = await getMedia(FILE_A, token, 'bytes=0-100, 200-300');
        expect(multiRes.status).toBe(416);
        expect(multiRes.body.length).toBe(0);
        expect(mocks.driver.GetObjectStream).not.toHaveBeenCalled();
    });

    it('re-checks permission on TTL and destroys an active full 200 stream when access is revoked mid-stream', async () => {
        let nowMs = 50_000;
        let hasAccess = true;
        const checkPermission = vi.fn(async () => hasAccess);
        const sourceStream = new PassThrough();

        mocks.driver.GetObjectStream.mockResolvedValue({
            Stream: sourceStream,
            ContentType: 'video/mp4',
            ContentLength: 2048,
        });

        await startRouter({
            MaxRangeChunkBytes: 4096,
            PermissionCacheTtlMs: MEDIA_PERMISSION_CACHE_TTL_MS,
            CheckFilePermission: checkPermission,
            Now: () => nowMs,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;
        const firstChunk = Buffer.alloc(1024, 0x41);
        const secretSecondChunk = Buffer.alloc(1024, 0x5a);

        const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: `/media/${FILE_A}?token=${token}` })
                .once('response', resolve)
                .once('error', reject);
        });
        expect(res.statusCode).toBe(200);
        expect(checkPermission).toHaveBeenCalledTimes(1);

        const received: Buffer[] = [];
        const firstReceived = new Promise<void>((resolve) => {
            res.on('data', (chunk: Buffer) => {
                received.push(chunk);
                if (Buffer.concat(received).length >= firstChunk.length) {
                    resolve();
                }
            });
        });

        sourceStream.write(firstChunk);
        await firstReceived;

        // Revoke access and advance clock past 60s TTL before the next chunk arrives
        hasAccess = false;
        nowMs += MEDIA_PERMISSION_CACHE_TTL_MS;

        const streamDestroyed = once(sourceStream, 'close');
        const resClosed = new Promise<void>((resolve) => {
            res.once('close', () => resolve());
            res.once('error', () => resolve());
        });

        sourceStream.write(secretSecondChunk);
        await Promise.all([streamDestroyed, resClosed]);

        expect(checkPermission).toHaveBeenCalledTimes(2);
        expect(sourceStream.destroyed).toBe(true);
        const delivered = Buffer.concat(received);
        expect(delivered.equals(firstChunk)).toBe(true);
        expect(delivered.includes(0x5a)).toBe(false);
    });

    it('destroys a stalled full 200 stream via the TTL timer when permission is revoked while idle', async () => {
        let hasAccess = true;
        const checkPermission = vi.fn(async () => hasAccess);
        const sourceStream = new PassThrough();

        mocks.driver.GetObjectStream.mockResolvedValue({
            Stream: sourceStream,
            ContentType: 'video/mp4',
            ContentLength: 2048,
        });

        await startRouter({
            MaxRangeChunkBytes: 4096,
            PermissionCacheTtlMs: 40,
            CheckFilePermission: checkPermission,
        });

        const token = MediaAccessKeyManager.Instance.Sign(FILE_A, CLAIRE_ID).Token;
        const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: `/media/${FILE_A}?token=${token}` })
                .once('response', resolve)
                .once('error', reject);
        });
        expect(res.statusCode).toBe(200);

        const received: Buffer[] = [];
        const firstReceived = new Promise<void>((resolve) => {
            res.on('data', (chunk: Buffer) => {
                received.push(chunk);
                resolve();
            });
        });
        sourceStream.write(Buffer.from('head'));
        await firstReceived;

        // Revoke permission while no more chunks are arriving; TTL timer must destroy the stream
        hasAccess = false;
        const streamDestroyed = once(sourceStream, 'close');
        const resClosed = new Promise<void>((resolve) => {
            res.once('close', () => resolve());
            res.once('error', () => resolve());
        });
        await Promise.all([streamDestroyed, resClosed]);

        expect(sourceStream.destroyed).toBe(true);
        expect(checkPermission.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
});
