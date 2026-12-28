/**
 * Accessible floating toolbar, stencil palette sidebar, and status bar renderers
 * for `@memberjunction/diagram-core/dom`.
 */
import type {
    DiagramAlignment,
    DiagramDistributionAxis,
    DiagramEdgeRouting,
    DiagramLayoutDirection,
    DiagramShapeKind,
    DiagramSize,
} from '../types.js';
import { CreateHtmlElement, CreateSvgElement } from './dom-helpers.js';

/** Stencil catalog entry shown in the optional diagram palette sidebar. */
export interface DiagramStencilDefinition {
    Kind: DiagramShapeKind;
    Label: string;
    DefaultLabel: string;
    DefaultSubtitle?: string;
    DefaultSize: DiagramSize;
    AccentColor?: string;
    Description?: string;
}

/** Built-in generic Lucidchart/Visio stencil set (domain-agnostic). */
export const DEFAULT_DIAGRAM_STENCILS: readonly DiagramStencilDefinition[] = [
    {
        Kind: 'process',
        Label: 'Process',
        DefaultLabel: 'Process Step',
        DefaultSubtitle: 'Action or service',
        DefaultSize: { Width: 220, Height: 92 },
        AccentColor: 'var(--mj-brand-primary)',
    },
    {
        Kind: 'decision',
        Label: 'Decision',
        DefaultLabel: 'Condition?',
        DefaultSize: { Width: 176, Height: 112 },
        AccentColor: 'var(--mj-status-warning)',
    },
    {
        Kind: 'start-end',
        Label: 'Start / End',
        DefaultLabel: 'Start',
        DefaultSize: { Width: 168, Height: 64 },
        AccentColor: 'var(--mj-status-success)',
    },
    {
        Kind: 'database',
        Label: 'Database',
        DefaultLabel: 'Data Store',
        DefaultSubtitle: 'Table or store',
        DefaultSize: { Width: 184, Height: 108 },
        AccentColor: 'var(--mj-status-info)',
    },
    {
        Kind: 'note',
        Label: 'Note',
        DefaultLabel: 'Annotation',
        DefaultSubtitle: 'Context or callout',
        DefaultSize: { Width: 200, Height: 96 },
        AccentColor: 'var(--mj-status-warning)',
    },
    {
        Kind: 'swimlane',
        Label: 'Swimlane',
        DefaultLabel: 'Lane / Zone',
        DefaultSize: { Width: 440, Height: 240 },
        AccentColor: 'var(--mj-brand-primary)',
    },
];

/** Toolbar render state & action callbacks. */
export interface DiagramToolbarRenderState {
    ZoomPercent: number;
    PanMode: boolean;
    ReadOnly: boolean;
    ShowGrid: boolean;
    ShowMinimap: boolean;
    RoutingStyle: DiagramEdgeRouting;
    LayoutDirection: DiagramLayoutDirection;
    CanUndo: boolean;
    CanRedo: boolean;
    SelectedNodeCount: number;
    OnZoomIn: () => void;
    OnZoomOut: () => void;
    OnFitToView: () => void;
    OnTogglePanMode: (pan: boolean) => void;
    OnAutoLayout: () => void;
    OnToggleDirection: () => void;
    OnCycleRouting: () => void;
    OnToggleGrid: () => void;
    OnToggleMinimap: () => void;
    OnUndo: () => void;
    OnRedo: () => void;
    OnAlign: (alignment: DiagramAlignment) => void;
    OnDistribute: (axis: DiagramDistributionAxis) => void;
}

