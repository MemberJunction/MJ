/**
 * @fileoverview Builds the PowerPoint (`.pptx`) file and the printable HTML document of an MJ slide deck.
 * MJ Explorer and server-side exports use the same builders, so both make the same files.
 */

import {
  SlideDeckEngine,
  SpreadsheetEngine,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type SlideDeckPptxExportOptions,
  type SlideDeckSpec,
  type SlideRegionSpec,
  type SlideSpec,
} from '@memberjunction/core-entities';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from './diagram-png-encoder';
import { ResolveExportFrozenSnapshot } from './markdown-document-parts';

/** The user recorded as the person who froze live blocks during an export. */
export interface SlideDeckExportUser {
  ID: string;
  Name: string;
}

/** Options for a `.pptx` export of a slide deck. */
export interface SlideDeckPptxOptions {
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for charts and whiteboards. */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** When `true`, includes slides marked `Hidden: true` with OpenXML `show="0"`. Hidden slides are skipped by default. */
  IncludeHiddenSlides?: boolean;
  /**
   * Already-authenticated block or region IDs (`BlockID`, `RegionID`, or `${SlideID}:${RegionID}`)
   * passed to {@link SlideDeckEngine.ExportDeckToPptxBytes}.
   */
  VerifiedBlockIds?: ReadonlySet<string>;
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
  /** The frozen copy of the deck used to produce the export. */
  FrozenDeck: SlideDeckSpec;
  /** Count of slides written into `ppt/slides/slide1..N.xml`. */
  SlideCount: number;
  /** Count of blocks written from a frozen snapshot. */
  FrozenBlockCount: number;
}

/** Options for the printable HTML document of a slide deck. */
export interface PrintableSlideDeckOptions {
  /** When `true` (the default), writes each slide's speaker notes under the slide. */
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

interface MediaPlacement {
  SlideNum: number;
  Name: string;
  Bytes: Uint8Array;
  X: number;
  Y: number;
  W: number;
  H: number;
}

/** Slide widths in EMU (914400 per inch): 10in for 4:3 and 13.333in for 16:9, as PowerPoint uses. */
const SLIDE_WIDTH_4_3_EMU = 9144000;
const SLIDE_WIDTH_16_9_EMU = 12192000;
/** Left and right slide margin in EMU (0.667in), matching the margin of the generated slide shapes. */
const SLIDE_MARGIN_X_EMU = 609600;
/** Top of the region area in EMU (1.917in), below the slide title. */
const REGION_TOP_EMU = 1752600;
/** Height of the region area in EMU (4.833in), above the slide footer. */
const REGION_HEIGHT_EMU = 4419600;
/** Gap between regions in EMU (0.167in). */
const REGION_GAP_EMU = 152400;
/** Smallest region width in EMU (0.5in), so a picture stays visible on a crowded slide. */
const MIN_REGION_WIDTH_EMU = 457200;
/** First shape ID for added pictures, above the IDs the slide engine gives its own shapes. */
const FIRST_PICTURE_SHAPE_ID = 500;

const CONTENT_TYPES_PATH = '[Content_Types].xml';
const CONTENT_TYPES_OPEN_TAG = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">';
const IMAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const PNG_DATA_URI_PATTERN = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i;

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
  const preparedDeck = applyLiveBlockNote(deck, blockResultsByBlockId, options?.LiveBlockNote);
  const originalBlocksById = collectBlocksById(preparedDeck);
  const frozenDeck = SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
    preparedDeck,
    blockResultsByBlockId,
    options?.ExportedBy,
  );
  const verifiedBlockIds = new Set<string>(options?.VerifiedBlockIds ?? []);
  const preProjectedBlockIds = new Set<string>();
  const frozenBlockCount = collectFrozenBlocks(
    frozenDeck,
    originalBlocksById,
    blockResultsByBlockId,
    verifiedBlockIds,
    preProjectedBlockIds,
  );

  const includeHidden = Boolean(options?.IncludeHiddenSlides);
  const slides = includeHidden ? frozenDeck.Slides : frozenDeck.Slides.filter((s) => !s.Hidden);
  const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(frozenDeck, {
    IncludeHiddenSlides: includeHidden,
    VerifiedBlockIds: verifiedBlockIds,
    PreProjectedBlockIds: preProjectedBlockIds,
    ContextUser: options?.ContextUser,
    Provider: options?.Provider,
    HostArtifactID: options?.HostArtifactID,
  });
  const placements = collectMediaPlacements(slides, frozenDeck, blockResultsByBlockId, options);
  return {
    Bytes: placements.length > 0 ? addMediaToArchive(engineBytes, placements) : engineBytes,
    FrozenDeck: frozenDeck,
    SlideCount: slides.length,
    FrozenBlockCount: frozenBlockCount,
  };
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
  const preparedDeck = applyLiveBlockNote(deck, blockResultsByBlockId, options?.LiveBlockNote);
  const frozenDeck = SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
    preparedDeck,
    blockResultsByBlockId,
    options?.ExportedBy,
  );
  const includeSpeakerNotes = options?.IncludeSpeakerNotes ?? true;
  const visibleSlides = frozenDeck.Slides.filter((s) => !s.Hidden);
  const sections = visibleSlides.map((slide, idx) =>
    buildPrintableSlideSection(frozenDeck, slide, idx, visibleSlides.length, includeSpeakerNotes, options),
  );
  return {
    Title: frozenDeck.Title,
    Css: buildPrintableCss(frozenDeck),
    BodyHtml: sections.join('\n'),
  };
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
  const slides = deck.Slides.map((slide) => ({
    ...slide,
    Regions: slide.Regions.map((region) => noteRegionFor(region, blockResultsByBlockId, note) ?? region),
  }));
  return { ...deck, Slides: slides };
}

