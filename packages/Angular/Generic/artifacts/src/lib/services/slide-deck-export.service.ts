import type { PrintReadinessOutcome } from '@memberjunction/artifacts-core/dom';
/**
 * Thin `@Injectable()` Angular adapter for MJ Slides export (`.pptx`, standalone offline `.html`,
 * and printable `.pdf`). Pure offline asset fetching/sniffing, PPTX raster media augmentation,
 * PKZIP inspection, and printable deck HTML/CSS rendering are lifted to
 * `@memberjunction/artifacts-core` (L0). This adapter retains DI, `@memberjunction/export-engine`
 * diagram rasterization, MJ `UserInfo`/`IMetadataProvider` FLS verification, sandboxed iframe
 * printing, and browser `Blob` downloads.
 */

import { Injectable, Optional } from '@angular/core';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
  AugmentPptxWithRasterMedia,
  AssemblePrintableSlideDeckHtml,
  BuildPrintableSlideDeckParts,
  CopyEmbedAssetMap,
  EncodePngBytesToDataUri,
  InspectPptxArchiveBinaryEntries as CoreInspectPptxArchiveBinaryEntries,
  InspectPptxArchiveEntries as CoreInspectPptxArchiveEntries,
  DefaultProjectFrozenSnapshotForViewer,
  ExpandSlidesForOverflowSafeOutput,
  GetSlideRegionBlocks,
  HasSlideChartConfiguration,
  IndexSlideBlockOccurrences,
  PrepareSlideDeckForExport,
  ResolveDeckAssetsForPptx, UnresolvedPptxAssetWarnings,
  SlideBlockOccurrenceKey,
  SlideBlockResult,
  type SlideDeckAssetOptions,
  ResolveOfflineAssetsAsDataUris as CoreResolveOfflineAssetsAsDataUris,
  type PptxExportPackage as CorePptxExportPackage,
  type ResolveOfflineAssetsOptions as CoreResolveOfflineAssetsOptions,
  type StandaloneHtmlExportPackage as CoreStandaloneHtmlExportPackage,
} from '@memberjunction/artifacts-core';
import {
  DocumentLiveBlockEngine,
  SlideDeckEngine,
  VerifyAndProjectFrozenBlockForExport,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type SlideDeckSpec,
  type SlideSpec,
  type SlideDeckPptxExportOptions,
  type StandaloneHtmlDeckOptions,
} from '@memberjunction/core-entities';
import { RasterizeBlockDiagramToPng } from '@memberjunction/export-engine';
import { PrintHtmlInSandboxedIframe } from '../utils/html-sandbox.util';
import { DocumentCollaborationService } from './document-collaboration.service';

export type PptxExportPackage = CorePptxExportPackage & { Warnings: string[] };
export type ResolveOfflineAssetsOptions = CoreResolveOfflineAssetsOptions;
export type StandaloneHtmlExportPackage = CoreStandaloneHtmlExportPackage;

interface ExportAuthorization {
  /** Guest grants and denials use SlideBlockOccurrenceKey, including inline directives. */
  VerifiedBlockIds?: ReadonlySet<string>;
  DeniedBlockIds?: ReadonlySet<string>;
  /** An explicit set (including the empty set) is authoritative for a host. */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  HostArtifactID?: string | null;
  CollaborationService?: DocumentCollaborationService | null;
  ContextUser?: UserInfo | null;
  Provider?: IMetadataProvider | null;
}

/** Options shared by downloadable files. */
interface FileExportOptions extends ExportAuthorization, SlideDeckAssetOptions {
  /** Recheck the viewer scope after asynchronous asset loading and before releasing the file. */
  BeforeDownload?: () => boolean;
  /** PNGs keyed by occurrence, or by block ID only for a globally unique block. */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
}

export type PptxExportOptions = FileExportOptions;

export interface PrintableDeckExportOptions extends ExportAuthorization {
  OnReadinessOutcome?: (outcome: PrintReadinessOutcome) => void;
  IncludeSpeakerNotes?: boolean;
}

