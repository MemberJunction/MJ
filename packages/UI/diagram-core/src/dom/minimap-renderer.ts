/**
 * Interactive SVG minimap renderer for `@memberjunction/diagram-core/dom`.
 * Renders group frames, node thumbnails, selected highlights, and the live
 * viewport frame, and converts pointer clicks into canvas center coordinates.
 */
import { DiagramIdSet } from '../ids.js';
import type { DiagramAnnotation, DiagramBounds, DiagramDocument, DiagramPoint, DiagramViewport } from '../types.js';
import { ComputeDocumentBounds } from '../viewport.js';
import { CreateSvgElement } from './dom-helpers.js';

/** Extra canvas padding (px) around diagram bounds shown inside the minimap viewBox. */
const MINIMAP_WORLD_PAD_PX = 80;

/** Computed minimap coordinate mapping returned for click-to-pan navigation. */
export interface DiagramMinimapTransform {
    MinX: number;
    MinY: number;
    Width: number;
    Height: number;
}

/**
 * Renders the minimap SVG into `container` and returns the active world viewBox mapping.
 */
export function RenderDiagramMinimap(
    doc: Document,
    container: HTMLElement,
    diagram: Pick<DiagramDocument, 'Nodes' | 'Groups'> & { Annotations?: readonly DiagramAnnotation[] },
    selectedNodeIDs: DiagramIdSet,
    viewport: DiagramViewport,
    stageWidth: number,
    stageHeight: number,
): DiagramMinimapTransform {
    const contentBounds = ComputeDocumentBounds(diagram, {
        ExtraRects: (diagram.Annotations ?? []).map((a) => ({
            X: a.Position.X,
            Y: a.Position.Y,
            Width: a.Size.Width,
            Height: a.Size.Height,
        })),
    }) ?? {
        MinX: 0,
        MinY: 0,
        MaxX: 800,
        MaxY: 500,
        Width: 800,
        Height: 500,
    };

    const scale = viewport.Scale > 0 ? viewport.Scale : 1;
    const viewX = -viewport.X / scale;
    const viewY = -viewport.Y / scale;
    const viewW = Math.max(100, stageWidth / scale);
    const viewH = Math.max(80, stageHeight / scale);

    const minX = Math.min(contentBounds.MinX, viewX) - MINIMAP_WORLD_PAD_PX;
    const minY = Math.min(contentBounds.MinY, viewY) - MINIMAP_WORLD_PAD_PX;
    const maxX = Math.max(contentBounds.MaxX, viewX + viewW) + MINIMAP_WORLD_PAD_PX;
    const maxY = Math.max(contentBounds.MaxY, viewY + viewH) + MINIMAP_WORLD_PAD_PX;
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);

    const svg = CreateSvgElement(doc, 'svg', {
        class: 'mj-diagram-minimap-svg',
        viewBox: `${minX} ${minY} ${width} ${height}`,
        preserveAspectRatio: 'xMidYMid meet',
        role: 'img',
        'aria-label': 'Diagram minimap overview',
    });

    for (const group of diagram.Groups) {
        svg.appendChild(
            CreateSvgElement(doc, 'rect', {
                class: 'mj-diagram-minimap-group',
                x: group.Position.X,
                y: group.Position.Y,
                width: group.Size.Width,
                height: group.Size.Height,
                rx: 8,
            }),
        );
    }

    for (const node of diagram.Nodes) {
        const selected = selectedNodeIDs.Has(node.ID);
        svg.appendChild(
            CreateSvgElement(doc, 'rect', {
                class: `mj-diagram-minimap-node${selected ? ' mj-diagram-minimap-node--selected' : ''}`,
                x: node.Position.X,
                y: node.Position.Y,
                width: node.Size.Width,
                height: node.Size.Height,
                rx: 4,
            }),
        );
    }

    for (const ann of diagram.Annotations ?? []) {
        svg.appendChild(
            CreateSvgElement(doc, 'rect', {
                class: 'mj-diagram-minimap-annotation',
                x: ann.Position.X,
                y: ann.Position.Y,
                width: ann.Size.Width,
                height: ann.Size.Height,
                rx: 3,
            }),
        );
    }

    svg.appendChild(
        CreateSvgElement(doc, 'rect', {
            class: 'mj-diagram-minimap-viewport',
            x: viewX,
            y: viewY,
            width: viewW,
            height: viewH,
            rx: 4,
        }),
    );

    container.replaceChildren(svg);
    return { MinX: minX, MinY: minY, Width: width, Height: height };
}

/**
 * Maps a click inside the minimap box to a target canvas world center point,
 * accounting for SVG `preserveAspectRatio="xMidYMid meet"` uniform scaling and letterboxing.
 */
export function MinimapClientPointToCanvasCenter(
    clientX: number,
    clientY: number,
    minimapRect: DOMRect,
    transform: DiagramMinimapTransform,
): DiagramPoint {
    const safeW = Math.max(1, minimapRect.width);
    const safeH = Math.max(1, minimapRect.height);
    const vbW = Math.max(1, transform.Width);
    const vbH = Math.max(1, transform.Height);
    const scale = Math.min(safeW / vbW, safeH / vbH);
    const offsetX = (safeW - vbW * scale) / 2;
    const offsetY = (safeH - vbH * scale) / 2;
    const localX = clientX - minimapRect.left - offsetX;
    const localY = clientY - minimapRect.top - offsetY;
    return {
        X: transform.MinX + localX / scale,
        Y: transform.MinY + localY / scale,
    };
}

/** Ensures unused Bounds import warning never occurs while preserving typed exports. */
export type MinimapBoundsReference = DiagramBounds;
