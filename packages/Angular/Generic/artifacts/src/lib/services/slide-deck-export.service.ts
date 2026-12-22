import { Injectable, Optional } from '@angular/core';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
  DocumentLiveBlockEngine,
  HasPngSignature,
  HasValidPngDataUri,
  MAX_STANDALONE_HTML_DATA_URI_CHARS,
  SlideDeckEngine,
  SpreadsheetEngine,
  VerifyAndProjectFrozenBlockForExport,
  type SlideDeckSpec,
  type SlideSpec,
  type SlideRegionSpec,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type StandaloneHtmlDeckOptions,
} from '@memberjunction/core-entities';
import { EscapeHtml } from '../components/previews/office-preview.logic';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from '@memberjunction/export-engine';
import { PrintHtmlInSandboxedIframe } from '../utils/html-sandbox.util';
import { DocumentCollaborationService } from './document-collaboration.service';

/** Optional configuration passed to {@link SlideDeckExportService.ExportToPptxPackage}. */
export interface PptxExportOptions {
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for Charts/Whiteboards (`§ 3.4`). */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** When `true`, includes slides marked `Hidden: true` with OpenXML `show="0"`; defaults to `false` (skips hidden slides). */
  IncludeHiddenSlides?: boolean;
  /**
   * Optional set of already-authenticated block/region IDs (`BlockID`, `RegionID`, or
   * `${SlideID}:${RegionID}`) passed through to {@link SlideDeckEngine.ExportDeckToPptxBytes}.
   */
  VerifiedBlockIds?: ReadonlySet<string>;
  /**
   * Optional set of exact host-bound canonical snapshot keys (`BuildFrozenSnapshotCacheKey`)
   * authenticated on the server.
   */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** Host artifact ID bound to this deck export (required for verifying frozen execution results). */
  HostArtifactID?: string | null;
  /** Optional collaboration service instance for host-bound frozen snapshot verification checks. */
  CollaborationService?: DocumentCollaborationService | null;
  /** Viewer user context for viewer-scoped FLS projection of entity-backed frozen snapshots. */
  ContextUser?: UserInfo | null;
  /** Optional metadata provider used for viewer-scoped FLS projection. */
  Provider?: IMetadataProvider | null;
  /** Per-asset fetch timeout in milliseconds for async PPTX brand logo inlining. */
  AssetFetchTimeoutMs?: number;
  /** Maximum byte size per fetched PNG brand logo for async PPTX export. */
  MaxAssetBytes?: number;
  /** Optional `fetch` implementation override for deterministic unit testing. */
  AssetFetchImpl?: typeof fetch;
}

/** Optional configuration passed to printable HTML / PDF export methods. */
export interface PrintableDeckExportOptions {
  /** Viewer user context for viewer-scoped FLS projection of entity-backed frozen snapshots. */
  ContextUser?: UserInfo | null;
  /** Optional metadata provider used for viewer-scoped FLS projection. */
  Provider?: IMetadataProvider | null;
  /** Optional set of pre-verified frozen block/region IDs. */
  VerifiedBlockIds?: ReadonlySet<string>;
}

interface SlideMediaImageRef {
  RelId: string;
  MediaFileName: string;
  Bytes: Uint8Array;
}

/**
 * Result of generating an OpenXML `.pptx` presentation archive (`§ 5.3`, `Accept #2`, `Accept #5`).
 */
export interface PptxExportPackage {
  /** Raw PKZIP `.pptx` archive bytes (`PK\x03\x04...`). */
  Bytes: Uint8Array;
  /** The frozen copy of the {@link SlideDeckSpec} used to produce the export (`Accept #2`). */
  FrozenDeck: SlideDeckSpec;
  /** Count of slides written into `ppt/slides/slide1..N.xml`. */
  SlideCount: number;
  /** Count of live MJ blocks frozen into static table/chart snapshots during export (`Accept #2`). */
  FrozenBlockCount: number;
}

/** Optional configuration passed to {@link SlideDeckExportService.ResolveOfflineAssetsAsDataUris}. */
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

/** Optional configuration passed to {@link SlideDeckExportService.ExportToStandaloneHtmlPackage}. */
export interface StandaloneHtmlExportOptions {
  /** When `true`, includes slides marked `Hidden: true`; defaults to `false`. */
  IncludeHiddenSlides?: boolean;
  /** When `true` (default), includes the toggleable presenter speaker notes drawer. */
  IncludeSpeakerNotes?: boolean;
  /**
   * When `true` (default), omits external network URLs unless mapped to an inline base64
   * `data:image/...` entry in `EmbedAssetsAsDataUri`.
   */
  StrictOffline?: boolean;
  /** Optional map of asset URLs -> safe inline base64 `data:image/...` URIs. */
  EmbedAssetsAsDataUri?: StandaloneHtmlDeckOptions['EmbedAssetsAsDataUri'];
  /**
   * Used by {@link SlideDeckExportService.ExportToStandaloneHtmlPackageAsync} and
   * {@link SlideDeckExportService.DownloadStandaloneHtmlAsync}: when `true` (default),
   * automatically fetches external brand logos (`Master.LogoUrl`) and slide `image` URLs
   * and converts them to safe raster base64 `data:image/...` URIs before emitting offline HTML.
   */
  AutoInlineExternalAssets?: boolean;
  /** Per-asset fetch timeout in milliseconds for async offline asset inlining. */
  AssetFetchTimeoutMs?: number;
  /** Maximum byte size per fetched image asset for async offline asset inlining. */
  MaxAssetBytes?: number;
  /** Optional `fetch` implementation override for deterministic unit testing. */
  AssetFetchImpl?: typeof fetch;
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for visual blocks. */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** Optional set of already-authenticated block/region IDs (`BlockID` or `${SlideID}:${RegionID}`). */
  VerifiedBlockIds?: ReadonlySet<string>;
  /** Optional set of exact host-bound canonical snapshot keys (`BuildFrozenSnapshotCacheKey`). */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** Host artifact ID bound to this deck export (required for verifying frozen execution results). */
  HostArtifactID?: string | null;
  /** Optional collaboration service instance for host-bound frozen snapshot verification checks. */
  CollaborationService?: DocumentCollaborationService | null;
  /** Viewer user context for viewer-scoped FLS projection of entity-backed frozen snapshots. */
  ContextUser?: UserInfo | null;
  /** Optional metadata provider used for viewer-scoped FLS projection. */
  Provider?: IMetadataProvider | null;
  /** Optional explicit date string shown in the master footer when `Master.ShowDate` is true. */
  PresentationDateLabel?: string;
}

/** Result of generating a self-contained single-file offline HTML5 presentation. */
export interface StandaloneHtmlExportPackage {
  /** Complete, self-contained HTML5 presentation document with zero external dependencies. */
  Html: string;
  /** The frozen, viewer-scoped copy of {@link SlideDeckSpec} used to produce the export. */
  FrozenDeck: SlideDeckSpec;
  /** Number of slides rendered in the exported presentation. */
  SlideCount: number;
  /** Count of frozen MJ data blocks present in the exported deck. */
  FrozenBlockCount: number;
  /** Count of inline base64 `data:image/...` assets embedded in the HTML document. */
  EmbeddedImageCount: number;
  /** `true` when the deck's theme or master carries a bound `BrandKitID`. */
  BrandKitApplied: boolean;
}

interface PreparedDeckExportContext {
  FrozenDeck: SlideDeckSpec;
  FrozenBlockCount: number;
  HostArtifactId: string;
  VerifiedBlockIds: Set<string>;
  VerifiedSnapshotKeys: Set<string>;
  PreProjectedBlockIds: Set<string>;
  ViewerUser: UserInfo | null;
}

