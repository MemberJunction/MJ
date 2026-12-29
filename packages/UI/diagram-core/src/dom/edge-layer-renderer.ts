/**
 * L1 SVG edge, marker, snap-guide, and collision-free label pill renderer for
 * `@memberjunction/diagram-core/dom`. Uses per-controller SVG marker prefixes so
 * multiple diagram instances on one page never collide on `<marker id="...">`.
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import type { DiagramRouteResult } from '../routing.js';
import type { DiagramEdge, DiagramMarkerKind, DiagramSnapGuide } from '../types.js';
import { CreateHtmlElement, CreateSvgElement } from './dom-helpers.js';

/** Render parameters passed to `RenderDiagramEdges`. */
export interface DiagramEdgeRenderOptions {
    MarkerPrefix: string;
    SelectedEdgeIDs: DiagramIdSet;
    PreviewPathD?: string | null;
    SnapGuides?: readonly DiagramSnapGuide[];
}

/**
 * Reconciles all routed edges into `svgLayer` and their label pills into `labelLayer`
 * in place by canonical edge ID so keyboard focus on edges and labels survives
 * selection, routing, and chrome re-renders.
 */
export function RenderDiagramEdges(
    doc: Document,
    svgLayer: SVGSVGElement,
    labelLayer: HTMLElement,
    edges: readonly DiagramEdge[],
    routes: DiagramIdMap<DiagramRouteResult>,
    options: DiagramEdgeRenderOptions,
): void {
    const defs = reconcileMarkerDefs(doc, svgLayer, options.MarkerPrefix);

    const existingGroupsByKey = new Map<string, SVGGElement>();
    let existingPreview: SVGPathElement | null = null;
    const existingSnapLines: SVGLineElement[] = [];

    for (const child of Array.from(svgLayer.children)) {
        if (child === defs) continue;
        if (child.tagName.toLowerCase() === 'g' && child.classList.contains('mj-diagram-edge-group')) {
            const edgeId = child.getAttribute('data-edge-id');
            if (edgeId) {
                existingGroupsByKey.set(CanonicalDiagramKey(edgeId), child as SVGGElement);
                continue;
            }
        }
        if (!existingPreview && child.tagName.toLowerCase() === 'path' && child.classList.contains('mj-diagram-edge-preview')) {
            existingPreview = child as SVGPathElement;
            continue;
        }
        if (child.tagName.toLowerCase() === 'line' && child.classList.contains('mj-diagram-snap-guide')) {
            existingSnapLines.push(child as SVGLineElement);
            continue;
        }
        child.remove();
    }

    const existingLabelsByKey = new Map<string, HTMLElement>();
    for (const child of Array.from(labelLayer.children)) {
        const el = child as HTMLElement;
        const edgeId = el.dataset['edgeId'];
        if (edgeId) {
            existingLabelsByKey.set(CanonicalDiagramKey(edgeId), el);
        } else {
            el.remove();
        }
    }

    const activeEdgeKeys = new Set<string>();
    const activeLabelKeys = new Set<string>();
    const orderedSvgChildren: Element[] = [defs];
    const orderedLabels: HTMLElement[] = [];

    for (const edge of edges) {
        if (edge.Hidden) continue;
        const route = routes.Get(edge.ID);
        if (!route) continue;
        const key = CanonicalDiagramKey(edge.ID);
        activeEdgeKeys.add(key);
        const selected = options.SelectedEdgeIDs.Has(edge.ID);

        const existingGroup = existingGroupsByKey.get(key);
        if (existingGroup) {
            updateEdgeGroup(doc, existingGroup, edge, route, selected, options.MarkerPrefix);
            orderedSvgChildren.push(existingGroup);
        } else {
            orderedSvgChildren.push(createEdgeGroup(doc, edge, route, selected, options.MarkerPrefix));
        }

        if (edge.Label) {
            activeLabelKeys.add(key);
            const existingLabel = existingLabelsByKey.get(key);
            if (existingLabel) {
                updateEdgeLabelElement(existingLabel, edge, route, selected);
                orderedLabels.push(existingLabel);
            } else {
                orderedLabels.push(createEdgeLabelElement(doc, edge, route, selected));
            }
        }
    }

    for (const [key, group] of existingGroupsByKey.entries()) {
        if (!activeEdgeKeys.has(key)) group.remove();
    }
    for (const [key, label] of existingLabelsByKey.entries()) {
        if (!activeLabelKeys.has(key)) label.remove();
    }

    if (options.PreviewPathD) {
        const previewEl =
            existingPreview ??
            CreateSvgElement(doc, 'path', {
                class: 'mj-diagram-edge-preview',
            });
        previewEl.setAttribute('d', options.PreviewPathD);
        previewEl.setAttribute('marker-end', `url(#${options.MarkerPrefix}-arrow-selected)`);
        orderedSvgChildren.push(previewEl);
    } else if (existingPreview) {
        existingPreview.remove();
    }

    const guides = options.SnapGuides ?? [];
    for (let i = 0; i < guides.length; i++) {
        const guide = guides[i]!;
        const line =
            existingSnapLines[i] ??
            CreateSvgElement(doc, 'line', {
                class: 'mj-diagram-snap-guide',
            });
        if (guide.Axis === 'vertical') {
            line.setAttribute('x1', String(guide.Coordinate));
            line.setAttribute('y1', String(guide.Start));
            line.setAttribute('x2', String(guide.Coordinate));
            line.setAttribute('y2', String(guide.End));
        } else {
            line.setAttribute('x1', String(guide.Start));
            line.setAttribute('y1', String(guide.Coordinate));
            line.setAttribute('x2', String(guide.End));
            line.setAttribute('y2', String(guide.Coordinate));
        }
        orderedSvgChildren.push(line);
    }
    for (let i = guides.length; i < existingSnapLines.length; i++) {
        existingSnapLines[i]!.remove();
    }

    reconcileChildOrder(svgLayer, orderedSvgChildren);
    reconcileChildOrder(labelLayer, orderedLabels);
}

