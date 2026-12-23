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
    AddDays,
    CalendarDayDelta,
    FormatIsoDateLocal,
    GanttWbsEngine,
    StartOfDay,
    type DisplayRecord,
    type GanttDependencyLink,
    type GanttDependencyType,
    type GanttViewConfigSpec,
    type GanttViewportScale,
    type GanttWorkingCalendar,
} from '@memberjunction/display-core';
import {
    MJGanttController,
    type DisplayExportFormat,
    type GanttControllerState,
} from '@memberjunction/display-core/dom';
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
import { GanttIdsEqual } from '../models/gantt-id.util';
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
    ComputeGanttDisplayDurationDays,
    NormalizeGanttProgressPct,
    type GanttColumnDef,
    type GanttComputedLink,
    type GanttComputedRow,
    type GanttExportFormat,
    type GanttItemChangedEvent,
    type GanttItemClickedEvent,
    type GanttItemData,
    type GanttLinkData,
    type GanttScheduleSummary,
} from '../models/gantt.models';
import { ResolveItemDates } from '../models/gantt-view-model.helper';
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

const DEFAULT_ROW_HEIGHT_PX = 36; // Balanced row height matching L1 MJGanttController
const DEFAULT_DAILY_CAPACITY_HOURS = 8; // Standard 8-hour workday capacity for resource load
const DEFAULT_QUICK_ADD_DURATION_DAYS = 5; // Default 5-day duration for newly quick-added tasks
const MIN_ROW_HEIGHT_PX = 28; // Minimum readable row height in pixels
const DEFAULT_COLUMNS: GanttColumnDef[] = [
    { Name: "text", Label: "Task", Kind: "tree", Tree: true, Width: 220 },
    { Name: "start_date", Label: "Start", Kind: "date", Align: "center", Width: 96 },
    { Name: "duration", Label: "Duration", Kind: "duration", Align: "center", Width: 76 },
    { Name: "progress", Label: "Progress", Kind: "progress", Align: "center", Width: 84 },
];

let nextInstanceId = 1;

/**
 * Pure L1A Angular thin containment shell over {@link MJGanttController}
 * (`@memberjunction/display-core/dom`). Zero recreated SVG/treegrid rendering or duplicated CSS.
 */
