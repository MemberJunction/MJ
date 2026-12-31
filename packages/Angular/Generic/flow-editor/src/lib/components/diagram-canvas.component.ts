import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import {
  ComputeDiagramRoutes,
  ComputeDocumentBounds,
  ComputeFitViewport,
  DiagramIdsEqual,
  type AfterDiagramDeleteEventArgs,
  type AfterDiagramEdgeCreateEventArgs,
  type AfterDiagramGroupAddEventArgs,
  type AfterDiagramGroupMoveEventArgs,
  type AfterDiagramNodeAddEventArgs,
  type AfterDiagramNodeMoveEventArgs,
  type AfterDiagramSelectionChangeEventArgs,
  type BeforeDiagramDeleteEventArgs,
  type BeforeDiagramDocumentMutationEventArgs,
  type BeforeDiagramEdgeCreateEventArgs,
  type BeforeDiagramGroupAddEventArgs,
  type BeforeDiagramGroupMoveEventArgs,
  type BeforeDiagramNodeAddEventArgs,
  type BeforeDiagramNodeMoveEventArgs,
  type BeforeDiagramSelectionChangeEventArgs,
  type DiagramAlignment,
  type DiagramDistributionAxis,
  type DiagramDocument,
  type DiagramDocumentChangedEventArgs,
  type DiagramEdgeRouting,
  type DiagramElementActivatedEventArgs,
  type DiagramLayoutDirection,
  type DiagramSelection,
  type DiagramSvgExportOptions,
  type DiagramViewport,
  type DiagramViewportChangedEventArgs,
} from '@memberjunction/diagram-core';
import {
  DEFAULT_DIAGRAM_STENCILS,
  MJDiagramCanvasController,
  type DiagramCanvasEventMap,
  type DiagramCanvasOptions,
  type DiagramNodeCustomRenderer,
  type DiagramStencilDefinition,
} from '@memberjunction/diagram-core/dom';

const EMPTY_DIAGRAM_DOCUMENT: DiagramDocument = {
  ID: 'empty-diagram',
  Nodes: [],
  Edges: [],
  Groups: [],
};

/** Default FitToView padding (px) matching MJDiagramCanvasController. */
const STAGE_FIT_PADDING_PX = 56;
/** Top safe-area inset (px) reserved below the floating toolbar during FitToView so upper shapes/groups never clip behind toolbar controls. */
const TOOLBAR_FIT_TOP_INSET_PX = 52;
/** Upper zoom clamp for FitToView matching MJDiagramCanvasController. */
const DEFAULT_MAX_FIT_SCALE = 1.25;

/**
 * Generic, domain-agnostic Angular wrapper (`<mj-diagram-canvas>`) mounting the
 * framework-free L1 `MJDiagramCanvasController` from `@memberjunction/diagram-core/dom`.
 *
 * Reusable across any Angular surface (Explorer dashboards, Data Explorer ERDs,
 * Architecture Docs, Org Charts, Workflows, BizApps) with zero Router or entity coupling.
 * Load `@memberjunction/diagram-core/diagram-canvas.css` in the host stylesheet (already
 * imported globally by MJExplorer).
 */
