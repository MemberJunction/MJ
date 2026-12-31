/**
 * @fileoverview Builds the PowerPoint (`.pptx`) file and the printable HTML document of an MJ slide deck.
 * MJ Explorer and server-side exports use the same builders, so both make the same files.
 */

import {
  SlideDeckEngine,
  type DocumentBlockExecutionResult,
  type SlideDeckPptxExportOptions,
  type SlideDeckSpec,
} from '@memberjunction/core-entities';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from './diagram-png-encoder';
import {
  AugmentPptxWithVerifiedDiagramVectors,
  ResolveOriginalLiveSlideDiagramBlock,
  ResolveProtectedDiagramEmbedForExport,
} from './diagram-embed-export.js';
import {
  AugmentPptxWithRasterMedia,
  GetSlideRegionBlocks,
  IsProtectedDiagramArtifactBlock,
  PrepareSlideDeckForExport,
  ResolveDeckAssetsForPptx, UnresolvedPptxAssetWarnings, type SlideDeckAssetOptions,
  IndexSlideBlockOccurrences, MapSlideRegionBlocks, SlideBlockOccurrenceKey, SlideBlockResult,
  ExpandSlidesForOverflowSafeOutput,
  BuildPrintableSlideDeckParts as BuildScenePrintParts,
  type DocumentBlockSpec,
} from '@memberjunction/artifacts-core';

/** The user recorded as the person who froze live blocks during an export. */
export interface SlideDeckExportUser {
  ID: string;
  Name: string;
}

/** Options for a `.pptx` export of a slide deck. */
export interface SlideDeckPptxOptions extends SlideDeckAssetOptions {
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for charts and whiteboards. */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** When `true`, includes slides marked `Hidden: true` with OpenXML `show="0"`. Hidden slides are skipped by default. */
  IncludeHiddenSlides?: boolean;
  /** Guest decisions keyed by slide, region and block. */
  VerifiedBlockIds?: ReadonlySet<string>;
  DeniedBlockIds?: ReadonlySet<string>;
  /** Exact, host-bound snapshot keys take precedence over block IDs. */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** The user recorded on the snapshots of live blocks frozen during the export. */
  ExportedBy?: SlideDeckExportUser | null;
  /** Text shown under the title of a live block that has no execution result. Without it, the block shows its placeholder. */
  LiveBlockNote?: string;
  /** Viewer user context forwarded to `SlideDeckEngine.ExportDeckToPptxBytes` for frozen entity snapshot FLS projection. */
  ContextUser?: SlideDeckPptxExportOptions['ContextUser'];
  /** Optional metadata provider forwarded to `SlideDeckEngine.ExportDeckToPptxBytes`. */
  Provider?: SlideDeckPptxExportOptions['Provider'];
  /** Host artifact ID forwarded to `SlideDeckEngine.ExportDeckToPptxBytes` for snapshot provenance validation. */
  HostArtifactID?: SlideDeckPptxExportOptions['HostArtifactID'];
  /** Refuse export when a protected Diagram/Workflow snapshot fails verification. */
  Strict?: boolean;
}

/** Result of a `.pptx` export of a slide deck. */
export interface SlideDeckPptxPackage {
  /** Raw PKZIP `.pptx` archive bytes (`PK\x03\x04...`). */
  Bytes: Uint8Array;
  /** Assets omitted during packaging. */
  Warnings: string[];
  /** The frozen copy of the deck used to produce the export. */
  FrozenDeck: SlideDeckSpec;
  /** Count of slides written into `ppt/slides/slide1..N.xml`. */
  SlideCount: number;
  /** Count of blocks written from a frozen snapshot. */
  FrozenBlockCount: number;
}

