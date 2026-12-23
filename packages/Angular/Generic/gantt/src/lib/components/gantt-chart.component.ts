import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    DestroyRef,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
    AddDays,
    CalendarDayDelta,
    FormatIsoDateLocal,
    GanttCpmEngine,
    GanttWbsEngine,
    NextWorkingDay,
    PreviousWorkingDay,
    StartOfDay,
    type GanttDependencyType,
    type GanttViewportScale,
    type GanttWbsNode,
    type GanttWorkingCalendar,
} from '@memberjunction/display-core';
import {
    AfterExportEventArgs,
    AfterLinkCreateEventArgs,
    AfterLinkDeleteEventArgs,
    AfterProgressChangeEventArgs,
    AfterTaskAddEventArgs,
    AfterTaskRescheduleEventArgs,
    AfterTaskResizeEventArgs,
    AfterTaskSelectEventArgs,
    AfterTaskToggleEventArgs,
    BeforeExportEventArgs,
    BeforeLinkCreateEventArgs,
    BeforeLinkDeleteEventArgs,
    BeforeProgressChangeEventArgs,
    BeforeTaskAddEventArgs,
    BeforeTaskRescheduleEventArgs,
    BeforeTaskResizeEventArgs,
    BeforeTaskSelectEventArgs,
    BeforeTaskToggleEventArgs,
} from '../models/gantt-events';
import { GanttIdsEqual, GanttNormalizeIdKey } from '../models/gantt-id.util';
import {
    AfterColumnResizeEventArgs,
    AfterGridResizeEventArgs,
    BeforeColumnResizeEventArgs,
    BeforeGridResizeEventArgs,
    ClampGanttGridWidth,
    GANTT_DEFAULT_GRID_WIDTH,
    GANTT_MAX_GRID_WIDTH,
    GANTT_MIN_GRID_WIDTH,
    SanitizeColumnWidths,
} from '../models/gantt-layout';
import {
    BuildExportSvg,
    BuildNonWorkingBands,
    BuildScaleHeaderTicks,
    DateToGanttX,
    GanttDeltaXToDays,
    type GanttNonWorkingBand,
    type GanttScaleHeader,
} from '../models/gantt-svg.helper';
import { BuildGanttTaskTooltipHtml } from '../models/gantt-tooltip';
import {
    BuildGanttViewModel,
    ComputeCpmDurationWorkingDays,
    ComputeExclusiveTaskEndDate,
    ResolveItemDates,
} from '../models/gantt-view-model.helper';
import {
    AfterZoomChangeEventArgs,
    BeforeZoomChangeEventArgs,
    GANTT_ZOOM_LEVEL_NAMES,
    GanttZoomPercent,
    IsGanttZoomLevelName,
    NextZoomInLevel,
    NextZoomOutLevel,
    type GanttZoomLevelName,
} from '../models/gantt-zoom';
import {
    ComputeGanttDisplayDurationDays,
    NormalizeGanttProgressPct,
    type GanttCellTemplateContext,
    type GanttColumnDef,
    type GanttColumnKind,
    type GanttColumnTemplateItem,
    type GanttComputedLink,
    type GanttComputedRow,
    type GanttExportFormat,
    type GanttItemChangedEvent,
    type GanttItemClickedEvent,
    type GanttItemData,
    type GanttLinkData,
    type GanttScheduleSummary,
} from '../models/gantt.models';

/** Default WBS columns when none are provided. */
const DEFAULT_COLUMNS: GanttColumnDef[] = [
    { Name: 'text', Label: 'Task', Kind: 'tree', Tree: true, Width: 220 },
    { Name: 'status', Label: 'Status', Kind: 'status', Align: 'center', Width: 96 },
    { Name: 'assignee', Label: 'Owner', Kind: 'assignee', Width: 148 },
    { Name: 'duration', Label: 'Dur', Kind: 'duration', Align: 'center', Width: 56 },
    { Name: 'progress', Label: '%', Kind: 'progress', Align: 'center', Width: 84 },
];

const DEFAULT_ROW_HEIGHT_PX = 38; // Comfortable density matching modern PM tools
const BAR_VERTICAL_PADDING_PX = 14; // Top + bottom margin around task bars inside each row
const VIRTUAL_OVERSCAN_ROWS = 6; // Buffer rows rendered above/below viewport for silky scrolling
const DEFAULT_VIEWPORT_HEIGHT_PX = 500; // Initial virtual window height before container measurement
const DEFAULT_DAILY_CAPACITY_HOURS = 8; // Standard 8-hour workday capacity threshold
const SPLITTER_KEY_STEP_PX = 20; // Keyboard arrow step width when resizing split pane
const KEYBOARD_PROGRESS_STEP_PCT = 5; // Keyboard progress nudge increment in percent
const DEFAULT_COLUMN_WIDTH_PX = 110; // Fallback pixel width for columns without explicit Width
const MIN_COLUMN_WIDTH_PX = 44; // Minimum interactive column resize width
const RESOURCE_STRIP_HEIGHT_PX = 56; // Compact height of daily resource load bar strip

type PointerDragMode = 'move' | 'resize-start' | 'resize-end' | 'progress' | 'link';

interface ActivePointerDrag {
    Mode: PointerDragMode;
    Row: GanttComputedRow;
    StartClientX: number;
    StartClientY: number;
    CurrentClientX: number;
    CurrentClientY: number;
    DeltaDays: number;
    NewProgressPct: number;
    LinkStartX: number;
    LinkStartY: number;
}

interface ResourceStripBar {
    Key: string;
    X: number;
    Y: number;
    Width: number;
    Height: number;
    IsOverAllocated: boolean;
    Title: string;
}

let nextInstanceId = 1;

interface AppliedScheduleChange {
    Item: GanttItemData;
    NewStartDate: Date;
    NewEndDate: Date;
    NewDuration: number;
    IsTarget: boolean;
}

const EXPORT_MIME_TYPES: Readonly<Record<Exclude<GanttExportFormat, 'png'>, string>> = {
    svg: 'image/svg+xml;charset=utf-8',
    csv: 'text/csv;charset=utf-8',
    json: 'application/json;charset=utf-8',
};

/**
 * Pure L1A zero-MJ Gantt chart component powered by `@memberjunction/display-core`.
 *
 * Features virtualized split-pane WBS treegrid + SVG timeline canvas, deterministic CPM
 * critical path & float calculation, `FS`/`SS`/`FF`/`SF` Bezier dependency arrows,
 * summary rollups, diamond milestones, baselines & variance badges, working calendar
 * shading, resource load / over-allocation strip, cancelable `MJCancellableEventArgs`
 * lifecycle events, full keyboard editing equivalents, ARIA treegrid + screen-reader
 * table alternative, and SVG/PNG/CSV/JSON export.
 */