export interface StandaloneHtmlExportOptions extends FileExportOptions {
  IncludeSpeakerNotes?: boolean;
  StrictOffline?: boolean;
  EmbedAssetsAsDataUri?: StandaloneHtmlDeckOptions['EmbedAssetsAsDataUri'];
  AutoInlineExternalAssets?: boolean;
  PresentationDateLabel?: string;
}

interface PreparedDeckExportContext {
  FrozenDeck: SlideDeckSpec;
  FrozenBlockCount: number;
  Verification: SlideDeckPptxExportOptions;
}

@Injectable({
  providedIn: 'root',
})
export class SlideDeckExportService {
  constructor(@Optional() private readonly collabService?: DocumentCollaborationService) {}

  public ExportToPptxPackage(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): PptxExportPackage {
    const prepared = this.prepareFrozenDeckForExport(deck, blockResultsByBlockId, user, options);
    const verification = { ...prepared.Verification, IncludeHiddenSlides: Boolean(options?.IncludeHiddenSlides) };
    // The native writer paginates internally. Match its page list exactly for shape augmentation.
    const output = ExpandSlidesForOverflowSafeOutput(prepared.FrozenDeck, verification);
    const slides = output.Slides.filter(slide => verification.IncludeHiddenSlides || !slide.Hidden);
    const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(prepared.FrozenDeck, verification);
    const bytes = AugmentPptxWithRasterMedia(engineBytes, slides, output, blockResultsByBlockId, {
      ...verification,
      RasterizedImagesByBlockId: options?.RasterizedImagesByBlockId,
      RasterizeVisualBlock: (block, theme) => this.rasterizeWhiteboard(block, theme),
    });
    return {
      Bytes: bytes,
      Warnings: UnresolvedPptxAssetWarnings(deck, options),
      FrozenDeck: prepared.FrozenDeck,
      SlideCount: slides.length,
      FrozenBlockCount: prepared.FrozenBlockCount,
    };
  }

  public DownloadPptxFile(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.pptx',
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): PptxExportPackage {
    const pkg = this.ExportToPptxPackage(deck, blockResultsByBlockId, user, options);
    this.checkDownloadAccess(options);
    this.triggerPptxDownload(pkg, fileName);
    return pkg;
  }