/** Options for the printable HTML document of a slide deck. */
export interface PrintableSlideDeckOptions {
  /** Guest decisions keyed by slide, region and block. */
  VerifiedBlockIds?: ReadonlySet<string>;
  DeniedBlockIds?: ReadonlySet<string>;
  /** Exact, host-bound snapshot keys take precedence over block IDs. */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** Opt in to a presenter handout with speaker notes outside each slide. */
  IncludeSpeakerNotes?: boolean;
  /** The user recorded on the snapshots of live blocks frozen for the document. */
  ExportedBy?: SlideDeckExportUser | null;
  /** Text shown under the title of a live block that has no execution result. Without it, the block shows its placeholder. */
  LiveBlockNote?: string;
  /** Viewer user context forwarded to `SlideDeckEngine.ExportDeckToPptxBytes` for frozen entity snapshot FLS projection. */
  ContextUser?: SlideDeckPptxExportOptions['ContextUser'];
  /** Optional metadata provider forwarded to `SlideDeckEngine.ExportDeckToPptxBytes`. */
  Provider?: SlideDeckPptxExportOptions['Provider'];
  /** Host artifact ID forwarded to `SlideDeckEngine.ExportDeckToPptxBytes` for snapshot provenance validation. */
  HostArtifactID?: SlideDeckPptxExportOptions['HostArtifactID'];
  /** Refuse export when a protected Diagram/Workflow snapshot fails verification. */
  Strict?: boolean;
}

/** The parts of the printable deck document: its title, its print CSS and its body markup. */
export interface PrintableSlideDeckParts {
  Title: string;
  Css: string;
  BodyHtml: string;
}

/**
 * Freezes the live blocks of `deck` with `blockResultsByBlockId` and builds the `.pptx` file: editable
 * text, native tables and charts from the slide engine, plus PNG pictures for whiteboards, diagrams,
 * pre-rendered images and inline PNG images.
 */
export function BuildSlideDeckPptx(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckPptxOptions,
): SlideDeckPptxPackage {
  const warnings = UnresolvedPptxAssetWarnings(deck, options);
  return packageSlides(deck, blockResultsByBlockId, warnings, options);
}

/** Only the host can approve a remote origin. Never follow a redirect outside that decision. */
export async function BuildSlideDeckPptxAsync(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options: SlideDeckPptxOptions = {},
): Promise<SlideDeckPptxPackage> {
  const { Deck, Warnings } = await ResolveDeckAssetsForPptx(deck, {
    ...options,
    ApproveAssetUrl: url => options.ApproveAssetUrl?.(url) === true,
    AssetFetchImpl: (url, init) => (options.AssetFetchImpl ?? fetch)(url, { ...init, redirect: 'error', credentials: 'omit' }),
  });
  return packageSlides(Deck, blockResultsByBlockId, Warnings, options);
}

function collectOriginalLiveDiagramBlocks(deck: SlideDeckSpec): Map<string, DocumentBlockSpec> {
  const map = new Map<string, DocumentBlockSpec>();
  const regionBlockAuthoredModes = new Map<string, Set<string>>();
  for (const slide of deck.Slides) {
    for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        if (!IsProtectedDiagramArtifactBlock(block)) continue;
        const rbKey = `region::${region.RegionID}::${block.BlockID}`;
        let modes = regionBlockAuthoredModes.get(rbKey);
        if (!modes) {
          modes = new Set<string>();
          regionBlockAuthoredModes.set(rbKey, modes);
        }
        modes.add(block.Mode);
        if (block.Mode === 'Live') {
          map.set(SlideBlockOccurrenceKey(slide, region, block), block);
          map.set(`${slide.SlideID}::${region.RegionID}::${block.BlockID}`, block);
        }
      }
    }
  }
  // Register continuation-slide fallback keys ONLY when every authored occurrence of
  // (regionId, blockId) was Live so an authored-Frozen block can never match a live entry.
  for (const slide of deck.Slides) {
    for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        if (block.Mode !== 'Live' || !IsProtectedDiagramArtifactBlock(block)) continue;
        const rbKey = `region::${region.RegionID}::${block.BlockID}`;
        const modes = regionBlockAuthoredModes.get(rbKey);
        if (modes && modes.size === 1 && modes.has('Live')) {
          map.set(rbKey, block);
        }
      }
    }
  }
  return map;
}