@Component({
    selector: 'mj-gantt-chart',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div #l1Host class="mj-ng-l1-host" [style.height]="Height"></div>`,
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
export class MjGanttChartComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    @ViewChild('l1Host', { static: true })
    private l1HostRef!: ElementRef<HTMLDivElement>;

    public readonly MarkerPrefix = `mj-gantt-arrow-${nextInstanceId++}`;
    public readonly ZoomLevels = GANTT_ZOOM_LEVEL_NAMES;
    public readonly MinGridWidth = GANTT_MIN_GRID_WIDTH;
    public readonly MaxGridWidth = GANTT_MAX_GRID_WIDTH;

    private controller: MJGanttController | null = null;
    private readonly hostCleanups: Array<() => void> = [];
    private itemById = new Map<string, GanttItemData>();
    private linkById = new Map<string, GanttLinkData>();
    private syncingFromController = false;
    private lastInputMethod: 'pointer' | 'keyboard' | 'api' = 'api';

    private _items: GanttItemData[] = [];
    private _links: GanttLinkData[] = [];
    private _height = '500px';
    private _readOnly = true;
    private _showProgress = true;
    private _showToolbar = false;
    private _showZoomControls = false;
    private _showCriticalPath = true;
    private _showBaselines = true;
    private _showDependencies = true;
    private _showTodayMarker = true;
    private _showResourceLoad = false;
    private _enableZoom = true;
    private _enableGridScroll = true;
    private _enableGridResize = true;
    private _enableColumnResize = true;
    private _enableTooltips = true;
    private _enableQuickAdd = true;
    private _enableExport = true;
    private _ariaLabel = 'Project Gantt chart';
    private _autoSchedule = false;
    private _rowHeight = DEFAULT_ROW_HEIGHT_PX;
    private _dailyCapacityHours = DEFAULT_DAILY_CAPACITY_HOURS;
    private _calendar: GanttWorkingCalendar | null = null;
    private _today: Date = StartOfDay(new Date());
    private _columns: GanttColumnDef[] | null = null;
    private _gridWidth = GANTT_DEFAULT_GRID_WIDTH;
    private _columnWidths: Record<string, number> = {};
    private _zoomLevel: GanttZoomLevelName = 'week';
    private _configOverride: Partial<GanttViewConfigSpec> | null = null;

    // --------------- Inputs (setter pattern) ---------------

    @Input()
    public get Items(): GanttItemData[] {
        return this._items;
    }
    public set Items(value: GanttItemData[]) {
        this._items = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    /** Alias for `Items` supporting `Tasks` bindings. */
    @Input()
    public get Tasks(): GanttItemData[] {
        return this._items;
    }
    public set Tasks(value: GanttItemData[]) {
        this.Items = value;
    }

    @Input()
    public get Links(): GanttLinkData[] {
        return this._links;
    }
    public set Links(value: GanttLinkData[]) {
        this._links = Array.isArray(value) ? [...value] : [];
        this.scheduleSync();
    }

    @Input()
    public get Config(): Partial<GanttViewConfigSpec> | null {
        return this._configOverride;
    }
    public set Config(value: Partial<GanttViewConfigSpec> | null) {
        this._configOverride = value;
        this.scheduleSync();
    }

    @Input()
    public get Height(): string {
        return this._height;
    }
    public set Height(value: string) {
        this._height = value;
        this.cdr.markForCheck();
    }

    @Input()
    public get ReadOnly(): boolean {
        return this._readOnly;
    }
    public set ReadOnly(value: boolean) {
        this._readOnly = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowProgress(): boolean {
        return this._showProgress;
    }
    public set ShowProgress(value: boolean) {
        this._showProgress = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowToolbar(): boolean {
        return this._showToolbar;
    }
    public set ShowToolbar(value: boolean) {
        this._showToolbar = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowZoomControls(): boolean {
        return this._showZoomControls;
    }
    public set ShowZoomControls(value: boolean) {
        this._showZoomControls = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowCriticalPath(): boolean {
        return this._showCriticalPath;
    }
    public set ShowCriticalPath(value: boolean) {
        this._showCriticalPath = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowBaselines(): boolean {
        return this._showBaselines;
    }
    public set ShowBaselines(value: boolean) {
        this._showBaselines = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowDependencies(): boolean {
        return this._showDependencies;
    }
    public set ShowDependencies(value: boolean) {
        this._showDependencies = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowTodayMarker(): boolean {
        return this._showTodayMarker;
    }
    public set ShowTodayMarker(value: boolean) {
        this._showTodayMarker = value;
        this.scheduleSync();
    }

    @Input()
    public get ShowResourceLoad(): boolean {
        return this._showResourceLoad;
    }
    public set ShowResourceLoad(value: boolean) {
        this._showResourceLoad = value;
        this.scheduleSync();
    }

    @Input()
    public get EnableZoom(): boolean {
        return this._enableZoom;
    }
    public set EnableZoom(value: boolean) {
        this._enableZoom = value;
    }

    @Input()
    public get EnableGridScroll(): boolean {
        return this._enableGridScroll;
    }
    public set EnableGridScroll(value: boolean) {
        this._enableGridScroll = value;
    }

    @Input()
    public get EnableGridResize(): boolean {
        return this._enableGridResize;
    }
    public set EnableGridResize(value: boolean) {
        this._enableGridResize = value;
    }

    @Input()
    public get EnableColumnResize(): boolean {
        return this._enableColumnResize;
    }
    public set EnableColumnResize(value: boolean) {
        this._enableColumnResize = value;
    }

    @Input()
    public get EnableTooltips(): boolean {
        return this._enableTooltips;
    }
    public set EnableTooltips(value: boolean) {
        this._enableTooltips = value;
    }

    @Input()
    public get EnableQuickAdd(): boolean {
        return this._enableQuickAdd;
    }
    public set EnableQuickAdd(value: boolean) {
        this._enableQuickAdd = value;
    }

    @Input()
    public get EnableExport(): boolean {
        return this._enableExport;
    }
    public set EnableExport(value: boolean) {
        this._enableExport = value;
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
  public get AriaSummary(): string | undefined {
    return this._summary;
  }
  public set AriaSummary(value: string | undefined) {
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
        return this._ariaLabel;
    }
    public set AriaLabel(value: string) {
        this._ariaLabel = value;
        this.scheduleSync();
    }

    @Input()
    public get AutoSchedule(): boolean {
        return this._autoSchedule;
    }
    public set AutoSchedule(value: boolean) {
        if (value === this._autoSchedule) return;
        this._autoSchedule = value;
        this.scheduleSync();
    }

    @Input()
    public get RowHeight(): number {
        return this._rowHeight;
    }
    public set RowHeight(value: number) {
        const next = Number.isFinite(value) && value >= MIN_ROW_HEIGHT_PX ? Math.round(value) : DEFAULT_ROW_HEIGHT_PX;
        if (next === this._rowHeight) return;
        this._rowHeight = next;
        this.scheduleSync();
    }

    @Input()
    public get DailyCapacityHours(): number {
        return this._dailyCapacityHours;
    }
    public set DailyCapacityHours(value: number) {
        const next = Number.isFinite(value) && value > 0 ? value : DEFAULT_DAILY_CAPACITY_HOURS;
        if (next === this._dailyCapacityHours) return;
        this._dailyCapacityHours = next;
        this.scheduleSync();
    }

    @Input()
    public get Calendar(): GanttWorkingCalendar | null {
        return this._calendar;
    }
    public set Calendar(value: GanttWorkingCalendar | null) {
        this._calendar = value;
        this.scheduleSync();
    }

    @Input()
    public get Today(): Date {
        return this._today;
    }
    public set Today(value: Date) {
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            this._today = StartOfDay(value);
            this.scheduleSync();
        }
    }

    @Input()
    public get Columns(): GanttColumnDef[] | null {
        return this._columns;
    }
    public set Columns(value: GanttColumnDef[] | null) {
        this._columns = value;
        this.cdr.markForCheck();
    }

    @Input()
    public get GridWidth(): number {
        return this._gridWidth;
    }
    public set GridWidth(value: number) {
        const next = ClampGanttGridWidth(value);
        if (next === this._gridWidth) return;
        this._gridWidth = next;
        if (this.controller) {
            this.controller.SplitPaneWidthPx = next;
        }
        this.cdr.markForCheck();
    }

    @Input()
    public get ColumnWidths(): Record<string, number> {
        return this._columnWidths;
    }
    public set ColumnWidths(value: Record<string, number> | null) {
        this._columnWidths = SanitizeColumnWidths(value);
        this.cdr.markForCheck();
    }

    @Input()
    public get ZoomLevel(): GanttZoomLevelName {
        return this._zoomLevel;
    }
    public set ZoomLevel(value: GanttZoomLevelName) {
        if (!IsGanttZoomLevelName(value) || value === this._zoomLevel) return;
        if (this.controller && this._enableZoom) {
            this.SetZoomLevel(value);
            return;
        }
        this._zoomLevel = value;
        this.scheduleSync();
    }

    // --------------- Outputs ---------------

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

    // --------------- Public mirrored state ---------------

    public Loading = false;
    public LiveAnnouncement = '';
    public SelectedTaskID: string | null = null;
    public SelectedLinkID: string | null = null;
    public VisibleRows: GanttComputedRow[] = [];
    public ComputedLinks: GanttComputedLink[] = [];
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
    public Scale: GanttViewportScale = GanttWbsEngine.ComputeViewportScale({
        ZoomLevel: 'week',
        Tasks: [],
    });

    /** Underlying L1 vanilla DOM controller instance. */
    public get Controller(): MJGanttController | null {
        return this.controller;
    }

    public get CurrentGridWidth(): number {
        return this.controller?.SplitPaneWidthPx ?? this._gridWidth;
    }

    public get CurrentColumnWidths(): Record<string, number> {
        return { ...this._columnWidths };
    }

    public get CurrentZoomLevel(): GanttZoomLevelName {
        return this.controller?.ZoomLevel ?? this._zoomLevel;
    }

    public get CurrentZoomPercent(): number {
        return GanttZoomPercent(this.CurrentZoomLevel);
    }

    public get CanZoomIn(): boolean {
        return NextZoomInLevel(this.CurrentZoomLevel) !== null;
    }

    public get CanZoomOut(): boolean {
        return NextZoomOutLevel(this.CurrentZoomLevel) !== null;
    }

    public get EffectiveColumns(): GanttColumnDef[] {
        return this._columns && this._columns.length > 0 ? this._columns : DEFAULT_COLUMNS;
    }

    // --------------- Lifecycle ---------------

    public ngAfterViewInit(): void {
        const hostEl = this.l1HostRef.nativeElement;
        this.controller = new MJGanttController({
            KeyField: 'ID',
            AriaLabel: this._ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            RowHeightPx: this._rowHeight,
            Today: this._today,
            ShowToolbar: this._showToolbar || this._showZoomControls,
            DailyCapacityHours: this._dailyCapacityHours,
            Config: this.buildControllerConfig(),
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
        this.controller?.Destroy();
        this.controller = null;
    }

    // --------------- Imperative API delegating to L1 ---------------

    public Refresh(): void {
        this.syncController();
        this.cdr.markForCheck();
    }

    public FitToView(): void {
        this.SetZoomLevel('fit_all');
    }

    public ZoomIn(): void {
        const next = NextZoomInLevel(this.CurrentZoomLevel);
        if (next) this.SetZoomLevel(next);
    }

    public ZoomOut(): void {
        const next = NextZoomOutLevel(this.CurrentZoomLevel);
        if (next) this.SetZoomLevel(next);
    }

    public SetZoomLevel(level: GanttZoomLevelName): void {
        if (!this._enableZoom || !IsGanttZoomLevelName(level)) return;
        const prev = this.CurrentZoomLevel;
        if (level === prev) return;
        const before = new BeforeZoomChangeEventArgs(prev, level, GanttZoomPercent(prev), GanttZoomPercent(level));
        this.BeforeZoomChange.emit(before);
        if (before.Cancel) return;

        this._zoomLevel = level;
        if (this.controller) {
            this.controller.ZoomLevel = level;
            this.mirrorControllerState();
        }
        this.AfterZoomChange.emit(new AfterZoomChangeEventArgs(level, GanttZoomPercent(level), prev));
        this.cdr.markForCheck();
    }

    public ScrollToTask(id: string): void {
        this.controller?.ScrollToItem(id);
    }

    public ScrollToToday(): void {
        this.controller?.ScrollToToday();
    }

    public ExpandAll(): void {
        this.controller?.ExpandAll();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public CollapseAll(): void {
        this.controller?.CollapseAll();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public ToggleTask(id: string): boolean {
        if (!this.controller) return false;
        const ok = this.controller.ToggleTaskCollapse(id);
        this.mirrorControllerState();
        this.cdr.markForCheck();
        return ok;
    }

    public SelectTask(id: string | null, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        this.lastInputMethod = method;
        if (!this.controller) {
            this.SelectedTaskID = id;
            return true;
        }
        if (id === null) {
            const prevItem = this.SelectedTaskID ? this.findItemById(this.SelectedTaskID) : null;
            const before = new BeforeTaskSelectEventArgs(null, prevItem, method);
            this.BeforeTaskSelect.emit(before);
            if (before.Cancel) return false;
            this.SelectedTaskID = null;
            this.controller.ClearSelection();
            this.AfterTaskSelect.emit(new AfterTaskSelectEventArgs(null, prevItem, method));
            return true;
        }
        return this.controller.SelectItems([id]);
    }

    public RescheduleTask(taskId: string, newStartDate: Date, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        if (this._readOnly || !this.controller) return false;
        this.lastInputMethod = method;
        return this.controller.RescheduleTask(taskId, newStartDate);
    }

    public ResizeTask(taskId: string, newEndDate: Date, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        if (this._readOnly || !this.controller) return false;
        this.lastInputMethod = method;
        return this.controller.ResizeTask(taskId, newEndDate);
    }

    public ResizeTaskStart(taskId: string, newStartDate: Date, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        if (this._readOnly || !this.controller) return false;
        this.lastInputMethod = method;
        return this.controller.ResizeTaskStart(taskId, newStartDate);
    }

    public SetTaskProgress(taskId: string, progressPct: number, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        if (this._readOnly || !this.controller) return false;
        this.lastInputMethod = method;
        return this.controller.SetTaskProgress(taskId, progressPct);
    }

    public CreateLink(
        sourceId: string,
        targetId: string,
        type: GanttDependencyType = 'FS',
        lagDays: number = 0,
        method: 'pointer' | 'keyboard' | 'api' = 'api',
    ): GanttLinkData | null {
        if (this._readOnly || !this.controller) return null;
        this.lastInputMethod = method;
        const prevLen = this._links.length;
        const ok = this.controller.CreateLink(sourceId, targetId, type, lagDays);
        if (!ok) return null;
        return this._links.length > prevLen ? this._links[this._links.length - 1] ?? null : null;
    }

    public DeleteLink(linkId: string, method: 'pointer' | 'keyboard' | 'api' = 'api'): boolean {
        if (this._readOnly || !this.controller) return false;
        this.lastInputMethod = method;
        return this.controller.DeleteLink(linkId);
    }

    public AddQuickTask(name: string, parentId: string | null = null): GanttItemData | null {
        const trimmed = name.trim();
        if (this._readOnly || !this._enableQuickAdd || !trimmed) return null;

        const parent = parentId ? this.findItemById(parentId) : null;
        const start = parent ? ResolveItemDates(parent).StartDate : this._today;
        const end = AddDays(start, DEFAULT_QUICK_ADD_DURATION_DAYS);
        const proposed: GanttItemData = {
            ID: `task-${Date.now()}-${this._items.length + 1}`,
            Name: trimmed,
            ParentID: parentId ?? undefined,
            StartDate: start,
            EndDate: end,
            Progress: 0,
            ProgressScale: 'percent',
            Type: 'task',
        };

        const before = new BeforeTaskAddEventArgs(trimmed, parentId, start, end, proposed);
        this.BeforeTaskAdd.emit(before);
        if (before.Cancel) return null;

        const committed: GanttItemData = {
            ...proposed,
            Name: before.Name,
            StartDate: before.StartDate,
            EndDate: before.EndDate,
        };
        this._items = [...this._items, committed];
        this.syncController();
        this.AfterTaskAdd.emit(new AfterTaskAddEventArgs(committed));
        this.LiveAnnouncement = `Added task ${committed.Name}.`;
        this.cdr.markForCheck();
        return committed;
    }

    public async Export(format: GanttExportFormat): Promise<string> {
        if (!this.controller) return '';
        const l1Format: DisplayExportFormat = format === 'svg' ? 'svg' : format === 'json' ? 'json' : 'csv';
        const content = this.controller.Export(l1Format);
        const ext = format === 'svg' ? 'svg' : format === 'json' ? 'json' : 'csv';
        const fileName = `gantt-schedule.${ext}`;
        const before = new BeforeExportEventArgs(format, fileName, content);
        this.BeforeExport.emit(before);
        if (before.Cancel) return '';
        this.AfterExport.emit(new AfterExportEventArgs(format, before.FileName, before.Content));
        return before.Content;
    }

    public async OnExportClick(format: GanttExportFormat): Promise<void> {
        const content = await this.Export(format);
        if (content) {
            this.LiveAnnouncement = `Exported schedule as ${format.toUpperCase()}.`;
            this.cdr.markForCheck();
        }
    }

    public ToggleCriticalPath(): void {
        this._showCriticalPath = !this._showCriticalPath;
        this.controller?.ToggleCriticalPath();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public ToggleBaselines(): void {
        this._showBaselines = !this._showBaselines;
        this.controller?.ToggleBaselines();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public ToggleDependencies(): void {
        this._showDependencies = !this._showDependencies;
        this.controller?.ToggleDependencies();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public ToggleResourceLoad(): void {
        this._showResourceLoad = !this._showResourceLoad;
        this.controller?.ToggleResourceLoad();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public ToggleAutoSchedule(): void {
        this._autoSchedule = !this._autoSchedule;
        this.controller?.ToggleAutoSchedule();
        this.mirrorControllerState();
        this.cdr.markForCheck();
    }

    public GetState(): GanttControllerState | null {
        return this.controller?.GetState() ?? null;
    }

    public ApplyState(state: Partial<GanttControllerState>): boolean {
        const ok = this.controller?.ApplyState(state) ?? false;
        this.mirrorControllerState();
        this.cdr.markForCheck();
        return ok;
    }

    // --------------- Private helpers ---------------

    private scheduleSync(): void {
        if (this.controller && !this.syncingFromController) {
            this.syncController();
        }
    }

    private syncController(): void {
        if (!this.controller) return;
        this.itemById.clear();
        this.linkById.clear();

        const records: DisplayRecord[] = [];
        for (const item of this._items) {
            this.itemById.set(item.ID, item);
            const { StartDate, EndDate } = ResolveItemDates(item);
            const isMilestone = item.Type === 'milestone';
            records.push({
                ID: item.ID,
                Name: item.Name,
                ParentID: item.ParentID ?? null,
                StartDate: FormatIsoDateLocal(StartDate),
                EndDate: FormatIsoDateLocal(isMilestone ? StartDate : EndDate),
                BaselineStartDate: item.BaselineStartDate ? FormatIsoDateLocal(item.BaselineStartDate) : null,
                BaselineEndDate: item.BaselineEndDate ? FormatIsoDateLocal(item.BaselineEndDate) : null,
                ProgressPct: NormalizeGanttProgressPct(item.Progress, item.ProgressScale),
                EffortHours: item.EffortHours ?? 0,
                Assignee: item.Assignee ?? null,
                Status: item.Status ?? null,
                Color: item.Color ?? null,
                Type: item.Type ?? 'task',
            });
        }

        const depLinks: GanttDependencyLink[] = this._links.map((l) => {
            this.linkById.set(l.ID, l);
            return {
                ID: l.ID,
                PredecessorID: l.SourceID,
                SuccessorID: l.TargetID,
                Type: l.Type ?? 'FS',
                LagDays: l.LagDays ?? 0,
            };
        });

        this.controller.Links = depLinks;
        this.controller.Update({
            Records: records,
            KeyField: 'ID',
            AriaLabel: this._ariaLabel,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            Config: this.buildControllerConfig(),
        });

        this.mirrorControllerState();
    }

    private buildControllerConfig(): GanttViewConfigSpec {
        const allowEdit = !this._readOnly;
        return {
            startDateField: 'StartDate',
            endDateField: 'EndDate',
            titleField: 'Name',
            parentField: 'ParentID',
            progressField: this._showProgress ? 'ProgressPct' : null,
            assigneeField: 'Assignee',
            effortField: 'EffortHours',
            baselineStartField: 'BaselineStartDate',
            baselineEndField: 'BaselineEndDate',
            zoomLevel: this._zoomLevel,
            showCriticalPath: this._showCriticalPath,
            showBaselines: this._showBaselines,
            showDependencies: this._showDependencies,
            showTodayMarker: this._showTodayMarker,
            showResourceLoad: this._showResourceLoad,
            autoSchedule: this._autoSchedule,
            allowDragReschedule: allowEdit,
            allowDragResize: allowEdit,
            allowLinkEditing: allowEdit,
            ...(this._configOverride ?? {}),
        };
    }

    private mirrorControllerState(): void {
        if (!this.controller) return;
        const cpm = this.controller.CpmResult;
        const wbsNodes = this.controller.WbsNodes;
        const resourceLoad = this.controller.ResourceLoad;
        if (this.controller.Scale) {
            this.Scale = this.controller.Scale;
        }

        const cpmById = new Map((cpm?.Tasks ?? []).map((t) => [t.ID, t]));
        const collapsedSet = new Set(this.controller.GetState().collapsedTaskIds ?? []);
        const wbsById = new Map(wbsNodes.map((n) => [n.ID, n]));
        const visibleWbs = wbsNodes.filter((node) => {
            let cur = node.ParentID;
            while (cur) {
                if (collapsedSet.has(cur)) return false;
                cur = wbsById.get(cur)?.ParentID ?? null;
            }
            return true;
        });
        this.VisibleRows = visibleWbs.map((node, index) => {
            const item = this.findItemById(node.ID) ?? {
                ID: node.ID,
                Name: node.Name,
                StartDate: node.StartDate,
                EndDate: node.EndDate,
            };
            const cpmTask = cpmById.get(node.ID);
            return {
                ID: node.ID,
                Item: item,
                Name: node.Name,
                ParentID: node.ParentID,
                Depth: node.Depth,
                RowIndex: index,
                VisibleChildIndex: index,
                SiblingCount: 1,
                HasChildren: node.IsSummary,
                IsExpanded: !collapsedSet.has(node.ID),
                IsSummary: node.IsSummary,
                IsMilestone: item.Type === 'milestone',
                StartDate: node.StartDate,
                EndDate: node.EndDate,
                BaselineStartDate: item.BaselineStartDate ?? null,
                BaselineEndDate: item.BaselineEndDate ?? null,
                DurationDays: ComputeGanttDisplayDurationDays(node.StartDate, node.EndDate),
                ProgressPct: node.ProgressPct,
                EffortHours: node.EffortHours,
                Assignee: node.Assignee,
                AssigneeAvatarUrl: item.AssigneeAvatarUrl ?? null,
                Status: item.Status ?? null,
                StatusTone: item.StatusTone ?? 'neutral',
                IsCritical: node.IsCritical,
                TotalFloat: cpmTask?.TotalFloat ?? 0,
                FreeFloat: cpmTask?.FreeFloat ?? 0,
                Variance: node.Variance,
                Color: item.Color ?? null,
                ReadOnly: this._readOnly || Boolean(item.ReadOnly),
                DependencySummary: '',
                BarX: 0,
                BarWidth: 0,
                BaselineX: null,
                BaselineWidth: null,
                DiamondX: null,
            };
        });

        this.Summary = {
            TotalTasks: wbsNodes.length,
            SummaryCount: wbsNodes.filter((n) => n.IsSummary).length,
            MilestoneCount: this._items.filter((i) => i.Type === 'milestone').length,
            CriticalTaskCount: cpm?.CriticalTaskIds.length ?? 0,
            LinkCount: this._links.length,
            OverAllocatedBucketCount: resourceLoad.filter((b) => b.IsOverAllocated).length,
            HasCycle: cpm?.HasCycle ?? false,
            CycleError: cpm?.HasCycle ? `Dependency cycle detected: ${cpm.CycleTaskIds.join(', ')}` : null,
            ProjectDurationWorkingDays: cpm?.ProjectDurationWorkingDays ?? 0,
            ResourceBuckets: [...resourceLoad],
        };
    }

    private wireControllerEvents(): void {
        if (!this.controller) return;

        this.controller.On('BeforeSelectionChange', (args) => {
            const nextId = args.NextKeys[0] ?? null;
            const prevId = args.PreviousKeys[0] ?? null;
            const nextItem = nextId ? this.findItemById(nextId) : null;
            const prevItem = prevId ? this.findItemById(prevId) : null;
            const before = new BeforeTaskSelectEventArgs(nextItem, prevItem, this.lastInputMethod);
            this.BeforeTaskSelect.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
                if (before.CancelReason) {
                    this.LiveAnnouncement = before.CancelReason;
                }
            }
        });

        this.controller.On('AfterSelectionChange', (args) => {
            const nextId = args.SelectedKeys[0] ?? null;
            const prevItem = this.SelectedTaskID ? this.findItemById(this.SelectedTaskID) : null;
            const nextItem = nextId ? this.findItemById(nextId) : null;
            this.SelectedTaskID = nextItem ? nextItem.ID : nextId;
            this.AfterTaskSelect.emit(new AfterTaskSelectEventArgs(nextItem, prevItem, this.lastInputMethod));
            if (nextItem) {
                this.ItemClicked.emit({ Item: nextItem });
            }
            this.cdr.markForCheck();
        });

        this.controller.On('AfterItemActivate', (args) => {
            const item = this.findItemById(args.ItemKey);
            if (item) {
                this.ItemDoubleClicked.emit({ Item: item });
            }
        });

        this.controller.On('BeforeTaskReschedule', (args) => {
            const item = this.findItemById(args.TaskId);
            if (!item) return;
            const { StartDate: prevStart, EndDate: prevEnd } = ResolveItemDates(item);
            const deltaDays = CalendarDayDelta(prevStart, args.NextStartDate);
            const nextEnd = AddDays(prevEnd, deltaDays);
            const before = new BeforeTaskRescheduleEventArgs(
                item,
                prevStart,
                prevEnd,
                args.NextStartDate,
                nextEnd,
                deltaDays,
                this.lastInputMethod,
            );
            this.BeforeTaskReschedule.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterTaskReschedule', (args) => {
            const existing = this.findItemById(args.TaskId);
            if (!existing) return;
            const { StartDate: prevStart, EndDate: prevEnd } = ResolveItemDates(existing);
            const deltaDays = CalendarDayDelta(prevStart, args.NextStartDate);
            const nextEnd = AddDays(prevEnd, deltaDays);
            const updated: GanttItemData = {
                ...existing,
                StartDate: args.NextStartDate,
                EndDate: existing.Type === 'milestone' ? args.NextStartDate : nextEnd,
            };
            this.syncingFromController = true;
            try {
                this._items = this._items.map((it) => (GanttIdsEqual(it.ID, args.TaskId) ? updated : it));
                this.itemById.set(updated.ID, updated);
                this.mirrorControllerState();
                this.AfterTaskReschedule.emit(
                    new AfterTaskRescheduleEventArgs(
                        updated,
                        prevStart,
                        prevEnd,
                        args.NextStartDate,
                        nextEnd,
                        deltaDays,
                        this.lastInputMethod,
                    ),
                );
                this.ItemChanged.emit({
                    Item: updated,
                    NewStartDate: args.NextStartDate,
                    NewEndDate: nextEnd,
                    NewDuration: ComputeGanttDisplayDurationDays(args.NextStartDate, nextEnd),
                });
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeTaskResize', (args) => {
            const item = this.findItemById(args.TaskId);
            if (!item) return;
            const { StartDate: prevStart, EndDate: prevEnd } = ResolveItemDates(item);
            const newDur = ComputeGanttDisplayDurationDays(prevStart, args.NextEndDate);
            const before = new BeforeTaskResizeEventArgs(
                item,
                'end',
                prevStart,
                prevEnd,
                prevStart,
                args.NextEndDate,
                newDur,
                this.lastInputMethod,
            );
            this.BeforeTaskResize.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterTaskResize', (args) => {
            const existing = this.findItemById(args.TaskId);
            if (!existing) return;
            const { StartDate: prevStart, EndDate: prevEnd } = ResolveItemDates(existing);
            const newDur = ComputeGanttDisplayDurationDays(prevStart, args.NextEndDate);
            const updated: GanttItemData = {
                ...existing,
                EndDate: args.NextEndDate,
                Duration: newDur,
            };
            this.syncingFromController = true;
            try {
                this._items = this._items.map((it) => (GanttIdsEqual(it.ID, args.TaskId) ? updated : it));
                this.itemById.set(updated.ID, updated);
                this.mirrorControllerState();
                this.AfterTaskResize.emit(
                    new AfterTaskResizeEventArgs(
                        updated,
                        'end',
                        prevStart,
                        prevEnd,
                        prevStart,
                        args.NextEndDate,
                        newDur,
                        this.lastInputMethod,
                    ),
                );
                this.ItemChanged.emit({
                    Item: updated,
                    NewStartDate: prevStart,
                    NewEndDate: args.NextEndDate,
                    NewDuration: newDur,
                });
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeTaskProgressChange', (args) => {
            const item = this.findItemById(args.TaskId);
            if (!item) return;
            const before = new BeforeProgressChangeEventArgs(
                item,
                args.PreviousProgressPct,
                args.NextProgressPct,
                this.lastInputMethod,
            );
            this.BeforeProgressChange.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterTaskProgressChange', (args) => {
            const existing = this.findItemById(args.TaskId);
            if (!existing) return;
            const prevPct = NormalizeGanttProgressPct(existing.Progress, existing.ProgressScale);
            const updated: GanttItemData = {
                ...existing,
                Progress: existing.ProgressScale === 'fraction' ? args.ProgressPct / 100 : args.ProgressPct,
            };
            this.syncingFromController = true;
            try {
                this._items = this._items.map((it) => (GanttIdsEqual(it.ID, args.TaskId) ? updated : it));
                this.itemById.set(updated.ID, updated);
                this.mirrorControllerState();
                this.AfterProgressChange.emit(
                    new AfterProgressChangeEventArgs(updated, prevPct, args.ProgressPct, this.lastInputMethod),
                );
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeLinkCreate', (args) => {
            const before = new BeforeLinkCreateEventArgs(
                args.PredecessorId,
                args.SuccessorId,
                args.LinkType,
                args.LagDays,
                this.lastInputMethod,
            );
            this.BeforeLinkCreate.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterLinkCreate', (args) => {
            const link: GanttLinkData = {
                ID: args.LinkId,
                SourceID: args.PredecessorId,
                TargetID: args.SuccessorId,
                Type: args.LinkType,
                LagDays: args.LagDays,
            };
            this.syncingFromController = true;
            try {
                this._links = [...this._links, link];
                this.linkById.set(link.ID, link);
                this.mirrorControllerState();
                this.AfterLinkCreate.emit(new AfterLinkCreateEventArgs(link, this.lastInputMethod));
                this.LinksChanged.emit([...this._links]);
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeLinkDelete', (args) => {
            const link = this.linkById.get(args.LinkId) ?? this._links.find((l) => GanttIdsEqual(l.ID, args.LinkId));
            if (!link) return;
            const before = new BeforeLinkDeleteEventArgs(link, this.lastInputMethod);
            this.BeforeLinkDelete.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterLinkDelete', (args) => {
            const link = this.linkById.get(args.LinkId) ?? this._links.find((l) => GanttIdsEqual(l.ID, args.LinkId));
            this.syncingFromController = true;
            try {
                this._links = this._links.filter((l) => !GanttIdsEqual(l.ID, args.LinkId));
                this.linkById.delete(args.LinkId);
                this.mirrorControllerState();
                if (link) {
                    this.AfterLinkDelete.emit(new AfterLinkDeleteEventArgs(link, this.lastInputMethod));
                }
                this.LinksChanged.emit([...this._links]);
            } finally {
                this.syncingFromController = false;
            }
            this.cdr.markForCheck();
        });

        this.controller.On('BeforeTaskToggle', (args) => {
            const item = this.findItemById(args.TaskId);
            if (!item) return;
            const before = new BeforeTaskToggleEventArgs(item, !args.Collapsing);
            this.BeforeTaskToggle.emit(before);
            if (before.Cancel) {
                args.Cancel = true;
                args.CancelReason = before.CancelReason;
            }
        });

        this.controller.On('AfterTaskToggle', (args) => {
            const item = this.findItemById(args.TaskId);
            this.mirrorControllerState();
            if (item) {
                this.AfterTaskToggle.emit(new AfterTaskToggleEventArgs(item, !args.Collapsed));
            }
            this.cdr.markForCheck();
        });
    }

    private attachHostListeners(hostEl: HTMLElement): void {
        const markPointer = (): void => {
            this.lastInputMethod = 'pointer';
        };
        const markKeyboard = (): void => {
            this.lastInputMethod = 'keyboard';
        };
        hostEl.addEventListener('pointerdown', markPointer, true);
        hostEl.addEventListener('click', markPointer, true);
        hostEl.addEventListener('keydown', markKeyboard, true);
        this.hostCleanups.push(
            () => hostEl.removeEventListener('pointerdown', markPointer, true),
            () => hostEl.removeEventListener('click', markPointer, true),
            () => hostEl.removeEventListener('keydown', markKeyboard, true),
        );
    }

    private findItemById(id: string): GanttItemData | null {
        const direct = this.itemById.get(id);
        if (direct) return direct;
        return this._items.find((it) => GanttIdsEqual(it.ID, id)) ?? null;
    }
}
