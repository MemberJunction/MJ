import { Readable } from 'node:stream';
import { RunView } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ArtifactSnapshotService } from '../../artifactHosting/ArtifactSnapshotService.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentLiveBlockEngine } from '@memberjunction/core-entities';
import { ValidatePageSpec } from '@memberjunction/public-pages-core';
import { ApiRoute } from '../../apiRoot.js';
import { SnapshotDigest } from '../../artifactHosting/ArtifactSnapshotSigner.js';
import { SanitizeDomainResponseHeaders } from '../../pages/pagesRequest.js';
import { CompiledPageCache, StaticPageCacheControl } from '../../pages/pageArtifactDelivery.js';
import { DeliveryFixture } from './artifactDeliveryFixture.js';
import { AddNestedVideo, BLOCK, NOW, Spec, VERSION } from '../artifactHosting/fixture.js';

// These unit fixtures route through ApiRoute without loading a deployment's database settings.
vi.mock('../../config.js', () => ({ configInfo: { apiBasePath: '/api', publicUrl: 'https://service.example.org/api' } }));

const isolatedProvider = vi.hoisted(() => vi.fn());
vi.mock('../../isolatedProvider.js', () => ({ CreateIsolatedProvider: isolatedProvider }));
vi.mock('@memberjunction/storage', () => ({ FileStorageEngine: { Instance: {
    ResolveFileObject: async () => ({ Account: { ID: 'account' }, ObjectKey: 'private-location', Driver: {
        SupportsStreaming: true, GetObjectMetadata: async () => ({ size: 4 }),
        GetObjectStream: async () => ({ Stream: Readable.from(['film']), ContentLength: 4 })
    } })
} } }));

afterEach(() => vi.unstubAllEnvs());

function configuredDelivery() {
    const world = DeliveryFixture(true);
    isolatedProvider.mockResolvedValue(world.provider);
    vi.stubEnv('MJ_PAGES_CONTEXT_USER', world.contextUser.Name);
    vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([world.system, world.contextUser, world.publisher]);
    return world;
}

