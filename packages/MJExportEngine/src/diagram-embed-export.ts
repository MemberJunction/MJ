/**
 * @fileoverview Verified vector export helper for protected Diagram and Workflow embeds across
 * Docs (`.docx`, printable HTML), Slides (`.pptx`, printable HTML), and Sheets (`.xlsx`).
 *
 * Security & fidelity invariants (§2.7.3, §3.3, Pass 2B Patch 6):
 * - Frozen Diagram/Workflow blocks MUST verify with a bound `HostArtifactID` BEFORE rendering or export.
 *   Missing host identity, tampered selectors, invalid signatures, or malformed scenes fail closed.
 * - Live Diagram/Workflow blocks are projected through `ProjectDiagramForFreeze()` as the viewer so
 *   Workflow executable fields (`PromptText`, mappings, conditions) and live KPI card values never
 *   leak into detached exports.
 * - Existing chart/Whiteboard rasterization (`diagram-png-encoder.ts`) remains untouched.
 */

import {
  BuildFrozenSnapshotCacheKey,
  BuildOoxmlSvgPictureXml,
  BuildSafeZipArchive,
  BuildSlideDiagramPngRelId,
  BuildSlideDiagramSvgRelId,
  ComputeSlideGeometry,
  ExtractSafeZipArchive,
  FitDiagramSceneBoundsInEmu,
  GetSlideRegionBlocks,
  IsProtectedDiagramArtifactBlock,
  LogicalPxToEmu,
  NormalizeProtectedDiagramLeafType,
  ProjectDiagramForFreeze,
  RenderProjectedFrozenSceneToFallbackPng,
  RenderProjectedFrozenSceneToSvg,
  ReplacePptxSlideShapeByName,
  ResolveSlideTokens,
  SlideBlockOccurrenceKey,
  UuidsEqual,
  ValidateProjectedFrozenDiagramScene,
  VerifyProtectedDiagramFrozenBlock,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type ProjectedFrozenDiagramScene,
  type ProtectedDiagramLeafType,
  type SlideDeckSpec,
  type SlideRegionSpec,
  type SlideSpec,
} from '@memberjunction/artifacts-core';

/** Resolution status of a protected Diagram or Workflow embed during export. */
export type DiagramEmbedExportStatus =
  | 'not-diagram'
  | 'verified-vector'
  | 'projected-live'
  | 'unverified-blocked'
  | 'restricted';

/** Structured fidelity loss diagnostic emitted when a target cannot preserve full vector artwork. */
export interface DiagramEmbedFidelityLoss {
  Code: string;
  Message: string;
  BlockID?: string;
  ArtifactID?: string;
  PageID?: string;
}

/** Options controlling protected Diagram/Workflow embed verification and export. */
export interface DiagramEmbedExportOptions {
  /** Trusted host artifact ID required to verify host-bound frozen Diagram/Workflow snapshots. */
  HostArtifactID?: string | null;
  /** Optional server-verified host-bound snapshot keys (for browser-side callers without HMAC secret). */
  VerifiedSnapshotKeys?: ReadonlySet<string>;
  /** Optional additional verification predicate supplied by caller. */
  VerifyFrozenSnapshot?: (spec: DocumentBlockSpec) => boolean;
  /** Refuse export when verification fails or vector fidelity is lost without fallback opt-in. */
  Strict?: boolean;
  /**
   * Authored `Mode: 'Live'` protected Diagram/Workflow blocks captured from the original slide deck
   * BEFORE `PrepareSlideDeckForExport` converts live blocks into unsigned presentation snapshots.
   * Never populated for blocks authored as `Mode: 'Frozen'`.
   */
  OriginalLiveDiagramBlocks?: ReadonlyMap<string, DocumentBlockSpec>;
}

/** Output of resolving a single block for Diagram/Workflow export. */
export interface DiagramEmbedExportResolution {
  IsProtectedDiagram: boolean;
  Status: DiagramEmbedExportStatus;
  LeafType?: ProtectedDiagramLeafType;
  Scene?: ProjectedFrozenDiagramScene;
  SvgMarkup?: string;
  SummaryLines: string[];
  Warnings: string[];
  Losses: DiagramEmbedFidelityLoss[];
  BlockedReason?: string;
}

/** Explicit labeled structural fallback rendered when a host format is image-only or lacks SVG support. */
export interface DiagramStructuralFallback {
  Heading: string;
  Lines: string[];
  Warning: string;
  Loss: DiagramEmbedFidelityLoss;
}

