/**
 * Vanilla DOM + SVG L1 Whiteboard controller (`MJWhiteboardController`).
 * Powers interactive multi-page whiteboarding (Select, Pen, Sticky, Rect, Ellipse, Diamond,
 * Text, Undo/Redo, Zoom/Fit, Export SVG/HTML, and sandboxed HTML widgets) with zero Angular
 * or React dependencies, backed directly by L0 `WhiteboardState`.
 */

import {
    BoundsCenter,
    BuildInkSvgPath,
    ClampWhiteboardZoom,
    ComputeFitToViewViewport,
    ScreenToBoardPoint,
    WHITEBOARD_ZOOM_STEP,
    type WhiteboardViewport,
} from '../geometry.js';
import { CompareWhiteboardIds } from '../id-utils.js';
import { BuildWhiteboardExportHtml, BuildWhiteboardExportSvg } from '../whiteboard-export.js';
import {
    CanUserApply,
    CanUserApplyStateStep,
    CanUserDelete,
    type WhiteboardItemProtection,
} from '../whiteboard-item-protection.js';
import { IsToolAllowed, type WhiteboardTool, type WhiteboardToolRoster } from '../whiteboard-tool-roster.js';
import {
    WHITEBOARD_DEFAULTS,
    WHITEBOARD_PEN_COLORS,
    WhiteboardState,
    type WhiteboardBounds,
    type WhiteboardChange,
    type WhiteboardConnectorItem,
    type WhiteboardHighlightItem,
    type WhiteboardHtmlItem,
    type WhiteboardImageItem,
    type WhiteboardInkItem,
    type WhiteboardItem,
    type WhiteboardMarkdownItem,
    type WhiteboardPoint,
    type WhiteboardShapeItem,
    type WhiteboardStickyItem,
    type WhiteboardTextItem,
} from '../whiteboard-state.js';
import {
    ApplyWhiteboardAgentTool,
    type WhiteboardToolJSONObject,
    type WhiteboardToolResult,
} from '../whiteboard-tools.js';
import { InjectWhiteboardSubmitHelper } from '../whiteboard-widget-bridge.js';

export type MJWhiteboardActiveTool = 'select' | 'pen' | 'sticky' | 'rect' | 'ellipse' | 'diamond' | 'text';

export interface MJWhiteboardControllerOptions {
    /** Optional externally owned `WhiteboardState` instance; creates a fresh one when omitted. */
    State?: WhiteboardState;
    /** Optional initial serialized JSON loaded when no `State` is supplied. */
    InitialJson?: string;
    /** Read-only view disables drawing, moving, deleting, and adding pages. */
    ReadOnly?: boolean;
    /** Accessible label for the canvas region. */
    AriaLabel?: string;
    /** Whether to display the top drawing toolbar. Defaults to `true`. */
    ShowToolbar?: boolean;
    /** Whether to display the bottom page strip. Defaults to `true`. */
    ShowPageTabs?: boolean;
    /** Initial active tool. Defaults to `'select'`. */
    ActiveTool?: MJWhiteboardActiveTool;
    /** Optional item protection rules gating user move/edit/delete/undo actions. */
    ItemProtection?: WhiteboardItemProtection;
    /** Optional tool roster restricting which drawing tools are offered and selectable. */
    ToolRoster?: WhiteboardToolRoster;
    /** Called whenever the underlying `WhiteboardState` mutates. */
    OnStateChange?: (change: WhiteboardChange, json: string) => void;
    /** Called when the selected item changes. */
    OnSelectionChange?: (selectedIds: readonly string[]) => void;
    /** Called when the user triggers Export SVG or Export HTML from the toolbar. */
    OnExport?: (format: 'svg' | 'html', content: string) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_CANVAS_WIDTH = 960; // Fallback viewport width when container has 0 clientWidth in headless tests
const DEFAULT_CANVAS_HEIGHT = 560; // Fallback viewport height when container has 0 clientHeight in headless tests
const DEFAULT_SHAPE_WIDTH = 160; // Default width (px) for user-placed whiteboard shapes
const DEFAULT_SHAPE_HEIGHT = 84; // Default height (px) for user-placed whiteboard shapes

function mapControllerToolToRosterTool(tool: MJWhiteboardActiveTool): WhiteboardTool {
    if (tool === 'rect' || tool === 'ellipse' || tool === 'diamond') {
        return 'shape';
    }
    return tool;
}

const TOOL_BUTTONS: ReadonlyArray<{ Tool: MJWhiteboardActiveTool; Label: string }> = [
    { Tool: 'select', Label: 'Select' },
    { Tool: 'pen', Label: 'Pen' },
    { Tool: 'sticky', Label: 'Sticky' },
    { Tool: 'rect', Label: 'Rect' },
    { Tool: 'ellipse', Label: 'Ellipse' },
    { Tool: 'diamond', Label: 'Diamond' },
    { Tool: 'text', Label: 'Text' },
];

/**
 * Framework-free L1 Vanilla DOM/SVG controller for MemberJunction's Whiteboard.
 */
export class MJWhiteboardController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private toolbarEl: HTMLDivElement | null = null;
    private stageEl: HTMLDivElement | null = null;
    private worldEl: HTMLDivElement | null = null;
    private svgEl: SVGSVGElement | null = null;
    private htmlLayerEl: HTMLDivElement | null = null;
    private pagesEl: HTMLDivElement | null = null;
    private zoomLabelEl: HTMLSpanElement | null = null;
    private undoBtnEl: HTMLButtonElement | null = null;
    private redoBtnEl: HTMLButtonElement | null = null;
    private deleteBtnEl: HTMLButtonElement | null = null;

    private state: WhiteboardState;
    private ownsState: boolean;
    private options: MJWhiteboardControllerOptions;
    private activeTool: MJWhiteboardActiveTool = 'select';
    private lastInitialJson: string | undefined;
    private lastIncomingTool: MJWhiteboardActiveTool | undefined;
    private viewport: WhiteboardViewport = { PanX: 0, PanY: 0, Zoom: 1 };
    private editingItemId: string | null = null;
    private activeInlineEditor: { ItemID: string; Wrapper: HTMLDivElement; Textarea: HTMLTextAreaElement } | null = null;
    private readonly widgetHostCache = new Map<string, { Wrapper: HTMLDivElement; Html: string; Title: string }>();
    private destroyed = false;

