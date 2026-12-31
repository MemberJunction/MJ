import { vi } from 'vitest';
import { UserInfo, WellKnownUserSource, EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine, BuildPageEmbedRecipeKey, type MJPageVersionEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { BuildArtifactEmbedBlockDigest, type IPageSpec } from '@memberjunction/public-pages-core';
import { ArtifactSnapshotSigner, AUTHORIZATION_WINDOW_MS, SnapshotDigest, SnapshotRowID, type SnapshotPayload } from '../../artifactHosting/ArtifactSnapshotSigner.js';
import { CreatePagesTestProvider } from '../pages/pagesTestProvider.js';

export const SECRET = 'page fixture with at least thirty two bytes';
export const NOW = new Date('2026-07-09T12:00:00.000Z');
export const PAGE = '10000000-1111-4111-8111-111111111111';
export const VERSION = '20000000-1111-4111-8111-111111111111';
export const ARTIFACT = '30000000-1111-4111-8111-111111111111';
export const PIN = '40000000-1111-4111-8111-111111111111';
export const PUBLISHER = '50000000-1111-4111-8111-111111111111';
export const SYSTEM = '60000000-1111-4111-8111-111111111111';
export const FILE = '70000000-1111-4111-8111-111111111111';
export const RENDITION = '80000000-1111-4111-8111-111111111111';
export const BLOCK = 'reviewed';
export function Spec(): IPageSpec {
    return { SchemaVersion: 1, Blocks: [{ Type: 'artifact-embed', ID: BLOCK,
        Props: { ArtifactID: ARTIFACT, VersionID: PIN, Audience: 'Public', EmbedChrome: 'content-only', SnapshotPolicy: { Mode: 'Frozen' } } }] };
}

export function Payload(signer: ArtifactSnapshotSigner, spec = Spec()): SnapshotPayload {
    const digest = BuildArtifactEmbedBlockDigest(spec.Blocks[0].Props);
    return {
        Approval: {
            SchemaVersion: 1, EnvironmentID: signer.EnvironmentID, PageID: PAGE, PageVersionID: VERSION,
            BlockID: BLOCK, BlockDigest: digest, VariantKey: null, SpecDigest: SnapshotDigest(spec), PublisherUserID: PUBLISHER,
            Audience: 'Public', SnapshotPolicy: { Mode: 'Frozen' }, PolicyDigest: 'policy',
            Artifact: { ArtifactID: ARTIFACT, ArtifactVersionID: PIN, VersionNumber: 7, ContentDigest: 'content', ContentHash: null },
            NestedArtifacts: [], Sources: []
        },
        AuthorizedAt: NOW.toISOString(), CheckedAt: NOW.toISOString(), ExpiresAt: new Date(NOW.getTime() + AUTHORIZATION_WINDOW_MS).toISOString(),
        CapturedAt: NOW.toISOString(), State: 'Approved', SourceFingerprint: 'source', Media: [], SvgAssets: {},
        Model: { Kind: 'Document', Audience: 'Public', Verified: true, BlockDigest: digest, VersionNumber: 7,
            Sections: [{ Kind: 'Markdown', Markdown: 'Approved copy' }] }
    };
}

export function EvidenceRow(payload: SnapshotPayload, signer: ArtifactSnapshotSigner) {
    return { ID: SnapshotRowID(VERSION, BLOCK), RecipeKey: BuildPageEmbedRecipeKey(VERSION, BLOCK),
        SourceArtifactVersionID: PIN, Status: 'Ready' as const, InputDigest: SnapshotDigest(payload),
        EvidenceJSON: JSON.stringify(signer.Sign(payload)) };
}

export function AddNestedVideo(world: ReturnType<typeof Fixture>) {
    const block = { BlockID: 'movie', Kind: 'Artifact', Mode: 'Live', ArtifactID: PAGE, VersionID: VERSION };
    world.source.Content = ':::mj-block\n' + JSON.stringify(block) + '\n:::\n';
    const artifact = world.provider.Insert('MJ: Artifacts', { ID: PAGE, Type: 'Video', Name: 'Nested video', TypeID: PAGE });
    const version = world.provider.Insert('MJ: Artifact Versions', { ID: VERSION, ArtifactID: PAGE, VersionNumber: 1,
        ContentMode: 'File', FileID: FILE, MimeType: 'video/mp4' });
    const rendition = world.provider.Insert('MJ: Artifact Renditions', { ID: RENDITION, MediaKind: 'Video', RecipeKey: 'cut',
        Status: 'Published', FileID: FILE, OutputArtifactVersionID: VERSION, ContainsRestrictedData: false, SizeBytes: 4 });
    const file = world.provider.Insert('MJ: Files', { ID: FILE, ProviderID: PAGE, ContentType: 'video/mp4', ProviderKey: 'private-location' });
    return { artifact, version, rendition, file, block };
}

/** A real metadata field, so whatever security reads from it answers as it does in production. */
export function Field(name: string, codeName = name): EntityFieldInfo {
    return Object.defineProperty(new EntityFieldInfo({ Name: name }), 'CodeName', { value: codeName });
}

export function Fixture(publisherID = PUBLISHER) {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', SECRET);
    const provider = CreatePagesTestProvider();
    const publisher = new UserInfo(provider, { ID: publisherID, IsActive: true, Type: 'User', Name: 'Publisher' });
    const system = new UserInfo(provider, { ID: SYSTEM, IsActive: true, Type: 'System' });
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(system);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
    const refresh = vi.spyOn(UserCache.Instance, 'RefreshUsers').mockResolvedValue();
    const lookup = vi.spyOn(UserCache.Instance, 'UserByID').mockReturnValue(publisher);
    const rights = { ArtifactID: ARTIFACT, Source: 'Owner' as const, CanRead: true, CanShare: true, CanEdit: true, CanDelete: true, Reason: 'fixture' };
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue(rights);
    const permissions = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch').mockImplementation(async (_p, ids) =>
        new Map(ids.map(id => [id, { ...rights, ArtifactID: id }])));
    vi.spyOn(provider, 'EntityByName').mockImplementation(name =>
        Object.assign(new EntityInfo({ ID: PAGE, Name: name, Fields: [] }, provider), {
            GetUserPermisions: () => ({ CanRead: true, CanUpdate: true, CanCreate: true })
        }));
    const spec = Spec();
    const page = provider.Insert('MJ: Pages', { ID: PAGE, Slug: 'report', Name: 'Reviewed page', Status: 'Published',
        CurrentPublishedVersionID: VERSION, SplitTestID: null, PageDomainID: null, Configuration: JSON.stringify({ ConsentMode: 'functional_only' }) });
    const version = provider.Insert('MJ: Page Versions', { ID: VERSION, PageID: PAGE, Status: 'Published', VersionNumber: 1,
        SpecJSON: JSON.stringify(spec), PublishedByUserID: SYSTEM });
    provider.Insert('MJ: Artifacts', { ID: ARTIFACT, Name: 'Source document', Type: 'Markdown Document', TypeID: ARTIFACT });
    const source = provider.Insert('MJ: Artifact Versions', { ID: PIN, ArtifactID: ARTIFACT, VersionNumber: 7, ContentMode: 'Text', Content: 'Approved copy' });
    const signer = new ArtifactSnapshotSigner(SECRET);
    const payload = Payload(signer);
    const store = () => provider.Insert('MJ: Artifact Renditions', EvidenceRow(payload, signer));
    const draft = async () => {
        version.Status = 'Draft';
        version.SpecJSON = JSON.stringify(spec);
        const entity = await provider.GetEntityObject<MJPageVersionEntity>('MJ: Page Versions', publisher);
        await entity.Load(VERSION);
        return entity;
    };
    return { provider, publisher, system, page, version, source, spec, signer, payload, store, draft, refresh, lookup, permissions, rights };
}
