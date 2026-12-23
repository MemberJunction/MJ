import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ContentChild,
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
import type { DisplayRecord, KanbanViewConfigSpec } from '@memberjunction/display-core';
import {
    MJKanbanController,
    type KanbanSlotHooks,
} from '@memberjunction/display-core/dom';
import {
    ComputeKanbanSelection,
    KanbanAfterCardMoveEvent,
    KanbanBeforeCardMoveEvent,
    KanbanBeforeColumnCollapseEvent,
    KanbanBeforeQuickAddEvent,
    KanbanBeforeSwimlaneCollapseEvent,
    KanbanBoardViewState,
    KanbanCardBadgesTemplateContext,
    KanbanCardData,
    KanbanCardMovedEvent,
    KanbanCardTemplateContext,
    KanbanColumnCollapseEvent,
    KanbanColumnDef,
    KanbanColumnFooterTemplateContext,
    KanbanColumnHeaderTemplateContext,
    KanbanColumnSummary,
    KanbanEmptyColumnTemplateContext,
    KanbanQuickAddEvent,
    KanbanSelectionChangeEvent,
    KanbanSwimlaneCollapseEvent,
    KanbanSwimlaneDefinition,
} from '../models/kanban.models';
import { KanbanIdSet, KanbanIdsEqual } from '../utils/kanban-id.util';

const MIN_PERCENT = 0; // Lower clamp bound for card progress percentage
const MAX_PERCENT = 100; // Upper clamp bound for card progress percentage

/**
 * Pure L1A Angular thin containment shell over {@link MJKanbanController}
 * (`@memberjunction/display-core/dom`). Zero recreated board markup or widget CSS.
 */
@Component({
    selector: 'mj-kanban-board',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div #l1Host class="mj-ng-l1-host"></div>`,
    styles: [`
        :host {
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            min-width: 0;
            min-height: 0;
        }

        .mj-ng-l1-host {
            display: flex;
            flex-direction: column;
            flex: 1 1 auto;
            width: 100%;
            height: 100%;
            min-width: 0;
            min-height: 0;
        }
    `],
})
export class MjKanbanBoardComponent<T = Record<string, unknown>> implements AfterViewInit, OnDestroy {
    private static nextInstanceId = 0;
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly vcr = inject(ViewContainerRef);

    @ViewChild('l1Host', { static: true })
    private l1HostRef!: ElementRef<HTMLDivElement>;

    private controller: MJKanbanController | null = null;
    private readonly embeddedViews: EmbeddedViewRef<unknown>[] = [];
    private readonly hostCleanups: Array<() => void> = [];
    private cardById = new Map<string, KanbanCardData<T>>();
    private columnByKey = new Map<string, KanbanColumnDef>();
    private swimlaneByKey = new Map<string, KanbanSwimlaneDefinition>();
    private selectionAnchorID: string | null = null;
    private syncingFromController = false;

    private columns: KanbanColumnDef[] = [];
    private cards: KanbanCardData<T>[] = [];
    private swimlanes: KanbanSwimlaneDefinition[] = [];
    private readOnly = false;
    private enableSelection = false;
    private selectedIDs: string[] = [];
    private collapsedColumns: string[] = [];
    private collapsedSwimlanes: string[] = [];
    private enableColumnCollapse = true;
    private enableQuickAdd = false;
    private quickAddPlaceholder = 'Enter title...';
    private quickAddButtonLabel = 'Add card';
    private emptyColumnText = 'Drop here';
    private emptyColumnReadOnlyText = 'No items';
    private ariaLabel = 'Kanban board';
    private keyboardNavigation = true;
    private configOverride: Partial<KanbanViewConfigSpec> | null = null;

    // --------------- Inputs (setter pattern) ---------------

