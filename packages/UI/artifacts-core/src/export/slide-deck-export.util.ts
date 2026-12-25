/**
 * Pure L0 slide-deck export helpers: offline raster asset fetching & magic-byte validation,
 * PPTX raster media augmentation, PKZIP inspection, printable 16:9 / 4:3 HTML & CSS rendering,
 * and OpenXML picture/XML helpers.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import type {
  DocumentBlockExecutionResult,
  DocumentBlockSpec,
  FrozenSnapshotViewerProjection,
} from '../docs/document-blocks.js';
import { GetDefaultSpreadsheetEngine } from '../sheets/spreadsheet-engine.js';
import {
  GetDefaultSlideDeckEngine,
  HasPngSignature,
  HasValidPngDataUri,
  MAX_STANDALONE_HTML_DATA_URI_CHARS,
  type SlideDeckSpec,
  type SlideRegionSpec,
  type SlideSpec,
  type StandaloneHtmlDeckOptions,
} from '../slides/slide-deck-engine.js';

/**
 * Result of generating an OpenXML `.pptx` presentation archive.
 */
export interface PptxExportPackage {
  /** Raw PKZIP `.pptx` archive bytes (`PK\x03\x04...`). */
  Bytes: Uint8Array;
  /** The frozen copy of the {@link SlideDeckSpec} used to produce the export. */
  FrozenDeck: SlideDeckSpec;
  /** Count of slides written into `ppt/slides/slide1..N.xml`. */
  SlideCount: number;
  /** Count of live MJ blocks frozen into static table/chart snapshots during export. */
  FrozenBlockCount: number;
}

/** Optional configuration passed to {@link ResolveOfflineAssetsAsDataUris}. */
export interface ResolveOfflineAssetsOptions {
  /** When `true`, also resolves image URLs on slides marked `Hidden: true`; defaults to `false`. */
  IncludeHiddenSlides?: boolean;
  /** Pre-supplied map of asset URLs -> safe inline base64 `data:image/...` URIs (preserved as-is, never re-fetched). */
  ExistingEmbedMap?: StandaloneHtmlDeckOptions['EmbedAssetsAsDataUri'];
  /** Per-asset fetch timeout in milliseconds (defaults to 5000 ms). */
  TimeoutMs?: number;
  /** Maximum byte size per fetched image asset (defaults to 5 MB). */
  MaxBytesPerAsset?: number;
  /** Maximum number of concurrent image fetches (defaults to 6). */
  MaxConcurrency?: number;
  /** Maximum total decoded bytes across all inlined assets in a deck (defaults to 25 MB). */
  MaxTotalBytes?: number;
  /** Optional `fetch` implementation override for deterministic unit testing. */
  FetchImpl?: typeof fetch;
}

/** Result of generating a single-file offline HTML5 presentation. */
export interface StandaloneHtmlExportPackage {
  /** Complete self-contained `<!DOCTYPE html>...` presentation string. */
  Html: string;
  /** The frozen & viewer-FLS-projected copy of the {@link SlideDeckSpec} used to produce the export. */
  FrozenDeck: SlideDeckSpec;
  /** Count of slides rendered in the exported HTML deck. */
  SlideCount: number;
  /** Count of frozen MJ data blocks present in the exported deck. */
  FrozenBlockCount: number;
  /** Count of inline base64 `data:image/...` assets embedded in the HTML document. */
  EmbeddedImageCount: number;
  /** `true` when the deck's theme or master carries a bound `BrandKitID`. */
  BrandKitApplied: boolean;
}

/** Structured title/CSS/body parts for printable slide-deck HTML / PDF rendering. */
export interface SlideDeckPrintableParts {
  Title: string;
  Css: string;
  BodyHtml: string;
}

/** Options controlling raster PNG augmentation of an engine-generated `.pptx` archive. */
export interface SlideDeckRasterMediaAugmentOptions {
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  RasterizeVisualBlock?: (
    block: DocumentBlockSpec,
    themeColors: { Primary?: string; Accent?: string },
    liveResult?: DocumentBlockExecutionResult,
  ) => Uint8Array | null;
}

/** Optional host hook for viewer-scoped FLS projection of frozen snapshots in printable HTML. */
export interface SlideDeckPrintableRenderHooks {
  ProjectFrozenSnapshotForViewer?: (block: DocumentBlockSpec) => FrozenSnapshotViewerProjection;
}

