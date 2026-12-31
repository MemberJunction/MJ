import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EmbeddedViewRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    TemplateRef,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import type {
    GraphEdgeInput,
    GraphLayoutMode as L1GraphLayoutMode,
    GraphNodeInput,
    GraphViewConfigSpec,
} from '@memberjunction/display-core';
import {
    MJGraphController,
    type AfterGraphEdgeSelectEventArgs,
    type AfterGraphFocusChangeEventArgs,
    type AfterGraphLayoutChangeEventArgs,
    type AfterGraphNodeSelectEventArgs,
    type AfterSelectionChangeEventArgs,
    type BeforeGraphEdgeSelectEventArgs,
    type BeforeGraphFocusChangeEventArgs,
    type BeforeGraphLayoutChangeEventArgs,
    type BeforeGraphNodeSelectEventArgs,
    type DisplaySlotHooks,
} from '@memberjunction/display-core/dom';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    GraphCategoryConfig,
    GraphDiagramScopePreview,
    GraphEdge,
    GraphGroundingItem,
    GraphLayoutMode,
    GraphNode,
    GraphNodeTemplateContext,
    GraphPhysicsConfig,
    GraphViewState,
} from '../models/graph-models';
import {
    BeforeCategoryFilterEventArgs,
    BeforeEdgeSelectEventArgs,
    BeforeHopExpandEventArgs,
    BeforeLayoutChangeEventArgs,
    BeforeNodeActionEventArgs,
    BeforeNodeNavigateEventArgs,
    BeforeNodeSelectEventArgs,
    BeforeSendToDiagramEventArgs,
    EdgeSelectedEventArgs,
    GraphNodeActionKind,
    GraphSelectionChangedEventArgs,
    HopExpandedEventArgs,
    LayoutChangedEventArgs,
    NodeActionEventArgs,
    NodeNavigatedEventArgs,
    NodeSelectedEventArgs,
    SendToDiagramEventArgs,
    ViewportTransformEventArgs,
} from '../events/graph-events';
import { BuildGraphDiagramScopePreview } from '../utils/graph-diagram-projection.util';
import { GraphIdsEqual, NormalizeGraphId } from '../utils/graph-id.util';

const DEFAULT_PHYSICS_REPULSION = -400; // Default node repulsion force
const DEFAULT_PHYSICS_LINK_DISTANCE = 140; // Default ideal spring link distance
const DEFAULT_PHYSICS_GRAVITY = 0.08; // Default centering gravity strength
const DEFAULT_PHYSICS_DAMPING = 0.85; // Default velocity damping coefficient
const DEFAULT_PHYSICS_WARMUP_TICKS = 300; // Default max simulation iterations
const ZOOM_STEP_FACTOR = 1.25; // Multiplicative step for ZoomIn / ZoomOut
const MIN_SCALE = 0.25; // Minimum viewport zoom scale
const MAX_SCALE = 4.0; // Maximum viewport zoom scale
const DEFAULT_MAX_HOP_DISTANCE = 2; // Default neighborhood expansion depth

export const DEFAULT_GRAPH_CATEGORIES: GraphCategoryConfig[] = [
    { Category: 'person', Label: 'Person', Color: 'var(--mj-status-success)', IconClass: 'fa-solid fa-user' },
    { Category: 'organization', Label: 'Organization', Color: 'var(--mj-status-info)', IconClass: 'fa-solid fa-building' },
    { Category: 'committee', Label: 'Committee', Color: 'var(--mj-brand-primary)', IconClass: 'fa-solid fa-landmark' },
    { Category: 'account', Label: 'Holding / Account', Color: 'var(--mj-status-warning)', IconClass: 'fa-solid fa-building-flag' },
    { Category: 'asset', Label: 'Asset', Color: 'var(--mj-status-error)', IconClass: 'fa-solid fa-gem' },
    { Category: 'group', Label: 'Group', Color: 'var(--mj-status-info)', IconClass: 'fa-solid fa-users' },
    { Category: 'custom', Label: 'Custom', Color: 'var(--mj-text-muted)', IconClass: 'fa-solid fa-circle-nodes' },
];

/**
 * Pure L1A thin Angular containment shell over `@memberjunction/display-core/dom`
 * `MJGraphController`. Zero recreated SVG/DOM or duplicated CSS — all D3 force/circular/
 * hierarchy/grid layout rendering, draggable nodes, pan/zoom toolbar, search, directional
 * arrowheads, category legend filtering, hover tooltips, and WCAG 2.1 AA sr-only table
 * come directly from `MJGraphController` and `@memberjunction/display-core/display-widgets.css`.
 */
