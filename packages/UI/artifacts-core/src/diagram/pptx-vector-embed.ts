/**
 * Pure L0 OOXML `.pptx` vector diagram embedding helpers (§2.7.3, §3.3).
 *
 * Replaces individual `MJBlock-N` / `InlineBlock-N-M` placeholder shapes inside slide XML
 * without crossing shape boundaries (preserving slide titles, subtitles, narrative prose,
 * card containers, and footers intact) and embeds verified standalone SVG (`<asvg:svgBlip>`)
 * alongside a legible 480x300 PNG companion fallback.
 */

import { UuidsEqual } from '../common/uuid.js';
import {
    IsProtectedDiagramArtifactBlock,
    type DocumentBlockSpec,
} from '../docs/document-blocks.js';
import { BuildSafeZipArchive, ExtractSafeZipArchive } from '../office/office-zip-util.js';
import { GetSlideRegionBlocks } from '../slides/slide-block-occurrences.js';
import { ComputeSlideGeometry, LogicalPxToEmu } from '../slides/slide-geometry.js';
import { ExpandSlidesForOverflowSafeOutput } from '../slides/slide-overflow.js';
import { ResolveSlideTokens } from '../slides/slide-visual-tokens.js';
import {
    NormalizeProtectedDiagramLeafType,
    RenderProjectedFrozenSceneToSvg,
    ValidateProjectedFrozenDiagramScene,
    type ProjectedFrozenDiagramScene,
    type ProtectedDiagramLeafType,
} from './project-for-freeze.js';
import { RenderProjectedFrozenSceneToFallbackPng } from './scene-fallback-png.js';
import type { SlideDeckPptxExportOptions } from '../slides/slide-deck-pptx-engine.js';
import type {
    FrozenBlockExportVerificationResult,
    SlideDeckSpec,
    SlideRegionSpec,
    SlideSpec,
} from '../slides/slide-deck-engine.js';

/** Minimum width/height (EMU) for an embedded slide diagram picture shape. */
const MIN_SLIDE_DIAGRAM_EXT_EMU = 457_200; // 0.5 in floor prevents degenerate zero-size OOXML transforms

/** Maximum node labels included in an accessible picture description attribute. */
const MAX_PICTURE_DESCR_LABELS = 8; // Keeps OOXML cNvPr descr attributes concise and screen-reader friendly

/** Bounding box in OOXML English Metric Units (EMU). */
export interface PptxEmuBounds {
    X: number;
    Y: number;
    Cx: number;
    Cy: number;
}

/** Single matched `<p:sp>` or `<p:graphicFrame>` element inside a slide `<p:spTree>`. */
export interface MatchedPptxSlideShape {
    FullElement: string;
    TagName: 'p:sp' | 'p:graphicFrame';
    ShapeId: number;
    Name: string;
    Bounds: PptxEmuBounds | null;
}

/** Options for emitting an OOXML `<p:pic>` carrying both PNG companion and SVG vector blip. */
export interface OoxmlSvgPictureXmlParams {
    ShapeId: number;
    Name: string;
    Descr: string;
    PngRelId: string;
    SvgRelId: string;
    X: number;
    Y: number;
    Cx: number;
    Cy: number;
}

function escapeXmlAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Computes a deterministic, valid OOXML relationship ID for an embedded slide diagram SVG slot
 * so callers can detect whether a slot has already been augmented without duplicating shapes.
 */
export function BuildSlideDiagramSvgRelId(slideIdx: number, regionIdx: number, blockIdx: number): string {
    return `rIdDiagSvg${slideIdx + 1}_r${regionIdx}_b${blockIdx}`;
}

/**
 * Computes the matching OOXML relationship ID for the PNG companion of a slide diagram slot.
 */
export function BuildSlideDiagramPngRelId(slideIdx: number, regionIdx: number, blockIdx: number): string {
    return `rIdDiagPng${slideIdx + 1}_r${regionIdx}_b${blockIdx}`;
}