    private dragState:
        | {
            Mode: 'move';
            ItemId: string;
            StartBoard: WhiteboardPoint;
            OrigX: number;
            OrigY: number;
            LastDx: number;
            LastDy: number;
            Moved: boolean;
        }
        | { Mode: 'ink'; Points: WhiteboardPoint[]; PreviewPath: SVGPathElement }
        | null = null;

    private readonly unsubFns: Array<() => void> = [];
    private readonly domCleanupFns: Array<() => void> = [];

    constructor(options: MJWhiteboardControllerOptions = {}) {
        this.options = { ...options };
        this.lastIncomingTool = options.ActiveTool;
        const requestedTool = options.ActiveTool ?? 'select';
        this.activeTool = this.isControllerToolAllowed(requestedTool) ? requestedTool : 'select';
        if (options.State) {
            this.state = options.State;
            this.ownsState = false;
        } else {
            this.state = new WhiteboardState();
            this.ownsState = true;
            this.lastInitialJson = options.InitialJson;
            if (options.InitialJson) {
                this.state.LoadFromJSON(options.InitialJson);
            }
        }
    }

    public get State(): WhiteboardState {
        return this.state;
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get Viewport(): WhiteboardViewport {
        return { ...this.viewport };
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJWhiteboardController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-wb';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJWhiteboard');
        root.tabIndex = 0;
        root.setAttribute('role', 'region');
        root.setAttribute('aria-label', this.options.AriaLabel ?? 'Interactive whiteboard');
        this.rootEl = root;

        const toolbar = doc.createElement('div');
        toolbar.className = 'mj-wb-toolbar';
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', 'Whiteboard tools');
        this.toolbarEl = toolbar;

        const stage = doc.createElement('div');
        stage.className = 'mj-wb-stage';
        stage.setAttribute('data-tool', this.activeTool);
        this.stageEl = stage;

        const world = doc.createElement('div');
        world.className = 'mj-wb-world';
        this.worldEl = world;

        const svg = doc.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'mj-wb-svg');
        svg.setAttribute('aria-hidden', 'true');
        this.svgEl = svg;

        const htmlLayer = doc.createElement('div');
        htmlLayer.className = 'mj-wb-html-layer';
        this.htmlLayerEl = htmlLayer;

        world.appendChild(svg);
        world.appendChild(htmlLayer);
        stage.appendChild(world);

        const pages = doc.createElement('div');
        pages.className = 'mj-wb-pages';
        this.pagesEl = pages;

        root.appendChild(toolbar);
        root.appendChild(stage);
        root.appendChild(pages);
        host.textContent = '';
        host.appendChild(root);

