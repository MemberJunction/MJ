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
  BuildSafeZipArchive,
  ComputeSlideGeometry,
  ExtractSafeZipArchive,
  IsProtectedDiagramArtifactBlock,
  LogicalPxToEmu,
  NormalizeProtectedDiagramLeafType,
  ProjectDiagramForFreeze,
  RenderProjectedFrozenSceneToFallbackPng,
  RenderProjectedFrozenSceneToSvg,
  ResolveSlideTokens,
  SlideBlockOccurrenceKey,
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

/** Minimum width/height (EMU) for an embedded slide diagram picture shape. */
const MIN_SLIDE_DIAGRAM_EXT_EMU = 457200; // 0.5 in floor prevents degenerate zero-size OOXML transforms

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
    const verification = VerifyProtectedDiagramFrozenBlock(block, options?.HostArtifactID);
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

function fitSceneBoundsInsideRegionEmu(
  regionX: number,
  regionY: number,
  regionCx: number,
  regionCy: number,
  scene: ProjectedFrozenDiagramScene,
): { x: number; y: number; cx: number; cy: number } {
  const safeRegionCx = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.round(regionCx));
  const safeRegionCy = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.round(regionCy));
  const sceneW = Math.max(1, scene.Bounds.Width);
  const sceneH = Math.max(1, scene.Bounds.Height);
  const scale = Math.min(safeRegionCx / sceneW, safeRegionCy / sceneH);
  const fittedCx = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.min(safeRegionCx, Math.round(sceneW * scale)));
  const fittedCy = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.min(safeRegionCy, Math.round(sceneH * scale)));
  const centeredX = Math.round(regionX + (safeRegionCx - fittedCx) / 2);
  const centeredY = Math.round(regionY + (safeRegionCy - fittedCy) / 2);
  return { x: centeredX, y: centeredY, cx: fittedCx, cy: fittedCy };
}

/**
 * Augments an exported `.pptx` archive with verified OOXML vector SVG media (`ppt/media/diagram-vector-N.svg`
 * + `<asvg:svgBlip>` relationship + legible structural PNG fallback) positioned strictly within each
 * slide region's computed bounds (replacing placeholder shapes in-place so multiple diagrams never overlap).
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
    slide.Regions.some((region) => region.Kind === 'mj-block' && region.BlockSpec && IsProtectedDiagramArtifactBlock(region.BlockSpec)),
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
      if (region.Kind !== 'mj-block' || !region.BlockSpec || !IsProtectedDiagramArtifactBlock(region.BlockSpec)) {
        return;
      }
      const frozenBlock = region.BlockSpec;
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
          throw new Error(resolution.BlockedReason || `Unverified frozen Diagram/Workflow snapshot on slide ${slideIdx + 1}.`);
        }
        return;
      }
      if (!resolution.SvgMarkup || !resolution.Scene) {
        return;
      }

      svgCounter++;
      const svgFileName = `diagram-vector-${svgCounter}.svg`;
      const pngFileName = `diagram-vector-${svgCounter}.png`;
      const svgRelId = `rIdDiagSvg${slideIdx + 1}_${svgCounter}`;
      const pngRelId = `rIdDiagPng${slideIdx + 1}_${svgCounter}`;

      entries.set(`ppt/media/${svgFileName}`, encoder.encode(resolution.SvgMarkup));
      entries.set(`ppt/media/${pngFileName}`, BuildOoxmlSvgFallbackPng(resolution.Scene));
      newRels.push(
        `<Relationship Id="${svgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${svgFileName}"/>`,
        `<Relationship Id="${pngRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${pngFileName}"/>`,
      );

      const descr = escapeXmlAttr(
        `${resolution.Scene.SourceType} (${resolution.Scene.Primitives.PageName || resolution.Scene.PageID}): ${resolution.SummaryLines.join(' | ')}`,
      );
      const fallbackRect = geometry.Regions[regionIdx]?.ContentBounds ?? { X: 48, Y: 144, Width: 864, Height: 480 };
      let regionX = LogicalPxToEmu(fallbackRect.X);
      let regionY = LogicalPxToEmu(fallbackRect.Y);
      let regionCx = LogicalPxToEmu(fallbackRect.Width);
      let regionCy = LogicalPxToEmu(fallbackRect.Height);
      let shapeId = 7000 + slideIdx * 100 + regionIdx;

      // Replace the native placeholder shape for this exact region slot in-place when present so
      // bounds match the slide layout exactly and no stale placeholder text remains behind the SVG.
      let replacedInPlace = false;
      const slotPattern = new RegExp(
        `<p:(sp|graphicFrame)>([\\s\\S]*?<p:cNvPr id="(\\d+)" name="MJBlock-${regionIdx}(?:-0)?"\\s*\\/>[\\s\\S]*?)<\\/p:\\1>`,
      );
      const slotMatch = slotPattern.exec(slideXml);
      if (slotMatch) {
        shapeId = Number(slotMatch[3]) || shapeId;
        const xfrmMatch = /<a:off x="(\d+)" y="(\d+)"\s*\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\s*\/>/.exec(slotMatch[2]);
        if (xfrmMatch) {
          regionX = Number(xfrmMatch[1]);
          regionY = Number(xfrmMatch[2]);
          regionCx = Number(xfrmMatch[3]);
          regionCy = Number(xfrmMatch[4]);
        }
        const fitted = fitSceneBoundsInsideRegionEmu(regionX, regionY, regionCx, regionCy, resolution.Scene);
        const picXml = buildOoxmlSvgPictureXml(
          shapeId,
          escapeXmlAttr(effectiveBlock.Title || region.Label || resolution.Scene.SourceType),
          descr,
          pngRelId,
          svgRelId,
          fitted.x,
          fitted.y,
          fitted.cx,
          fitted.cy,
        );
        slideXml = slideXml.replace(slotMatch[0], () => picXml);
        replacedInPlace = true;
      }

      if (!replacedInPlace) {
        const fitted = fitSceneBoundsInsideRegionEmu(regionX, regionY, regionCx, regionCy, resolution.Scene);
        appendedShapes.push(
          buildOoxmlSvgPictureXml(
            shapeId,
            escapeXmlAttr(effectiveBlock.Title || region.Label || resolution.Scene.SourceType),
            descr,
            pngRelId,
            svgRelId,
            fitted.x,
            fitted.y,
            fitted.cx,
            fitted.cy,
          ),
        );
      }
      mutated = true;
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

function buildOoxmlSvgPictureXml(
  id: number,
  name: string,
  descr: string,
  fallbackPngRelId: string,
  svgRelId: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
): string {
  return (
    `<p:pic>` +
    `<p:nvPicPr>` +
    `<p:cNvPr id="${id}" name="${name}" descr="${descr}"/>` +
    `<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>` +
    `<p:nvPr/>` +
    `</p:nvPicPr>` +
    `<p:blipFill>` +
    `<a:blip r:embed="${fallbackPngRelId}">` +
    `<a:extLst>` +
    `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
    `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRelId}"/>` +
    `</a:ext>` +
    `</a:extLst>` +
    `</a:blip>` +
    `<a:stretch><a:fillRect/></a:stretch>` +
    `</p:blipFill>` +
    `<p:spPr>` +
    `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</p:spPr>` +
    `</p:pic>`
  );
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