/**
 * Fits a projected scene's aspect ratio strictly inside a slide region's EMU bounding box,
 * centered horizontally and vertically without ever overflowing the target region.
 */
export function FitDiagramSceneBoundsInEmu(
    regionX: number,
    regionY: number,
    regionCx: number,
    regionCy: number,
    scene: ProjectedFrozenDiagramScene,
): PptxEmuBounds {
    const safeRegionCx = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.round(regionCx));
    const safeRegionCy = Math.max(MIN_SLIDE_DIAGRAM_EXT_EMU, Math.round(regionCy));
    const sceneW = Math.max(1, scene.Bounds.Width);
    const sceneH = Math.max(1, scene.Bounds.Height);
    const scale = Math.min(safeRegionCx / sceneW, safeRegionCy / sceneH);
    const fittedCx = Math.max(
        Math.min(MIN_SLIDE_DIAGRAM_EXT_EMU, safeRegionCx),
        Math.min(safeRegionCx, Math.round(sceneW * scale)),
    );
    const fittedCy = Math.max(
        Math.min(MIN_SLIDE_DIAGRAM_EXT_EMU, safeRegionCy),
        Math.min(safeRegionCy, Math.round(sceneH * scale)),
    );
    const centeredX = Math.round(regionX + (safeRegionCx - fittedCx) / 2);
    const centeredY = Math.round(regionY + (safeRegionCy - fittedCy) / 2);
    return { X: centeredX, Y: centeredY, Cx: fittedCx, Cy: fittedCy };
}

/**
 * Builds an OOXML `<p:pic>` element with `<a:blip r:embed="PngRelId">` and the PowerPoint 2016+
 * `<asvg:svgBlip r:embed="SvgRelId"/>` vector extension positioned at `(X, Y, Cx, Cy)` EMU.
 */
