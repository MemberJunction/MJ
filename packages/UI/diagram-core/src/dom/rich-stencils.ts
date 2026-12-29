/**
 * L1 Vanilla DOM + SVG renderer for the complete diagram stencil set,
 * annotations (sticky, callout, label), nested shaded groups, and safe card host slots.
 *
 * Reuses L0 `BuildDiagramShapePaths` so DOM geometry matches `BuildDiagramScene`,
 * standalone SVG, PDF, and browser PNG outputs identically. Never renders raw HTML,
 * card source identifiers, parameters, or opaque host payloads into the DOM.
 */
import { CanonicalDiagramKey, DiagramIdSet } from '../ids.js';
import { CompareDiagramOrder, DiagramPaintComparator } from '../model-validation.js';
import { RESTRICTED_CARD_PLACEHOLDER_LABEL } from '../scene.js';
import {
    BuildDiagramShapePaths,
    ComputeShapeContentBoxes,
    ComputeTableBodyBox,
    type DiagramScenePath,
} from '../scene-geometry.js';
import type {
    DiagramAnnotation,
    DiagramBadge,
    DiagramCard,
    DiagramLayer,
    DiagramNode,
    DiagramRect,
    DiagramShapeKind,
} from '../types.js';
import { CreateHtmlElement, CreateSvgElement } from './dom-helpers.js';

/** Default fallback shape width (px) for miniature stencil rendering. */
const MIN_STENCIL_WIDTH_PX = 40; // Prevents degenerate SVG viewBox on very narrow shapes.
/** Default fallback shape height (px) for miniature stencil rendering. */
const MIN_STENCIL_HEIGHT_PX = 32; // Prevents degenerate SVG viewBox on very short shapes.
/** Palette glyph SVG width (px) matching `.mj-diagram-palette-glyph`. */
const PALETTE_GLYPH_WIDTH_PX = 22; // Compact 22x16 icon frame in the stencil palette sidebar.
/** Palette glyph SVG height (px) matching `.mj-diagram-palette-glyph`. */
const PALETTE_GLYPH_HEIGHT_PX = 16; // Compact 22x16 icon frame in the stencil palette sidebar.

/** Extended stencil kinds rendered directly through L0 `BuildDiagramShapePaths`. */
const RICH_STENCIL_SET: ReadonlySet<DiagramShapeKind> = new Set<DiagramShapeKind>([
    'subprocess',
    'data',
    'document',
    'actor',
    'manual-operation',
    'sticky',
    'callout',
    'page-reference',
    'lifeline',
    'table',
    'card',
]);

/** Safe host metadata passed to a card slot renderer (excludes ViewID/QueryID/Parameters). */
export interface DiagramCardSlotContext {
    OwnerID: string;
    OwnerKind: 'node' | 'annotation';
    CardKind: DiagramCard['Kind'];
    Display: DiagramCard['Display'];
}

/** Optional host callback that mounts a safe card display widget into a host-owned DOM slot. */
export type DiagramCardSlotRenderer = (slotContainer: HTMLElement, context: DiagramCardSlotContext) => void;

/** Render options passed to `RenderDiagramAnnotations`. */
export interface DiagramAnnotationRenderOptions {
    SelectedAnnotationIDs: DiagramIdSet;
    LockedLayerIDs?: DiagramIdSet;
    Layers?: readonly DiagramLayer[];
    ReadOnly: boolean;
    RenderCardSlot?: DiagramCardSlotRenderer;
}

/**
 * Sorts elements in canonical `DiagramPaintComparator` order and derives CSS `z-index`
 * values that strictly honor layer order first and per-layer `ZIndex` second.
 * On single-layer pages with integer `ZIndex` values, preserves integer `ZIndex` while
 * enforcing `DiagramPaintComparator` DOM order; across multiple layers or non-integer
 * `ZIndex` values, emits strictly increasing 1-based paint ranks.
 */
