import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CapturePageArtifactSnapshotsInput } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { BlockRegistry, IPageBlock, IPageSpec, ValidatePageSpec, SanitizePageSpec } from '@memberjunction/public-pages-core';
import {
    ChangeArtifactAudience, ChangeArtifactSource, ChangeArtifactVersion, ScheduledPolicy,
} from '../lib/artifact-block-config/artifact-block-editing';
import { PageArtifactCapture, PageArtifactBlockIDs } from '../lib/page-artifact-capture';
import { AddBlockToSpec, BuildBlockPalette, CreateEmptyPageSpec, DuplicateBlockInSpec } from '../lib/page-spec-editing';

const source = { ArtifactID: '76120bbc-33a2-4e46-b472-8dc35cf2ee06', VersionID: '525a31f7-4577-4c41-be3a-b5ce29568bff' };
const block: IPageBlock = { ID: 'artifact-embed-1', Type: 'artifact-embed', Props: {
    ...source, Audience: 'Both', SnapshotPolicy: ScheduledPolicy('Daily'), EmbedChrome: 'minimal', MediaPlayback: { Loop: true },
} };
const spec: IPageSpec = {
    SchemaVersion: 1, Blocks: [block],
    VariantOverrides: { B: { ReplaceBlocks: [
        { ID: 'wrap', Type: 'hero', Props: { Headline: 'Reports' }, Children: [{ ...block, ID: 'ARTIFACT-EMBED-2', Type: 'LibraryArtifact' }] },
    ] } },
};

describe('Editing artifact occurrences', () => {
    it('starts unpinned, requires explicit disclosure and surfaces the registry palette entry', () => {
        const registry = BlockRegistry.Default;
        expect(BuildBlockPalette(registry).find(group => group.Category === 'embed')?.Blocks).toContainEqual(
            expect.objectContaining({ Type: 'artifact-embed', DisplayName: 'Artifact' }),
        );
        const added = AddBlockToSpec(CreateEmptyPageSpec(), registry, 'Artifact');
        expect(added?.Spec.Blocks[0].Props).toMatchObject({ Audience: 'Authenticated', ArtifactID: '', VersionID: '' });
        expect(ValidatePageSpec(added?.Spec ?? null).Valid).toBe(false);
    });

    it('reserves IDs across nested and variant occurrences regardless of case and deep-copies settings', () => {
        const copy = DuplicateBlockInSpec(spec, block.ID);
        expect(copy?.BlockID).toBe('artifact-embed-3');
        expect(copy?.Spec.Blocks[1].Props).toEqual(block.Props);
        expect(copy?.Spec.Blocks[1].Props.MediaPlayback).not.toBe(block.Props.MediaPlayback);
        expect(ValidatePageSpec(copy?.Spec ?? null).Valid).toBe(true);
        expect(spec.Blocks).toHaveLength(1);
        expect(AddBlockToSpec(copy!.Spec, BlockRegistry.Default, 'Artifact')?.BlockID).toBe('artifact-embed-4');
    });

    it('gives nested children and their container independent IDs', () => {
        const tree = { SchemaVersion: 1, Blocks: spec.VariantOverrides!.B.ReplaceBlocks! };
        const copy = DuplicateBlockInSpec(tree, 'wrap')!.Spec;
        expect(copy.Blocks[1].Children?.[0].ID).not.toEqual(tree.Blocks[0].Children?.[0].ID);
        expect(ValidatePageSpec(copy).Valid).toBe(true);
    });

    it('removes public settings for authenticated links and clears approvals on a new source or version', () => {
        const props = { ...block.Props, ApprovedColumns: { orders: ['Total'] }, RenditionID: source.ArtifactID };
        const privateProps = ChangeArtifactAudience(props, 'Authenticated');
        expect(privateProps).toEqual({ ...source, Audience: 'Authenticated' });
        expect(ChangeArtifactAudience(privateProps, 'Public')).toMatchObject({ SnapshotPolicy: { Mode: 'Frozen' }, EmbedChrome: 'content-only' });
        const version = ChangeArtifactVersion(props, source.ArtifactID);
        expect(version).not.toHaveProperty('ApprovedColumns');
        expect(version).not.toHaveProperty('RenditionID');
        const updated = ChangeArtifactSource(props, source.VersionID);
        expect(updated.VersionID).toEqual('');
        expect(updated).not.toHaveProperty('MediaPlayback');
    });

    it.each([14, 15, 30.5, 10080, 10081])('round-trips custom intervals through validation (%i minutes)', minutes => {
        const props = { ...block.Props, SnapshotPolicy: ScheduledPolicy('Custom', minutes) };
        const result = ValidatePageSpec({ SchemaVersion: 1, Blocks: [{ ...block, Props: props }] });
        expect(result.Valid).toBe(minutes === 15 || minutes === 10080);
    });
});

describe('Reviewed Page draft', () => {
    const ids = [block.ID, 'ARTIFACT-EMBED-2'];
    const json = JSON.stringify(spec, null, 2);

    it('captures every occurrence using the canonical digest and binds the action to raw persisted text', async () => {
        const route = vi.fn(async (_key: string, input: CapturePageArtifactSnapshotsInput) => ({
            Success: true, Output: { Success: true, ...input, SpecDigest: input.ExpectedSpecDigest, CapturedBlockIDs: ids },
        }));
        const provider = Object.assign(CreateFakeProvider(), { RouteOperation: route });
        const capture = await PageArtifactCapture.ForDraft(provider, provider.CurrentUser, 'page', 'version', json);
        const clean = SanitizePageSpec(spec);
        const canonical = JSON.stringify(clean, (_name, value: object | string) =>
            value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
        expect(PageArtifactBlockIDs(clean)).toEqual(ids);
        expect(route).toHaveBeenCalledWith('Pages.CaptureArtifactSnapshots', {
            PageID: 'page', PageVersionID: 'version', ExpectedSpecDigest: createHash('sha256').update(canonical).digest('hex'),
        }, { provider, user: provider.CurrentUser });
        expect(capture?.Matches(CreateFakeProvider(), 'page', 'version', provider.CurrentUser, json)).toBe(false);
        expect(capture?.ExpectedSpecDigest).toBe(createHash('sha256').update(json).digest('hex'));
        expect(capture?.Matches(provider, 'page', 'version', provider.CurrentUser, json)).toBe(true);
        expect(capture?.Matches(provider, 'page', 'version', provider.CurrentUser, json + ' ')).toBe(false);
    });

    it.each(['missing variant', 'wrong digest', 'wrong page', 'denied'])('fails closed on %s', async issue => {
        const provider = Object.assign(CreateFakeProvider(), {
            RouteOperation: async (_key: string, input: CapturePageArtifactSnapshotsInput) => ({
                Success: true, Output: { Success: issue !== 'denied', ...input, PageID: issue === 'wrong page' ? 'other' : input.PageID,
                    SpecDigest: issue === 'wrong digest' ? 'different' : input.ExpectedSpecDigest, CapturedBlockIDs: issue === 'missing variant' ? [block.ID] : ids },
            }),
        });
        await expect(PageArtifactCapture.ForDraft(provider, provider.CurrentUser, 'page', 'version', json)).rejects.toThrow('verify');
    });
});