/** Renders the accessible floating canvas toolbar into `container`. */
export function RenderDiagramToolbar(
    doc: Document,
    container: HTMLElement,
    state: DiagramToolbarRenderState,
): void {
    container.setAttribute('role', 'toolbar');
    container.setAttribute('aria-label', 'Diagram controls');
    const frag = doc.createDocumentFragment();

    const zoomGroup = createGroup(doc);
    zoomGroup.append(
        createToolButton(doc, '−', 'Zoom out', state.OnZoomOut),
        CreateHtmlElement(doc, 'span', 'mj-diagram-zoom-label', `${state.ZoomPercent}%`),
        createToolButton(doc, '+', 'Zoom in', state.OnZoomIn),
        createToolButton(doc, 'Fit', 'Fit diagram to view', state.OnFitToView),
    );
    frag.appendChild(zoomGroup);
    frag.appendChild(createDivider(doc));

    const modeGroup = createGroup(doc);
    modeGroup.append(
        createToolButton(doc, 'Select', 'Select and drag shapes', () => state.OnTogglePanMode(false), !state.PanMode),
        createToolButton(doc, 'Pan', 'Pan canvas', () => state.OnTogglePanMode(true), state.PanMode),
    );
    frag.appendChild(modeGroup);

    if (!state.ReadOnly) {
        frag.appendChild(createDivider(doc));
        const historyGroup = createGroup(doc);
        historyGroup.append(
            createToolButton(doc, 'Undo', 'Undo (Ctrl+Z)', state.OnUndo, false, !state.CanUndo),
            createToolButton(doc, 'Redo', 'Redo (Ctrl+Shift+Z)', state.OnRedo, false, !state.CanRedo),
            createToolButton(doc, 'Arrange', 'Auto-arrange diagram', state.OnAutoLayout),
        );
        frag.appendChild(historyGroup);
    }

    frag.appendChild(createDivider(doc));
    const viewGroup = createGroup(doc);
    const dirLabel = state.LayoutDirection === 'horizontal' ? 'LR' : 'TB';
    const routeLabel =
        state.RoutingStyle === 'orthogonal' ? 'Ortho' : state.RoutingStyle === 'curved' ? 'Curved' : 'Straight';
    viewGroup.append(
        createToolButton(doc, dirLabel, `Layout direction: ${dirLabel} (click to switch)`, state.OnToggleDirection),
        createToolButton(doc, routeLabel, `Edge routing: ${routeLabel} (click to cycle)`, state.OnCycleRouting, state.RoutingStyle === 'orthogonal'),
        createToolButton(doc, 'Grid', 'Toggle background grid', state.OnToggleGrid, state.ShowGrid),
        createToolButton(doc, 'Map', 'Toggle minimap', state.OnToggleMinimap, state.ShowMinimap),
    );
    frag.appendChild(viewGroup);

    if (!state.ReadOnly && state.SelectedNodeCount >= 2) {
        frag.appendChild(createDivider(doc));
        const alignGroup = createGroup(doc);
        alignGroup.append(
            createToolButton(doc, 'Align L', 'Align selected left edges', () => state.OnAlign('left')),
            createToolButton(doc, 'Center', 'Align selected horizontal centers', () => state.OnAlign('center-x')),
            createToolButton(doc, 'Align T', 'Align selected top edges', () => state.OnAlign('top')),
        );
        if (state.SelectedNodeCount >= 3) {
            alignGroup.append(
                createToolButton(doc, 'Dist H', 'Distribute selected horizontally', () => state.OnDistribute('horizontal')),
                createToolButton(doc, 'Dist V', 'Distribute selected vertically', () => state.OnDistribute('vertical')),
            );
        }
        frag.appendChild(alignGroup);
    }

    container.replaceChildren(frag);
}

/** Renders the stencil palette sidebar with click-to-add and drag-to-drop affordances. */
export function RenderDiagramPalette(
    doc: Document,
    container: HTMLElement,
    stencils: readonly DiagramStencilDefinition[],
    onAddStencil: (stencil: DiagramStencilDefinition) => void,
): void {
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', 'Shape stencils');
    const frag = doc.createDocumentFragment();
    frag.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-palette-heading', 'Shapes'));

    for (const stencil of stencils) {
        const btn = CreateHtmlElement(doc, 'button', 'mj-diagram-palette-item');
        btn.type = 'button';
        btn.draggable = true;
        btn.dataset['stencilKind'] = stencil.Kind;
        btn.setAttribute('aria-label', `Add ${stencil.Label} shape`);
        if (stencil.Description) btn.title = stencil.Description;

        btn.append(createStencilGlyph(doc, stencil.Kind), CreateHtmlElement(doc, 'span', '', stencil.Label));
        btn.addEventListener('click', () => onAddStencil(stencil));
        btn.addEventListener('dragstart', (ev) => {
            ev.dataTransfer?.setData('application/x-mj-diagram-stencil', stencil.Kind);
            ev.dataTransfer?.setData('text/plain', stencil.Kind);
        });
        frag.appendChild(btn);
    }

    container.replaceChildren(frag);
}

