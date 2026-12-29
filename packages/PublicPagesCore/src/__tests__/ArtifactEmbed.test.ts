import { describe, expect, it } from 'vitest';
import {
    ApplyVariantOverrides, BlockRegistry, BuildArtifactEmbedBlockDigest, RenderPageDocument,
    SanitizePageSpec, ValidatePageSpec, type ArtifactRenderModel, type IPageBlock, type IPageSpec
} from '../index.js';

const ids = { ArtifactID: '6d6f847e-e559-4ff7-b5fd-9317b790c273', VersionID: '4d6c1541-84db-431a-b814-88caa684b1c0' };
const block: IPageBlock = { ID: 'source', Type: 'LibraryArtifact', Props: { ...ids, Audience: 'Public' } };
const model: ArtifactRenderModel = {
    Audience: 'Public', Verified: true, Kind: 'Document', BlockDigest: BuildArtifactEmbedBlockDigest(block.Props),
    Sections: [{ Kind: 'Markdown', Markdown: 'Verified content' }]
};
const spec: IPageSpec = { SchemaVersion: 1, Blocks: [block] };

describe('artifact-embed', () => {
    it.each(['ArtifactEmbed', 'Artifact', 'LibraryArtifact', 'artifact-embed'])('blocks prop patches on %s even on direct application', Type => {
        const authored = {
            ...spec, Blocks: [{ ...block, Type }],
            VariantOverrides: { B: { BlockPropOverrides: { source: { Audience: 'Both', Title: 'tamper' } } } }
        };
        expect(BlockRegistry.Default.Get(Type)).toMatchObject({ Type: 'artifact-embed', Category: 'embed', AcceptsChildren: false });
        expect(ValidatePageSpec(authored).Errors.map(error => error.Code)).toContain('ARTIFACT_EMBED_OVERRIDE_FORBIDDEN');
        expect(SanitizePageSpec(authored).VariantOverrides?.B.BlockPropOverrides).toEqual({});
        const applied = ApplyVariantOverrides(authored, 'B');
        expect(applied.Spec.Blocks[0].Props).toEqual(block.Props);
        expect(applied.Diagnostics?.[0].Code).toBe('ARTIFACT_EMBED_OVERRIDE_FORBIDDEN');
    });
    it('validates nested replacement occurrences independently and rejects case collisions', () => {
        const replace = (child: IPageBlock) => ({
            ...spec, VariantOverrides: { B: { ReplaceBlocks: [{ ID: 'wrap', Type: 'hero', Props: { Headline: 'Title' }, Children: [child] }] } }
        });
        expect(ValidatePageSpec(replace({ ...block, ID: 'SOURCE' })).Errors.map(d => d.Code)).toContain('BLOCK_ID_DUPLICATE');
        const collision = replace({ ...block, Props: { ...block.Props, VersionID: ids.ArtifactID } });
        const output = RenderPageDocument({ Spec: collision, Title: 'test', VariantKey: 'B', ArtifactModels: { source: { ...model, BlockDigest: undefined } } });
        expect(output.Html).not.toContain('Verified content');
        const distinct = { ...block, ID: 'secondary' };
        expect(ValidatePageSpec(replace(distinct)).Valid).toBe(true);
        expect(ValidatePageSpec(replace({ ...distinct, Props: { ...block.Props, Mode: 'Live' } })).Valid).toBe(false);
        const page = replace(distinct);
        expect(RenderPageDocument({ Spec: page, Title: 'test', VariantKey: 'B', ArtifactModels: { secondary: model } }).Html).toContain('Verified content');
    });
    it('fails closed on an invalid or mismatched digest, missing approval or invalid raw props', () => {
        const inputs: Record<string, ArtifactRenderModel>[] = [{}, { source: { ...model, BlockDigest: 'bad' } }, { source: { ...model, Verified: false } }];
        for (const input of inputs) {
            const html = RenderPageDocument({ Spec: spec, Title: 'test', ArtifactModels: input }).Html;
            expect(html).not.toContain('Verified content');
            expect(html).toContain('currently unavailable');
            expect(html).not.toContain(ids.VersionID);
        }
        const invalid = { ...spec, Blocks: [{ ...block, Props: { ...block.Props, SnapshotPolicy: { Mode: 'Live' } } }] };
        expect(RenderPageDocument({ Spec: invalid, Title: 'test', ArtifactModels: { source: model } }).Html).not.toContain('Verified content');
    });
    it('exposes only the configured Explorer link on authenticated-only blocks', () => {
        const privateBlock = { ...block, Props: { ...ids, Audience: 'Authenticated', Title: 'private-title' } };
        const doc = RenderPageDocument({
            Spec: { ...spec, Blocks: [privateBlock] }, Title: 'test', ExplorerBaseUrl: 'https://mj.example.org/app/',
            ArtifactModels: { source: { Audience: 'Authenticated', Verified: true, VersionNumber: 7 } }
        });
        expect(doc.Html).toContain('https://mj.example.org/app/resource/artifact/' + ids.ArtifactID + '?version=7');
        expect(doc.Html).not.toContain('private-title');
        expect(doc.Html).not.toContain(ids.VersionID);
        expect(doc.HasArtifactEmbeds).toBe(true);
        expect(doc.HasMediaArtifactEmbeds).toBe(false);
    });
});