function packageSlides(
  deck: SlideDeckSpec, blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  warnings: string[], options?: SlideDeckPptxOptions,
): SlideDeckPptxPackage {
  const originalLiveDiagramBlocks = collectOriginalLiveDiagramBlocks(deck);
  const { frozenDeck, frozenBlockCount, verification } = prepareExport(deck, blockResultsByBlockId, options);
  const includeHidden = Boolean(options?.IncludeHiddenSlides);
  const expanded = ExpandSlidesForOverflowSafeOutput(frozenDeck, { ...verification, IncludeHiddenSlides: includeHidden });
  const slides = includeHidden ? expanded.Slides : expanded.Slides.filter((s) => !s.Hidden);
  const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(frozenDeck, {
    ...verification,
    IncludeHiddenSlides: includeHidden,
  });
  const rasterBytes = AugmentPptxWithRasterMedia(engineBytes, slides, expanded, blockResultsByBlockId, {
    ...verification,
    RasterizedImagesByBlockId: options?.RasterizedImagesByBlockId,
    RasterizeVisualBlock: (block, theme, result) =>
      IsVisualDiagramOrChartBlock(block) ? RasterizeBlockDiagramToPng(block, theme, result) : null,
  });
  const vectorAugmented = AugmentPptxWithVerifiedDiagramVectors(
    rasterBytes,
    slides,
    expanded,
    blockResultsByBlockId,
    {
      HostArtifactID: options?.HostArtifactID,
      VerifiedSnapshotKeys: options?.VerifiedSnapshotKeys,
      Strict: options?.Strict,
      OriginalLiveDiagramBlocks: originalLiveDiagramBlocks,
    },
  );
  return {
    Bytes: vectorAugmented.Bytes,
    Warnings: [...warnings, ...vectorAugmented.Warnings],
    FrozenDeck: frozenDeck,
    SlideCount: slides.length,
    FrozenBlockCount: frozenBlockCount,
  };
}

/** Freeze once and share the same viewer and provenance with every export path. */
function prepareExport(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckPptxOptions | PrintableSlideDeckOptions,
) {
  const preparedDeck = applyLiveBlockNote(deck, blockResultsByBlockId, options?.LiveBlockNote);
  const prepared = PrepareSlideDeckForExport(preparedDeck, blockResultsByBlockId, options);
  return { frozenDeck: prepared.FrozenDeck, frozenBlockCount: prepared.FrozenBlockCount, verification: { ...prepared.Verification, ContextUser: options?.ContextUser, Provider: options?.Provider } };
}

/**
 * Builds the complete printable HTML document of `deck` (doctype, head with the print CSS, body),
 * at 16:9 or 4:3, for printing to PDF.
 */
export function BuildPrintableSlideDeckHtml(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: PrintableSlideDeckOptions,
): string {
  const parts = BuildPrintableSlideDeckParts(deck, blockResultsByBlockId, options);
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(parts.Title)}</title>
  <style>
${parts.Css}
  </style>
