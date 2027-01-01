/**
 * Pure L0 miniature 16x16 SVG shape silhouette catalog for every diagram stencil
 * and annotation kind.
 *
 * Shared across Vanilla DOM (`@memberjunction/diagram-core/dom`), Angular
 * (`@memberjunction/ng-diagram-studio`), and React (`@memberjunction/diagram-react`)
 * as pure declarative primitives — zero raw HTML strings, zero sanitizer bypasses,
 * and 100% `currentColor` light/dark theme native.
 */
import type { DiagramAnnotation, DiagramShapeKind } from './types.js';

/** Shape or annotation kind supported by the stencil palette icon catalog. */
export type DiagramStencilIconKind = DiagramShapeKind | DiagramAnnotation['Kind'];

/** Discriminated SVG primitive inside a 16x16 `currentColor` miniature stencil icon. */
export type DiagramStencilIconPrimitive =
    | {
          Tag: 'path';
          D: string;
          Dasharray?: string;
      }
    | {
          Tag: 'rect';
          X: number;
          Y: number;
          Width: number;
          Height: number;
          Rx?: number;
          Dasharray?: string;
      }
    | {
          Tag: 'circle';
          Cx: number;
          Cy: number;
          R: number;
      }
    | {
          Tag: 'ellipse';
          Cx: number;
          Cy: number;
          Rx: number;
          Ry: number;
      }
    | {
          Tag: 'line';
          X1: number;
          Y1: number;
          X2: number;
          Y2: number;
          Dasharray?: string;
      };

/** Declarative 16x16 `currentColor` miniature SVG silhouette specification for a stencil. */
export interface DiagramStencilIconSpec {
    Kind: DiagramStencilIconKind;
    ViewBox: '0 0 16 16';
    Primitives: readonly DiagramStencilIconPrimitive[];
}

/** Canonical 16x16 geometric SVG silhouettes keyed by every stencil and annotation kind. */
export const DIAGRAM_STENCIL_ICONS: Readonly<Record<DiagramStencilIconKind, DiagramStencilIconSpec>> = {
    process: {
        Kind: 'process',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'rect', X: 1.5, Y: 3.5, Width: 13, Height: 9, Rx: 2 }],
    },
    decision: {
        Kind: 'decision',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M8 1.5 L14.5 8 L8 14.5 L1.5 8 Z' }],
    },
    'start-end': {
        Kind: 'start-end',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'rect', X: 1.5, Y: 4, Width: 13, Height: 8, Rx: 4 }],
    },
    subprocess: {
        Kind: 'subprocess',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'rect', X: 1.5, Y: 3, Width: 13, Height: 10, Rx: 1.5 },
            { Tag: 'line', X1: 4.2, Y1: 3, X2: 4.2, Y2: 13 },
            { Tag: 'line', X1: 11.8, Y1: 3, X2: 11.8, Y2: 13 },
        ],
    },
    data: {
        Kind: 'data',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M4 3.5 H14.5 L12 12.5 H1.5 Z' }],
    },
    database: {
        Kind: 'database',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'ellipse', Cx: 8, Cy: 4, Rx: 5.5, Ry: 2 },
            { Tag: 'path', D: 'M2.5 4 V12 C2.5 13.1 5 14 8 14 C11 14 13.5 13.1 13.5 12 V4' },
        ],
    },
    document: {
        Kind: 'document',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M2.5 2 H13.5 V11.8 C10.8 10 5.2 14.2 2.5 12 Z' }],
    },
    actor: {
        Kind: 'actor',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'circle', Cx: 8, Cy: 3.5, R: 2 },
            { Tag: 'path', D: 'M8 5.5 V10.5 M4.5 7.5 H11.5 M8 10.5 L5 14.5 M8 10.5 L11 14.5' },
        ],
    },
    'manual-operation': {
        Kind: 'manual-operation',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M1.5 3.5 H14.5 L12.2 12.5 H3.8 Z' }],
    },
    note: {
        Kind: 'note',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'path', D: 'M2.5 2 H10 L13.5 5.5 V14 H2.5 Z' },
            { Tag: 'path', D: 'M10 2 V5.5 H13.5' },
        ],
    },
    sticky: {
        Kind: 'sticky',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'path', D: 'M2 2 H14 V10.5 L10.5 14 H2 Z' },
            { Tag: 'path', D: 'M10.5 14 V10.5 H14' },
        ],
    },
    callout: {
        Kind: 'callout',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M2 2.5 H14 V10.5 H7 L4 13.5 V10.5 H2 Z' }],
    },
    lifeline: {
        Kind: 'lifeline',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'rect', X: 3, Y: 1.5, Width: 10, Height: 4.5, Rx: 1 },
            { Tag: 'line', X1: 8, Y1: 6, X2: 8, Y2: 14.5, Dasharray: '2 2' },
        ],
    },
    table: {
        Kind: 'table',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'rect', X: 1.5, Y: 2, Width: 13, Height: 12, Rx: 1.5 },
            { Tag: 'line', X1: 1.5, Y1: 5.5, X2: 14.5, Y2: 5.5 },
            { Tag: 'line', X1: 1.5, Y1: 9.75, X2: 14.5, Y2: 9.75 },
            { Tag: 'line', X1: 5.5, Y1: 5.5, X2: 5.5, Y2: 14 },
        ],
    },
    swimlane: {
        Kind: 'swimlane',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'rect', X: 1.5, Y: 2.5, Width: 13, Height: 11, Rx: 1.5 },
            { Tag: 'line', X1: 1.5, Y1: 6, X2: 14.5, Y2: 6 },
        ],
    },
    group: {
        Kind: 'group',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'rect', X: 1.5, Y: 2.5, Width: 13, Height: 11, Rx: 2, Dasharray: '2.5 2' }],
    },
    label: {
        Kind: 'label',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M3 3.5 H13 M8 3.5 V13 M5.5 13 H10.5' }],
    },
    'page-reference': {
        Kind: 'page-reference',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M2.5 2 H13.5 V9.5 L8 14 L2.5 9.5 Z' }],
    },
    card: {
        Kind: 'card',
        ViewBox: '0 0 16 16',
        Primitives: [
            { Tag: 'rect', X: 1.5, Y: 2.5, Width: 13, Height: 11, Rx: 1.8 },
            { Tag: 'line', X1: 1.5, Y1: 6, X2: 14.5, Y2: 6 },
            { Tag: 'line', X1: 4, Y1: 4.25, X2: 6, Y2: 4.25 },
            { Tag: 'line', X1: 7.5, Y1: 4.25, X2: 9.5, Y2: 4.25 },
        ],
    },
    custom: {
        Kind: 'custom',
        ViewBox: '0 0 16 16',
        Primitives: [{ Tag: 'path', D: 'M4.5 2.5 H11.5 L14.5 8 L11.5 13.5 H4.5 L1.5 8 Z' }],
    },
};

/** Returns the canonical 16x16 SVG silhouette specification for a stencil or annotation kind. */
export function GetDiagramStencilIcon(kind: DiagramStencilIconKind): DiagramStencilIconSpec {
    return DIAGRAM_STENCIL_ICONS[kind] ?? DIAGRAM_STENCIL_ICONS.custom;
}