function reconcileChildOrder(parent: Element, ordered: readonly Element[]): void {
    for (let i = 0; i < ordered.length; i++) {
        const target = ordered[i]!;
        const currentAtIdx = parent.children[i];
        if (currentAtIdx !== target) {
            parent.insertBefore(target, currentAtIdx ?? null);
        }
    }
}

function reconcileMarkerDefs(doc: Document, svgLayer: SVGSVGElement, prefix: string): SVGDefsElement {
    const existing = svgLayer.querySelector<SVGDefsElement>(':scope > defs[data-mj-marker-prefix]');
    if (existing && existing.getAttribute('data-mj-marker-prefix') === prefix) {
        return existing;
    }
    existing?.remove();
    const defs = ensureMarkerDefs(doc, prefix);
    defs.setAttribute('data-mj-marker-prefix', prefix);
    return defs;
}

function ensureMarkerDefs(doc: Document, prefix: string): SVGDefsElement {
    const defs = CreateSvgElement(doc, 'defs');
    const variants: Array<{ Suffix: string; Color: string }> = [
        { Suffix: '', Color: 'var(--mj-text-muted)' },
        { Suffix: '-selected', Color: 'var(--mj-brand-primary)' },
    ];
    for (const v of variants) {
        defs.appendChild(createArrowMarker(doc, `${prefix}-arrow${v.Suffix}`, v.Color));
        defs.appendChild(createOpenArrowMarker(doc, `${prefix}-open-arrow${v.Suffix}`, v.Color));
        defs.appendChild(createDiamondMarker(doc, `${prefix}-diamond${v.Suffix}`, v.Color));
        defs.appendChild(createCircleMarker(doc, `${prefix}-circle${v.Suffix}`, v.Color));
        defs.appendChild(createCrowOneMarker(doc, `${prefix}-one${v.Suffix}`, v.Color));
        defs.appendChild(createCrowZeroOneMarker(doc, `${prefix}-zero-or-one${v.Suffix}`, v.Color));
        defs.appendChild(createCrowOneManyMarker(doc, `${prefix}-one-or-many${v.Suffix}`, v.Color));
        defs.appendChild(createCrowZeroManyMarker(doc, `${prefix}-zero-or-many${v.Suffix}`, v.Color));
    }
    return defs;
}

function createArrowMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id,
        viewBox: '0 0 10 10',
        refX: 9,
        refY: 5,
        markerWidth: 8,
        markerHeight: 8,
        orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: color }));
    return m;
}

function createOpenArrowMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id,
        viewBox: '0 0 10 10',
        refX: 9,
        refY: 5,
        markerWidth: 8,
        markerHeight: 8,
        orient: 'auto-start-reverse',
    });
    m.appendChild(
        CreateSvgElement(doc, 'path', {
            d: 'M 1 1 L 9 5 L 1 9',
            fill: 'none',
            stroke: color,
            'stroke-width': 1.8,
            'stroke-linecap': 'round',
        }),
    );
    return m;
}

function createDiamondMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id,
        viewBox: '0 0 12 10',
        refX: 10,
        refY: 5,
        markerWidth: 9,
        markerHeight: 8,
        orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 1 5 L 6 1 L 11 5 L 6 9 z', fill: color }));
    return m;
}

function createCircleMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id,
        viewBox: '0 0 10 10',
        refX: 5,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        orient: 'auto',
    });
    m.appendChild(CreateSvgElement(doc, 'circle', { cx: 5, cy: 5, r: 3.5, fill: color }));
    return m;
}

function resolveMarkerAttr(prefix: string, kind: DiagramMarkerKind | undefined, isEnd: boolean, selected: boolean): string | null {
    const resolved: DiagramMarkerKind = kind ?? (isEnd ? 'arrow' : 'none');
    if (resolved === 'none') return null;
    return `url(#${prefix}-${resolved}${selected ? '-selected' : ''})`;
}

function createEdgeGroup(
    doc: Document,
    edge: DiagramEdge,
    route: DiagramRouteResult,
    selected: boolean,
    markerPrefix: string,
): SVGGElement {
    const group = CreateSvgElement(doc, 'g', {
        role: 'button',
        tabindex: 0,
    });
    const hitPath = CreateSvgElement(doc, 'path', { class: 'mj-diagram-edge-hit' });
    const visiblePath = CreateSvgElement(doc, 'path', { class: 'mj-diagram-edge-path' });
    group.append(hitPath, visiblePath);
    updateEdgeGroup(doc, group, edge, route, selected, markerPrefix);
    return group;
}

function updateEdgeGroup(
    doc: Document,
    group: SVGGElement,
    edge: DiagramEdge,
    route: DiagramRouteResult,
    selected: boolean,
    markerPrefix: string,
): void {
    group.setAttribute('class', `mj-diagram-edge-group${selected ? ' mj-diagram-edge-group--selected' : ''}`);
    group.setAttribute('data-edge-id', edge.ID);
    group.setAttribute('role', 'button');
    group.setAttribute('tabindex', '0');
    group.setAttribute('aria-pressed', String(selected));
    group.setAttribute(
        'aria-label',
        `Connector${edge.Label ? `: ${edge.Label}` : ''} (${edge.SourceNodeID} to ${edge.TargetNodeID})`,
    );
    if (edge.Color) group.style.setProperty('--mj-diagram-edge-color', edge.Color);
    else group.style.removeProperty('--mj-diagram-edge-color');
    if (edge.StrokeWidth) group.style.setProperty('--mj-diagram-edge-width', `${edge.StrokeWidth}px`);
    else group.style.removeProperty('--mj-diagram-edge-width');

    let hitPath = group.querySelector<SVGPathElement>(':scope > path.mj-diagram-edge-hit');
    if (!hitPath) {
        hitPath = CreateSvgElement(doc, 'path', { class: 'mj-diagram-edge-hit' });
        group.prepend(hitPath);
    }
    hitPath.setAttribute('d', route.PathD);
    hitPath.setAttribute('data-edge-id', edge.ID);

    let visiblePath = group.querySelector<SVGPathElement>(':scope > path.mj-diagram-edge-path');
    if (!visiblePath) {
        visiblePath = CreateSvgElement(doc, 'path', { class: 'mj-diagram-edge-path' });
        group.appendChild(visiblePath);
    }

    const lineStyleClass =
        edge.LineStyle === 'dashed'
            ? ' mj-diagram-edge-path--dashed'
            : edge.LineStyle === 'dotted'
              ? ' mj-diagram-edge-path--dotted'
              : '';
    const animClass = edge.Animated ? ' mj-diagram-edge-path--animated' : '';
    visiblePath.setAttribute('class', `mj-diagram-edge-path${lineStyleClass}${animClass}`);
    visiblePath.setAttribute('d', route.PathD);

    const startMarker = resolveMarkerAttr(markerPrefix, edge.StartMarker, false, selected);
    const endMarker = resolveMarkerAttr(markerPrefix, edge.EndMarker, true, selected);
    if (startMarker) visiblePath.setAttribute('marker-start', startMarker);
    else visiblePath.removeAttribute('marker-start');
    if (endMarker) visiblePath.setAttribute('marker-end', endMarker);
    else visiblePath.removeAttribute('marker-end');
}