export function OrderDiagramDomElementsForPaint<T extends { ID: string; LayerID?: string; ZIndex?: number }>(
    items: readonly T[],
    kindRank: number,
    layers?: readonly DiagramLayer[],
): Array<{ Item: T; ZIndex: number | undefined }> {
    if (items.length === 0) return [];
    const orderedLayers = layers && layers.length > 0 ? [...layers].sort(CompareDiagramOrder) : [];
    const sorted =
        orderedLayers.length > 0
            ? [...items].sort((a, b) =>
                  DiagramPaintComparator(orderedLayers)({ item: a, rank: kindRank }, { item: b, rank: kindRank }),
              )
            : [...items];
    const hasNonIntegerZ = sorted.some((item) => item.ZIndex !== undefined && !Number.isInteger(item.ZIndex));
    const useDerivedRank = orderedLayers.length > 1 || hasNonIntegerZ;
    return sorted.map((item, idx) => ({
        Item: item,
        ZIndex: useDerivedRank ? idx + 1 : item.ZIndex,
    }));
}

/** Positions a DOM content or body container onto an L0 `ComputeShapeContentBoxes` rectangle. */
export function ApplySceneBoxStyle(el: HTMLElement, box: DiagramRect): void {
    el.style.left = `${box.X}px`;
    el.style.top = `${box.Y}px`;
    el.style.width = `${box.Width}px`;
    el.style.height = `${box.Height}px`;
}

/** Returns true when `kind` uses the extended scene-path stencil body renderer. */
export function IsRichStencilKind(kind: DiagramShapeKind): boolean {
    return RICH_STENCIL_SET.has(kind);
}

/** Creates an SVG element containing all scene paths from `BuildDiagramShapePaths` for a shape kind. */
export function CreateSceneBackedSvg(
    doc: Document,
    kind: DiagramShapeKind,
    width: number,
    height: number,
    options?: {
        FillToken?: string;
        BorderToken?: string;
        AccentToken?: string;
        HeaderFillToken?: string;
    },
): SVGSVGElement {
    const w = Math.max(MIN_STENCIL_WIDTH_PX, width);
    const h = Math.max(MIN_STENCIL_HEIGHT_PX, height);
    const svg = CreateSvgElement(doc, 'svg', {
        class: 'mj-diagram-stencil-bg',
        viewBox: `0 0 ${w} ${h}`,
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
    });
    const fill = options?.FillToken ?? 'var(--mj-bg-surface)';
    const border = options?.BorderToken ?? 'var(--mj-border-strong)';
    const accent = options?.AccentToken ?? 'var(--mj-diagram-accent, var(--mj-brand-primary))';
    const headerFill = options?.HeaderFillToken ?? 'var(--mj-bg-surface-card)';
    const paths = BuildDiagramShapePaths(kind, { X: 0, Y: 0, Width: w, Height: h }, fill, border, accent, headerFill);
    for (const scenePath of paths) {
        svg.appendChild(createSvgPathFromScene(doc, scenePath, kind));
    }
    return svg;
}

function createSvgPathFromScene(doc: Document, path: DiagramScenePath, kind: DiagramShapeKind): SVGPathElement {
    const roleClass =
        path.StrokeWidth <= 0
            ? `mj-diagram-stencil-shape-header mj-diagram-stencil-shape-header--${kind}`
            : path.Fill === 'none'
              ? `mj-diagram-stencil-shape-stroke mj-diagram-stencil-shape-stroke--${kind}`
              : `mj-diagram-stencil-shape-fill mj-diagram-stencil-shape-fill--${kind}`;
    const attrs: Record<string, string | number> = {
        class: roleClass,
        d: path.PathD,
        fill: path.Fill,
        stroke: path.StrokeWidth > 0 ? path.Stroke : 'none',
    };
    if (path.FillOpacity !== undefined && path.FillOpacity < 1) {
        attrs['fill-opacity'] = path.FillOpacity;
    }
    if (path.StrokeWidth > 0) {
        attrs['stroke-width'] = path.StrokeWidth;
        if (path.StrokeDasharray) attrs['stroke-dasharray'] = path.StrokeDasharray;
        if (path.StrokeLinecap) attrs['stroke-linecap'] = path.StrokeLinecap;
        if (path.StrokeLinejoin) attrs['stroke-linejoin'] = path.StrokeLinejoin;
    }
    return CreateSvgElement(doc, 'path', attrs);
}

