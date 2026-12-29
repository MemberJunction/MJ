import { describe, expect, it, vi } from 'vitest';
import { BuildPrintableSlideDeckHtml, InspectPptxArchiveEntries } from '../../export/slide-deck-export.util.js';
import { DetachMediaPlayback } from '../../dom/media-playback.js';
import { ParseDocumentBlocks, SerializeDocumentBlock, type DocumentBlockSpec } from '../../docs/document-blocks.js';
import {
    BuildPreparedMediaOccurrenceKey, ResolveAuthorizedMediaKindFromArtifactType,
    StripTransientMediaUrlsFromExport, type PreparedMediaPlayback
} from '../../media/prepared-media-playback.js';
import { GetSlideRegionBlocks, MapSlideRegionBlocks, SlideBlockOccurrenceKey } from '../slide-block-occurrences.js';
import { SlideDeckEngine } from '../slide-deck-engine.js';
import { ValidateSlideDeckJsonInput } from '../slide-json-input.js';

const engine = new SlideDeckEngine();
const block: DocumentBlockSpec = {
    BlockID: 'movie', Kind: 'Artifact', Mode: 'Live', VersionID: 'pinned', ArtifactID: 'video',
    EmbedChrome: 'full', MediaPlayback: { Loop: false }, SnapshotPolicy: { Mode: 'Frozen' }, RenditionID: 'published'
};
const region = {
    RegionID: 'main', BlockSpec: block, MarkdownContent: SerializeDocumentBlock(block), EmbedChrome: 'minimal',
    MediaPlayback: { AutoplayMuted: true, Loop: true }, RenditionID: 'fallback',
    SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Weekly' } }
};
const spec = { Slides: [{ SlideID: 's', Layout: 'Blank', Regions: [region] }] };
const deck = engine.ParseDeckSpec(JSON.stringify(spec));
const stream = '/media/file?token=PRIVATE_STREAM';

describe('presentation media', () => {
    it('round-trips explicit region and block settings and resolves sparse playback overrides', () => {
        expect(ValidateSlideDeckJsonInput(spec)).toEqual({ Valid: true, Errors: [] });
        const slide = engine.ParseDeckSpec(engine.SerializeDeckSpec(deck)).Slides[0];
        const parsed = slide.Regions[0];
        expect(parsed).toMatchObject(region);
        const [effective] = GetSlideRegionBlocks(parsed);
        expect(effective).toMatchObject({ ...block, MediaPlayback: { Loop: false, AutoplayMuted: true } });
        expect(engine.ExtractRegionBlockSpec(parsed)).toEqual(effective);
        expect(SlideBlockOccurrenceKey(slide, parsed, effective)).toBe(BuildPreparedMediaOccurrenceKey('s', 'main', 'movie'));
        const mapped = MapSlideRegionBlocks(parsed, b => ({ ...b, Title: 'Updated' }));
        expect(ParseDocumentBlocks(mapped.MarkdownContent)[0].BlockSpec).toEqual({ ...block, Title: 'Updated' });
        expect(mapped.BlockSpec).toEqual({ ...block, Title: 'Updated' });
    });
    it('retains new region settings on upsert and keeps an explicit block edit in Markdown', () => {
        const patch = { RegionID: 'new-slot', EmbedChrome: 'content-only' as const, MediaPlayback: { ShowControls: false },
            SnapshotPolicy: { Mode: 'Frozen' as const }, RenditionID: 'published', BlockSpec: block };
        const inserted = engine.UpsertSlideRegion(deck, 's', patch);
        expect(inserted.UpdatedRegion).toMatchObject(patch);
        const updated = engine.UpsertSlideRegion(inserted.Deck, 's', {
            RegionID: patch.RegionID, BlockSpec: { ...block, MediaPlayback: { Loop: true } }
        }).UpdatedRegion!;
        expect(ParseDocumentBlocks(updated.MarkdownContent)[0].BlockSpec).toEqual(updated.BlockSpec);
        expect(updated.MediaPlayback).toEqual(patch.MediaPlayback);
    });
    it.each([{ EmbedChrome: 'bad' }, { RenditionID: 1 }, { MediaPlayback: { Loop: 'true' } },
        { MediaPlayback: { Url: 'x' } }, { SnapshotPolicy: { Mode: 'Live' } }])('validates regions and inline blocks %j', invalid => {
        for (const r of [invalid, { BlockSpec: { ...block, ...invalid } },
            { MarkdownContent: ':::mj-block\n' + JSON.stringify({ ...block, ...invalid }) + '\n:::' }]) {
            expect(ValidateSlideDeckJsonInput({ Slides: [{ Layout: 'Blank', Regions: [r] }] }).Valid).toBe(false);
        }
    });
    it.each(['Image', 'Video', 'Audio'])('accepts the %s output and excludes authoring projects', kind => {
        expect(ResolveAuthorizedMediaKindFromArtifactType({ Name: kind, DriverClass: kind + 'ArtifactViewerPlugin' })).toBe(kind);
        expect(ResolveAuthorizedMediaKindFromArtifactType(kind + ' Production')).toBeNull();
        expect(ResolveAuthorizedMediaKindFromArtifactType({ Name: kind, DriverClass: 'ComponentArtifactViewerPlugin' })).toBeNull();
    });
    it('keeps transient URLs out of frozen decks, deck JSON, standalone HTML and PPTX', () => {
        const prepared: PreparedMediaPlayback = { Kind: 'Video', OccurrenceKey: 's:main:movie', ArtifactID: 'a',
            ArtifactVersionID: 'v', FileID: 'f', StreamUrl: stream, PosterUrl: stream, ContentType: 'video/mp4', Playback: {} };
        const dirty = { ...deck, Title: 'Title ' + stream, Prepared: [prepared] };
        const clean = StripTransientMediaUrlsFromExport(dirty);
        expect(clean.Prepared[0]).not.toHaveProperty('StreamUrl');
        expect(prepared.StreamUrl).toBe(stream);
        for (const output of [JSON.stringify(engine.FreezeDeckLiveBlocksForPresentation(dirty, new Map())),
            engine.SerializeDeckSpec(dirty), engine.BuildStandaloneHtmlDeck(dirty).Html, BuildPrintableSlideDeckHtml(dirty),
            ...InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(dirty)).values()]) expect(output).not.toContain('PRIVATE_STREAM');
    });
    it('pauses, rewinds and unloads both players including nested sources', () => {
        const root = document.createElement('div');
        root.innerHTML = '<video src="v" poster="p" autoplay></video><audio><source src="a"></audio>';
        const players = Array.from(root.querySelectorAll<HTMLMediaElement>('video,audio'));
        for (const player of players) {
            player.pause = vi.fn();
            player.load = vi.fn();
            player.currentTime = 5;
        }
        DetachMediaPlayback(root);
        expect(root.querySelector('[src],[poster],[autoplay]')).toBeNull();
        for (const player of players) {
            expect(player.pause).toHaveBeenCalledOnce();
            expect(player.currentTime).toBe(0);
            expect(player.load).toHaveBeenCalledOnce();
        }
    });
});
