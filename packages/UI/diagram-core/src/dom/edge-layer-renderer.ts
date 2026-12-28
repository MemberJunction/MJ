/**
 * L1 SVG edge, marker, snap-guide, and collision-free label pill renderer for
 * `@memberjunction/diagram-core/dom`. Uses per-controller SVG marker prefixes so
 * multiple diagram instances on one page never collide on `<marker id="...">`.
 */
import { DiagramIdMap, DiagramIdSet } from '../ids.js';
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
 * Renders all routed edges into `svgLayer` and their label pills into `labelLayer`.
 */
export function RenderDiagramEdges(
    doc: Document,
    svgLayer: SVGSVGElement,
    labelLayer: HTMLElement,
    edges: readonly DiagramEdge[],
    routes: DiagramIdMap<DiagramRouteResult>,
    options: DiagramEdgeRenderOptions,
): void {
    const defs = ensureMarkerDefs(doc, options.MarkerPrefix);
    const svgFrag = doc.createDocumentFragment();
    const labelFrag = doc.createDocumentFragment();
    svgFrag.appendChild(defs);

    for (const edge of edges) {
        const route = routes.Get(edge.ID);
        if (!route) continue;
        const selected = options.SelectedEdgeIDs.Has(edge.ID);
        svgFrag.appendChild(createEdgeGroup(doc, edge, route, selected, options.MarkerPrefix));
        if (edge.Label) {
            labelFrag.appendChild(createEdgeLabelElement(doc, edge, route, selected));
        }
    }

    if (options.PreviewPathD) {
        svgFrag.appendChild(
            CreateSvgElement(doc, 'path', {
                class: 'mj-diagram-edge-preview',
                d: options.PreviewPathD,
                'marker-end': `url(#${options.MarkerPrefix}-arrow-selected)`,
            }),
        );
    }

    for (const guide of options.SnapGuides ?? []) {
        const attrs =
            guide.Axis === 'vertical'
                ? { x1: guide.Coordinate, y1: guide.Start, x2: guide.Coordinate, y2: guide.End }
                : { x1: guide.Start, y1: guide.Coordinate, x2: guide.End, y2: guide.Coordinate };
        svgFrag.appendChild(CreateSvgElement(doc, 'line', { class: 'mj-diagram-snap-guide', ...attrs }));
    }

    svgLayer.replaceChildren(svgFrag);
    labelLayer.replaceChildren(labelFrag);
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
        class: `mj-diagram-edge-group${selected ? ' mj-diagram-edge-group--selected' : ''}`,
        'data-edge-id': edge.ID,
        role: 'button',
        tabindex: 0,
        'aria-pressed': String(selected),
        'aria-label': `Connector${edge.Label ? `: ${edge.Label}` : ''} (${edge.SourceNodeID} to ${edge.TargetNodeID})`,
    });
    if (edge.Color) group.style.setProperty('--mj-diagram-edge-color', edge.Color);
    if (edge.StrokeWidth) group.style.setProperty('--mj-diagram-edge-width', `${edge.StrokeWidth}px`);

    const hitPath = CreateSvgElement(doc, 'path', {
        class: 'mj-diagram-edge-hit',
        d: route.PathD,
        'data-edge-id': edge.ID,
    });

    const lineStyleClass =
        edge.LineStyle === 'dashed'
            ? ' mj-diagram-edge-path--dashed'
            : edge.LineStyle === 'dotted'
              ? ' mj-diagram-edge-path--dotted'
              : '';
    const animClass = edge.Animated ? ' mj-diagram-edge-path--animated' : '';
    const visibleAttrs: Record<string, string | number> = {
        class: `mj-diagram-edge-path${lineStyleClass}${animClass}`,
        d: route.PathD,
    };
    const startMarker = resolveMarkerAttr(markerPrefix, edge.StartMarker, false, selected);
    const endMarker = resolveMarkerAttr(markerPrefix, edge.EndMarker, true, selected);
    if (startMarker) visibleAttrs['marker-start'] = startMarker;
    if (endMarker) visibleAttrs['marker-end'] = endMarker;

    group.append(hitPath, CreateSvgElement(doc, 'path', visibleAttrs));
    return group;
}

function createEdgeLabelElement(
    doc: Document,
    edge: DiagramEdge,
    route: DiagramRouteResult,
    selected: boolean,
): HTMLElement {
    const pill = CreateHtmlElement(
        doc,
        'div',
        `mj-diagram-edge-label${selected ? ' mj-diagram-edge-label--selected' : ''}`,
        edge.Label ?? '',
    );
    pill.dataset['edgeId'] = edge.ID;
    pill.tabIndex = 0;
    pill.setAttribute('role', 'button');
    pill.setAttribute('aria-pressed', String(selected));
    pill.setAttribute('aria-label', `Connector label: ${edge.Label ?? edge.ID}`);
    pill.style.left = `${route.LabelPoint.X}px`;
    pill.style.top = `${route.LabelPoint.Y}px`;
    if (edge.LabelDetail) pill.title = edge.LabelDetail;
    return pill;
}