/**
 * Renders a safe host card slot element. Never exposes `ViewID`, `QueryID`, `Parameters`,
 * `ArtifactID`, or raw HTML in the DOM.
 */

const cardSlotRendererIds = new WeakMap<DiagramCardSlotRenderer, number>();
let nextCardSlotRendererId = 1;
const annotationRenderSignatures = new WeakMap<HTMLElement, string>();

function getCardSlotRendererSignature(renderer: DiagramCardSlotRenderer | undefined): string {
    if (!renderer) return "none";
    let id = cardSlotRendererIds.get(renderer);
    if (id === undefined) {
        id = nextCardSlotRendererId++;
        cardSlotRendererIds.set(renderer, id);
    }
    return String(id);
}

function serializeStableCardValue(value: unknown): string {
    if (value === null || value === undefined || typeof value !== "object") {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return "[" + value.map((item) => serializeStableCardValue(item)).join(",") + "]";
    }
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + serializeStableCardValue(v)).join(",") + "}";
}

/**
 * Computes an in-memory invalidation signature for a diagram card slot including the
 * host renderer callback identity and the complete card reference. Keep this value in a
 * WeakMap rather than DOM attributes so raw ViewID/QueryID/ArtifactID values never leak.
 */
export function ComputeDiagramCardSignature(
    card: DiagramCard | undefined,
    renderCardSlot?: DiagramCardSlotRenderer,
): string {
    if (!card) return "none";
    return getCardSlotRendererSignature(renderCardSlot) + "|" + serializeStableCardValue(card);
}

export function RenderDiagramCardSlot(
    doc: Document,
    ownerID: string,
    ownerKind: 'node' | 'annotation',
    card: DiagramCard,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    const slot = CreateHtmlElement(doc, 'div', 'mj-diagram-card-slot');
    slot.dataset['cardSlot'] = ownerID;
    slot.dataset['cardOwnerKind'] = ownerKind;
    slot.dataset['cardKind'] = card.Kind;
    slot.dataset['cardDisplay'] = card.Display;
    if (renderCardSlot) {
        renderCardSlot(slot, {
            OwnerID: ownerID,
            OwnerKind: ownerKind,
            CardKind: card.Kind,
            Display: card.Display,
        });
    } else {
        slot.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-card-placeholder', RESTRICTED_CARD_PLACEHOLDER_LABEL));
    }
    return slot;
}

/**
 * Renders the `.mj-diagram-node-badges` pill row shared across all node stencil renderers
 * so DOM badge presentation stays in parity with L0 `BuildDiagramScene`.
 */
export function RenderDiagramNodeBadges(
    doc: Document,
    badges: readonly DiagramBadge[] | undefined,
): HTMLElement | null {
    if (!badges || badges.length === 0) return null;
    const badgesRow = CreateHtmlElement(doc, 'div', 'mj-diagram-node-badges');
    for (const badge of badges) {
        const tone = badge.Tone ? ` mj-diagram-badge--${badge.Tone}` : '';
        const text = badge.Value ? `${badge.Label}: ${badge.Value}` : badge.Label;
        badgesRow.appendChild(CreateHtmlElement(doc, 'span', `mj-diagram-badge${tone}`, text));
    }
    return badgesRow;
}

/**
 * Renders any SVG-backed stencil shape (`decision`, `database`, `note`, `subprocess`,
 * `data`, `document`, `actor`, `manual-operation`, `sticky`, `callout`, `page-reference`,
 * `lifeline`, `table`, `card`) using shared L0 `BuildDiagramShapePaths` vector geometry
 * and `ComputeShapeContentBoxes` text/card placement for exact parity with `BuildDiagramScene`.
 */
