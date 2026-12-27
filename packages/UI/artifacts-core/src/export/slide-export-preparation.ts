import { SlideBlockInputErrors, SlideIdentityErrors } from '../slides/slide-json-input.js';
import {
    BuildBlockIdentityBinding, BuildFrozenSnapshotCacheKey, ValidateFrozenBlockSnapshot,
    type DocumentBlockExecutionResult, type DocumentBlockSpec
} from '../docs/document-blocks.js';
import {
    GetSlideRegionBlocks, IndexSlideBlockOccurrences, IsSlideResultDenied, MapSlideRegionBlocks, SlideBlockOccurrenceKey, SlideBlockResult
} from '../slides/slide-block-occurrences.js';
import {
    GetDefaultSlideDeckEngine, VerifyAndProjectFrozenBlockForExport,
    type FrozenBlockExportVerificationOptions, type SlideDeckSpec
} from '../slides/slide-deck-engine.js';
import type { SlideDeckHostUser } from '../slides/slide-deck-host-adapter.js';

/** Freeze live executions, validate original snapshots and materialize only viewer-visible fields.
 * The returned context is scoped to this export. Both native and raster passes use its exact keys. */
export function PrepareSlideDeckForExport(
    deck: SlideDeckSpec, results: ReadonlyMap<string, DocumentBlockExecutionResult>,
    options: FrozenBlockExportVerificationOptions & { ExportedBy?: SlideDeckHostUser | null } = {}
) {
    const host = options.HostArtifactID?.trim();
    const identityErrors = SlideIdentityErrors(deck.Slides);
    if (identityErrors.length) throw new Error(identityErrors.join('. '));
    const counts = IndexSlideBlockOccurrences(deck);
    const malformed = new Set<string>();
    const fresh = new Set<string>();
    const denied = new Set(options.DeniedBlockIds);
    const restricted = new Set<string>();
    const scrubbed = new Set<string>();
    const keys = new Set<string>();
    const projectedKeys = new Set<string>();
    const guests = new Set<string>();
    const verified = new Set(options.VerifiedBlockIds);
    let frozenBlockCount = 0;
    for (const slide of deck.Slides) for (const region of slide.Regions) {
        for (const block of GetSlideRegionBlocks(region)) {
            const id = SlideBlockOccurrenceKey(slide, region, block);
            if (SlideBlockInputErrors(block, id).length) {
                malformed.add(id);
                denied.add(id);
                continue;
            }
            const result = SlideBlockResult(results, counts, slide, region, block);
            if (IsSlideResultDenied(result) || IsSlideResultDenied(results.get(block.BlockID))) denied.add(id);
            else if (block.Mode === 'Live' && result?.Success && result.Mode === 'Live') {
                fresh.add(id);
                if (!host) verified.add(id);
            }
            else if (!host && results.has(id) && result?.Success && result.Mode === 'Frozen' &&
                (result.FrozenSnapshot?.SnapshotVerified || result.FrozenMetadata?.SnapshotVerified)) verified.add(id);
        }
    }
    const frozen = GetDefaultSlideDeckEngine().FreezeDeckLiveBlocksForPresentation(deck, results, options.ExportedBy, { ArtifactID: host });
    const project = (slide: SlideDeckSpec['Slides'][number], region: typeof slide.Regions[number], block: DocumentBlockSpec) => {
        const id = SlideBlockOccurrenceKey(slide, region, block);
        // Preserve the legacy placeholder without passing malformed snapshot data or bindings onward.
        if (malformed.has(id)) {
            if (block.FrozenSnapshot) frozenBlockCount++;
            return { BlockID: block.BlockID, Kind: block.Kind, Mode: 'Frozen' as const,
                Title: typeof block.Title === 'string' ? block.Title : undefined };
        }
        if (block.Mode !== 'Frozen' || !block.FrozenSnapshot) return { ...block, FrozenSnapshot: undefined };
        frozenBlockCount++;
        const key = BuildFrozenSnapshotCacheKey(block, host);
        const local = host && !options.VerifiedSnapshotKeys && block.FrozenSnapshot.Binding?.ArtifactID &&
            ValidateFrozenBlockSnapshot(block.FrozenSnapshot, undefined, BuildBlockIdentityBinding(block, host)).Valid;
        const supplied = SlideBlockResult(results, counts, slide, region, block)?.FrozenSnapshot;
        const bound = host && !options.VerifiedSnapshotKeys && supplied?.SnapshotVerified && supplied.SnapshotCacheKey === key;
        const decision = VerifyAndProjectFrozenBlockForExport(slide, region, block, {
            ...options, DeniedBlockIds: denied, PreProjectedBlockIds: fresh,
            VerifiedBlockIds: verified.has(id) || options.VerifiedBlockIds ? verified : undefined,
            VerifiedSnapshotKeys: fresh.has(id) || local || bound ? new Set([key]) : options.VerifiedSnapshotKeys
        });
        const projected = { ...block, FrozenSnapshot: decision.Snapshot };
        if (!decision.Snapshot) {
            (decision.Verified ? restricted : denied).add(id);
        } else {
            if (decision.FlsScrubbedColumns) scrubbed.add(id);
            const projectedKey = BuildFrozenSnapshotCacheKey(projected, host);
            projectedKeys.add(`${id}:${projectedKey}`);
            if (host) keys.add(projectedKey);
            else guests.add(id);
        }
        return projected;
    };
    const frozenDeck = { ...frozen, Slides: frozen.Slides.map(slide => ({
        ...slide, Regions: slide.Regions.map(region => MapSlideRegionBlocks(region, block => project(slide, region, block)))
    })) };
    const verification = {
        ContextUser: options.ContextUser, Provider: options.Provider, HostAdapter: options.HostAdapter, HostArtifactID: host,
        VerifiedSnapshotKeys: keys, VerifiedBlockIds: guests, DeniedBlockIds: denied, RestrictedBlockIds: restricted,
        ProjectedSnapshotKeys: projectedKeys,
        ScrubbedBlockIds: scrubbed, PreProjectedBlockIds: fresh
    };
    return { FrozenDeck: frozenDeck, FrozenBlockCount: frozenBlockCount, Verification: verification };
}