/** Maximum number of node labels listed in an explicit structural text summary. */
const MAX_SUMMARY_LABEL_COUNT = 12; // Keeps structural fallback captions scannable without bloating exports

/**
 * Verifies frozen Diagram/Workflow snapshots (failing closed without a trusted `HostArtifactID`)
 * and projects live Diagram/Workflow viewer results through `ProjectDiagramForFreeze()` before
 * emitting standalone literal vector SVG (`RenderProjectedFrozenSceneToSvg`).
 */
export function ResolveProtectedDiagramEmbedForExport(
  block: DocumentBlockSpec,
  result: DocumentBlockExecutionResult | undefined,
  options?: DiagramEmbedExportOptions,
): DiagramEmbedExportResolution {
  if (!IsProtectedDiagramArtifactBlock(block)) {
    return {
      IsProtectedDiagram: false,
      Status: 'not-diagram',
      SummaryLines: [],
      Warnings: [],
      Losses: [],
    };
  }

  const leafType =
    NormalizeProtectedDiagramLeafType(block.FrozenSnapshot?.ArtifactTypeSnapshot ?? block.ArtifactType) ??
    'Diagram';

  if (block.Mode === 'Frozen') {
    const hostId = (options?.HostArtifactID ?? '').trim();
    const snap = block.FrozenSnapshot;
    const expectedCacheKey = hostId ? BuildFrozenSnapshotCacheKey(block, hostId) : '';
    const hasServerVerifiedKey = Boolean(
      hostId &&
      snap &&
      expectedCacheKey &&
      options?.VerifiedSnapshotKeys?.has(expectedCacheKey) &&
      snap.SecurityWarningAcknowledged === true &&
      typeof snap.SnapshotContentHash === 'string' &&
      snap.SnapshotContentHash.startsWith('hmac-sha256:') &&
      Boolean(snap.Binding?.ArtifactID && UuidsEqual(snap.Binding.ArtifactID, hostId)) &&
      snap.Columns.length === 0 &&
      snap.Rows.length === 0 &&
      snap.TotalRowCount === 0 &&
      Boolean(block.ArtifactID?.trim()) &&
      Boolean(typeof block.VersionID === 'string' && block.VersionID.trim()) &&
      Boolean(typeof block.PageID === 'string' && block.PageID.trim()),
    );
    const verification = hasServerVerifiedKey
      ? { Valid: true, ErrorMessage: undefined }
      : VerifyProtectedDiagramFrozenBlock(block, options?.HostArtifactID);
    const callerVerified = options?.VerifyFrozenSnapshot ? options.VerifyFrozenSnapshot(block) : true;
    if (!verification.Valid || !callerVerified) {
      const reason =
        verification.ErrorMessage ||
        'Unverified frozen Diagram/Workflow snapshot: host binding or signature verification failed.';
      return {
        IsProtectedDiagram: true,
        Status: 'unverified-blocked',
        LeafType: leafType,
        SummaryLines: [],
        Warnings: [reason],
        Losses: [
          {
            Code: 'UNVERIFIED_DIAGRAM_SNAPSHOT',
            Message: reason,
            BlockID: block.BlockID,
            ArtifactID: block.ArtifactID,
            PageID: block.PageID ?? undefined,
          },
        ],
        BlockedReason: reason,
      };
    }

    if (result?.AccessDenied) {
      const reason = result.ErrorMessage || 'Access denied for frozen Diagram/Workflow snapshot.';
      return {
        IsProtectedDiagram: true,
        Status: 'restricted',
        LeafType: leafType,
        SummaryLines: [],
        Warnings: [reason],
        Losses: [],
        BlockedReason: reason,
      };
    }

    const sceneJson = result?.ArtifactContent ?? block.FrozenSnapshot?.ArtifactContentSnapshot ?? '';
    if (!sceneJson.trim()) {
      const reason = 'Frozen Diagram/Workflow snapshot has no verified projected scene payload.';
      return {
        IsProtectedDiagram: true,
        Status: 'unverified-blocked',
        LeafType: leafType,
        SummaryLines: [],
        Warnings: [reason],
        Losses: [
          {
            Code: 'EMPTY_DIAGRAM_SCENE',
            Message: reason,
            BlockID: block.BlockID,
            ArtifactID: block.ArtifactID,
            PageID: block.PageID ?? undefined,
          },
        ],
        BlockedReason: reason,
      };
    }

    const scene = parseAndValidateScene(sceneJson, leafType, block);
    if (!scene) {
      const reason = 'Frozen Diagram/Workflow scene payload failed schema or selector validation.';
      return {
        IsProtectedDiagram: true,
        Status: 'unverified-blocked',
        LeafType: leafType,
        SummaryLines: [],
        Warnings: [reason],
        Losses: [
          {
            Code: 'INVALID_DIAGRAM_SCENE',
            Message: reason,
            BlockID: block.BlockID,
            ArtifactID: block.ArtifactID,
            PageID: block.PageID ?? undefined,
          },
        ],
        BlockedReason: reason,
      };
    }

    const svgMarkup = RenderProjectedFrozenSceneToSvg(scene);
    return {
      IsProtectedDiagram: true,
      Status: 'verified-vector',
      LeafType: scene.SourceType,
      Scene: scene,
      SvgMarkup: svgMarkup,
      SummaryLines: buildSceneSummaryLines(scene, block.Title),
      Warnings: [],
      Losses: [],
    };
  }

  // Live mode: require authorized viewer execution result and project through ProjectDiagramForFreeze().
  if (!result || result.AccessDenied || !result.Success) {
    const reason = result?.AccessDenied
      ? result.ErrorMessage || 'Access denied for live Diagram/Workflow embed.'
      : 'Live Diagram/Workflow result unavailable for export.';
    return {
      IsProtectedDiagram: true,
      Status: 'restricted',
      LeafType: leafType,
      SummaryLines: [],
      Warnings: [reason],
      Losses: [],
      BlockedReason: reason,
    };
  }

  const rawContent = (result.ArtifactContent ?? '').trim();
  if (!rawContent) {
    const reason = 'Live Diagram/Workflow result contained no scene or document content.';
    return {
      IsProtectedDiagram: true,
      Status: 'restricted',
      LeafType: leafType,
      SummaryLines: [],
      Warnings: [reason],
      Losses: [],
      BlockedReason: reason,
    };
  }

  // If the server already projected the live result into a ProjectedFrozenDiagramScene, validate it.
  const preProjected = parseAndValidateScene(rawContent, leafType, block);
  if (preProjected) {
    return {
      IsProtectedDiagram: true,
      Status: 'projected-live',
      LeafType: preProjected.SourceType,
      Scene: preProjected,
      SvgMarkup: RenderProjectedFrozenSceneToSvg(preProjected),
      SummaryLines: buildSceneSummaryLines(preProjected, block.Title),
      Warnings: [],
      Losses: [],
    };
  }

  // Otherwise project the live source document via ProjectDiagramForFreeze() so no Workflow secrets
  // or live KPI values can ever enter detached export outputs.
  try {
    const projected = ProjectDiagramForFreeze(rawContent, {
      SourceType: leafType,
      SourceArtifactID: block.ArtifactID || block.BlockID,
      SourceVersionID: block.VersionID || 'live-viewer-version',
      PageID: block.PageID ?? null,
      Appearance: 'light',
      Title: block.Title,
    });
    return {
      IsProtectedDiagram: true,
      Status: 'projected-live',
      LeafType: projected.SourceType,
      Scene: projected,
      SvgMarkup: RenderProjectedFrozenSceneToSvg(projected),
      SummaryLines: buildSceneSummaryLines(projected, block.Title),
      Warnings: [],
      Losses: [],
    };
  } catch (err) {
    const reason =
      err instanceof Error
        ? err.message
        : 'Failed to project live Diagram/Workflow content for export.';
    return {
      IsProtectedDiagram: true,
      Status: 'restricted',
      LeafType: leafType,
      SummaryLines: [],
      Warnings: [reason],
      Losses: [
        {
          Code: 'LIVE_DIAGRAM_PROJECTION_FAILED',
          Message: reason,
          BlockID: block.BlockID,
          ArtifactID: block.ArtifactID,
          PageID: block.PageID ?? undefined,
        },
      ],
      BlockedReason: reason,
    };
  }
}

