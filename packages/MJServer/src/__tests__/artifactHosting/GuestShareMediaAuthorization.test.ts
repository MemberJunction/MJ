import express from 'express';
import { InMemoryRequests } from '../pages/artifactDeliveryFixture.js';
import { CreateMediaStreamRouter, MediaPermissionCache } from '../../rest/MediaStreamHandler.js';
import { ApiRoute } from '../../apiRoot.js';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, type MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { AuthorizeGuestMedia, LoadArtifactGuestShareOperations, MintGuestMediaForSession, ResolveGuestArtifactSnapshotForSession } from '../../operations/ArtifactGuestShareServerOperations.js';
import { PublicGuestShareResolver } from '../../resolvers/PublicGuestShareResolver.js';
import { ExecuteServerPublishMediaRendition } from '../../resolvers/mediaRenditionPublishHelper.js';
import { ComputeMediaSessionContextKey, MediaAccessKeyManager, type MediaAccessSessionContext } from '../../rest/MediaAccessKeys.js';
import { InvalidateGuestMedia } from '../../rest/GuestMediaRevocation.js';
import { PumpBoundMedia, ResolveBoundRange } from '../../rest/BoundMediaStream.js';
import type { AppContext, UserPayload } from '../../types.js';
import { ArtifactSnapshotService } from '../../artifactHosting/ArtifactSnapshotService.js';
import { ARTIFACT, FILE, Fixture, NOW, PAGE, PIN, PUBLISHER, RENDITION, VERSION } from './fixture.js';

vi.mock('type-graphql', () => {
    const decorator = () => () => undefined;
    return { Arg: decorator, Ctx: decorator, Field: decorator, Int: Number, Mutation: decorator, ObjectType: decorator,
        Query: decorator, Resolver: decorator };
});
vi.mock('../../generic/ResolverBase.js', () => ({ ResolverBase: class {} }));
vi.mock('../../config.js', () => ({ configInfo: {
    apiBasePath: '/api', publicUrl: 'https://service.example.org/api', magicLink: { enabled: true, artifactGuestSharing: { enabled: true } }
} }));
const getProvider = vi.hoisted(() => vi.fn());
vi.mock('../../isolatedProvider.js', () => ({ CreateIsolatedProvider: getProvider }));
vi.mock('../../auth/index.js', () => ({ GetSystemUser: vi.fn(), GetUserByID: vi.fn() }));
vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: { Instance: {
        ResolveFileObject: async () => ({ Account: { ID: 'media' }, ObjectKey: 'not-public', Driver: {
            SupportsStreaming: true, GetObjectMetadata: async () => ({ size: 4 }),
            GetObjectStream: async () => ({ Stream: Readable.from([Buffer.from('film')]), ContentLength: 4 })
        } })
    } }
}));
vi.mock('../../util.js', () => ({ GetReadOnlyProvider: getProvider }));

const INVITE = '9a000000-1111-4111-8111-111111111111';
const LINK = '9b000000-1111-4111-8111-111111111111';
const GUEST = '9c000000-1111-4111-8111-111111111111';
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function bindGuest(world: ReturnType<typeof Fixture>, artifactID: string, pin: string, typeID: string) {
    const db = world.provider;
    vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([world.publisher]);
    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue();
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([
        { ID: typeID, Name: 'Video', DriverClass: 'VideoArtifactViewerPlugin' } as MJArtifactTypeEntity
    ]);
    const invite = db.Insert('MJ: Magic Link Invites', { ID: INVITE, Kind: 'resource-share', IdentityMode: 'anonymous', ResourceID: artifactID,
        Status: 'Active', CreatedByUserID: PUBLISHER, ExpiresAt: new Date(Date.now() + 70_000) });
    db.Insert('MJ: Artifact Guest Share Links', { ID: LINK, MagicLinkInviteID: INVITE, ArtifactID: artifactID, ArtifactVersionID: pin });
    const guest = new UserInfo(db, { ID: GUEST, Name: 'Guest', Type: 'User', IsActive: true });
    guest.IsMagicLinkAnonymous = true;
    guest.MagicLinkScope = { ResourceType: 'Artifacts', ResourceID: artifactID };
    const payload: UserPayload = { email: 'test@example.org', sessionId: 'session', userRecord: guest, tokenExpiresAtMs: Date.now() + 90_000,
        magicLinkScopes: [{ resourceType: 'Artifacts', resourceId: artifactID, inviteId: INVITE, appId: PAGE }] };
    const session: MediaAccessSessionContext = { IsMagicLinkAnonymous: true, MagicLinkScope: guest.MagicLinkScope,
        GuestShare: { InviteID: INVITE, LinkID: LINK, ArtifactVersionID: pin } };
    return { ...world, session, payload, invite };
}