describe('Approved public page delivery', () => {
    it('serves verified evidence to a least-privilege Pages principal whose RLS hides all renditions', async () => {
        const world = configuredDelivery();
        world.store();
        const direct = await new RunView(world.provider).RunView<{ ID: string }>({
            EntityName: 'MJ: Artifact Renditions', ResultType: 'simple', Fields: ['ID']
        }, world.contextUser);
        expect(direct.Success).toBe(true);
        expect(direct.Results).toEqual([]);
        const page = await world.get();
        expect(page.Body).toContain('Approved copy');
        expect(page.Body).not.toContain('EvidenceJSON');
        expect(isolatedProvider).toHaveBeenCalled();
        const read = world.provider.RunViewCalls.at(-1);
        expect(read?.EntityName).toBe('MJ: Artifact Renditions');
        expect(read?.ExtraFilter).toBe("RecipeKey LIKE 'page-embed:" + VERSION + ":%'");
    });
    it('captures and streams a nested video through the signed Page asset route under least privilege', async () => {
        const world = configuredDelivery();
        const { file } = AddNestedVideo(world);
        await new ArtifactSnapshotService(world.signer).CapturePageVersionSnapshots(
            world.provider, await world.draft(), world.spec, world.publisher, { Now: NOW });
        world.version.Status = 'Published';
        const url = ApiRoute('/pages/_media/' + VERSION + '/' + BLOCK) + '?asset=asset-2';
        const page = await world.get();
        expect(page.Body).toContain(url);
        expect(page.Body).not.toContain('private-location');
        const video = await world.get(url);
        expect(video.Status).toBe(200);
        expect(video.Headers.get('content-type')).toBe('video/mp4');
        expect(video.Body).toBe('film');
        expect((await world.get(url.replace('asset-2', 'asset-3'))).Status).toBe(404);
        file.ProviderKey = 'replaced';
        expect((await world.get(url)).Status).toBe(404);
    });
    it('expires after an incomplete sweep, then resumes delivery after successful reauthorization', async () => {
        const world = DeliveryFixture();
        const service = new ArtifactSnapshotService(world.signer);
        const old = new Date(NOW.getTime() - 660_000);
        await service.CapturePageVersionSnapshots(world.provider, await world.draft(), world.spec, world.publisher, { Now: old });
        world.version.Status = 'Published';
        world.refresh.mockRejectedValueOnce(new Error('ETIMEDOUT'));
        expect((await service.SweepAndRefreshActiveSnapshots(world.provider, NOW)).Failed).toBe(1);
        expect((await world.get()).Body).not.toContain('Approved copy');
        expect((await service.SweepAndRefreshActiveSnapshots(world.provider, NOW)).Authorized).toBe(1);
        expect((await world.get()).Body).toContain('Approved copy');
    });
    it('fails closed on an unavailable evidence store even after a successful render', async () => {
        const world = DeliveryFixture();
        world.store();
        const warm = await world.get();
        expect(warm.Body).toContain('Approved copy');
        world.provider.Options.FailRunViewOn = ['MJ: Artifact Renditions'];
        const response = await world.get(ApiRoute('/pages/report'), { 'If-None-Match': warm.Headers.get('etag')! });
        expect(response.Body).toMatch(/unavailable/i);
        expect(response.Body).not.toContain('Approved copy');
        expect(response.Headers.get('cache-control')).toContain('no-store');
    });
    it('reuses byte-identical HTML and hash CSP after fresh status and evidence reads only', async () => {
        const world = DeliveryFixture();
        world.store();
        const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock');
        const first = await world.get();
        expect(first.Status).toBe(200);
        expect(first.Body).toContain('Approved copy');
        expect(first.Headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
        expect(first.Headers.get('content-security-policy')).toContain('sha256-');
        expect(first.Body).not.toContain('nonce=');
        const tag = first.Headers.get('etag')!;
        expect(tag).toMatch(/^W\/"mjpage-[a-f0-9]{64}"$/);
        expect(first.Headers.get('vary')).toBe('Authorization, Cookie, Origin, Accept-Encoding');
        world.provider.RunViewCalls.length = 0;
        const second = await world.get(ApiRoute('/pages/report') + '?mode=live', {
            'X-MJ-Mode': 'Live', 'X-Forwarded-Proto': 'http',
            'X-Forwarded-Host': 'other.invalid', 'X-Original-URL': '/other'
        });
        expect(second.Body).toBe(first.Body);
        expect(second.Body).not.toContain('other.invalid');
        expect(execute).not.toHaveBeenCalled();
        const queries = world.provider.RunViewCalls;
        expect(queries.some(call => call.EntityName === 'MJ: Artifacts' || call.EntityName === 'MJ: Artifact Versions')).toBe(false);
        expect(queries.filter(call => ['MJ: Pages', 'MJ: Page Versions', 'MJ: Artifact Renditions'].includes(call.EntityName ?? ''))
            .every(call => call.BypassCache)).toBe(true);
        const conditional = await world.get(ApiRoute('/pages/report'), { 'If-None-Match': tag });
        expect(conditional.Status).toBe(304);
        expect((await world.get(ApiRoute('/pages/report'), { 'If-None-Match': '"other", ' + tag.slice(2) })).Status).toBe(304);
        expect(conditional.Body).toBe('');
        for (const header of ['etag', 'cache-control', 'vary', 'content-security-policy']) {
            expect(conditional.Headers.get(header)).toBe(first.Headers.get(header));
        }
    });

    it('keeps requests with credentials private without switching execution mode', async () => {
        const world = DeliveryFixture();
        world.store();
        const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock');
        const response = await world.get(ApiRoute('/pages/report') + '?mode=live', { Authorization: 'test', 'X-MJ-Mode': 'Live' });
        expect(response.Body).toContain('Approved copy');
        expect(response.Headers.get('cache-control')).toBe('private, no-store');
        expect(response.Headers.get('content-security-policy')).toContain('nonce-');
        expect(execute).not.toHaveBeenCalled();
    });

    it('skips compilation on warm hits and invalidates changed models', () => {
        const cache = new CompiledPageCache();
        const render = vi.fn(() => ({ Html: 'report', Csp: 'hash', ETag: 'digest' }));
        cache.Render('v', { digest: 'first' }, 0, render);
        cache.Render('v', { digest: 'first' }, 1, render);
        expect(render).toHaveBeenCalledTimes(1);
        cache.Render('v', { digest: 'second' }, 2, render);
        expect(render).toHaveBeenCalledTimes(2);
    });

    it('bounds explicit edge TTLs and keeps opt-out revalidation', async () => {
        const world = DeliveryFixture();
        world.store();
        world.version.Configuration = JSON.stringify({ CacheTTLSeconds: 900 });
        expect((await world.get()).Headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=60');
        expect(StaticPageCacheControl(90)).toContain('s-maxage=90, stale-while-revalidate=18');
        expect(StaticPageCacheControl(0)).toContain('must-revalidate');
        expect(StaticPageCacheControl(0.01)).toContain('s-maxage=1,');
    });

    it('keeps consent-dependent pages private with matching per-request nonces', async () => {
        const world = DeliveryFixture();
        world.page.Configuration = JSON.stringify({ EnableBeacon: true, ConsentMode: 'require_opt_in' });
        world.store();
        const response = await world.get();
        expect(response.Headers.get('cache-control')).toBe('private, no-store');
        expect(response.Headers.get('vary')).toBe('Authorization, Cookie, Origin');
        expect(response.Headers.get('content-security-policy')).toContain('nonce-');
        expect(response.Headers.has('etag')).toBe(false);
    });

    it('uses a nonce and no shared caching for an embedded form island', async () => {
        const world = DeliveryFixture();
        world.spec.Blocks.push({ ID: 'form', Type: 'form-embed', Props: { FormKey: 'pk_form', ActionUrl: ApiRoute('/forms/submit'),
            Config: { Fields: [{ Name: 'Email', Type: 'email', Required: true }] } } });
        world.version.SpecJSON = JSON.stringify(world.spec);
        world.payload.Approval.SpecDigest = SnapshotDigest(world.spec);
        world.store();
        const response = await world.get();
        expect(response.Body).toContain('Approved copy');
        expect(response.Body).toContain('data-island-kind="form"');
        expect(response.Headers.get('cache-control')).toBe('private, no-store');
        expect(response.Headers.get('content-security-policy')).toContain('nonce-');
        expect(response.Headers.has('etag')).toBe(false);
    });

    it('rejects prop overrides for an approved occurrence', () => {
        const spec = Spec();
        spec.VariantOverrides = { B: { BlockPropOverrides: { [BLOCK]: { Audience: 'Both' } } } };
        expect(ValidatePageSpec(spec).Valid).toBe(false);
    });

    it.each(['CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control', 'Surrogate-Control', 'ETag', 'Expires'])('protects %s', name => {
        expect(SanitizeDomainResponseHeaders({ [name]: 'override' })).toEqual({});
    });
});
