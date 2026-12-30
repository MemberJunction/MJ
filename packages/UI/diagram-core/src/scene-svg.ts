/**
 * Pure L0 standalone SVG renderer consuming an immutable `DiagramScene`.
 *
 * Emits stylesheet-free, escaped SVG 1.1 markup with concrete resolved colors,
 * validated portable font stacks, exact scene paths, markers, badges, and
 * restricted card placeholders (never exposing viewer-resolved card data).
 */
import { BuildDiagramScene, type BuildDiagramSceneOptions, type DiagramScene, type DiagramSceneAnnotation, type DiagramSceneBadge, type DiagramSceneCardSlot, type DiagramSceneEdge, type DiagramSceneGroup, type DiagramSceneNode } from './scene.js';
import type { DiagramScenePath, DiagramSceneTextRun } from './scene-geometry.js';
import {
    AssertConcreteCssColor,
    ResolveDiagramExportTheme,
    ValidateDiagramFontStack,
    ValidateResolvedDiagramTheme,
    type DiagramResolvedTheme,
    type DiagramThemeResolutionOptions,
} from './theme.js';
import type { DiagramDocument, DiagramEdgeLineStyle, DiagramPage } from './types.js';

/** Dashed edge stroke dasharray pattern matching interactive and detached renderers. */
const DASHED_STROKE_ARRAY = '7 4';
/** Dotted edge stroke dasharray pattern matching interactive and detached renderers. */
const DOTTED_STROKE_ARRAY = '2.5 3.5';
/** Default font size rounding precision multiplier for SVG coordinates. */
const COORD_PRECISION = 100; // Two decimal places in SVG coordinates prevent floating-point noise.

/** Options for rendering a pre-built `DiagramScene` into standalone SVG markup. */
export interface DiagramSceneSvgOptions {
    /** Optional prefix for internal `<clipPath>` IDs to avoid collisions when embedding multiple SVGs. */
    ClipPathPrefix?: string;
    /** Include explicit `width` and `height` attributes on the root `<svg>` (default `true`). */
    IncludeDimensions?: boolean;
}

/** Options for `ExportDiagramSceneToSvg`, combining theme resolution, scene building, and SVG serialization. */
export interface DiagramSceneSvgExportOptions extends BuildDiagramSceneOptions, DiagramSceneSvgOptions {
    PageID?: string;
    Theme?: DiagramResolvedTheme;
    ThemeOptions?: DiagramThemeResolutionOptions;
}

const r2 = (n: number): number => Math.round(n * COORD_PRECISION) / COORD_PRECISION;

function escapeXml(value: string): string {
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(value)) {
        throw new Error('Diagram text contains a character unsupported by XML 1.0');
    }
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function assertConcretePaint(color: string, path: string): string {
    if (color === 'none') return 'none';
    return AssertConcreteCssColor(color, path);
}

function resolveLineDashArray(style: DiagramEdgeLineStyle): string | undefined {
    if (style === 'dashed') return DASHED_STROKE_ARRAY;
    if (style === 'dotted') return DOTTED_STROKE_ARRAY;
    return undefined;
}

function textAnchorForAlign(align: DiagramSceneTextRun['Align']): 'start' | 'middle' | 'end' {
    if (align === 'center') return 'middle';
    if (align === 'right') return 'end';
    return 'start';
}

function renderScenePath(path: DiagramScenePath, diagnosticPrefix: string): string {
    const fill = assertConcretePaint(path.Fill, `${diagnosticPrefix}.Fill`);
    const stroke = path.StrokeWidth > 0 ? assertConcretePaint(path.Stroke, `${diagnosticPrefix}.Stroke`) : 'none';
    const attrs: string[] = [
        `d="${escapeXml(path.PathD)}"`,
        `fill="${escapeXml(fill)}"`,
    ];
    if (path.FillOpacity !== undefined && path.FillOpacity < 1) {
        attrs.push(`fill-opacity="${r2(path.FillOpacity)}"`);
    }
    attrs.push(`stroke="${escapeXml(stroke)}"`);
    if (stroke !== 'none') {
        attrs.push(`stroke-width="${r2(path.StrokeWidth)}"`);
        if (path.StrokeDasharray) attrs.push(`stroke-dasharray="${escapeXml(path.StrokeDasharray)}"`);
        if (path.StrokeLinecap) attrs.push(`stroke-linecap="${path.StrokeLinecap}"`);
        if (path.StrokeLinejoin) attrs.push(`stroke-linejoin="${path.StrokeLinejoin}"`);
    }
    return `<path ${attrs.join(' ')}/>`;
}

function renderSceneTextRun(run: DiagramSceneTextRun, diagnosticPrefix: string): string {
    const fill = AssertConcreteCssColor(run.Color, `${diagnosticPrefix}.Color`);
    const font = ValidateDiagramFontStack(run.FontFamily, {}, `${diagnosticPrefix}.FontFamily`).Stack;
    const anchor = textAnchorForAlign(run.Align);
    return (
        `<text x="${r2(run.X)}" y="${r2(run.Y)}" text-anchor="${anchor}" ` +
        `font-family="${escapeXml(font)}" font-size="${r2(run.FontSize)}" ` +
        `font-weight="${run.FontWeight}" fill="${escapeXml(fill)}">${escapeXml(run.Text)}</text>`
    );
}