</head>
<body>
${parts.BodyHtml}
</body>
</html>`;
}

/** Builds the title, print CSS and body markup of the printable deck document. */
export function BuildPrintableSlideDeckParts(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: PrintableSlideDeckOptions,
): PrintableSlideDeckParts {
  const originalLiveDiagramBlocks = collectOriginalLiveDiagramBlocks(deck);
  const { frozenDeck, verification } = prepareExport(deck, blockResultsByBlockId, options);
  const expandedDeck = ExpandSlidesForOverflowSafeOutput(frozenDeck, verification);
  const parts = BuildScenePrintParts(frozenDeck, options?.IncludeSpeakerNotes ?? false, verification.PreProjectedBlockIds, verification);

  let bodyHtml = parts.BodyHtml;
  let injectedAnyFigure = false;

  for (const slide of expandedDeck.Slides) {
    if (slide.Hidden) continue;
    const escapedSlideId = escapeRegExp(escapeHtml(slide.SlideID));
    const slideSectionRegex = new RegExp(
      `<section class="print-slide-page" data-slide-id="${escapedSlideId}">[\\s\\S]*?<\\/section>`,
    );
    const slideSectionMatch = slideSectionRegex.exec(bodyHtml);
    if (!slideSectionMatch) continue;
    let slideSectionHtml = slideSectionMatch[0];
    let slideMutated = false;

    for (const region of slide.Regions) {
      if (region.Kind !== 'mj-block' || !region.BlockSpec || !IsProtectedDiagramArtifactBlock(region.BlockSpec)) {
        continue;
      }
      const frozenBlock = region.BlockSpec;
      const originalLive = ResolveOriginalLiveSlideDiagramBlock(
        slide,
        region,
        frozenBlock,
        originalLiveDiagramBlocks,
      );
      const effectiveBlock = originalLive ?? frozenBlock;
      const occKey = SlideBlockOccurrenceKey(slide, region, effectiveBlock);
      const result = blockResultsByBlockId.get(occKey) ?? blockResultsByBlockId.get(effectiveBlock.BlockID);
      const resolved = ResolveProtectedDiagramEmbedForExport(effectiveBlock, result, {
        HostArtifactID: options?.HostArtifactID,
        Strict: options?.Strict,
      });

      if (resolved.Status === 'unverified-blocked' && options?.Strict) {
        throw new Error(
          resolved.BlockedReason || `Unverified frozen Diagram/Workflow snapshot on slide '${slide.SlideID}'.`,
        );
      }
      if (!resolved.SvgMarkup) {
        continue;
      }

      const caption = escapeHtml(resolved.SummaryLines.join(' · '));
      const figureHtml =
        `<figure class="mj-slide-diagram-vector" data-block-id="${escapeHtml(effectiveBlock.BlockID)}" data-region-id="${escapeHtml(region.RegionID)}" role="img" aria-label="${escapeHtml(effectiveBlock.Title || region.Label)}">` +
        `${resolved.SvgMarkup}` +
        (caption ? `<figcaption>${caption}</figcaption>` : '') +
        `</figure>`;

      const escapedBlockId = escapeRegExp(escapeHtml(String(effectiveBlock.BlockID)));
      const blockDivRegex = new RegExp(
        `<div class="deck-block" data-block-id="${escapedBlockId}"[^>]*>[\\s\\S]*?<\\/div>`,
      );
      if (blockDivRegex.test(slideSectionHtml)) {
        slideSectionHtml = slideSectionHtml.replace(blockDivRegex, () => figureHtml);
        slideMutated = true;
        injectedAnyFigure = true;
      }
    }

    if (slideMutated) {
      bodyHtml = bodyHtml.replace(slideSectionMatch[0], () => slideSectionHtml);
    }
  }

  if (!injectedAnyFigure) {
    return parts;
  }
  const figureCss = `
.mj-slide-scene .mj-slide-diagram-vector{margin:0;width:100%;height:100%;display:flex;flex-direction:column;gap:4px;overflow:hidden}
.mj-slide-scene .mj-slide-diagram-vector svg{flex:1;min-height:0;width:100%;height:100%;display:block}
.mj-slide-scene .mj-slide-diagram-vector figcaption{font-size:11px;line-height:1.25;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;
  return {
    ...parts,
    Css: `${parts.Css}\n${figureCss}`,
    BodyHtml: bodyHtml,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

// ---------------------------------------------------------------------------
// Live block note
// ---------------------------------------------------------------------------

/** Replaces each live block that has no successful result with a text region: the block title, then `note`. */
function applyLiveBlockNote(
  deck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  note: string | undefined,
): SlideDeckSpec {
  if (!note) {
    return deck;
  }
  const counts = IndexSlideBlockOccurrences(deck);
  const slides = deck.Slides.map(slide => ({
    ...slide,
    Regions: slide.Regions.map(region => {
      const next = MapSlideRegionBlocks(region, block => {
        const result = SlideBlockResult(blockResultsByBlockId, counts, slide, region, block);
        return block.Mode === 'Live' && !result?.Success ? `${block.Title || region.Label}\n${note}` : block;
      });
      if (next.Kind === 'mj-block' && !next.BlockSpec) next.Kind = 'rich-text';
      return next;
    }),
  }));
  return { ...deck, Slides: slides };
}