export function RenderSceneBackedStencilBody(
    doc: Document,
    node: DiagramNode,
    options?: {
        FillToken?: string;
        BorderToken?: string;
        RenderCardSlot?: DiagramCardSlotRenderer;
    },
): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'div', `mj-diagram-stencil-svg-wrap mj-diagram-stencil-svg-wrap--${node.Kind}`);
    const svg = CreateSceneBackedSvg(doc, node.Kind, node.Size.Width, node.Size.Height, {
        FillToken: options?.FillToken,
        BorderToken: options?.BorderToken,
    });
    const localRect: DiagramRect = { X: 0, Y: 0, Width: node.Size.Width, Height: node.Size.Height };
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(node.Kind, localRect, Boolean(node.Card));
    const content = CreateHtmlElement(
        doc,
        'div',
        `mj-diagram-stencil-content mj-diagram-stencil-content--positioned mj-diagram-stencil-content--${node.Kind}`,
    );
    ApplySceneBoxStyle(content, TextBox);
    content.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-title', node.Label));
    if (node.Subtitle) {
        content.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-subtitle', node.Subtitle));
    }
    if (node.Kind === 'page-reference' && node.TargetPageID) {
        const badge = CreateHtmlElement(doc, 'span', 'mj-diagram-badge mj-diagram-badge--brand', 'Page link');
        badge.dataset['targetPageId'] = node.TargetPageID;
        content.appendChild(badge);
    }

    const badgesRow = RenderDiagramNodeBadges(doc, node.Badges);
    const bodyBox =
        CardSlotBox ??
        (node.Kind === 'table' && badgesRow ? ComputeTableBodyBox(localRect) : undefined);

    if (bodyBox && (node.Card || badgesRow)) {
        const body = CreateHtmlElement(doc, 'div', `mj-diagram-stencil-body mj-diagram-stencil-body--${node.Kind}`);
        ApplySceneBoxStyle(body, bodyBox);
        if (node.Card) {
            body.appendChild(RenderDiagramCardSlot(doc, node.ID, 'node', node.Card, options?.RenderCardSlot));
        }
        if (badgesRow) {
            body.appendChild(badgesRow);
        }
        wrap.append(svg, content, body);
        return wrap;
    }

    if (badgesRow) {
        content.appendChild(badgesRow);
    }
    if (node.Card) {
        content.appendChild(RenderDiagramCardSlot(doc, node.ID, 'node', node.Card, options?.RenderCardSlot));
    }
    wrap.append(svg, content);
    return wrap;
}

/**
 * Renders any extended stencil shape (`subprocess`, `data`, `document`, `actor`,
 * `manual-operation`, `sticky`, `callout`, `page-reference`, `lifeline`, `table`, `card`)
 * using shared L0 `BuildDiagramShapePaths` vector geometry.
 */
export function RenderRichStencilBody(
    doc: Document,
    node: DiagramNode,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    const fillToken =
        node.Kind === 'sticky'
            ? 'var(--mj-status-warning-bg)'
            : node.Kind === 'callout'
              ? 'var(--mj-bg-surface-card)'
              : 'var(--mj-bg-surface)';
    return RenderSceneBackedStencilBody(doc, node, {
        FillToken: fillToken,
        RenderCardSlot: renderCardSlot,
    });
}

/**
 * Reconciles all diagram annotations (`sticky`, `callout`, `label`) into `layer`
 * in place by canonical ID so keyboard focus survives re-renders.
 */