/**
 * Builds an explicit, viewer-safe labeled structural fallback and fidelity loss entry for targets
 * that cannot natively preserve vector SVG artwork (or alongside OOXML SVG attachments).
 */
export function BuildLabeledDiagramStructuralFallback(
  resolution: DiagramEmbedExportResolution,
  targetFormat: 'docx' | 'pptx' | 'xlsx',
  block?: Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'Title' | 'PageID'>,
): DiagramStructuralFallback {
  const leaf = resolution.LeafType ?? 'Diagram';
  const scene = resolution.Scene;
  const heading = `${block?.Title || scene?.Primitives.PageName || leaf} (${leaf} · Page: ${scene?.PageID ?? block?.PageID ?? 'default'})`;
  const warning = `Explicit labeled fallback (${targetFormat.toUpperCase()}): vector ${leaf} artwork exported with structural summary.`;
  const loss: DiagramEmbedFidelityLoss = {
    Code: `${targetFormat.toUpperCase()}_DIAGRAM_STRUCTURAL_FALLBACK`,
    Message: warning,
    BlockID: block?.BlockID,
    ArtifactID: block?.ArtifactID ?? scene?.SourceArtifactID,
    PageID: scene?.PageID ?? block?.PageID ?? undefined,
  };
  return {
    Heading: heading,
    Lines: resolution.SummaryLines.length > 0 ? [...resolution.SummaryLines] : [heading],
    Warning: warning,
    Loss: loss,
  };
}