function createEdgeLabelElement(
    doc: Document,
    edge: DiagramEdge,
    route: DiagramRouteResult,
    selected: boolean,
): HTMLElement {
    const pill = CreateHtmlElement(doc, 'div', 'mj-diagram-edge-label');
    updateEdgeLabelElement(pill, edge, route, selected);
    return pill;
}

function updateEdgeLabelElement(
    pill: HTMLElement,
    edge: DiagramEdge,
    route: DiagramRouteResult,
    selected: boolean,
): void {
    pill.className = `mj-diagram-edge-label${selected ? ' mj-diagram-edge-label--selected' : ''}`;
    pill.textContent = edge.Label ?? '';
    pill.dataset['edgeId'] = edge.ID;
    pill.tabIndex = 0;
    pill.setAttribute('role', 'button');
    pill.setAttribute('aria-pressed', String(selected));
    pill.setAttribute('aria-label', `Connector label: ${edge.Label ?? edge.ID}`);
    pill.style.left = `${route.LabelPoint.X}px`;
    pill.style.top = `${route.LabelPoint.Y}px`;
    if (edge.LabelDetail) pill.title = edge.LabelDetail;
    else pill.removeAttribute('title');
}

function createCrowOneMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id, viewBox: '0 0 14 12', refX: 12, refY: 6, markerWidth: 12, markerHeight: 10, orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 6 1 L 6 11 M 10 1 L 10 11', fill: 'none', stroke: color, 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
    return m;
}
function createCrowZeroOneMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id, viewBox: '0 0 18 12', refX: 16, refY: 6, markerWidth: 14, markerHeight: 10, orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'circle', { cx: 5, cy: 6, r: 3, fill: 'var(--mj-bg-page)', stroke: color, 'stroke-width': 1.5 }));
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 12 1 L 12 11', fill: 'none', stroke: color, 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
    return m;
}
function createCrowOneManyMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id, viewBox: '0 0 16 12', refX: 14, refY: 6, markerWidth: 14, markerHeight: 10, orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 4 1 L 4 11 M 6 6 L 14 1 M 6 6 L 14 6 M 6 6 L 14 11', fill: 'none', stroke: color, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
    return m;
}
function createCrowZeroManyMarker(doc: Document, id: string, color: string): SVGMarkerElement {
    const m = CreateSvgElement(doc, 'marker', {
        id, viewBox: '0 0 18 12', refX: 16, refY: 6, markerWidth: 15, markerHeight: 10, orient: 'auto-start-reverse',
    });
    m.appendChild(CreateSvgElement(doc, 'circle', { cx: 4, cy: 6, r: 2.8, fill: 'var(--mj-bg-page)', stroke: color, 'stroke-width': 1.5 }));
    m.appendChild(CreateSvgElement(doc, 'path', { d: 'M 8 6 L 16 1 M 8 6 L 16 6 M 8 6 L 16 11', fill: 'none', stroke: color, 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
    return m;
}