const ALLOWED_OFFLINE_RASTER_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const OFFLINE_ASSET_FETCH_TIMEOUT_MS = 5000; // Per-asset HTTP timeout guarding browser offline HTML export against hanging CDN requests.
const OFFLINE_ASSET_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB per-image cap guarding single-file offline HTML size and browser memory.
const OFFLINE_ASSET_TOTAL_MAX_BYTES = 25 * 1024 * 1024; // 25 MiB aggregate cap guarding browser memory and downloaded file size.
const OFFLINE_ASSET_MAX_CONCURRENCY = 6; // Limits parallel external fetches during offline HTML export.
const BASE64_CHUNK_BYTES = 8192; // Chunk size keeping String.fromCharCode under JS engine argument stack ceilings.

/**
 * Service handling presentation export for MJ Slides (`§ 5.3`):
 * - **`.pptx` (OpenXML PowerPoint)**:
 *   - Automatically freezes all live MJ blocks (`EntityView`, `SavedQuery`, `DashboardPart`) with the
 *     current viewer's RLS/FLS-scoped data (`Accept #2`).
 *   - Emits editable OpenXML `<p:sp>` text shapes (`<a:t>`), native DrawingML `<a:tbl>` tables for frozen
 *     data blocks, theme color palettes (`ppt/theme/theme1.xml`), master headers/footers, and speaker notes
 *     (`ppt/notesSlides/notesSlide1..N.xml`) (`Accept #5`).
 * - **`.html` (Standalone Offline HTML5 Presentation)**:
 *   - Freezes live MJ blocks with host-bound verification & viewer-scoped FLS projection, rasterizes
 *     visual diagrams/charts into base64 PNG data URIs, and produces a single-file offline deck.
 * - **`.pdf` (16:9 Widescreen Printable Deck)**:
 *   - Renders all slides at 16:9 aspect ratio with optional speaker notes for browser PDF printing.
 */
@Injectable({
  providedIn: 'root',
})
export class SlideDeckExportService {
  private static crcTable: Uint32Array | null = null;

  constructor(@Optional() private readonly collabService?: DocumentCollaborationService) {}

  /**
   * Freezes all live MJ blocks in `deck` (`Accept #2`) and generates a standards-compliant
   * OpenXML `.pptx` PKZIP archive with editable text runs (`<a:t>`), native tables (`<a:tbl>`),
   * and speaker notes (`Accept #5`).
   */
  public ExportToPptxPackage(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): PptxExportPackage {
    const prepared = this.prepareFrozenDeckForExport(deck, blockResultsByBlockId, user, options);
    const includeHidden = Boolean(options?.IncludeHiddenSlides);
    const slides = includeHidden ? prepared.FrozenDeck.Slides : prepared.FrozenDeck.Slides.filter((s) => !s.Hidden);

    // Delegate OpenXML generation (including native DrawingML ppt/charts/chartN.xml vector charts)
    // to SlideDeckEngine / SlideDeckPptxEngine, keeping untrusted/tampered snapshots failed closed
    // and scrubbing entity-backed frozen snapshots through viewer-scoped FLS.
    const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(prepared.FrozenDeck, {
      IncludeHiddenSlides: includeHidden,
      VerifiedBlockIds: prepared.VerifiedBlockIds,
      VerifiedSnapshotKeys: prepared.VerifiedSnapshotKeys,
      HostArtifactID: prepared.HostArtifactId || undefined,
      ContextUser: prepared.ViewerUser,
      Provider: options?.Provider,
      PreProjectedBlockIds: prepared.PreProjectedBlockIds,
    });

    const bytes = this.augmentEnginePptxWithRasterMedia(
      engineBytes,
      slides,
      prepared.FrozenDeck,
      blockResultsByBlockId,
      options,
    );

    const scrubbedFrozenDeck = this.scrubFrozenDeckForViewer(
      prepared.FrozenDeck,
      blockResultsByBlockId,
      user,
      prepared.ViewerUser,
      options?.Provider,
    );

    return {
      Bytes: bytes,
      FrozenDeck: scrubbedFrozenDeck,
      SlideCount: slides.length,
      FrozenBlockCount: prepared.FrozenBlockCount,
    };
  }

  /**
   * Generates a `.pptx` archive and triggers a browser file download.
   */
  public DownloadPptxFile(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.pptx',
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): PptxExportPackage {
    const pkg = this.ExportToPptxPackage(deck, blockResultsByBlockId, user, options);
    this.triggerPptxDownload(pkg, fileName);
    return pkg;
  }