const ALLOWED_OFFLINE_RASTER_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const OFFLINE_ASSET_FETCH_TIMEOUT_MS = 5000; // Per-asset HTTP timeout guarding browser offline HTML export against hanging CDN requests
const OFFLINE_ASSET_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB per-image cap guarding single-file offline HTML size and browser memory
const OFFLINE_ASSET_TOTAL_MAX_BYTES = 25 * 1024 * 1024; // 25 MiB aggregate cap guarding browser memory and downloaded file size
const OFFLINE_ASSET_MAX_CONCURRENCY = 6; // Limits parallel external fetches during offline HTML export
const BASE64_CHUNK_BYTES = 8192; // Chunk size keeping String.fromCharCode under JS engine argument stack ceilings

function escapeHtmlPure(raw: string): string {
  return (raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolvePositiveLimit(raw: number | undefined, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

/** Escapes XML special characters and strips XML-illegal control characters. */
export function EscapeSlideXml(value: string): string {
  return (value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, () => '&amp;')
    .replace(/</g, () => '&lt;')
    .replace(/>/g, () => '&gt;')
    .replace(/"/g, () => '&quot;')
    .replace(/'/g, () => '&apos;');
}

/** Builds an OpenXML `<p:pic>` picture shape referencing an embedded image relationship ID. */
export function BuildSlidePictureXml(
  id: number,
  name: string,
  relId: string,
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  return `      <p:pic>
        <p:nvPicPr>
          <p:cNvPr id="${id}" name="${EscapeSlideXml(name)}"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="${EscapeSlideXml(relId)}"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>`;
}

/** Detects PNG/JPEG/GIF/WebP MIME type strictly from raw binary magic bytes. */
export function SniffRasterMimeFromBytes(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** Encodes raw bytes as a `data:<mimeType>;base64,...` URI safely across browser and Node runtimes. */
export function EncodeBytesToDataUri(bytes: Uint8Array, mimeType: string): string {
  if (bytes.byteLength === 0) {
    return '';
  }
  let base64: string;
  if (typeof btoa === 'function') {
    const chunks: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_BYTES) {
      const slice = bytes.subarray(i, Math.min(i + BASE64_CHUNK_BYTES, bytes.byteLength));
      let part = '';
      for (let j = 0; j < slice.byteLength; j++) {
        part += String.fromCharCode(slice[j]);
      }
      chunks.push(part);
    }
    base64 = btoa(chunks.join(''));
  } else {
    base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return `data:${mimeType};base64,${base64}`;
}

/** Encodes verified PNG bytes as a `data:image/png;base64,...` URI; returns `''` for non-PNG payloads. */
export function EncodePngBytesToDataUri(bytes: Uint8Array): string {
  if (!HasPngSignature(bytes)) {
    return '';
  }
  return EncodeBytesToDataUri(bytes, 'image/png');
}

/** Copies an optional `EmbedAssetsAsDataUri` map/record into a mutable `Map<string, string>`. */
export function CopyEmbedAssetMap(
  source: StandaloneHtmlDeckOptions['EmbedAssetsAsDataUri'] | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!source) {
    return out;
  }
  if (source instanceof Map) {
    for (const [k, v] of source.entries()) {
      out.set(k, v);
    }
    return out;
  }
  for (const [k, v] of Object.entries(source)) {
    out.set(k, v);
  }
  return out;
}

function estimateExistingEmbedMapBytes(embedMap: ReadonlyMap<string, string>): number {
  let total = 0;
  for (const value of embedMap.values()) {
    const commaIdx = value.indexOf(',');
    if (commaIdx === -1 || !value.slice(0, commaIdx).toLowerCase().includes(';base64')) {
      continue;
    }
    const b64Len = value.length - commaIdx - 1;
    if (b64Len > 0) {
      const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
      total += Math.max(0, Math.floor((b64Len * 3) / 4) - padding);
    }
  }
  return total;
}

function collectExternalImageUrlsForDeck(
  deck: SlideDeckSpec,
  includeHidden: boolean,
  alreadyResolved: ReadonlyMap<string, string>,
): { LogoUrl: string | null; SlideUrls: string[] } {
  const engine = GetDefaultSlideDeckEngine();
  const sanitizeExternal = (rawUrl: string | undefined | null): string | null => {
    const sanitized = engine.SanitizeImageUrl(rawUrl);
    if (!sanitized || sanitized.toLowerCase().startsWith('data:') || alreadyResolved.has(sanitized)) {
      return null;
    }
    return sanitized;
  };

  const existingThemeLogo = engine.SanitizeImageUrl(
    deck.Theme?.LogoDataUri,
    MAX_STANDALONE_HTML_DATA_URI_CHARS,
  );
  const hasUsableThemeLogoDataUri = Boolean(
    existingThemeLogo &&
      existingThemeLogo.toLowerCase().startsWith('data:image/') &&
      (!existingThemeLogo.toLowerCase().startsWith('data:image/png;base64,') || HasValidPngDataUri(existingThemeLogo)),
  );
  const logoUrl = !hasUsableThemeLogoDataUri ? sanitizeExternal(deck.Master?.LogoUrl) : null;

  const uniqueSlideUrls = new Set<string>();
  const slides = includeHidden ? deck.Slides : deck.Slides.filter((s) => !s.Hidden);
  for (const slide of slides) {
    for (const region of slide.Regions) {
      if (region.Kind === 'image') {
        const candidate = sanitizeExternal(region.ImageUrl);
        if (candidate && candidate !== logoUrl) {
          uniqueSlideUrls.add(candidate);
        }
      }
    }
  }

  return { LogoUrl: logoUrl, SlideUrls: [...uniqueSlideUrls] };
}

async function readResponseBytesBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value || value.byteLength === 0) {
          continue;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    } catch {
      return null;
    }
    if (total === 0) {
      return null;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    return null;
  }
  return new Uint8Array(buffer);
}

async function fetchRasterImageAsDataUri(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ DataUri: string; ByteLength: number } | null> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchFn(url, controller ? { signal: controller.signal } : undefined);
    if (!response.ok) {
      return null;
    }
    const headerContentLength = response.headers?.get('content-length');
    if (headerContentLength) {
      const parsedLen = Number.parseInt(headerContentLength, 10);
      if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
        return null;
      }
    }

    const rawHeaderMime = (response.headers?.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const normalizedHeaderMime = rawHeaderMime === 'image/jpg' ? 'image/jpeg' : rawHeaderMime;
    if (
      normalizedHeaderMime &&
      normalizedHeaderMime !== 'application/octet-stream' &&
      !ALLOWED_OFFLINE_RASTER_MIMES.has(normalizedHeaderMime)
    ) {
      return null;
    }

    const bytes = await readResponseBytesBounded(response, maxBytes);
    if (!bytes || bytes.byteLength === 0) {
      return null;
    }

    const sniffedMime = SniffRasterMimeFromBytes(bytes);
    if (!sniffedMime) {
      return null;
    }
    if (ALLOWED_OFFLINE_RASTER_MIMES.has(normalizedHeaderMime) && normalizedHeaderMime !== sniffedMime) {
      return null;
    }

    const dataUri = EncodeBytesToDataUri(bytes, sniffedMime);
    const maxDataUriChars = Math.max(
      MAX_STANDALONE_HTML_DATA_URI_CHARS,
      Math.ceil(maxBytes / 3) * 4 + 64,
    );
    const sanitized = GetDefaultSlideDeckEngine().SanitizeImageUrl(dataUri, maxDataUriChars);
    return sanitized ? { DataUri: sanitized, ByteLength: bytes.byteLength } : null;
  } catch {
    return null;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Fetches an external `Master.LogoUrl` when `Theme.LogoDataUri` is not yet populated and embeds
 * it on a cloned deck if the response passes PNG magic-byte verification. Fails soft otherwise.
 */
export async function ResolveDeckWithInlinePngLogo(
  deck: SlideDeckSpec,
  options?: {
    AssetFetchTimeoutMs?: number;
    MaxAssetBytes?: number;
    AssetFetchImpl?: typeof fetch;
  },
): Promise<SlideDeckSpec> {
  if (HasValidPngDataUri(deck.Theme?.LogoDataUri)) {
    return deck;
  }
  const rawLogoUrl = GetDefaultSlideDeckEngine().SanitizeImageUrl(deck.Master?.LogoUrl);
  if (!rawLogoUrl || rawLogoUrl.toLowerCase().startsWith('data:')) {
    return deck;
  }
  const fetchFn =
    options?.AssetFetchImpl ??
    (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchFn) {
    return deck;
  }
  const timeoutMs = resolvePositiveLimit(options?.AssetFetchTimeoutMs, OFFLINE_ASSET_FETCH_TIMEOUT_MS);
  const maxBytes = resolvePositiveLimit(options?.MaxAssetBytes, OFFLINE_ASSET_MAX_BYTES);
  const fetched = await fetchRasterImageAsDataUri(rawLogoUrl, fetchFn, timeoutMs, maxBytes);
  if (!fetched || !fetched.DataUri.toLowerCase().startsWith('data:image/png;base64,')) {
    return deck;
  }
  return {
    ...deck,
    Theme: {
      ...deck.Theme,
      LogoDataUri: fetched.DataUri,
    },
  };
}

/**
 * Fetches unique external raster image URLs referenced by `deck` (`Master.LogoUrl` and
 * `image` region `ImageUrl` values) and converts them into safe inline base64 `data:image/...`
 * URIs. Pre-supplied entries in `ExistingEmbedMap` are preserved without re-fetching, and
 * network/CORS/timeout/disallowed-MIME failures fail soft by omitting that URL.
 */
export async function ResolveOfflineAssetsAsDataUris(
  deck: SlideDeckSpec,
  options?: ResolveOfflineAssetsOptions,
): Promise<Map<string, string>> {
  const resolved = CopyEmbedAssetMap(options?.ExistingEmbedMap);
  const { LogoUrl: logoUrl, SlideUrls: slideUrls } = collectExternalImageUrlsForDeck(
    deck,
    Boolean(options?.IncludeHiddenSlides),
    resolved,
  );
  if (!logoUrl && slideUrls.length === 0) {
    return resolved;
  }

  const fetchFn =
    options?.FetchImpl ??
    (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchFn) {
    return resolved;
  }

  const timeoutMs = resolvePositiveLimit(options?.TimeoutMs, OFFLINE_ASSET_FETCH_TIMEOUT_MS);
  const maxBytes = resolvePositiveLimit(options?.MaxBytesPerAsset, OFFLINE_ASSET_MAX_BYTES);
  const maxConcurrency = Math.max(
    1,
    Math.floor(resolvePositiveLimit(options?.MaxConcurrency, OFFLINE_ASSET_MAX_CONCURRENCY)),
  );
  const maxTotalBytes = resolvePositiveLimit(options?.MaxTotalBytes, OFFLINE_ASSET_TOTAL_MAX_BYTES);

  let committedBytes = estimateExistingEmbedMapBytes(resolved);

  if (logoUrl && committedBytes < maxTotalBytes) {
    const logoBudget = Math.min(maxBytes, maxTotalBytes - committedBytes);
    const logoFetched = await fetchRasterImageAsDataUri(logoUrl, fetchFn, timeoutMs, logoBudget);
    if (logoFetched && committedBytes + logoFetched.ByteLength <= maxTotalBytes) {
      committedBytes += logoFetched.ByteLength;
      resolved.set(logoUrl, logoFetched.DataUri);
    }
  }

  let nextIdx = 0;
  let reservedBytes = 0;
  const inFlight = new Set<Promise<void>>();
  while (nextIdx < slideUrls.length || inFlight.size > 0) {
    while (nextIdx < slideUrls.length && inFlight.size < maxConcurrency) {
      const remaining = maxTotalBytes - committedBytes - reservedBytes;
      if (remaining <= 0) {
        break;
      }
      const url = slideUrls[nextIdx++];
      const slotBudget = Math.min(maxBytes, remaining);
      reservedBytes += slotBudget;
      const task = fetchRasterImageAsDataUri(url, fetchFn, timeoutMs, slotBudget)
        .then((fetched) => {
          if (fetched && committedBytes + fetched.ByteLength <= maxTotalBytes) {
            committedBytes += fetched.ByteLength;
            resolved.set(url, fetched.DataUri);
          }
        })
        .finally(() => {
          reservedBytes -= slotBudget;
          inFlight.delete(task);
        });
      inFlight.add(task);
    }
    if (inFlight.size === 0) {
      break;
    }
    await Promise.race(inFlight);
  }
  return resolved;
}

/**
 * Parses a `.pptx` PKZIP byte buffer into raw `filePath -> Uint8Array` binary entries.
 */
export function InspectPptxArchiveBinaryEntries(pptxBytes: Uint8Array): Map<string, Uint8Array> {
  return GetDefaultSpreadsheetEngine().ExtractZipArchive(pptxBytes);
}

/**
 * Parses a `.pptx` PKZIP byte buffer into a map of `filePath -> utf8XmlString`.
 */
export function InspectPptxArchiveEntries(pptxBytes: Uint8Array): Map<string, string> {
  const binEntries = InspectPptxArchiveBinaryEntries(pptxBytes);
  const entries = new Map<string, string>();
  const decoder = new TextDecoder('utf-8');
  binEntries.forEach((dataBytes, fileName) => {
    entries.set(fileName, decoder.decode(dataBytes));
  });
  return entries;
}

/**
 * Augments an engine-generated `.pptx` archive with raster PNG `<p:pic>` parts for
 * inline Whiteboards/diagrams, explicit `RasterizedImagesByBlockId`, or inline base64 PNGs.
 */
export function AugmentPptxWithRasterMedia(
  engineBytes: Uint8Array,
  slides: ReadonlyArray<SlideSpec>,
  frozenDeck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckRasterMediaAugmentOptions,
): Uint8Array {
  const deckEngine = GetDefaultSlideDeckEngine();
  const mediaPlacements: Array<{
    slideNum: number;
    name: string;
    bytes: Uint8Array;
    x: number;
    y: number;
    w: number;
    h: number;
  }> = [];

  const marginX = 609600;
  const slideW = frozenDeck.AspectRatio === '4:3' ? 9144000 : 12192000;
  const contentW = slideW - marginX * 2;

  slides.forEach((slide, slideIdx) => {
    const slideNum = slideIdx + 1;
    const regionCount = Math.max(slide.Regions.length, 1);
    const regionWidth = Math.floor(contentW / regionCount);

    slide.Regions.forEach((region, rIdx) => {
      const x = marginX + rIdx * regionWidth;
      const y = 1752600;
      const w = Math.max(regionWidth - 152400, 457200);
      const h = 4419600;

      const block = deckEngine.ExtractRegionBlockSpec(region);
      if (block) {
        const explicitBytes = options?.RasterizedImagesByBlockId?.get(block.BlockID);
        if (explicitBytes && explicitBytes.byteLength > 0) {
          mediaPlacements.push({
            slideNum,
            name: block.Title || region.Label,
            bytes: explicitBytes,
            x,
            y,
            w,
            h,
          });
          return;
        }
        const isChartBlock =
          block.DisplayMode === 'chart' ||
          Boolean(block.ChartType) ||
          Boolean(block.SheetChartID);
        if (!isChartBlock && options?.RasterizeVisualBlock) {
          const liveResult = blockResultsByBlockId.get(block.BlockID);
          const pngBytes = options.RasterizeVisualBlock(
            block,
            {
              Primary: frozenDeck.Theme?.PrimaryColor,
              Accent: frozenDeck.Theme?.AccentColor,
            },
            liveResult,
          );
          if (pngBytes && pngBytes.byteLength > 0) {
            mediaPlacements.push({
              slideNum,
              name: block.Title || region.Label,
              bytes: pngBytes,
              x,
              y,
              w,
              h,
            });
          }
        }
        return;
      }

      if (region.Kind === 'image' && region.ImageUrl) {
        const pngMatch = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(region.ImageUrl.trim());
        if (pngMatch) {
          const rawStr =
            typeof atob === 'function'
              ? atob(pngMatch[1])
              : Buffer.from(pngMatch[1], 'base64').toString('binary');
          const pngBytes = new Uint8Array(rawStr.length);
          for (let i = 0; i < rawStr.length; i++) {
            pngBytes[i] = rawStr.charCodeAt(i);
          }
          mediaPlacements.push({
            slideNum,
            name: region.ImageAlt || region.Label,
            bytes: pngBytes,
            x,
            y,
            w,
            h,
          });
        }
      }
    });
  });

  if (mediaPlacements.length === 0) {
    return engineBytes;
  }

  const binEntries = InspectPptxArchiveBinaryEntries(engineBytes);
  const mutableEntries = new Map<string, string | Uint8Array>();
  const decoder = new TextDecoder('utf-8');
  binEntries.forEach((value, key) => {
    mutableEntries.set(key, value);
  });

  let nextImageIndex = 1;
  let nextShapeId = 500;
  const picXmlBySlide = new Map<number, string[]>();
  const relXmlBySlide = new Map<number, string[]>();

  for (const item of mediaPlacements) {
    const mediaFileName = `image${nextImageIndex++}.png`;
    const relId = `rIdImg${item.slideNum}_${nextImageIndex - 1}`;
    mutableEntries.set(`ppt/media/${mediaFileName}`, item.bytes);

    const pics = picXmlBySlide.get(item.slideNum) ?? [];
    pics.push(BuildSlidePictureXml(nextShapeId++, item.name, relId, item.x, item.y, item.w, item.h));
    picXmlBySlide.set(item.slideNum, pics);

    const rels = relXmlBySlide.get(item.slideNum) ?? [];
    rels.push(
      `  <Relationship Id="${EscapeSlideXml(relId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${EscapeSlideXml(mediaFileName)}"/>`,
    );
    relXmlBySlide.set(item.slideNum, rels);
  }

  picXmlBySlide.forEach((pics, slideNum) => {
    const slidePath = `ppt/slides/slide${slideNum}.xml`;
    const rawSlide = mutableEntries.get(slidePath);
    if (rawSlide instanceof Uint8Array) {
      const slideXml = decoder
        .decode(rawSlide)
        .replace('</p:spTree>', () => `${pics.join('\n')}\n    </p:spTree>`);
      mutableEntries.set(slidePath, slideXml);
    }

    const relsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    const relLines = relXmlBySlide.get(slideNum) ?? [];
    const rawRels = mutableEntries.get(relsPath);
    if (rawRels instanceof Uint8Array) {
      const relsXml = decoder
        .decode(rawRels)
        .replace('</Relationships>', () => `${relLines.join('\n')}\n</Relationships>`);
      mutableEntries.set(relsPath, relsXml);
    }
  });

  const rawContentTypes = mutableEntries.get('[Content_Types].xml');
  if (rawContentTypes instanceof Uint8Array) {
    const ctXml = decoder.decode(rawContentTypes);
    if (!ctXml.includes('Extension="png"')) {
      mutableEntries.set(
        '[Content_Types].xml',
        ctXml.replace(
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n  <Default Extension="png" ContentType="image/png"/>',
        ),
      );
    }
  }

  const encoder = new TextEncoder();
  const archiveEntries: Array<{ Name: string; Data: Uint8Array }> = [];
  mutableEntries.forEach((value, name) => {
    archiveEntries.push({
      Name: name,
      Data: value instanceof Uint8Array ? value : encoder.encode(value),
    });
  });
  return GetDefaultSpreadsheetEngine().BuildZipArchive(archiveEntries);
}

/** Parses a Markdown pipe table inside a slide region into structured headers and rows. */
export function ParseMarkdownPipeTable(markdown: string): { Headers: string[]; Rows: string[][] } | null {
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
  const rows = rawLines.slice(startIdx).map(splitRow);
  return { Headers: headers, Rows: rows };
}

function sanitizeStyleDeclarationValue(value: string): string {
  return GetDefaultSlideDeckEngine()
    .SanitizeCssValue(value, '')
    .replace(/<\/style/gi, '')
    .replace(/[<>;{}]/g, '');
}

function renderPrintableRegionHtml(
  region: SlideRegionSpec,
  originallyLiveBlockIds: ReadonlySet<string>,
  hooks?: SlideDeckPrintableRenderHooks,
): string {
  const engine = GetDefaultSlideDeckEngine();
  const block = engine.ExtractRegionBlockSpec(region);
  if (block) {
    if (block.FrozenSnapshot) {
      let cols = block.FrozenSnapshot.Columns;
      let rows = block.FrozenSnapshot.Rows;
      if (hooks?.ProjectFrozenSnapshotForViewer && !originallyLiveBlockIds.has(block.BlockID)) {
        const projection = hooks.ProjectFrozenSnapshotForViewer(block);
        if (!projection.Allowed) {
          return `<div class="print-region-card">
              <h4>${escapeHtmlPure(block.Title || region.Label)} (${escapeHtmlPure(block.Kind)})</h4>
              <p>Frozen snapshot restricted under viewer field-level security.</p>
            </div>`;
        }
        cols = projection.Columns;
        rows = projection.Rows;
      }
      if (cols.length > 0) {
        const ths = cols.map((c) => `<th>${escapeHtmlPure(c.DisplayName || c.Name)}</th>`).join('');
        const trs = rows
          .map((row) => {
            const tds = cols.map((c) => `<td>${escapeHtmlPure(String(row[c.Name] ?? ''))}</td>`).join('');
            return `<tr>${tds}</tr>`;
          })
          .join('');
        const chartNote =
          block.DisplayMode === 'chart' || Boolean(block.SheetChartID)
            ? ` · ${escapeHtmlPure(block.ChartType || 'bar')} chart`
            : '';
        return `<div class="print-region-card">
          <h4>${escapeHtmlPure(block.Title || region.Label)} (Frozen Snapshot${chartNote})</h4>
          <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
        </div>`;
      }
    }
    return `<div class="print-region-card">
        <h4>${escapeHtmlPure(block.Title || region.Label)} (${escapeHtmlPure(block.Kind)})</h4>
        <p>Artifact / Block ID: ${escapeHtmlPure(block.ArtifactID || block.BlockID)}</p>
      </div>`;
  }

  if (region.Kind === 'big-number') {
    return `<div class="print-region-card">
        <div class="print-big-number">${escapeHtmlPure(region.BigNumberValue || '')}</div>
        <div><strong>${escapeHtmlPure(region.BigNumberLabel || '')}</strong></div>
        ${region.BigNumberDelta ? `<div>${escapeHtmlPure(region.BigNumberDelta)}</div>` : ''}
      </div>`;
  }

  if (region.Kind === 'quote') {
    return `<div class="print-region-card">
        <blockquote>${escapeHtmlPure(region.MarkdownContent)}</blockquote>
        ${region.QuoteAttribution ? `<cite>— ${escapeHtmlPure(region.QuoteAttribution)}</cite>` : ''}
      </div>`;
  }

  if (region.Kind === 'image') {
    const safeSrc = engine.SanitizeImageUrl(region.ImageUrl ?? '');
    if (safeSrc) {
      return `<div class="print-region-card">
          <img src="${escapeHtmlPure(safeSrc)}" alt="${escapeHtmlPure(region.ImageAlt || region.Label)}" />
        </div>`;
    }
    return `<div class="print-region-card"><p>${escapeHtmlPure(region.ImageAlt || region.Label)}</p></div>`;
  }

  if (region.Kind === 'table') {
    const parsedTable = ParseMarkdownPipeTable(region.MarkdownContent);
    if (parsedTable) {
      const ths = parsedTable.Headers.map((h) => `<th>${escapeHtmlPure(h)}</th>`).join('');
      const trs = parsedTable.Rows.map(
        (row) => `<tr>${row.map((cell) => `<td>${escapeHtmlPure(cell)}</td>`).join('')}</tr>`,
      ).join('');
      return `<div class="print-region-card"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
    }
  }

  const lines = (region.MarkdownContent || '')
    .split('\n')
    .map((l) => `<p>${escapeHtmlPure(l)}</p>`)
    .join('');
  return `<div class="print-region-card">${lines}</div>`;
}

/**
 * Builds the sanitized title, print stylesheet CSS, and slide sections HTML for a frozen deck.
 */
export function BuildPrintableSlideDeckParts(
  frozenDeck: SlideDeckSpec,
  includeSpeakerNotes: boolean,
  originallyLiveBlockIds: ReadonlySet<string> = new Set(),
  hooks?: SlideDeckPrintableRenderHooks,
): SlideDeckPrintableParts {
  const engine = GetDefaultSlideDeckEngine();
  const rawTheme = frozenDeck.Theme;
  const theme = {
    PrimaryColor: engine.SanitizeCssValue(rawTheme?.PrimaryColor, '#4f46e5'),
    AccentColor: engine.SanitizeCssValue(rawTheme?.AccentColor, '#0ea5e9'),
    BackgroundColor: engine.SanitizeCssValue(rawTheme?.BackgroundColor, '#ffffff'),
    SurfaceColor: engine.SanitizeCssValue(rawTheme?.SurfaceColor, '#f8fafc'),
    TextColor: engine.SanitizeCssValue(rawTheme?.TextColor, '#0f172a'),
    MutedTextColor: engine.SanitizeCssValue(rawTheme?.MutedTextColor, '#475569'),
    HeadingFont: engine.SanitizeCssValue(rawTheme?.HeadingFont, 'Inter, system-ui, sans-serif'),
    BodyFont: engine.SanitizeCssValue(rawTheme?.BodyFont, 'Inter, system-ui, sans-serif'),
  };
  const visibleSlides = frozenDeck.Slides.filter((s) => !s.Hidden);
  const total = visibleSlides.length;
  const isFourByThree = frozenDeck.AspectRatio === '4:3';

  const slideSections = visibleSlides.map((slide, idx) => {
    const regionsHtml = slide.Regions.map((r) =>
      renderPrintableRegionHtml(r, originallyLiveBlockIds, hooks),
    ).join('\n');
    const notesHtml =
      includeSpeakerNotes && slide.SpeakerNotes
        ? `<div class="print-speaker-notes"><strong>Speaker Notes:</strong> ${escapeHtmlPure(slide.SpeakerNotes)}</div>`
        : '';
    return `<section class="print-slide-page" data-slide-id="${escapeHtmlPure(slide.SlideID)}">
  <div class="print-slide-canvas">
    <header class="print-slide-master-header">
      <span>${escapeHtmlPure(frozenDeck.Master.HeaderText || frozenDeck.Title)}</span>
      <span>${escapeHtmlPure(frozenDeck.Master.OrganizationName || '')}</span>
    </header>
    <div class="print-slide-heading">
      <h1>${escapeHtmlPure(slide.Title)}</h1>
      ${slide.Subtitle ? `<p class="print-slide-subtitle">${escapeHtmlPure(slide.Subtitle)}</p>` : ''}
    </div>
    <div class="print-slide-regions layout-${escapeHtmlPure(slide.Layout.toLowerCase())}">
      ${regionsHtml}
    </div>
    <footer class="print-slide-master-footer">
      <span>${escapeHtmlPure(frozenDeck.Master.FooterText || '')}</span>
      ${frozenDeck.Master.ShowSlideNumbers ? `<span>${idx + 1} / ${total}</span>` : ''}
    </footer>
  </div>
  ${notesHtml}
</section>`;
  });

  const css = `    @page { size: ${isFourByThree ? '10in 7.5in' : '16in 9in'}; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ${sanitizeStyleDeclarationValue(theme.BodyFont || 'Inter, system-ui, sans-serif')};
      background: ${sanitizeStyleDeclarationValue(theme.BackgroundColor)};
      color: ${sanitizeStyleDeclarationValue(theme.TextColor)};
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
      border: 2px solid ${sanitizeStyleDeclarationValue(theme.PrimaryColor)};
      border-radius: 12px;
      padding: 28px 36px;
      background: ${sanitizeStyleDeclarationValue(theme.BackgroundColor)};
    }
    .print-slide-master-header, .print-slide-master-footer {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: ${sanitizeStyleDeclarationValue(theme.MutedTextColor)};
    }
    .print-slide-heading h1 {
      margin: 12px 0 4px;
      font-size: 32px;
      color: ${sanitizeStyleDeclarationValue(theme.PrimaryColor)};
      font-family: ${sanitizeStyleDeclarationValue(theme.HeadingFont || 'Inter, system-ui, sans-serif')};
    }
    .print-slide-subtitle {
      margin: 0 0 16px;
      font-size: 18px;
      color: ${sanitizeStyleDeclarationValue(theme.MutedTextColor)};
    }
    .print-slide-regions {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 20px;
      align-items: start;
    }
    .print-region-card {
      background: ${sanitizeStyleDeclarationValue(theme.SurfaceColor)};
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
      color: ${sanitizeStyleDeclarationValue(theme.AccentColor)};
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
      font-size: 13px;
    }
    th, td {
      border: 1px solid ${sanitizeStyleDeclarationValue(theme.MutedTextColor)};
      padding: 6px 10px;
      text-align: left;
    }
    .print-speaker-notes {
      margin-top: 12px;
      padding: 10px 14px;
      font-size: 13px;
      background: ${sanitizeStyleDeclarationValue(theme.SurfaceColor)};
      border-left: 4px solid ${sanitizeStyleDeclarationValue(theme.AccentColor)};
    }`;

  return {
    Title: frozenDeck.Title,
    Css: css,
    BodyHtml: slideSections.join('\n'),
  };
}

/**
 * Wraps printable slide-deck parts in a complete HTML5 document for `.pdf` export.
 */
export function BuildPrintableSlideDeckHtml(
  frozenDeck: SlideDeckSpec,
  includeSpeakerNotes = true,
  originallyLiveBlockIds: ReadonlySet<string> = new Set(),
  hooks?: SlideDeckPrintableRenderHooks,
): string {
  const parts = BuildPrintableSlideDeckParts(
    frozenDeck,
    includeSpeakerNotes,
    originallyLiveBlockIds,
    hooks,
  );
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtmlPure(parts.Title)}</title>
  <style>
${parts.Css}
  </style>
</head>
<body>
${parts.BodyHtml}
</body>
</html>`;
}