function renderSceneCardSlot(slot: DiagramSceneCardSlot): string {
    const fill = AssertConcreteCssColor(slot.Fill, `CardSlot.${slot.OwnerID}.Fill`);
    const border = AssertConcreteCssColor(slot.Border, `CardSlot.${slot.OwnerID}.Border`);
    const { X, Y, Width, Height } = slot.Bounds;
    const parts: string[] = [
        `<g data-card-slot="${escapeXml(slot.OwnerID)}" data-card-kind="${escapeXml(slot.CardKind)}">`,
        `<rect x="${r2(X)}" y="${r2(Y)}" width="${r2(Width)}" height="${r2(Height)}" rx="${r2(slot.BorderRadius)}" fill="${escapeXml(fill)}" stroke="${escapeXml(border)}" stroke-width="1"/>`,
        ...slot.PlaceholderRuns.map((run, idx) => renderSceneTextRun(run, `CardSlot.${slot.OwnerID}.Text[${idx}]`)),
        '</g>',
    ];
    return parts.join('');
}

function renderSceneBadge(badge: DiagramSceneBadge, ownerID: string, index: number): string {
    const fill = AssertConcreteCssColor(badge.Fill, `Node.${ownerID}.Badge[${index}].Fill`);
    const border = AssertConcreteCssColor(badge.Border, `Node.${ownerID}.Badge[${index}].Border`);
    const { X, Y, Width, Height } = badge.Bounds;
    return (
        `<rect x="${r2(X)}" y="${r2(Y)}" width="${r2(Width)}" height="${r2(Height)}" ` +
        `rx="${r2(badge.BorderRadius)}" fill="${escapeXml(fill)}" stroke="${escapeXml(border)}" stroke-width="1"/>` +
        renderSceneTextRun(badge.TextRun, `Node.${ownerID}.Badge[${index}].Text`)
    );
}

function renderSceneGroup(group: DiagramSceneGroup): string {
    const parts: string[] = [
        `<g data-group-id="${escapeXml(group.ID)}" data-group-kind="${escapeXml(group.Kind)}">`,
        ...group.Paths.map((p, i) => renderScenePath(p, `Group.${group.ID}.Path[${i}]`)),
        ...group.TextRuns.map((t, i) => renderSceneTextRun(t, `Group.${group.ID}.Text[${i}]`)),
        '</g>',
    ];
    return parts.join('');
}

function renderSceneEdge(edge: DiagramSceneEdge): string {
    const stroke = AssertConcreteCssColor(edge.Color, `Edge.${edge.ID}.Color`);
    const dash = resolveLineDashArray(edge.LineStyle);
    const strokePath: DiagramScenePath = {
        PathD: edge.LinePathD || edge.PathD,
        Fill: 'none',
        Stroke: stroke,
        StrokeWidth: edge.StrokeWidth,
        StrokeDasharray: dash,
        StrokeLinecap: 'round',
        StrokeLinejoin: 'round',
    };
    const parts: string[] = [
        `<g data-edge-id="${escapeXml(edge.ID)}">`,
        renderScenePath(strokePath, `Edge.${edge.ID}.Stroke`),
    ];
    if (edge.StartMarker) {
        parts.push(...edge.StartMarker.Paths.map((p, i) => renderScenePath(p, `Edge.${edge.ID}.StartMarker[${i}]`)));
    }
    if (edge.EndMarker) {
        parts.push(...edge.EndMarker.Paths.map((p, i) => renderScenePath(p, `Edge.${edge.ID}.EndMarker[${i}]`)));
    }
    if (edge.LabelBounds && edge.LabelRuns.length > 0) {
        const lb = edge.LabelBounds;
        const fill = AssertConcreteCssColor(edge.LabelFill ?? '#ffffff', `Edge.${edge.ID}.LabelFill`);
        const border = AssertConcreteCssColor(edge.LabelBorder ?? stroke, `Edge.${edge.ID}.LabelBorder`);
        const rx = r2(Math.min(14, lb.Height / 2));
        parts.push(
            `<rect x="${r2(lb.X)}" y="${r2(lb.Y)}" width="${r2(lb.Width)}" height="${r2(lb.Height)}" rx="${rx}" fill="${escapeXml(fill)}" stroke="${escapeXml(border)}" stroke-width="1.2"/>`,
            ...edge.LabelRuns.map((r, i) => renderSceneTextRun(r, `Edge.${edge.ID}.Label[${i}]`)),
        );
    }
    parts.push('</g>');
    return parts.join('');
}