export function BuildOoxmlSvgPictureXml(params: OoxmlSvgPictureXmlParams): string {
    return (
        `<p:pic>` +
        `<p:nvPicPr>` +
        `<p:cNvPr id="${params.ShapeId}" name="${escapeXmlAttr(params.Name)}" descr="${escapeXmlAttr(params.Descr)}"/>` +
        `<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>` +
        `<p:nvPr/>` +
        `</p:nvPicPr>` +
        `<p:blipFill>` +
        `<a:blip r:embed="${params.PngRelId}">` +
        `<a:extLst>` +
        `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
        `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${params.SvgRelId}"/>` +
        `</a:ext>` +
        `</a:extLst>` +
        `</a:blip>` +
        `<a:stretch><a:fillRect/></a:stretch>` +
        `</p:blipFill>` +
        `<p:spPr>` +
        `<a:xfrm><a:off x="${params.X}" y="${params.Y}"/><a:ext cx="${params.Cx}" cy="${params.Cy}"/></a:xfrm>` +
        `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
        `</p:spPr>` +
        `</p:pic>`
    );
}

/**
 * Finds the matching closing tag index for a `<p:sp>` or `<p:graphicFrame>` opening tag using
 * explicit nesting depth tracking so a match can NEVER cross into adjacent sibling shapes.
 */
function findBalancedElementEnd(xml: string, openTagEnd: number, tagName: 'p:sp' | 'p:graphicFrame'): number {
    const tokenRe = new RegExp(`<(\\/?)${tagName}(?=[\\s/>])[^>]*>`, 'g');
    tokenRe.lastIndex = openTagEnd;
    let depth = 1;
    let token: RegExpExecArray | null;
    while ((token = tokenRe.exec(xml)) !== null) {
        const isClosing = token[1] === '/';
        const isSelfClosing = !isClosing && token[0].endsWith('/>');
        if (isSelfClosing) {
            continue;
        }
        depth += isClosing ? -1 : 1;
        if (depth === 0) {
            return tokenRe.lastIndex;
        }
    }
    return -1;
}

function extractShapeCNvPr(elementXml: string): { ShapeId: number; Name: string } | null {
    const tagMatch = /<p:cNvPr\b([^>]*)\/?>/.exec(elementXml);
    if (!tagMatch) {
        return null;
    }
    const attrs = tagMatch[1];
    const idMatch = /\bid="(\d+)"/.exec(attrs);
    const nameMatch = /\bname="([^"]*)"/.exec(attrs);
    if (!idMatch || !nameMatch) {
        return null;
    }
    return { ShapeId: Number(idMatch[1]), Name: nameMatch[1] };
}

function extractShapeBounds(elementXml: string): PptxEmuBounds | null {
    const xfrmMatch =
        /<a:off\s+x="(-?\d+)"\s+y="(-?\d+)"\s*\/>\s*<a:ext\s+cx="(\d+)"\s+cy="(\d+)"\s*\/>/.exec(elementXml);
    if (!xfrmMatch) {
        return null;
    }
    return {
        X: Number(xfrmMatch[1]),
        Y: Number(xfrmMatch[2]),
        Cx: Number(xfrmMatch[3]),
        Cy: Number(xfrmMatch[4]),
    };
}

/**
 * Replaces the single `<p:sp>` or `<p:graphicFrame>` element in `slideXml` whose `<p:cNvPr name="..."/>`
 * matches `slotNameRegex`, leaving every preceding and succeeding shape (titles, subtitles, narrative
 * text regions, card backgrounds, and footers) untouched.
 */
export function ReplacePptxSlideShapeByName(
    slideXml: string,
    slotNameRegex: RegExp,
    buildReplacement: (matched: MatchedPptxSlideShape) => string | null,
): { Xml: string; Replaced: boolean } {
    const openRe = /<p:(sp|graphicFrame)(?=[\s/>])[^>]*>/g;
    let cursor = 0;
    let out = '';
    let replaced = false;

    while (cursor < slideXml.length) {
        openRe.lastIndex = cursor;
        const openMatch = openRe.exec(slideXml);
        if (!openMatch) {
            out += slideXml.slice(cursor);
            break;
        }
        const openStart = openMatch.index;
        const openEnd = openRe.lastIndex;
        const tagName = `p:${openMatch[1]}` as 'p:sp' | 'p:graphicFrame';

        if (openMatch[0].endsWith('/>')) {
            out += slideXml.slice(cursor, openEnd);
            cursor = openEnd;
            continue;
        }

        const closeEnd = findBalancedElementEnd(slideXml, openEnd, tagName);
        if (closeEnd < 0) {
            out += slideXml.slice(cursor);
            break;
        }

        const elementXml = slideXml.slice(openStart, closeEnd);
        const cNvPr = extractShapeCNvPr(elementXml);
        if (!replaced && cNvPr && slotNameRegex.test(cNvPr.Name)) {
            const replacement = buildReplacement({
                FullElement: elementXml,
                TagName: tagName,
                ShapeId: cNvPr.ShapeId,
                Name: cNvPr.Name,
                Bounds: extractShapeBounds(elementXml),
            });
            if (replacement !== null) {
                out += slideXml.slice(cursor, openStart) + replacement;
                cursor = closeEnd;
                replaced = true;
                continue;
            }
        }

        out += slideXml.slice(cursor, closeEnd);
        cursor = closeEnd;
    }

    return { Xml: replaced ? out : slideXml, Replaced: replaced };
}

function buildSceneDescr(scene: ProjectedFrozenDiagramScene, title?: string): string {
    const labels = scene.Nodes.map((n) => n.Label.trim())
        .filter((label) => label.length > 0)
        .slice(0, MAX_PICTURE_DESCR_LABELS);
    const labelSummary = labels.length > 0 ? ` | Labels: ${labels.join(', ')}` : '';
    const cardsSummary = scene.Cards.length > 0 ? ` | Cards: ${scene.Cards.length} Restricted card` : '';
    return `${scene.SourceType}: ${title || scene.Primitives.PageName || scene.PageID} (Page: ${scene.PageID}, Version: ${scene.SourceVersionID})${labelSummary}${cardsSummary}`;
}

function orderedExportSlides(deck: SlideDeckSpec, options?: SlideDeckPptxExportOptions): SlideSpec[] {
    const slides = deck.Slides.filter((slide) => options?.IncludeHiddenSlides || !slide.Hidden);
    const order = options?.PatchPageOrder;
    if (
        !order ||
        order.length !== slides.length ||
        order.some((page, i) => page.SlideID !== slides[i].SlideID)
    ) {
        return slides;
    }
    const indices = slides.map((_, i) => i).sort((a, b) => order[a].Position - order[b].Position);
    return indices.map((i) => slides[i]);
}

/**
 * Augments raw `.pptx` archive bytes emitted by `ExportDeckToPptxBytesInternal` with verified
 * OOXML vector SVG media (`ppt/media/diagram-vector-N.svg` + `<asvg:svgBlip>` + legible 480x300
 * PNG fallback) for every verified protected Diagram/Workflow block on each exported slide.
 *
 * Works both on the server (HMAC-verified snapshots) and in MJ Explorer (server-verified
 * `VerifiedSnapshotKeys` + pre-projected live scenes), failing closed for any unverified block.
 */
export function AugmentPptxBytesWithVerifiedDiagramVectorsL0(
    pptxBytes: Uint8Array,
    deck: SlideDeckSpec,
    options: SlideDeckPptxExportOptions | undefined,
    verifyBlock: (
        slide: SlideSpec,
        region: SlideRegionSpec,
        block: DocumentBlockSpec,
        opts: SlideDeckPptxExportOptions | undefined,
    ) => FrozenBlockExportVerificationResult,
): Uint8Array {
    const hasProtectedDiagram = deck.Slides.some((slide) =>
        slide.Regions.some((region) => GetSlideRegionBlocks(region).some((b) => IsProtectedDiagramArtifactBlock(b))),
    );
    if (!hasProtectedDiagram) {
        return pptxBytes;
    }

    const expanded = ExpandSlidesForOverflowSafeOutput(deck, { ...options, StrictOffline: true });
    const slides = orderedExportSlides(expanded, options);
    const entries = ExtractSafeZipArchive(pptxBytes);
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let mediaCounter = 0;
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
        const tokens = ResolveSlideTokens(slide, expanded.Theme, expanded.Master, { StrictOffline: true });
        const geometry = ComputeSlideGeometry(slide, expanded.AspectRatio, { Motif: tokens.Motif });
        const newRels: string[] = [];

        slide.Regions.forEach((region, regionIdx) => {
            const blocks = GetSlideRegionBlocks(region);
            blocks.forEach((block, blockIdx) => {
                if (!IsProtectedDiagramArtifactBlock(block)) {
                    return;
                }
                const svgRelId = BuildSlideDiagramSvgRelId(slideIdx, regionIdx, blockIdx);
                if (slideXml.includes(`r:embed="${svgRelId}"`)) {
                    return;
                }
                const check = verifyBlock(slide, region, block, options);
                if (!check.Verified || !check.FlsAllowed || !check.Snapshot?.ArtifactContentSnapshot?.trim()) {
                    return;
                }
                const leafType: ProtectedDiagramLeafType =
                    NormalizeProtectedDiagramLeafType(
                        check.Snapshot.ArtifactTypeSnapshot ?? block.ArtifactType,
                    ) ?? 'Diagram';
                const sceneCheck = ValidateProjectedFrozenDiagramScene(check.Snapshot.ArtifactContentSnapshot, {
                    SourceType: leafType,
                    SourceArtifactID: block.ArtifactID || undefined,
                    PageID: block.PageID ?? undefined,
                });
                if (!sceneCheck.Valid || !sceneCheck.Scene) {
                    return;
                }
                // Extra cross-check: if outer VersionID is pinned on a server-signed snapshot, match it.
                if (
                    block.VersionID &&
                    check.Snapshot.SnapshotContentHash?.startsWith('hmac-sha256:') &&
                    !UuidsEqual(block.VersionID, sceneCheck.Scene.SourceVersionID)
                ) {
                    return;
                }

                const scene = sceneCheck.Scene;
                const svgMarkup = RenderProjectedFrozenSceneToSvg(scene);
                const pngBytes = RenderProjectedFrozenSceneToFallbackPng(scene);
                mediaCounter++;
                while (
                    entries.has(`ppt/media/diagram-vector-${mediaCounter}.svg`) ||
                    entries.has(`ppt/media/diagram-vector-${mediaCounter}.png`)
                ) {
                    mediaCounter++;
                }
                const svgFileName = `diagram-vector-${mediaCounter}.svg`;
                const pngFileName = `diagram-vector-${mediaCounter}.png`;
                const pngRelId = BuildSlideDiagramPngRelId(slideIdx, regionIdx, blockIdx);

                const fallbackRect = geometry.Regions[regionIdx]?.ContentBounds ?? {
                    X: 48,
                    Y: 144,
                    Width: 864,
                    Height: 480,
                };
                const defaultX = LogicalPxToEmu(fallbackRect.X);
                const defaultY = LogicalPxToEmu(fallbackRect.Y);
                const defaultCx = LogicalPxToEmu(fallbackRect.Width);
                const defaultCy = LogicalPxToEmu(fallbackRect.Height);
                const fallbackShapeId = 7000 + slideIdx * 100 + regionIdx * 10 + blockIdx;

                const slotRegex =
                    blockIdx === 0
                        ? new RegExp(`^(?:MJBlock-${regionIdx}(?:-0)?|InlineBlock-${regionIdx}-0)$`)
                        : new RegExp(`^InlineBlock-${regionIdx}-${blockIdx}$`);

                const picName = block.Title || region.Label || scene.SourceType;
                const picDescr = buildSceneDescr(scene, block.Title || region.Label);

                const replaced = ReplacePptxSlideShapeByName(slideXml, slotRegex, (matched) => {
                    const bx = matched.Bounds?.X ?? defaultX;
                    const by = matched.Bounds?.Y ?? defaultY;
                    const bcx = matched.Bounds?.Cx ?? defaultCx;
                    const bcy = matched.Bounds?.Cy ?? defaultCy;
                    const fitted = FitDiagramSceneBoundsInEmu(bx, by, bcx, bcy, scene);
                    return BuildOoxmlSvgPictureXml({
                        ShapeId: matched.ShapeId || fallbackShapeId,
                        Name: picName,
                        Descr: picDescr,
                        PngRelId: pngRelId,
                        SvgRelId: svgRelId,
                        X: fitted.X,
                        Y: fitted.Y,
                        Cx: fitted.Cx,
                        Cy: fitted.Cy,
                    });
                });

                if (!replaced.Replaced) {
                    return;
                }

                slideXml = replaced.Xml;
                entries.set(`ppt/media/${svgFileName}`, encoder.encode(svgMarkup));
                entries.set(`ppt/media/${pngFileName}`, pngBytes);
                newRels.push(
                    `<Relationship Id="${svgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${svgFileName}"/>`,
                    `<Relationship Id="${pngRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${pngFileName}"/>`,
                );
                mutated = true;
            });
        });

        if (newRels.length > 0) {
            const updatedRels = relsXml.replace('</Relationships>', () => `${newRels.join('')}</Relationships>`);
            entries.set(slidePath, encoder.encode(slideXml));
            entries.set(relsPath, encoder.encode(updatedRels));
        }
    });

    if (!mutated) {
        return pptxBytes;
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

    return BuildSafeZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data })));
}
