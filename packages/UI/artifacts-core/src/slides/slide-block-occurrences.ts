import { ReadEmbeddingInstanceOptions } from '../common/embed-policy.js';
import { BuildPreparedMediaOccurrenceKey } from '../media/prepared-media-playback.js';
import { ParseDocumentBlocks, SerializeDocumentBlock, type DocumentBlockExecutionResult, type DocumentBlockSpec } from '../docs/document-blocks.js';
import type { SlideDeckSpec, SlideRegionSpec, SlideSpec } from './slide-deck-engine.js';

// Only output pages created in this process can inherit the source occurrence.
// Never accept provenance aliases from serialized deck content.
const pageOrigins = new WeakMap<SlideSpec, SlideSpec>();
export function RegisterOutputPage(page: SlideSpec, source: SlideSpec) {
    pageOrigins.set(page, pageOrigins.get(source) ?? source);
}

/** Resolve a generated page to its original authored slide without trusting serialized aliases. */
export function GetOutputPageSource(page: SlideSpec): SlideSpec {
    return pageOrigins.get(page) ?? page;
}

/** A continuation cannot turn an ambiguous guest approval into a unique one by splitting the region. */
export function IsUniqueSlideBlock(slide: SlideSpec, region: SlideRegionSpec, block: DocumentBlockSpec) {
    const source = GetOutputPageSource(slide);
    const regions = source.Regions.filter(item => item.RegionID === region.RegionID);
    if (regions.length > 1) return false;
    return GetSlideRegionBlocks(regions[0] ?? region).filter(item => item.BlockID === block.BlockID).length <= 1;
}

export function GetSlideRegionBlocks(region: SlideRegionSpec): DocumentBlockSpec[] {
    const blocks = ParseDocumentBlocks(String(region.MarkdownContent ?? '')).flatMap(segment => segment.BlockSpec ? [segment.BlockSpec] : []);
    if (region.BlockSpec) {
        const mirror = blocks.findIndex(block => block.BlockID === region.BlockSpec?.BlockID);
        if (mirror < 0) blocks.unshift(region.BlockSpec);
        else blocks[mirror] = region.BlockSpec;
    }
    return blocks.map(block => ResolveSlideBlockOptions(region, block));
}

/** Display-time inheritance only. Authored blocks stay sparse when the region is saved or copied. */
export function ResolveSlideBlockOptions(region: SlideRegionSpec, block: DocumentBlockSpec): DocumentBlockSpec {
    const defaults = ReadEmbeddingInstanceOptions(region);
    if (!Object.keys(defaults).length) return block;
    return {
        ...defaults, ...block,
        ...(defaults.MediaPlayback ? { MediaPlayback: { ...defaults.MediaPlayback, ...block.MediaPlayback } } : {})
    };
}

/** Guest decisions always identify a particular occurrence, even for inline blocks. */
export function SlideBlockOccurrenceKey(slide: SlideSpec, region: SlideRegionSpec, block: DocumentBlockSpec): string {
    return BuildPreparedMediaOccurrenceKey(GetOutputPageSource(slide).SlideID, region.RegionID, block.BlockID);
}

/** Visit the structured block once and replace only its own serialized copy. */
export function MapSlideRegionBlocks(region: SlideRegionSpec, map: (block: DocumentBlockSpec) => DocumentBlockSpec | string): SlideRegionSpec {
    const source = region.MarkdownContent ?? '';
    // Keep region defaults separate. A security projection may deliberately drop every source field.
    const structured = region.BlockSpec && map(region.BlockSpec);
    let matched = false;
    const segments = ParseDocumentBlocks(source);
    let first: DocumentBlockSpec | undefined;
    let markdown = segments.map(segment => {
        const block = segment.BlockSpec;
        if (!block) return segment.RawText;
        const mirror = !matched && structured !== undefined && region.BlockSpec?.BlockID === block.BlockID;
        const updated = mirror ? structured : map(block);
        if (mirror) matched = true;
        if (typeof updated === 'string') return updated;
        first ??= updated;
        return SerializeDocumentBlock(updated);
    }).join(source.includes('\r\n') ? '\r\n' : '\n');
    if (typeof structured === 'string' && !matched) markdown = [structured, markdown].filter(Boolean).join('\n\n');
    const BlockSpec = typeof structured === 'string' ? first : structured ?? first;
    return { ...region, BlockSpec, MarkdownContent: markdown };
}

/** An old execution map keyed only by block ID is usable only for a unique live source. */
export function IndexSlideBlockOccurrences(deck: SlideDeckSpec) {
    const counts = new Map<string, number>();
    for (const slide of deck.Slides) for (const region of slide.Regions) {
        for (const block of GetSlideRegionBlocks(region)) {
            const key = SlideBlockOccurrenceKey(slide, region, block);
            for (const id of [block.BlockID, key]) counts.set(id, (counts.get(id) ?? 0) + 1);
        }
    }
    return counts;
}

export function SlideBlockResult(
    results: ReadonlyMap<string, DocumentBlockExecutionResult>, counts: ReadonlyMap<string, number>,
    slide: SlideSpec, region: SlideRegionSpec, block: DocumentBlockSpec
) {
    const key = SlideBlockOccurrenceKey(slide, region, block);
    if (counts.get(key) !== 1) return;
    const result = results.get(key) ?? (counts.get(block.BlockID) === 1 ? results.get(block.BlockID) : undefined);
    return result?.BlockID === block.BlockID && result.Kind === block.Kind ? result : undefined;
}

export function IsSlideResultDenied(result?: DocumentBlockExecutionResult) {
    return result?.AccessDenied || result?.FrozenMetadata?.SnapshotVerified === false || result?.FrozenSnapshot?.SnapshotVerified === false;
}