/**
 * Generates a legible structural PNG preview (480x300 showing rendered groups, connectors, shapes,
 * card masks, and labels) used as the OOXML `<a:blip>` raster companion alongside `<asvg:svgBlip>`.
 */
export function BuildOoxmlSvgFallbackPng(scene?: ProjectedFrozenDiagramScene | null): Uint8Array {
  return RenderProjectedFrozenSceneToFallbackPng(scene ?? null);
}

/**
 * Looks up an authored `Mode: 'Live'` protected Diagram/Workflow block captured prior to
 * `PrepareSlideDeckForExport` conversion. Authored `Mode: 'Frozen'` blocks never appear in this map.
 */
export function ResolveOriginalLiveSlideDiagramBlock(
  slide: SlideSpec,
  region: SlideRegionSpec,
  block: DocumentBlockSpec,
  originalLiveBlocks?: ReadonlyMap<string, DocumentBlockSpec>,
): DocumentBlockSpec | undefined {
  if (!originalLiveBlocks || originalLiveBlocks.size === 0) {
    return undefined;
  }
  const occKey = SlideBlockOccurrenceKey(slide, region, block);
  const direct =
    originalLiveBlocks.get(occKey) ??
    originalLiveBlocks.get(`${slide.SlideID}::${region.RegionID}::${block.BlockID}`);
  if (direct) {
    return direct;
  }
  // Handle overflow-split continuation slides (`<origSlideId>-cont-N`) using unique region+block key.
  return originalLiveBlocks.get(`region::${region.RegionID}::${block.BlockID}`);
}

/**
 * Augments an exported `.pptx` archive with verified OOXML vector SVG media (`ppt/media/diagram-vector-N.svg`
 * + `<asvg:svgBlip>` relationship + legible structural PNG fallback) positioned strictly within each
 * slide region's computed bounds (replacing ONLY the matched `MJBlock-N` / `InlineBlock-N-M` shape
 * in-place so titles, subtitles, sibling text regions, cards, and footers are preserved intact).
 * Unverified frozen Diagram/Workflow blocks are never embedded and produce explicit warnings
 * (or throw when `Strict: true`).
 */
