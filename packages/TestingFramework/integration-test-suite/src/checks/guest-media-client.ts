import { RunView } from '@memberjunction/core';
import {
    ArtifactCreateGuestShareLinkOperation,
    ArtifactRevokeGuestShareLinkOperation,
    type CreateGuestShareLinkOutput,
    type MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, LoadClientConfig, SkipCheck, type IntegrationCheckContext } from '@memberjunction/testing-integration';

interface GuestGrant {
    Success: boolean;
    Url?: string | null;
    ExpiresAt?: string | null;
    MimeType?: string | null;
}

type PublishedVersion = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'ContentMode' | 'FileID' | 'MimeType'>;

async function publishedFixture(ctx: IntegrationCheckContext): Promise<PublishedVersion> {
    // Never select arbitrary production content for an anonymous grant. The fixture must be a
    // dedicated, shareable test output on a streaming storage provider accessible to this publisher.
    const versionID = process.env.MJ_IT_GUEST_MEDIA_VERSION_ID?.trim();
    if (!versionID) SkipCheck('Set MJ_IT_GUEST_MEDIA_VERSION_ID to a published media test version on a streaming provider.');
    Assert(IsValidUUID(versionID), 'Expected a valid guest media fixture version ID');
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<PublishedVersion>({
        EntityName: 'MJ: Artifact Versions',
        Fields: ['ID', 'ArtifactID', 'ContentMode', 'FileID', 'MimeType'],
        ExtraFilter: "ID='" + EscapeSQLString(versionID) + "'",
        BypassCache: true,
        ResultType: 'simple',
    }, ctx.User);
    const version = result.Results?.[0];
    Assert(result.Success && UUIDsEqual(version?.ID, versionID) && version.ContentMode === 'File' && !!version.FileID,
        'The guest media fixture must be an accessible file-backed version');
    return version;
}

async function redeemMediaInvite(link: CreateGuestShareLinkOutput, endpoint: string): Promise<string> {
    const url = new URL(link.ShareUrlPath, endpoint);
    const rt = url.searchParams.get('rt') ?? undefined;
    url.search = '?format=json';
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: link.Token, rt }),
    });
    AssertEqual(response.status, 200, 'Guest media redemption failed');
    const session = await response.json() as { success: boolean; token?: string };
    if (!session.success || !session.token) throw new Error('Guest media redemption returned no session');
    return session.token;
}

async function requestGuestGrant(endpoint: string, session: string): Promise<GuestGrant> {
    const query = 'mutation MintGuestMediaAccessToken { MintGuestMediaAccessToken { Success Url MimeType ExpiresAt } }';
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session },
        body: JSON.stringify({ query }),
    });
    AssertEqual(response.status, 200, 'Guest media authorization must reach the resolver');
    const result = await response.json() as { data?: { MintGuestMediaAccessToken?: GuestGrant }; errors?: object[] };
    const grant = result.data?.MintGuestMediaAccessToken;
    if (result.errors?.length || !grant) throw new Error('Guest media mutation failed before returning its authorization decision');
    return grant;
}

/** Exercise a resolver-level refusal (HTTP middleware failures never qualify). */
export async function AssertGuestMediaDenied(endpoint: string, session: string): Promise<void> {
    const grant = await requestGuestGrant(endpoint, session);
    Assert(grant.Success === false && !grant.Url && !grant.ExpiresAt, 'Guest media grant must be denied without issuing a URL');
}

async function verifyGuestMedia(endpoint: string, session: string, version: PublishedVersion, inviteExpiry: string): Promise<URL> {
    const grant = await requestGuestGrant(endpoint, session);
    if (!grant.Success || !grant.Url || !grant.ExpiresAt) throw new Error('Published guest media did not receive a grant');
    const expiry = Date.parse(grant.ExpiresAt);
    Assert(expiry > Date.now() && expiry <= Date.parse(inviteExpiry), 'Guest media lifetime must be bounded by the invite');
    AssertEqual(grant.MimeType, version.MimeType, 'Guest media content type must match the fixture');
    const url = new URL(grant.Url, endpoint);
    const path = url.pathname.split('/');
    Assert(path.at(-2) === 'media' && UUIDsEqual(path.at(-1), version.FileID) && !!url.searchParams.get('token'),
        'Expected an MJ media grant bound to the exact file');
    return url;
}

/** IT171 DSLC16. Only the temporary invite is mutated. Always revoke it, even if playback fails. */
export async function CheckGuestMediaOverGraphQL(ctx: IntegrationCheckContext): Promise<void> {
    const version = await publishedFixture(ctx);
    const target = { ArtifactID: version.ArtifactID, VersionID: version.ID };
    const actor = { provider: ctx.Provider, user: ctx.User };
    const endpoint = LoadClientConfig().Url;
    const created = await new ArtifactCreateGuestShareLinkOperation().Execute({
        ...target,
        ExpiresInHours: 1, // Minimum invite duration, immediately revoked below.
        Label: 'IT171 guest media fixture',
    }, actor);
    if (!created.Success || !created.Output) throw new Error('Failed to create the guest media fixture invite');
    const link = created.Output;
    let session: string;
    let stream: URL;
    const range = { headers: { Range: 'bytes=0-0' } }; // Fetch one byte to exercise the guarded stream.
    try {
        session = await redeemMediaInvite(link, endpoint);
        stream = await verifyGuestMedia(endpoint, session, version, link.ExpiresAt);
        const response = await fetch(stream, range);
        await response.body?.cancel();
        AssertEqual(response.status, 206, 'Guest media must support a bounded range read');
    } finally {
        const revoked = await new ArtifactRevokeGuestShareLinkOperation().Execute({ ...target, LinkID: link.LinkID }, actor);
        Assert(revoked.Success && revoked.Output?.Revoked === true, 'Failed to revoke the guest media fixture invite');
    }
    await AssertGuestMediaDenied(endpoint, session);
    const response = await fetch(stream, range);
    await response.body?.cancel();
    AssertEqual(response.status, 403, 'Revocation must also stop an already issued media grant');
}