/** Status bar summary state. */
export interface DiagramStatusBarState {
    NodeCount: number;
    EdgeCount: number;
    GroupCount: number;
    SelectedCount: number;
    ZoomPercent: number;
    RoutingStyle: DiagramEdgeRouting;
    HintText?: string | null;
}

/** Renders the bottom canvas status bar. */
export function RenderDiagramStatusBar(doc: Document, container: HTMLElement, state: DiagramStatusBarState): void {
    const left = CreateHtmlElement(doc, 'div', 'mj-diagram-statusbar-group');
    left.append(
        CreateHtmlElement(doc, 'span', '', `${state.NodeCount} shapes`),
        CreateHtmlElement(doc, 'span', '', `${state.EdgeCount} connectors`),
    );
    if (state.GroupCount > 0) {
        left.appendChild(CreateHtmlElement(doc, 'span', '', `${state.GroupCount} groups`));
    }
    if (state.SelectedCount > 0) {
        left.appendChild(CreateHtmlElement(doc, 'span', '', `${state.SelectedCount} selected`));
    }
    if (state.HintText) {
        left.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-statusbar-hint', state.HintText));
    }

    const right = CreateHtmlElement(doc, 'div', 'mj-diagram-statusbar-group');
    right.append(
        CreateHtmlElement(doc, 'span', '', `Routing: ${state.RoutingStyle}`),
        CreateHtmlElement(doc, 'span', '', `${state.ZoomPercent}%`),
    );
    container.replaceChildren(left, right);
}

function createGroup(doc: Document): HTMLElement {
    return CreateHtmlElement(doc, 'div', 'mj-diagram-toolbar-group');
}

function createDivider(doc: Document): HTMLElement {
    return CreateHtmlElement(doc, 'div', 'mj-diagram-toolbar-divider');
}

function createToolButton(
    doc: Document,
    label: string,
    ariaLabel: string,
    onClick: () => void,
    active: boolean = false,
    disabled: boolean = false,
): HTMLButtonElement {
    const btn = CreateHtmlElement(doc, 'button', `mj-diagram-tool-btn${active ? ' mj-diagram-tool-btn--active' : ''}`, label);
    btn.type = 'button';
    btn.title = ariaLabel;
    btn.setAttribute('aria-label', ariaLabel);
    if (active) btn.setAttribute('aria-pressed', 'true');
    btn.disabled = disabled;
    btn.addEventListener('click', onClick);
    return btn;
}

function createStencilGlyph(doc: Document, kind: DiagramShapeKind): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'span', 'mj-diagram-palette-glyph');
    const svg = CreateSvgElement(doc, 'svg', { viewBox: '0 0 24 18', width: 22, height: 16, 'aria-hidden': 'true' });
    const common = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7 };

    if (kind === 'decision') {
        svg.appendChild(CreateSvgElement(doc, 'polygon', { ...common, points: '12,1 23,9 12,17 1,9' }));
    } else if (kind === 'start-end') {
        svg.appendChild(CreateSvgElement(doc, 'rect', { ...common, x: 1.5, y: 3, width: 21, height: 12, rx: 6 }));
    } else if (kind === 'database') {
        svg.appendChild(CreateSvgElement(doc, 'ellipse', { ...common, cx: 12, cy: 4.5, rx: 9, ry: 2.5 }));
        svg.appendChild(CreateSvgElement(doc, 'path', { ...common, d: 'M 3 4.5 L 3 13.5 A 9 2.5 0 0 0 21 13.5 L 21 4.5' }));
    } else if (kind === 'note') {
        svg.appendChild(CreateSvgElement(doc, 'path', { ...common, d: 'M 2 2 L 16 2 L 22 7 L 22 16 L 2 16 Z' }));
    } else if (kind === 'swimlane' || kind === 'group') {
        svg.appendChild(CreateSvgElement(doc, 'rect', { ...common, x: 1.5, y: 1.5, width: 21, height: 15, rx: 2, 'stroke-dasharray': kind === 'group' ? '3 2' : '' }));
        svg.appendChild(CreateSvgElement(doc, 'line', { ...common, x1: 1.5, y1: 6, x2: 22.5, y2: 6 }));
    } else {
        svg.appendChild(CreateSvgElement(doc, 'rect', { ...common, x: 1.5, y: 2.5, width: 21, height: 13, rx: 3 }));
    }
    wrap.appendChild(svg);
    return wrap;
}