  /**
   * Async variant of {@link ExportToPptxPackage} that fetches an external `Master.LogoUrl`
   * when `Theme.LogoDataUri` is not yet populated and embeds it as `ppt/media/brand-logo.png`
   * if the response passes PNG magic-byte verification. Fails soft on unreachable or non-PNG logos.
   */
  public async ExportToPptxPackageAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): Promise<PptxExportPackage> {
    const deckWithLogo = await this.resolveDeckWithInlinePngLogo(deck, options);
    return this.ExportToPptxPackage(deckWithLogo, blockResultsByBlockId, user, options);
  }

  /**
   * Async variant of {@link DownloadPptxFile} that fetches and embeds an external PNG
   * `Master.LogoUrl` before triggering the `.pptx` download.
   */
  public async DownloadPptxFileAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.pptx',
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): Promise<PptxExportPackage> {
    const pkg = await this.ExportToPptxPackageAsync(deck, blockResultsByBlockId, user, options);
    this.triggerPptxDownload(pkg, fileName);
    return pkg;
  }

  private triggerPptxDownload(pkg: PptxExportPackage, fileName: string): void {
    const normalizedName = fileName.toLowerCase().endsWith('.pptx') ? fileName : `${fileName}.pptx`;
    const arrayBuffer = pkg.Bytes.buffer.slice(
      pkg.Bytes.byteOffset,
      pkg.Bytes.byteOffset + pkg.Bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    this.triggerBlobDownload(blob, normalizedName);
  }

  private async resolveDeckWithInlinePngLogo(
    deck: SlideDeckSpec,
    options?: PptxExportOptions,
  ): Promise<SlideDeckSpec> {
    if (HasValidPngDataUri(deck.Theme?.LogoDataUri)) {
      return deck;
    }
    const rawLogoUrl = SlideDeckEngine.Instance.SanitizeImageUrl(deck.Master?.LogoUrl);
    if (!rawLogoUrl || rawLogoUrl.toLowerCase().startsWith('data:')) {
      return deck;
    }
    const fetchFn = options?.AssetFetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    if (!fetchFn) {
      return deck;
    }
    const timeoutMs = this.resolvePositiveLimit(options?.AssetFetchTimeoutMs, OFFLINE_ASSET_FETCH_TIMEOUT_MS);
    const maxBytes = this.resolvePositiveLimit(options?.MaxAssetBytes, OFFLINE_ASSET_MAX_BYTES);
    const fetched = await this.fetchRasterImageAsDataUri(rawLogoUrl, fetchFn, timeoutMs, maxBytes);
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
   * Freezes live MJ blocks with viewer-scoped FLS and host-bound verification, rasterizes allowed
   * visual diagrams/whiteboards/charts to inline PNG data URIs, and emits a 100% self-contained
   * single-file offline HTML5 presentation.
   */
  public ExportToStandaloneHtmlPackage(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): StandaloneHtmlExportPackage {
    const prepared = this.prepareFrozenDeckForExport(deck, blockResultsByBlockId, user, options);
    const includeHidden = Boolean(options?.IncludeHiddenSlides);
    const slides = includeHidden ? prepared.FrozenDeck.Slides : prepared.FrozenDeck.Slides.filter((s) => !s.Hidden);

    const rasterizedBlockDataUris = this.collectRasterizedBlockDataUrisForHtml(
      slides,
      prepared,
      blockResultsByBlockId,
      options,
    );

    const result = SlideDeckEngine.Instance.BuildStandaloneHtmlDeck(prepared.FrozenDeck, {
      IncludeHiddenSlides: includeHidden,
      IncludeSpeakerNotes: options?.IncludeSpeakerNotes,
      StrictOffline: options?.StrictOffline,
      EmbedAssetsAsDataUri: options?.EmbedAssetsAsDataUri,
      RasterizedBlockDataUris: rasterizedBlockDataUris,
      VerifiedBlockIds: prepared.VerifiedBlockIds,
      VerifiedSnapshotKeys: prepared.VerifiedSnapshotKeys,
      HostArtifactID: prepared.HostArtifactId || undefined,
      ContextUser: prepared.ViewerUser,
      Provider: options?.Provider,
      PreProjectedBlockIds: prepared.PreProjectedBlockIds,
      PresentationDateLabel: options?.PresentationDateLabel,
    });

    const scrubbedFrozenDeck = this.scrubFrozenDeckForViewer(
      prepared.FrozenDeck,
      blockResultsByBlockId,
      user,
      prepared.ViewerUser,
      options?.Provider,
    );

    return {
      Html: result.Html,
      FrozenDeck: scrubbedFrozenDeck,
      SlideCount: result.SlideCount,
      FrozenBlockCount: prepared.FrozenBlockCount,
      EmbeddedImageCount: result.EmbeddedImageCount,
      BrandKitApplied: result.BrandKitApplied,
    };
  }

  /**
   * Generates a standalone offline HTML5 presentation and triggers a browser `.html` download.
   */
  public DownloadStandaloneHtml(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.html',
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): StandaloneHtmlExportPackage {
    const pkg = this.ExportToStandaloneHtmlPackage(deck, blockResultsByBlockId, user, options);
    this.triggerOfflineHtmlDownload(pkg.Html, fileName);
    return pkg;
  }

  /**
   * Async variant of {@link ExportToStandaloneHtmlPackage} that automatically fetches external
   * brand logos (`Master.LogoUrl`) and slide `image` region URLs, validates them against a strict
   * raster MIME allowlist, and inlines them as base64 `data:image/...` URIs so the resulting
   * `.html` file renders brand assets offline with zero external network requests.
   */
  public async ExportToStandaloneHtmlPackageAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): Promise<StandaloneHtmlExportPackage> {
    const autoInline = options?.AutoInlineExternalAssets !== false;
    const mergedAssets = autoInline
      ? await this.ResolveOfflineAssetsAsDataUris(deck, {
          IncludeHiddenSlides: options?.IncludeHiddenSlides,
          ExistingEmbedMap: options?.EmbedAssetsAsDataUri,
          TimeoutMs: options?.AssetFetchTimeoutMs,
          MaxBytesPerAsset: options?.MaxAssetBytes,
          FetchImpl: options?.AssetFetchImpl,
        })
      : this.copyEmbedAssetMap(options?.EmbedAssetsAsDataUri);

    return this.ExportToStandaloneHtmlPackage(deck, blockResultsByBlockId, user, {
      ...options,
      EmbedAssetsAsDataUri: mergedAssets,
    });
  }

  /**
   * Async variant of {@link DownloadStandaloneHtml} that automatically fetches and inlines
   * external brand logos and slide images as base64 data URIs before triggering the `.html` download.
   */
  public async DownloadStandaloneHtmlAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.html',
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): Promise<StandaloneHtmlExportPackage> {
    const pkg = await this.ExportToStandaloneHtmlPackageAsync(deck, blockResultsByBlockId, user, options);
    this.triggerOfflineHtmlDownload(pkg.Html, fileName);
    return pkg;
  }

  /**
   * Fetches unique external raster image URLs referenced by `deck` (`Master.LogoUrl` and
   * `image` region `ImageUrl` values) and converts them into safe inline base64 `data:image/...`
   * URIs. Pre-supplied entries in `ExistingEmbedMap` are preserved without re-fetching, and
   * network/CORS/timeout/disallowed-MIME failures fail soft by omitting that URL.
   */
  public async ResolveOfflineAssetsAsDataUris(
    deck: SlideDeckSpec,
    options?: ResolveOfflineAssetsOptions,
  ): Promise<Map<string, string>> {
    const resolved = this.copyEmbedAssetMap(options?.ExistingEmbedMap);
    const { LogoUrl: logoUrl, SlideUrls: slideUrls } = this.collectExternalImageUrlsForDeck(
      deck,
      Boolean(options?.IncludeHiddenSlides),
      resolved,
    );
    if (!logoUrl && slideUrls.length === 0) {
      return resolved;
    }

    const fetchFn = options?.FetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    if (!fetchFn) {
      return resolved;
    }

    const timeoutMs = this.resolvePositiveLimit(options?.TimeoutMs, OFFLINE_ASSET_FETCH_TIMEOUT_MS);
    const maxBytes = this.resolvePositiveLimit(options?.MaxBytesPerAsset, OFFLINE_ASSET_MAX_BYTES);
    const maxConcurrency = Math.max(
      1,
      Math.floor(this.resolvePositiveLimit(options?.MaxConcurrency, OFFLINE_ASSET_MAX_CONCURRENCY)),
    );
    const maxTotalBytes = this.resolvePositiveLimit(options?.MaxTotalBytes, OFFLINE_ASSET_TOTAL_MAX_BYTES);

    // Account for pre-supplied inline data URIs so aggregate deck budgets stay honest.
    let committedBytes = this.estimateExistingEmbedMapBytes(resolved);

    // Fetch Master.LogoUrl first so slide photos cannot starve brand identity under tight budgets.
    if (logoUrl && committedBytes < maxTotalBytes) {
      const logoBudget = Math.min(maxBytes, maxTotalBytes - committedBytes);
      const logoFetched = await this.fetchRasterImageAsDataUri(logoUrl, fetchFn, timeoutMs, logoBudget);
      if (logoFetched && committedBytes + logoFetched.ByteLength <= maxTotalBytes) {
        committedBytes += logoFetched.ByteLength;
        resolved.set(logoUrl, logoFetched.DataUri);
      }
    }

    // Coordinator loop reserves each in-flight fetch's upper-bound budget before launching it so
    // peak buffered memory across concurrent fetches never exceeds maxTotalBytes.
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
        const task = this.fetchRasterImageAsDataUri(url, fetchFn, timeoutMs, slotBudget)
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

  private estimateExistingEmbedMapBytes(embedMap: ReadonlyMap<string, string>): number {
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

  private resolvePositiveLimit(raw: number | undefined, fallback: number): number {
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : fallback;
  }

  private triggerOfflineHtmlDownload(html: string, fileName: string): void {
    const trimmedName = (fileName || 'presentation.html').trim() || 'presentation.html';
    const normalizedName = trimmedName.toLowerCase().endsWith('.html') ? trimmedName : `${trimmedName}.html`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    this.triggerBlobDownload(blob, normalizedName);
  }

  private copyEmbedAssetMap(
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

  private collectExternalImageUrlsForDeck(
    deck: SlideDeckSpec,
    includeHidden: boolean,
    alreadyResolved: ReadonlyMap<string, string>,
  ): { LogoUrl: string | null; SlideUrls: string[] } {
    const sanitizeExternal = (rawUrl: string | undefined | null): string | null => {
      const sanitized = SlideDeckEngine.Instance.SanitizeImageUrl(rawUrl);
      if (!sanitized || sanitized.toLowerCase().startsWith('data:') || alreadyResolved.has(sanitized)) {
        return null;
      }
      return sanitized;
    };

    const existingThemeLogo = SlideDeckEngine.Instance.SanitizeImageUrl(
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

  private async readResponseBytesBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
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

  private async fetchRasterImageAsDataUri(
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

      const bytes = await this.readResponseBytesBounded(response, maxBytes);
      if (!bytes || bytes.byteLength === 0) {
        return null;
      }

      // Always verify actual raster magic bytes; reject spoofed/mislabeled Content-Type payloads.
      const sniffedMime = this.sniffRasterMimeFromBytes(bytes);
      if (!sniffedMime) {
        return null;
      }
      if (ALLOWED_OFFLINE_RASTER_MIMES.has(normalizedHeaderMime) && normalizedHeaderMime !== sniffedMime) {
        return null;
      }

      const dataUri = this.encodeBytesToDataUri(bytes, sniffedMime);
      const maxDataUriChars = Math.max(
        MAX_STANDALONE_HTML_DATA_URI_CHARS,
        Math.ceil(maxBytes / 3) * 4 + 64,
      );
      const sanitized = SlideDeckEngine.Instance.SanitizeImageUrl(dataUri, maxDataUriChars);
      return sanitized ? { DataUri: sanitized, ByteLength: bytes.byteLength } : null;
    } catch {
      return null;
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private sniffRasterMimeFromBytes(bytes: Uint8Array): string | null {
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

  private prepareFrozenDeckForExport(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: {
      HostArtifactID?: string | null;
      CollaborationService?: DocumentCollaborationService | null;
      VerifiedBlockIds?: ReadonlySet<string>;
      VerifiedSnapshotKeys?: ReadonlySet<string>;
      ContextUser?: UserInfo | null;
      Provider?: IMetadataProvider | null;
    },
  ): PreparedDeckExportContext {
    const originalBlocksById = new Map<string, DocumentBlockSpec>();
    for (const origSlide of deck.Slides) {
      for (const origRegion of origSlide.Regions) {
        const origBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(origRegion);
        if (origBlock?.BlockID) {
          originalBlocksById.set(origBlock.BlockID, origBlock);
        }
      }
    }
    const hostArtifactId = (options?.HostArtifactID ?? '').trim();
    const collab = options?.CollaborationService ?? this.collabService ?? new DocumentCollaborationService();
    const frozenDeck = SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
      deck,
      blockResultsByBlockId,
      user,
      hostArtifactId ? { ArtifactID: hostArtifactId } : undefined,
    );

    let frozenBlockCount = 0;
    const verifiedBlockIds = new Set<string>(options?.VerifiedBlockIds ?? []);
    const verifiedSnapshotKeys = new Set<string>(options?.VerifiedSnapshotKeys ?? []);
    const preProjectedBlockIds = new Set<string>();
    for (const slide of frozenDeck.Slides) {
      for (const region of slide.Regions) {
        const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
        if (block && block.Mode === 'Frozen' && block.FrozenSnapshot) {
          frozenBlockCount++;
          const origBlock = originalBlocksById.get(block.BlockID);
          const blockResult = blockResultsByBlockId.get(block.BlockID);
          const wasOriginallyLive = origBlock?.Mode !== 'Frozen';
          const isFreshlyFrozenLiveResult =
            wasOriginallyLive &&
            blockResult?.Success === true &&
            blockResult.Mode === 'Live' &&
            blockResult.FrozenSnapshot?.SnapshotVerified !== false &&
            blockResult.FrozenMetadata?.SnapshotVerified !== false;
          if (isFreshlyFrozenLiveResult) {
            preProjectedBlockIds.add(block.BlockID);
          }
          // Require exact current-payload + host-bound canonical key verification via
          // DocumentCollaborationService.IsFrozenSnapshotVerified — never promote bare
          // FrozenMetadata.SnapshotVerified, unbound results, or wrong-host results (`P0-2`).
          const isVerifiedFrozenResult =
            !wasOriginallyLive &&
            hostArtifactId.length > 0 &&
            collab.IsFrozenSnapshotVerified(block, blockResult, hostArtifactId);
          const isSnapshotVerified = isFreshlyFrozenLiveResult || isVerifiedFrozenResult;
          if (isSnapshotVerified) {
            verifiedBlockIds.add(block.BlockID);
            if (slide.SlideID && region.RegionID) {
              verifiedBlockIds.add(`${slide.SlideID}:${region.RegionID}`);
            }
            if (hostArtifactId) {
              const snapKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(block, hostArtifactId);
              if (snapKey) {
                verifiedSnapshotKeys.add(snapKey);
              }
            }
          }
        }
      }
    }

    const viewerUser = this.resolveViewerContextUser(user, options?.ContextUser, options?.Provider);
    return {
      FrozenDeck: frozenDeck,
      FrozenBlockCount: frozenBlockCount,
      HostArtifactId: hostArtifactId,
      VerifiedBlockIds: verifiedBlockIds,
      VerifiedSnapshotKeys: verifiedSnapshotKeys,
      PreProjectedBlockIds: preProjectedBlockIds,
      ViewerUser: viewerUser,
    };
  }

  private scrubFrozenDeckForViewer(
    frozenDeck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    viewerUser?: UserInfo | null,
    provider?: IMetadataProvider | null,
  ): SlideDeckSpec {
    if (!viewerUser && !provider) {
      return frozenDeck;
    }
    return SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
      frozenDeck,
      blockResultsByBlockId,
      user,
      {
        ViewerUser: viewerUser,
        Provider: provider,
        ProjectExistingFrozenForViewer: true,
      },
    );
  }

  private collectRasterizedBlockDataUrisForHtml(
    slides: ReadonlyArray<SlideSpec>,
    prepared: PreparedDeckExportContext,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    options?: StandaloneHtmlExportOptions,
  ): Map<string, string> {
    const dataUris = new Map<string, string>();
    const themeColors = {
      Primary: prepared.FrozenDeck.Theme?.PrimaryColor,
      Accent: prepared.FrozenDeck.Theme?.AccentColor,
    };

    for (const slide of slides) {
      for (const region of slide.Regions) {
        const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
        if (!block) {
          continue;
        }
        const check = VerifyAndProjectFrozenBlockForExport(slide, region, block, {
          VerifiedBlockIds: prepared.VerifiedBlockIds,
          VerifiedSnapshotKeys: prepared.VerifiedSnapshotKeys,
          HostArtifactID: prepared.HostArtifactId || undefined,
          ContextUser: prepared.ViewerUser,
          Provider: options?.Provider,
          PreProjectedBlockIds: prepared.PreProjectedBlockIds,
        });
        if (check.HasSnapshot && (!check.Verified || !check.FlsAllowed || check.FlsScrubbedColumns)) {
          continue;
        }
        const effectiveBlock = check.Snapshot ? { ...block, FrozenSnapshot: check.Snapshot } : block;

        let pngBytes: Uint8Array | null = null;
        const explicitBytes = options?.RasterizedImagesByBlockId?.get(block.BlockID);
        if (explicitBytes && explicitBytes.byteLength > 0) {
          pngBytes = explicitBytes;
        } else if (IsVisualDiagramOrChartBlock(effectiveBlock)) {
          const liveResult = blockResultsByBlockId.get(block.BlockID);
          const safeLiveResult =
            liveResult?.Success === true &&
            liveResult.Mode === 'Live' &&
            liveResult.FrozenSnapshot?.SnapshotVerified !== false &&
            liveResult.FrozenMetadata?.SnapshotVerified !== false
              ? liveResult
              : undefined;
          try {
            const rendered = RasterizeBlockDiagramToPng(effectiveBlock, themeColors, safeLiveResult);
            if (rendered.byteLength > 0) {
              pngBytes = rendered;
            }
          } catch {
            pngBytes = null;
          }
        }

        if (pngBytes && pngBytes.byteLength > 0) {
          const dataUri = this.encodePngBytesToDataUri(pngBytes);
          if (dataUri) {
            dataUris.set(block.BlockID, dataUri);
            if (slide.SlideID && region.RegionID) {
              dataUris.set(`${slide.SlideID}:${region.RegionID}`, dataUri);
            }
          }
        }
      }
    }

    return dataUris;
  }

  private encodePngBytesToDataUri(bytes: Uint8Array): string {
    if (!HasPngSignature(bytes)) {
      return '';
    }
    return this.encodeBytesToDataUri(bytes, 'image/png');
  }

  private encodeBytesToDataUri(bytes: Uint8Array, mimeType: string): string {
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

  /**
   * Augments the engine-generated `.pptx` archive with raster PNG `<p:pic>` parts for
   * inline Whiteboards/diagrams, explicit `RasterizedImagesByBlockId`, or inline base64 PNGs.
   * Chart blocks with tabular data remain native DrawingML charts (`ppt/charts/chartN.xml`).
   */
  private augmentEnginePptxWithRasterMedia(
    engineBytes: Uint8Array,
    slides: ReadonlyArray<SlideSpec>,
    frozenDeck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    options?: PptxExportOptions,
  ): Uint8Array {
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

        const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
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
          if (!isChartBlock && IsVisualDiagramOrChartBlock(block)) {
            const liveResult = blockResultsByBlockId.get(block.BlockID);
            const pngBytes = RasterizeBlockDiagramToPng(
              block,
              {
                Primary: frozenDeck.Theme?.PrimaryColor,
                Accent: frozenDeck.Theme?.AccentColor,
              },
              liveResult,
            );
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

    const binEntries = this.InspectPptxArchiveBinaryEntries(engineBytes);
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
      pics.push(this.buildPictureXml(nextShapeId++, item.name, relId, item.x, item.y, item.w, item.h));
      picXmlBySlide.set(item.slideNum, pics);

      const rels = relXmlBySlide.get(item.slideNum) ?? [];
      rels.push(
        `  <Relationship Id="${this.escapeXml(relId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${this.escapeXml(mediaFileName)}"/>`,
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
    return SpreadsheetEngine.Instance.BuildZipArchive(archiveEntries);
  }

  /**
   * Parses a `.pptx` PKZIP byte buffer generated by {@link ExportToPptxPackage} into a map of
   * `filePath -> utf8XmlString` for deterministic inspection in unit and E2E tests.
   */
  public InspectPptxArchiveEntries(pptxBytes: Uint8Array): Map<string, string> {
    const binEntries = this.InspectPptxArchiveBinaryEntries(pptxBytes);
    const entries = new Map<string, string>();
    const decoder = new TextDecoder('utf-8');
    binEntries.forEach((dataBytes, fileName) => {
      entries.set(fileName, decoder.decode(dataBytes));
    });
    return entries;
  }

  /**
   * Builds a 16:9 or 4:3 printable HTML document for `.pdf` export (`§ 5.3`).
   */
  public BuildPrintableDeckHtml(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    const parts = this.buildPrintableDeckParts(deck, blockResultsByBlockId, includeSpeakerNotes, user, options);
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${EscapeHtml(parts.title)}</title>
  <style>
${parts.css}
  </style>
</head>
<body>
${parts.bodyHtml}
</body>
</html>`;
  }

  private resolveViewerContextUser(
    user?: { ID: string; Name: string } | UserInfo | null,
    explicitContextUser?: UserInfo | null,
    provider?: IMetadataProvider | null,
  ): UserInfo | null {
    if (explicitContextUser) {
      return explicitContextUser;
    }
    if (user instanceof UserInfo) {
      return user;
    }
    if (user && 'UserRoles' in user && Array.isArray((user as Partial<UserInfo>).UserRoles)) {
      return user as UserInfo;
    }
    return provider?.CurrentUser ?? null;
  }

  private buildPrintableDeckParts(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes: boolean,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): { title: string; css: string; bodyHtml: string } {
    const originallyLiveBlockIds = new Set<string>();
    for (const origSlide of deck.Slides) {
      for (const origRegion of origSlide.Regions) {
        const origBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(origRegion);
        if (origBlock && origBlock.Mode !== 'Frozen') {
          const liveRes = blockResultsByBlockId.get(origBlock.BlockID);
          if (liveRes?.Success && liveRes.Mode === 'Live') {
            originallyLiveBlockIds.add(origBlock.BlockID);
          }
        }
      }
    }
    const viewerUser = this.resolveViewerContextUser(user, options?.ContextUser, options?.Provider);
    const frozenDeck = SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
      deck,
      blockResultsByBlockId,
      user,
      {
        ViewerUser: viewerUser,
        Provider: options?.Provider,
        ProjectExistingFrozenForViewer: true,
      },
    );
    const engine = SlideDeckEngine.Instance;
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
        this.renderPrintableRegionHtml(r, originallyLiveBlockIds, viewerUser, options?.Provider),
      ).join('\n');
      const notesHtml =
        includeSpeakerNotes && slide.SpeakerNotes
          ? `<div class="print-speaker-notes"><strong>Speaker Notes:</strong> ${EscapeHtml(slide.SpeakerNotes)}</div>`
          : '';
      return `<section class="print-slide-page" data-slide-id="${EscapeHtml(slide.SlideID)}">
  <div class="print-slide-canvas">
    <header class="print-slide-master-header">
      <span>${EscapeHtml(frozenDeck.Master.HeaderText || frozenDeck.Title)}</span>
      <span>${EscapeHtml(frozenDeck.Master.OrganizationName || '')}</span>
    </header>
    <div class="print-slide-heading">
      <h1>${EscapeHtml(slide.Title)}</h1>
      ${slide.Subtitle ? `<p class="print-slide-subtitle">${EscapeHtml(slide.Subtitle)}</p>` : ''}
    </div>
    <div class="print-slide-regions layout-${EscapeHtml(slide.Layout.toLowerCase())}">
      ${regionsHtml}
    </div>
    <footer class="print-slide-master-footer">
      <span>${EscapeHtml(frozenDeck.Master.FooterText || '')}</span>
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
      font-family: ${this.sanitizeStyleDeclarationValue(theme.BodyFont || 'Inter, system-ui, sans-serif')};
      background: ${this.sanitizeStyleDeclarationValue(theme.BackgroundColor)};
      color: ${this.sanitizeStyleDeclarationValue(theme.TextColor)};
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
      border: 2px solid ${this.sanitizeStyleDeclarationValue(theme.PrimaryColor)};
      border-radius: 12px;
      padding: 28px 36px;
      background: ${this.sanitizeStyleDeclarationValue(theme.BackgroundColor)};
    }
    .print-slide-master-header, .print-slide-master-footer {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: ${this.sanitizeStyleDeclarationValue(theme.MutedTextColor)};
    }
    .print-slide-heading h1 {
      margin: 12px 0 4px;
      font-size: 32px;
      color: ${this.sanitizeStyleDeclarationValue(theme.PrimaryColor)};
      font-family: ${this.sanitizeStyleDeclarationValue(theme.HeadingFont || 'Inter, system-ui, sans-serif')};
    }
    .print-slide-subtitle {
      margin: 0 0 16px;
      font-size: 18px;
      color: ${this.sanitizeStyleDeclarationValue(theme.MutedTextColor)};
    }
    .print-slide-regions {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 20px;
      align-items: start;
    }
    .print-region-card {
      background: ${this.sanitizeStyleDeclarationValue(theme.SurfaceColor)};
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
      color: ${this.sanitizeStyleDeclarationValue(theme.AccentColor)};
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
      font-size: 13px;
    }
    th, td {
      border: 1px solid ${this.sanitizeStyleDeclarationValue(theme.MutedTextColor)};
      padding: 6px 10px;
      text-align: left;
    }
    .print-speaker-notes {
      margin-top: 12px;
      padding: 10px 14px;
      font-size: 13px;
      background: ${this.sanitizeStyleDeclarationValue(theme.SurfaceColor)};
      border-left: 4px solid ${this.sanitizeStyleDeclarationValue(theme.AccentColor)};
    }`;

    return {
      title: frozenDeck.Title,
      css,
      bodyHtml: slideSections.join('\n'),
    };
  }

  /**
   * Sanitizes CSS declaration values emitted into printable HTML `<style>` blocks so
   * `<style>` breakout and `url(...)`/`expression(...)`/statement-injection payloads are rejected.
   */
  private sanitizeStyleDeclarationValue(value: string): string {
    return SlideDeckEngine.Instance.SanitizeCssValue(value, '')
      .replace(/<\/style/gi, '')
      .replace(/[<>;{}]/g, '');
  }

  /**
   * Prints the deck via a sandboxed, CSP-isolated hidden iframe (no `window.open` / `document.write`)
   * and returns the printable HTML markup.
   */
  public ExportPrintablePdf(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    const parts = this.buildPrintableDeckParts(deck, blockResultsByBlockId, includeSpeakerNotes, user, options);
    PrintHtmlInSandboxedIframe(parts.bodyHtml, {
      Title: parts.title,
      TrustedPrintCss: parts.css,
    });
    return this.BuildPrintableDeckHtml(deck, blockResultsByBlockId, includeSpeakerNotes, user, options);
  }

  private renderPrintableRegionHtml(
    region: SlideRegionSpec,
    originallyLiveBlockIds: ReadonlySet<string>,
    viewerUser?: UserInfo | null,
    provider?: IMetadataProvider | null,
  ): string {
    const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
    if (block) {
      if (block.FrozenSnapshot) {
        const skipOfflineLiveProjection =
          originallyLiveBlockIds.has(block.BlockID) && !viewerUser && !provider;
        let cols = block.FrozenSnapshot.Columns;
        let rows = block.FrozenSnapshot.Rows;
        if (!skipOfflineLiveProjection) {
          const projection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            block,
            viewerUser ?? null,
            provider,
          );
          if (!projection.Allowed) {
            return `<div class="print-region-card">
              <h4>${EscapeHtml(block.Title || region.Label)} (${EscapeHtml(block.Kind)})</h4>
              <p>Frozen snapshot restricted under viewer field-level security.</p>
            </div>`;
          }
          cols = projection.Columns;
          rows = projection.Rows;
        }
        if (cols.length > 0) {
          const ths = cols.map((c) => `<th>${EscapeHtml(c.DisplayName || c.Name)}</th>`).join('');
          const trs = rows
            .map((row) => {
              const tds = cols.map((c) => `<td>${EscapeHtml(String(row[c.Name] ?? ''))}</td>`).join('');
              return `<tr>${tds}</tr>`;
            })
            .join('');
          const chartNote =
            block.DisplayMode === 'chart' || Boolean(block.SheetChartID)
              ? ` · ${EscapeHtml(block.ChartType || 'bar')} chart`
              : '';
          return `<div class="print-region-card">
          <h4>${EscapeHtml(block.Title || region.Label)} (Frozen Snapshot${chartNote})</h4>
          <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
        </div>`;
        }
      }
      return `<div class="print-region-card">
        <h4>${EscapeHtml(block.Title || region.Label)} (${EscapeHtml(block.Kind)})</h4>
        <p>Artifact / Block ID: ${EscapeHtml(block.ArtifactID || block.BlockID)}</p>
      </div>`;
    }

    if (region.Kind === 'big-number') {
      return `<div class="print-region-card">
        <div class="print-big-number">${EscapeHtml(region.BigNumberValue || '')}</div>
        <div><strong>${EscapeHtml(region.BigNumberLabel || '')}</strong></div>
        ${region.BigNumberDelta ? `<div>${EscapeHtml(region.BigNumberDelta)}</div>` : ''}
      </div>`;
    }

    if (region.Kind === 'quote') {
      return `<div class="print-region-card">
        <blockquote>${EscapeHtml(region.MarkdownContent)}</blockquote>
        ${region.QuoteAttribution ? `<cite>— ${EscapeHtml(region.QuoteAttribution)}</cite>` : ''}
      </div>`;
    }

    if (region.Kind === 'image') {
      const safeSrc = SlideDeckEngine.Instance.SanitizeImageUrl(region.ImageUrl ?? '');
      if (safeSrc) {
        return `<div class="print-region-card">
          <img src="${EscapeHtml(safeSrc)}" alt="${EscapeHtml(region.ImageAlt || region.Label)}" />
        </div>`;
      }
      return `<div class="print-region-card"><p>${EscapeHtml(region.ImageAlt || region.Label)}</p></div>`;
    }

    if (region.Kind === 'table') {
      const parsedTable = this.parseMarkdownPipeTable(region.MarkdownContent);
      if (parsedTable) {
        const ths = parsedTable.Headers.map((h) => `<th>${EscapeHtml(h)}</th>`).join('');
        const trs = parsedTable.Rows.map(
          (row) => `<tr>${row.map((cell) => `<td>${EscapeHtml(cell)}</td>`).join('')}</tr>`,
        ).join('');
        return `<div class="print-region-card"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
      }
    }

    const lines = (region.MarkdownContent || '')
      .split('\n')
      .map((l) => `<p>${EscapeHtml(l)}</p>`)
      .join('');
    return `<div class="print-region-card">${lines}</div>`;
  }

  private parseMarkdownPipeTable(markdown: string): { Headers: string[]; Rows: string[][] } | null {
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

  /**
   * Parses a `.pptx` PKZIP byte buffer into raw `filePath -> Uint8Array` binary entries
   * so tests and exporters can inspect embedded PNG assets (`ppt/media/image*.png`).
   */
  public InspectPptxArchiveBinaryEntries(pptxBytes: Uint8Array): Map<string, Uint8Array> {
    return SpreadsheetEngine.Instance.ExtractZipArchive(pptxBytes);
  }

  private buildContentTypesXml(slideCount: number, hasPngMedia = false): string {
    const slideOverrides: string[] = [];
    for (let i = 1; i <= slideCount; i++) {
      slideOverrides.push(
        `  <Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      );
      slideOverrides.push(
        `  <Override PartName="/ppt/notesSlides/notesSlide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
    }

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>${
    hasPngMedia ? '\n  <Default Extension="png" ContentType="image/png"/>' : ''
  }
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${slideOverrides.join('\n')}
</Types>`;
  }

  private buildRootRelsXml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;
  }

  private buildPresentationXml(deck: SlideDeckSpec, slides: SlideSpec[] = deck.Slides): string {
    const sldIds = slides.map(
      (_, idx) => `    <p:sldId id="${256 + idx}" r:id="rIdSlide${idx + 1}"/>`,
    ).join('\n');
    const isFourByThree = deck.AspectRatio === '4:3';
    const cx = isFourByThree ? 9144000 : 12192000;
    const cy = 6858000;

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rIdMaster1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
${sldIds}
  </p:sldIdLst>
  <p:sldSz cx="${cx}" cy="${cy}"${isFourByThree ? ' type="screen4x3"' : ' type="screen16x9"'}/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;
  }

  private buildPresentationRelsXml(slideCount: number): string {
    const rels: string[] = [
      `  <Relationship Id="rIdMaster1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
      `  <Relationship Id="rIdTheme1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`,
    ];
    for (let i = 1; i <= slideCount; i++) {
      rels.push(
        `  <Relationship Id="rIdSlide${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`,
      );
    }

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels.join('\n')}
</Relationships>`;
  }

  private buildThemeXml(deck: SlideDeckSpec): string {
    const stripHash = (hex: string, fallback: string): string => {
      const cleaned = (hex || '').replace(/^#/, '').trim();
      return /^[0-9a-fA-F]{6}$/.test(cleaned) ? cleaned.toUpperCase() : fallback;
    };

    const primary = stripHash(deck.Theme.PrimaryColor, '2563EB');
    const accent = stripHash(deck.Theme.AccentColor, '0EA5E9');
    const bg = stripHash(deck.Theme.BackgroundColor, 'FFFFFF');
    const text = stripHash(deck.Theme.TextColor, '0F172A');

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${this.escapeXml(deck.Theme.Name)}">
  <a:themeElements>
    <a:clrScheme name="${this.escapeXml(deck.Theme.ThemeID)}">
      <a:dk1><a:srgbClr val="${text}"/></a:dk1>
      <a:lt1><a:srgbClr val="${bg}"/></a:lt1>
      <a:dk2><a:srgbClr val="${primary}"/></a:dk2>
      <a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="${primary}"/></a:accent1>
      <a:accent2><a:srgbClr val="${accent}"/></a:accent2>
      <a:accent3><a:srgbClr val="${primary}"/></a:accent3>
      <a:accent4><a:srgbClr val="${accent}"/></a:accent4>
      <a:accent5><a:srgbClr val="${primary}"/></a:accent5>
      <a:accent6><a:srgbClr val="${accent}"/></a:accent6>
      <a:hlink><a:srgbClr val="${primary}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${accent}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="MJFonts">
      <a:majorFont><a:latin typeface="${this.escapeXml(deck.Theme.HeadingFont || 'Inter')}"/></a:majorFont>
      <a:minorFont><a:latin typeface="${this.escapeXml(deck.Theme.BodyFont || 'Inter')}"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="MJFormat">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>
        <a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="80000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="30000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="25400" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill>
        <a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="40000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="60000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;
  }

  private buildSlideMasterXml(deck: SlideDeckSpec): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      ${this.buildTextShapeXml(2, 'MasterHeader', 457200, 180000, 11277600, 320000, [
        `${deck.Master.HeaderText || deck.Title} — ${deck.Master.OrganizationName || 'MemberJunction'}`,
      ])}
      ${this.buildTextShapeXml(3, 'MasterFooter', 457200, 6400000, 11277600, 320000, [
        deck.Master.FooterText || 'Confidential',
      ])}
    </p:spTree>
  </p:cSld>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rIdLayout1"/>
  </p:sldLayoutIdLst>
</p:sldMaster>`;
  }

  private buildSlideMasterRelsXml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rIdTheme1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;
  }

  private buildSlideLayoutXml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             type="obj">
  <p:cSld name="MJ 16:9 Layout">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`;
  }

  private buildSlideLayoutRelsXml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdMaster1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;
  }

  private buildSlideXml(
    slide: SlideSpec,
    slideNumber: number,
    totalSlides: number,
    deck: SlideDeckSpec,
    mediaContext?: {
      allocateImage: (bytes: Uint8Array) => string;
      rasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
      blockResultsByBlockId?: ReadonlyMap<string, DocumentBlockExecutionResult>;
    },
  ): string {
    const shapes: string[] = [];
    let nextShapeId = 2;
    const isFourByThree = deck.AspectRatio === '4:3';
    const slideCx = isFourByThree ? 9144000 : 12192000;
    const marginX = 609600;
    const contentW = slideCx - marginX * 2;

    // 1. Title & Subtitle Shape
    const headerLines = [slide.Title];
    if (slide.Subtitle) {
      headerLines.push(slide.Subtitle);
    }
    shapes.push(
      this.buildTextShapeXml(nextShapeId++, 'SlideTitle', marginX, 457200, contentW, 1143000, headerLines),
    );

    // 2. Slide Regions (RichText, Callouts, BigNumbers, Quotes, Frozen MJ Data Tables, Charts/Whiteboards)
    const regionCount = Math.max(slide.Regions.length, 1);
    const regionWidth = Math.floor(contentW / regionCount);

    slide.Regions.forEach((region, rIdx) => {
      const x = marginX + rIdx * regionWidth;
      const y = 1752600;
      const w = Math.max(regionWidth - 152400, 457200);
      const h = 4419600;

      const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
      if (block) {
        if (IsVisualDiagramOrChartBlock(block) && mediaContext) {
          const customBytes = mediaContext.rasterizedImagesByBlockId?.get(block.BlockID);
          const liveResult = mediaContext.blockResultsByBlockId?.get(block.BlockID);
          const pngBytes =
            customBytes && customBytes.byteLength > 0
              ? customBytes
              : RasterizeBlockDiagramToPng(
                  block,
                  {
                    Primary: deck.Theme?.PrimaryColor,
                    Accent: deck.Theme?.AccentColor,
                  },
                  liveResult,
                );
          const relId = mediaContext.allocateImage(pngBytes);
          const imgHeight = block.FrozenSnapshot && block.FrozenSnapshot.Columns.length > 0 ? Math.floor(h * 0.52) : h;
          shapes.push(
            this.buildPictureXml(nextShapeId++, block.Title || region.Label, relId, x, y, w, imgHeight),
          );
          if (block.FrozenSnapshot && block.FrozenSnapshot.Columns.length > 0) {
            shapes.push(
              this.buildBlockRegionXml(
                nextShapeId++,
                block,
                region,
                x,
                y + imgHeight + 91440,
                w,
                Math.max(h - imgHeight - 91440, 457200),
              ),
            );
          }
          return;
        }
        shapes.push(this.buildBlockRegionXml(nextShapeId++, block, region, x, y, w, h));
        return;
      }

      if (region.Kind === 'image' && region.ImageUrl && mediaContext) {
        const pngMatch = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(region.ImageUrl.trim());
        if (pngMatch) {
          const rawStr = typeof atob === 'function' ? atob(pngMatch[1]) : Buffer.from(pngMatch[1], 'base64').toString('binary');
          const bytes = new Uint8Array(rawStr.length);
          for (let i = 0; i < rawStr.length; i++) {
            bytes[i] = rawStr.charCodeAt(i);
          }
          const relId = mediaContext.allocateImage(bytes);
          shapes.push(this.buildPictureXml(nextShapeId++, region.ImageAlt || region.Label, relId, x, y, w, h));
          return;
        }
      }

      if (region.Kind === 'big-number') {
        const kpiLines = [
          region.BigNumberValue || '',
          region.BigNumberLabel || '',
          region.BigNumberDelta || '',
        ].filter((l) => l.length > 0);
        shapes.push(this.buildTextShapeXml(nextShapeId++, `Region_${region.RegionID}`, x, y, w, h, kpiLines));
        return;
      }

      if (region.Kind === 'quote') {
        const quoteLines = [
          region.MarkdownContent || '',
          region.QuoteAttribution ? `— ${region.QuoteAttribution}` : '',
        ].filter((l) => l.length > 0);
        shapes.push(this.buildTextShapeXml(nextShapeId++, `Region_${region.RegionID}`, x, y, w, h, quoteLines));
        return;
      }

      const textLines = (region.MarkdownContent || '')
        .split('\n')
        .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '• ').trim())
        .filter((line) => line.length > 0);

      shapes.push(
        this.buildTextShapeXml(
          nextShapeId++,
          `Region_${region.RegionID}`,
          x,
          y,
          w,
          h,
          textLines.length > 0 ? textLines : [region.Label],
        ),
      );
    });

    // 3. Footer / Slide Number Shape
    if (deck.Master.ShowSlideNumbers) {
      shapes.push(
        this.buildTextShapeXml(
          nextShapeId++,
          'SlideFooterNumber',
          marginX,
          6324600,
          contentW,
          381000,
          [`${deck.Master.FooterText || deck.Title} · Slide ${slideNumber} / ${totalSlides}`],
        ),
      );
    }

    const showAttr = slide.Hidden ? ' show="0"' : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"${showAttr}>
  <p:cSld name="${this.escapeXml(slide.Title)}">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
${shapes.join('\n')}
    </p:spTree>
  </p:cSld>
</p:sld>`;
  }

  private buildBlockRegionXml(
    shapeId: number,
    block: DocumentBlockSpec,
    region: SlideRegionSpec,
    x: number,
    y: number,
    w: number,
    h: number,
  ): string {
    if (block.FrozenSnapshot && block.FrozenSnapshot.Columns.length > 0) {
      const cols = block.FrozenSnapshot.Columns;
      const rows = block.FrozenSnapshot.Rows;
      const colWidth = Math.max(1, Math.floor(w / cols.length));

      const gridCols = cols.map(() => `            <a:gridCol w="${colWidth}"/>`).join('\n');
      const headerCells = cols
        .map(
          (col) => `            <a:tc>
              <a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${this.escapeXml(col.DisplayName || col.Name)}</a:t></a:r></a:p></a:txBody>
              <a:tcPr/>
            </a:tc>`,
        )
        .join('\n');

      const dataRowsXml = rows
        .map((row) => {
          const cells = cols
            .map(
              (col) => `            <a:tc>
              <a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${this.escapeXml(String(row[col.Name] ?? ''))}</a:t></a:r></a:p></a:txBody>
              <a:tcPr/>
            </a:tc>`,
            )
            .join('\n');
          return `          <a:tr h="370840">\n${cells}\n          </a:tr>`;
        })
        .join('\n');

      return `      <p:graphicFrame>
        <p:nvGraphicFramePr>
          <p:cNvPr id="${shapeId}" name="${this.escapeXml(block.Title || region.Label)}"/>
          <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
          <p:nvPr/>
        </p:nvGraphicFramePr>
        <p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblPr firstRow="1" bandRow="1"/>
              <a:tblGrid>
${gridCols}
              </a:tblGrid>
              <a:tr h="370840">
${headerCells}
              </a:tr>
${dataRowsXml}
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>`;
    }

    const summaryLines = [
      `[MJ ${block.Kind} Block: ${block.Title || region.Label}]`,
      block.ArtifactType ? `Embedded OLE Artifact Type: ${block.ArtifactType}` : '',
      block.ArtifactID ? `Artifact ID: ${block.ArtifactID}` : '',
      block.EntityName ? `Entity: ${block.EntityName}` : '',
      block.QueryName ? `Query: ${block.QueryName}` : '',
      `Mode: ${block.Mode}`,
    ].filter((l) => l.length > 0);

    return this.buildTextShapeXml(shapeId, `Block_${block.BlockID}`, x, y, w, h, summaryLines);
  }

  private buildTextShapeXml(
    id: number,
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    paragraphs: string[],
  ): string {
    const pXml = paragraphs
      .map(
        (text) =>
          `          <a:p><a:r><a:t>${this.escapeXml(text)}</a:t></a:r></a:p>`,
      )
      .join('\n');

    return `      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="${id}" name="${this.escapeXml(name)}"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square"/>
          <a:lstStyle/>
${pXml}
        </p:txBody>
      </p:sp>`;
  }

  private buildPictureXml(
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
          <p:cNvPr id="${id}" name="${this.escapeXml(name)}"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="${this.escapeXml(relId)}"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>`;
  }

  private buildSlideRelsXml(slideNumber: number, imageRefs: ReadonlyArray<SlideMediaImageRef> = []): string {
    const imageRelLines = imageRefs
      .map(
        (img) =>
          `  <Relationship Id="${this.escapeXml(img.RelId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${this.escapeXml(img.MediaFileName)}"/>`,
      )
      .join('\n');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNumber}.xml"/>${
    imageRelLines ? `\n${imageRelLines}` : ''
  }
</Relationships>`;
  }

  private buildNotesSlideXml(slide: SlideSpec, slideNumber: number): string {
    const notesLines = (slide.SpeakerNotes || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
         xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
         xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld name="Notes Slide ${slideNumber}">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
${this.buildTextShapeXml(2, 'SpeakerNotesBody', 685800, 4572000, 5486400, 3657600, notesLines.length > 0 ? notesLines : [''])}
    </p:spTree>
  </p:cSld>
</p:notes>`;
  }

  private buildNotesSlideRelsXml(slideNumber: number): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdSlide1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNumber}.xml"/>
</Relationships>`;
  }

  private escapeXml(value: string): string {
    return (value ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, () => '&amp;')
      .replace(/</g, () => '&lt;')
      .replace(/>/g, () => '&gt;')
      .replace(/"/g, () => '&quot;')
      .replace(/'/g, () => '&apos;');
  }

  /**
   * Packs a map of `path -> utf8Content` into a valid uncompressed PKZIP archive (`Uint8Array`).
   */
  private packZipArchive(entries: ReadonlyMap<string, string | Uint8Array>): Uint8Array {
    const encoder = new TextEncoder();
    const localHeadersAndData: Uint8Array[] = [];
    const centralHeaders: Uint8Array[] = [];
    let localOffset = 0;

    entries.forEach((content, filePath) => {
      const nameBytes = encoder.encode(filePath);
      const dataBytes = content instanceof Uint8Array ? content : encoder.encode(content);
      const crc = this.computeCrc32(dataBytes);

      const localHeader = new Uint8Array(30 + nameBytes.byteLength);
      const localView = new DataView(localHeader.buffer);
      localView.setUint32(0, 0x04034b50, true); // Local file header signature
      localView.setUint16(4, 20, true); // Version needed to extract (2.0)
      localView.setUint16(6, 0, true); // General purpose bit flag
      localView.setUint16(8, 0, true); // Compression method (0 = STORE)
      localView.setUint16(10, 0, true); // Last mod file time
      localView.setUint16(12, 0x5421, true); // Last mod file date
      localView.setUint32(14, crc, true); // CRC-32
      localView.setUint32(18, dataBytes.byteLength, true); // Compressed size
      localView.setUint32(22, dataBytes.byteLength, true); // Uncompressed size
      localView.setUint16(26, nameBytes.byteLength, true); // File name length
      localView.setUint16(28, 0, true); // Extra field length
      localHeader.set(nameBytes, 30);

      localHeadersAndData.push(localHeader, dataBytes);

      const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
      const centralView = new DataView(centralHeader.buffer);
      centralView.setUint32(0, 0x02014b50, true); // Central directory file header signature
      centralView.setUint16(4, 20, true); // Version made by
      centralView.setUint16(6, 20, true); // Version needed to extract
      centralView.setUint16(8, 0, true); // General purpose bit flag
      centralView.setUint16(10, 0, true); // Compression method (0 = STORE)
      centralView.setUint16(12, 0, true); // Last mod file time
      centralView.setUint16(14, 0x5421, true); // Last mod file date
      centralView.setUint32(16, crc, true); // CRC-32
      centralView.setUint32(20, dataBytes.byteLength, true); // Compressed size
      centralView.setUint32(24, dataBytes.byteLength, true); // Uncompressed size
      centralView.setUint16(28, nameBytes.byteLength, true); // File name length
      centralView.setUint16(30, 0, true); // Extra field length
      centralView.setUint16(32, 0, true); // File comment length
      centralView.setUint16(34, 0, true); // Disk number start
      centralView.setUint16(36, 0, true); // Internal file attributes
      centralView.setUint32(38, 0, true); // External file attributes
      centralView.setUint32(42, localOffset, true); // Relative offset of local header
      centralHeader.set(nameBytes, 46);

      centralHeaders.push(centralHeader);
      localOffset += localHeader.byteLength + dataBytes.byteLength;
    });

    const centralDirSize = centralHeaders.reduce((sum, arr) => sum + arr.byteLength, 0);
    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true); // End of central directory signature
    eocdView.setUint16(4, 0, true); // Number of this disk
    eocdView.setUint16(6, 0, true); // Disk where central directory starts
    eocdView.setUint16(8, entries.size, true); // Number of central directory records on this disk
    eocdView.setUint16(10, entries.size, true); // Total number of central directory records
    eocdView.setUint32(12, centralDirSize, true); // Size of central directory
    eocdView.setUint32(16, localOffset, true); // Offset of start of central directory
    eocdView.setUint16(20, 0, true); // Comment length

    const totalLength = localOffset + centralDirSize + eocd.byteLength;
    const output = new Uint8Array(totalLength);
    let cursor = 0;

    for (const chunk of localHeadersAndData) {
      output.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    for (const chunk of centralHeaders) {
      output.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    output.set(eocd, cursor);
    return output;
  }

  private computeCrc32(bytes: Uint8Array): number {
    if (!SlideDeckExportService.crcTable) {
      const table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
          c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
      }
      SlideDeckExportService.crcTable = table;
    }
    const table = SlideDeckExportService.crcTable;
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.byteLength; i++) {
      crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  private triggerBlobDownload(blob: Blob, fileName: string): void {
    if (
      typeof document === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }
}