export function RenderDiagramAnnotations(
    doc: Document,
    layer: HTMLElement,
    annotations: readonly DiagramAnnotation[],
    options: DiagramAnnotationRenderOptions,
): void {
    const existingByKey = new Map<string, HTMLElement>();
    for (const child of Array.from(layer.children)) {
        const el = child as HTMLElement;
        const id = el.dataset['annotationId'];
        if (id) existingByKey.set(CanonicalDiagramKey(id), el);
    }

    const paintOrdered = OrderDiagramDomElementsForPaint(annotations, 3, options.Layers);
    const activeKeys = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const { Item: ann, ZIndex: paintZIndex } of paintOrdered) {
        const key = CanonicalDiagramKey(ann.ID);
        activeKeys.add(key);
        const existing = existingByKey.get(key);
        if (existing) {
            updateAnnotationElement(doc, existing, ann, paintZIndex, options);
            ordered.push(existing);
        } else {
            const created = CreateHtmlElement(doc, 'div', 'mj-diagram-annotation');
            updateAnnotationElement(doc, created, ann, paintZIndex, options);
            ordered.push(created);
        }
    }

    for (const [key, el] of existingByKey.entries()) {
        if (!activeKeys.has(key)) el.remove();
    }
    for (let i = 0; i < ordered.length; i++) {
        const target = ordered[i]!;
        const current = layer.children[i];
        if (current !== target) layer.insertBefore(target, current ?? null);
    }
}

function updateAnnotationElement(
    doc: Document,
    el: HTMLElement,
    ann: DiagramAnnotation,
    paintZIndex: number | undefined,
    options: DiagramAnnotationRenderOptions,
): void {
    const selected = options.SelectedAnnotationIDs.Has(ann.ID);
    const locked = Boolean(ann.Locked || options.LockedLayerIDs?.Has(ann.LayerID));
    const tone = ann.Tone ?? (ann.Kind === 'sticky' ? 'warning' : 'neutral');
    const tinted = Boolean(ann.AccentColor?.trim());
    el.className = [
        'mj-diagram-annotation',
        `mj-diagram-annotation--${ann.Kind}`,
        `mj-diagram-annotation--tone-${tone}`,
        tinted ? 'mj-diagram-annotation--tinted' : '',
        selected ? 'mj-diagram-annotation--selected' : '',
        locked ? 'mj-diagram-annotation--locked' : '',
    ]
        .filter(Boolean)
        .join(' ');
    el.dataset['annotationId'] = ann.ID;
    el.dataset['annotationKind'] = ann.Kind;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-pressed', String(selected));
    el.setAttribute('aria-label', `${ann.Kind}: ${ann.Text}`);
    el.style.left = `${ann.Position.X}px`;
    el.style.top = `${ann.Position.Y}px`;
    el.style.width = `${ann.Size.Width}px`;
    el.style.height = `${ann.Size.Height}px`;
    if (paintZIndex !== undefined) el.style.zIndex = String(paintZIndex);
    else el.style.removeProperty('z-index');
    if (tinted) el.style.setProperty('--mj-diagram-annotation-accent', ann.AccentColor!.trim());
    else el.style.removeProperty('--mj-diagram-annotation-accent');

    const sig = JSON.stringify([
        ann.Kind,
        ann.Text,
        ann.Size.Width,
        ann.Size.Height,
        tone,
        ann.AccentColor ?? '',
        ComputeDiagramCardSignature(ann.Card, options.RenderCardSlot),
    ]);
    if (annotationRenderSignatures.get(el) !== sig || el.childElementCount === 0) {
        annotationRenderSignatures.set(el, sig);
        const body = buildAnnotationBody(doc, ann, options.RenderCardSlot);
        el.replaceChildren(body);
    }
}