        this.subscribeToState();
        this.bindStageEvents();
        this.renderToolbar();
        this.renderBoard();
        this.renderPages();
        this.applyViewportTransform();
    }

    public Update(nextOptions: Partial<MJWhiteboardControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        const prevState = this.state;
        this.options = { ...this.options, ...nextOptions };

        if (nextOptions.ActiveTool !== undefined && nextOptions.ActiveTool !== this.lastIncomingTool) {
            this.lastIncomingTool = nextOptions.ActiveTool;
            if (this.isControllerToolAllowed(nextOptions.ActiveTool)) {
                this.activeTool = nextOptions.ActiveTool;
            }
        }
        if (!this.isControllerToolAllowed(this.activeTool)) {
            this.activeTool = 'select';
        }

        if (nextOptions.State && nextOptions.State !== prevState) {
            this.detachStateListeners();
            this.state = nextOptions.State;
            this.ownsState = false;
            this.subscribeToState();
        } else if (
            nextOptions.InitialJson !== undefined &&
            nextOptions.InitialJson !== this.lastInitialJson &&
            this.ownsState &&
            !nextOptions.State
        ) {
            this.lastInitialJson = nextOptions.InitialJson;
            this.state.LoadFromJSON(nextOptions.InitialJson);
        }

        if (!this.rootEl) {
            return;
        }

        this.rootEl.setAttribute('aria-label', this.options.AriaLabel ?? 'Interactive whiteboard');
        this.stageEl?.setAttribute('data-tool', this.activeTool);
        this.renderToolbar();
        this.renderBoard();
        this.renderPages();
    }

    public SetTool(tool: MJWhiteboardActiveTool): void {
        if (!this.isControllerToolAllowed(tool)) {
            return;
        }
        this.activeTool = tool;
        this.stageEl?.setAttribute('data-tool', tool);
        this.renderToolbar();
    }

    public ZoomIn(): void {
        this.viewport.Zoom = ClampWhiteboardZoom(this.viewport.Zoom * WHITEBOARD_ZOOM_STEP);
        this.applyViewportTransform();
    }

    public ZoomOut(): void {
        this.viewport.Zoom = ClampWhiteboardZoom(this.viewport.Zoom / WHITEBOARD_ZOOM_STEP);
        this.applyViewportTransform();
    }

    public ResetViewport(): void {
        this.viewport = { PanX: 0, PanY: 0, Zoom: 1 };
        this.applyViewportTransform();
    }

    public FitToView(): void {
        const w = this.stageEl?.clientWidth || DEFAULT_CANVAS_WIDTH;
        const h = this.stageEl?.clientHeight || DEFAULT_CANVAS_HEIGHT;
        this.viewport = ComputeFitToViewViewport(this.state.ContentBounds(), w, h);
        this.applyViewportTransform();
    }

    /** Execute a programmatic `Whiteboard_*` AI agent tool against this board's `WhiteboardState`. */
    public ApplyAgentTool(toolName: string, args: WhiteboardToolJSONObject | string): WhiteboardToolResult {
        const serializedArgs = typeof args === 'string' ? args : JSON.stringify(args);
        const raw = ApplyWhiteboardAgentTool(this.state, toolName, serializedArgs);
        try {
            const parsed: unknown = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && 'success' in parsed && typeof (parsed as { success: unknown }).success === 'boolean') {
                return parsed as WhiteboardToolResult;
            }
            return { success: false, error: raw };
        } catch {
            return { success: false, error: raw };
        }
    }

    /** Export the active page as standalone SVG markup. */
    public ExportSvg(): string {
        const svg = BuildWhiteboardExportSvg(this.state);
        this.options.OnExport?.('svg', svg);
        return svg;
    }

    /** Export the board as a self-contained HTML document. */
    public ExportHtml(): string {
        const html = BuildWhiteboardExportHtml(this.state, {
            Title: this.options.AriaLabel ?? 'Whiteboard',
            AgentName: 'MemberJunction',
            GeneratedAt: new Date().toISOString(),
        });
        this.options.OnExport?.('html', html);
        return html;
    }

    public Destroy(): void {
        this.unmountInternal();
        this.destroyed = true;
    }

    private subscribeToState(): void {
        this.detachStateListeners();
        this.unsubFns.push(
            this.state.Changed$.Subscribe((change) => {
                this.renderBoard();
                this.renderPages();
                this.syncToolbarActionState();
                this.options.OnStateChange?.(change, this.state.ToJSON());
            }),
            this.state.SelectionChanged$.Subscribe((ev) => {
                this.renderBoard();
                this.syncToolbarActionState();
                this.options.OnSelectionChange?.(ev.SelectedIDs);
            }),
        );
    }

    private isControllerToolAllowed(tool: MJWhiteboardActiveTool): boolean {
        if (tool === 'select') {
            return true;
        }
        return IsToolAllowed(this.options.ToolRoster ?? null, mapControllerToolToRosterTool(tool));
    }

    private canUserUndo(): boolean {
        if (!this.state.CanUndo) {
            return false;
        }
        const rules = this.options.ItemProtection ?? null;
        if (!rules || rules.length === 0) {
            return true;
        }
        // Compare ALL pages against the all-pages undo snapshot so page 1 Undo cannot delete a protected item on page 2 (M3)
        return CanUserApplyStateStep(rules, this.state.AllItems, this.state.PeekUndoItems());
    }

    private canUserRedo(): boolean {
        if (!this.state.CanRedo) {
            return false;
        }
        const rules = this.options.ItemProtection ?? null;
        if (!rules || rules.length === 0) {
            return true;
        }
        return CanUserApplyStateStep(rules, this.state.AllItems, this.state.PeekRedoItems());
    }

    private canUserDeleteSelected(): boolean {
        const selectedId = this.state.SelectedID;
        if (!selectedId) {
            return false;
        }
        const item = this.state.GetItem(selectedId);
        if (!item) {
            return false;
        }
        return CanUserDelete(this.options.ItemProtection ?? null, item, this.state.Items);
    }

    private deleteSelectedIfAllowed(): void {
        const selectedId = this.state.SelectedID;
        if (!selectedId || !this.canUserDeleteSelected()) {
            return;
        }
        this.state.RemoveItem(selectedId, 'user');
    }

    private undoIfAllowed(): void {
        if (this.canUserUndo()) {
            this.state.Undo();
        }
    }

    private redoIfAllowed(): void {
        if (this.canUserRedo()) {
            this.state.Redo();
        }
    }

    private detachStateListeners(): void {
        while (this.unsubFns.length > 0) {
            const unsub = this.unsubFns.pop();
            unsub?.();
        }
    }

    private bindStageEvents(): void {
        const root = this.rootEl;
        const stage = this.stageEl;
        if (!root || !stage) {
            return;
        }

        const onStagePointerDown = (event: PointerEvent): void => {
            if (event.button !== 0 || this.options.ReadOnly) {
                return;
            }
            const target = event.target as HTMLElement | null;
            if (target?.closest('textarea, input, button, iframe')) {
                return;
            }

            const rect = stage.getBoundingClientRect();
            const boardPt = ScreenToBoardPoint(event.clientX - rect.left, event.clientY - rect.top, this.viewport);

            if (this.activeTool === 'pen') {
                const pathEl = stage.ownerDocument.createElementNS(SVG_NS, 'path');
                pathEl.setAttribute('fill', 'none');
                pathEl.setAttribute('stroke', WHITEBOARD_PEN_COLORS[0] ?? '#cbd5e1');
                pathEl.setAttribute('stroke-width', '3');
                pathEl.setAttribute('stroke-linecap', 'round');
                pathEl.setAttribute('stroke-linejoin', 'round');
                pathEl.setAttribute('d', BuildInkSvgPath([boardPt]));
                this.svgEl?.appendChild(pathEl);
                this.dragState = { Mode: 'ink', Points: [boardPt], PreviewPath: pathEl };
                return;
            }

            if (this.activeTool !== 'select') {
                this.createItemAtPoint(this.activeTool, boardPt);
                this.SetTool('select');
                return;
            }

            const itemEl = target?.closest<HTMLElement>('[data-wb-item-id]');
            if (!itemEl) {
                this.state.Select(null);
                return;
            }

            const itemId = itemEl.getAttribute('data-wb-item-id');
            if (!itemId) {
                return;
            }
            this.state.Select(itemId);
            const item = this.state.GetItem(itemId);
            const canMove = item ? CanUserApply(this.options.ItemProtection ?? null, item, 'move') : false;
            if (item && canMove && 'X' in item && 'Y' in item) {
                this.dragState = {
                    Mode: 'move',
                    ItemId: itemId,
                    StartBoard: boardPt,
                    OrigX: item.X,
                    OrigY: item.Y,
                    LastDx: 0,
                    LastDy: 0,
                    Moved: false,
                };
            }
        };

        const applyLiveDragTransform = (itemId: string, dx: number, dy: number): void => {
            const el = this.findLiveItemElement(itemId);
            if (!el) return;
            if (el instanceof SVGElement) {
                el.setAttribute('transform', `translate(${dx}, ${dy})`);
            } else if (el instanceof HTMLElement) {
                el.style.transform = `translate(${dx}px, ${dy}px)`;
            }
        };

        const onWindowPointerMove = (event: PointerEvent): void => {
            if (!this.dragState || !this.stageEl) {
                return;
            }
            const rect = this.stageEl.getBoundingClientRect();
            const boardPt = ScreenToBoardPoint(event.clientX - rect.left, event.clientY - rect.top, this.viewport);

            if (this.dragState.Mode === 'ink') {
                this.dragState.Points.push(boardPt);
                this.dragState.PreviewPath.setAttribute('d', BuildInkSvgPath(this.dragState.Points));
                return;
            }

            const dx = Math.round(boardPt.X - this.dragState.StartBoard.X);
            const dy = Math.round(boardPt.Y - this.dragState.StartBoard.Y);
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2 || this.dragState.Moved) {
                this.dragState.Moved = true;
                this.dragState.LastDx = dx;
                this.dragState.LastDy = dy;
                // Resolve live DOM node dynamically so mid-drag re-renders never freeze visual preview (Reg#9)
                applyLiveDragTransform(this.dragState.ItemId, dx, dy);
            }
        };

        const cancelDragPreview = (activeDrag: NonNullable<MJWhiteboardController['dragState']>): void => {
            if (activeDrag.Mode === 'ink') {
                activeDrag.PreviewPath.remove();
            } else {
                const el = this.findLiveItemElement(activeDrag.ItemId);
                if (el instanceof SVGElement) {
                    el.removeAttribute('transform');
                } else if (el instanceof HTMLElement) {
                    el.style.transform = '';
                }
            }
        };

        const onWindowPointerUp = (): void => {
            if (!this.dragState) {
                return;
            }
            const activeDrag = this.dragState;
            this.dragState = null;
            cancelDragPreview(activeDrag);
            if (activeDrag.Mode === 'ink') {
                if (activeDrag.Points.length >= 2) {
                    this.state.AddItem(
                        {
                            Kind: 'ink',
                            Points: activeDrag.Points,
                            Color: WHITEBOARD_PEN_COLORS[0] ?? '#cbd5e1',
                            StrokeWidth: 3,
                        },
                        'user',
                    );
                }
            } else if (activeDrag.Moved && (activeDrag.LastDx !== 0 || activeDrag.LastDy !== 0)) {
                this.state.MoveItem(
                    activeDrag.ItemId,
                    activeDrag.OrigX + activeDrag.LastDx,
                    activeDrag.OrigY + activeDrag.LastDy,
                    'user',
                );
            }
        };

        const onWindowPointerCancel = (): void => {
            if (!this.dragState) {
                return;
            }
            const activeDrag = this.dragState;
            this.dragState = null;
            cancelDragPreview(activeDrag);
        };

        const onKeydown = (event: KeyboardEvent): void => {
            if (this.options.ReadOnly) {
                return;
            }
            const target = event.target as HTMLElement | null;
            if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) {
                return;
            }
            const primary = event.metaKey || event.ctrlKey;
            if (primary && event.key.toLowerCase() === 'z') {
                event.preventDefault();
                if (event.shiftKey) {
                    this.redoIfAllowed();
                } else {
                    this.undoIfAllowed();
                }
                return;
            }
            if ((event.key === 'Delete' || event.key === 'Backspace') && this.state.SelectedID) {
                event.preventDefault();
                this.deleteSelectedIfAllowed();
            }
        };

        const win = stage.ownerDocument.defaultView;
        stage.addEventListener('pointerdown', onStagePointerDown);
        root.addEventListener('keydown', onKeydown);
        win?.addEventListener('pointermove', onWindowPointerMove);
        win?.addEventListener('pointerup', onWindowPointerUp);
        win?.addEventListener('pointercancel', onWindowPointerCancel);

        this.domCleanupFns.push(() => {
            stage.removeEventListener('pointerdown', onStagePointerDown);
            root.removeEventListener('keydown', onKeydown);
            win?.removeEventListener('pointermove', onWindowPointerMove);
            win?.removeEventListener('pointerup', onWindowPointerUp);
            win?.removeEventListener('pointercancel', onWindowPointerCancel);
        });
    }

    private createItemAtPoint(tool: Exclude<MJWhiteboardActiveTool, 'select' | 'pen'>, pt: WhiteboardPoint): void {
        const x = Math.round(pt.X);
        const y = Math.round(pt.Y);
        switch (tool) {
            case 'sticky':
                this.state.AddItem(
                    {
                        Kind: 'sticky',
                        X: x,
                        Y: y,
                        W: WHITEBOARD_DEFAULTS.StickyW,
                        Text: 'New note',
                        Tint: 'amber',
                    },
                    'user',
                );
                break;
            case 'rect':
            case 'ellipse':
            case 'diamond':
                this.state.AddItem(
                    {
                        Kind: 'shape',
                        Shape: tool,
                        X: x,
                        Y: y,
                        W: DEFAULT_SHAPE_WIDTH,
                        H: DEFAULT_SHAPE_HEIGHT,
                        Label: tool === 'diamond' ? 'Decision' : 'Node',
                    },
                    'user',
                );
                break;
            case 'text':
                this.state.AddItem(
                    {
                        Kind: 'text',
                        X: x,
                        Y: y,
                        Text: 'Heading',
                        FontSize: 18,
                    },
                    'user',
                );
                break;
        }
    }

    private renderToolbar(): void {
        const toolbar = this.toolbarEl;
        if (!toolbar) {
            return;
        }
        toolbar.hidden = this.options.ShowToolbar === false;
        const doc = toolbar.ownerDocument;
        toolbar.textContent = '';

        const leftGroup = doc.createElement('div');
        leftGroup.className = 'mj-wb-tool-group';

        for (const item of TOOL_BUTTONS) {
            if (!this.isControllerToolAllowed(item.Tool)) {
                continue;
            }
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = `mj-wb-btn${this.activeTool === item.Tool ? ' mj-wb-btn--active' : ''}`;
            btn.textContent = item.Label;
            btn.setAttribute('aria-pressed', this.activeTool === item.Tool ? 'true' : 'false');
            btn.setAttribute('data-wb-tool', item.Tool);
            btn.disabled = Boolean(this.options.ReadOnly) && item.Tool !== 'select';
            btn.addEventListener('click', () => this.SetTool(item.Tool));
            leftGroup.appendChild(btn);
        }

        const rightGroup = doc.createElement('div');
        rightGroup.className = 'mj-wb-tool-group';

        const undoBtn = this.makeActionButton(doc, 'Undo', () => this.undoIfAllowed(), 'wb-undo');
        const redoBtn = this.makeActionButton(doc, 'Redo', () => this.redoIfAllowed(), 'wb-redo');
        const deleteBtn = this.makeActionButton(
            doc,
            'Delete',
            () => this.deleteSelectedIfAllowed(),
            'wb-delete',
        );
        const zoomOutBtn = this.makeActionButton(doc, '−', () => this.ZoomOut(), 'wb-zoom-out', 'Zoom out');
        const zoomLabel = doc.createElement('span');
        zoomLabel.className = 'mj-wb-zoom-label';
        zoomLabel.textContent = `${Math.round(this.viewport.Zoom * 100)}%`;
        const zoomInBtn = this.makeActionButton(doc, '+', () => this.ZoomIn(), 'wb-zoom-in', 'Zoom in');
        const fitBtn = this.makeActionButton(doc, 'Fit', () => this.FitToView(), 'wb-fit');
        const svgBtn = this.makeActionButton(doc, 'SVG', () => void this.ExportSvg(), 'wb-export-svg', 'Export SVG');

        this.undoBtnEl = undoBtn;
        this.redoBtnEl = redoBtn;
        this.deleteBtnEl = deleteBtn;
        this.zoomLabelEl = zoomLabel;

        rightGroup.append(undoBtn, redoBtn, deleteBtn, zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, svgBtn);
        toolbar.append(leftGroup, rightGroup);
        this.syncToolbarActionState();
    }

    private makeActionButton(
        doc: Document,
        label: string,
        onClick: () => void,
        testId: string,
        ariaLabel?: string,
    ): HTMLButtonElement {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'mj-wb-btn';
        btn.textContent = label;
        btn.setAttribute('data-testid', testId);
        if (ariaLabel) {
            btn.setAttribute('aria-label', ariaLabel);
        }
        btn.addEventListener('click', onClick);
        return btn;
    }

    private syncToolbarActionState(): void {
        const readOnly = Boolean(this.options.ReadOnly);
        if (this.undoBtnEl) {
            this.undoBtnEl.disabled = readOnly || !this.canUserUndo();
        }
        if (this.redoBtnEl) {
            this.redoBtnEl.disabled = readOnly || !this.canUserRedo();
        }
        if (this.deleteBtnEl) {
            this.deleteBtnEl.disabled = readOnly || !this.canUserDeleteSelected();
        }
        if (this.zoomLabelEl) {
            this.zoomLabelEl.textContent = `${Math.round(this.viewport.Zoom * 100)}%`;
        }
    }

    private applyViewportTransform(): void {
        if (this.worldEl) {
            this.worldEl.style.transform = `translate(${this.viewport.PanX}px, ${this.viewport.PanY}px) scale(${this.viewport.Zoom})`;
        }
        this.syncToolbarActionState();
    }

    private renderBoard(): void {
        const svg = this.svgEl;
        const htmlLayer = this.htmlLayerEl;
        if (!svg || !htmlLayer) {
            return;
        }
        const doc = htmlLayer.ownerDocument;
        const items = this.state.Items;
        const selectedSet = new Set(this.state.SelectedIDs);
        const byId = new Map<string, WhiteboardItem>();
        const activeWidgetIds = new Set<string>();
        for (const item of items) {
            byId.set(item.ID, item);
            if (item.Kind === 'html') {
                activeWidgetIds.add(item.ID);
            }
        }
        // Clear active inline editor if its sticky note was deleted
        if (this.editingItemId && !byId.has(this.editingItemId)) {
            this.editingItemId = null;
            this.activeInlineEditor = null;
        }
        // Prune removed widget iframe caches
        for (const cachedId of Array.from(this.widgetHostCache.keys())) {
            if (!activeWidgetIds.has(cachedId)) {
                this.widgetHostCache.delete(cachedId);
            }
        }

        // Preserve live widget iframe wrappers AND the active inline-editing sticky wrapper in place
        // so neither live iframes nor focused <textarea> carets get detached or blurred (M20/M21).
        const preservedNodes = new Set<Element>();
        for (const entry of this.widgetHostCache.values()) {
            if (entry.Wrapper.parentElement === htmlLayer) {
                preservedNodes.add(entry.Wrapper);
            }
        }
        if (
            this.activeInlineEditor &&
            CompareWhiteboardIds(this.activeInlineEditor.ItemID, this.editingItemId) &&
            this.activeInlineEditor.Wrapper.parentElement === htmlLayer
        ) {
            preservedNodes.add(this.activeInlineEditor.Wrapper);
        }
        svg.textContent = '';
        for (const child of Array.from(htmlLayer.children)) {
            if (!preservedNodes.has(child)) {
                child.remove();
            }
        }
        this.appendSvgArrowDefs(svg, doc);

        // Render connectors first in the SVG layer so lines never slash over shape labels,
        // while edge-clipped endpoints keep arrowheads clearly visible at target borders.
        for (const item of items) {
            if (item.Kind === 'connector') {
                this.renderConnectorSvg(svg, doc, item, byId, selectedSet.has(item.ID));
            }
        }

        for (const item of items) {
            const isSelected = selectedSet.has(item.ID);
            switch (item.Kind) {
                case 'connector':
                    break;
                case 'shape':
                    this.renderShapeSvg(svg, doc, item, isSelected);
                    break;
                case 'ink':
                    this.renderInkSvg(svg, doc, item);
                    break;
                case 'highlight':
                    this.renderHighlightSvg(svg, doc, item);
                    break;
                case 'sticky': {
                    const stickyEl = this.renderStickyEl(doc, item, isSelected);
                    if (stickyEl.parentElement !== htmlLayer) {
                        htmlLayer.appendChild(stickyEl);
                    }
                    break;
                }
                case 'text':
                    htmlLayer.appendChild(this.renderTextEl(doc, item, isSelected));
                    break;
                case 'image':
                    htmlLayer.appendChild(this.renderImageEl(doc, item, isSelected));
                    break;
                case 'markdown':
                    htmlLayer.appendChild(this.renderMarkdownEl(doc, item, isSelected));
                    break;
                case 'html': {
                    const widgetEl = this.renderHtmlWidgetEl(doc, item, isSelected);
                    if (widgetEl.parentElement !== htmlLayer) {
                        htmlLayer.appendChild(widgetEl);
                    }
                    break;
                }
            }
        }

        // Re-apply active visual drag transform if a re-render occurred mid-drag (Reg#9)
        if (this.dragState?.Mode === 'move' && this.dragState.Moved) {
            const el = this.findLiveItemElement(this.dragState.ItemId);
            if (el instanceof SVGElement) {
                el.setAttribute('transform', `translate(${this.dragState.LastDx}, ${this.dragState.LastDy})`);
            } else if (el instanceof HTMLElement) {
                el.style.transform = `translate(${this.dragState.LastDx}px, ${this.dragState.LastDy}px)`;
            }
        }
    }

    private findLiveItemElement(itemId: string): Element | null {
        if (!this.worldEl) return null;
        const escaped = itemId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        return this.worldEl.querySelector(`[data-wb-item-id="${escaped}"]`);
    }

    private appendSvgArrowDefs(svg: SVGSVGElement, doc: Document): void {
        const defs = doc.createElementNS(SVG_NS, 'defs');
        const variants: ReadonlyArray<{ Id: string; ClassName: string }> = [
            { Id: 'mj-wb-arrow', ClassName: 'mj-wb-arrow-head' },
            { Id: 'mj-wb-arrow-agent', ClassName: 'mj-wb-arrow-head mj-wb-arrow-head--agent' },
            { Id: 'mj-wb-arrow-selected', ClassName: 'mj-wb-arrow-head mj-wb-arrow-head--selected' },
        ];
        for (const variant of variants) {
            const marker = doc.createElementNS(SVG_NS, 'marker');
            marker.setAttribute('id', variant.Id);
            marker.setAttribute('viewBox', '0 0 10 10');
            marker.setAttribute('refX', '9');
            marker.setAttribute('refY', '5');
            marker.setAttribute('markerWidth', '7');
            marker.setAttribute('markerHeight', '7');
            marker.setAttribute('orient', 'auto-start-reverse');
            const poly = doc.createElementNS(SVG_NS, 'path');
            poly.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z');
            poly.setAttribute('class', variant.ClassName);
            marker.appendChild(poly);
            defs.appendChild(marker);
        }
        svg.appendChild(defs);
    }

    private renderConnectorSvg(
        svg: SVGSVGElement,
        doc: Document,
        item: WhiteboardConnectorItem,
        byId: ReadonlyMap<string, WhiteboardItem>,
        isSelected: boolean,
    ): void {
        const fromItem = item.FromItemID ? byId.get(item.FromItemID) : undefined;
        const toItem = item.ToItemID ? byId.get(item.ToItemID) : undefined;
        const fromBounds = fromItem ? this.state.ItemBounds(fromItem) : null;
        const toBounds = toItem ? this.state.ItemBounds(toItem) : null;
        const rawP1 = fromBounds ? BoundsCenter(fromBounds) : item.FromPoint ?? null;
        const rawP2 = toBounds ? BoundsCenter(toBounds) : item.ToPoint ?? null;
        if (!rawP1 || !rawP2) {
            return;
        }

        const p1 = fromBounds ? clipRayToBoundsEdge(rawP1, rawP2, fromBounds, 2) : rawP1;
        const p2 = toBounds ? clipRayToBoundsEdge(rawP2, rawP1, toBounds, 4) : rawP2;
        const markerId = isSelected
            ? 'mj-wb-arrow-selected'
            : item.Author === 'agent'
              ? 'mj-wb-arrow-agent'
              : 'mj-wb-arrow';

        const line = doc.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(p1.X));
        line.setAttribute('y1', String(p1.Y));
        line.setAttribute('x2', String(p2.X));
        line.setAttribute('y2', String(p2.Y));
        line.setAttribute('marker-end', `url(#${markerId})`);
        line.setAttribute(
            'class',
            `mj-wb-connector mj-wb-svg-interactive${item.Author === 'agent' ? ' mj-wb-connector--agent' : ''}${isSelected ? ' mj-wb-connector--selected' : ''}`,
        );
        line.setAttribute('data-wb-item-id', item.ID);
        svg.appendChild(line);
    }

    private renderShapeSvg(svg: SVGSVGElement, doc: Document, item: WhiteboardShapeItem, isSelected: boolean): void {
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute(
            'class',
            `mj-wb-svg-interactive${item.Author === 'agent' ? ' mj-wb-shape--agent' : ''}${isSelected ? ' mj-wb-shape--selected' : ''}`,
        );
        g.setAttribute('data-wb-item-id', item.ID);

        let geom: SVGElement;
        if (item.Shape === 'ellipse') {
            geom = doc.createElementNS(SVG_NS, 'ellipse');
            geom.setAttribute('cx', String(item.X + item.W / 2));
            geom.setAttribute('cy', String(item.Y + item.H / 2));
            geom.setAttribute('rx', String(item.W / 2));
            geom.setAttribute('ry', String(item.H / 2));
        } else if (item.Shape === 'diamond') {
            const cx = item.X + item.W / 2;
            const cy = item.Y + item.H / 2;
            geom = doc.createElementNS(SVG_NS, 'polygon');
            geom.setAttribute(
                'points',
                `${cx},${item.Y} ${item.X + item.W},${cy} ${cx},${item.Y + item.H} ${item.X},${cy}`,
            );
        } else {
            geom = doc.createElementNS(SVG_NS, 'rect');
            geom.setAttribute('x', String(item.X));
            geom.setAttribute('y', String(item.Y));
            geom.setAttribute('width', String(item.W));
            geom.setAttribute('height', String(item.H));
            geom.setAttribute('rx', '8');
        }
        geom.setAttribute('class', 'mj-wb-shape-fill');
        g.appendChild(geom);

        const label = doc.createElementNS(SVG_NS, 'text');
        label.setAttribute('x', String(item.X + item.W / 2));
        label.setAttribute('y', String(item.Y + item.H / 2 + (item.Sub ? -4 : 4)));
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('class', 'mj-wb-shape-label');
        label.textContent = item.Label;
        g.appendChild(label);

        if (item.Sub) {
            const sub = doc.createElementNS(SVG_NS, 'text');
            sub.setAttribute('x', String(item.X + item.W / 2));
            sub.setAttribute('y', String(item.Y + item.H / 2 + 14));
            sub.setAttribute('text-anchor', 'middle');
            sub.setAttribute('class', 'mj-wb-shape-sub');
            sub.textContent = item.Sub;
            g.appendChild(sub);
        }

        svg.appendChild(g);
    }

    private renderInkSvg(svg: SVGSVGElement, doc: Document, item: WhiteboardInkItem): void {
        const path = doc.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', BuildInkSvgPath(item.Points));
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', item.Color);
        path.setAttribute('stroke-width', String(item.StrokeWidth));
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        path.setAttribute('class', 'mj-wb-svg-interactive');
        path.setAttribute('pointer-events', 'stroke');
        path.setAttribute('data-wb-item-id', item.ID);
        svg.appendChild(path);
    }

    private renderHighlightSvg(svg: SVGSVGElement, doc: Document, item: WhiteboardHighlightItem): void {
        const rect = doc.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(item.X));
        rect.setAttribute('y', String(item.Y));
        rect.setAttribute('width', String(item.W));
        rect.setAttribute('height', String(item.H));
        rect.setAttribute('rx', '10');
        // Highlights sit visually over content without intercepting clicks on shapes/ink beneath them (Reg#10)
        rect.setAttribute('class', 'mj-wb-highlight');
        rect.setAttribute('pointer-events', 'none');
        rect.setAttribute('data-wb-item-id', item.ID);
        svg.appendChild(rect);
    }

    private renderStickyEl(doc: Document, item: WhiteboardStickyItem, isSelected: boolean): HTMLDivElement {
        const isEditing = CompareWhiteboardIds(this.editingItemId, item.ID) && !this.options.ReadOnly;
        // Keep the live inline-editing wrapper DOM node attached in place so focus & caret never drop (M21)
        if (isEditing && this.activeInlineEditor && CompareWhiteboardIds(this.activeInlineEditor.ItemID, item.ID)) {
            const el = this.activeInlineEditor.Wrapper;
            el.className = `mj-wb-item mj-wb-sticky${item.Author === 'agent' ? ' mj-wb-sticky--agent' : ''}${isSelected ? ' mj-wb-item--selected' : ''}`;
            el.style.left = `${item.X}px`;
            el.style.top = `${item.Y}px`;
            el.style.width = `${item.W ?? WHITEBOARD_DEFAULTS.StickyW}px`;
            el.style.minHeight = `${WHITEBOARD_DEFAULTS.StickyH}px`;
            el.style.zIndex = String(item.Z);
            return el;
        }

        const el = doc.createElement('div');
        el.className = `mj-wb-item mj-wb-sticky${item.Author === 'agent' ? ' mj-wb-sticky--agent' : ''}${isSelected ? ' mj-wb-item--selected' : ''}`;
        el.setAttribute('data-wb-item-id', item.ID);
        el.style.left = `${item.X}px`;
        el.style.top = `${item.Y}px`;
        el.style.width = `${item.W ?? WHITEBOARD_DEFAULTS.StickyW}px`;
        el.style.minHeight = `${WHITEBOARD_DEFAULTS.StickyH}px`;
        el.style.zIndex = String(item.Z);

        const badge = doc.createElement('span');
        badge.className = `mj-wb-item-badge${item.Author === 'agent' ? ' mj-wb-item-badge--agent' : ''}`;
        badge.textContent = item.Author === 'agent' ? 'AI Agent' : 'Note';
        el.appendChild(badge);

        if (isEditing) {
            const editor = doc.createElement('textarea');
            editor.className = 'mj-wb-inline-editor';
            editor.setAttribute('aria-label', 'Edit sticky note text');
            editor.value = item.Text;
            const commit = (): void => {
                if (!CompareWhiteboardIds(this.editingItemId, item.ID)) {
                    return;
                }
                const nextText = editor.value;
                this.editingItemId = null;
                this.activeInlineEditor = null;
                this.state.UpdateItem(item.ID, { Text: nextText }, 'user');
            };
            editor.addEventListener('blur', commit);
            editor.addEventListener('keydown', (ev) => {
                if (ev.key === 'Escape') {
                    this.editingItemId = null;
                    this.activeInlineEditor = null;
                    this.renderBoard();
                } else if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
                    commit();
                }
            });
            el.appendChild(editor);
            this.activeInlineEditor = { ItemID: item.ID, Wrapper: el, Textarea: editor };
            queueMicrotask(() => editor.focus());
        } else {
            const text = doc.createElement('p');
            text.className = 'mj-wb-sticky-text';
            text.textContent = item.Text;
            el.appendChild(text);
            if (!this.options.ReadOnly && CanUserApply(this.options.ItemProtection ?? null, item, 'edit')) {
                el.addEventListener('dblclick', () => {
                    this.editingItemId = item.ID;
                    this.activeInlineEditor = null;
                    this.renderBoard();
                });
            }
        }
        return el;
    }

    private renderTextEl(doc: Document, item: WhiteboardTextItem, isSelected: boolean): HTMLDivElement {
        const el = doc.createElement('div');
        el.className = `mj-wb-item mj-wb-text-item${isSelected ? ' mj-wb-item--selected' : ''}`;
        el.setAttribute('data-wb-item-id', item.ID);
        el.style.left = `${item.X}px`;
        el.style.top = `${item.Y}px`;
        el.style.zIndex = String(item.Z);
        el.style.fontSize = `${item.FontSize}px`;
        if (item.FontWeight) {
            el.style.fontWeight = String(item.FontWeight);
        }
        el.textContent = item.Text;
        return el;
    }

    private renderImageEl(doc: Document, item: WhiteboardImageItem, isSelected: boolean): HTMLDivElement {
        const el = doc.createElement('div');
        el.className = `mj-wb-item mj-wb-card${isSelected ? ' mj-wb-item--selected' : ''}`;
        el.setAttribute('data-wb-item-id', item.ID);
        el.style.left = `${item.X}px`;
        el.style.top = `${item.Y}px`;
        el.style.width = `${item.W ?? WHITEBOARD_DEFAULTS.ImageW}px`;
        el.style.zIndex = String(item.Z);

        if (item.Url) {
            const img = doc.createElement('img');
            img.src = item.Url;
            img.alt = item.Name || 'Whiteboard image';
            img.style.width = '100%';
            img.style.height = 'auto';
            img.style.display = 'block';
            el.appendChild(img);
        } else {
            const label = doc.createElement('div');
            label.className = 'mj-wb-card-body';
            label.textContent = item.Name || 'Image';
            el.appendChild(label);
        }
        return el;
    }

    private renderMarkdownEl(doc: Document, item: WhiteboardMarkdownItem, isSelected: boolean): HTMLDivElement {
        const el = doc.createElement('div');
        el.className = `mj-wb-item mj-wb-card${isSelected ? ' mj-wb-item--selected' : ''}`;
        el.setAttribute('data-wb-item-id', item.ID);
        el.style.left = `${item.X}px`;
        el.style.top = `${item.Y}px`;
        el.style.width = `${item.W}px`;
        if (item.H !== undefined) {
            el.style.maxHeight = `${item.H}px`;
        }
        el.style.zIndex = String(item.Z);

        const header = doc.createElement('div');
        header.className = 'mj-wb-card-header';
        header.textContent = 'Markdown Note';

        const body = doc.createElement('div');
        body.className = 'mj-wb-card-body';
        body.textContent = item.Markdown;

        el.append(header, body);
        return el;
    }

    private renderHtmlWidgetEl(doc: Document, item: WhiteboardHtmlItem, isSelected: boolean): HTMLDivElement {
        const title = item.Title || 'Interactive Widget';
        const cached = this.widgetHostCache.get(item.ID);
        let el: HTMLDivElement;

        if (cached && cached.Html === item.Html && cached.Title === title) {
            el = cached.Wrapper;
        } else {
            cached?.Wrapper.remove();
            el = doc.createElement('div');
            el.setAttribute('data-wb-item-id', item.ID);

            const header = doc.createElement('div');
            header.className = 'mj-wb-card-header';
            header.textContent = title;

            const iframe = doc.createElement('iframe');
            iframe.className = 'mj-wb-widget-frame';
            iframe.title = item.Title || 'Sandboxed whiteboard widget';
            iframe.setAttribute('sandbox', 'allow-scripts');
            iframe.srcdoc = InjectWhiteboardSubmitHelper(item.Html);

            el.append(header, iframe);
            this.widgetHostCache.set(item.ID, { Wrapper: el, Html: item.Html, Title: title });
        }

        el.className = `mj-wb-item mj-wb-card${isSelected ? ' mj-wb-item--selected' : ''}`;
        el.style.left = `${item.X}px`;
        el.style.top = `${item.Y}px`;
        el.style.width = `${item.W}px`;
        el.style.height = `${item.H}px`;
        el.style.zIndex = String(item.Z);
        return el;
    }

    private renderPages(): void {
        const pagesEl = this.pagesEl;
        if (!pagesEl) {
            return;
        }
        pagesEl.hidden = this.options.ShowPageTabs === false;
        const doc = pagesEl.ownerDocument;
        pagesEl.textContent = '';

        const tablist = doc.createElement('div');
        tablist.className = 'mj-wb-tool-group';
        tablist.setAttribute('role', 'tablist');
        tablist.setAttribute('aria-label', 'Whiteboard pages');

        for (const page of this.state.Pages) {
            const tab = doc.createElement('button');
            tab.type = 'button';
            tab.setAttribute('role', 'tab');
            tab.className = 'mj-wb-page-tab';
            tab.setAttribute('aria-selected', page.Active ? 'true' : 'false');
            tab.textContent = `${page.Name} (${page.ItemCount})`;
            tab.addEventListener('click', () => {
                this.state.SwitchPage(page.ID, 'user');
            });
            tablist.appendChild(tab);
        }
        pagesEl.appendChild(tablist);

        if (!this.options.ReadOnly) {
            const addBtn = doc.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'mj-wb-btn';
            addBtn.textContent = '+ Page';
            addBtn.setAttribute('aria-label', 'Add whiteboard page');
            addBtn.addEventListener('click', () => {
                this.state.AddPage(`Page ${this.state.Pages.length + 1}`, 'user');
            });
            pagesEl.appendChild(addBtn);
        }

        const status = doc.createElement('span');
        status.className = 'mj-wb-status';
        status.textContent = `${this.state.Items.length} item${this.state.Items.length === 1 ? '' : 's'}`;
        pagesEl.appendChild(status);
    }

    private unmountInternal(): void {
        this.detachStateListeners();
        while (this.domCleanupFns.length > 0) {
            const fn = this.domCleanupFns.pop();
            fn?.();
        }
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
        this.toolbarEl = null;
        this.stageEl = null;
        this.worldEl = null;
        this.svgEl = null;
        this.htmlLayerEl = null;
        this.pagesEl = null;
        this.zoomLabelEl = null;
        this.undoBtnEl = null;
        this.redoBtnEl = null;
        this.deleteBtnEl = null;
        this.dragState = null;
        this.editingItemId = null;
        this.activeInlineEditor = null;
        this.widgetHostCache.clear();
    }
}

/**
 * Computes the point where the ray from `center` toward `toward` exits `bounds` (expanded by `pad`),
 * capped at the midpoint so overlapping shapes never invert connector arrows.
 */
function clipRayToBoundsEdge(
    center: WhiteboardPoint,
    toward: WhiteboardPoint,
    bounds: WhiteboardBounds,
    pad: number,
): WhiteboardPoint {
    const dx = toward.X - center.X;
    const dy = toward.Y - center.Y;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
        return center;
    }
    const hw = Math.max(1, bounds.W / 2) + pad;
    const hh = Math.max(1, bounds.H / 2) + pad;
    const tx = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
    const ty = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
    const t = Math.min(tx, ty, 0.5);
    return { X: center.X + dx * t, Y: center.Y + dy * t };
}