    @Input()
    public get Columns(): KanbanColumnDef[] {
        return this.columns;
    }
    public set Columns(value: KanbanColumnDef[]) {
        this.columns = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get Cards(): KanbanCardData<T>[] {
        return this.cards;
    }
    public set Cards(value: KanbanCardData<T>[]) {
        this.cards = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get Swimlanes(): KanbanSwimlaneDefinition[] {
        return this.swimlanes;
    }
    public set Swimlanes(value: KanbanSwimlaneDefinition[]) {
        this.swimlanes = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get ReadOnly(): boolean {
        return this.readOnly;
    }
    public set ReadOnly(value: boolean) {
        this.readOnly = value;
        this.scheduleSync();
    }

    @Input()
    public get EnableSelection(): boolean {
        return this.enableSelection;
    }
    public set EnableSelection(value: boolean) {
        this.enableSelection = value;
        this.scheduleSync();
    }

    @Input()
    public get SelectedIDs(): string[] {
        return this.selectedIDs;
    }
    public set SelectedIDs(value: string[]) {
        this.selectedIDs = Array.isArray(value) ? [...value] : [];
        if (this.controller && !this.syncingFromController) {
            this.controller.SelectItems(this.selectedIDs);
        }
    }

    @Input()
    public get CollapsedColumns(): string[] {
        return this.collapsedColumns;
    }
    public set CollapsedColumns(value: string[]) {
        this.collapsedColumns = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get CollapsedSwimlanes(): string[] {
        return this.collapsedSwimlanes;
    }
    public set CollapsedSwimlanes(value: string[]) {
        this.collapsedSwimlanes = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get EnableColumnCollapse(): boolean {
        return this.enableColumnCollapse;
    }
    public set EnableColumnCollapse(value: boolean) {
        this.enableColumnCollapse = value;
        this.scheduleSync();
    }

    @Input()
    public get EnableQuickAdd(): boolean {
        return this.enableQuickAdd;
    }
    public set EnableQuickAdd(value: boolean) {
        this.enableQuickAdd = value;
        this.scheduleSync();
    }

    @Input()
    public get QuickAddPlaceholder(): string {
        return this.quickAddPlaceholder;
    }
    public set QuickAddPlaceholder(value: string) {
        this.quickAddPlaceholder = value;
    }

    @Input()
    public get QuickAddButtonLabel(): string {
        return this.quickAddButtonLabel;
    }
    public set QuickAddButtonLabel(value: string) {
        this.quickAddButtonLabel = value;
    }

    @Input()
    public get EmptyColumnText(): string {
        return this.emptyColumnText;
    }
    public set EmptyColumnText(value: string) {
        this.emptyColumnText = value;
    }

    @Input()
    public get EmptyColumnReadOnlyText(): string {
        return this.emptyColumnReadOnlyText;
    }
    public set EmptyColumnReadOnlyText(value: string) {
        this.emptyColumnReadOnlyText = value;
    }

    
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
    public get AriaLabel(): string {
        return this.ariaLabel;
    }
    public set AriaLabel(value: string) {
        this.ariaLabel = value;
        this.scheduleSync();
    }

    @Input()
    public get KeyboardNavigation(): boolean {
        return this.keyboardNavigation;
    }
    public set KeyboardNavigation(value: boolean) {
        this.keyboardNavigation = value;
        this.scheduleSync();
    }

    @Input()
    public get Config(): Partial<KanbanViewConfigSpec> | null {
        return this.configOverride;
    }
    public set Config(value: Partial<KanbanViewConfigSpec> | null) {
        this.configOverride = value;
        this.scheduleSync();
    }

    @Input() CardTemplateInput: TemplateRef<KanbanCardTemplateContext<T>> | null = null;
    @Input() CardBadgesTemplateInput: TemplateRef<KanbanCardBadgesTemplateContext<T>> | null = null;
    @Input() ColumnHeaderTemplateInput: TemplateRef<KanbanColumnHeaderTemplateContext<T>> | null = null;
    @Input() ColumnFooterTemplateInput: TemplateRef<KanbanColumnFooterTemplateContext<T>> | null = null;
    @Input() EmptyColumnTemplateInput: TemplateRef<KanbanEmptyColumnTemplateContext> | null = null;

    @ContentChild('cardTemplate') public ContentCardTemplate?: TemplateRef<KanbanCardTemplateContext<T>>;
    @ContentChild('cardBadgesTemplate') public ContentCardBadgesTemplate?: TemplateRef<KanbanCardBadgesTemplateContext<T>>;
    @ContentChild('cardBadges') public ContentCardBadgesAlias?: TemplateRef<KanbanCardBadgesTemplateContext<T>>;
    @ContentChild('columnHeaderTemplate') public ContentColumnHeaderTemplate?: TemplateRef<KanbanColumnHeaderTemplateContext<T>>;
    @ContentChild('columnFooterTemplate') public ContentColumnFooterTemplate?: TemplateRef<KanbanColumnFooterTemplateContext<T>>;
    @ContentChild('emptyColumnTemplate') public ContentEmptyColumnTemplate?: TemplateRef<KanbanEmptyColumnTemplateContext>;

    // --------------- Outputs ---------------

    @Output() BeforeCardMove = new EventEmitter<KanbanBeforeCardMoveEvent<T>>();
    @Output() AfterCardMove = new EventEmitter<KanbanAfterCardMoveEvent<T>>();
    @Output() CardMoved = new EventEmitter<KanbanCardMovedEvent<T>>();
    @Output() CardClicked = new EventEmitter<KanbanCardData<T>>();
    @Output() CardDoubleClicked = new EventEmitter<KanbanCardData<T>>();
    @Output() BeforeQuickAdd = new EventEmitter<KanbanBeforeQuickAddEvent>();
    @Output() AfterQuickAdd = new EventEmitter<KanbanQuickAddEvent>();
    @Output() QuickAdd = new EventEmitter<KanbanQuickAddEvent>();
    @Output() SelectionChange = new EventEmitter<KanbanSelectionChangeEvent<T>>();
    @Output() SelectedIDsChange = new EventEmitter<string[]>();
    @Output() BeforeColumnCollapse = new EventEmitter<KanbanBeforeColumnCollapseEvent<MjKanbanBoardComponent<T>>>();
    @Output() CollapsedColumnsChange = new EventEmitter<string[]>();
    @Output() ColumnCollapseToggle = new EventEmitter<KanbanColumnCollapseEvent>();
    @Output() BeforeSwimlaneCollapse = new EventEmitter<KanbanBeforeSwimlaneCollapseEvent<MjKanbanBoardComponent<T>>>();
    @Output() CollapsedSwimlanesChange = new EventEmitter<string[]>();
    @Output() SwimlaneCollapseToggle = new EventEmitter<KanbanSwimlaneCollapseEvent>();

    // --------------- Public mirrored state ---------------

    public DragCardID: string | null = null;
    public DragCard: KanbanCardData<T> | null = null;
    public DragSourceColumn: string | null = null;
    public DragSourceSwimlane: string | undefined = undefined;
    public DragOverColumn: string | null = null;
    public DragOverSwimlane: string | undefined = undefined;
    public ActiveQuickAddCellKey: string | null = null;
    public QuickAddDraftTitle = '';
    public LiveAnnouncement = '';
    public readonly KeyboardHelpId = `mj-kanban-help-${++MjKanbanBoardComponent.nextInstanceId}`;

    /** Underlying L1 vanilla DOM controller instance. */
    public get Controller(): MJKanbanController | null {
        return this.controller;
    }

    public get EffectiveCardTemplate(): TemplateRef<KanbanCardTemplateContext<T>> | null {
        return this.CardTemplateInput ?? this.ContentCardTemplate ?? null;
    }

    public get EffectiveCardBadgesTemplate(): TemplateRef<KanbanCardBadgesTemplateContext<T>> | null {
        return this.CardBadgesTemplateInput ?? this.ContentCardBadgesTemplate ?? this.ContentCardBadgesAlias ?? null;
    }

    public get EffectiveColumnHeaderTemplate(): TemplateRef<KanbanColumnHeaderTemplateContext<T>> | null {
        return this.ColumnHeaderTemplateInput ?? this.ContentColumnHeaderTemplate ?? null;
    }

    public get EffectiveColumnFooterTemplate(): TemplateRef<KanbanColumnFooterTemplateContext<T>> | null {
        return this.ColumnFooterTemplateInput ?? this.ContentColumnFooterTemplate ?? null;
    }

    public get EffectiveEmptyColumnTemplate(): TemplateRef<KanbanEmptyColumnTemplateContext> | null {
        return this.EmptyColumnTemplateInput ?? this.ContentEmptyColumnTemplate ?? null;
    }

    // --------------- Lifecycle ---------------

    public ngAfterViewInit(): void {
        const hostEl = this.l1HostRef.nativeElement;
        this.controller = new MJKanbanController({
            KeyField: 'ID',
            AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this.keyboardNavigation,
            Config: this.buildControllerConfig(),
            Slots: this.buildSlotHooks(),
        });

        this.wireControllerEvents();
        this.attachHostListeners(hostEl);
        this.controller.Mount(hostEl);
        this.syncController();
    }

    public ngOnDestroy(): void {
        for (const cleanup of this.hostCleanups) {
            cleanup();
        }
        this.hostCleanups.length = 0;
        this.clearEmbeddedViews();
        this.controller?.Destroy();
        this.controller = null;
    }

    // --------------- Public API & helpers ---------------

    public IsDragging(cardID: string): boolean {
        return this.DragCardID !== null && KanbanIdsEqual(this.DragCardID, cardID);
    }

    /** @deprecated Use {@link IsDragging}. */
    public isDragging(cardID: string): boolean {
        return this.IsDragging(cardID);
    }

    public GetColumnCards(columnKey: string): KanbanCardData<T>[] {
        return this.cards.filter((c) => c.ColumnKey === columnKey);
    }

    /** @deprecated Use {@link GetColumnCards}. */
    public getColumnCards(columnKey: string): KanbanCardData<T>[] {
        return this.GetColumnCards(columnKey);
    }

    public GetSwimlaneCards(swimlaneKey: string): KanbanCardData<T>[] {
        return this.cards.filter((c) => (c.SwimlaneKey ?? '') === swimlaneKey);
    }

    public GetCellCards(columnKey: string, swimlaneKey?: string | null): KanbanCardData<T>[] {
        if (swimlaneKey == null) {
            return this.GetColumnCards(columnKey);
        }
        return this.cards.filter((c) => c.ColumnKey === columnKey && (c.SwimlaneKey ?? '') === swimlaneKey);
    }

    public IsColumnOverWip(col: KanbanColumnDef, cardCount: number): boolean {
        return col.WipLimit !== undefined && col.WipLimit > 0 && cardCount > col.WipLimit;
    }

    public IsColumnAtWip(col: KanbanColumnDef, cardCount: number): boolean {
        return col.WipLimit !== undefined && col.WipLimit > 0 && cardCount === col.WipLimit;
    }

    public ResolveColumnSummary(
        col: KanbanColumnDef,
        swimlane?: KanbanSwimlaneDefinition,
    ): KanbanColumnSummary | undefined {
        return swimlane?.ColumnSummaries?.[col.Key] ?? col.Summary;
    }

    public IsColumnCollapsed(col: KanbanColumnDef): boolean {
        return this.collapsedColumns.some((k) => k.toLowerCase() === col.Key.toLowerCase()) || Boolean(col.Collapsed);
    }

    public IsSwimlaneCollapsed(lane: KanbanSwimlaneDefinition): boolean {
        return this.collapsedSwimlanes.some((k) => k.toLowerCase() === lane.Key.toLowerCase()) || Boolean(lane.Collapsed);
    }

    public ToggleColumnCollapsed(columnKey: string): void {
        if (!this.enableColumnCollapse) return;
        if (this.controller) {
            this.controller.ToggleColumn(columnKey);
            return;
        }
        const currentlyCollapsed = this.collapsedColumns.some((k) => k.toLowerCase() === columnKey.toLowerCase());
        const nextCollapsed = !currentlyCollapsed;
        const before = new KanbanBeforeColumnCollapseEvent(columnKey, nextCollapsed, this);
        this.BeforeColumnCollapse.emit(before);
        if (before.Cancel) return;

        this.collapsedColumns = nextCollapsed
            ? [...this.collapsedColumns, columnKey]
            : this.collapsedColumns.filter((k) => k.toLowerCase() !== columnKey.toLowerCase());
        this.CollapsedColumnsChange.emit([...this.collapsedColumns]);
        this.ColumnCollapseToggle.emit({ ColumnKey: columnKey, Collapsed: nextCollapsed, CollapsedColumns: [...this.collapsedColumns] });
    }

    public ToggleSwimlaneCollapsed(swimlaneKey: string): void {
        const currentlyCollapsed = this.collapsedSwimlanes.some((k) => k.toLowerCase() === swimlaneKey.toLowerCase());
        const nextCollapsed = !currentlyCollapsed;
        const before = new KanbanBeforeSwimlaneCollapseEvent(swimlaneKey, nextCollapsed, this);
        this.BeforeSwimlaneCollapse.emit(before);
        if (before.Cancel) return;

        this.collapsedSwimlanes = nextCollapsed
            ? [...this.collapsedSwimlanes, swimlaneKey]
            : this.collapsedSwimlanes.filter((k) => k.toLowerCase() !== swimlaneKey.toLowerCase());
        this.controller?.ToggleSwimlane(swimlaneKey);
        this.CollapsedSwimlanesChange.emit([...this.collapsedSwimlanes]);
        this.SwimlaneCollapseToggle.emit({ SwimlaneKey: swimlaneKey, Collapsed: nextCollapsed, CollapsedSwimlanes: [...this.collapsedSwimlanes] });
        this.cdr.markForCheck();
    }

    public Refresh(): void {
        this.syncController();
        this.cdr.markForCheck();
    }

    public MoveCard(cardID: string, toColumn: string, toSwimlane?: string): boolean {
        if (this.readOnly || !this.controller) return false;
        const targetCol = this.columns.find((c) => c.Key === toColumn);
        if (targetCol && targetCol.CanDrop === false) return false;
        return this.controller.MoveCard(cardID, toColumn, toSwimlane);
    }

    public SelectCards(ids: readonly string[]): void {
        const set = new KanbanIdSet(ids);
        const valid = this.cards.filter((c) => set.Has(c.ID));
        this.selectedIDs = valid.map((c) => c.ID);
        this.selectionAnchorID = this.selectedIDs[this.selectedIDs.length - 1] ?? null;
        this.controller?.SelectItems(this.selectedIDs);
        this.emitSelectionChange();
        this.cdr.markForCheck();
    }

    public ClearSelection(): void {
        this.selectedIDs = [];
        this.selectionAnchorID = null;
        this.controller?.ClearSelection();
        this.emitSelectionChange();
        this.cdr.markForCheck();
    }

    public ExpandAll(): void {
        this.collapsedColumns = [];
        this.collapsedSwimlanes = [];
        this.controller?.ExpandAll();
        this.CollapsedColumnsChange.emit([]);
        this.CollapsedSwimlanesChange.emit([]);
        this.cdr.markForCheck();
    }

    public CollapseAll(): void {
        this.collapsedColumns = this.columns.map((c) => c.Key);
        this.collapsedSwimlanes = this.swimlanes.map((s) => s.Key);
        this.controller?.CollapseAll();
        this.CollapsedColumnsChange.emit([...this.collapsedColumns]);
        this.CollapsedSwimlanesChange.emit([...this.collapsedSwimlanes]);
        this.cdr.markForCheck();
    }

    public GetState(): KanbanBoardViewState {
        return {
            SelectedIDs: [...this.selectedIDs],
            CollapsedColumns: [...this.collapsedColumns],
            CollapsedSwimlanes: [...this.collapsedSwimlanes],
        };
    }

    public ApplyState(state: Partial<KanbanBoardViewState>): void {
        if (state.SelectedIDs) this.selectedIDs = [...state.SelectedIDs];
        if (state.CollapsedColumns) this.collapsedColumns = [...state.CollapsedColumns];
        if (state.CollapsedSwimlanes) this.collapsedSwimlanes = [...state.CollapsedSwimlanes];
        this.syncController();
        this.controller?.SelectItems(this.selectedIDs);
        this.cdr.markForCheck();
    }

    public GetColumnCollapseHandler(columnKey: string): () => void {
        return () => this.ToggleColumnCollapsed(columnKey);
    }

    public IsCardSelected(cardID: string): boolean {
        return this.selectedIDs.some((id) => KanbanIdsEqual(id, cardID));
    }

    public GetCardSelectHandler(card: KanbanCardData<T>): (event: MouseEvent) => void {
        return (event: MouseEvent) => this.OnSelectionCheckboxClick(event, card);
    }

    public OnSelectionCheckboxClick(event: MouseEvent, card: KanbanCardData<T>): void {
        event.stopPropagation();
        if (!this.enableSelection) return;
        const orderedIDs = this.cards.map((c) => c.ID);
        const result = ComputeKanbanSelection(orderedIDs, this.selectedIDs, this.selectionAnchorID, card.ID, {
            ShiftKey: event.shiftKey,
            Toggle: true,
        });
        this.selectedIDs = result.SelectedIDs;
        this.selectionAnchorID = result.NextAnchorID;
        this.controller?.SelectItems(this.selectedIDs);
        this.emitSelectionChange();
        this.cdr.markForCheck();
    }

    public OnCardClick(event: MouseEvent, card: KanbanCardData<T>): void {
        if (this.enableSelection && (event.metaKey || event.ctrlKey || event.shiftKey)) {
            this.OnSelectionCheckboxClick(event, card);
            return;
        }
        this.CardClicked.emit(card);
    }

    public BuildCellKey(columnKey: string, swimlaneKey?: string | null): string {
        return `${swimlaneKey ?? '__root__'}::${columnKey}`;
    }

    public PriorityToneClass(priority: string): string {
        const lower = priority.trim().toLowerCase();
        if (lower.includes('crit') || lower.includes('urgent') || lower.includes('high')) return 'priority-high';
        if (lower.includes('med') || lower.includes('normal')) return 'priority-medium';
        return 'priority-low';
    }

    public ClampPercent(value: number): number {
        return Math.max(MIN_PERCENT, Math.min(MAX_PERCENT, Math.round(value)));
    }

    // --------------- Private helpers ---------------

    private scheduleSync(): void {
        if (this.controller && !this.syncingFromController) {
            this.syncController();
        }
    }

    private syncController(): void {
        if (!this.controller) return;
        this.clearEmbeddedViews();

        this.cardById.clear();
        this.columnByKey.clear();
        this.swimlaneByKey.clear();

        for (const col of this.columns) {
            this.columnByKey.set(col.Key, col);
        }
        for (const lane of this.swimlanes) {
            this.swimlaneByKey.set(lane.Key, lane);
        }

        const records: DisplayRecord[] = [];
        for (const card of this.cards) {
            this.cardById.set(card.ID, card);
            records.push({
                ID: card.ID,
                Title: card.Title,
                Subtitle: card.Subtitle ?? '',
                ColumnKey: card.ColumnKey,
                SwimlaneKey: card.SwimlaneKey ?? '',
                Priority: card.Priority ?? card.BadgeText ?? '',
                MetadataID: card.MetadataID ?? '',
                DueDateText: card.DueDateText ?? card.FooterText ?? '',
                AvatarText: card.AvatarText ?? card.AvatarLabel ?? '',
                ProgressPercent: card.ProgressPercent ?? null,
            });
        }

        this.controller.Update({
            Records: records,
            KeyField: 'ID',
            AriaLabel: this.ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this.keyboardNavigation,
            Config: this.buildControllerConfig(),
            Slots: this.buildSlotHooks(),
        });

        this.applyColumnLabelsAndEmptySlots();
    }

    private buildControllerConfig(): KanbanViewConfigSpec {
        const wipLimits: Record<string, number> = {};
        for (const col of this.columns) {
            if (col.WipLimit !== undefined && col.WipLimit > 0) {
                wipLimits[col.Key] = col.WipLimit;
            }
        }
        return {
            groupByField: 'ColumnKey',
            titleField: 'Title',
            subtitleField: 'Subtitle',
            badgeField: 'Priority',
            swimlaneField: this.swimlanes.length > 0 ? 'SwimlaneKey' : undefined,
            columnOrder: this.columns.map((c) => c.Key),
            includeUnassignedColumn: this.columns.length === 0,
            wipLimits: Object.keys(wipLimits).length > 0 ? wipLimits : undefined,
            collapsedColumns: [...this.collapsedColumns],
            collapsedSwimlanes: [...this.collapsedSwimlanes],
            allowCardDrag: !this.readOnly,
            enableQuickAdd: this.enableQuickAdd && !this.readOnly,
            ...(this.configOverride ?? {}),
        };
    }

    private buildSlotHooks(): Partial<KanbanSlotHooks> {
        const slots: Partial<KanbanSlotHooks> = {};

        const cardTpl = this.EffectiveCardTemplate;
        if (cardTpl) {
            slots.RenderCard = (container, _rec, cardId) => {
                const card = this.findCardById(cardId);
                if (!card) return;
                const column = this.findColumnByKey(card.ColumnKey);
                const swimlane = card.SwimlaneKey ? this.swimlaneByKey.get(card.SwimlaneKey) : undefined;
                this.mountTemplate(container, cardTpl, {
                    $implicit: card,
                    card,
                    column,
                    swimlane,
                    selected: this.IsCardSelected(card.ID),
                    toggleSelect: this.GetCardSelectHandler(card),
                });
            };
        }

        const headerTpl = this.EffectiveColumnHeaderTemplate;
        if (headerTpl) {
            slots.RenderColumnHeader = (container, col, swimlaneKey) => {
                const colDef = this.findColumnByKey(col.Key);
                const laneDef = swimlaneKey ? this.swimlaneByKey.get(swimlaneKey) : undefined;
                const cellCards = this.GetCellCards(col.Key, swimlaneKey);
                this.mountTemplate(container, headerTpl, {
                    $implicit: colDef,
                    column: colDef,
                    cards: cellCards,
                    count: cellCards.length,
                    isOverWip: this.IsColumnOverWip(colDef, cellCards.length),
                    isAtWip: this.IsColumnAtWip(colDef, cellCards.length),
                    summary: this.ResolveColumnSummary(colDef, laneDef),
                    collapsed: col.IsCollapsed,
                    toggleCollapse: this.GetColumnCollapseHandler(col.Key),
                });
            };
        }

        const footerTpl = this.EffectiveColumnFooterTemplate;
        if (footerTpl) {
            slots.RenderColumnFooter = (container, col, swimlaneKey) => {
                const colDef = this.findColumnByKey(col.Key);
                const laneDef = swimlaneKey ? this.swimlaneByKey.get(swimlaneKey) : undefined;
                const cellCards = this.GetCellCards(col.Key, swimlaneKey);
                this.mountTemplate(container, footerTpl, {
                    $implicit: colDef,
                    column: colDef,
                    swimlane: laneDef,
                    cards: cellCards,
                });
            };
        }

        return slots;
    }

    private applyColumnLabelsAndEmptySlots(): void {
        const hostEl = this.l1HostRef?.nativeElement;
        if (!hostEl) return;

        // Sync human-friendly column labels from KanbanColumnDef.Label onto L1 column titles
        if (!this.EffectiveColumnHeaderTemplate) {
            const colEls = hostEl.querySelectorAll<HTMLElement>('.mj-kb-col[data-column-key]');
            for (const colEl of Array.from(colEls)) {
                const key = colEl.getAttribute('data-column-key') ?? '';
                const def = this.columnByKey.get(key);
                if (!def) continue;
                const titleEl = colEl.querySelector<HTMLElement>('.mj-kb-col-title, .mj-kb-rail-title');
                if (titleEl) {
                    titleEl.textContent = def.Label;
                }
            }
        }

        // Project #emptyColumnTemplate into any rendered .mj-kb-empty-col placeholder
        const emptyTpl = this.EffectiveEmptyColumnTemplate;
        if (emptyTpl) {
            const emptyEls = hostEl.querySelectorAll<HTMLElement>('.mj-kb-empty-col');
            for (const emptyEl of Array.from(emptyEls)) {
                const colEl = emptyEl.closest<HTMLElement>('[data-column-key]');
                const laneEl = emptyEl.closest<HTMLElement>('[data-swimlane-key]');
                const colKey = colEl?.getAttribute('data-column-key') ?? '';
                const laneKey = laneEl?.getAttribute('data-swimlane-key') ?? undefined;
                const colDef = this.findColumnByKey(colKey);
                const laneDef = laneKey ? this.swimlaneByKey.get(laneKey) : undefined;
                emptyEl.textContent = '';
                this.mountTemplate(emptyEl, emptyTpl, {
                    $implicit: colDef,
                    column: colDef,
                    swimlane: laneDef,
                    readOnly: this.readOnly,
                });
            }
        }
    }

    private wireControllerEvents(): void {
        if (!this.controller) return;

        this.controller.On('BeforeRefresh', () => {
            this.clearEmbeddedViews();
        });

        this.controller.On('AfterRefresh', () => {
            this.applyColumnLabelsAndEmptySlots();
        });

        this.controller.On('BeforeCardMove', (args) => {
            if (this.readOnly) {
                args.Cancel = true;
                return;
            }
            const targetCol = this.columnByKey.get(args.ToColumnKey);
            if (targetCol && targetCol.CanDrop === false) {
                args.Cancel = true;
                args.CancelReason = `Column '${targetCol.Label}' does not accept drops.`;
                return;
            }
            const card = this.findCardById(args.CardId);
            if (!card) return;
            const before = new KanbanBeforeCardMoveEvent(
                card,
                args.FromColumnKey,
                args.ToColumnKey,
                args.FromSwimlaneKey,
                args.ToSwimlaneKey,
                this,
            );
            this.BeforeCardMove.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterCardMove', (args) => {
            const existing = this.findCardById(args.CardId);
            if (!existing) return;
            const updated: KanbanCardData<T> = {
                ...existing,
                ColumnKey: args.ToColumnKey,
                ...(args.ToSwimlaneKey !== undefined ? { SwimlaneKey: args.ToSwimlaneKey } : {}),
            };
            this.syncingFromController = true;
            try {
                this.cards = this.cards.map((c) => (KanbanIdsEqual(c.ID, args.CardId) ? updated : c));
                this.cardById.set(updated.ID, updated);
                const targetLabel = this.columnByKey.get(args.ToColumnKey)?.Label ?? args.ToColumnKey;
                this.LiveAnnouncement = `Moved ${updated.Title} to ${targetLabel}.`;

                this.AfterCardMove.emit(
                    new KanbanAfterCardMoveEvent(
                        updated,
                        args.FromColumnKey,
                        args.ToColumnKey,
                        args.FromSwimlaneKey,
                        args.ToSwimlaneKey,
                        this,
                    ),
                );
                this.CardMoved.emit({
                    Card: updated,
                    FromColumn: args.FromColumnKey,
                    ToColumn: args.ToColumnKey,
                    FromSwimlane: args.FromSwimlaneKey,
                    ToSwimlane: args.ToSwimlaneKey,
                });
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeColumnToggle', (args) => {
            if (!this.enableColumnCollapse) {
                args.Cancel = true;
                return;
            }
            const before = new KanbanBeforeColumnCollapseEvent(args.ColumnKey, args.Collapsing, this);
            this.BeforeColumnCollapse.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterColumnToggle', (args) => {
            this.syncingFromController = true;
            try {
                if (args.Collapsed) {
                    if (!this.collapsedColumns.some((k) => k.toLowerCase() === args.ColumnKey.toLowerCase())) {
                        this.collapsedColumns = [...this.collapsedColumns, args.ColumnKey];
                    }
                } else {
                    this.collapsedColumns = this.collapsedColumns.filter(
                        (k) => k.toLowerCase() !== args.ColumnKey.toLowerCase(),
                    );
                }
                this.CollapsedColumnsChange.emit([...this.collapsedColumns]);
                this.ColumnCollapseToggle.emit({ ColumnKey: args.ColumnKey, Collapsed: args.Collapsed, CollapsedColumns: [...this.collapsedColumns] });
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeQuickAdd', (args) => {
            const before = new KanbanBeforeQuickAddEvent(args.ColumnKey, args.Title, args.SwimlaneKey, this);
            this.BeforeQuickAdd.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterQuickAdd', (args) => {
            const title = String(args.Record['Title'] ?? '');
            const payload: KanbanQuickAddEvent = {
                ColumnKey: args.ColumnKey,
                Title: title,
                ...(args.SwimlaneKey !== undefined ? { SwimlaneKey: args.SwimlaneKey } : {}),
            };
            this.AfterQuickAdd.emit(payload);
            this.QuickAdd.emit(payload);
            this.cdr.markForCheck();
        });

        this.controller.On('AfterItemActivate', (args) => {
            const card = this.findCardById(args.ItemKey);
            if (card) {
                this.CardClicked.emit(card);
            }
        });
    }

    private attachHostListeners(hostEl: HTMLElement): void {
        const onDblClick = (ev: Event): void => {
            const cardEl = (ev.target as Element | null)?.closest<HTMLElement>('[data-card-id]');
            const cardId = cardEl?.getAttribute('data-card-id');
            if (!cardId) return;
            const card = this.findCardById(cardId);
            if (card) {
                this.CardDoubleClicked.emit(card);
            }
        };

        hostEl.addEventListener('dblclick', onDblClick);
        this.hostCleanups.push(() => hostEl.removeEventListener('dblclick', onDblClick));
    }

    private emitSelectionChange(): void {
        const selectedSet = new KanbanIdSet(this.selectedIDs);
        const selectedCards = this.cards.filter((c) => selectedSet.Has(c.ID));
        this.SelectedIDsChange.emit([...this.selectedIDs]);
        this.SelectionChange.emit({
            SelectedIDs: [...this.selectedIDs],
            SelectedCards: selectedCards,
            AnchorID: this.selectionAnchorID,
        });
    }

    private findCardById(cardId: string): KanbanCardData<T> | null {
        const direct = this.cardById.get(cardId);
        if (direct) return direct;
        return this.cards.find((c) => KanbanIdsEqual(c.ID, cardId)) ?? null;
    }

    private findColumnByKey(columnKey: string): KanbanColumnDef {
        return this.columnByKey.get(columnKey) ?? { Key: columnKey, Label: columnKey };
    }

    private mountTemplate<TCtx>(
        container: HTMLElement,
        template: TemplateRef<TCtx>,
        context: TCtx,
    ): void {
        const view = this.vcr.createEmbeddedView(template, context);
        view.detectChanges();
        for (const rootNode of view.rootNodes) {
            container.appendChild(rootNode as Node);
        }
        this.embeddedViews.push(view);
    }

    private clearEmbeddedViews(): void {
        for (const view of this.embeddedViews) {
            view.destroy();
        }
        this.embeddedViews.length = 0;
    }
}