function guestWorld() {
    const world = Fixture();
    const db = world.provider;
    Object.assign(world.source, { ContentMode: 'File', FileID: FILE, MimeType: 'video/mp4', Configuration: '{"token":"not-public"}' });
    db.Insert('MJ: Files', { ID: FILE, ProviderKey: 'not-public', ProviderID: PAGE, ContentType: 'video/mp4' });
    const rendition = db.Insert('MJ: Artifact Renditions', { ID: RENDITION, RecipeKey: 'cut', Status: 'Published', MediaKind: 'Video',
        OutputArtifactVersionID: PIN, FileID: FILE, ContainsRestrictedData: false });
    return { ...bindGuest(world, ARTIFACT, PIN, ARTIFACT), rendition };
}

describe('Session-derived guest media', () => {
    it.each(['recipe', 'rendition ID'])('keeps Page A and an issued guest stream pinned to cut v1 after republishing by %s', async match => {
        const world = Fixture();
        const db = world.provider;
        getProvider.mockReturnValue(db);
        LoadArtifactGuestShareOperations();
        db.Insert('MJ: Files', { ID: FILE, ProviderKey: 'not-public', ProviderID: PAGE, ContentType: 'video/mp4' });
        const input = { SourceArtifactID: ARTIFACT, SourceArtifactVersionID: PIN, SourceFileID: FILE,
            RecipeKey: 'movie-cut', TargetKind: 'Video' as const, Format: 'mp4', MimeType: 'video/mp4', Title: 'Movie' };
        const first = await ExecuteServerPublishMediaRendition(input, world.publisher, db);
        expect(first.Success, first.ErrorMessage).toBe(true);
        // Populate the joined Type column provided by the production artifact view.
        const child = db.Rows('MJ: Artifacts')[1];
        child.Type = 'Video';
        const guest = bindGuest(world, first.ChildArtifactID!, first.ChildArtifactVersionID!, String(child.TypeID));
        const service = new ArtifactSnapshotService(world.signer);
        Object.assign(world.spec.Blocks[0].Props, { ArtifactID: first.ChildArtifactID,
            VersionID: first.ChildArtifactVersionID, RenditionID: first.RenditionID });
        await service.CapturePageVersionSnapshots(db, await world.draft(), world.spec, world.publisher, { Now: NOW });
        world.version.Status = 'Published';
        const grant = await MintGuestMediaForSession(guest.payload, db);
        expect(grant.Success).toBe(true);
        const target = new URL(grant.Url!);
        const second = await ExecuteServerPublishMediaRendition({ ...input,
            RenditionID: match === 'recipe' ? undefined : first.RenditionID }, world.publisher, db);
        expect(second).toMatchObject({ Success: true, WasRepublish: true, ChildArtifactID: first.ChildArtifactID, ChildVersionNumber: 2 });
        const totals = await service.SweepAndRefreshActiveSnapshots(db, new Date(NOW.getTime() + 300_000));
        expect(totals).toMatchObject({ Authorized: 1, Withdrawn: 0, Failed: 0 });
        const http = InMemoryRequests(express().use(ApiRoute('/media'), CreateMediaStreamRouter({ CheckFilePermission: async () => false })));
        const stream = await http.get(target.pathname + target.search);
        expect(stream.Status).toBe(200);
        expect(stream.Body).toBe('film');
        const published = db.Rows('MJ: Artifact Renditions').filter(row => row.Status === 'Published');
        expect(published.map(row => row.OutputArtifactVersionID)).toEqual([first.ChildArtifactVersionID, second.ChildArtifactVersionID]);
        expect(published[1].InputDigest).not.toBe(published[0].InputDigest);
        expect(second.RenditionID).not.toBe(first.RenditionID);
        const lookups = db.RunViewCalls.filter(call => call.EntityName === 'MJ: Artifact Renditions' &&
            call.Fields?.includes('RecipeKey') && call.Fields.includes('DataPolicyJSON'));
        expect(lookups).toHaveLength(2);
        expect(lookups.every(call => call.OrderBy === '__mj_CreatedAt DESC')).toBe(true);
    });
    it('mints from context alone, with a strict expiry and no storage location', async () => {
        const world = guestWorld();
        getProvider.mockReturnValue(world.provider);
        const context: AppContext = { providers: [], dataSource: null, dataSources: [], userPayload: world.payload };
        const result = await new PublicGuestShareResolver().MintGuestMediaAccessToken(context);
        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(result.ExpiresAt!.getTime()).toBeLessThanOrEqual(Number(world.invite.ExpiresAt));
        const claim = MediaAccessKeyManager.Instance.Verify(new URL(result.Url!).searchParams.get('token')!);
        expect(claim.Valid && claim.Claims.SessionContext?.GuestShare).toEqual(world.session.GuestShare);
        expect(claim.Valid && claim.Claims.fileId).toBe(FILE);
        const resolved = await ResolveGuestArtifactSnapshotForSession(world.payload, world.provider);
        expect(resolved).toMatchObject({ HasGuestMedia: true, MediaKind: 'Video', MimeType: 'video/mp4' });
        expect(JSON.stringify(resolved)).not.toContain('not-public');
        expect(JSON.stringify(resolved)).not.toContain(FILE);
    });
    it('revalidates a minted guest grant on the real media route without consulting ordinary file permissions', async () => {
        const world = guestWorld();
        getProvider.mockReturnValue(world.provider);
        LoadArtifactGuestShareOperations();
        const grant = await MintGuestMediaForSession(world.payload, world.provider);
        expect(grant.Success).toBe(true);
        const target = new URL(grant.Url!);
        const cache = new MediaPermissionCache();
        cache.SetAllowed(GUEST, FILE, world.session);
        const check = vi.fn(async () => true);
        const router = CreateMediaStreamRouter({ PermissionCache: cache, CheckFilePermission: check });
        const http = InMemoryRequests(express().use(ApiRoute('/media'), router));
        const url = target.pathname + target.search;
        const response = await http.get(url);
        expect(response.Status).toBe(200);
        expect(response.Body).toBe('film');
        expect(response.Headers.get('cache-control')).toBe('private, no-store');
        world.rendition.ContainsRestrictedData = true;
        expect((await http.get(url)).Status).toBe(403);
        world.rendition.ContainsRestrictedData = false;
        world.invite.Status = 'Revoked';
        expect((await http.get(url)).Status).toBe(403);
        expect(check).not.toHaveBeenCalled();
        expect(cache.GetAllowed(GUEST, FILE, world.session)).toBe(true);
        InvalidateGuestMedia(INVITE);
        expect(cache.GetAllowed(GUEST, FILE, world.session)).toBeNull();
    });
    it.each(['session', 'four hours'])('limits a consumed invite to the shorter of the session and four hours (%s)', async limit => {
        const world = guestWorld();
        world.invite.Status = 'Consumed';
        const now = Date.now();
        const hour = 3_600_000;
        world.invite.ExpiresAt = new Date(now + 12 * hour);
        world.payload.tokenExpiresAtMs = now + (limit === 'session' ? 1 : 6) * hour;
        const grant = await MintGuestMediaForSession(world.payload, world.provider);
        const cap = limit === 'session' ? world.payload.tokenExpiresAtMs : Date.now() + 4 * hour;
        expect(grant.Success).toBe(true);
        expect(grant.ExpiresAt!.getTime()).toBeLessThanOrEqual(cap);
        expect(grant.ExpiresAt!.getTime()).toBeGreaterThanOrEqual(now + (limit === 'session' ? 1 : 4) * hour - 1000);
    });
    it('rejects a session with no invite, expiry or artifact scope', async () => {
        const { payload, provider } = guestWorld();
        getProvider.mockReturnValue(provider);
        expect((await new PublicGuestShareResolver().MintGuestMediaAccessToken({
            providers: [], dataSource: null, dataSources: [], userPayload: { ...payload, magicLinkScopes: [] }
        })).Success).toBe(false);
        expect((await MintGuestMediaForSession({ ...payload, tokenExpiresAtMs: undefined }, provider)).Success).toBe(false);
        const session = { GuestShare: { InviteID: INVITE, LinkID: LINK, ArtifactVersionID: PIN } };
        expect(MediaAccessKeyManager.Instance.Verify(MediaAccessKeyManager.Instance.Sign(FILE, GUEST, 1, session).Token).Valid).toBe(false);
    });
    it.each(['file', 'link', 'version', 'invite', 'scope', 'rendition', 'inviter', 'restriction', 'revocation'])('rechecks %s on subsequent requests', async change => {
        const world = guestWorld();
        const { session, provider } = world;
        expect((await AuthorizeGuestMedia(provider, session, FILE))?.FileID).toBe(FILE);
        const key = ComputeMediaSessionContextKey(session);
        if (change === 'link') session.GuestShare!.LinkID = PAGE;
        if (change === 'version') session.GuestShare!.ArtifactVersionID = VERSION;
        if (change === 'invite') session.GuestShare!.InviteID = VERSION;
        if (change === 'scope') session.MagicLinkScope!.ResourceID = PAGE;
        if (change === 'rendition') world.rendition.OutputArtifactVersionID = VERSION;
        if (change === 'restriction') world.rendition.ContainsRestrictedData = true;
        if (change === 'revocation') world.invite.Status = 'Revoked';
        if (change === 'inviter') world.rights.CanShare = false;
        if (['link', 'version', 'invite', 'scope'].includes(change)) expect(ComputeMediaSessionContextKey(session)).not.toBe(key);
        expect(await AuthorizeGuestMedia(provider, session, change === 'file' ? PAGE : FILE)).toBeNull();
        if (change === 'restriction' || change === 'revocation') {
            expect((await ResolveGuestArtifactSnapshotForSession(world.payload, provider)).Valid).toBe(false);
        }
    });
    it('limits repeated guest resolves even when the invite is unavailable', async () => {
        const world = guestWorld();
        world.invite.Status = 'Revoked';
        const resolve = () => ResolveGuestArtifactSnapshotForSession(world.payload, world.provider, '192.0.2.75');
        expect((await resolve()).ErrorCode).toBe('REVOKED');
        for (let n = 1; n < 60; n++) await resolve();
        expect((await resolve()).ErrorCode).toBe('RATE_LIMITED');
    });
    it('bounds range reads and stops on revocation or a failed five-second check', async () => {
        vi.useFakeTimers();
        expect(ResolveBoundRange('bytes=0-', 100_000_000)?.End).toBe(16 * 1024 * 1024 - 1);
        expect(ResolveBoundRange('bytes=100-', 10)).toBeNull();
        for (const immediate of [true, false]) {
            const source = new PassThrough();
            const response = new PassThrough();
            PumpBoundMedia(source, response, async () => false, immediate ? INVITE : undefined);
            if (immediate) InvalidateGuestMedia(INVITE);
            else await vi.advanceTimersByTimeAsync(5000);
            expect(response.destroyed).toBe(true);
            expect(source.destroyed).toBe(true);
        }
    });
    it('reserves the namespace before user-initiated publication', async () => {
        const { provider, publisher } = Fixture();
        const result = await ExecuteServerPublishMediaRendition({ RecipeKey: '  Page-EMBED:reviewed', SourceArtifactID: ARTIFACT,
            SourceArtifactVersionID: PIN, SourceFileID: FILE, Format: 'mp4', TargetKind: 'Video', MimeType: 'video/mp4', Title: 'Test' }, publisher, provider);
        expect(result.Success).toBe(false);
        expect(provider.WriteLog).toEqual([]);
    });
});
