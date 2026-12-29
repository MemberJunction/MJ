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
  ExtractSafeZipArchive,
  IsProtectedDiagramArtifactBlock,
  NormalizeProtectedDiagramLeafType,
  ProjectDiagramForFreeze,
  RenderProjectedFrozenSceneToSvg,
  ValidateProjectedFrozenDiagramScene,
  VerifyProtectedDiagramFrozenBlock,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type ProjectedFrozenDiagramScene,
  type ProtectedDiagramLeafType,
  type SlideDeckSpec,
  type SlideSpec,
} from '@memberjunction/artifacts-core';
import { EncodeRgbaToPng } from './diagram-png-encoder.js';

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

/** Dimensions (px) of the lightweight structural PNG fallback required alongside OOXML SVG blips. */
const OOXML_SVG_FALLBACK_WIDTH_PX = 24;
const OOXML_SVG_FALLBACK_HEIGHT_PX = 16;

/** Maximum number of node labels listed in an explicit structural text summary. */
const MAX_SUMMARY_LABEL_COUNT = 12;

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
  const heading = `${block?.Title || scene?.PageName || leaf} (${leaf} · Page: ${scene?.PageID ?? block?.PageID ?? 'default'})`;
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
 * Generates a compact neutral PNG placeholder used strictly as the OOXML `<a:blip>` raster
 * companion required by Word/PowerPoint alongside an `<asvg:svgBlip>` vector SVG part.
 */
export function BuildOoxmlSvgFallbackPng(): Uint8Array {
  const width = OOXML_SVG_FALLBACK_WIDTH_PX;
  const height = OOXML_SVG_FALLBACK_HEIGHT_PX;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      rgba[idx] = isBorder ? 148 : 248;
      rgba[idx + 1] = isBorder ? 163 : 250;
      rgba[idx + 2] = isBorder ? 184 : 252;
      rgba[idx + 3] = 255;
    }
  }
  return EncodeRgbaToPng(width, height, rgba);
}

/**
 * Augments an exported `.pptx` archive with verified OOXML vector SVG media (`ppt/media/diagram-N.svg`
 * + `<asvg:svgBlip>` relationship) for protected Diagram and Workflow slide regions.
 * Unverified frozen Diagram/Workflow blocks are never embedded and produce explicit warnings
 * (or throw when `Strict: true`).
 */
export function AugmentPptxWithVerifiedDiagramVectors(
  pptxBytes: Uint8Array,
  slides: ReadonlyArray<SlideSpec>,
  _frozenDeck: SlideDeckSpec,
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
  const fallbackPng = BuildOoxmlSvgFallbackPng();

  slides.forEach((slide, slideIdx) => {
    const slidePath = `ppt/slides/slide${slideIdx + 1}.xml`;
    const relsPath = `ppt/slides/_rels/slide${slideIdx + 1}.xml.rels`;
    const slideRaw = entries.get(slidePath);
    const relsRaw = entries.get(relsPath);
    if (!slideRaw || !relsRaw) {
      return;
    }
    const slideXml = decoder.decode(slideRaw);
    const relsXml = decoder.decode(relsRaw);
    const newRels: string[] = [];
    const newShapes: string[] = [];

    slide.Regions.forEach((region, regionIdx) => {
      if (region.Kind !== 'mj-block' || !region.BlockSpec || !IsProtectedDiagramArtifactBlock(region.BlockSpec)) {
        return;
      }
      const block = region.BlockSpec;
      const result = blockResultsByBlockId.get(block.BlockID);
      const resolution = ResolveProtectedDiagramEmbedForExport(block, result, options);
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
      entries.set(`ppt/media/${pngFileName}`, fallbackPng);
      newRels.push(
        `<Relationship Id="${svgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${svgFileName}"/>`,
        `<Relationship Id="${pngRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${pngFileName}"/>`,
      );

      const descr = escapeXmlAttr(
        `${resolution.Scene.SourceType} (${resolution.Scene.PageName || resolution.Scene.PageID}): ${resolution.SummaryLines.join(' | ')}`,
      );
      const shapeId = 7000 + slideIdx * 100 + regionIdx;
      const widthEmu = Math.max(914400, Math.round(resolution.Scene.Bounds.Width * 9525));
      const heightEmu = Math.max(914400, Math.round(resolution.Scene.Bounds.Height * 9525));
      const clampedW = Math.min(widthEmu, 8229600);
      const clampedH = Math.min(heightEmu, 4572000);
      newShapes.push(
        buildOoxmlSvgPictureXml(
          shapeId,
          escapeXmlAttr(block.Title || region.Label || resolution.Scene.SourceType),
          descr,
          pngRelId,
          svgRelId,
          457200,
          1371600,
          clampedW,
          clampedH,
        ),
      );
      mutated = true;
    });

    if (newShapes.length > 0) {
      const updatedSlide = slideXml.replace('</p:spTree>', () => `${newShapes.join('')}</p:spTree>`);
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
    `${scene.SourceType}: ${title || scene.PageName || scene.PageID} (Page: ${scene.PageID}, Version: ${scene.SourceVersionID})`,
    `Elements: ${scene.Nodes.length} shapes, ${scene.Edges.length} connectors, ${scene.Groups.length} groups`,
  ];
  const nodeLabels = scene.Nodes.map((n) => n.Label)
    .filter((label) => label.trim().length > 0)
    .slice(0, MAX_SUMMARY_LABEL_COUNT);
  if (nodeLabels.length > 0) {
    lines.push(`Labels: ${nodeLabels.join(', ')}`);
  }
  const maskedCount = scene.CardMasks.length;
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