function buildAnnotationBody(
    doc: Document,
    ann: DiagramAnnotation,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'div', `mj-diagram-annotation-body mj-diagram-annotation-body--${ann.Kind}`);
    if (ann.Kind === 'sticky' || ann.Kind === 'callout') {
        const hasAccent = Boolean(ann.AccentColor?.trim());
        const fillToken = hasAccent
            ? 'color-mix(in srgb, var(--mj-diagram-annotation-accent) 14%, var(--mj-bg-surface))'
            : ann.Kind === 'sticky'
              ? 'var(--mj-status-warning-bg)'
              : 'var(--mj-bg-surface-card)';
        const accentToken = hasAccent
            ? 'var(--mj-diagram-annotation-accent)'
            : ann.Kind === 'sticky'
              ? 'var(--mj-status-warning-border)'
              : 'var(--mj-border-strong)';
        wrap.appendChild(
            CreateSceneBackedSvg(doc, ann.Kind, ann.Size.Width, ann.Size.Height, {
                FillToken: fillToken,
                BorderToken: accentToken,
                AccentToken: accentToken,
            }),
        );
    }
    const localRect: DiagramRect = { X: 0, Y: 0, Width: ann.Size.Width, Height: ann.Size.Height };
    const shapeKind: DiagramShapeKind = ann.Kind === 'label' ? 'custom' : ann.Kind;
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(shapeKind, localRect, Boolean(ann.Card));
    const content = CreateHtmlElement(
        doc,
        'div',
        'mj-diagram-annotation-content mj-diagram-annotation-content--positioned',
    );
    ApplySceneBoxStyle(content, TextBox);
    content.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-annotation-text', ann.Text));
    if (ann.Card && CardSlotBox) {
        const body = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-body mj-diagram-stencil-body--annotation');
        ApplySceneBoxStyle(body, CardSlotBox);
        body.appendChild(RenderDiagramCardSlot(doc, ann.ID, 'annotation', ann.Card, renderCardSlot));
        wrap.append(content, body);
        return wrap;
    }
    if (ann.Card) {
        content.appendChild(RenderDiagramCardSlot(doc, ann.ID, 'annotation', ann.Card, renderCardSlot));
    }
    wrap.appendChild(content);
    return wrap;
}

/** Builds a compact vector stencil glyph for the palette sidebar using shared L0 shape paths. */
export function CreateRichStencilGlyph(doc: Document, kind: DiagramShapeKind): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'span', 'mj-diagram-palette-glyph');
    const svg = CreateSvgElement(doc, 'svg', {
        viewBox: `0 0 ${PALETTE_GLYPH_WIDTH_PX} ${PALETTE_GLYPH_HEIGHT_PX}`,
        width: PALETTE_GLYPH_WIDTH_PX,
        height: PALETTE_GLYPH_HEIGHT_PX,
        'aria-hidden': 'true',
    });
    const rect = { X: 1, Y: 1, Width: PALETTE_GLYPH_WIDTH_PX - 2, Height: PALETTE_GLYPH_HEIGHT_PX - 2 };
    if (kind === 'swimlane' || kind === 'group') {
        svg.appendChild(
            CreateSvgElement(doc, 'rect', {
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': 1.5,
                x: 1.5,
                y: 1.5,
                width: PALETTE_GLYPH_WIDTH_PX - 3,
                height: PALETTE_GLYPH_HEIGHT_PX - 3,
                rx: 2,
                ...(kind === 'group' ? { 'stroke-dasharray': '3 2' } : {}),
            }),
        );
        svg.appendChild(
            CreateSvgElement(doc, 'line', {
                stroke: 'currentColor',
                'stroke-width': 1.3,
                x1: 1.5,
                y1: 5.5,
                x2: PALETTE_GLYPH_WIDTH_PX - 1.5,
                y2: 5.5,
            }),
        );
    } else {
        const paths = BuildDiagramShapePaths(kind, rect, 'none', 'currentColor', 'currentColor', 'none');
        for (const p of paths) {
            if (p.Stroke === 'none' || p.StrokeWidth <= 0) continue;
            svg.appendChild(
                CreateSvgElement(doc, 'path', {
                    d: p.PathD,
                    fill: 'none',
                    stroke: 'currentColor',
                    'stroke-width': 1.4,
                    ...(p.StrokeDasharray ? { 'stroke-dasharray': '2 2' } : {}),
                }),
            );
        }
    }
    wrap.appendChild(svg);
    return wrap;
}
