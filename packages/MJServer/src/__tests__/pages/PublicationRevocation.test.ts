import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { ApiRootPath, ApiRoute } from '../../apiRoot.js';
import { StorageIdentity } from '../../rest/StorageIdentity.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryFixture } from './artifactDeliveryFixture.js';
import { ARTIFACT, BLOCK, FILE, PAGE, PIN, RENDITION, VERSION } from '../artifactHosting/fixture.js';

// These unit fixtures route through ApiRoute without loading a deployment's database settings.
vi.mock('../../config.js', () => ({ configInfo: { apiBasePath: '/api', publicUrl: 'https://service.example.org/api' } }));

const storage = vi.hoisted(() => ({
    SupportsStreaming: true,
    GetObjectMetadata: vi.fn(async () => ({ size: 100_000_000 })),
    GetObjectStream: vi.fn(),
    GetObject: vi.fn()
}));
vi.mock('@memberjunction/storage', () => ({ FileStorageEngine: { Instance: {
    ResolveFileObject: async () => ({ Account: { ID: 'account' }, Driver: storage, ObjectKey: 'private-location' })
} } }));

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); storage.SupportsStreaming = true; });

function video() {
    const world = DeliveryFixture();
    const url = ApiRoute('/pages/_media/' + VERSION + '/' + BLOCK);
    const file = { ID: FILE, ProviderID: PAGE, ProviderKey: 'private-location', ContentType: 'video/mp4', __mj_UpdatedAt: new Date() };
    world.provider.Insert('MJ: Files', file);
    world.payload.Media.push({ Kind: 'Video', ArtifactID: ARTIFACT, ArtifactVersionID: PIN, OccurrenceKey: 'root',
        FileID: FILE, RenditionID: RENDITION, ContentType: file.ContentType, SizeBytes: 100_000_000, StorageObjectDigest: StorageIdentity(file, 'account') });
    world.payload.Model = { Kind: 'Video', Audience: 'Public', Verified: true, Media: { Kind: 'Video', Url: url.slice(ApiRootPath().length), ContentType: file.ContentType } };
    world.store();
    return { ...world, url };
}

describe('Publication status precedes conditional requests and asset access', () => {
    it('refuses drivers without range support and never calls the buffer fallback', async () => {
        const world = video();
        storage.SupportsStreaming = false;
        const response = await world.get(world.url, { Range: 'bytes=0-' });
        expect(response.Status).toBe(501);
        expect(storage.GetObject).not.toHaveBeenCalled();
    });
    it('checks the page again during an active transfer and aborts when paused', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        const world = video();
        const source = new PassThrough();
        const range = { Start: 0, End: 16 * 1024 * 1024 - 1 };
        storage.GetObjectStream.mockResolvedValueOnce({ Stream: source, ContentRange: { ...range, Total: 100_000_000 } });
        const client = world.open(world.url, { Range: 'bytes=0-' });
        const [headers] = await once(client, 'data');
        expect(String(headers)).toContain('206 Partial Content');
        expect(String(headers)).toContain('Cache-Control: no-store');
        expect(storage.GetObjectStream).toHaveBeenCalledWith({ fullPath: 'private-location', Range: range });
        expect(source.destroyed).toBe(false);
        world.page.Status = 'Paused';
        await vi.advanceTimersByTimeAsync(5000);
        expect(source.destroyed).toBe(true);
        client.destroy();
    });
    it.each(['Paused', 'Draft', 'Archived', 'Unpublished'])('returns a non-cacheable 404 after %s', async status => {
        const world = DeliveryFixture();
        world.payload.SvgAssets.root = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
        world.payload.Model = { Verified: true, Audience: 'Public', Kind: 'Diagram',
            Media: { Kind: 'Image', ContentType: 'image/svg+xml', Url: ApiRoute('/pages/_media/' + VERSION + '/' + BLOCK).slice(ApiRootPath().length) } };
        world.store();
        const before = await world.get();
        const media = ApiRoute('/pages/_media/' + VERSION + '/' + BLOCK);
        expect((await world.get(media)).Status).toBe(200);
        world.page.Status = status;
        for (const url of [ApiRoute('/pages/report'), media]) {
            const response = await world.get(url, { 'If-None-Match': before.Headers.get('etag')! });
            expect(response.Status).toBe(404);
            expect(response.Headers.get('cache-control')).toBe('no-store');
        }
    });
    it('refuses superseded versions with an otherwise valid ETag', async () => {
        const world = DeliveryFixture();
        world.store();
        const tag = (await world.get()).Headers.get('etag')!;
        world.version.Status = 'Superseded';
        expect((await world.get(ApiRoute('/pages/report'), { 'If-None-Match': tag })).Status).toBe(404);
    });
    it.each(['missing', 'withdrawn', 'changed', 'expired', 'different page'])('renders only unavailable for %s evidence', async reason => {
        const world = DeliveryFixture();
        if (reason === 'expired') world.payload.AuthorizedAt = '2025-01-01T00:00:00Z';
        if (reason === 'different page') world.payload.Approval.PageID = VERSION;
        if (reason !== 'missing') {
            const row = world.store();
            if (reason === 'withdrawn') row.Status = 'Cancelled';
            if (reason === 'changed') row.InputDigest = 'invalid';
        }
        const response = await world.get();
        expect(response.Body).toMatch(/unavailable/i);
        expect(response.Body).not.toContain('Approved copy');
        expect(response.Headers.get('cache-control')).toContain('no-store');
    });
});