export function AugmentPptxWithVerifiedDiagramVectors(
  pptxBytes: Uint8Array,
  slides: ReadonlyArray<SlideSpec>,
  frozenDeck: SlideDeckSpec,
  blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
  options?: DiagramEmbedExportOptions,
): { Bytes: Uint8Array; Warnings: string[]; Losses: DiagramEmbedFidelityLoss[] } {
  const warnings: string[] = [];
  const losses: DiagramEmbedFidelityLoss[] = [];
  const hasProtectedDiagram = slides.some((slide) =>
    slide.Regions.some((region) => GetSlideRegionBlocks(region).some((b) => IsProtectedDiagramArtifactBlock(b))),
  );
  if (!hasProtectedDiagram) {
    return { Bytes: pptxBytes, Warnings: warnings, Losses: losses };
  }

  const entries = ExtractSafeZipArchive(pptxBytes);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let svgCounter = 0;
  let mutated = false;

  slides.forEach((slide, slideIdx) => {
    const slidePath = `ppt/slides/slide${slideIdx + 1}.xml`;
    const relsPath = `ppt/slides/_rels/slide${slideIdx + 1}.xml.rels`;
    const slideRaw = entries.get(slidePath);
    const relsRaw = entries.get(relsPath);
    if (!slideRaw || !relsRaw) {
      return;
    }
    let slideXml = decoder.decode(slideRaw);
    const relsXml = decoder.decode(relsRaw);
    const tokens = ResolveSlideTokens(slide, frozenDeck.Theme, frozenDeck.Master, { StrictOffline: true });
    const geometry = ComputeSlideGeometry(slide, frozenDeck.AspectRatio, { Motif: tokens.Motif });
    const newRels: string[] = [];
    const appendedShapes: string[] = [];

    slide.Regions.forEach((region, regionIdx) => {
      const regionBlocks = GetSlideRegionBlocks(region);
      regionBlocks.forEach((frozenBlock, blockIdx) => {
        if (!IsProtectedDiagramArtifactBlock(frozenBlock)) {
          return;
        }
        const originalLive = ResolveOriginalLiveSlideDiagramBlock(
          slide,
          region,
          frozenBlock,
          options?.OriginalLiveDiagramBlocks,
        );
        const effectiveBlock = originalLive ?? frozenBlock;
        const occKey = SlideBlockOccurrenceKey(slide, region, effectiveBlock);
        const result = blockResultsByBlockId.get(occKey) ?? blockResultsByBlockId.get(effectiveBlock.BlockID);
        const resolution = ResolveProtectedDiagramEmbedForExport(effectiveBlock, result, options);
        warnings.push(...resolution.Warnings);
        losses.push(...resolution.Losses);

        if (resolution.Status === 'unverified-blocked') {
          if (options?.Strict) {
            throw new Error(
              resolution.BlockedReason || `Unverified frozen Diagram/Workflow snapshot on slide ${slideIdx + 1}.`,
            );
          }
          return;
        }
        if (!resolution.SvgMarkup || !resolution.Scene) {
          return;
        }

        const svgRelId = BuildSlideDiagramSvgRelId(slideIdx, regionIdx, blockIdx);
        // Skip if SlideDeckEngine.ExportDeckToPptxBytes already replaced this exact slot in-place.
        if (slideXml.includes(`r:embed="${svgRelId}"`)) {
          return;
        }

        svgCounter++;
        while (
          entries.has(`ppt/media/diagram-vector-${svgCounter}.svg`) ||
          entries.has(`ppt/media/diagram-vector-${svgCounter}.png`)
        ) {
          svgCounter++;
        }
        const svgFileName = `diagram-vector-${svgCounter}.svg`;
        const pngFileName = `diagram-vector-${svgCounter}.png`;
        const pngRelId = BuildSlideDiagramPngRelId(slideIdx, regionIdx, blockIdx);

        entries.set(`ppt/media/${svgFileName}`, encoder.encode(resolution.SvgMarkup));
        entries.set(`ppt/media/${pngFileName}`, BuildOoxmlSvgFallbackPng(resolution.Scene));
        newRels.push(
          `<Relationship Id="${svgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${svgFileName}"/>`,
          `<Relationship Id="${pngRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${pngFileName}"/>`,
        );

        const descr = `${resolution.Scene.SourceType} (${resolution.Scene.Primitives.PageName || resolution.Scene.PageID}): ${resolution.SummaryLines.join(' | ')}`;
        const picName = effectiveBlock.Title || region.Label || resolution.Scene.SourceType;
        const fallbackRect = geometry.Regions[regionIdx]?.ContentBounds ?? { X: 48, Y: 144, Width: 864, Height: 480 };
        const defaultX = LogicalPxToEmu(fallbackRect.X);
        const defaultY = LogicalPxToEmu(fallbackRect.Y);
        const defaultCx = LogicalPxToEmu(fallbackRect.Width);
        const defaultCy = LogicalPxToEmu(fallbackRect.Height);
        const defaultShapeId = 7000 + slideIdx * 100 + regionIdx * 10 + blockIdx;

        // Replace ONLY the exact placeholder shape for this region/block slot in-place so preceding
        // slide titles, subtitles, narrative text, cards, and footers are preserved intact.
        const slotRegex =
          blockIdx === 0
            ? new RegExp(`^(?:MJBlock-${regionIdx}(?:-0)?|InlineBlock-${regionIdx}-0)$`)
            : new RegExp(`^InlineBlock-${regionIdx}-${blockIdx}$`);
        const replaced = ReplacePptxSlideShapeByName(slideXml, slotRegex, (matched) => {
          const rx = matched.Bounds?.X ?? defaultX;
          const ry = matched.Bounds?.Y ?? defaultY;
          const rcx = matched.Bounds?.Cx ?? defaultCx;
          const rcy = matched.Bounds?.Cy ?? defaultCy;
          const fitted = FitDiagramSceneBoundsInEmu(rx, ry, rcx, rcy, resolution.Scene!);
          return BuildOoxmlSvgPictureXml({
            ShapeId: matched.ShapeId || defaultShapeId,
            Name: picName,
            Descr: descr,
            PngRelId: pngRelId,
            SvgRelId: svgRelId,
            X: fitted.X,
            Y: fitted.Y,
            Cx: fitted.Cx,
            Cy: fitted.Cy,
          });
        });

        if (replaced.Replaced) {
          slideXml = replaced.Xml;
        } else {
          const fitted = FitDiagramSceneBoundsInEmu(defaultX, defaultY, defaultCx, defaultCy, resolution.Scene);
          appendedShapes.push(
            BuildOoxmlSvgPictureXml({
              ShapeId: defaultShapeId,
              Name: picName,
              Descr: descr,
              PngRelId: pngRelId,
              SvgRelId: svgRelId,
              X: fitted.X,
              Y: fitted.Y,
              Cx: fitted.Cx,
              Cy: fitted.Cy,
            }),
          );
        }
        mutated = true;
      });
    });

    if (newRels.length > 0) {
      const updatedSlide =
        appendedShapes.length > 0
          ? slideXml.replace('</p:spTree>', () => `${appendedShapes.join('')}</p:spTree>`)
          : slideXml;
      const updatedRels = relsXml.replace('</Relationships>', () => `${newRels.join('')}</Relationships>`);
      entries.set(slidePath, encoder.encode(updatedSlide));
      entries.set(relsPath, encoder.encode(updatedRels));
    }
  });

  if (!mutated) {
    return { Bytes: pptxBytes, Warnings: warnings, Losses: losses };
  }

  const ctPath = '[Content_Types].xml';
  const ctRaw = entries.get(ctPath);
  if (ctRaw) {
    let ctXml = decoder.decode(ctRaw);
    if (!ctXml.includes('Extension="svg"')) {
      ctXml = ctXml.replace('</Types>', '<Default Extension="svg" ContentType="image/svg+xml"/></Types>');
    }
    if (!ctXml.includes('Extension="png"')) {
      ctXml = ctXml.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
    }
    entries.set(ctPath, encoder.encode(ctXml));
  }

  const rebuilt = BuildSafeZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data })));
  return { Bytes: rebuilt, Warnings: warnings, Losses: losses };
}

