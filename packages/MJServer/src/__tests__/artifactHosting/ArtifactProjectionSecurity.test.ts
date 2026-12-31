import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildBlockIdentityBinding, ComputeFrozenSnapshotHash, type FrozenBlockSnapshot } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { EntityInfo } from '@memberjunction/core';
import { RenderArtifactModel } from '@memberjunction/public-pages-core';
import { WhiteboardState } from '@memberjunction/whiteboard-core';
import { ApiRootPath, ApiRoute } from '../../apiRoot.js';
import { ArtifactProjectionRegistry, CheckEmbedDepth, IsolatedSvg } from '../../artifactHosting/ArtifactProjectionRegistry.js';
import { PageEmbeds } from '../../artifactHosting/PageEmbeds.js';
import { PublicFields, PublicScalar, ResolveQueryEntities } from '../../artifactHosting/SourceProjection.js';
import { DeliveryFixture } from '../pages/artifactDeliveryFixture.js';
import { AddNestedVideo, ARTIFACT, BLOCK, FILE, Field, Fixture, NOW, PAGE, PUBLISHER, RENDITION, SECRET, VERSION } from './fixture.js';

// These unit fixtures route through ApiRoute without loading a deployment's database settings.
vi.mock('../../config.js', () => ({ configInfo: { apiBasePath: '/api', publicUrl: 'https://service.example.org/api' } }));

vi.mock('@memberjunction/storage', () => ({ FileStorageEngine: { Instance: {
    ResolveFileObject: async () => ({ Account: { ID: 'account' }, ObjectKey: 'private-location' })
} } }));

afterEach(() => vi.unstubAllEnvs());

