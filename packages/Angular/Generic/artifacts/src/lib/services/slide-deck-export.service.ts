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
  BuildPrintableSlideDeckHtml,
  BuildPrintableSlideDeckParts,
  CopyEmbedAssetMap,
  EncodePngBytesToDataUri,
  InspectPptxArchiveBinaryEntries as CoreInspectPptxArchiveBinaryEntries,
  InspectPptxArchiveEntries as CoreInspectPptxArchiveEntries,
  ResolveDeckWithInlinePngLogo,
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
  type StandaloneHtmlDeckOptions,
} from '@memberjunction/core-entities';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from '@memberjunction/export-engine';
import { PrintHtmlInSandboxedIframe } from '../utils/html-sandbox.util';
import { DocumentCollaborationService } from './document-collaboration.service';

export type PptxExportPackage = CorePptxExportPackage;
export type ResolveOfflineAssetsOptions = CoreResolveOfflineAssetsOptions;
export type StandaloneHtmlExportPackage = CoreStandaloneHtmlExportPackage;

/** Optional configuration passed to {@link SlideDeckExportService.ExportToPptxPackage}. */
export interface PptxExportOptions {
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for Charts/Whiteboards (`§ 3.4`). */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** When `true`, includes slides marked `Hidden: true` with OpenXML `show="0"`; defaults to `false` (skips hidden slides). */
  IncludeHiddenSlides?: boolean;
  /** Optional set of already-authenticated block/region IDs passed through to `SlideDeckEngine.ExportDeckToPptxBytes`. */
  VerifiedBlockIds?: ReadonlySet<string>;
  /** Optional set of exact host-bound canonical snapshot keys authenticated on the server. */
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

/** Optional configuration passed to {@link SlideDeckExportService.ExportToStandaloneHtmlPackage}. */
export interface StandaloneHtmlExportOptions {
  /** When `true`, includes slides marked `Hidden: true`; defaults to `false`. */
  IncludeHiddenSlides?: boolean;
  /** When `true` (default), includes the toggleable presenter speaker notes drawer. */
  IncludeSpeakerNotes?: boolean;
  /** When `true` (default), omits external network URLs unless mapped to an inline base64 `data:image/...` entry. */
  StrictOffline?: boolean;
  /** Optional map of asset URLs -> safe inline base64 `data:image/...` URIs. */
  EmbedAssetsAsDataUri?: StandaloneHtmlDeckOptions['EmbedAssetsAsDataUri'];
  /** When `true` (default) in async methods, automatically fetches and inlines external brand logos and slide images. */
  AutoInlineExternalAssets?: boolean;
  /** Per-asset fetch timeout in milliseconds for async offline HTML export. */
  AssetFetchTimeoutMs?: number;
  /** Maximum byte size per fetched image for async offline HTML export. */
  MaxAssetBytes?: number;
  /** Optional `fetch` implementation override for deterministic unit testing. */
  AssetFetchImpl?: typeof fetch;
  /** Pre-rendered PNG bytes keyed by `DocumentBlockSpec.BlockID` for Charts/Whiteboards. */
  RasterizedImagesByBlockId?: ReadonlyMap<string, Uint8Array>;
  /** Optional set of already-authenticated block/region IDs. */
  VerifiedBlockIds?: ReadonlySet<string>;
  /** Optional set of exact host-bound canonical snapshot keys authenticated on the server. */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** Host artifact ID bound to this deck export. */
  HostArtifactID?: string | null;
  /** Optional collaboration service instance for host-bound frozen snapshot verification checks. */
  CollaborationService?: DocumentCollaborationService | null;
  /** Viewer user context for viewer-scoped FLS projection. */
  ContextUser?: UserInfo | null;
  /** Optional metadata provider used for viewer-scoped FLS projection. */
  Provider?: IMetadataProvider | null;
  /** Optional deterministic presentation date label rendered on the title slide. */
  PresentationDateLabel?: string;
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
    const includeHidden = Boolean(options?.IncludeHiddenSlides);
    const slides = includeHidden ? prepared.FrozenDeck.Slides : prepared.FrozenDeck.Slides.filter((s) => !s.Hidden);

    const engineBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(prepared.FrozenDeck, {
      IncludeHiddenSlides: includeHidden,
      VerifiedBlockIds: prepared.VerifiedBlockIds,
      VerifiedSnapshotKeys: prepared.VerifiedSnapshotKeys,
      HostArtifactID: prepared.HostArtifactId || undefined,
      ContextUser: prepared.ViewerUser,
      Provider: options?.Provider,
      PreProjectedBlockIds: prepared.PreProjectedBlockIds,
    });

    const bytes = AugmentPptxWithRasterMedia(
      engineBytes,
      slides,
      prepared.FrozenDeck,
      blockResultsByBlockId,
      {
        RasterizedImagesByBlockId: options?.RasterizedImagesByBlockId,
        RasterizeVisualBlock: (block, themeColors, liveResult) =>
          IsVisualDiagramOrChartBlock(block) ? RasterizeBlockDiagramToPng(block, themeColors, liveResult) : null,
      },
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

  public async ExportToPptxPackageAsync(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: PptxExportOptions,
  ): Promise<PptxExportPackage> {
    const deckWithLogo = await ResolveDeckWithInlinePngLogo(deck, options);
    return this.ExportToPptxPackage(deckWithLogo, blockResultsByBlockId, user, options);
  }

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
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    const { frozenDeck, originallyLiveBlockIds, viewerUser } = this.preparePrintableDeck(
      deck,
      blockResultsByBlockId,
      user,
      options,
    );
    return BuildPrintableSlideDeckHtml(frozenDeck, includeSpeakerNotes, originallyLiveBlockIds, {
      ProjectFrozenSnapshotForViewer: (block) =>
        DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
          block,
          viewerUser ?? null,
          options?.Provider,
        ),
    });
  }

  public ExportPrintablePdf(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): string {
    const { frozenDeck, originallyLiveBlockIds, viewerUser } = this.preparePrintableDeck(
      deck,
      blockResultsByBlockId,
      user,
      options,
    );
    const hooks = {
      ProjectFrozenSnapshotForViewer: (block: DocumentBlockSpec) =>
        DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
          block,
          viewerUser ?? null,
          options?.Provider,
        ),
    };
    const parts = BuildPrintableSlideDeckParts(frozenDeck, includeSpeakerNotes, originallyLiveBlockIds, hooks);
    PrintHtmlInSandboxedIframe(parts.BodyHtml, {
      Title: parts.Title,
      TrustedPrintCss: parts.Css,
    });
    return BuildPrintableSlideDeckHtml(frozenDeck, includeSpeakerNotes, originallyLiveBlockIds, hooks);
  }

  private preparePrintableDeck(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | UserInfo | null,
    options?: PrintableDeckExportOptions,
  ): {
    frozenDeck: SlideDeckSpec;
    originallyLiveBlockIds: Set<string>;
    viewerUser: UserInfo | null;
  } {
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
    const skipOfflineLiveProjectionIds = !viewerUser && !options?.Provider ? originallyLiveBlockIds : new Set<string>();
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
    return { frozenDeck, originallyLiveBlockIds: skipOfflineLiveProjectionIds, viewerUser };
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
          const isVerifiedFrozenResult =
            !wasOriginallyLive &&
            hostArtifactId.length > 0 &&
            collab.IsFrozenSnapshotVerified(block, blockResult, hostArtifactId);
          if (isFreshlyFrozenLiveResult || isVerifiedFrozenResult) {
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
          const dataUri = EncodePngBytesToDataUri(pngBytes);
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