function noteRegionFor(
  region: SlideRegionSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  note: string,
): SlideRegionSpec | null {
  const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
  if (!block || block.Mode === 'Frozen' || blockResultsByBlockId.get(block.BlockID)?.Success) {
    return null;
  }
  return {
    ...region,
    Kind: 'rich-text',
    BlockSpec: undefined,
    MarkdownContent: `${block.Title || region.Label}\n${note}`,
  };
}

// ---------------------------------------------------------------------------
// Frozen block verification
// ---------------------------------------------------------------------------

function collectBlocksById(deck: SlideDeckSpec): Map<string, DocumentBlockSpec> {
  const blocksById = new Map<string, DocumentBlockSpec>();
  for (const slide of deck.Slides) {
    for (const region of slide.Regions) {
      const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
      if (block?.BlockID) {
        blocksById.set(block.BlockID, block);
      }
    }
  }
  return blocksById;
}

/**
 * Counts the frozen blocks of `frozenDeck` and adds the IDs of the ones whose snapshot is verified
 * (freshly frozen from a live result, or a result that says its snapshot is verified) to `verifiedBlockIds`.
 */
function collectFrozenBlocks(
  frozenDeck: SlideDeckSpec,
  originalBlocksById: ReadonlyMap<string, DocumentBlockSpec>,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  verifiedBlockIds: Set<string>,
  preProjectedBlockIds: Set<string>,
): number {
  let frozenBlockCount = 0;
  for (const slide of frozenDeck.Slides) {
    for (const region of slide.Regions) {
      const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
      if (!block || block.Mode !== 'Frozen' || !block.FrozenSnapshot) {
        continue;
      }
      frozenBlockCount++;
      const wasOriginallyLive = originalBlocksById.get(block.BlockID)?.Mode !== 'Frozen';
      if (isSnapshotVerified(blockResultsByBlockId.get(block.BlockID), wasOriginallyLive)) {
        addVerifiedIds(verifiedBlockIds, block, region, slide);
        if (wasOriginallyLive) {
          preProjectedBlockIds.add(block.BlockID);
        }
      }
    }
  }
  return frozenBlockCount;
}

function isSnapshotVerified(result: DocumentBlockExecutionResult | undefined, wasOriginallyLive: boolean): boolean {
  const isFreshlyFrozenLiveResult =
    wasOriginallyLive &&
    result?.Success === true &&
    result.Mode === 'Live' &&
    result.FrozenSnapshot?.SnapshotVerified !== false &&
    result.FrozenMetadata?.SnapshotVerified !== false;
  const isVerifiedFrozenResult =
    result?.FrozenSnapshot?.SnapshotVerified === true || result?.FrozenMetadata?.SnapshotVerified === true;
  return isFreshlyFrozenLiveResult || isVerifiedFrozenResult;
}