function renderSceneNode(node: DiagramSceneNode): string {
    const parts: string[] = [
        `<g data-node-id="${escapeXml(node.ID)}" data-node-kind="${escapeXml(node.Kind)}">`,
        ...node.Paths.map((p, i) => renderScenePath(p, `Node.${node.ID}.Path[${i}]`)),
        ...node.TextRuns.map((t, i) => renderSceneTextRun(t, `Node.${node.ID}.Text[${i}]`)),
        ...node.SubtitleRuns.map((t, i) => renderSceneTextRun(t, `Node.${node.ID}.Subtitle[${i}]`)),
        ...node.Badges.map((b, i) => renderSceneBadge(b, node.ID, i)),
    ];
    if (node.CardSlot) {
        parts.push(renderSceneCardSlot(node.CardSlot));
    }
    parts.push('</g>');
    return parts.join('');
}

function renderSceneAnnotation(annotation: DiagramSceneAnnotation): string {
    const parts: string[] = [
        `<g data-annotation-id="${escapeXml(annotation.ID)}" data-annotation-kind="${escapeXml(annotation.Kind)}">`,
        ...annotation.Paths.map((p, i) => renderScenePath(p, `Annotation.${annotation.ID}.Path[${i}]`)),
        ...annotation.TextRuns.map((t, i) => renderSceneTextRun(t, `Annotation.${annotation.ID}.Text[${i}]`)),
    ];
    if (annotation.CardSlot) {
        parts.push(renderSceneCardSlot(annotation.CardSlot));
    }
    parts.push('</g>');
    return parts.join('');
}

/**
 * Serializes a concrete `DiagramScene` into a self-contained, stylesheet-free SVG string.
 * Rejects unresolved CSS variables, `currentColor`, `url()`, and unsafe font stacks.
 */
export function RenderDiagramSceneToSvg(scene: DiagramScene, options?: DiagramSceneSvgOptions): string {
    ValidateResolvedDiagramTheme(scene.Theme);
    const background = AssertConcreteCssColor(scene.Background, 'Scene.Background');
    const vb = scene.ViewBox;
    const includeDims = options?.IncludeDimensions !== false;
    const dimAttrs = includeDims ? ` width="${r2(vb.Width)}" height="${r2(vb.Height)}"` : '';
    const clipPrefix = (options?.ClipPathPrefix ?? 'mj-scene').replace(/[^a-zA-Z0-9_-]/g, '-');
    const clipId = `${clipPrefix}-clip`;

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r2(vb.X)} ${r2(vb.Y)} ${r2(vb.Width)} ${r2(vb.Height)}"${dimAttrs} role="img" aria-label="${escapeXml(scene.Title)}" data-diagram-id="${escapeXml(scene.DocumentID)}" data-page-id="${escapeXml(scene.PageID)}" data-appearance="${scene.Appearance}">`,
        `<title>${escapeXml(scene.Title)}</title>`,
    ];
    if (scene.ClipToPage) {
        const cr = scene.ClipRect;
        parts.push(
            `<defs><clipPath id="${escapeXml(clipId)}"><rect x="${r2(cr.X)}" y="${r2(cr.Y)}" width="${r2(cr.Width)}" height="${r2(cr.Height)}"/></clipPath></defs>`,
        );
    }
    parts.push(
        `<rect x="${r2(vb.X)}" y="${r2(vb.Y)}" width="${r2(vb.Width)}" height="${r2(vb.Height)}" fill="${escapeXml(background)}"/>`,
    );

    const contentParts: string[] = [];
    for (const item of scene.PaintOrder) {
        if (item.Kind === 'group') {
            const group = scene.Groups[item.Index];
            if (group) contentParts.push(renderSceneGroup(group));
        } else if (item.Kind === 'edge') {
            const edge = scene.Edges[item.Index];
            if (edge) contentParts.push(renderSceneEdge(edge));
        } else if (item.Kind === 'node') {
            const node = scene.Nodes[item.Index];
            if (node) contentParts.push(renderSceneNode(node));
        } else if (item.Kind === 'annotation') {
            const ann = scene.Annotations[item.Index];
            if (ann) contentParts.push(renderSceneAnnotation(ann));
        }
    }

    if (scene.ClipToPage) {
        parts.push(`<g clip-path="url(#${escapeXml(clipId)})">`, ...contentParts, '</g>');
    } else {
        parts.push(...contentParts);
    }
    parts.push('</svg>');
    return parts.join('\n');
}

/**
 * Resolves theme, builds the immutable `DiagramScene` for the target page, and
 * emits a self-contained stylesheet-free standalone SVG string.
 */
export function ExportDiagramSceneToSvg(
    doc: DiagramDocument,
    options?: DiagramSceneSvgExportOptions,
    page?: DiagramPage,
): string {
    const theme = options?.Theme ?? ResolveDiagramExportTheme({
        ThemeBinding: doc.Theme,
        ...options?.ThemeOptions,
    });
    const scene = BuildDiagramScene(doc, page ?? options?.PageID, theme, options);
    return RenderDiagramSceneToSvg(scene, options);
}