  public async ExportToPptxPackageAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): Promise<PptxExportPackage> {
    const { Deck, Warnings } = await ResolveDeckAssetsForPptx(deck, options);
    return { ...this.ExportToPptxPackage(Deck, blockResultsByBlockId, user, options), Warnings };
  }

  public async DownloadPptxFileAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.pptx',
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): Promise<PptxExportPackage> {
    const pkg = await this.ExportToPptxPackageAsync(deck, blockResultsByBlockId, user, options);
    this.checkDownloadAccess(options);
    this.triggerPptxDownload(pkg, fileName);
    return pkg;
  }

  public ExportToStandaloneHtmlPackage(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): StandaloneHtmlExportPackage {
    const prepared = this.prepareFrozenDeckForExport(deck, blockResultsByBlockId, user, options);
    const includeHidden = Boolean(options?.IncludeHiddenSlides);
    const slides = includeHidden ? prepared.FrozenDeck.Slides : prepared.FrozenDeck.Slides.filter((s) => !s.Hidden);

    // BuildStandaloneHtmlDeck paginates with the same projection used for the diagram lookup.
    const result = SlideDeckEngine.Instance.BuildStandaloneHtmlDeck(prepared.FrozenDeck, {
      ...prepared.Verification,
      IncludeHiddenSlides: includeHidden,
      IncludeSpeakerNotes: options?.IncludeSpeakerNotes,
      StrictOffline: options?.StrictOffline,
      EmbedAssetsAsDataUri: options?.EmbedAssetsAsDataUri,
      RasterizedBlockDataUris: this.collectRasterizedBlockDataUrisForHtml(slides, prepared, options),
      PresentationDateLabel: options?.PresentationDateLabel,
    });
    return {
      Html: result.Html,
      FrozenDeck: prepared.FrozenDeck,
      SlideCount: result.SlideCount,
      FrozenBlockCount: prepared.FrozenBlockCount,
      EmbeddedImageCount: result.EmbeddedImageCount,
      BrandKitApplied: result.BrandKitApplied,
    };
  }

  public DownloadStandaloneHtml(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.html',
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): StandaloneHtmlExportPackage {
    const pkg = this.ExportToStandaloneHtmlPackage(deck, blockResultsByBlockId, user, options);
    this.checkDownloadAccess(options);
    this.triggerOfflineHtmlDownload(pkg.Html, fileName);
    return pkg;
  }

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
          ApproveAssetUrl: options?.ApproveAssetUrl,
        })
      : CopyEmbedAssetMap(options?.EmbedAssetsAsDataUri);

    return this.ExportToStandaloneHtmlPackage(deck, blockResultsByBlockId, user, {
      ...options,
      EmbedAssetsAsDataUri: mergedAssets,
    });
  }

  public async DownloadStandaloneHtmlAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.html',
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: StandaloneHtmlExportOptions,
  ): Promise<StandaloneHtmlExportPackage> {
    const pkg = await this.ExportToStandaloneHtmlPackageAsync(deck, blockResultsByBlockId, user, options);
    this.checkDownloadAccess(options);
    this.triggerOfflineHtmlDownload(pkg.Html, fileName);
    return pkg;
  }

  public async ResolveOfflineAssetsAsDataUris(
    deck: SlideDeckSpec,
    options?: ResolveOfflineAssetsOptions,
  ): Promise<Map<string, string>> {
    return CoreResolveOfflineAssetsAsDataUris(deck, options);
  }

  public InspectPptxArchiveBinaryEntries(pptxBytes: Uint8Array): Map<string, Uint8Array> {
    return CoreInspectPptxArchiveBinaryEntries(pptxBytes);
  }

  public InspectPptxArchiveEntries(pptxBytes: Uint8Array): Map<string, string> {
    return CoreInspectPptxArchiveEntries(pptxBytes);
  }

  public BuildPrintableDeckHtml(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = false,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    return AssemblePrintableSlideDeckHtml(
      this.printableParts(deck, blockResultsByBlockId, includeSpeakerNotes, user, options),
    );
  }

  public ExportPrintablePdf(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = false,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    const parts = this.printableParts(deck, blockResultsByBlockId, includeSpeakerNotes, user, options);
    const iframe = PrintHtmlInSandboxedIframe(parts.BodyHtml, {
      Title: parts.Title,
      TrustedPrintCss: parts.Css,
      AbortOnAssetFailure: true,
      OnReadinessOutcome: options?.OnReadinessOutcome,
    });
    if (!iframe) options?.OnReadinessOutcome?.('timeout');
    return AssemblePrintableSlideDeckHtml(parts);
  }

  private printableParts(
    deck: SlideDeckSpec,
    results: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes: boolean,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ) {
    const context = this.prepareFrozenDeckForExport(deck, results, user, options);
    // BuildPrintableSlideDeckParts expands the projected deck before constructing the sandbox pages.
    return BuildPrintableSlideDeckParts(
      context.FrozenDeck, options?.IncludeSpeakerNotes ?? includeSpeakerNotes,
      context.Verification.PreProjectedBlockIds, context.Verification,
    );
  }

  private checkDownloadAccess(options?: FileExportOptions): void {
    if (options?.BeforeDownload && !options.BeforeDownload()) {
      throw new Error('Slide export cancelled because access changed.');
    }
  }

  /** Verify and project once, including the Markdown mirror. Never return raw source snapshots. */
  private prepareFrozenDeckForExport(
    deck: SlideDeckSpec,
    results: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: ExportAuthorization,
  ): PreparedDeckExportContext {
    const viewer = this.resolveViewerContextUser(user, options?.ContextUser, options?.Provider);
    const provider = options?.Provider;
    const host = options?.HostArtifactID?.trim();
    const keys = options?.VerifiedSnapshotKeys ?? (host ? this.collectHostKeys(deck, results, host, options) : undefined);
    // A previously executed frozen result is never itself a guest grant. Retain explicit negatives.
    const executions = new Map([...results].filter(([, result]) =>
      result.Mode === 'Live' || result.AccessDenied || result.FrozenMetadata?.SnapshotVerified === false ||
      result.FrozenSnapshot?.SnapshotVerified === false));
    const prepared = PrepareSlideDeckForExport(deck, executions, {
      ExportedBy: user, HostArtifactID: host, VerifiedSnapshotKeys: keys,
      VerifiedBlockIds: options?.VerifiedBlockIds, DeniedBlockIds: options?.DeniedBlockIds,
      ContextUser: viewer, Provider: provider,
      // Avoid the runtime's global provider fallback when the scoped provider is unavailable.
      HostAdapter: viewer && provider
        ? SlideDeckEngine.Instance.GetHostAdapter()
        : { ProjectFrozenSnapshotForViewer: DefaultProjectFrozenSnapshotForViewer },
    });
    return { ...prepared, Verification: { ...prepared.Verification, ContextUser: viewer, Provider: provider } };
  }

  private collectHostKeys(
    deck: SlideDeckSpec, results: ReadonlyMap<string, DocumentBlockExecutionResult>,
    host: string, options?: ExportAuthorization,
  ): Set<string> {
    const keys = new Set<string>();
    const counts = IndexSlideBlockOccurrences(deck);
    const collab = options?.CollaborationService ?? this.collabService ?? new DocumentCollaborationService();
    for (const slide of deck.Slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        const result = SlideBlockResult(results, counts, slide, region, block);
        if (collab.IsFrozenSnapshotVerified(block, result, host)) {
          keys.add(DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(block, host));
        }
      }
    }
    return keys;
  }

  private collectRasterizedBlockDataUrisForHtml(
    slides: readonly SlideSpec[],
    prepared: PreparedDeckExportContext,
    options?: StandaloneHtmlExportOptions,
  ): Map<string, string> {
    const dataUris = new Map<string, string>();
    const deck = prepared.FrozenDeck;
    const counts = IndexSlideBlockOccurrences(deck);
    const theme = { Primary: deck.Theme.PrimaryColor, Accent: deck.Theme.AccentColor };
    const images = options?.RasterizedImagesByBlockId;
    for (const slide of slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        // Ordinary charts always retain their projected SVG, including negative points and gaps.
        if (block.Kind !== 'Artifact' || HasSlideChartConfiguration(block)) continue;
        const kind = this.diagramKind(block);
        if (kind !== 'whiteboard' && kind !== 'diagram' && kind !== 'mermaid') continue;
        const key = SlideBlockOccurrenceKey(slide, region, block);
        if (counts.get(key) !== 1) continue;
        const check = VerifyAndProjectFrozenBlockForExport(slide, region, block, prepared.Verification);
        if (!check.Verified || !check.FlsAllowed || !check.Snapshot || check.FlsScrubbedColumns) continue;
        const explicit = images?.get(key) ?? (counts.get(block.BlockID) === 1 ? images?.get(block.BlockID) : undefined);
        const png = explicit ?? this.rasterizeWhiteboard({ ...block, FrozenSnapshot: check.Snapshot }, theme);
        const uri = png && EncodePngBytesToDataUri(png);
        if (uri) dataUris.set(key, uri);
      }
    }
    return dataUris;
  }

  private diagramKind(block: DocumentBlockSpec): string {
    const type = block.FrozenSnapshot?.ArtifactTypeSnapshot ?? block.ArtifactType;
    return typeof type === 'string' ? type.trim().toLowerCase() : '';
  }

  private rasterizeWhiteboard(block: DocumentBlockSpec, theme: { Primary?: string; Accent?: string }): Uint8Array | null {
    if (block.Kind !== 'Artifact' || this.diagramKind(block) !== 'whiteboard' || HasSlideChartConfiguration(block)) return null;
    return RasterizeBlockDiagramToPng({ ...block, ArtifactType: 'Whiteboard' }, theme);
  }

  private resolveViewerContextUser(
    user?: { ID: string; Name: string } | UserInfo | null,
    explicitContextUser?: UserInfo | null,
    provider?: IMetadataProvider | null,
  ): UserInfo | null {
    if (explicitContextUser !== undefined) {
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

  private triggerOfflineHtmlDownload(html: string, fileName: string): void {
    const trimmedName = (fileName || 'presentation.html').trim() || 'presentation.html';
    const normalizedName = trimmedName.toLowerCase().endsWith('.html') ? trimmedName : `${trimmedName}.html`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    this.triggerBlobDownload(blob, normalizedName);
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
