import { IsSupportedPptxImageDataUri } from '../slides/slide-deck-pptx-engine.js';
import { IndexSlideBlockOccurrences, SlideBlockOccurrenceKey, SlideBlockResult } from '../slides/slide-block-occurrences.js';
import { ParseSlideRegionMarkdown } from '../slides/slide-markdown.js';
import { ExpandSlidesForOverflowSafeOutput } from '../slides/slide-overflow.js';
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
import { BuildSlideRenderPlan, BuildSlideSceneStyles, RenderSlideSceneHtml } from '../slides/slide-scene-renderer.js';
import { ComputeSlideGeometry, GetSlideLogicalPage, LogicalPxToEmu } from '../slides/slide-geometry.js';
import { ResolveSlideTokens } from '../slides/slide-visual-tokens.js';
import { GetDefaultSpreadsheetEngine } from '../sheets/spreadsheet-engine.js';
import {
  GetDefaultSlideDeckEngine,
  VerifyAndProjectFrozenBlockForExport,
  type FrozenBlockExportVerificationOptions,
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
  ApproveAssetUrl?: (url: string) => boolean;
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
export interface SlideDeckRasterMediaAugmentOptions extends FrozenBlockExportVerificationOptions {
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  RasterizeVisualBlock?: (
    block: DocumentBlockSpec,
    themeColors: { Primary?: string; Accent?: string },
    liveResult?: DocumentBlockExecutionResult,
  ) => Uint8Array | null;
}

/** Optional host hook for viewer-scoped FLS projection of frozen snapshots in printable HTML. */
export interface SlideDeckPrintableRenderHooks extends FrozenBlockExportVerificationOptions {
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
  for (const url of [deck.Theme.LogoVariants?.ForLightSurface, deck.Theme.LogoVariants?.ForDarkSurface]) {
    const candidate = sanitizeExternal(url);
    if (candidate && candidate !== logoUrl) uniqueSlideUrls.add(candidate);
  }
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

export interface SlideDeckAssetOptions {
  AssetFetchTimeoutMs?: number;
  MaxAssetBytes?: number;
  AssetFetchImpl?: typeof fetch;
  IncludeHiddenSlides?: boolean;
  OnWarning?: (warning: string) => void;
  /** Hosts can limit external requests to approved media origins. */
  ApproveAssetUrl?: (url: string) => boolean;
}

/**
 * Synchronous export can only embed inline media. Report omissions without disclosing asset URLs.
 */
export function UnresolvedPptxAssetWarnings(deck: SlideDeckSpec, options?: SlideDeckAssetOptions): string[] {
  const warnings: string[] = [];
  const check = (asset: string | undefined, label: string) => {
    if (!asset || IsSupportedPptxImageDataUri(asset)) return;
    const warning = `Could not embed ${label}. Use asynchronous export for approved remote images.`;
    warnings.push(warning);
    options?.OnWarning?.(warning);
  };
  check(deck.Theme.LogoDataUri || deck.Master.LogoUrl, 'master logo');
  check(deck.Theme.LogoVariants?.ForLightSurface, 'light-surface logo');
  check(deck.Theme.LogoVariants?.ForDarkSurface, 'dark-surface logo');
  for (const slide of deck.Slides) {
    if (!options?.IncludeHiddenSlides && slide.Hidden) continue;
    for (const region of slide.Regions) {
      if (region.Kind === 'image') check(region.ImageUrl, `image on slide ${slide.SlideNumber} (${region.RegionID})`);
    }
  }
  return warnings;
}

/** Resolve every distinct asset once using the same bounded, MIME-checked fetches as offline HTML. */
export async function ResolveDeckAssetsForPptx(deck: SlideDeckSpec, options: SlideDeckAssetOptions = {}) {
  const warnings: string[] = [];
  const includeHidden = !!options.IncludeHiddenSlides;
  const assets = await ResolveOfflineAssetsAsDataUris(deck, {
    IncludeHiddenSlides: includeHidden, TimeoutMs: options.AssetFetchTimeoutMs,
    MaxBytesPerAsset: options.MaxAssetBytes, FetchImpl: options.AssetFetchImpl,
    ApproveAssetUrl: options.ApproveAssetUrl
  });
  const resolve = (raw: string | undefined, label: string) => {
    if (!raw) return undefined;
    const source = assets.get(raw.trim()) ?? raw;
    if (IsSupportedPptxImageDataUri(source)) return source;
    const warning = `Could not embed ${label}. Check access and provide a PNG, JPEG or GIF image.`;
    warnings.push(warning);
    options.OnWarning?.(warning);
    return undefined;
  };
  const theme = { ...deck.Theme };
  if (theme.LogoVariants) theme.LogoVariants = {
    ForLightSurface: resolve(theme.LogoVariants.ForLightSurface, 'light-surface logo'),
    ForDarkSurface: resolve(theme.LogoVariants.ForDarkSurface, 'dark-surface logo')
  };
  if (!IsSupportedPptxImageDataUri(theme.LogoDataUri)) {
    theme.LogoDataUri = resolve(deck.Master.LogoUrl ?? theme.LogoDataUri, 'master logo');
  }
  const slides = deck.Slides.map(slide => !includeHidden && slide.Hidden ? slide : {
    ...slide, Regions: slide.Regions.map(region => region.Kind !== 'image' ? region : {
      ...region, ImageUrl: resolve(region.ImageUrl, `image on slide ${slide.SlideNumber} (${region.RegionID})`)
    })
  });
  return { Deck: { ...deck, Theme: theme, Slides: slides }, Warnings: warnings };
}

/** Compatibility entry point for existing async PPTX callers. */
export async function ResolveDeckWithInlinePngLogo(deck: SlideDeckSpec, options?: SlideDeckAssetOptions): Promise<SlideDeckSpec> {
  return (await ResolveDeckAssetsForPptx(deck, options)).Deck;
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

  if (logoUrl && options?.ApproveAssetUrl?.(logoUrl) !== false && committedBytes < maxTotalBytes) {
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
      if (options?.ApproveAssetUrl?.(url) === false) continue;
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

/** Only replace approved visual slots. A pre-rendered bitmap cannot have denied fields removed. */
function rasterForRegion(
  region: SlideRegionSpec,
  slide: SlideSpec,
  results: ReadonlyMap<string, DocumentBlockExecutionResult>,
  counts: ReadonlyMap<string, number>, blockIndex: number,
  theme: { Primary: string; Accent: string },
  options?: SlideDeckRasterMediaAugmentOptions,
): Uint8Array | undefined {
  const blocks = ParseSlideRegionMarkdown(region).flatMap(node => node.Type === 'mj-block' && node.BlockSpec ? [node.BlockSpec] : []);
  const block = blocks[blockIndex];
  if (!block) {
    if (region.Kind !== 'image' || !HasValidPngDataUri(region.ImageUrl)) return undefined;
    const data = region.ImageUrl!.trim().split(',')[1];
    return typeof atob === 'function'
      ? Uint8Array.from(atob(data), char => char.charCodeAt(0))
      : Buffer.from(data, 'base64');
  }

  const check = VerifyAndProjectFrozenBlockForExport(slide, region, block, options);
  if (check.HasSnapshot && (!check.Verified || !check.FlsAllowed || check.FlsScrubbedColumns)) return undefined;
  if (!check.Snapshot && (block.Mode === 'Frozen' || options?.HostArtifactID || options?.VerifiedSnapshotKeys ||
      options?.VerifiedBlockIds || options?.DeniedBlockIds)) return undefined;
  const key = SlideBlockOccurrenceKey(slide, region, block);
  const images = options?.RasterizedImagesByBlockId;
  const explicit = counts.get(key) === 1
    ? images?.get(key) ?? (counts.get(block.BlockID) === 1 ? images?.get(block.BlockID) : undefined)
    : undefined;
  if (explicit && HasPngSignature(explicit)) return explicit;
  if (!options?.RasterizeVisualBlock || block.DisplayMode === 'chart' || block.ChartType || block.SheetChartID) return undefined;
  const projected = check.Snapshot ? { ...block, FrozenSnapshot: check.Snapshot } : block;
  const bytes = options.RasterizeVisualBlock(projected, theme, check.Snapshot ? undefined : SlideBlockResult(results, counts, slide, region, block));
  return bytes && HasPngSignature(bytes) ? bytes : undefined;
}

/**
 * Augment a generated deck in place in its logical shape tree, preserving z-order,
 * shape IDs and native images. A second pass never duplicates an existing picture.
 */
export function AugmentPptxWithRasterMedia(
  engineBytes: Uint8Array,
  slides: ReadonlyArray<SlideSpec>,
  frozenDeck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: SlideDeckRasterMediaAugmentOptions,
): Uint8Array {
  if (!options?.RasterizeVisualBlock && !options?.RasterizedImagesByBlockId?.size &&
      !slides.some(slide => slide.Regions.some(region => region.Kind === 'image'))) return engineBytes;
  const entries = InspectPptxArchiveBinaryEntries(engineBytes);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let imageIndex = 0;
  const counts = IndexSlideBlockOccurrences(frozenDeck);

  slides.forEach((slide, index) => {
    const slidePath = `ppt/slides/slide${index + 1}.xml`;
    const relsPath = `ppt/slides/_rels/slide${index + 1}.xml.rels`;
    const slideXml = decoder.decode(entries.get(slidePath));
    const rels = decoder.decode(entries.get(relsPath));
    if (!slideXml || !rels) return;
    const tokens = ResolveSlideTokens(slide, frozenDeck.Theme, frozenDeck.Master, { StrictOffline: true });
    const geometry = ComputeSlideGeometry(slide, frozenDeck.AspectRatio, { Motif: tokens.Motif });
    const links: string[] = [];
    // Match only deterministic slot names emitted by the native writer, never arbitrary shape text.
    const updated = slideXml.replace(/<p:(sp|graphicFrame)>[\s\S]*?<\/p:\1>/g, shape => {
      const match = /<p:cNvPr id="(\d+)" name="(?:MJBlock|MJImage|InlineBlock)-(\d+)(?:-(\d+))?"\/>/.exec(shape);
      if (!match) return shape;
      const slot = Number(match[2]);
      const region = slide.Regions[slot];
      if (!region) return shape;
      const bytes = rasterForRegion(region, slide, blockResultsByBlockId, counts, Number(match[3] ?? 0),
        { Primary: tokens.Primary, Accent: tokens.Accent }, options);
      if (!bytes) return shape;
      do { imageIndex++; } while (entries.has(`ppt/media/image${imageIndex}.png`));
      const file = `image${imageIndex}.png`;
      const relId = `rIdImg${index + 1}_${imageIndex}`;
      entries.set(`ppt/media/${file}`, bytes);
      links.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${file}"/>`);
      const rect = geometry.Regions[slot].ContentBounds;
      const transform = /<a:off x="(\d+)" y="(\d+)"\s*\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\s*\/>/.exec(shape);
      const [x, y, w, h] = transform ? transform.slice(1).map(Number)
        : [rect.X, rect.Y, rect.Width, rect.Height].map(LogicalPxToEmu);
      return BuildSlidePictureXml(Number(match[1]), region.ImageAlt || region.BlockSpec?.Title || region.Label, relId,
        x, y, w, h);
    });
    if (links.length) {
      entries.set(slidePath, encoder.encode(updated));
      entries.set(relsPath, encoder.encode(rels.replace('</Relationships>', () => links.join('') + '</Relationships>')));
    }
  });
  if (!imageIndex) return engineBytes;
  const types = decoder.decode(entries.get('[Content_Types].xml'));
  if (!types.includes('Extension="png"')) {
    entries.set('[Content_Types].xml', encoder.encode(types.replace('</Types>',
      '<Default Extension="png" ContentType="image/png"/></Types>')));
  }
  return GetDefaultSpreadsheetEngine().BuildZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data })));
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

/** Compose one physical page per visible slide. Handouts reserve a separate area below the artwork. */
export function BuildPrintableSlideDeckParts(
  frozenDeck: SlideDeckSpec,
  includeSpeakerNotes = false,
  originallyLiveBlockIds: ReadonlySet<string> = new Set(),
  hooks?: SlideDeckPrintableRenderHooks,
): SlideDeckPrintableParts {
  frozenDeck = ExpandSlidesForOverflowSafeOutput(frozenDeck, hooks);
  const { Width: width, Height: height } = GetSlideLogicalPage(frozenDeck.AspectRatio);
  const size = frozenDeck.AspectRatio === '4:3' ? '720pt 540pt' : '960pt 540pt';
  const sections = frozenDeck.Slides.filter(slide => !slide.Hidden).map(slide => {
    const plan = BuildSlideRenderPlan(slide, frozenDeck, {
      ...hooks, Mode: 'print',
      PreProjectedBlockIds: hooks?.PreProjectedBlockIds ?? originallyLiveBlockIds
    });
    const notes = includeSpeakerNotes && slide.SpeakerNotes
      ? `<aside class="print-speaker-notes"><strong>Speaker Notes</strong>\n${escapeHtmlPure(slide.SpeakerNotes)}</aside>` : '';
    return `<section class="print-slide-page" data-slide-id="${escapeHtmlPure(slide.SlideID)}">` +
      `<div class="print-slide-canvas">${RenderSlideSceneHtml(plan)}</div>${notes}</section>`;
  });
  const scale = includeSpeakerNotes ? 0.65 : 1;
  const css = `${BuildSlideSceneStyles({ Mode: 'print' })}
    @page { size: ${size}; margin: 0; }
    html, body { margin: 0; padding: 0; }
    .print-slide-page { width: ${width}px; break-after: page; }
    .print-slide-page:last-child { break-after: auto; }
    .print-slide-canvas { width: ${width*scale}px; height: ${height*scale}px; margin: 0 auto; overflow: hidden; }
    .print-slide-canvas .mj-slide-scene { transform: scale(${scale}); }
    ${includeSpeakerNotes ? '.print-speaker-notes { margin: 24px 64px; padding-top: 16px; border-top: 1px solid; white-space: pre-wrap; overflow-wrap: anywhere; font: 18px/1.4 system-ui; }' : ''}`;
  return { Title: frozenDeck.Title, Css: css, BodyHtml: sections.join('\n') };
}

/**
 * Wraps printable slide-deck parts in a complete HTML5 document for `.pdf` export.
 */
export function BuildPrintableSlideDeckHtml(
  frozenDeck: SlideDeckSpec,
  includeSpeakerNotes = false,
  originallyLiveBlockIds: ReadonlySet<string> = new Set(),
  hooks?: SlideDeckPrintableRenderHooks,
): string {
  const parts = BuildPrintableSlideDeckParts(
    frozenDeck,
    includeSpeakerNotes,
    originallyLiveBlockIds,
    hooks,
  );
  return AssemblePrintableSlideDeckHtml(parts);
}

/** Reuse the exact page fragments sent to the print sandbox. */
export function AssemblePrintableSlideDeckHtml(parts: SlideDeckPrintableParts): string {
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