function parseAndValidateScene(
  jsonText: string,
  leafType: ProtectedDiagramLeafType,
  block: DocumentBlockSpec,
): ProjectedFrozenDiagramScene | null {
  try {
    const validation = ValidateProjectedFrozenDiagramScene(jsonText, {
      SourceType: leafType,
      SourceArtifactID: block.ArtifactID || undefined,
      SourceVersionID: block.Mode === 'Frozen' ? block.VersionID ?? undefined : undefined,
      PageID: block.PageID ?? undefined,
    });
    return validation.Valid && validation.Scene ? validation.Scene : null;
  } catch {
    return null;
  }
}

function buildSceneSummaryLines(scene: ProjectedFrozenDiagramScene, title?: string): string[] {
  const lines: string[] = [
    `${scene.SourceType}: ${title || scene.Primitives.PageName || scene.PageID} (Page: ${scene.PageID}, Version: ${scene.SourceVersionID})`,
    `Elements: ${scene.Nodes.length} shapes, ${scene.Edges.length} connectors, ${scene.Groups.length} groups`,
  ];
  const nodeLabels = scene.Nodes.map((n) => n.Label)
    .filter((label) => label.trim().length > 0)
    .slice(0, MAX_SUMMARY_LABEL_COUNT);
  if (nodeLabels.length > 0) {
    lines.push(`Labels: ${nodeLabels.join(', ')}`);
  }
  const maskedCount = scene.Cards.length;
  if (maskedCount > 0) {
    lines.push(`Cards: ${maskedCount} Restricted card placeholder(s)`);
  }
  return lines;
}