@Component({
    selector: 'mj-gantt-chart',
    standalone: true,
    imports: [CommonModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './gantt-chart.component.html',
    styleUrls: ['./gantt-theme.css', './gantt-chart.component.css'],
})
export class MjGanttChartComponent implements AfterViewInit, OnDestroy {
    public readonly MarkerPrefix = `mj-gantt-arrow-${nextInstanceId++}`;
    public readonly ZoomLevels = GANTT_ZOOM_LEVEL_NAMES;
    public readonly MinGridWidth = GANTT_MIN_GRID_WIDTH;
    public readonly MaxGridWidth = GANTT_MAX_GRID_WIDTH;

    @ViewChild('gridScroll', { static: false }) private gridScrollRef?: ElementRef<HTMLDivElement>;
    @ViewChild('timelineScroll', { static: false }) private timelineScrollRef?: ElementRef<HTMLDivElement>;
    @ViewChild('ganttSvg', { static: false }) private ganttSvgRef?: ElementRef<SVGSVGElement>;

    // ── Core data inputs (setter-driven, zero ngOnChanges) ──
    private _items: GanttItemData[] = [];
    @Input()
    set Items(value: GanttItemData[]) {
        this._items = value ?? [];
        this.syncInitialCollapsedState();
        this.recompute();
    }
    get Items(): GanttItemData[] {
        return this._items;
    }

    private _links: GanttLinkData[] = [];
    @Input()
    set Links(value: GanttLinkData[]) {
        this._links = value ?? [];
        this.recompute();
    }
    get Links(): GanttLinkData[] {
        return this._links;
    }

    @Input() Height = '500px';
    @Input() ReadOnly = true;
    @Input() ShowProgress = true;
    @Input() ShowToolbar = false;
    @Input() ShowZoomControls = false;
    @Input() ShowCriticalPath = true;
    @Input() ShowBaselines = true;
    @Input() ShowDependencies = true;
    @Input() ShowTodayMarker = true;
    @Input() ShowResourceLoad = false;
    @Input() EnableZoom = true;
    @Input() EnableGridScroll = true;
    @Input() EnableGridResize = true;
    @Input() EnableColumnResize = true;
    @Input() EnableTooltips = true;
    @Input() EnableQuickAdd = true;
    @Input() EnableExport = true;
    @Input() AriaLabel = 'Project Gantt chart';

    private _autoSchedule = false;
    @Input()
    set AutoSchedule(value: boolean) {
        if (value === this._autoSchedule) return;
        this._autoSchedule = value;
        this.recompute();
    }
    get AutoSchedule(): boolean {
        return this._autoSchedule;
    }

    private _rowHeight = DEFAULT_ROW_HEIGHT_PX;
    @Input()
    set RowHeight(value: number) {
        const next = Number.isFinite(value) && value >= 28 ? Math.round(value) : DEFAULT_ROW_HEIGHT_PX;
        if (next === this._rowHeight) return;
        this._rowHeight = next;
        this.recompute();
    }
    get RowHeight(): number {
        return this._rowHeight;
    }

    private _dailyCapacityHours = DEFAULT_DAILY_CAPACITY_HOURS;
    @Input()
    set DailyCapacityHours(value: number) {
        const next = Number.isFinite(value) && value > 0 ? value : DEFAULT_DAILY_CAPACITY_HOURS;
        if (next === this._dailyCapacityHours) return;
        this._dailyCapacityHours = next;
        this.recompute();
    }
    get DailyCapacityHours(): number {
        return this._dailyCapacityHours;
    }

    private _calendar: GanttWorkingCalendar | null = null;
    @Input()
    set Calendar(value: GanttWorkingCalendar | null) {
        this._calendar = value;
        this.recompute();
    }
    get Calendar(): GanttWorkingCalendar | null {
        return this._calendar;
    }

    private _today: Date = StartOfDay(new Date());
    @Input()
    set Today(value: Date) {
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            this._today = StartOfDay(value);
            this.recompute();
        }
    }
    get Today(): Date {
        return this._today;
    }

    private _columns: GanttColumnDef[] | null = null;
    @Input()
    set Columns(value: GanttColumnDef[] | null) {
        this._columns = value;
        this.cdr.markForCheck();
    }
    get Columns(): GanttColumnDef[] | null {
        return this._columns;
    }

    private _gridWidth = GANTT_DEFAULT_GRID_WIDTH;
    @Input()
    set GridWidth(value: number) {
        const next = ClampGanttGridWidth(value);
        if (next === this._gridWidth) return;
        this._gridWidth = next;
        this.cdr.markForCheck();
    }
    get GridWidth(): number {
        return this._gridWidth;
    }

    private _columnWidths: Record<string, number> = {};
    @Input()
    set ColumnWidths(value: Record<string, number> | null) {
        this._columnWidths = SanitizeColumnWidths(value);
        this.cdr.markForCheck();
    }
    get ColumnWidths(): Record<string, number> {
        return this._columnWidths;
    }

    private _zoomLevel: GanttZoomLevelName = 'week';
    @Input()
    set ZoomLevel(value: GanttZoomLevelName) {
        if (!IsGanttZoomLevelName(value) || value === this._zoomLevel) return;
        if (this.initialized && this.EnableZoom) {
            this.applyZoom(value);
            return;
        }
        this._zoomLevel = value;
        this.recompute();
    }
    get ZoomLevel(): GanttZoomLevelName {
        return this._zoomLevel;
    }

    // ── Legacy + canonical cancelable Outputs ──
    @Output() ItemClicked = new EventEmitter<GanttItemClickedEvent>();
    @Output() ItemDoubleClicked = new EventEmitter<GanttItemClickedEvent>();
    @Output() ItemChanged = new EventEmitter<GanttItemChangedEvent>();
    @Output() LinksChanged = new EventEmitter<GanttLinkData[]>();
    @Output() BeforeZoomChange = new EventEmitter<BeforeZoomChangeEventArgs>();
    @Output() AfterZoomChange = new EventEmitter<AfterZoomChangeEventArgs>();
    @Output() BeforeGridResize = new EventEmitter<BeforeGridResizeEventArgs>();
    @Output() AfterGridResize = new EventEmitter<AfterGridResizeEventArgs>();
    @Output() BeforeColumnResize = new EventEmitter<BeforeColumnResizeEventArgs>();
    @Output() AfterColumnResize = new EventEmitter<AfterColumnResizeEventArgs>();
    @Output() BeforeTaskReschedule = new EventEmitter<BeforeTaskRescheduleEventArgs>();
    @Output() AfterTaskReschedule = new EventEmitter<AfterTaskRescheduleEventArgs>();
    @Output() BeforeTaskResize = new EventEmitter<BeforeTaskResizeEventArgs>();
    @Output() AfterTaskResize = new EventEmitter<AfterTaskResizeEventArgs>();
    @Output() BeforeProgressChange = new EventEmitter<BeforeProgressChangeEventArgs>();
    @Output() AfterProgressChange = new EventEmitter<AfterProgressChangeEventArgs>();
    @Output() BeforeLinkCreate = new EventEmitter<BeforeLinkCreateEventArgs>();
    @Output() AfterLinkCreate = new EventEmitter<AfterLinkCreateEventArgs>();
    @Output() BeforeLinkDelete = new EventEmitter<BeforeLinkDeleteEventArgs>();
    @Output() AfterLinkDelete = new EventEmitter<AfterLinkDeleteEventArgs>();
    @Output() BeforeTaskSelect = new EventEmitter<BeforeTaskSelectEventArgs>();
    @Output() AfterTaskSelect = new EventEmitter<AfterTaskSelectEventArgs>();
    @Output() BeforeTaskToggle = new EventEmitter<BeforeTaskToggleEventArgs>();
    @Output() AfterTaskToggle = new EventEmitter<AfterTaskToggleEventArgs>();
    @Output() BeforeTaskAdd = new EventEmitter<BeforeTaskAddEventArgs>();
    @Output() AfterTaskAdd = new EventEmitter<AfterTaskAddEventArgs>();
    @Output() BeforeExport = new EventEmitter<BeforeExportEventArgs>();
    @Output() AfterExport = new EventEmitter<AfterExportEventArgs>();

    // ── Public UI state consumed by template & callers ──
    public Loading = false;
    public IsGridCollapsed = false;
    public IsExportMenuOpen = false;
    public QuickAddText = '';
    public QuickAddParentID: string | null = null;
    public LiveAnnouncement = '';
    public SelectedTaskID: string | null = null;
    public ActiveRowID: string | null = null;
    public SelectedLinkID: string | null = null;
    public PendingLinkSourceID: string | null = null;
    public TooltipHtml = '';
    public TooltipX = 0;
    public TooltipY = 0;
    public VisibleRows: GanttComputedRow[] = [];
    public VirtualRows: GanttComputedRow[] = [];
    public VisibleLinks: GanttComputedLink[] = [];
    public Scale: GanttViewportScale = GanttWbsEngine.ComputeViewportScale({
        ZoomLevel: 'week',
        Tasks: [],
        Today: StartOfDay(new Date()),
    });
    public ScaleHeader: GanttScaleHeader = { TopTicks: [], BottomTicks: [] };
    public NonWorkingBands: GanttNonWorkingBand[] = [];
    public ResourceStripBars: ResourceStripBar[] = [];
    public Summary: GanttScheduleSummary = {
        TotalTasks: 0,
        SummaryCount: 0,
        MilestoneCount: 0,
        CriticalTaskCount: 0,
        LinkCount: 0,
        OverAllocatedBucketCount: 0,
        HasCycle: false,
        CycleError: null,
        ProjectDurationWorkingDays: 0,
        ResourceBuckets: [],
    };
    public DragState: ActivePointerDrag | null = null;
    public LinkPreviewPath = '';

    private allNodes: GanttWbsNode[] = [];
    private collapsedIds = new Set<string>();
    private initialized = false;
    private scrollTop = 0;
    private viewportHeight = DEFAULT_VIEWPORT_HEIGHT_PX;
    private viewportWidth = 800;
    private syncingScroll = false;
    private resizeObserver?: ResizeObserver;
    private activeCleanup?: () => void;
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly hostRef = inject(ElementRef<HTMLElement>);
    private readonly destroyRef = inject(DestroyRef);

    constructor() {
        this.recompute();
    }

    public get CurrentGridWidth(): number {
        return this._gridWidth;
    }

    public get CurrentColumnWidths(): Record<string, number> {
        return { ...this._columnWidths };
    }

    public get CurrentZoomLevel(): GanttZoomLevelName {
        return this._zoomLevel;
    }

    public get CurrentZoomPercent(): number {
        return GanttZoomPercent(this._zoomLevel);
    }

    public get CanZoomIn(): boolean {
        return NextZoomInLevel(this._zoomLevel) != null;
    }

    public get CanZoomOut(): boolean {
        return NextZoomOutLevel(this._zoomLevel) != null;
    }

    public get EffectiveColumns(): GanttColumnDef[] {
        return this._columns && this._columns.length > 0 ? this._columns : DEFAULT_COLUMNS;
    }

    public get TotalBodyHeight(): number {
        return Math.max(this._rowHeight, this.VisibleRows.length * this._rowHeight);
    }

    public get BarHeight(): number {
        return Math.max(14, this._rowHeight - BAR_VERTICAL_PADDING_PX);
    }

    ngAfterViewInit(): void {
        this.initialized = true;
        this.measureViewport();
        this.recompute();
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => {
                if (this.destroyRef.destroyed) return;
                this.measureViewport();
                this.updateVirtualWindow();
                if (this._zoomLevel === 'fit_all') {
                    this.recompute();
                } else {
                    this.cdr.markForCheck();
                }
            });
            this.resizeObserver.observe(this.hostRef.nativeElement);
        }
    }

    ngOnDestroy(): void {
        this.activeCleanup?.();
        this.activeCleanup = undefined;
        this.resizeObserver?.disconnect();
        this.resizeObserver = undefined;
    }

    // ── Imperative API ──
    public Refresh(): void {
        this.recompute();
    }

    public FitToView(): void {
        this.SetZoomLevel('fit_all');
    }

    public ZoomIn(): void {
        const next = NextZoomInLevel(this._zoomLevel);
        if (next) {
            this.applyZoom(next);
        }
    }

    public ZoomOut(): void {
        const next = NextZoomOutLevel(this._zoomLevel);
        if (next) {
            this.applyZoom(next);
        }
    }

    public SetZoomLevel(level: GanttZoomLevelName): void {
        if (IsGanttZoomLevelName(level)) {
            this.applyZoom(level);
        }
    }

    public ScrollToTask(id: string): void {
        const row = this.VisibleRows.find((r) => GanttIdsEqual(r.ID, id));
        if (!row) return;
        const targetTop = Math.max(0, row.RowIndex * this._rowHeight - this._rowHeight);
        const targetLeft = Math.max(0, row.BarX - 48);
        if (this.gridScrollRef?.nativeElement) {
            this.gridScrollRef.nativeElement.scrollTop = targetTop;
        }
        if (this.timelineScrollRef?.nativeElement) {
            this.timelineScrollRef.nativeElement.scrollTop = targetTop;
            this.timelineScrollRef.nativeElement.scrollLeft = targetLeft;
        }
        this.scrollTop = targetTop;
        this.updateVirtualWindow();
        this.SelectTask(row.ID, 'api');
    }

    public ScrollToToday(): void {
        if (this.Scale.TodayMarkerX === null) return;
        const scroller = this.timelineScrollRef?.nativeElement;
        if (scroller) {
            scroller.scrollLeft = Math.max(0, this.Scale.TodayMarkerX - this.viewportWidth / 2);
        }
        this.announce('Scrolled timeline to today.');
    }

    public ExpandAll(): void {
        if (this.collapsedIds.size === 0) return;
        this.collapsedIds.clear();
        this.recompute();
        this.announce('Expanded all task groups.');
    }

    public CollapseAll(): void {
        for (const node of this.allNodes) {
            if (node.ChildrenIds.length > 0) {
                this.collapsedIds.add(GanttNormalizeIdKey(node.ID));
            }
        }
        this.recompute();
        this.announce('Collapsed all task groups.');
    }

    public ToggleTask(id: string): boolean {
        const item = this.findItemById(id);
        if (!item) return false;
        const key = GanttNormalizeIdKey(item.ID);
        const nextExpanded = this.collapsedIds.has(key);
        const before = new BeforeTaskToggleEventArgs(item, nextExpanded);
        this.BeforeTaskToggle.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Toggle canceled: ${before.CancelReason}` : `Toggle canceled for ${item.Name}.`);
            return false;
        }
        if (nextExpanded) {
            this.collapsedIds.delete(key);
        } else {
            this.collapsedIds.add(key);
        }
        this.recompute();
        this.AfterTaskToggle.emit(new AfterTaskToggleEventArgs(item, nextExpanded));
        this.announce(`${item.Name} ${nextExpanded ? 'expanded' : 'collapsed'}.`);
        return true;
    }

    public SelectTask(id: string | null, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        const nextItem = id ? (this.findItemById(id) ?? null) : null;
        const prevItem = this.SelectedTaskID ? (this.findItemById(this.SelectedTaskID) ?? null) : null;
        const before = new BeforeTaskSelectEventArgs(nextItem, prevItem, method);
        this.BeforeTaskSelect.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Selection canceled: ${before.CancelReason}` : 'Selection canceled.');
            return false;
        }
        this.SelectedTaskID = nextItem?.ID ?? null;
        this.ActiveRowID = nextItem?.ID ?? this.ActiveRowID;
        this.SelectedLinkID = null;
        this.AfterTaskSelect.emit(new AfterTaskSelectEventArgs(nextItem, prevItem, method));
        if (nextItem) {
            this.announce(`Selected ${nextItem.Name}.`);
        }
        this.cdr.markForCheck();
        return true;
    }

    public CreateLink(
        sourceId: string,
        targetId: string,
        type: GanttDependencyType = 'FS',
        lagDays: number = 0,
        method: 'pointer' | 'keyboard' | 'api' = 'api',
    ): GanttLinkData | null {
        if (GanttIdsEqual(sourceId, targetId)) {
            this.announce('Cannot link a task to itself.');
            return null;
        }
        const exists = this._links.some(
            (l) => GanttIdsEqual(l.SourceID, sourceId) && GanttIdsEqual(l.TargetID, targetId) && (l.Type ?? 'FS') === type,
        );
        if (exists) {
            this.announce('Dependency link already exists.');
            return null;
        }
        const before = new BeforeLinkCreateEventArgs(sourceId, targetId, type, lagDays, method);
        this.BeforeLinkCreate.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Link creation canceled: ${before.CancelReason}` : 'Link creation canceled.');
            return null;
        }
        const newLink: GanttLinkData = {
            ID: `link-${sourceId}-${targetId}-${Date.now()}`,
            SourceID: sourceId,
            TargetID: targetId,
            Type: before.Type,
            LagDays: before.LagDays,
        };
        this._links = [...this._links, newLink];
        this.recompute();
        this.LinksChanged.emit([...this._links]);
        this.AfterLinkCreate.emit(new AfterLinkCreateEventArgs(newLink, method));
        this.announce(`Created ${newLink.Type} link from ${this.GetTaskName(sourceId)} to ${this.GetTaskName(targetId)}.`);
        return newLink;
    }

    public DeleteLink(linkId: string, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        const link = this._links.find((l) => GanttIdsEqual(l.ID, linkId));
        if (!link) return false;
        const before = new BeforeLinkDeleteEventArgs(link, method);
        this.BeforeLinkDelete.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Link deletion canceled: ${before.CancelReason}` : 'Link deletion canceled.');
            return false;
        }
        this._links = this._links.filter((l) => !GanttIdsEqual(l.ID, linkId));
        if (this.SelectedLinkID && GanttIdsEqual(this.SelectedLinkID, linkId)) {
            this.SelectedLinkID = null;
        }
        this.recompute();
        this.LinksChanged.emit([...this._links]);
        this.AfterLinkDelete.emit(new AfterLinkDeleteEventArgs(link, method));
        this.announce(`Deleted dependency link ${link.Type ?? 'FS'}.`);
        return true;
    }

    public AddQuickTask(name: string, parentId: string | null = null): GanttItemData | null {
        const trimmed = name.trim();
        if (!trimmed || this.ReadOnly) return null;
        const parent = parentId ? this.findItemById(parentId) : undefined;
        const startDate = parent ? ResolveItemDates(parent).StartDate : StartOfDay(this._today);
        const endDate = AddDays(startDate, 3);
        const proposed: GanttItemData = {
            ID: `task-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            Name: trimmed,
            StartDate: startDate,
            EndDate: endDate,
            Progress: 0,
            ProgressScale: 'percent',
            Type: 'task',
            ...(parent ? { ParentID: parent.ID } : {}),
        };
        const before = new BeforeTaskAddEventArgs(trimmed, parent?.ID ?? null, startDate, endDate, proposed);
        this.BeforeTaskAdd.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Add canceled: ${before.CancelReason}` : 'Add task canceled.');
            return null;
        }
        const created: GanttItemData = {
            ...proposed,
            Name: before.Name,
            StartDate: before.StartDate,
            EndDate: before.EndDate,
        };
        this._items = [...this._items, created];
        this.recompute();
        this.AfterTaskAdd.emit(new AfterTaskAddEventArgs(created));
        this.announce(`Added task ${created.Name}.`);
        return created;
    }

    public async Export(format: GanttExportFormat): Promise<string> {
        if (format === 'csv') {
            return GanttWbsEngine.ExportToCsv(this.allNodes);
        }
        if (format === 'json') {
            return GanttWbsEngine.ExportToJson(this.allNodes);
        }
        const svg = BuildExportSvg({
            Rows: this.VisibleRows,
            Links: this.VisibleLinks,
            Scale: this.Scale,
            Header: this.ScaleHeader,
            Bands: this.NonWorkingBands,
            RowHeight: this._rowHeight,
            ShowCriticalPath: this.ShowCriticalPath,
            ShowBaselines: this.ShowBaselines,
            ShowDependencies: this.ShowDependencies,
            ShowTodayMarker: this.ShowTodayMarker,
        });
        if (format === 'svg') {
            return svg;
        }
        return this.renderSvgToPngDataUrl(svg);
    }

    // ── Toolbar & UI Actions ──
    public ToggleGridPane(): void {
        this.IsGridCollapsed = !this.IsGridCollapsed;
        this.cdr.markForCheck();
    }

    public ToggleCriticalPath(): void {
        this.ShowCriticalPath = !this.ShowCriticalPath;
        this.cdr.markForCheck();
    }

    public ToggleBaselines(): void {
        this.ShowBaselines = !this.ShowBaselines;
        this.cdr.markForCheck();
    }

    public ToggleDependencies(): void {
        this.ShowDependencies = !this.ShowDependencies;
        this.cdr.markForCheck();
    }

    public ToggleResourceLoad(): void {
        this.ShowResourceLoad = !this.ShowResourceLoad;
        this.cdr.markForCheck();
    }

    public ToggleExportMenu(): void {
        this.IsExportMenuOpen = !this.IsExportMenuOpen;
        this.cdr.markForCheck();
    }

    public async OnExportClick(format: GanttExportFormat): Promise<void> {
        this.IsExportMenuOpen = false;
        const output = await this.Export(format);
        if (!output || output.length === 0) {
            this.announce(`Export failed: no ${format.toUpperCase()} output generated.`);
            this.cdr.markForCheck();
            return;
        }
        const fileName = `gantt-export.${format}`;
        const before = new BeforeExportEventArgs(format, fileName, output);
        this.BeforeExport.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Export canceled: ${before.CancelReason}` : `${format.toUpperCase()} export canceled.`);
            this.cdr.markForCheck();
            return;
        }
        this.triggerBrowserDownload(before.Format, before.FileName, before.Content);
        this.AfterExport.emit(new AfterExportEventArgs(before.Format, before.FileName, before.Content));
        this.announce(`Exported Gantt chart as ${before.Format.toUpperCase()} (${before.Content.length} bytes).`);
        this.cdr.markForCheck();
    }

    public OnQuickAddInput(event: Event): void {
        const input = event.target as HTMLInputElement | null;
        this.QuickAddText = input?.value ?? '';
    }

    public OnStartSubtaskAdd(event: MouseEvent, parentId: string): void {
        event.stopPropagation();
        this.QuickAddParentID = parentId;
        this.cdr.markForCheck();
    }

    public SubmitQuickAdd(): void {
        const created = this.AddQuickTask(this.QuickAddText, this.QuickAddParentID);
        if (created) {
            this.QuickAddText = '';
            this.QuickAddParentID = null;
            this.cdr.markForCheck();
        }
    }

    public CancelLinkMode(): void {
        this.PendingLinkSourceID = null;
        this.announce('Link creation canceled.');
        this.cdr.markForCheck();
    }

    // ── Row / Link / Keyboard Handlers (WCAG 2.1 AA) ──
    public OnRowClick(row: GanttComputedRow, method: 'pointer' | 'keyboard'): void {
        if (this.PendingLinkSourceID && !GanttIdsEqual(this.PendingLinkSourceID, row.ID)) {
            const sourceId = this.PendingLinkSourceID;
            this.PendingLinkSourceID = null;
            this.CreateLink(sourceId, row.ID, 'FS', 0, method);
            return;
        }
        if (this.SelectTask(row.ID, method)) {
            this.ItemClicked.emit({ Item: row.Item });
        }
    }

    public OnRowDoubleClick(row: GanttComputedRow): void {
        this.ItemDoubleClicked.emit({ Item: row.Item });
    }

    public OnToggleClick(event: MouseEvent, row: GanttComputedRow): void {
        event.stopPropagation();
        this.ToggleTask(row.ID);
    }

    public OnLinkClick(event: MouseEvent, link: GanttComputedLink): void {
        event.stopPropagation();
        this.SelectedLinkID = link.ID;
        this.SelectedTaskID = null;
        this.announce(`Selected ${link.Label} link. Press Delete to remove.`);
        this.cdr.markForCheck();
    }

    public OnRowKeyDown(event: KeyboardEvent, row: GanttComputedRow): void {
        if (event.key === 'Escape') {
            if (this.PendingLinkSourceID || this.IsExportMenuOpen) {
                event.preventDefault();
                this.PendingLinkSourceID = null;
                this.IsExportMenuOpen = false;
                this.announce('Canceled active mode.');
                this.cdr.markForCheck();
            }
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.moveFocusByOffset(row.RowIndex, 1);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.moveFocusByOffset(row.RowIndex, -1);
            return;
        }
        if (event.key === 'Home') {
            event.preventDefault();
            this.focusRowAtIndex(0);
            return;
        }
        if (event.key === 'End') {
            event.preventDefault();
            this.focusRowAtIndex(this.VisibleRows.length - 1);
            return;
        }
        if (event.shiftKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            event.preventDefault();
            this.rescheduleTaskByDays(row, event.key === 'ArrowRight' ? 1 : -1, 'keyboard');
            return;
        }
        if (event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
            event.preventDefault();
            this.resizeTaskEdgeByDays(row, 'end', event.key === 'ArrowRight' ? 1 : -1, 'keyboard');
            return;
        }
        if (event.key === 'ArrowRight' && row.HasChildren && !row.IsExpanded) {
            event.preventDefault();
            this.ToggleTask(row.ID);
            return;
        }
        if (event.key === 'ArrowLeft' && row.HasChildren && row.IsExpanded) {
            event.preventDefault();
            this.ToggleTask(row.ID);
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.OnRowClick(row, 'keyboard');
            return;
        }
        if (event.key === ']' || event.key === '+') {
            event.preventDefault();
            this.changeTaskProgress(row, row.ProgressPct + KEYBOARD_PROGRESS_STEP_PCT, 'keyboard');
            return;
        }
        if (event.key === '[' || event.key === '-') {
            event.preventDefault();
            this.changeTaskProgress(row, row.ProgressPct - KEYBOARD_PROGRESS_STEP_PCT, 'keyboard');
            return;
        }
        if ((event.key === 'l' || event.key === 'L') && !this.ReadOnly) {
            event.preventDefault();
            if (this.PendingLinkSourceID && GanttIdsEqual(this.PendingLinkSourceID, row.ID)) {
                this.CancelLinkMode();
            } else {
                this.PendingLinkSourceID = row.ID;
                this.announce(`Link mode started from ${row.Name}. Navigate to target task and press Enter.`);
                this.cdr.markForCheck();
            }
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            if (this.ReadOnly) return;
            if (this.SelectedLinkID) {
                event.preventDefault();
                this.DeleteLink(this.SelectedLinkID, 'keyboard');
            } else if (event.shiftKey) {
                const outgoing = this._links.find((l) => GanttIdsEqual(l.SourceID, row.ID));
                if (outgoing) {
                    event.preventDefault();
                    this.DeleteLink(outgoing.ID, 'keyboard');
                }
            }
        }
    }

    // ── Splitter & Column Resize ──
    public OnSplitterPointerDown(event: PointerEvent): void {
        if (!this.EnableGridResize) return;
        const before = new BeforeGridResizeEventArgs(this._gridWidth);
        this.BeforeGridResize.emit(before);
        if (before.Cancel) return;

        event.preventDefault();
        const startX = event.clientX;
        const startWidth = this._gridWidth;
        const onMove = (e: PointerEvent): void => {
            this._gridWidth = ClampGanttGridWidth(startWidth + (e.clientX - startX));
            this.cdr.markForCheck();
        };
        const onUp = (): void => {
            cleanup();
            this.AfterGridResize.emit(new AfterGridResizeEventArgs(this._gridWidth, startWidth));
            this.cdr.markForCheck();
        };
        const cleanup = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        this.activeCleanup?.();
        this.activeCleanup = cleanup;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    }

    public OnSplitterKeyDown(event: KeyboardEvent): void {
        if (!this.EnableGridResize) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const before = new BeforeGridResizeEventArgs(this._gridWidth);
        this.BeforeGridResize.emit(before);
        if (before.Cancel) return;
        const prev = this._gridWidth;
        const delta = event.key === 'ArrowRight' ? SPLITTER_KEY_STEP_PX : -SPLITTER_KEY_STEP_PX;
        this._gridWidth = ClampGanttGridWidth(prev + delta);
        this.AfterGridResize.emit(new AfterGridResizeEventArgs(this._gridWidth, prev));
        this.announce(`Task table width set to ${this._gridWidth} pixels.`);
        this.cdr.markForCheck();
    }

    public OnColumnResizeStart(event: PointerEvent, col: GanttColumnDef): void {
        event.stopPropagation();
        event.preventDefault();
        const startWidth = this.GetColumnWidth(col);
        const before = new BeforeColumnResizeEventArgs(col.Name, startWidth);
        this.BeforeColumnResize.emit(before);
        if (before.Cancel) return;

        const startX = event.clientX;
        const onMove = (e: PointerEvent): void => {
            const nextWidth = Math.max(MIN_COLUMN_WIDTH_PX, Math.round(startWidth + (e.clientX - startX)));
            this._columnWidths = { ...this._columnWidths, [col.Name]: nextWidth };
            this.cdr.markForCheck();
        };
        const onUp = (): void => {
            cleanup();
            this.AfterColumnResize.emit(
                new AfterColumnResizeEventArgs(col.Name, this.GetColumnWidth(col), this.CurrentColumnWidths),
            );
            this.cdr.markForCheck();
        };
        const cleanup = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        this.activeCleanup?.();
        this.activeCleanup = cleanup;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    }

    // ── Pointer Bar Drag / Resize / Progress / Link ──
    public OnBarPointerDown(event: PointerEvent, row: GanttComputedRow, mode: PointerDragMode): void {
        if (this.ReadOnly || row.ReadOnly || event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();

        const startX = event.clientX;
        const startY = event.clientY;
        const linkStartX = row.BarX + row.BarWidth;
        const linkStartY = row.RowIndex * this._rowHeight + this._rowHeight / 2;
        this.DragState = {
            Mode: mode,
            Row: row,
            StartClientX: startX,
            StartClientY: startY,
            CurrentClientX: startX,
            CurrentClientY: startY,
            DeltaDays: 0,
            NewProgressPct: row.ProgressPct,
            LinkStartX: linkStartX,
            LinkStartY: linkStartY,
        };

        const onMove = (e: PointerEvent): void => {
            if (!this.DragState) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            this.DragState.CurrentClientX = e.clientX;
            this.DragState.CurrentClientY = e.clientY;
            if (mode === 'progress') {
                const baseWidth = Math.max(1, row.BarWidth);
                const nextPct = Math.round(row.ProgressPct + (dx / baseWidth) * 100);
                this.DragState.NewProgressPct = Math.max(0, Math.min(100, nextPct));
            } else if (mode === 'link') {
                const endX = linkStartX + dx;
                const endY = linkStartY + dy;
                const midX = (linkStartX + endX) / 2;
                this.LinkPreviewPath = `M ${linkStartX} ${linkStartY} C ${midX} ${linkStartY}, ${midX} ${endY}, ${endX} ${endY}`;
            } else {
                this.DragState.DeltaDays = GanttDeltaXToDays(dx, this.Scale);
            }
            this.cdr.markForCheck();
        };

        const onUp = (): void => {
            const drag = this.DragState;
            cleanup();
            this.DragState = null;
            this.LinkPreviewPath = '';
            if (!drag) return;
            if (drag.Mode === 'move' && drag.DeltaDays !== 0) {
                this.rescheduleTaskByDays(drag.Row, drag.DeltaDays, 'pointer');
            } else if (drag.Mode === 'resize-start' && drag.DeltaDays !== 0) {
                this.resizeTaskEdgeByDays(drag.Row, 'start', drag.DeltaDays, 'pointer');
            } else if (drag.Mode === 'resize-end' && drag.DeltaDays !== 0) {
                this.resizeTaskEdgeByDays(drag.Row, 'end', drag.DeltaDays, 'pointer');
            } else if (drag.Mode === 'progress' && drag.NewProgressPct !== drag.Row.ProgressPct) {
                this.changeTaskProgress(drag.Row, drag.NewProgressPct, 'pointer');
            }
            this.cdr.markForCheck();
        };

        const cleanup = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        this.activeCleanup?.();
        this.activeCleanup = cleanup;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    }

    public OnBarPointerUp(event: PointerEvent, targetRow: GanttComputedRow): void {
        if (!this.DragState || this.DragState.Mode !== 'link') return;
        const sourceRow = this.DragState.Row;
        if (GanttIdsEqual(sourceRow.ID, targetRow.ID)) return;
        event.stopPropagation();
        this.activeCleanup?.();
        this.activeCleanup = undefined;
        this.DragState = null;
        this.LinkPreviewPath = '';
        this.CreateLink(sourceRow.ID, targetRow.ID, 'FS', 0, 'pointer');
    }

    // ── Scroll & Zoom ──
    public OnGridScroll(event: Event): void {
        if (this.syncingScroll) return;
        const target = event.target as HTMLElement;
        this.syncingScroll = true;
        this.scrollTop = target.scrollTop;
        if (this.timelineScrollRef?.nativeElement) {
            this.timelineScrollRef.nativeElement.scrollTop = target.scrollTop;
        }
        this.updateVirtualWindow();
        this.syncingScroll = false;
    }

    public OnTimelineScroll(event: Event): void {
        if (this.syncingScroll) return;
        const target = event.target as HTMLElement;
        this.syncingScroll = true;
        this.scrollTop = target.scrollTop;
        if (this.gridScrollRef?.nativeElement) {
            this.gridScrollRef.nativeElement.scrollTop = target.scrollTop;
        }
        this.updateVirtualWindow();
        this.syncingScroll = false;
    }

    public OnTimelineWheel(event: WheelEvent): void {
        if (!this.EnableZoom || (!event.ctrlKey && !event.metaKey)) return;
        event.preventDefault();
        if (event.deltaY < 0) {
            this.ZoomIn();
        } else {
            this.ZoomOut();
        }
    }

    // ── Tooltips ──
    public ShowTooltipForRow(event: MouseEvent | PointerEvent, row: GanttComputedRow): void {
        if (!this.EnableTooltips || this.DragState) return;
        const html = BuildGanttTaskTooltipHtml({
            Name: row.Name,
            Start: row.StartDate,
            End: row.EndDate,
            Progress: row.ProgressPct,
            TotalFloat: row.TotalFloat,
            IsCritical: row.IsCritical,
            VarianceLabel: row.Variance?.Label ?? null,
            Assignee: row.Assignee,
        });
        if (!html) return;
        const hostRect = this.hostRef.nativeElement.getBoundingClientRect();
        this.TooltipHtml = html;
        this.TooltipX = Math.max(8, Math.min(hostRect.width - 280, event.clientX - hostRect.left + 12));
        this.TooltipY = Math.max(8, event.clientY - hostRect.top + 14);
        this.cdr.markForCheck();
    }

    public HideTooltip(): void {
        if (!this.TooltipHtml) return;
        this.TooltipHtml = '';
        this.cdr.markForCheck();
    }

    // ── Template helpers ──
    public GetColumnWidth(col: GanttColumnDef): number {
        const override = this._columnWidths[col.Name];
        if (typeof override === 'number' && override >= MIN_COLUMN_WIDTH_PX) return override;
        if (typeof col.Width === 'number' && col.Width > 0) return col.Width;
        if (typeof col.Width === 'string' && col.Width !== '*') {
            const parsed = Number(col.Width);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        return DEFAULT_COLUMN_WIDTH_PX;
    }

    public ResolveColumnKind(col: GanttColumnDef): GanttColumnKind {
        if (col.Kind) return col.Kind;
        if (col.Tree || col.Name === 'text') return 'tree';
        if (col.Name === 'start_date' || col.Name === 'end_date') return 'date';
        if (col.Name === 'duration') return 'duration';
        if (col.Name === 'progress') return 'progress';
        if (col.Name === 'status') return 'status';
        if (col.Name === 'assignee') return 'assignee';
        if (col.Name === 'effort') return 'effort';
        if (col.Name === 'variance') return 'variance';
        return 'custom';
    }

    public BuildCellContext(row: GanttComputedRow, col: GanttColumnDef): GanttCellTemplateContext {
        return { $implicit: row, Row: row, Item: row.Item, Column: col };
    }

    public FormatDateCell(row: GanttComputedRow, col: GanttColumnDef): string {
        const date = col.Name === 'end_date' ? row.EndDate : row.StartDate;
        return FormatIsoDateLocal(date);
    }

    public FormatCustomCell(row: GanttComputedRow, col: GanttColumnDef): string {
        if (col.Template) {
            const payload: GanttColumnTemplateItem = {
                id: row.ID,
                text: row.Name,
                start_date: row.StartDate,
                end_date: row.EndDate,
                duration: row.DurationDays,
                progress: row.ProgressPct / 100,
                parent: row.ParentID ?? 0,
                open: row.IsExpanded,
                type: row.IsMilestone ? 'milestone' : row.IsSummary ? 'project' : 'task',
                status: row.Status,
                assignee: row.Assignee,
                effort: row.EffortHours,
                variance: row.Variance?.Label ?? null,
                critical: row.IsCritical,
                totalFloat: row.TotalFloat,
                item: row.Item,
            };
            return col.Template(payload);
        }
        const raw = row.Item.CustomFields?.[col.Name];
        return raw === null || raw === undefined ? '' : String(raw);
    }

    public FormatZoomLabel(level: GanttZoomLevelName): string {
        if (level === 'fit_all') return 'Fit';
        return level.charAt(0).toUpperCase() + level.slice(1);
    }

    public FormatIso(date: Date): string {
        return FormatIsoDateLocal(date);
    }

    public GetInitials(name: string): string {
        const parts = name.trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }

    public GetTaskName(id: string): string {
        return this.findItemById(id)?.Name ?? id;
    }

    public IsRowSelected(id: string): boolean {
        return this.SelectedTaskID !== null && GanttIdsEqual(this.SelectedTaskID, id);
    }

    public IsLinkSelected(id: string): boolean {
        return this.SelectedLinkID !== null && GanttIdsEqual(this.SelectedLinkID, id);
    }

    public IsPendingLinkSource(id: string): boolean {
        return this.PendingLinkSourceID !== null && GanttIdsEqual(this.PendingLinkSourceID, id);
    }

    public GetRowTabIndex(id: string): number {
        if (this.ActiveRowID) {
            const activeIsMounted = this.VirtualRows.some((r) => GanttIdsEqual(r.ID, this.ActiveRowID!));
            if (activeIsMounted) {
                return GanttIdsEqual(this.ActiveRowID, id) ? 0 : -1;
            }
        }
        return this.VirtualRows[0] && GanttIdsEqual(this.VirtualRows[0].ID, id) ? 0 : -1;
    }

    public GetLinkMarkerUrl(link: GanttComputedLink): string {
        if (this.IsLinkSelected(link.ID)) return `url(#${this.MarkerPrefix}-selected)`;
        if (this.ShowCriticalPath && link.IsCritical) return `url(#${this.MarkerPrefix}-critical)`;
        return `url(#${this.MarkerPrefix}-default)`;
    }

    public GetRenderedBarX(row: GanttComputedRow): number {
        if (!this.DragState || !GanttIdsEqual(this.DragState.Row.ID, row.ID)) return row.BarX;
        const deltaPx = this.DragState.DeltaDays * this.Scale.PixelsPerDay;
        if (this.DragState.Mode === 'move') return row.BarX + deltaPx;
        if (this.DragState.Mode === 'resize-start') return Math.min(row.BarX + row.BarWidth - 10, row.BarX + deltaPx);
        return row.BarX;
    }

    public GetRenderedBarWidth(row: GanttComputedRow): number {
        if (!this.DragState || !GanttIdsEqual(this.DragState.Row.ID, row.ID)) return row.BarWidth;
        const deltaPx = this.DragState.DeltaDays * this.Scale.PixelsPerDay;
        if (this.DragState.Mode === 'resize-end') return Math.max(10, row.BarWidth + deltaPx);
        if (this.DragState.Mode === 'resize-start') return Math.max(10, row.BarWidth - deltaPx);
        return row.BarWidth;
    }

    public GetRenderedProgressPct(row: GanttComputedRow): number {
        if (this.DragState?.Mode === 'progress' && GanttIdsEqual(this.DragState.Row.ID, row.ID)) {
            return this.DragState.NewProgressPct;
        }
        return row.ProgressPct;
    }

    public GetBarFill(row: GanttComputedRow): string | null {
        if (this.ShowCriticalPath && row.IsCritical) return null;
        return row.Color;
    }

    public FitsLabelInsideBar(row: GanttComputedRow): boolean {
        return this.GetRenderedBarWidth(row) >= row.Name.length * 6.6 + 20;
    }

    public GetVarianceBadgeX(row: GanttComputedRow): number {
        const rightEdge = this.GetRenderedBarX(row) + this.GetRenderedBarWidth(row);
        if (this.FitsLabelInsideBar(row)) {
            return rightEdge + 10;
        }
        return rightEdge + 16 + row.Name.length * 6.6;
    }

    public BuildMilestonePoints(row: GanttComputedRow): string {
        const deltaPx =
            this.DragState?.Mode === 'move' && GanttIdsEqual(this.DragState.Row.ID, row.ID)
                ? this.DragState.DeltaDays * this.Scale.PixelsPerDay
                : 0;
        const cx = (row.DiamondX ?? row.BarX) + deltaPx;
        const cy = row.RowIndex * this._rowHeight + this._rowHeight / 2;
        return `${cx},${cy - 9} ${cx + 9},${cy} ${cx},${cy + 9} ${cx - 9},${cy}`;
    }

    public BuildSummaryBracketPath(row: GanttComputedRow): string {
        const x = row.BarX;
        const w = Math.max(14, row.BarWidth);
        const y = row.RowIndex * this._rowHeight + 9;
        return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + 12} L ${x + w - 5} ${y + 6} L ${x + 5} ${y + 6} L ${x} ${y + 12} Z`;
    }

    public BuildProgressHandlePoints(row: GanttComputedRow): string {
        const x = this.GetRenderedBarX(row);
        const w = this.GetRenderedBarWidth(row);
        const pct = this.GetRenderedProgressPct(row);
        const px = x + (w * pct) / 100;
        const by = row.RowIndex * this._rowHeight + 7 + this.BarHeight;
        return `${px},${by - 5} ${px + 5},${by + 3} ${px - 5},${by + 3}`;
    }

    // ── Internal Schedule Mutation & Event Dispatch ──
    private rescheduleTaskByDays(row: GanttComputedRow, deltaDays: number, method: 'pointer' | 'keyboard' | 'api'): void {
        if (this.ReadOnly || row.ReadOnly || deltaDays === 0) return;
        const rawNextStart = AddDays(row.StartDate, deltaDays);
        const nextStart =
            this._autoSchedule && deltaDays < 0
                ? PreviousWorkingDay(rawNextStart, this._calendar)
                : rawNextStart;
        const nextEnd = row.IsMilestone
            ? nextStart
            : this._autoSchedule && deltaDays < 0
              ? AddDays(nextStart, CalendarDayDelta(row.StartDate, row.EndDate))
              : AddDays(row.EndDate, deltaDays);
        const before = new BeforeTaskRescheduleEventArgs(
            row.Item,
            row.StartDate,
            row.EndDate,
            nextStart,
            nextEnd,
            deltaDays,
            method,
        );
        this.BeforeTaskReschedule.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Reschedule canceled: ${before.CancelReason}` : `Reschedule canceled for ${row.Name}.`);
            return;
        }
        const preserveDuration =
            CalendarDayDelta(row.StartDate, row.EndDate) === CalendarDayDelta(before.NewStartDate, before.NewEndDate);
        const changes = this.applyItemDates(row.Item, before.NewStartDate, before.NewEndDate, preserveDuration);
        const targetChange = changes.find((c) => c.IsTarget) ?? {
            Item: row.Item,
            NewStartDate: before.NewStartDate,
            NewEndDate: before.NewEndDate,
            NewDuration: row.IsMilestone ? 0 : Math.max(1, ComputeGanttDisplayDurationDays(before.NewStartDate, before.NewEndDate)),
            IsTarget: true,
        };
        const appliedDeltaDays = CalendarDayDelta(row.StartDate, targetChange.NewStartDate);
        this.AfterTaskReschedule.emit(
            new AfterTaskRescheduleEventArgs(
                row.Item,
                row.StartDate,
                row.EndDate,
                targetChange.NewStartDate,
                targetChange.NewEndDate,
                appliedDeltaDays,
                method,
            ),
        );
        for (const change of changes) {
            this.emitItemChanged(change.Item, change.NewStartDate, change.NewEndDate, change.NewDuration);
        }
        const cascadedCount = changes.filter((c) => !c.IsTarget).length;
        const cascadeSuffix = cascadedCount > 0 ? ` (${cascadedCount} dependent task(s) updated)` : '';
        this.announce(
            `Moved ${row.Name} ${appliedDeltaDays > 0 ? '+' : ''}${appliedDeltaDays}d to ${FormatIsoDateLocal(targetChange.NewStartDate)}${cascadeSuffix}.`,
        );
    }

    private resizeTaskEdgeByDays(
        row: GanttComputedRow,
        edge: 'start' | 'end',
        deltaDays: number,
        method: 'pointer' | 'keyboard' | 'api',
    ): void {
        if (this.ReadOnly || row.ReadOnly || row.IsMilestone || deltaDays === 0) return;
        let nextStart = row.StartDate;
        let nextEnd = row.EndDate;
        if (edge === 'start') {
            const rawNextStart = AddDays(row.StartDate, deltaDays);
            nextStart =
                this._autoSchedule && deltaDays < 0
                    ? PreviousWorkingDay(rawNextStart, this._calendar)
                    : rawNextStart;
            if (nextStart >= nextEnd) nextStart = AddDays(nextEnd, -1);
        } else {
            const rawNextEnd = AddDays(row.EndDate, deltaDays);
            nextEnd =
                this._autoSchedule && deltaDays > 0
                    ? AddDays(NextWorkingDay(AddDays(rawNextEnd, -1), this._calendar), 1)
                    : rawNextEnd;
            if (nextEnd <= nextStart) nextEnd = AddDays(nextStart, 1);
        }
        const newDuration = Math.max(1, ComputeGanttDisplayDurationDays(nextStart, nextEnd));
        const before = new BeforeTaskResizeEventArgs(
            row.Item,
            edge,
            row.StartDate,
            row.EndDate,
            nextStart,
            nextEnd,
            newDuration,
            method,
        );
        this.BeforeTaskResize.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Resize canceled: ${before.CancelReason}` : `Resize canceled for ${row.Name}.`);
            return;
        }
        const changes = this.applyItemDates(row.Item, before.NewStartDate, before.NewEndDate, false);
        const targetChange = changes.find((c) => c.IsTarget) ?? {
            Item: row.Item,
            NewStartDate: before.NewStartDate,
            NewEndDate: before.NewEndDate,
            NewDuration: newDuration,
            IsTarget: true,
        };
        this.AfterTaskResize.emit(
            new AfterTaskResizeEventArgs(
                row.Item,
                edge,
                row.StartDate,
                row.EndDate,
                targetChange.NewStartDate,
                targetChange.NewEndDate,
                targetChange.NewDuration,
                method,
            ),
        );
        for (const change of changes) {
            this.emitItemChanged(change.Item, change.NewStartDate, change.NewEndDate, change.NewDuration);
        }
        this.announce(`Resized ${row.Name} to ${targetChange.NewDuration} day(s).`);
    }

    private changeTaskProgress(
        row: GanttComputedRow,
        rawNextPct: number,
        method: 'pointer' | 'keyboard' | 'api',
    ): void {
        if (this.ReadOnly || row.ReadOnly || row.IsMilestone) return;
        const clamped = Math.max(0, Math.min(100, Math.round(rawNextPct)));
        if (clamped === row.ProgressPct) return;
        const before = new BeforeProgressChangeEventArgs(row.Item, row.ProgressPct, clamped, method);
        this.BeforeProgressChange.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Progress change canceled: ${before.CancelReason}` : `Progress change canceled for ${row.Name}.`);
            return;
        }
        const finalPct = Math.max(0, Math.min(100, Math.round(before.NewProgressPct)));
        this._items = this._items.map((item) =>
            GanttIdsEqual(item.ID, row.ID) ? { ...item, Progress: finalPct, ProgressScale: 'percent' as const } : item,
        );
        this.recompute();
        this.AfterProgressChange.emit(new AfterProgressChangeEventArgs(row.Item, row.ProgressPct, finalPct, method));
        this.announce(`Updated ${row.Name} progress to ${finalPct}%.`);
    }

    private applyItemDates(
        targetItem: GanttItemData,
        nextStart: Date,
        nextEnd: Date,
        preserveDuration: boolean = false,
    ): AppliedScheduleChange[] {
        if (this._autoSchedule && !this.Summary.HasCycle) {
            const itemKeys = new Set(this._items.map((it) => GanttNormalizeIdKey(it.ID)));
            const childKeySet = new Set<string>();
            for (const it of this._items) {
                if (it.ParentID && !GanttIdsEqual(it.ParentID, it.ID) && itemKeys.has(GanttNormalizeIdKey(it.ParentID))) {
                    childKeySet.add(GanttNormalizeIdKey(it.ParentID));
                }
            }
            const previousNodeByKey = new Map(this.allNodes.map((n) => [GanttNormalizeIdKey(n.ID), n]));
            const targetPrevNode = previousNodeByKey.get(GanttNormalizeIdKey(targetItem.ID));
            const targetPrevStart = targetPrevNode ? targetPrevNode.StartDate : ResolveItemDates(targetItem).StartDate;
            const effectiveNextStart =
                nextStart.getTime() < targetPrevStart.getTime()
                    ? PreviousWorkingDay(nextStart, this._calendar)
                    : nextStart;
            const cpmInputs = this._items
                .filter((it) => !childKeySet.has(GanttNormalizeIdKey(it.ID)) && it.Type !== 'project')
                .map((it) => {
                    const dates = ResolveItemDates(it);
                    const isTarget = GanttIdsEqual(it.ID, targetItem.ID);
                    const dur =
                        isTarget && !preserveDuration
                            ? ComputeCpmDurationWorkingDays(effectiveNextStart, nextEnd, dates.IsMilestone, this._calendar)
                            : ComputeCpmDurationWorkingDays(dates.StartDate, dates.EndDate, dates.IsMilestone, this._calendar);
                    return {
                        ID: it.ID,
                        Name: it.Name,
                        StartDate: dates.StartDate,
                        DurationDays: dur,
                        ConstraintMinStart: it.ConstraintMinStart ?? null,
                    };
                });
            const cascaded = GanttCpmEngine.CascadeReschedule(
                cpmInputs,
                this._links.map((l) => ({
                    ID: l.ID,
                    PredecessorID: l.SourceID,
                    SuccessorID: l.TargetID,
                    Type: l.Type ?? 'FS',
                    LagDays: l.LagDays ?? 0,
                })),
                targetItem.ID,
                effectiveNextStart,
                this._calendar,
            );
            if (!cascaded.HasCycle) {
                const scheduledByKey = new Map(cascaded.Tasks.map((t) => [GanttNormalizeIdKey(t.ID), t]));
                const changes: AppliedScheduleChange[] = [];
                this._items = this._items.map((item) => {
                    const key = GanttNormalizeIdKey(item.ID);
                    const scheduled = scheduledByKey.get(key);
                    if (!scheduled) return item;
                    const isTarget = GanttIdsEqual(item.ID, targetItem.ID);
                    const prevNode = previousNodeByKey.get(key);
                    const prevDates = prevNode
                        ? { StartDate: prevNode.StartDate, EndDate: prevNode.EndDate }
                        : ResolveItemDates(item);
                    const appliedEnd = ComputeExclusiveTaskEndDate(
                        scheduled.EarlyStart,
                        scheduled.DurationDays,
                        scheduled.IsMilestone,
                        this._calendar,
                    );
                    const appliedDuration = scheduled.IsMilestone
                        ? 0
                        : Math.max(1, ComputeGanttDisplayDurationDays(scheduled.EarlyStart, appliedEnd));
                    const changed =
                        prevDates.StartDate.getTime() !== scheduled.EarlyStart.getTime() ||
                        prevDates.EndDate.getTime() !== appliedEnd.getTime();
                    if (isTarget || changed) {
                        changes.push({
                            Item: item,
                            NewStartDate: scheduled.EarlyStart,
                            NewEndDate: appliedEnd,
                            NewDuration: appliedDuration,
                            IsTarget: isTarget,
                        });
                    }
                    return {
                        ...item,
                        StartDate: scheduled.EarlyStart,
                        EndDate: appliedEnd,
                        Duration: appliedDuration,
                    };
                });
                this.recompute();
                return changes;
            }
        }

        const newDuration = targetItem.Type === 'milestone' ? 0 : Math.max(1, ComputeGanttDisplayDurationDays(nextStart, nextEnd));
        this._items = this._items.map((item) =>
            GanttIdsEqual(item.ID, targetItem.ID)
                ? { ...item, StartDate: nextStart, EndDate: nextEnd, Duration: newDuration }
                : item,
        );
        this.recompute();
        return [
            {
                Item: targetItem,
                NewStartDate: nextStart,
                NewEndDate: nextEnd,
                NewDuration: newDuration,
                IsTarget: true,
            },
        ];
    }

    private emitItemChanged(item: GanttItemData, nextStart: Date, nextEnd: Date, durationDays?: number): void {
        const newDuration =
            durationDays ??
            (item.Type === 'milestone' ? 0 : Math.max(1, ComputeGanttDisplayDurationDays(nextStart, nextEnd)));
        this.ItemChanged.emit({
            Item: item,
            NewStartDate: nextStart,
            NewEndDate: nextEnd,
            NewDuration: newDuration,
        });
    }

    private applyZoom(toLevel: GanttZoomLevelName): void {
        if (!this.EnableZoom || toLevel === this._zoomLevel) return;
        const fromLevel = this._zoomLevel;
        const before = new BeforeZoomChangeEventArgs(
            fromLevel,
            toLevel,
            GanttZoomPercent(fromLevel),
            GanttZoomPercent(toLevel),
        );
        this.BeforeZoomChange.emit(before);
        if (before.Cancel) {
            this.announce(before.CancelReason ? `Zoom canceled: ${before.CancelReason}` : 'Zoom change canceled.');
            return;
        }
        this._zoomLevel = toLevel;
        this.recompute();
        this.AfterZoomChange.emit(new AfterZoomChangeEventArgs(toLevel, GanttZoomPercent(toLevel), fromLevel));
        this.announce(`Zoom set to ${this.FormatZoomLabel(toLevel)}.`);
    }

    private recompute(): void {
        const vm = BuildGanttViewModel({
            Items: this._items,
            Links: this._links,
            ZoomLevel: this._zoomLevel,
            ViewportWidthPx: Math.max(320, this.viewportWidth),
            RowHeight: this._rowHeight,
            Calendar: this._calendar,
            DailyCapacityHours: this._dailyCapacityHours,
            CollapsedIds: this.collapsedIds,
            AutoSchedule: this._autoSchedule,
            Today: this._today,
        });
        this.allNodes = vm.AllNodes;
        this.VisibleRows = vm.VisibleRows;
        this.VisibleLinks = vm.Links;
        this.Scale = vm.Scale;
        this.Summary = vm.Summary;
        this.ScaleHeader = BuildScaleHeaderTicks(vm.Scale, this._today);
        this.NonWorkingBands = BuildNonWorkingBands(vm.Scale, this._calendar);
        this.ResourceStripBars = this.buildResourceStripBars(vm.Summary.ResourceBuckets);
        if (this.ActiveRowID && !this.VisibleRows.some((r) => GanttIdsEqual(r.ID, this.ActiveRowID))) {
            this.ActiveRowID = this.VisibleRows[0]?.ID ?? null;
        } else if (!this.ActiveRowID && this.VisibleRows.length > 0) {
            this.ActiveRowID = this.VisibleRows[0].ID;
        }
        this.updateVirtualWindow();
        this.cdr.markForCheck();
    }

    private updateVirtualWindow(): void {
        const total = this.VisibleRows.length;
        if (total === 0) {
            this.VirtualRows = [];
            this.cdr.markForCheck();
            return;
        }
        const firstVisible = Math.floor(this.scrollTop / this._rowHeight);
        const visibleCount = Math.ceil(this.viewportHeight / this._rowHeight);
        const startIdx = Math.max(0, firstVisible - VIRTUAL_OVERSCAN_ROWS);
        const endIdx = Math.min(total, firstVisible + visibleCount + VIRTUAL_OVERSCAN_ROWS);
        this.VirtualRows = this.VisibleRows.slice(startIdx, endIdx);
        this.cdr.markForCheck();
    }

    private buildResourceStripBars(buckets: GanttScheduleSummary['ResourceBuckets']): ResourceStripBar[] {
        const byDay = new Map<string, { Hours: number; Capacity: number; Over: boolean; Assignees: string[] }>();
        for (const b of buckets) {
            const entry = byDay.get(b.DateIso) ?? { Hours: 0, Capacity: b.CapacityHours, Over: false, Assignees: [] };
            entry.Hours = Number((entry.Hours + b.AllocatedHours).toFixed(1));
            entry.Capacity = Math.max(entry.Capacity, b.CapacityHours);
            entry.Over = entry.Over || b.IsOverAllocated;
            entry.Assignees.push(`${b.Assignee} (${b.AllocatedHours}h)`);
            byDay.set(b.DateIso, entry);
        }
        const maxHours = Math.max(this._dailyCapacityHours, ...Array.from(byDay.values()).map((d) => d.Hours));
        const bars: ResourceStripBar[] = [];
        for (const [dateIso, info] of byDay.entries()) {
            const [y, m, d] = dateIso.split('-').map(Number);
            const date = new Date(y, m - 1, d);
            const x = DateToGanttX(date, this.Scale);
            const barH = Math.max(4, Math.round((info.Hours / maxHours) * (RESOURCE_STRIP_HEIGHT_PX - 10)));
            bars.push({
                Key: dateIso,
                X: x,
                Y: RESOURCE_STRIP_HEIGHT_PX - barH - 4,
                Width: Math.max(3, this.Scale.PixelsPerDay - 1),
                Height: barH,
                IsOverAllocated: info.Over,
                Title: `${dateIso}: ${info.Hours}h — ${info.Assignees.join(', ')}`,
            });
        }
        return bars;
    }

    private syncInitialCollapsedState(): void {
        for (const item of this._items) {
            if (item.Open === false) {
                this.collapsedIds.add(GanttNormalizeIdKey(item.ID));
            }
        }
    }

    private measureViewport(): void {
        const timelineEl = this.timelineScrollRef?.nativeElement;
        if (timelineEl) {
            if (timelineEl.clientHeight > 0) this.viewportHeight = timelineEl.clientHeight;
            if (timelineEl.clientWidth > 0) this.viewportWidth = timelineEl.clientWidth;
        }
    }

    private findItemById(id: string): GanttItemData | undefined {
        return this._items.find((item) => GanttIdsEqual(item.ID, id));
    }

    private moveFocusByOffset(currentIdx: number, delta: number): void {
        this.focusRowAtIndex(Math.max(0, Math.min(this.VisibleRows.length - 1, currentIdx + delta)));
    }

    private focusRowAtIndex(index: number): void {
        const clampedIndex = Math.max(0, Math.min(this.VisibleRows.length - 1, index));
        const target = this.VisibleRows[clampedIndex];
        if (!target) return;
        this.ActiveRowID = target.ID;

        const targetTop = target.RowIndex * this._rowHeight;
        const targetBottom = targetTop + this._rowHeight;
        const visibleTop = this.scrollTop;
        const visibleBottom = this.scrollTop + this.viewportHeight;
        let nextScrollTop = this.scrollTop;
        if (targetTop < visibleTop) {
            nextScrollTop = targetTop;
        } else if (targetBottom > visibleBottom) {
            nextScrollTop = Math.max(0, targetBottom - this.viewportHeight);
        }
        if (nextScrollTop !== this.scrollTop) {
            this.scrollTop = nextScrollTop;
            if (this.gridScrollRef?.nativeElement) {
                this.gridScrollRef.nativeElement.scrollTop = nextScrollTop;
            }
            if (this.timelineScrollRef?.nativeElement) {
                this.timelineScrollRef.nativeElement.scrollTop = nextScrollTop;
            }
            this.updateVirtualWindow();
        }
        if (!this.destroyRef.destroyed) {
            this.cdr.detectChanges();
        }
        const el = this.hostRef.nativeElement.querySelector(
            `.mj-gantt-grid-row[data-task-id="${this.escapeSelector(target.ID)}"]`,
        ) as HTMLElement | null;
        el?.focus();
    }

    private triggerBrowserDownload(format: GanttExportFormat, fileName: string, content: string): void {
        if (typeof document === 'undefined' || !document.body) {
            return;
        }
        const anchor = document.createElement('a');
        anchor.download = fileName;
        anchor.style.display = 'none';
        let objectUrl: string | null = null;
        if (format === 'png') {
            anchor.href = content;
        } else if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const blob = new Blob([content], { type: EXPORT_MIME_TYPES[format] });
            objectUrl = URL.createObjectURL(blob);
            anchor.href = objectUrl;
        } else {
            return;
        }
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        if (objectUrl && typeof URL.revokeObjectURL === 'function') {
            const urlToRevoke = objectUrl;
            setTimeout(() => URL.revokeObjectURL(urlToRevoke), 1000);
        }
    }

    private escapeSelector(value: string): string {
        return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(value)
            : value.replace(/["\\]/g, '\\$&');
    }

    private announce(message: string): void {
        this.LiveAnnouncement = message;
        this.cdr.markForCheck();
    }

    private async renderSvgToPngDataUrl(svg: string): Promise<string> {
        if (typeof document === 'undefined' || typeof Image === 'undefined') {
            return '';
        }
        return new Promise<string>((resolve) => {
            const img = new Image();
            const encoded = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = img.width || 800;
                canvas.height = img.height || 400;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve('');
                    return;
                }
                ctx.drawImage(img, 0, 0);
                resolve(canvas.toDataURL('image/png'));
            };
            img.onerror = () => resolve('');
            img.src = encoded;
        });
    }
}
