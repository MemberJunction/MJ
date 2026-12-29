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
  AugmentPptxWithRasterMedia,
  PrepareSlideDeckForExport,
  ResolveDeckAssetsForPptx, UnresolvedPptxAssetWarnings, type SlideDeckAssetOptions,
  IndexSlideBlockOccurrences, MapSlideRegionBlocks, SlideBlockResult,
  ExpandSlidesForOverflowSafeOutput,
  BuildPrintableSlideDeckParts as BuildScenePrintParts,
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

function packageSlides(
  deck: SlideDeckSpec, blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  warnings: string[], options?: SlideDeckPptxOptions,
): SlideDeckPptxPackage {
  const { frozenDeck, frozenBlockCount, verification } = prepareExport(deck, blockResultsByBlockId, options);
  const includeHidden = Boolean(options?.IncludeHiddenSlides);
  const expanded = ExpandSlidesForOverflowSafeOutput(frozenDeck, { ...verification, IncludeHiddenSlides: includeHidden });
  const slides = includeHidden ? expanded.Slides : expanded.Slides.filter((s) => !s.Hidden);
  const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(frozenDeck, {
    ...verification,
    IncludeHiddenSlides: includeHidden,
  });
  const bytes = AugmentPptxWithRasterMedia(engineBytes, slides, expanded, blockResultsByBlockId, {
    ...verification,
    RasterizedImagesByBlockId: options?.RasterizedImagesByBlockId,
    RasterizeVisualBlock: (block, theme, result) =>
      IsVisualDiagramOrChartBlock(block) ? RasterizeBlockDiagramToPng(block, theme, result) : null,
  });
  return { Bytes: bytes, Warnings: warnings, FrozenDeck: frozenDeck, SlideCount: slides.length, FrozenBlockCount: frozenBlockCount };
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
  const { frozenDeck, verification } = prepareExport(deck, blockResultsByBlockId, options);
  return BuildScenePrintParts(frozenDeck, options?.IncludeSpeakerNotes ?? false, verification.PreProjectedBlockIds, verification);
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