@Component({
    selector: 'mj-graph-view',
    host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-graph-view' },
    standalone: true,
    imports: [MJButtonDirective],
    template: `
        @if (ShowToolbar && (EnableSendToDiagram || SelectedNodes.length > 1 || SelectedEdge)) {
            <div class="mj-graph-action-strip" role="toolbar" aria-label="Graph selection and diagram actions">
                <div class="mj-graph-selection-status">
                    @if (SelectedNodes.length > 1) {
                        <span class="mj-graph-selection-pill" data-testid="graph-multiselect-badge">
                            <i class="fa-solid fa-object-group" aria-hidden="true"></i>
                            {{ SelectedNodes.length }} nodes selected
                        </span>
                        <button
                            type="button"
                            mjButton
                            variant="flat"
                            size="sm"
                            data-testid="graph-clear-selection-btn"
                            (click)="ClearSelection()">
                            Clear
                        </button>
                    } @else if (SelectedEdge) {
                        <span class="mj-graph-selection-pill" data-testid="graph-edge-selection-badge">
                            <i class="fa-solid fa-arrow-right-long" aria-hidden="true"></i>
                            Edge: {{ SelectedEdge.Label || SelectedEdge.ID }}
                        </span>
                        <button
                            type="button"
                            mjButton
                            variant="flat"
                            size="sm"
                            data-testid="graph-clear-selection-btn"
                            (click)="ClearSelection()">
                            Clear
                        </button>
                    } @else if (EnableSendToDiagram) {
                        <span class="mj-graph-selection-hint">
                            Shift+Click or Shift+Space to multiselect nodes
                        </span>
                    }
                </div>
                @if (EnableSendToDiagram) {
                    <div class="mj-graph-send-controls">
                        <button
                            #sendTriggerBtn
                            type="button"
                            mjButton
                            variant="primary"
                            size="sm"
                            data-testid="graph-send-to-diagram-btn"
                            [disabled]="FilteredNodes.length === 0 || SendToDiagramBusy"
                            [attr.aria-expanded]="IsSendPreviewOpen"
                            aria-haspopup="dialog"
                            (click)="OpenSendToDiagramPreview()">
                            <i class="fa-solid fa-shapes" aria-hidden="true"></i>
                            {{ SendToDiagramLabel }}
                        </button>
                    </div>
                }
            </div>
        }

        <div class="mj-graph-canvas-shell">
            <div #l1Host class="mj-ng-l1-host"></div>

            @if (IsSendPreviewOpen && SendPreview) {
                <div
                    class="mj-graph-send-preview"
                    role="dialog"
                    aria-modal="false"
                    [attr.aria-labelledby]="SendPreviewTitleId"
                    data-testid="graph-send-preview-dialog"
                    (keydown.escape)="CloseSendToDiagramPreview()">
                    <div class="mj-graph-send-preview-header">
                        <div class="mj-graph-send-preview-heading">
                            <h3 [id]="SendPreviewTitleId" class="mj-graph-send-preview-title">
                                <i class="fa-solid fa-shapes" aria-hidden="true"></i>
                                Send Subgraph to MJ Diagram
                            </h3>
                            <span class="mj-graph-send-scope-pill" data-testid="graph-send-scope">
                                {{ SendPreview.ScopeLabel }}
                            </span>
                        </div>
                        <button
                            type="button"
                            mjButton
                            variant="icon"
                            size="sm"
                            aria-label="Close diagram preview"
                            (click)="CloseSendToDiagramPreview()">
                            <i class="fa-solid fa-times" aria-hidden="true"></i>
                        </button>
                    </div>

                    <div class="mj-graph-send-preview-body">
                        <label class="mj-graph-send-field" [attr.for]="SendTitleInputId">
                            <span class="mj-graph-send-field-label">Diagram title</span>
                            <input
                                #sendTitleInput
                                [id]="SendTitleInputId"
                                type="text"
                                class="mj-graph-send-input"
                                data-testid="graph-send-title-input"
                                [value]="SendDiagramTitle"
                                (input)="OnSendTitleInput($event)"
                                (keydown.enter)="ConfirmSendToDiagram()" />
                        </label>

                        <div class="mj-graph-send-metrics" data-testid="graph-send-counts">
                            <div class="mj-graph-send-metric">
                                <span class="mj-graph-send-metric-value" data-testid="graph-send-node-count">{{ SendPreview.NodeCount }}</span>
                                <span class="mj-graph-send-metric-label">{{ SendPreview.NodeCount === 1 ? 'Node' : 'Nodes' }}</span>
                            </div>
                            <div class="mj-graph-send-metric">
                                <span class="mj-graph-send-metric-value" data-testid="graph-send-edge-count">{{ SendPreview.EdgeCount }}</span>
                                <span class="mj-graph-send-metric-label">{{ SendPreview.EdgeCount === 1 ? 'Edge' : 'Edges' }}</span>
                            </div>
                            <div class="mj-graph-send-metric">
                                <span class="mj-graph-send-metric-value" data-testid="graph-send-cluster-count">{{ SendPreview.ClusterCount }}</span>
                                <span class="mj-graph-send-metric-label">{{ SendPreview.ClusterCount === 1 ? 'Cluster' : 'Clusters' }}</span>
                            </div>
                        </div>

                        @if (SendPreview.ClusterLabels.length > 0) {
                            <div class="mj-graph-send-clusters" data-testid="graph-send-clusters">
                                @for (clusterLabel of SendPreview.ClusterLabels; track clusterLabel) {
                                    <span class="mj-graph-send-cluster-chip">{{ clusterLabel }}</span>
                                }
                            </div>
                        }

                        @if (SendPreview.OmittedEdgeCount > 0) {
                            <p class="mj-graph-send-note" data-testid="graph-send-omitted-note">
                                {{ SendPreview.OmittedEdgeCount }} hidden/filtered {{ SendPreview.OmittedEdgeCount === 1 ? 'edge' : 'edges' }} excluded.
                            </p>
                        }
                    </div>

                    <div class="mj-graph-send-preview-footer">
                        <button
                            type="button"
                            mjButton
                            variant="primary"
                            size="sm"
                            data-testid="graph-send-confirm-btn"
                            [disabled]="SendToDiagramBusy || SendPreview.NodeCount === 0"
                            (click)="ConfirmSendToDiagram()">
                            <i class="fa-solid fa-diagram-project" aria-hidden="true"></i>
                            {{ SendToDiagramBusy ? 'Creating Diagram...' : 'Create & Open Diagram' }}
                        </button>
                        <button
                            type="button"
                            mjButton
                            variant="outline"
                            size="sm"
                            data-testid="graph-send-cancel-btn"
                            (click)="CloseSendToDiagramPreview()">
                            Cancel
                        </button>
                    </div>
                </div>
            }
        </div>

        <span class="mj-graph-sr-only" role="status" aria-live="polite" aria-atomic="true">
            {{ LiveAnnouncement }}
        </span>
    `,
    styles: [
        `
            :host {
                display: flex;
                flex-direction: column;
                width: 100%;
                height: 100%;
                min-width: 0;
                min-height: 0;
                position: relative;
            }
            .mj-graph-action-strip {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 6px 10px;
                background: var(--mj-bg-surface);
                border: 1px solid var(--mj-border-default);
                border-bottom: none;
                border-radius: var(--mj-radius-md, 8px) var(--mj-radius-md, 8px) 0 0;
                flex-shrink: 0;
            }
            .mj-graph-selection-status,
            .mj-graph-send-controls {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }
            .mj-graph-selection-pill {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 3px 9px;
                border-radius: 999px;
                font-size: 11.5px;
                font-weight: 600;
                background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
                border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
                color: var(--mj-brand-primary);
            }
            .mj-graph-selection-hint {
                font-size: 11.5px;
                color: var(--mj-text-muted);
            }
            .mj-graph-canvas-shell {
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
                position: relative;
                min-width: 0;
                min-height: 0;
            }
            .mj-ng-l1-host {
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
                width: 100%;
                height: 100%;
                min-width: 0;
                min-height: 0;
            }
            .mj-graph-send-preview {
                position: absolute;
                top: 12px;
                right: 12px;
                z-index: var(--mj-z-dialog, 1200);
                width: min(360px, calc(100% - 24px));
                background: var(--mj-bg-surface-elevated);
                border: 1px solid var(--mj-border-strong);
                border-radius: var(--mj-radius-lg, 10px);
                box-shadow: var(--mj-shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.22));
                color: var(--mj-text-primary);
                display: flex;
                flex-direction: column;
                gap: 12px;
                padding: 14px;
            }
            .mj-graph-send-preview-header {
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 8px;
            }
            .mj-graph-send-preview-heading {
                display: flex;
                flex-direction: column;
                gap: 4px;
                min-width: 0;
            }
            .mj-graph-send-preview-title {
                margin: 0;
                font-size: 13.5px;
                font-weight: 700;
                color: var(--mj-text-primary);
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            .mj-graph-send-scope-pill {
                display: inline-flex;
                align-self: flex-start;
                padding: 2px 8px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 600;
                background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
                color: var(--mj-brand-primary);
            }
            .mj-graph-send-preview-body {
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .mj-graph-send-field {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .mj-graph-send-field-label {
                font-size: 11.5px;
                font-weight: 600;
                color: var(--mj-text-secondary);
            }
            .mj-graph-send-input {
                width: 100%;
                box-sizing: border-box;
                padding: 6px 10px;
                border-radius: var(--mj-radius-sm, 6px);
                border: 1px solid var(--mj-border-default);
                background: var(--mj-bg-surface-sunken);
                color: var(--mj-text-primary);
                font-size: 12.5px;
            }
            .mj-graph-send-input:focus {
                outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
                outline-offset: 1px;
                border-color: var(--mj-brand-primary);
            }
            .mj-graph-send-metrics {
                display: grid;
                grid-template-columns: repeat(3, minmax(0, 1fr));
                gap: 8px;
            }
            .mj-graph-send-metric {
                display: flex;
                flex-direction: column;
                align-items: center;
                padding: 8px 6px;
                border-radius: var(--mj-radius-sm, 6px);
                background: var(--mj-bg-surface-sunken);
                border: 1px solid var(--mj-border-subtle, var(--mj-border-default));
            }
            .mj-graph-send-metric-value {
                font-size: 16px;
                font-weight: 700;
                color: var(--mj-text-primary);
                line-height: 1.2;
            }
            .mj-graph-send-metric-label {
                font-size: 11px;
                color: var(--mj-text-muted);
            }
            .mj-graph-send-clusters {
                display: flex;
                flex-wrap: wrap;
                gap: 5px;
            }
            .mj-graph-send-cluster-chip {
                font-size: 11px;
                font-weight: 500;
                padding: 2px 7px;
                border-radius: 999px;
                background: var(--mj-bg-surface-card);
                border: 1px solid var(--mj-border-default);
                color: var(--mj-text-secondary);
            }
            .mj-graph-send-note {
                margin: 0;
                font-size: 11px;
                color: var(--mj-text-muted);
            }
            .mj-graph-send-preview-footer {
                display: flex;
                align-items: center;
                justify-content: flex-start;
                gap: 8px;
                padding-top: 4px;
                border-top: 1px solid var(--mj-border-subtle, var(--mj-border-default));
            }
            .mj-graph-sr-only {
                position: absolute;
                width: 1px;
                height: 1px;
                padding: 0;
                margin: -1px;
                overflow: hidden;
                clip: rect(0, 0, 0, 0);
                white-space: nowrap;
                border: 0;
            }
        `,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GraphViewComponent implements AfterViewInit, OnDestroy {
    private static nextInstanceId = 0;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly vcr = inject(ViewContainerRef);

    @ViewChild('l1Host', { static: true })
    private l1Host?: ElementRef<HTMLDivElement>;

    @ViewChild('sendTriggerBtn')
    private sendTriggerBtn?: ElementRef<HTMLButtonElement>;

    @ViewChild('sendTitleInput')
    private sendTitleInput?: ElementRef<HTMLInputElement>;

    // ---- Inputs (setter pattern, zero ngOnChanges) ----
    private _title: string = 'Network Graph';
    @Input()
    public get Title(): string {
        return this._title;
    }
    public set Title(value: string) {
        this._title = value || 'Network Graph';
        this.syncControllerConfig();
    }

    private _nodes: GraphNode[] = [];
    @Input()
    public get Nodes(): GraphNode[] {
        return this._nodes;
    }
    public set Nodes(value: GraphNode[]) {
        this._nodes = value ?? [];
        this.rebuildLookups();
        this.applyLocalFilterState();
        if (this.mounted) {
            this.remountController();
        }
    }

    private _edges: GraphEdge[] = [];
    @Input()
    public get Edges(): GraphEdge[] {
        return this._edges;
    }
    public set Edges(value: GraphEdge[]) {
        this._edges = value ?? [];
        this.applyLocalFilterState();
        if (this.mounted) {
            this.remountController();
        }
    }

    private _categories: GraphCategoryConfig[] = DEFAULT_GRAPH_CATEGORIES;
    @Input()
    public get Categories(): GraphCategoryConfig[] {
        return this._categories;
    }
    public set Categories(value: GraphCategoryConfig[]) {
        this._categories = value ?? DEFAULT_GRAPH_CATEGORIES;
    }

    private _config?: Partial<GraphViewConfigSpec>;
    @Input()
    public get Config(): Partial<GraphViewConfigSpec> | undefined {
        return this._config;
    }
    public set Config(value: Partial<GraphViewConfigSpec> | undefined) {
        this._config = value;
        if (value?.layoutMode) {
            this._layoutMode = value.layoutMode;
        }
        this.syncControllerConfig();
    }

    private _layoutMode: GraphLayoutMode = 'force';
    @Input()
    public get LayoutMode(): GraphLayoutMode {
        return this._layoutMode;
    }
    public set LayoutMode(value: GraphLayoutMode) {
        if (this._layoutMode !== value) {
            this._layoutMode = value ?? 'force';
            this.syncControllerConfig();
        }
    }

    private _maxHopDistance: number = DEFAULT_MAX_HOP_DISTANCE;
    @Input()
    public get MaxHopDistance(): number {
        return this._maxHopDistance;
    }
    public set MaxHopDistance(value: number) {
        this._maxHopDistance = value ?? DEFAULT_MAX_HOP_DISTANCE;
        this.syncControllerConfig();
    }

    private _selectedNodeId?: string;
    @Input()
    public get SelectedNodeId(): string | undefined {
        return this._selectedNodeId;
    }
    public set SelectedNodeId(value: string | undefined) {
        if (
            value !== undefined &&
            this._selectedNodeId !== undefined &&
            GraphIdsEqual(value, this._selectedNodeId) &&
            this._selectedNodeIds.some((id) => GraphIdsEqual(id, value))
        ) {
            return;
        }
        if (value === undefined && this._selectedNodeId === undefined && this._selectedNodeIds.length === 0) {
            return;
        }
        this._selectedNodeId = value;
        const resolved = value ? (this.findNodeById(value) ?? null) : null;
        this.SelectedNode = resolved;
        this._selectedNodeIds = resolved ? [resolved.ID] : [];
        this.SelectedNodes = resolved ? [resolved] : [];
        if (resolved) {
            this.SelectedEdge = null;
        }
        if (this.controller && !this.controller.IsDestroyed) {
            this.suppressingSelectionEmit = true;
            try {
                if (value) {
                    this.controller.SelectItems([value]);
                } else {
                    this.controller.ClearSelection();
                }
            } finally {
                this.suppressingSelectionEmit = false;
            }
        }
        this.refreshOpenSendPreview();
    }

    private _selectedNodeIds: string[] = [];
    private suppressingSelectionEmit = false;
    @Input()
    public get SelectedNodeIds(): string[] {
        return [...this._selectedNodeIds];
    }
    public set SelectedNodeIds(value: string[] | undefined) {
        const next = value ?? [];
        if (
            next.length === this._selectedNodeIds.length &&
            next.every((id, idx) => GraphIdsEqual(id, this._selectedNodeIds[idx]!))
        ) {
            return;
        }
        this.applyMultiSelection(next, true);
    }

    private _focalNodeId?: string;
    @Input()
    public get FocalNodeId(): string | undefined {
        return this._focalNodeId;
    }
    public set FocalNodeId(value: string | undefined) {
        this._focalNodeId = value;
        if (value !== undefined) {
            this.NeighborhoodFocusNodeId = value || null;
            this.syncControllerConfig();
        }
    }

    private _activeCategoryFilter: string | null = null;
    @Input()
    public get ActiveCategoryFilter(): string | null {
        return this._activeCategoryFilter;
    }
    public set ActiveCategoryFilter(value: string | null) {
        if (this._activeCategoryFilter !== value) {
            this._activeCategoryFilter = value ?? null;
            this.applyLocalFilterState();
            this.syncControllerConfig();
        }
    }

    @Input() public AutoOpenInspector: boolean = false;
    @Input() public CanApproveNodes: boolean = false;
    @Input() public EnableSendToDiagram: boolean = false;
    @Input() public SendToDiagramLabel: string = 'Send Subgraph to MJ Diagram';
    @Input() public SendToDiagramBusy: boolean = false;
    @Input() public ShowToolbar: boolean = true;
    @Input() public ShowLegend: boolean = true;
    @Input() public ShowInspector: boolean = true;
    @Input() public InspectorCustomTemplate?: TemplateRef<{ $implicit: GraphNode }>;
    @Input() public ToolbarActionsTemplate?: TemplateRef<void>;
    @Input() public EmptyStateTemplate?: TemplateRef<void>;
    @Input() public NodeTooltipTemplate?: TemplateRef<GraphNodeTemplateContext>;

    private _ariaLabel?: string;
    
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncControllerConfig();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncControllerConfig();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncControllerConfig();
  }

  @Input()
    public get AriaLabel(): string | undefined {
        return this._ariaLabel;
    }
    public set AriaLabel(value: string | undefined) {
        this._ariaLabel = value;
        this.syncControllerConfig();
    }

    private _keyboardNavigation: boolean = true;
    @Input()
    public get KeyboardNavigation(): boolean {
        return this._keyboardNavigation;
    }
    public set KeyboardNavigation(value: boolean) {
        this._keyboardNavigation = Boolean(value);
        this.syncControllerConfig();
    }

    @Input() public Searchable: boolean = true;
    @Input() public AutoFitOnLoad: boolean = true;
    @Input() public Physics: GraphPhysicsConfig = {
        Repulsion: DEFAULT_PHYSICS_REPULSION,
        LinkDistance: DEFAULT_PHYSICS_LINK_DISTANCE,
        Gravity: DEFAULT_PHYSICS_GRAVITY,
        Damping: DEFAULT_PHYSICS_DAMPING,
        MaxIterations: DEFAULT_PHYSICS_WARMUP_TICKS,
    };

    // ---- Outputs ----
    @Output() public BeforeNodeSelect = new EventEmitter<BeforeNodeSelectEventArgs>();
    @Output() public NodeSelected = new EventEmitter<NodeSelectedEventArgs>();

    @Output() public BeforeEdgeSelect = new EventEmitter<BeforeEdgeSelectEventArgs>();
    @Output() public EdgeSelected = new EventEmitter<EdgeSelectedEventArgs>();

    @Output() public BeforeHopExpand = new EventEmitter<BeforeHopExpandEventArgs>();
    @Output() public HopExpanded = new EventEmitter<HopExpandedEventArgs>();

    @Output() public BeforeLayoutChange = new EventEmitter<BeforeLayoutChangeEventArgs>();
    @Output() public LayoutChanged = new EventEmitter<LayoutChangedEventArgs>();

    @Output() public BeforeNodeNavigate = new EventEmitter<BeforeNodeNavigateEventArgs>();
    @Output() public NodeNavigated = new EventEmitter<NodeNavigatedEventArgs>();

    @Output() public BeforeNodeAction = new EventEmitter<BeforeNodeActionEventArgs>();
    @Output() public NodeAction = new EventEmitter<NodeActionEventArgs>();

    @Output() public CategoryFilterChanged = new EventEmitter<string | null>();
    @Output() public BeforeCategoryFilter = new EventEmitter<BeforeCategoryFilterEventArgs<GraphViewComponent>>();

    @Output() public ViewportTransform = new EventEmitter<ViewportTransformEventArgs>();

    @Output() public SelectionChanged = new EventEmitter<GraphSelectionChangedEventArgs<GraphViewComponent>>();
    @Output() public BeforeSendToDiagram = new EventEmitter<BeforeSendToDiagramEventArgs<GraphViewComponent>>();
    @Output() public SendToDiagramRequested = new EventEmitter<SendToDiagramEventArgs<GraphViewComponent>>();

    // ---- Public State ----
    public FilteredNodes: GraphNode[] = [];
    public SelectedNode: GraphNode | null = null;
    public SelectedNodes: GraphNode[] = [];
    public SelectedEdge: GraphEdge | null = null;
    public HoveredNode: GraphNode | null = null;
    public SearchQuery: string = '';
    public NeighborhoodFocusNodeId: string | null = null;
    public NeighborhoodMaxHops: number | null = null;
    public ConnectedComponentCount: number = 0;
    public HasCycles: boolean = false;
    public LiveAnnouncement: string = '';
    public IsSendPreviewOpen: boolean = false;
    public SendPreview: GraphDiagramScopePreview | null = null;
    public SendDiagramTitle: string = '';
    public readonly KeyboardHelpId = `mj-graph-help-${++GraphViewComponent.nextInstanceId}`;
    public readonly SendPreviewTitleId = `mj-graph-send-title-${GraphViewComponent.nextInstanceId}`;
    public readonly SendTitleInputId = `mj-graph-send-input-${GraphViewComponent.nextInstanceId}`;
    public Scale: number = 1.0;
    public PanX: number = 0;
    public PanY: number = 0;

    private userEditedSendTitle: boolean = false;
    private lastFocusedBeforeSendPreview: HTMLElement | null = null;
    private hasPendingPreviousSelectedNode: boolean = false;
    private pendingPreviousSelectedNode: GraphNode | null = null;

    private controller: MJGraphController | null = null;
    private slotViews = new Map<string, EmbeddedViewRef<unknown>>();
    private nodeByNormalizedId = new Map<string, GraphNode>();
    private mounted: boolean = false;

    /** Underlying pure L1 `MJGraphController` instance once mounted. */
    public get Controller(): MJGraphController | null {
        return this.controller;
    }

    public ngAfterViewInit(): void {
        this.mounted = true;
        this.mountController();
    }

    public ngOnDestroy(): void {
        this.mounted = false;
        this.lastFocusedBeforeSendPreview = null;
        this.hasPendingPreviousSelectedNode = false;
        this.pendingPreviousSelectedNode = null;
        this.destroyAllSlotViews();
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
    }

    // ---- Imperative Public API ----

    public ZoomIn(): void {
        this.Scale = Math.min(MAX_SCALE, this.Scale * ZOOM_STEP_FACTOR);
        this.controller?.ZoomIn();
        this.emitViewportTransform();
    }

    public ZoomOut(): void {
        this.Scale = Math.max(MIN_SCALE, this.Scale / ZOOM_STEP_FACTOR);
        this.controller?.ZoomOut();
        this.emitViewportTransform();
    }

    public FitToView(): void {
        this.controller?.FitToView();
        this.emitViewportTransform();
    }

    public AutoFitToView(_padding: number = 40): void {
        this.FitToView();
    }

    public ResetViewport(): void {
        this.Scale = 1.0;
        this.PanX = 0;
        this.PanY = 0;
        this.controller?.ResetViewport();
        this.emitViewportTransform();
    }

    public Refresh(): void {
        this.applyLocalFilterState();
        this.controller?.Refresh();
        this.syncFromControllerLayout();
        this.cdr.markForCheck();
    }

    public Rearrange(): void {
        this.remountController();
    }

    public SetLayoutMode(mode: GraphLayoutMode): void {
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetLayoutMode(this.toL1LayoutMode(mode));
            return;
        }
        const before = new BeforeLayoutChangeEventArgs(mode, this._layoutMode, this);
        this.BeforeLayoutChange.emit(before);
        if (before.Cancel) return;
        const prev = this._layoutMode;
        this._layoutMode = mode;
        this.LayoutChanged.emit(new LayoutChangedEventArgs(mode, prev, this));
    }

    public SelectNode(id: string): void {
        const node = this.findNodeById(id);
        if (!node) return;
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SelectNode(node.ID);
            return;
        }
        this.selectNodeDirect(node);
    }

    public ClearSelection(): void {
        this.hasPendingPreviousSelectedNode = false;
        this.pendingPreviousSelectedNode = null;
        this.SelectedNode = null;
        this.SelectedNodes = [];
        this._selectedNodeIds = [];
        this._selectedNodeId = undefined;
        this.SelectedEdge = null;
        this.controller?.ClearSelection();
        this.SelectionChanged.emit(new GraphSelectionChangedEventArgs([], [], null, this));
        this.LiveAnnouncement = 'Selection cleared.';
        this.refreshOpenSendPreview();
        this.cdr.markForCheck();
    }

    /** Toggles a node in or out of multi-selection (keyboard `Shift+Space` or `Shift/Ctrl/Cmd+Click`). */
    public ToggleNodeSelection(id: string): void {
        const node = this.findNodeById(id);
        if (!node) return;
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.ToggleNodeSelection(node.ID);
            return;
        }
        const exists = this._selectedNodeIds.some((k) => GraphIdsEqual(k, node.ID));
        const prev = this.SelectedNode;
        if (!exists) {
            const before = new BeforeNodeSelectEventArgs(node, prev, this);
            this.BeforeNodeSelect.emit(before);
            if (before.Cancel) return;
        }
        const nextIds = exists
            ? this._selectedNodeIds.filter((k) => !GraphIdsEqual(k, node.ID))
            : [...this._selectedNodeIds, node.ID];
        this.applyMultiSelection(nextIds, false);
        if (!exists) {
            this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
        }
        this.LiveAnnouncement = exists
            ? `Removed ${node.Label} from selection (${this.SelectedNodes.length} selected).`
            : `Added ${node.Label} to selection (${this.SelectedNodes.length} selected).`;
        this.SelectionChanged.emit(
            new GraphSelectionChangedEventArgs([...this.SelectedNodes], [...this._selectedNodeIds], null, this),
        );
        this.cdr.markForCheck();
    }

    /** Replaces the active multi-selection with `ids` (preserving existing single-select fields). */
    public SelectNodes(ids: readonly string[]): void {
        if (this.controller && !this.controller.IsDestroyed) {
            const validIds = ids
                .map((id) => this.findNodeById(id)?.ID)
                .filter((id): id is string => Boolean(id));
            this.controller.SelectNodes(validIds);
            return;
        }
        this.applyMultiSelection(ids, false);
        this.SelectionChanged.emit(
            new GraphSelectionChangedEventArgs([...this.SelectedNodes], [...this._selectedNodeIds], null, this),
        );
        this.cdr.markForCheck();
    }

    /** Selects every currently visible (filtered) node in the graph. */
    public SelectAllVisibleNodes(): void {
        this.SelectNodes(this.FilteredNodes.map((n) => n.ID));
    }

    /** Computes the §5.8 scope preview from the active visible projection and selection. */
    public BuildSendToDiagramPreview(titleOverride?: string): GraphDiagramScopePreview {
        const activeNodeIds = this._selectedNodeIds.length > 0
            ? this._selectedNodeIds
            : (this.SelectedNode ? [this.SelectedNode.ID] : []);
        return BuildGraphDiagramScopePreview(
            this.FilteredNodes,
            this.VisibleEdges,
            {
                SelectedNodeIds: activeNodeIds,
                SelectedEdgeId: this.SelectedEdge?.ID ?? null,
            },
            this._title,
            {
                GetX: (id: string) => this.GetNodeX(id),
                GetY: (id: string) => this.GetNodeY(id),
            },
            titleOverride,
        );
    }

    /** Opens the accessible confirmation preview showing scope, node/edge/cluster counts, and editable title (§5.8). */
    public OpenSendToDiagramPreview(): void {
        if (this.SendToDiagramBusy || this.FilteredNodes.length === 0) {
            return;
        }
        const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
        this.lastFocusedBeforeSendPreview =
            active && active !== document.body ? active : (this.sendTriggerBtn?.nativeElement ?? null);
        const preview = this.BuildSendToDiagramPreview();
        this.SendPreview = preview;
        this.SendDiagramTitle = preview.Title;
        this.userEditedSendTitle = false;
        this.IsSendPreviewOpen = true;
        this.LiveAnnouncement = `Previewing ${preview.ScopeLabel}: ${preview.NodeCount} nodes, ${preview.EdgeCount} edges, ${preview.ClusterCount} clusters.`;
        this.cdr.detectChanges();
        this.focusSendTitleInput();
    }

    /** Closes the scope preview dialog without emitting a send request and restores trigger focus. */
    public CloseSendToDiagramPreview(): void {
        if (!this.IsSendPreviewOpen) return;
        this.IsSendPreviewOpen = false;
        this.userEditedSendTitle = false;
        this.cdr.detectChanges();
        this.restoreFocusAfterSendPreview();
    }

    public OnSendTitleInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        this.SendDiagramTitle = target?.value ?? '';
        this.userEditedSendTitle = true;
        if (this.SendPreview) {
            this.SendPreview = {
                ...this.SendPreview,
                Title: this.SendDiagramTitle.trim() || this.SendPreview.Title,
            };
        }
    }

    /**
     * Emits the cancelable `BeforeSendToDiagram` event and, unless canceled, dispatches
     * `SendToDiagramRequested` with a freshly computed allowlisted subset projection (§5.8).
     */
    public ConfirmSendToDiagram(titleOverride?: string): boolean {
        if (this.SendToDiagramBusy) {
            return false;
        }
        const desiredTitle = (titleOverride ?? this.SendDiagramTitle).trim() || undefined;
        const freshPreview = this.BuildSendToDiagramPreview(desiredTitle);
        if (freshPreview.NodeCount === 0) {
            this.LiveAnnouncement = 'No visible graph nodes are available to send.';
            this.cdr.markForCheck();
            return false;
        }
        const before = new BeforeSendToDiagramEventArgs(freshPreview, freshPreview.Title, this);
        this.BeforeSendToDiagram.emit(before);
        if (before.Cancel) {
            this.LiveAnnouncement = before.CancelReason?.trim() || 'Send to MJ Diagram canceled.';
            this.cdr.markForCheck();
            return false;
        }
        const wasOpen = this.IsSendPreviewOpen;
        const finalTitle = before.Title.trim() || freshPreview.Title;
        const finalPreview: GraphDiagramScopePreview = { ...freshPreview, Title: finalTitle };
        this.IsSendPreviewOpen = false;
        this.userEditedSendTitle = false;
        this.SendPreview = finalPreview;
        this.SendToDiagramRequested.emit(new SendToDiagramEventArgs(finalPreview, finalTitle, this));
        this.LiveAnnouncement = `Sending "${finalTitle}" (${finalPreview.NodeCount} nodes, ${finalPreview.EdgeCount} edges) to MJ Diagram.`;
        if (wasOpen) {
            this.cdr.detectChanges();
            this.restoreFocusAfterSendPreview();
        } else {
            this.cdr.markForCheck();
        }
        return true;
    }

    /** Direct imperative send trigger (still enforces cancelable `BeforeSendToDiagram`). */
    public RequestSendToDiagram(titleOverride?: string): boolean {
        return this.ConfirmSendToDiagram(titleOverride);
    }

    public SearchNodes(query: string): void {
        this.SearchQuery = query ?? '';
        this.applyLocalFilterState();
        const searchInput = this.l1Host?.nativeElement?.querySelector<HTMLInputElement>('input.mj-graph-search');
        if (searchInput) {
            searchInput.value = this.SearchQuery;
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.cdr.markForCheck();
    }

    public FilterByNeighborhood(nodeId: string, maxHops: number = this._maxHopDistance): void {
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetFocusNode(nodeId, maxHops);
            return;
        }
        this.NeighborhoodFocusNodeId = nodeId;
        this.NeighborhoodMaxHops = maxHops;
        this.applyLocalFilterState();
    }

    public ClearNeighborhoodFilter(): void {
        this.NeighborhoodFocusNodeId = null;
        this.NeighborhoodMaxHops = null;
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetFocusNode(null, this._maxHopDistance);
        }
        this.applyLocalFilterState();
    }

    public ExpandHops(nodeId: string, depth: number): void {
        this.FilterByNeighborhood(nodeId, depth);
    }

    public ToggleCategoryFilter(category: string | null): void {
        const next = category && this._activeCategoryFilter?.toLowerCase() === category.toLowerCase() ? null : category;
        const before = new BeforeCategoryFilterEventArgs<GraphViewComponent>(next, this._activeCategoryFilter, this);
        this.BeforeCategoryFilter.emit(before);
        if (before.Cancel) return;
        this._activeCategoryFilter = next;
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.CategoryFilterChanged.emit(next);
        this.cdr.markForCheck();
    }

    public IsCategoryFilterActive(category: string): boolean {
        return this._activeCategoryFilter !== null && this._activeCategoryFilter.toLowerCase() === category.toLowerCase();
    }

    public ApplyFilters(): void {
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.cdr.markForCheck();
    }

    public GetState(): GraphViewState {
        return {
            LayoutMode: this._layoutMode,
            ActiveCategoryFilter: this._activeCategoryFilter,
            SearchQuery: this.SearchQuery,
            SelectedNodeId: this.SelectedNode?.ID ?? null,
            SelectedNodeIds: [...this._selectedNodeIds],
            SelectedEdgeId: this.SelectedEdge?.ID ?? null,
            NeighborhoodFocusNodeId: this.NeighborhoodFocusNodeId,
            NeighborhoodMaxHops: this.NeighborhoodMaxHops,
            Viewport: { Scale: this.Scale, PanX: this.PanX, PanY: this.PanY },
        };
    }

    public ApplyState(state: Partial<GraphViewState>): void {
        if (state.LayoutMode !== undefined) {
            this._layoutMode = state.LayoutMode;
        }
        if (state.ActiveCategoryFilter !== undefined) {
            this._activeCategoryFilter = state.ActiveCategoryFilter;
        }
        if (state.SearchQuery !== undefined) {
            this.SearchQuery = state.SearchQuery;
        }
        if (state.NeighborhoodFocusNodeId !== undefined) {
            this.NeighborhoodFocusNodeId = state.NeighborhoodFocusNodeId;
            if (state.NeighborhoodFocusNodeId === null) {
                this.NeighborhoodMaxHops = null;
            }
        }
        if (state.NeighborhoodMaxHops !== undefined) {
            this.NeighborhoodMaxHops = state.NeighborhoodMaxHops;
        }
        if (state.SelectedNodeIds && state.SelectedNodeIds.length > 0) {
            this.applyMultiSelection(state.SelectedNodeIds, true);
        } else if (state.SelectedNodeId !== undefined) {
            this.SelectedNodeId = state.SelectedNodeId ?? undefined;
        }
        if (state.SelectedEdgeId !== undefined) {
            const foundEdge = state.SelectedEdgeId
                ? (this._edges.find((e) => GraphIdsEqual(e.ID, state.SelectedEdgeId!)) ?? null)
                : null;
            this.SelectedEdge = foundEdge;
        }
        if (state.Viewport) {
            this.Scale = state.Viewport.Scale;
            this.PanX = state.Viewport.PanX;
            this.PanY = state.Viewport.PanY;
        }
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.cdr.markForCheck();
    }

    public Export(format: 'json' | 'csv'): string {
        if (this.controller && !this.controller.IsDestroyed) {
            return this.controller.Export(format);
        }
        if (format === 'json') {
            return JSON.stringify({ Nodes: this.FilteredNodes, Edges: this.VisibleEdges }, null, 2);
        }
        const header = 'ID,Label,Category';
        const rows = this.FilteredNodes.map((n) => `${n.ID},"${n.Label.replace(/"/g, '""')}",${n.Category ?? ''}`);
        return [header, ...rows].join('\n');
    }

    // ---- Interaction & Navigation Helpers ----

    public OnNodeClick(node: GraphNode, event?: MouseEvent): void {
        if (event && (event.shiftKey || event.metaKey || event.ctrlKey)) {
            this.ToggleNodeSelection(node.ID);
            return;
        }
        this.SelectNode(node.ID);
    }

    public OnEdgeClick(edge: GraphEdge, _event?: MouseEvent): void {
        if (
            this.controller &&
            !this.controller.IsDestroyed &&
            this.controller.Layout?.Edges.some((e) => GraphIdsEqual(e.ID, edge.ID))
        ) {
            this.controller.SelectEdge(edge.ID);
            return;
        }
        const src = this.findNodeById(edge.SourceID) ?? null;
        const tgt = this.findNodeById(edge.TargetID) ?? null;
        const before = new BeforeEdgeSelectEventArgs(edge, src, tgt, this);
        this.BeforeEdgeSelect.emit(before);
        if (before.Cancel) return;
        this.SelectedNode = null;
        this.SelectedNodes = [];
        this._selectedNodeIds = [];
        this._selectedNodeId = undefined;
        this.SelectedEdge = edge;
        this.EdgeSelected.emit(new EdgeSelectedEventArgs(edge, src, tgt, this));
        this.SelectionChanged.emit(new GraphSelectionChangedEventArgs([], [], edge, this));
        this.refreshOpenSendPreview();
        this.cdr.markForCheck();
    }

    public OnNodeMouseEnter(node: GraphNode, _event?: MouseEvent): void {
        this.HoveredNode = node;
    }

    public OnNodeMouseLeave(): void {
        this.HoveredNode = null;
    }

    public NavigateToEntity(node: GraphNode): void {
        const entityName = typeof node.Data?.['EntityName'] === 'string' ? node.Data['EntityName'] : undefined;
        const recordId = typeof node.Data?.['RecordID'] === 'string' ? node.Data['RecordID'] : node.ID;
        const before = new BeforeNodeNavigateEventArgs(node, entityName, recordId, this);
        this.BeforeNodeNavigate.emit(before);
        if (before.Cancel) return;
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, entityName, recordId, this));
    }

    public NavigateToGrounding(node: GraphNode, grounding: GraphGroundingItem): void {
        const before = new BeforeNodeNavigateEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this);
        this.BeforeNodeNavigate.emit(before);
        if (before.Cancel) return;
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this));
    }

    public TriggerNodeAction(
        node: GraphNode,
        action: GraphNodeActionKind,
        payload?: Record<string, unknown>,
    ): void {
        if (action === 'approve' && !this.CanApproveNodes) return;
        const before = new BeforeNodeActionEventArgs(node, action, payload, this);
        this.BeforeNodeAction.emit(before);
        if (before.Cancel) return;
        this.NodeAction.emit(new NodeActionEventArgs(node, action, payload, this));
    }

    // ---- Read-Only Query Helpers ----

    public get VisibleEdges(): GraphEdge[] {
        const visibleIds = new Set(this.FilteredNodes.map((n) => NormalizeGraphId(n.ID)));
        return this._edges.filter(
            (e) => visibleIds.has(NormalizeGraphId(e.SourceID)) && visibleIds.has(NormalizeGraphId(e.TargetID)),
        );
    }

    public get ConflictCount(): number {
        return this._nodes.reduce((sum, n) => sum + (n.Conflicts?.length ?? 0), 0);
    }

    public get ProposedCount(): number {
        return this._nodes.filter((n) => n.Status === 'Proposed' || n.Status === 'Draft').length;
    }

    public GetNodeX(id: string): number {
        const pos = this.controller?.Layout?.Nodes.find((n) => GraphIdsEqual(n.ID, id));
        if (pos) return pos.X;
        const node = this.findNodeById(id);
        return node?.X ?? node?.x ?? 0;
    }

    public GetNodeY(id: string): number {
        const pos = this.controller?.Layout?.Nodes.find((n) => GraphIdsEqual(n.ID, id));
        if (pos) return pos.Y;
        const node = this.findNodeById(id);
        return node?.Y ?? node?.y ?? 0;
    }

    public GetCategoryConfig(category?: string): GraphCategoryConfig {
        const key = (category ?? 'custom').toLowerCase();
        return (
            this._categories.find((c) => c.Category.toLowerCase() === key) ??
            DEFAULT_GRAPH_CATEGORIES.find((c) => c.Category.toLowerCase() === key) ??
            DEFAULT_GRAPH_CATEGORIES[DEFAULT_GRAPH_CATEGORIES.length - 1]
        );
    }

    public get ActiveCategories(): GraphCategoryConfig[] {
        const present = new Set(this._nodes.map((n) => (n.Category ?? 'custom').toLowerCase()));
        return this._categories.filter((c) => present.has(c.Category.toLowerCase()));
    }

    public GetCategoryLabel(category?: string): string {
        return this.GetCategoryConfig(category).Label;
    }

    public GetNodeColor(node: GraphNode): string {
        return node.Color ?? this.GetCategoryConfig(node.Category).Color;
    }

    public GetNodeIcon(node: GraphNode): string {
        return node.IconClass ?? this.GetCategoryConfig(node.Category).IconClass ?? 'fa-solid fa-circle-nodes';
    }

    public GetNodeEdgeCount(id: string): number {
        return this._edges.filter((e) => GraphIdsEqual(e.SourceID, id) || GraphIdsEqual(e.TargetID, id)).length;
    }

    public IsNodeSelected(node: GraphNode): boolean {
        if (this.SelectedNode !== null && GraphIdsEqual(this.SelectedNode.ID, node.ID)) {
            return true;
        }
        return this._selectedNodeIds.some((id) => GraphIdsEqual(id, node.ID));
    }

    public IsFocalNode(node: GraphNode): boolean {
        const focal = this.NeighborhoodFocusNodeId ?? this._focalNodeId;
        return focal != null && GraphIdsEqual(focal, node.ID);
    }

    // ---- Pure L1 Containment Wiring ----

    private mountController(): void {
        const hostEl = this.l1Host?.nativeElement;
        if (!hostEl) return;

        this.rebuildLookups();
        this.applyLocalFilterState();

        const ctrl = new MJGraphController({
            Container: hostEl,
            Nodes: this.toL1Nodes(),
            Edges: this.toL1Edges(),
            Config: this.buildL1Config(),
            AriaLabel: this._ariaLabel || this._title,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this._keyboardNavigation,
            Slots: this.buildSlotHooks(),
        });
        this.controller = ctrl;

        ctrl.On('BeforeGraphNodeSelect', (l1Args: BeforeGraphNodeSelectEventArgs) => {
            const node = this.findNodeById(l1Args.NodeId);
            if (!node) return;
            const before = new BeforeNodeSelectEventArgs(node, this.SelectedNode, this);
            this.BeforeNodeSelect.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
                this.hasPendingPreviousSelectedNode = false;
                this.pendingPreviousSelectedNode = null;
            } else {
                this.hasPendingPreviousSelectedNode = true;
                this.pendingPreviousSelectedNode = this.SelectedNode;
            }
        });

        ctrl.On('AfterGraphNodeSelect', (l1Args: AfterGraphNodeSelectEventArgs) => {
            const node = this.findNodeById(l1Args.NodeId);
            if (!node) return;
            const prev = this.hasPendingPreviousSelectedNode
                ? this.pendingPreviousSelectedNode
                : this.SelectedNode;
            this.hasPendingPreviousSelectedNode = false;
            this.pendingPreviousSelectedNode = null;
            this.SelectedNode = node;
            this._selectedNodeId = node.ID;
            this.SelectedEdge = null;
            this.syncSelectedNodesFromController();
            this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
            this.LiveAnnouncement = this.SelectedNodes.length > 1
                ? `Selected ${this.SelectedNodes.length} nodes (latest: ${node.Label}).`
                : `Selected node ${node.Label}.`;
            this.refreshOpenSendPreview();
            this.cdr.markForCheck();
        });

        ctrl.On('AfterSelectionChange', (l1Args: AfterSelectionChangeEventArgs) => {
            this.syncSelectedNodesFromKeys(l1Args.SelectedKeys);
            if (l1Args.SelectedKeys.length > 0 || !ctrl.SelectedEdgeId) {
                this.SelectedEdge = null;
            }
            if (!this.suppressingSelectionEmit) {
                this.SelectionChanged.emit(
                    new GraphSelectionChangedEventArgs([...this.SelectedNodes], [...this._selectedNodeIds], this.SelectedEdge, this),
                );
            }
            this.refreshOpenSendPreview();
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeGraphEdgeSelect', (l1Args: BeforeGraphEdgeSelectEventArgs) => {
            const edge = this._edges.find((e) => GraphIdsEqual(e.ID, l1Args.EdgeId));
            if (!edge) return;
            const src = this.findNodeById(edge.SourceID) ?? null;
            const tgt = this.findNodeById(edge.TargetID) ?? null;
            const before = new BeforeEdgeSelectEventArgs(edge, src, tgt, this);
            this.BeforeEdgeSelect.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphEdgeSelect', (l1Args: AfterGraphEdgeSelectEventArgs) => {
            const edge = this._edges.find((e) => GraphIdsEqual(e.ID, l1Args.EdgeId));
            if (!edge) return;
            const src = this.findNodeById(edge.SourceID) ?? null;
            const tgt = this.findNodeById(edge.TargetID) ?? null;
            this.hasPendingPreviousSelectedNode = false;
            this.pendingPreviousSelectedNode = null;
            this.SelectedNode = null;
            this.SelectedNodes = [];
            this._selectedNodeIds = [];
            this._selectedNodeId = undefined;
            this.SelectedEdge = edge;
            this.EdgeSelected.emit(new EdgeSelectedEventArgs(edge, src, tgt, this));
            this.SelectionChanged.emit(new GraphSelectionChangedEventArgs([], [], edge, this));
            this.LiveAnnouncement = `Selected edge ${edge.Label || edge.ID}.`;
            this.refreshOpenSendPreview();
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeGraphLayoutChange', (l1Args: BeforeGraphLayoutChangeEventArgs) => {
            const before = new BeforeLayoutChangeEventArgs(l1Args.NextMode, l1Args.PreviousMode, this);
            this.BeforeLayoutChange.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphLayoutChange', (l1Args: AfterGraphLayoutChangeEventArgs) => {
            const prev = this._layoutMode;
            this._layoutMode = l1Args.Mode;
            this.syncFromControllerLayout();
            this.LayoutChanged.emit(new LayoutChangedEventArgs(l1Args.Mode, prev, this));
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeGraphFocusChange', (l1Args: BeforeGraphFocusChangeEventArgs) => {
            if (!l1Args.NextFocusNodeId) return;
            const node = this.findNodeById(l1Args.NextFocusNodeId);
            if (!node) return;
            const before = new BeforeHopExpandEventArgs(
                node,
                l1Args.MaxHops,
                this.NeighborhoodMaxHops ?? 0,
                this,
            );
            this.BeforeHopExpand.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphFocusChange', (l1Args: AfterGraphFocusChangeEventArgs) => {
            this.NeighborhoodFocusNodeId = l1Args.FocusNodeId;
            this.NeighborhoodMaxHops = l1Args.FocusNodeId ? l1Args.MaxHops : null;
            this.syncFromControllerLayout();
            if (l1Args.FocusNodeId) {
                const node = this.findNodeById(l1Args.FocusNodeId);
                if (node) {
                    this.HopExpanded.emit(
                        new HopExpandedEventArgs(node, this.FilteredNodes, this.VisibleEdges, l1Args.MaxHops, this),
                    );
                }
            }
            this.cdr.markForCheck();
        });

        ctrl.On('AfterRefresh', () => {
            this.syncFromControllerLayout();
            this.cdr.markForCheck();
        });

        this.syncFromControllerLayout();
        this.suppressingSelectionEmit = true;
        try {
            if (this._selectedNodeIds.length > 0) {
                ctrl.SelectItems(this._selectedNodeIds);
            } else if (this._selectedNodeId) {
                ctrl.SelectItems([this._selectedNodeId]);
            }
        } finally {
            this.suppressingSelectionEmit = false;
        }
    }

    private remountController(): void {
        this.hasPendingPreviousSelectedNode = false;
        this.pendingPreviousSelectedNode = null;
        this.destroyAllSlotViews();
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
        this.mountController();
    }

    private syncControllerConfig(): void {
        if (!this.controller || this.controller.IsDestroyed) return;
        this.controller.Update({
            Config: this.buildL1Config(),
            AriaLabel: this._ariaLabel || this._title,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this._keyboardNavigation,
            Slots: this.buildSlotHooks(),
        });
        this.syncFromControllerLayout();
    }

    private buildL1Config(): GraphViewConfigSpec {
        const hiddenCategories = this.computeHiddenCategoriesForL1();
        return {
            ...(this._config ?? {}),
            layoutMode: this.toL1LayoutMode(this._layoutMode),
            focusNodeId: this.NeighborhoodFocusNodeId ?? this._focalNodeId ?? null,
            maxHops: this.NeighborhoodMaxHops ?? this._maxHopDistance,
            hiddenCategories,
        };
    }

    private computeHiddenCategoriesForL1(): string[] {
        if (!this._activeCategoryFilter) {
            return this._config?.hiddenCategories ? [...this._config.hiddenCategories] : [];
        }
        const activeLower = this._activeCategoryFilter.toLowerCase();
        const hidden = new Set<string>();
        for (const n of this._nodes) {
            const cat = n.Category ?? 'custom';
            if (cat.toLowerCase() !== activeLower) {
                hidden.add(cat);
            }
        }
        return Array.from(hidden);
    }

    private buildSlotHooks(): Partial<DisplaySlotHooks> {
        const slots: Partial<DisplaySlotHooks> = {};
        if (this.EmptyStateTemplate) {
            const tpl = this.EmptyStateTemplate;
            slots.RenderEmpty = (container: HTMLElement) => {
                this.projectSlot('empty', container, tpl, undefined);
            };
        }
        if (this.ToolbarActionsTemplate) {
            const tpl = this.ToolbarActionsTemplate;
            slots.RenderToolbar = (container: HTMLElement) => {
                this.projectSlot('toolbar', container, tpl, undefined);
            };
        }
        return slots;
    }

    private projectSlot<TCtx>(
        slotKey: string,
        container: HTMLElement,
        template: TemplateRef<TCtx>,
        context: TCtx,
    ): void {
        const existing = this.slotViews.get(slotKey);
        if (existing) {
            existing.destroy();
            this.slotViews.delete(slotKey);
        }
        const view = this.vcr.createEmbeddedView(template, context);
        view.detectChanges();
        this.slotViews.set(slotKey, view);
        container.textContent = '';
        for (const node of view.rootNodes) {
            container.appendChild(node as Node);
        }
    }

    private destroyAllSlotViews(): void {
        for (const view of this.slotViews.values()) {
            view.destroy();
        }
        this.slotViews.clear();
    }

    private toL1Nodes(): GraphNodeInput[] {
        return this._nodes.map((n) => ({
            ID: n.ID,
            Label: n.Label,
            Category: n.Category,
            Weight: n.Radius,
        }));
    }

    private toL1Edges(): GraphEdgeInput[] {
        return this._edges.map((e) => ({
            ID: e.ID,
            SourceID: e.SourceID,
            TargetID: e.TargetID,
            Label: e.Label,
            Weight: e.Weight,
            Directed: e.Direction !== 'undirected',
        }));
    }

    private toL1LayoutMode(mode: GraphLayoutMode): L1GraphLayoutMode {
        if (mode === 'force' || mode === 'circular' || mode === 'hierarchy' || mode === 'grid') {
            return mode;
        }
        return 'force';
    }

    private syncFromControllerLayout(): void {
        const layout = this.controller?.Layout;
        if (!layout) return;
        this.ConnectedComponentCount = layout.ConnectedComponents.length;
        this.HasCycles = layout.HasCycles;
        const layoutIds = new Set(layout.Nodes.map((n) => NormalizeGraphId(n.ID)));
        this.FilteredNodes = this._nodes.filter((n) => layoutIds.has(NormalizeGraphId(n.ID)));
        this.refreshOpenSendPreview();
    }

    private applyLocalFilterState(): void {
        const catFilter = this._activeCategoryFilter?.toLowerCase() ?? null;
        const query = this.SearchQuery.trim().toLowerCase();
        this.FilteredNodes = this._nodes.filter((n) => {
            if (catFilter && (n.Category ?? '').toLowerCase() !== catFilter) return false;
            if (query && !n.Label.toLowerCase().includes(query) && !n.ID.toLowerCase().includes(query)) return false;
            return true;
        });
    }

    private rebuildLookups(): void {
        this.nodeByNormalizedId.clear();
        for (const n of this._nodes) {
            const key = NormalizeGraphId(n.ID);
            if (!this.nodeByNormalizedId.has(key)) {
                this.nodeByNormalizedId.set(key, n);
            }
        }
    }

    private findNodeById(id: string): GraphNode | undefined {
        return this.nodeByNormalizedId.get(NormalizeGraphId(id));
    }

    private selectNodeDirect(node: GraphNode): void {
        const before = new BeforeNodeSelectEventArgs(node, this.SelectedNode, this);
        this.BeforeNodeSelect.emit(before);
        if (before.Cancel) return;
        const prev = this.SelectedNode;
        this.SelectedNode = node;
        this.SelectedNodes = [node];
        this._selectedNodeIds = [node.ID];
        this._selectedNodeId = node.ID;
        this.SelectedEdge = null;
        this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
        this.SelectionChanged.emit(new GraphSelectionChangedEventArgs([node], [node.ID], null, this));
        this.refreshOpenSendPreview();
        this.cdr.markForCheck();
    }

    private applyMultiSelection(ids: readonly string[], pushToController: boolean): void {
        const resolvedNodes: GraphNode[] = [];
        const seen = new Set<string>();
        for (const rawId of ids) {
            const node = this.findNodeById(rawId);
            if (!node) continue;
            const norm = NormalizeGraphId(node.ID);
            if (seen.has(norm)) continue;
            seen.add(norm);
            resolvedNodes.push(node);
        }
        this.SelectedNodes = resolvedNodes;
        this._selectedNodeIds = resolvedNodes.map((n) => n.ID);
        this.SelectedNode = resolvedNodes.length > 0 ? resolvedNodes[resolvedNodes.length - 1] : null;
        this._selectedNodeId = this.SelectedNode?.ID;
        if (resolvedNodes.length > 0) {
            this.SelectedEdge = null;
        }
        if (pushToController && this.controller && !this.controller.IsDestroyed) {
            this.controller.SelectItems(this._selectedNodeIds);
        }
        this.refreshOpenSendPreview();
    }

    private syncSelectedNodesFromController(): void {
        if (!this.controller || this.controller.IsDestroyed) return;
        this.syncSelectedNodesFromKeys(this.controller.SelectedNodeIds);
    }

    private syncSelectedNodesFromKeys(keys: readonly string[]): void {
        const resolved: GraphNode[] = [];
        const seen = new Set<string>();
        for (const key of keys) {
            const node = this.findNodeById(key);
            if (!node) continue;
            const norm = NormalizeGraphId(node.ID);
            if (seen.has(norm)) continue;
            seen.add(norm);
            resolved.push(node);
        }
        this.SelectedNodes = resolved;
        this._selectedNodeIds = resolved.map((n) => n.ID);
        if (resolved.length === 0) {
            this.SelectedNode = null;
            this._selectedNodeId = undefined;
        } else {
            this.SelectedNode = resolved[resolved.length - 1];
            this._selectedNodeId = this.SelectedNode.ID;
        }
    }

    private refreshOpenSendPreview(): void {
        if (!this.IsSendPreviewOpen) return;
        const overrideTitle = this.userEditedSendTitle ? this.SendDiagramTitle : undefined;
        const updated = this.BuildSendToDiagramPreview(overrideTitle);
        this.SendPreview = updated;
        if (!this.userEditedSendTitle) {
            this.SendDiagramTitle = updated.Title;
        }
    }

    private focusSendTitleInput(): void {
        const input = this.sendTitleInput?.nativeElement;
        if (input && typeof input.focus === 'function') {
            input.focus();
            return;
        }
        queueMicrotask(() => {
            if (this.IsSendPreviewOpen) {
                this.sendTitleInput?.nativeElement?.focus();
            }
        });
    }

    private restoreFocusAfterSendPreview(): void {
        const preferred = this.lastFocusedBeforeSendPreview;
        this.lastFocusedBeforeSendPreview = null;
        const trigger = this.sendTriggerBtn?.nativeElement ?? null;
        const target = preferred && preferred.isConnected ? preferred : trigger;
        if (target && typeof target.focus === 'function') {
            target.focus();
        }
    }

    private emitViewportTransform(): void {
        this.ViewportTransform.emit(
            new ViewportTransformEventArgs({ Scale: this.Scale, PanX: this.PanX, PanY: this.PanY }, this),
        );
    }
}
