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
    /** Optional unique stencil key (disambiguates multiple stencils sharing `Kind`, e.g. `'custom'`). */
    ID?: string;
    Kind: DiagramShapeKind;
    Label: string;
    DefaultLabel: string;
    DefaultSubtitle?: string;
    DefaultSize: DiagramSize;
    AccentColor?: string;
    Description?: string;
}

/** Computes a collision-free unique stencil key (disjoint namespaces for explicit IDs vs positional fallbacks). */
export function GetDiagramStencilKey(stencil: DiagramStencilDefinition, index: number): string {
    return stencil.ID !== undefined ? `id:${stencil.ID}` : `idx:${index}:${stencil.Kind}`;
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

const toolbarActionHandlers = new WeakMap<HTMLButtonElement, () => void>();
const paletteStencilMap = new WeakMap<HTMLButtonElement, { Stencil: DiagramStencilDefinition; Handler: (s: DiagramStencilDefinition) => void }>();

/**
 * Reconciles the accessible floating canvas toolbar into `container` in place by
 * stable `data-tool-id` so keyboard focus survives clicks and state updates.
 */
export function RenderDiagramToolbar(
    doc: Document,
    container: HTMLElement,
    state: DiagramToolbarRenderState,
): void {
    container.setAttribute('role', 'toolbar');
    container.setAttribute('aria-label', 'Diagram controls');

    const existingTools = new Map<string, HTMLElement>();
    for (const el of Array.from(container.querySelectorAll<HTMLElement>('[data-tool-id]'))) {
        const id = el.dataset['toolId'];
        if (id) existingTools.set(id, el);
    }

    const dirLabel = state.LayoutDirection === 'horizontal' ? 'LR' : 'TB';
    const routeLabel =
        state.RoutingStyle === 'orthogonal' ? 'Ortho' : state.RoutingStyle === 'curved' ? 'Curved' : 'Straight';

    const ensureBtn = (
        id: string,
        label: string,
        ariaLabel: string,
        onClick: () => void,
        active: boolean = false,
        disabled: boolean = false,
    ): HTMLButtonElement => {
        let btn = existingTools.get(id) as HTMLButtonElement | undefined;
        if (!btn) {
            btn = CreateHtmlElement(doc, 'button', 'mj-diagram-tool-btn');
            btn.type = 'button';
            btn.dataset['toolId'] = id;
            btn.addEventListener('click', () => {
                toolbarActionHandlers.get(btn!)?.();
            });
        }
        toolbarActionHandlers.set(btn, onClick);
        btn.className = `mj-diagram-tool-btn${active ? ' mj-diagram-tool-btn--active' : ''}`;
        btn.textContent = label;
        btn.title = ariaLabel;
        btn.setAttribute('aria-label', ariaLabel);
        btn.setAttribute('aria-pressed', String(active));
        btn.disabled = disabled;
        return btn;
    };

    const ensureSpan = (id: string, className: string, text: string): HTMLElement => {
        let span = existingTools.get(id);
        if (!span) {
            span = CreateHtmlElement(doc, 'span', className);
            span.dataset['toolId'] = id;
        }
        span.className = className;
        span.textContent = text;
        return span;
    };

    const groups: Array<{ ID: string; Items: HTMLElement[] }> = [
        {
            ID: 'zoom',
            Items: [
                ensureBtn('zoom-out', '−', 'Zoom out', state.OnZoomOut),
                ensureSpan('zoom-label', 'mj-diagram-zoom-label', `${state.ZoomPercent}%`),
                ensureBtn('zoom-in', '+', 'Zoom in', state.OnZoomIn),
                ensureBtn('fit', 'Fit', 'Fit diagram to view', state.OnFitToView),
            ],
        },
        {
            ID: 'mode',
            Items: [
                ensureBtn('mode-select', 'Select', 'Select and drag shapes', () => state.OnTogglePanMode(false), !state.PanMode),
                ensureBtn('mode-pan', 'Pan', 'Pan canvas', () => state.OnTogglePanMode(true), state.PanMode),
            ],
        },
    ];

    if (!state.ReadOnly) {
        groups.push({
            ID: 'history',
            Items: [
                ensureBtn('undo', 'Undo', 'Undo (Ctrl+Z)', state.OnUndo, false, !state.CanUndo),
                ensureBtn('redo', 'Redo', 'Redo (Ctrl+Shift+Z)', state.OnRedo, false, !state.CanRedo),
                ensureBtn('arrange', 'Arrange', 'Auto-arrange diagram', state.OnAutoLayout),
            ],
        });
    }

    groups.push({
        ID: 'view',
        Items: [
            ensureBtn('direction', dirLabel, `Layout direction: ${dirLabel} (click to switch)`, state.OnToggleDirection),
            ensureBtn('routing', routeLabel, `Edge routing: ${routeLabel} (click to cycle)`, state.OnCycleRouting, state.RoutingStyle === 'orthogonal'),
            ensureBtn('grid', 'Grid', 'Toggle background grid', state.OnToggleGrid, state.ShowGrid),
            ensureBtn('minimap', 'Map', 'Toggle minimap', state.OnToggleMinimap, state.ShowMinimap),
        ],
    });

    if (!state.ReadOnly && state.SelectedNodeCount >= 2) {
        const alignItems: HTMLElement[] = [
            ensureBtn('align-left', 'Align L', 'Align selected left edges', () => state.OnAlign('left')),
            ensureBtn('align-center', 'Center', 'Align selected horizontal centers', () => state.OnAlign('center-x')),
            ensureBtn('align-top', 'Align T', 'Align selected top edges', () => state.OnAlign('top')),
        ];
        if (state.SelectedNodeCount >= 3) {
            alignItems.push(
                ensureBtn('dist-h', 'Dist H', 'Distribute selected horizontally', () => state.OnDistribute('horizontal')),
                ensureBtn('dist-v', 'Dist V', 'Distribute selected vertically', () => state.OnDistribute('vertical')),
            );
        }
        groups.push({ ID: 'align', Items: alignItems });
    }

    const existingGroups = new Map<string, HTMLElement>();
    for (const child of Array.from(container.children)) {
        const el = child as HTMLElement;
        const gid = el.dataset['toolbarGroup'];
        if (gid) existingGroups.set(gid, el);
    }

    const orderedTop: HTMLElement[] = [];
    for (let gi = 0; gi < groups.length; gi++) {
        const spec = groups[gi]!;
        if (gi > 0) {
            const divKey = `div-${gi}`;
            let div = existingGroups.get(divKey);
            if (!div) {
                div = createDivider(doc);
                div.dataset['toolbarGroup'] = divKey;
            }
            orderedTop.push(div);
        }
        let groupEl = existingGroups.get(spec.ID);
        if (!groupEl) {
            groupEl = createGroup(doc);
            groupEl.dataset['toolbarGroup'] = spec.ID;
        }
        reconcileChildrenOrder(groupEl, spec.Items);
        orderedTop.push(groupEl);
    }

    reconcileChildrenOrder(container, orderedTop);
}

/** Reconciles the stencil palette sidebar in place by unique stencil key, preserving focus. */
export function RenderDiagramPalette(
    doc: Document,
    container: HTMLElement,
    stencils: readonly DiagramStencilDefinition[],
    onAddStencil: (stencil: DiagramStencilDefinition) => void,
): void {
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', 'Shape stencils');

    let heading = container.querySelector<HTMLElement>(':scope > .mj-diagram-palette-heading');
    if (!heading) {
        heading = CreateHtmlElement(doc, 'div', 'mj-diagram-palette-heading', 'Shapes');
    }

    const existingBtns = new Map<string, HTMLButtonElement>();
    for (const el of Array.from(container.querySelectorAll<HTMLButtonElement>(':scope > button[data-stencil-key]'))) {
        const k = el.dataset['stencilKey'];
        if (k) existingBtns.set(k, el);
    }

    const ordered: HTMLElement[] = [heading];
    for (let i = 0; i < stencils.length; i++) {
        const stencil = stencils[i]!;
        const key = GetDiagramStencilKey(stencil, i);
        let btn = existingBtns.get(key);
        if (!btn) {
            btn = CreateHtmlElement(doc, 'button', 'mj-diagram-palette-item');
            btn.type = 'button';
            btn.draggable = true;
            btn.dataset['stencilKey'] = key;
            btn.dataset['stencilKind'] = stencil.Kind;
            btn.append(createStencilGlyph(doc, stencil.Kind), CreateHtmlElement(doc, 'span', '', stencil.Label));
            btn.addEventListener('click', () => {
                const entry = paletteStencilMap.get(btn!);
                entry?.Handler(entry.Stencil);
            });
            btn.addEventListener('dragstart', (ev) => {
                const entry = paletteStencilMap.get(btn!);
                if (entry) {
                    ev.dataTransfer?.setData('application/x-mj-diagram-stencil', btn!.dataset['stencilKey'] ?? entry.Stencil.Kind);
                }
            });
        }
        paletteStencilMap.set(btn, { Stencil: stencil, Handler: onAddStencil });
        btn.dataset['stencilKind'] = stencil.Kind;
        btn.setAttribute('aria-label', `Add ${stencil.Label} shape`);
        if (stencil.Description) btn.title = stencil.Description;
        else btn.removeAttribute('title');
        const labelSpan = btn.querySelector('span:last-child');
        if (labelSpan && labelSpan.textContent !== stencil.Label) {
            labelSpan.textContent = stencil.Label;
        }
        ordered.push(btn);
    }

    reconcileChildrenOrder(container, ordered);
}

function reconcileChildrenOrder(parent: HTMLElement, desired: readonly HTMLElement[]): void {
    const desiredSet = new Set(desired);
    for (const child of Array.from(parent.children)) {
        if (!desiredSet.has(child as HTMLElement)) {
            child.remove();
        }
    }
    for (let i = 0; i < desired.length; i++) {
        const el = desired[i]!;
        const atIdx = parent.children[i];
        if (atIdx !== el) {
            parent.insertBefore(el, atIdx ?? null);
        }
    }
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