function addVerifiedIds(ids: Set<string>, block: DocumentBlockSpec, region: SlideRegionSpec, slide: SlideSpec): void {
  ids.add(block.BlockID);
  if (region.RegionID) {
    ids.add(region.RegionID);
    if (slide.SlideID) {
      ids.add(`${slide.SlideID}:${region.RegionID}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Raster media
// ---------------------------------------------------------------------------

/** Finds the pictures to add: pre-rendered block images, whiteboards and diagrams, and inline PNG images. */
function collectMediaPlacements(
  slides: ReadonlyArray<SlideSpec>,
  frozenDeck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckPptxOptions,
): MediaPlacement[] {
  const slideWidth = frozenDeck.AspectRatio === '4:3' ? SLIDE_WIDTH_4_3_EMU : SLIDE_WIDTH_16_9_EMU;
  const contentWidth = slideWidth - SLIDE_MARGIN_X_EMU * 2;
  const placements: MediaPlacement[] = [];
  slides.forEach((slide, slideIdx) => {
    const regionWidth = Math.floor(contentWidth / Math.max(slide.Regions.length, 1));
    slide.Regions.forEach((region, regionIdx) => {
      const bytes = regionPictureBytes(region, frozenDeck, blockResultsByBlockId, options);
      if (bytes) {
        placements.push({
          SlideNum: slideIdx + 1,
          Name: regionPictureName(region),
          Bytes: bytes,
          X: SLIDE_MARGIN_X_EMU + regionIdx * regionWidth,
          Y: REGION_TOP_EMU,
          W: Math.max(regionWidth - REGION_GAP_EMU, MIN_REGION_WIDTH_EMU),
          H: REGION_HEIGHT_EMU,
        });
      }
    });
  });
  return placements;
}

function regionPictureName(region: SlideRegionSpec): string {
  const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
  return block ? block.Title || region.Label : region.ImageAlt || region.Label;
}

/** The PNG bytes to place for a region, or `null` when the region has no picture. */
function regionPictureBytes(
  region: SlideRegionSpec,
  frozenDeck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckPptxOptions,
): Uint8Array | null {
  const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
  if (!block) {
    return region.Kind === 'image' && region.ImageUrl ? decodePngDataUri(region.ImageUrl) : null;
  }
  const explicitBytes = options?.RasterizedImagesByBlockId?.get(block.BlockID);
  if (explicitBytes && explicitBytes.byteLength > 0) {
    return explicitBytes;
  }
  const isChartBlock = block.DisplayMode === 'chart' || Boolean(block.ChartType) || Boolean(block.SheetChartID);
  if (isChartBlock || !IsVisualDiagramOrChartBlock(block)) {
    return null;
  }
  return RasterizeBlockDiagramToPng(
    block,
    { Primary: frozenDeck.Theme?.PrimaryColor, Accent: frozenDeck.Theme?.AccentColor },
    blockResultsByBlockId.get(block.BlockID),
  );
}

function decodePngDataUri(imageUrl: string): Uint8Array | null {
  const match = PNG_DATA_URI_PATTERN.exec(imageUrl.trim());
  if (!match) {
    return null;
  }
  try {
    const raw = typeof atob === 'function' ? atob(match[1]) : Buffer.from(match[1], 'base64').toString('binary');
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/** Adds the pictures to the slide engine's archive: media parts, `<p:pic>` shapes, slide relationships and the PNG content type. */
function addMediaToArchive(engineBytes: Uint8Array, placements: ReadonlyArray<MediaPlacement>): Uint8Array {
  const entries = new Map<string, string | Uint8Array>(SpreadsheetEngine.Instance.ExtractZipArchive(engineBytes));
  const picXmlBySlide = new Map<number, string[]>();
  const relXmlBySlide = new Map<number, string[]>();
  placements.forEach((item, idx) => {
    const imageIndex = idx + 1;
    const mediaFileName = `image${imageIndex}.png`;
    const relId = `rIdImg${item.SlideNum}_${imageIndex}`;
    entries.set(`ppt/media/${mediaFileName}`, item.Bytes);
    appendToListMap(picXmlBySlide, item.SlideNum, buildPictureXml(FIRST_PICTURE_SHAPE_ID + idx, item, relId));
    appendToListMap(
      relXmlBySlide,
      item.SlideNum,
      `  <Relationship Id="${escapeXml(relId)}" Type="${IMAGE_REL_TYPE}" Target="../media/${escapeXml(mediaFileName)}"/>`,
    );
  });
  picXmlBySlide.forEach((pics, slideNum) => {
    insertBeforeTag(entries, `ppt/slides/slide${slideNum}.xml`, '</p:spTree>', `${pics.join('\n')}\n    </p:spTree>`);
    const rels = relXmlBySlide.get(slideNum) ?? [];
    insertBeforeTag(entries, `ppt/slides/_rels/slide${slideNum}.xml.rels`, '</Relationships>', `${rels.join('\n')}\n</Relationships>`);
  });
  addPngContentType(entries);
  return packArchive(entries);
}

function appendToListMap(map: Map<number, string[]>, key: number, value: string): void {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

/** Replaces the first `tag` in the archive entry at `path` with `replacement`, when the entry exists. */
function insertBeforeTag(entries: Map<string, string | Uint8Array>, path: string, tag: string, replacement: string): void {
  const raw = entries.get(path);
  if (raw instanceof Uint8Array) {
    entries.set(path, new TextDecoder('utf-8').decode(raw).replace(tag, () => replacement));
  }
}

function addPngContentType(entries: Map<string, string | Uint8Array>): void {
  const raw = entries.get(CONTENT_TYPES_PATH);
  if (!(raw instanceof Uint8Array)) {
    return;
  }
  const xml = new TextDecoder('utf-8').decode(raw);
  if (!xml.includes('Extension="png"')) {
    entries.set(
      CONTENT_TYPES_PATH,
      xml.replace(CONTENT_TYPES_OPEN_TAG, () => `${CONTENT_TYPES_OPEN_TAG}\n  <Default Extension="png" ContentType="image/png"/>`),
    );
  }
}

function packArchive(entries: ReadonlyMap<string, string | Uint8Array>): Uint8Array {
  const encoder = new TextEncoder();
  const archiveEntries: Array<{ Name: string; Data: Uint8Array }> = [];
  entries.forEach((value, name) => {
    archiveEntries.push({ Name: name, Data: value instanceof Uint8Array ? value : encoder.encode(value) });
  });
  return SpreadsheetEngine.Instance.BuildZipArchive(archiveEntries);
}

function buildPictureXml(id: number, item: MediaPlacement, relId: string): string {
  return `      <p:pic>
        <p:nvPicPr>
          <p:cNvPr id="${id}" name="${escapeXml(item.Name)}"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="${escapeXml(relId)}"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="${item.X}" y="${item.Y}"/><a:ext cx="${item.W}" cy="${item.H}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>`;
}

function escapeXml(value: string): string {
  return (value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, () => '&amp;')
    .replace(/</g, () => '&lt;')
    .replace(/>/g, () => '&gt;')
    .replace(/"/g, () => '&quot;')
    .replace(/'/g, () => '&apos;');
}

// ---------------------------------------------------------------------------
// Printable HTML
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function buildPrintableSlideSection(
  deck: SlideDeckSpec,
  slide: SlideSpec,
  idx: number,
  total: number,
  includeSpeakerNotes: boolean,
  options?: PrintableSlideDeckOptions,
): string {
  const regionsHtml = slide.Regions.map((r) => renderPrintableRegionHtml(r, options)).join('\n');
  const notesHtml =
    includeSpeakerNotes && slide.SpeakerNotes
      ? `<div class="print-speaker-notes"><strong>Speaker Notes:</strong> ${escapeHtml(slide.SpeakerNotes)}</div>`
      : '';
  return `<section class="print-slide-page" data-slide-id="${escapeHtml(slide.SlideID)}">
  <div class="print-slide-canvas">
    <header class="print-slide-master-header">
      <span>${escapeHtml(deck.Master.HeaderText || deck.Title)}</span>
      <span>${escapeHtml(deck.Master.OrganizationName || '')}</span>
    </header>
    <div class="print-slide-heading">
      <h1>${escapeHtml(slide.Title)}</h1>
      ${slide.Subtitle ? `<p class="print-slide-subtitle">${escapeHtml(slide.Subtitle)}</p>` : ''}
    </div>
    <div class="print-slide-regions layout-${escapeHtml(slide.Layout.toLowerCase())}">
      ${regionsHtml}
    </div>
    <footer class="print-slide-master-footer">
      <span>${escapeHtml(deck.Master.FooterText || '')}</span>
      ${deck.Master.ShowSlideNumbers ? `<span>${idx + 1} / ${total}</span>` : ''}
    </footer>
  </div>
  ${notesHtml}
</section>`;
}

interface PrintableTheme {
  PrimaryColor: string;
  AccentColor: string;
  BackgroundColor: string;
  SurfaceColor: string;
  TextColor: string;
  MutedTextColor: string;
  HeadingFont: string;
  BodyFont: string;
}

/** The deck theme with each value made safe for a CSS declaration, with the default theme as fallback. */
function resolvePrintableTheme(deck: SlideDeckSpec): PrintableTheme {
  const engine = SlideDeckEngine.Instance;
  const raw = deck.Theme;
  const value = (v: string | undefined, fallback: string): string =>
    sanitizeStyleDeclarationValue(engine.SanitizeCssValue(v, fallback) || fallback);
  return {
    PrimaryColor: value(raw?.PrimaryColor, '#4f46e5'),
    AccentColor: value(raw?.AccentColor, '#0ea5e9'),
    BackgroundColor: value(raw?.BackgroundColor, '#ffffff'),
    SurfaceColor: value(raw?.SurfaceColor, '#f8fafc'),
    TextColor: value(raw?.TextColor, '#0f172a'),
    MutedTextColor: value(raw?.MutedTextColor, '#475569'),
    HeadingFont: value(raw?.HeadingFont, 'Inter, system-ui, sans-serif'),
    BodyFont: value(raw?.BodyFont, 'Inter, system-ui, sans-serif'),
  };
}

/** Removes `<style>` breakout and statement characters from a CSS declaration value. */
function sanitizeStyleDeclarationValue(value: string): string {
  return SlideDeckEngine.Instance.SanitizeCssValue(value, '')
    .replace(/<\/style/gi, '')
    .replace(/[<>;{}]/g, '');
}

function buildPrintableCss(deck: SlideDeckSpec): string {
  const theme = resolvePrintableTheme(deck);
  return `    @page { size: ${deck.AspectRatio === '4:3' ? '10in 7.5in' : '16in 9in'}; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ${theme.BodyFont};
      background: ${theme.BackgroundColor};
      color: ${theme.TextColor};
    }
    .print-slide-page {
      page-break-after: always;
      padding: 32px 48px;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .print-slide-canvas {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      border: 2px solid ${theme.PrimaryColor};
      border-radius: 12px;
      padding: 28px 36px;
      background: ${theme.BackgroundColor};
    }
    .print-slide-master-header, .print-slide-master-footer {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: ${theme.MutedTextColor};
    }
    .print-slide-heading h1 {
      margin: 12px 0 4px;
      font-size: 32px;
      color: ${theme.PrimaryColor};
      font-family: ${theme.HeadingFont};
    }
    .print-slide-subtitle {
      margin: 0 0 16px;
      font-size: 18px;
      color: ${theme.MutedTextColor};
    }
    .print-slide-regions {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 20px;
      align-items: start;
    }
    .print-region-card {
      background: ${theme.SurfaceColor};
      border-radius: 8px;
      padding: 16px;
    }
    .print-region-card img {
      max-width: 100%;
      max-height: 360px;
      object-fit: contain;
      display: block;
    }
    .print-big-number {
      font-size: 54px;
      font-weight: 800;
      color: ${theme.AccentColor};
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
      font-size: 13px;
    }
    th, td {
      border: 1px solid ${theme.MutedTextColor};
      padding: 6px 10px;
      text-align: left;
    }
    .print-speaker-notes {
      margin-top: 12px;
      padding: 10px 14px;
      font-size: 13px;
      background: ${theme.SurfaceColor};
      border-left: 4px solid ${theme.AccentColor};
    }`;
}

function renderPrintableRegionHtml(region: SlideRegionSpec, options?: PrintableSlideDeckOptions): string {
  const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
  if (block) {
    return renderPrintableBlockHtml(block, region, options);
  }
  switch (region.Kind) {
    case 'big-number':
      return `<div class="print-region-card">
        <div class="print-big-number">${escapeHtml(region.BigNumberValue || '')}</div>
        <div><strong>${escapeHtml(region.BigNumberLabel || '')}</strong></div>
        ${region.BigNumberDelta ? `<div>${escapeHtml(region.BigNumberDelta)}</div>` : ''}
      </div>`;
    case 'quote':
      return `<div class="print-region-card">
        <blockquote>${escapeHtml(region.MarkdownContent)}</blockquote>
        ${region.QuoteAttribution ? `<cite>— ${escapeHtml(region.QuoteAttribution)}</cite>` : ''}
      </div>`;
    case 'image':
      return renderPrintableImageHtml(region);
    case 'table':
      return renderPrintableMarkdownTableHtml(region) ?? renderPrintableTextHtml(region);
    default:
      return renderPrintableTextHtml(region);
  }
}

function renderPrintableBlockHtml(block: DocumentBlockSpec, region: SlideRegionSpec, options?: PrintableSlideDeckOptions): string {
  const resolved = ResolveExportFrozenSnapshot(block, options);
  if (resolved.Restricted) {
    return `<div class="print-region-card">
          <h4>${escapeHtml(block.Title || region.Label)} (Frozen Snapshot)</h4>
          <p>Frozen snapshot restricted.</p>
        </div>`;
  }
  if (resolved.Snapshot && Array.isArray(resolved.Snapshot.Columns) && resolved.Snapshot.Columns.length > 0) {
    const cols = resolved.Snapshot.Columns;
    const rows = Array.isArray(resolved.Snapshot.Rows) ? resolved.Snapshot.Rows : [];
    const ths = cols.map((c) => `<th>${escapeHtml(c.DisplayName || c.Name)}</th>`).join('');
    const trs = rows.map((row) => {
      const tds = cols.map((c) => `<td>${escapeHtml(String(row[c.Name] ?? ''))}</td>`).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    const chartNote =
      block.DisplayMode === 'chart' || Boolean(block.SheetChartID) ? ` · ${escapeHtml(block.ChartType || 'bar')} chart` : '';
    return `<div class="print-region-card">
          <h4>${escapeHtml(block.Title || region.Label)} (Frozen Snapshot${chartNote})</h4>
          <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
        </div>`;
  }
  return `<div class="print-region-card">
        <h4>${escapeHtml(block.Title || region.Label)} (${escapeHtml(block.Kind)})</h4>
        <p>Artifact / Block ID: ${escapeHtml(block.ArtifactID || block.BlockID)}</p>
      </div>`;
}

function renderPrintableImageHtml(region: SlideRegionSpec): string {
  const safeSrc = SlideDeckEngine.Instance.SanitizeImageUrl(region.ImageUrl ?? '');
  if (safeSrc) {
    return `<div class="print-region-card">
          <img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(region.ImageAlt || region.Label)}" />
        </div>`;
  }
  return `<div class="print-region-card"><p>${escapeHtml(region.ImageAlt || region.Label)}</p></div>`;
}

function renderPrintableMarkdownTableHtml(region: SlideRegionSpec): string | null {
  const parsedTable = parseMarkdownPipeTable(region.MarkdownContent);
  if (!parsedTable) {
    return null;
  }
  const ths = parsedTable.Headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const trs = parsedTable.Rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('');
  return `<div class="print-region-card"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

function renderPrintableTextHtml(region: SlideRegionSpec): string {
  const lines = (region.MarkdownContent || '')
    .split('\n')
    .map((l) => `<p>${escapeHtml(l)}</p>`)
    .join('');
  return `<div class="print-region-card">${lines}</div>`;
}

function parseMarkdownPipeTable(markdown: string): { Headers: string[]; Rows: string[][] } | null {
  const rawLines = (markdown || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('|'));
  if (rawLines.length < 2) {
    return null;
  }
  const splitRow = (line: string): string[] =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const headers = splitRow(rawLines[0]);
  if (headers.length === 0) {
    return null;
  }
  const startIdx = /^[-|:\s]+$/.test(rawLines[1]) ? 2 : 1;
  return { Headers: headers, Rows: rawLines.slice(startIdx).map(splitRow) };
}