describe('Allowlisted public projection', () => {
    it('requires metadata fields and excludes denied names, code names and result aliases', () => {
        const world = Fixture();
        const entity = world.provider.EntityByName('Teams');
        Object.defineProperties(entity, {
            FieldLevelSecurityApplies: { value: false }, GetDeniedReadFields: { value: () => new Set(['salary']) },
            Fields: { value: [Field('Salary', 'Comp'), Field('Team')] }
        });
        expect(PublicFields(entity, world.publisher, ['Team', 'Comp', 'Salary', 'Other'])).toEqual(['Team']);
    });
    it('requires complete, unprotected saved-query provenance', () => {
        const { provider } = Fixture();
        expect(() => ResolveQueryEntities(provider, [])).toThrow();
        provider.EntityByID = () => undefined;
        expect(() => ResolveQueryEntities(provider, [PAGE])).toThrow();
        provider.EntityByID = () => ({ FieldLevelSecurityApplies: true, EffectiveReadFieldSecurityApplies: true } as EntityInfo);
        expect(() => ResolveQueryEntities(provider, [PAGE])).toThrow();
        // Declared columns alone: a saved query's result does not say which of them it read.
        provider.EntityByID = () => ({ FieldLevelSecurityApplies: false, EffectiveReadFieldSecurityApplies: true } as EntityInfo);
        expect(() => ResolveQueryEntities(provider, [PAGE])).toThrow();
        provider.EntityByID = () => ({ FieldLevelSecurityApplies: false, EffectiveReadFieldSecurityApplies: false } as EntityInfo);
        expect(ResolveQueryEntities(provider, [PAGE])).toHaveLength(1);
    });
    it.each(['approved', 'invalid signature', 'later restricted', 'changed content'])('validates the nested artifact and its frozen evidence for %s', async state => {
        const world = Fixture();
        const spec = { BlockID: 'nested', Kind: 'Artifact' as const, Mode: 'Frozen' as const, ArtifactID: PAGE, VersionID: RENDITION };
        const snapshot: FrozenBlockSnapshot = {
            FrozenAt: NOW.toISOString(), FrozenByUserID: PUBLISHER, FrozenByUserName: 'Publisher', Columns: [], Rows: [], TotalRowCount: 0,
            ArtifactContentSnapshot: 'Nested document', ArtifactTypeSnapshot: 'Markdown Document',
            Binding: BuildBlockIdentityBinding(spec, ARTIFACT), SecurityWarningAcknowledged: true
        };
        snapshot.SnapshotContentHash = ComputeFrozenSnapshotHash(snapshot, SECRET);
        if (state === 'invalid signature') snapshot.FrozenByUserName = 'Other';
        world.source.Content = ':::mj-block\n' + JSON.stringify({ ...spec, FrozenSnapshot: snapshot }) + '\n:::\n';
        world.provider.Insert('MJ: Artifacts', { ID: PAGE, Type: 'Markdown Document', Name: 'Nested', TypeID: ARTIFACT });
        world.provider.Insert('MJ: Artifact Versions', { ID: RENDITION, ArtifactID: PAGE, VersionNumber: 1,
            ContentMode: 'Text', Content: state === 'changed content' ? 'Unreviewed' : snapshot.ArtifactContentSnapshot });
        if (state === 'later restricted') world.provider.Insert('MJ: Artifact Renditions', {
            ID: VERSION, SourceArtifactVersionID: RENDITION, ContainsRestrictedData: true, Status: 'Published'
        });
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        if (state !== 'approved') await expect(registry.Project()).rejects.toThrow();
        else {
            const output = await registry.Project();
            expect(output.NestedArtifacts.map(item => item.ArtifactID)).toEqual([PAGE]);
            expect(JSON.stringify(output.Model)).toContain('Nested document');
            expect(JSON.stringify(output.Model)).not.toContain('FrozenByUser');
        }
    });
    it.each(['Document', 'Slides'])('binds a pinned video in %s to the signed file and rendition without an XLSX freeze', async host => {
        const world = Fixture();
        const { block } = AddNestedVideo(world);
        if (host === 'Slides') {
            world.provider.Rows('MJ: Artifacts')[0].Type = 'Slides';
            world.source.Content = JSON.stringify({ Slides: [{ SlideID: 'slide', Title: 'Video',
                Regions: [{ RegionID: 'body', Kind: 'mj-block', BlockSpec: { ...block, Mode: 'Frozen' } }] }] });
        }
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        const output = await registry.Project();
        expect(output.NestedArtifacts).toMatchObject([{ ArtifactID: PAGE, ArtifactVersionID: VERSION, FileID: FILE, RenditionID: RENDITION }]);
        expect(output.Media).toMatchObject([{ Kind: 'Video', OccurrenceKey: 'asset-2', FileID: FILE,
            RenditionID: RENDITION, StorageObjectDigest: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
        expect(JSON.stringify(output.Model)).not.toContain('private-location');
        expect(world.permissions).toHaveBeenCalledWith(world.provider, [PAGE], world.publisher, 0, undefined, undefined, true);
    });
    it.each(['missing pin', 'invalid pin', 'unpublished', 'different file', 'wrong type', 'restricted', 'unsigned text', 'no share'])(
        'rejects a nested artifact with %s', async condition => {
            const world = Fixture();
            const { block, rendition, version, artifact } = AddNestedVideo(world);
            if (condition === 'missing pin' || condition === 'invalid pin') {
                world.source.Content = ':::mj-block\n' + JSON.stringify({ ...block, VersionID: condition === 'missing pin' ? undefined : 'bad' }) + '\n:::\n';
            }
            if (condition === 'unpublished') rendition.Status = 'Ready';
            if (condition === 'different file') rendition.FileID = PAGE;
            if (condition === 'wrong type') artifact.Type = 'Image';
            if (condition === 'restricted') rendition.ContainsRestrictedData = true;
            if (condition === 'unsigned text') {
                artifact.Type = 'Document';
                Object.assign(version, { ContentMode: 'Text', FileID: null, Content: 'Unsigned' });
            }
            if (condition === 'no share') world.permissions.mockImplementation(async (_provider, ids) =>
                new Map(ids.map(id => [id, { ...world.rights, ArtifactID: id, CanShare: !UUIDsEqual(id, PAGE) }])));
            const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
            await expect(registry.Project()).rejects.toThrow();
        });
    it('rejects more than three nested artifact levels', () => {
        expect(() => CheckEmbedDepth(3)).not.toThrow();
        expect(() => CheckEmbedDepth(4)).toThrow();
    });
    it.each(['DashboardPart', 'InteractiveComponent', 'Artifact'])('refuses unsupported or unsigned %s blocks', async Kind => {
        const world = Fixture();
        world.source.Content = ':::mj-block\n' + JSON.stringify({ Kind, Mode: 'Live', BlockID: 'source' }) + '\n:::\n';
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        await expect(registry.Project()).rejects.toThrow();
    });
    it.each(['<svg onload="test"></svg>', '<svg><script></script></svg>', '<svg><iframe srcdoc="test"/></svg>',
        '<svg><image href="javascript:test"/></svg>'])('requires an inert SVG document', source => {
        expect(() => IsolatedSvg(source)).toThrow();
    });
    it.each(['webhook=https://example.org', 'password=value', '/media/file?token=test'])('refuses private presentation data', value => {
        expect(() => PublicScalar(value)).toThrow();
    });
    it('displays sanitized document content without executable markup or authored media URLs', () => {
        const { Html } = RenderArtifactModel({ Kind: 'Document', Audience: 'Public', Verified: true,
            Sections: [{ Kind: 'Html', Html: '<p>Text</p><script>test</script><img src="' + ApiRoute('/pages/_media/other') + '" onerror="test"><iframe srcdoc="test"></iframe><a href="javascript:test">link</a>' }] });
        expect(Html).toContain('Text');
        expect(Html).not.toMatch(/<script|<iframe|onerror=|javascript:|_media/);
    });
    it('projects a saved whiteboard as a static image without sending board state to the browser', async () => {
        const world = Fixture();
        world.provider.Rows('MJ: Artifacts')[0].Type = 'Whiteboard';
        const board = new WhiteboardState();
        board.AddItem({ Kind: 'text', X: 0, Y: 0, Text: 'Plans & goals' }, 'user');
        world.source.Content = board.ToJSON();
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        const output = await registry.Project();
        expect(output.Model).toMatchObject({ Kind: 'Whiteboard', Media: { Kind: 'Image', ContentType: 'image/svg+xml' } });
        expect(output.SvgAssets.root).toMatch(/^<svg/);
        expect(output.SvgAssets.root).toContain('Plans &amp; goals');
        expect(JSON.stringify(output.Model)).not.toMatch(/activePageId|Plans|<svg/);
    });
    it('rejects unreadable whiteboard data instead of publishing a blank preview', async () => {
        const world = Fixture();
        world.provider.Rows('MJ: Artifacts')[0].Type = 'Whiteboard';
        world.source.Content = '{}';
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        await expect(registry.Project()).rejects.toThrow('malformed payload');
    });
    it.each(['Whiteboard', 'Diagram'] as const)('delivers %s only through the sandboxed image endpoint', async kind => {
        const world = DeliveryFixture();
        const url = ApiRoute('/pages/_media/' + VERSION + '/' + BLOCK);
        world.payload.SvgAssets.root = IsolatedSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10"/></svg>');
        world.payload.Model = { Kind: kind, Audience: 'Public', Verified: true,
            Media: { Kind: 'Image', ContentType: 'image/svg+xml', Url: url.slice(ApiRootPath().length), AltText: '"<image>' } };
        world.store();
        const page = await world.get();
        expect(page.Body).not.toMatch(/<svg|<image>/);
        expect(page.Body).toContain(url);
        const image = await world.get(url);
        expect(image.Headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
        expect(image.Headers.get('x-content-type-options')).toBe('nosniff');
        expect(image.Headers.get('cache-control')).toBe('no-store');
        expect(image.Body).toContain('<svg');
        expect((await world.get(url + '?asset=missing')).Status).toBe(404);
    });
    it('prepares authenticated links without titles, source content or presentation metadata', async () => {
        const world = Fixture();
        const props = world.spec.Blocks[0].Props;
        props.Audience = 'Authenticated';
        delete props.SnapshotPolicy;
        const registry = new ArtifactProjectionRegistry(world.provider, world.publisher, VERSION, PageEmbeds(world.spec)[0], true);
        const { Model } = await registry.Project();
        expect(Model).toMatchObject({ Verified: true, Audience: 'Authenticated' });
        expect(JSON.stringify(Model)).not.toMatch(/Source document|Approved copy|Title|Sections/);
    });
});