@Component({
  selector: 'mj-diagram-canvas',
  standalone: true,
  host: { 'data-mj-ui-layer': 'L2A', 'data-mj-ui-name': 'mj-diagram-canvas' },
  template: `<div #canvasHost class="mj-diagram-canvas-host"></div>`,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
      }
      .mj-diagram-canvas-host {
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiagramCanvasComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('canvasHost', { static: true })
  private canvasHost?: ElementRef<HTMLDivElement>;

  private controller: MJDiagramCanvasController | null = null;
  private mounted = false;
  private toolbarFitClickHandler: ((evt: MouseEvent) => void) | null = null;
  private initialToolbarFitRaf: number | null = null;

  // ── Inputs (getter/setter pattern — zero ngOnChanges) ───────

  private _document: DiagramDocument = EMPTY_DIAGRAM_DOCUMENT;
  private lastEmittedDocument: DiagramDocument | null = null;
  @Input()
  public get Document(): DiagramDocument {
    return this._document;
  }
  public set Document(value: DiagramDocument | null | undefined) {
    const next = value ?? EMPTY_DIAGRAM_DOCUMENT;
    if (
      this.controller &&
      !this.controller.IsDestroyed &&
      (next === this._document || next === this.controller.Document || next === this.lastEmittedDocument)
    ) {
      this._document = next;
      return;
    }
    this._document = next;
    this.lastEmittedDocument = null;
    if (this.controller && !this.controller.IsDestroyed) {
      const sameDocument = DiagramIdsEqual(this.controller.Document.ID, this._document.ID);
      this.controller.SetDocument(this._document, {
        PreserveHistory: this._controlled && sameDocument,
        AutoFit: this._autoFitOnDocumentChange,
      });
    }
  }

  /**
   * Synchronously commits a controlled document update with an explicit history transition
   * (`'record' | 'undo' | 'redo' | 'none'`) so toolbar `CanUndo`/`CanRedo` stay in lockstep
   * with host-owned draft history (F-5).
   */
  public ApplyControlledDocument(
    document: DiagramDocument,
    historyAction: 'record' | 'undo' | 'redo' | 'none',
  ): void {
    this._document = document;
    this.lastEmittedDocument = document;
    if (this.controller && !this.controller.IsDestroyed) {
      const sameDocument = DiagramIdsEqual(this.controller.Document.ID, document.ID);
      this.controller.SetDocument(document, {
        PreserveHistory: this._controlled && sameDocument,
        AutoFit: this._autoFitOnDocumentChange,
        HistoryAction: historyAction,
      });
      this.cdr.markForCheck();
    }
  }

  /**
   * Resets controlled undo/redo history in the underlying L1 canvas controller when switching
   * sessions, refreshing versions, resolving conflicts, or rebasing (§2.4.2).
   */
  public ResetControlledHistory(document?: DiagramDocument): void {
    const next = document ?? this._document;
    this._document = next;
    this.lastEmittedDocument = next;
    if (this.controller && !this.controller.IsDestroyed) {
      this.controller.SetDocument(next, {
        PreserveHistory: false,
        AutoFit: this._autoFitOnDocumentChange,
      });
      this.cdr.markForCheck();
    }
  }

  private _controlled = false;
  @Input()
  public get Controlled(): boolean {
    return this._controlled;
  }
  public set Controlled(value: boolean) {
    this._controlled = Boolean(value);
    this.updateOption({ Controlled: this._controlled });
  }

  private _readOnly = false;
  @Input()
  public get ReadOnly(): boolean {
    return this._readOnly;
  }
  public set ReadOnly(value: boolean) {
    this._readOnly = Boolean(value);
    this.updateOption({ ReadOnly: this._readOnly });
  }

  private _showToolbar = true;
  @Input()
  public get ShowToolbar(): boolean {
    return this._showToolbar;
  }
  public set ShowToolbar(value: boolean) {
    this._showToolbar = Boolean(value);
    this.updateOption({ ShowToolbar: this._showToolbar });
  }

  private _showPalette = true;
  @Input()
  public get ShowPalette(): boolean {
    return this._showPalette;
  }
  public set ShowPalette(value: boolean) {
    this._showPalette = Boolean(value);
    this.updateOption({ ShowPalette: this._showPalette });
  }

  private _showMinimap = true;
  @Input()
  public get ShowMinimap(): boolean {
    return this._showMinimap;
  }
  public set ShowMinimap(value: boolean) {
    this._showMinimap = Boolean(value);
    this.updateOption({ ShowMinimap: this._showMinimap });
  }

  private _showGrid: boolean | undefined;
  @Input()
  public get ShowGrid(): boolean {
    return this._showGrid ?? this._document?.ShowGrid ?? true;
  }
  public set ShowGrid(value: boolean | undefined) {
    this._showGrid = value === undefined ? undefined : Boolean(value);
    this.updateOption({ ShowGrid: this._showGrid });
  }

  private _showStatusBar = true;
  @Input()
  public get ShowStatusBar(): boolean {
    return this._showStatusBar;
  }
  public set ShowStatusBar(value: boolean) {
    this._showStatusBar = Boolean(value);
    this.updateOption({ ShowStatusBar: this._showStatusBar });
  }

  private _gridSize: number | undefined;
  @Input()
  public get GridSize(): number | undefined {
    return this._gridSize;
  }
  public set GridSize(value: number | undefined) {
    this._gridSize = value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
    this.updateOption({ GridSize: this._gridSize });
  }

  private _routingStyle: DiagramEdgeRouting | undefined;
  @Input()
  public get RoutingStyle(): DiagramEdgeRouting | undefined {
    return this._routingStyle;
  }
  public set RoutingStyle(value: DiagramEdgeRouting | undefined) {
    this._routingStyle = value;
    this.updateOption({ RoutingStyle: this._routingStyle });
  }

  private _layoutDirection: DiagramLayoutDirection | undefined;
  @Input()
  public get LayoutDirection(): DiagramLayoutDirection | undefined {
    return this._layoutDirection;
  }
  public set LayoutDirection(value: DiagramLayoutDirection | undefined) {
    this._layoutDirection = value;
    this.updateOption({ LayoutDirection: this._layoutDirection });
  }

  private _autoFitOnMount = true;
  @Input()
  public get AutoFitOnMount(): boolean {
    return this._autoFitOnMount;
  }
  public set AutoFitOnMount(value: boolean) {
    this._autoFitOnMount = Boolean(value);
  }

  private _autoFitOnDocumentChange = false;
  @Input()
  public get AutoFitOnDocumentChange(): boolean {
    return this._autoFitOnDocumentChange;
  }
  public set AutoFitOnDocumentChange(value: boolean) {
    this._autoFitOnDocumentChange = Boolean(value);
  }

  private _ariaLabel: string | undefined;
  @Input()
  public get AriaLabel(): string | undefined {
    return this._ariaLabel;
  }
  public set AriaLabel(value: string | undefined) {
    this._ariaLabel = value?.trim() || undefined;
    this.updateOption({ AriaLabel: this._ariaLabel });
  }

  private _stencils: readonly DiagramStencilDefinition[] = DEFAULT_DIAGRAM_STENCILS;
  @Input()
  public get Stencils(): readonly DiagramStencilDefinition[] {
    return this._stencils;
  }
  public set Stencils(value: readonly DiagramStencilDefinition[]) {
    this._stencils = value ?? DEFAULT_DIAGRAM_STENCILS;
    this.updateOption({ Stencils: this._stencils });
  }

  private _renderCustomNode?: DiagramNodeCustomRenderer;
  @Input()
  public get RenderCustomNode(): DiagramNodeCustomRenderer | undefined {
    return this._renderCustomNode;
  }
  public set RenderCustomNode(value: DiagramNodeCustomRenderer | undefined) {
    this._renderCustomNode = value;
    this.updateOption({ RenderCustomNode: this._renderCustomNode });
  }

  // ── Outputs (Before*/After* cancelable + informational) ─────

  @Output() public BeforeSelectionChange = new EventEmitter<BeforeDiagramSelectionChangeEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterSelectionChange = new EventEmitter<AfterDiagramSelectionChangeEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeNodeMove = new EventEmitter<BeforeDiagramNodeMoveEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterNodeMove = new EventEmitter<AfterDiagramNodeMoveEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeGroupMove = new EventEmitter<BeforeDiagramGroupMoveEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterGroupMove = new EventEmitter<AfterDiagramGroupMoveEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeEdgeCreate = new EventEmitter<BeforeDiagramEdgeCreateEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterEdgeCreate = new EventEmitter<AfterDiagramEdgeCreateEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeNodeAdd = new EventEmitter<BeforeDiagramNodeAddEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterNodeAdd = new EventEmitter<AfterDiagramNodeAddEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeGroupAdd = new EventEmitter<BeforeDiagramGroupAddEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterGroupAdd = new EventEmitter<AfterDiagramGroupAddEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeDelete = new EventEmitter<BeforeDiagramDeleteEventArgs<MJDiagramCanvasController>>();
  @Output() public AfterDelete = new EventEmitter<AfterDiagramDeleteEventArgs<MJDiagramCanvasController>>();
  @Output() public BeforeDocumentMutation = new EventEmitter<BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>>();
  @Output() public DocumentChanged = new EventEmitter<DiagramDocumentChangedEventArgs<MJDiagramCanvasController>>();
  @Output() public ViewportChanged = new EventEmitter<DiagramViewportChangedEventArgs<MJDiagramCanvasController>>();
  @Output() public ElementActivated = new EventEmitter<DiagramElementActivatedEventArgs<MJDiagramCanvasController>>();
  @Output() public AnnotationActivated = new EventEmitter<DiagramCanvasEventMap['AnnotationActivated']>();
  @Output() public OperationsRequested = new EventEmitter<DiagramCanvasEventMap['OperationsRequested']>();

  /** Underlying pure L1 `MJDiagramCanvasController` instance once mounted. */
  public get Controller(): MJDiagramCanvasController | null {
    return this.controller;
  }

  public get CanUndo(): boolean {
    return this.controller?.CanUndo ?? false;
  }

  public get CanRedo(): boolean {
    return this.controller?.CanRedo ?? false;
  }

  public ngAfterViewInit(): void {
    this.mounted = true;
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.mounted = false;
    if (this.initialToolbarFitRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.initialToolbarFitRaf);
      this.initialToolbarFitRaf = null;
    }
    const hostEl = this.canvasHost?.nativeElement;
    if (hostEl && this.toolbarFitClickHandler) {
      hostEl.removeEventListener('click', this.toolbarFitClickHandler, true);
      this.toolbarFitClickHandler = null;
    }
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  // ── Imperative Public API ───────────────────────────────────

  public ZoomIn(): void {
    this.controller?.ZoomIn();
  }

  public ZoomOut(): void {
    this.controller?.ZoomOut();
  }

  public FitToView(): void {
    this.fitWithToolbarSafeInset(true);
  }

  public ResetViewport(): void {
    this.controller?.ResetViewport();
  }

  public CenterOnNode(nodeID: string): void {
    this.controller?.CenterOnNode(nodeID);
  }

  public SetViewport(viewport: DiagramViewport): void {
    this.controller?.SetViewport(viewport, true);
  }

  public Select(selection: Partial<DiagramSelection>): boolean {
    return this.controller?.Select(selection) ?? false;
  }

  public ClearSelection(): boolean {
    return this.controller?.ClearSelection() ?? false;
  }

  public AutoLayout(direction?: DiagramLayoutDirection): void {
    this.controller?.AutoLayout(direction);
  }

  public AlignSelected(alignment: DiagramAlignment): void {
    this.controller?.AlignSelected(alignment);
  }

  public DistributeSelected(axis: DiagramDistributionAxis): void {
    this.controller?.DistributeSelected(axis);
  }

  public Undo(): boolean {
    return this.controller?.Undo() ?? false;
  }

  public Redo(): boolean {
    return this.controller?.Redo() ?? false;
  }

  public DeleteSelected(): boolean {
    return this.controller?.DeleteSelected() ?? false;
  }

  public ExportSvg(options?: DiagramSvgExportOptions): string {
    return this.controller?.ExportSvg(options) ?? '';
  }

  public ExportMermaid(): string {
    return this.controller?.ExportMermaid() ?? '';
  }

  public ExportJson(pretty: boolean = true): string {
    return this.controller?.ExportJson(pretty) ?? '{}';
  }

  // ── Private L1 Controller Wiring ────────────────────────────

  private mountController(): void {
    const hostEl = this.canvasHost?.nativeElement;
    if (!hostEl) return;

    const ctrl = new MJDiagramCanvasController(hostEl, {
      Document: this._document,
      Controlled: this._controlled,
      ReadOnly: this._readOnly,
      ShowToolbar: this._showToolbar,
      ShowPalette: this._showPalette,
      ShowMinimap: this._showMinimap,
      ...(this._showGrid !== undefined ? { ShowGrid: this._showGrid } : {}),
      ShowStatusBar: this._showStatusBar,
      GridSize: this._gridSize,
      RoutingStyle: this._routingStyle,
      LayoutDirection: this._layoutDirection,
      AutoFitOnMount: this._autoFitOnMount && !this._showToolbar,
      AriaLabel: this._ariaLabel,
      Stencils: this._stencils,
      RenderCustomNode: this._renderCustomNode,
    });
    this.controller = ctrl;

    this.toolbarFitClickHandler = (evt: MouseEvent) => {
      if (!this._showToolbar) return;
      const target = evt.target as HTMLElement | null;
      if (target?.closest('[data-tool-id="fit"]')) {
        evt.preventDefault();
        evt.stopImmediatePropagation();
        this.fitWithToolbarSafeInset(true);
      }
    };
    hostEl.addEventListener('click', this.toolbarFitClickHandler, true);

    if (this._autoFitOnMount && this._showToolbar) {
      const stageEl = hostEl.querySelector<HTMLElement>('.mj-diagram-stage');
      if (stageEl && stageEl.clientWidth > 0 && stageEl.clientHeight > 0) {
        this.fitWithToolbarSafeInset(false);
      } else if (typeof requestAnimationFrame === 'function') {
        this.initialToolbarFitRaf = requestAnimationFrame(() => {
          this.initialToolbarFitRaf = null;
          this.fitWithToolbarSafeInset(false);
        });
      } else {
        this.fitWithToolbarSafeInset(false);
      }
    }

    ctrl.On('BeforeSelectionChange', (args) => this.BeforeSelectionChange.emit(args));
    ctrl.On('AfterSelectionChange', (args) => {
      this.AfterSelectionChange.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeNodeMove', (args) => this.BeforeNodeMove.emit(args));
    ctrl.On('AfterNodeMove', (args) => {
      this.AfterNodeMove.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeGroupMove', (args) => this.BeforeGroupMove.emit(args));
    ctrl.On('AfterGroupMove', (args) => {
      this.AfterGroupMove.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeEdgeCreate', (args) => this.BeforeEdgeCreate.emit(args));
    ctrl.On('AfterEdgeCreate', (args) => {
      this.AfterEdgeCreate.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeNodeAdd', (args) => this.BeforeNodeAdd.emit(args));
    ctrl.On('AfterNodeAdd', (args) => {
      this.AfterNodeAdd.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeGroupAdd', (args) => this.BeforeGroupAdd.emit(args));
    ctrl.On('AfterGroupAdd', (args) => {
      this.AfterGroupAdd.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeDelete', (args) => this.BeforeDelete.emit(args));
    ctrl.On('AfterDelete', (args) => {
      this.AfterDelete.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('BeforeDocumentMutation', (args) => this.BeforeDocumentMutation.emit(args));
    ctrl.On('DocumentChanged', (args) => {
      this._document = args.Document;
      this.lastEmittedDocument = args.Document;
      this.DocumentChanged.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('ViewportChanged', (args) => {
      this.ViewportChanged.emit(args);
      this.cdr.markForCheck();
    });
    ctrl.On('ElementActivated', (args) => this.ElementActivated.emit(args));
    ctrl.On('AnnotationActivated', (args) => this.AnnotationActivated.emit(args));
    ctrl.On('OperationsRequested', (args) => this.OperationsRequested.emit(args));
  }

  private fitWithToolbarSafeInset(emitEvent: boolean): void {
    if (!this.controller || this.controller.IsDestroyed) return;
    const hostEl = this.canvasHost?.nativeElement;
    const stageEl = hostEl?.querySelector<HTMLElement>('.mj-diagram-stage') ?? hostEl;
    const vw = stageEl?.clientWidth ?? 0;
    const vh = stageEl?.clientHeight ?? 0;
    const topInset =
      this._showToolbar && vh > TOOLBAR_FIT_TOP_INSET_PX + STAGE_FIT_PADDING_PX * 2
        ? TOOLBAR_FIT_TOP_INSET_PX
        : 0;
    if (topInset === 0 || vw <= 0 || vh <= 0) {
      this.controller.FitToView(emitEvent);
      return;
    }
    const doc = this.controller.Document;
    const routes = ComputeDiagramRoutes(doc);
    const contentBounds = ComputeDocumentBounds(
      { Nodes: doc.Nodes, Groups: doc.Groups },
      {
        ExtraBounds: [...routes.Values()].map((r) => r.Bounds),
        ExtraRects: (doc.Annotations ?? []).map((a) => ({
          X: a.Position.X,
          Y: a.Position.Y,
          Width: a.Size.Width,
          Height: a.Size.Height,
        })),
      },
    );
    if (!contentBounds) {
      this.controller.FitToView(emitEvent);
      return;
    }
    const fitted = ComputeFitViewport(
      [{ X: contentBounds.MinX, Y: contentBounds.MinY, Width: contentBounds.Width, Height: contentBounds.Height }],
      vw,
      vh - topInset,
      { Padding: STAGE_FIT_PADDING_PX, MaxScale: DEFAULT_MAX_FIT_SCALE },
    );
    if (fitted) {
      this.controller.SetViewport({ ...fitted, Y: fitted.Y + topInset }, emitEvent);
    } else {
      this.controller.FitToView(emitEvent);
    }
  }

  private updateOption(partial: Partial<Omit<DiagramCanvasOptions, 'Document'>>): void {
    if (!this.mounted || !this.controller || this.controller.IsDestroyed) return;
    this.controller.UpdateOptions(partial);
  }
}
