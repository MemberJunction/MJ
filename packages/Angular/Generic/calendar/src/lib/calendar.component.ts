import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  TemplateRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  AddDays,
  CALENDAR_WEEK_DAYS,
  CalendarDayDelta,
  CalendarPlacementEngine,
  DayKey,
  FormatIsoDateLocal,
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  StartOfDay,
  ToCalendarDate,
  type CalendarAgendaDayGroup,
  type CalendarField,
  type CalendarItem,
  type CalendarMode,
  type CalendarWeekSpanSegment,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import {
  AfterCalendarDateNavigateEventArgs,
  AfterCalendarEventMoveEventArgs,
  AfterCalendarEventResizeEventArgs,
  AfterCalendarEventSelectEventArgs,
  AfterCalendarModeChangeEventArgs,
  AfterCalendarQuickCreateEventArgs,
  BeforeCalendarDateNavigateEventArgs,
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarEventResizeEventArgs,
  BeforeCalendarEventSelectEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeCalendarQuickCreateEventArgs,
} from './calendar.events';
import {
  CALENDAR_MODE_OPTIONS,
  type CalendarComponentState,
  type CalendarEventTemplateContext,
  type CalendarLegendChip,
  type CalendarWeekRenderRow,
} from './calendar.types';

const DEFAULT_MAX_VISIBLE_LANES = 3; // Fits standard month row height before overflowing to "+N more"
const CALENDAR_COLOR_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-info)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-text-secondary)',
];

/**
 * Pure L1A standalone Angular calendar wrapping {@link CalendarPlacementEngine}
 * from `@memberjunction/display-core`. Zero MemberJunction core dependencies.
 *
 * Includes month/week/day/agenda modes, continuous multi-day span bars, overflow popover,
 * collapsible mini-month navigator, Color-By legend, DST-safe drag-to-reschedule, and
 * full WCAG 2.1 AA keyboard move/resize equivalents (`Alt+ArrowLeft/Right`, `Shift+ArrowLeft/Right`).
 */
@Component({
  standalone: true,
  selector: 'mj-calendar',
  imports: [NgTemplateOutlet],
  templateUrl: './calendar.component.html',
  styleUrls: ['./calendar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class MJCalendarComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

  private records: DisplayRecord[] = [];
  private schema: IDatasetSchema | null = null;
  private startFieldName = '';
  private endFieldName = '';
  private titleFieldName = '';
  private colorByField = '';
  private rowKeyField = 'ID';
  private mode: CalendarMode = 'month';
  private anchorDate: Date = StartOfDay(new Date());
  private miniMonthAnchor: Date = StartOfDay(new Date());
  private maxVisibleLanes = DEFAULT_MAX_VISIBLE_LANES;
  private selectedEventKey: string | null = null;
  private focusedDayKey: number | null = null;
  private draggingEventKey: string | null = null;
  private isDraggingClassActive = false;
  private dragClassTimer: ReturnType<typeof setTimeout> | null = null;
  private colorMap = new Map<string, string>();
  private itemKeyMap = new WeakMap<CalendarItem, string>();

  public readonly WeekDayLabels = CALENDAR_WEEK_DAYS;
  public readonly ModeOptions = CALENDAR_MODE_OPTIONS;

  public StartFieldMeta: CalendarField | null = null;
  public EndFieldMeta: CalendarField | null = null;
  public Items: CalendarItem[] = [];
  public MonthWeekRows: CalendarWeekRenderRow[] = [];
  public VisibleDays: Date[] = [];
  public MiniMonthWeeks: Date[][] = [];
  public AgendaGroups: CalendarAgendaDayGroup[] = [];
  public ColorLegendChips: CalendarLegendChip[] = [];
  public DragOverDayKey: number | null = null;
  public OverflowDay: Date | null = null;
  public OverflowItems: CalendarItem[] = [];
  public LiveAnnouncement = '';

  // ── Inputs (strict PascalCase) ─────────────────────────────────────────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.rebuild();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.rebuild();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set StartField(value: string) {
    this.startFieldName = value ?? '';
    this.rebuild();
  }
  public get StartField(): string {
    return this.startFieldName;
  }

  @Input()
  public set EndField(value: string) {
    this.endFieldName = value ?? '';
    this.rebuild();
  }
  public get EndField(): string {
    return this.endFieldName;
  }

  @Input()
  public set TitleField(value: string) {
    this.titleFieldName = value ?? '';
    this.cdr.markForCheck();
  }
  public get TitleField(): string {
    return this.titleFieldName;
  }

  @Input()
  public set ColorByField(value: string) {
    this.colorByField = value ?? '';
    this.rebuild();
  }
  public get ColorByField(): string {
    return this.colorByField;
  }

  @Input()
  public set RowKeyField(value: string) {
    this.rowKeyField = value || 'ID';
    this.rebuild();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  @Input()
  public set Mode(value: CalendarMode) {
    if (value === this.mode) return;
    this.mode = value;
    this.rebuildView();
  }
  public get Mode(): CalendarMode {
    return this.mode;
  }

  @Input()
  public set AnchorDate(value: Date | string | null | undefined) {
    if (!value) return;
    const parsed = value instanceof Date ? value : ToCalendarDate(value, true);
    if (!parsed || Number.isNaN(parsed.getTime())) return;
    this.anchorDate = StartOfDay(parsed);
    this.miniMonthAnchor = new Date(this.anchorDate.getFullYear(), this.anchorDate.getMonth(), 1);
    this.rebuildView();
  }
  public get AnchorDate(): Date {
    return this.anchorDate;
  }

  @Input()
  public set MaxVisibleLanes(value: number) {
    this.maxVisibleLanes = value > 0 ? value : DEFAULT_MAX_VISIBLE_LANES;
    this.rebuildView();
  }
  public get MaxVisibleLanes(): number {
    return this.maxVisibleLanes;
  }

  @Input() public ShowMiniMonth = false;
  @Input() public ShowColorLegend = true;
  @Input() public AllowDragReschedule = true;
  @Input() public AllowResize = true;
  @Input() public EnableQuickCreate = false;
  @Input() public ReadOnly = false;
  @Input() public Loading = false;
  @Input() public AriaLabel = 'Calendar';
  @Input() public EmptyMessage = 'No dated records to display.';
  @Input() public EventTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  @Input() public AgendaItemTemplate: TemplateRef<CalendarEventTemplateContext> | null = null;
  @Input() public ToolbarTemplate: TemplateRef<unknown> | null = null;
  @Input() public EmptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeDateNavigate = new EventEmitter<BeforeCalendarDateNavigateEventArgs>();
  @Output() public readonly AfterDateNavigate = new EventEmitter<AfterCalendarDateNavigateEventArgs>();
  @Output() public readonly BeforeModeChange = new EventEmitter<BeforeCalendarModeChangeEventArgs>();
  @Output() public readonly AfterModeChange = new EventEmitter<AfterCalendarModeChangeEventArgs>();
  @Output() public readonly BeforeEventSelect = new EventEmitter<BeforeCalendarEventSelectEventArgs>();
  @Output() public readonly AfterEventSelect = new EventEmitter<AfterCalendarEventSelectEventArgs>();
  @Output() public readonly BeforeEventMove = new EventEmitter<BeforeCalendarEventMoveEventArgs>();
  @Output() public readonly AfterEventMove = new EventEmitter<AfterCalendarEventMoveEventArgs>();
  @Output() public readonly BeforeEventResize = new EventEmitter<BeforeCalendarEventResizeEventArgs>();
  @Output() public readonly AfterEventResize = new EventEmitter<AfterCalendarEventResizeEventArgs>();
  @Output() public readonly BeforeQuickCreate = new EventEmitter<BeforeCalendarQuickCreateEventArgs>();
  @Output() public readonly AfterQuickCreate = new EventEmitter<AfterCalendarQuickCreateEventArgs>();
  @Output() public readonly AnchorDateChange = new EventEmitter<Date>();
  @Output() public readonly ModeChange = new EventEmitter<CalendarMode>();

  public get HasDateFields(): boolean {
    return this.StartFieldMeta !== null;
  }

  public get SelectedEventKey(): string | null {
    return this.selectedEventKey;
  }

  public get CanMutateEvents(): boolean {
    return !this.ReadOnly && this.StartFieldMeta !== null;
  }

  public get IsDragging(): boolean {
    return this.isDraggingClassActive;
  }

  public get Title(): string {
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      ...(this.mode === 'day' ? { day: 'numeric' } : {}),
    }).format(this.anchorDate);
  }

  public get MiniMonthTitle(): string {
    return new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).format(this.miniMonthAnchor);
  }

  public ngOnInit(): void {
    this.rebuild();
  }

  public ngOnDestroy(): void {
    this.clearDragState();
  }

  // ── Imperative Public API ──────────────────────────────────────────────────

  public Previous(): boolean {
    return this.navigateTo(CalendarPlacementEngine.ShiftAnchor(this.mode, this.anchorDate, -1));
  }

  public Next(): boolean {
    return this.navigateTo(CalendarPlacementEngine.ShiftAnchor(this.mode, this.anchorDate, 1));
  }

  public Today(): boolean {
    return this.navigateTo(StartOfDay(new Date()));
  }

  public JumpToDate(date: Date): boolean {
    return this.navigateTo(StartOfDay(date));
  }

  public ShiftMiniMonth(step: -1 | 1): void {
    this.miniMonthAnchor = new Date(this.miniMonthAnchor.getFullYear(), this.miniMonthAnchor.getMonth() + step, 1);
    this.MiniMonthWeeks = CalendarPlacementEngine.GetMonthWeeks(this.miniMonthAnchor);
    this.cdr.markForCheck();
  }

  public SetMode(nextMode: CalendarMode): boolean {
    if (nextMode === this.mode) return false;
    const beforeArgs = new BeforeCalendarModeChangeEventArgs(this, this.mode, nextMode);
    this.BeforeModeChange.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.mode = nextMode;
    this.rebuildView();
    this.ModeChange.emit(nextMode);
    this.AfterModeChange.emit(new AfterCalendarModeChangeEventArgs(this, nextMode));
    this.announce(`Calendar mode changed to ${nextMode}`);
    return true;
  }

  public SelectEvent(eventKey: string): boolean {
    const item = this.findItemByKey(eventKey);
    if (!item) return false;
    const beforeArgs = new BeforeCalendarEventSelectEventArgs(this, eventKey, item);
    this.BeforeEventSelect.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.selectedEventKey = eventKey;
    this.AfterEventSelect.emit(new AfterCalendarEventSelectEventArgs(this, eventKey, item));
    this.announce(`Selected ${this.GetEventTitle(item)}`);
    this.cdr.markForCheck();
    return true;
  }

  public ClearSelection(): void {
    this.selectedEventKey = null;
    this.cdr.markForCheck();
  }

  /** Moves an event by `deltaDays` (DST-safe), honoring synchronous `BeforeEventMove` cancellation. */
  public MoveEventByDays(eventKey: string, deltaDays: number): boolean {
    if (!this.CanMutateEvents || !this.AllowDragReschedule || deltaDays === 0) return false;
    const item = this.findItemByKey(eventKey);
    if (!item || !this.StartFieldMeta) return false;
    const targetDay = AddDays(item.FirstDay, deltaDays);
    return this.moveItemToDay(eventKey, item, targetDay);
  }

  /** Resizes an event's end date by `deltaEndDays`, honoring synchronous `BeforeEventResize` cancellation. */
  public ResizeEventByDays(eventKey: string, deltaEndDays: number): boolean {
    if (!this.CanMutateEvents || !this.AllowResize || !this.EndFieldMeta || deltaEndDays === 0) return false;
    const item = this.findItemByKey(eventKey);
    if (!item) return false;
    const currentEnd = ToCalendarDate(item.Record[this.EndFieldMeta.Name], this.EndFieldMeta.DateOnly) ?? item.LastDay;
    const candidateEnd = ShiftDatePreservingTime(currentEnd, deltaEndDays, this.EndFieldMeta.DateOnly);
    const nextEnd = StartOfDay(candidateEnd) < item.FirstDay ? item.Start : candidateEnd;
    const patch: Record<string, string> = {
      [this.EndFieldMeta.Name]: FormatRescheduledDateValue(nextEnd, this.EndFieldMeta.DateOnly),
    };
    const beforeArgs = new BeforeCalendarEventResizeEventArgs(this, eventKey, item, deltaEndDays, nextEnd, patch);
    this.BeforeEventResize.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Resize canceled for ${this.GetEventTitle(item)}`);
      return false;
    }
    item.Record[this.EndFieldMeta.Name] = patch[this.EndFieldMeta.Name]!;
    this.rebuild();
    this.AfterEventResize.emit(new AfterCalendarEventResizeEventArgs(this, eventKey, item, deltaEndDays, nextEnd, patch));
    this.announce(`Resized ${this.GetEventTitle(item)} end date to ${FormatIsoDateLocal(nextEnd)}`);
    return true;
  }

  public Refresh(): void {
    this.rebuild();
  }

  public GetState(): CalendarComponentState {
    return {
      Mode: this.mode,
      AnchorDateIso: FormatIsoDateLocal(this.anchorDate),
      ShowMiniMonth: this.ShowMiniMonth,
      SelectedEventKey: this.selectedEventKey,
    };
  }

  public ApplyState(state: CalendarComponentState): void {
    this.mode = state.Mode ?? 'month';
    this.ShowMiniMonth = Boolean(state.ShowMiniMonth);
    this.selectedEventKey = state.SelectedEventKey ?? null;
    if (state.AnchorDateIso) {
      this.AnchorDate = state.AnchorDateIso;
    } else {
      this.rebuildView();
    }
  }

  // ── Interaction & Accessibility Handlers ───────────────────────────────────

  public OnEventKeyDown(event: KeyboardEvent, item: CalendarItem): void {
    const key = this.GetEventKey(item);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      this.SelectEvent(key);
      return;
    }
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopPropagation();
      if (this.MoveEventByDays(key, event.key === 'ArrowLeft' ? -1 : 1)) {
        this.restoreEventFocus(key);
      }
      return;
    }
    if (event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopPropagation();
      if (this.ResizeEventByDays(key, event.key === 'ArrowLeft' ? -1 : 1)) {
        this.restoreEventFocus(key);
      }
      return;
    }
    if (event.key === 'Escape') {
      this.CloseOverflow();
    }
  }

  /** Handles roving tabindex arrow-key navigation across calendar gridcells. */
  public OnGridCellKeyDown(event: KeyboardEvent, day: Date): void {
    const target = event.target as HTMLElement | null;
    if (target && target !== event.currentTarget) return;

    let nextDay: Date | null = null;
    if (event.key === 'ArrowLeft') {
      nextDay = AddDays(day, -1);
    } else if (event.key === 'ArrowRight') {
      nextDay = AddDays(day, 1);
    } else if (event.key === 'ArrowUp' && this.mode === 'month') {
      nextDay = AddDays(day, -7);
    } else if (event.key === 'ArrowDown' && this.mode === 'month') {
      nextDay = AddDays(day, 7);
    } else if (event.key === 'Home') {
      nextDay = this.mode === 'month' ? AddDays(day, -day.getDay()) : (this.VisibleDays[0] ?? day);
    } else if (event.key === 'End') {
      nextDay =
        this.mode === 'month'
          ? AddDays(day, 6 - day.getDay())
          : (this.VisibleDays[this.VisibleDays.length - 1] ?? day);
    }
    if (!nextDay) return;

    event.preventDefault();
    this.focusGridCell(nextDay);
  }

  /** Updates the active roving-tabindex gridcell when a user focuses or clicks a day cell. */
  public OnGridCellFocus(day: Date): void {
    this.focusedDayKey = DayKey(day);
  }

  public OnEventDragStart(event: DragEvent, item: CalendarItem): void {
    if (!this.CanMutateEvents || !this.AllowDragReschedule) return;
    this.clearDragState();
    const key = this.GetEventKey(item);
    this.draggingEventKey = key;
    event.dataTransfer?.setData('text/plain', key);
    this.dragClassTimer = setTimeout(() => {
      this.dragClassTimer = null;
      if (this.draggingEventKey === key) {
        this.isDraggingClassActive = true;
        this.cdr.markForCheck();
      }
    }, 0);
  }

  public OnEventDragEnd(): void {
    this.clearDragState();
    this.cdr.markForCheck();
  }

  public OnDayDragOver(event: DragEvent, day: Date): void {
    if (!this.draggingEventKey) return;
    event.preventDefault();
    const nextKey = DayKey(day);
    if (this.DragOverDayKey !== nextKey) {
      this.DragOverDayKey = nextKey;
      this.cdr.markForCheck();
    }
  }

  public OnDayDragLeave(day: Date): void {
    if (this.DragOverDayKey === DayKey(day)) {
      this.DragOverDayKey = null;
      this.cdr.markForCheck();
    }
  }

  public OnDayDrop(event: DragEvent, day: Date): void {
    event.preventDefault();
    const key = this.draggingEventKey ?? event.dataTransfer?.getData('text/plain') ?? '';
    this.clearDragState();
    this.cdr.markForCheck();
    if (!key) return;
    const item = this.findItemByKey(key);
    if (item) {
      this.moveItemToDay(key, item, day);
    }
  }

  public OnQuickCreateClick(event: MouseEvent, day: Date): void {
    event.stopPropagation();
    if (!this.EnableQuickCreate || this.ReadOnly) return;
    const iso = FormatIsoDateLocal(day);
    const beforeArgs = new BeforeCalendarQuickCreateEventArgs(this, day, iso);
    this.BeforeQuickCreate.emit(beforeArgs);
    if (beforeArgs.Cancel) return;
    this.AfterQuickCreate.emit(new AfterCalendarQuickCreateEventArgs(this, day, iso));
    this.announce(`Create requested for ${iso}`);
  }

  public OpenOverflow(day: Date, items: CalendarItem[], event?: MouseEvent): void {
    event?.stopPropagation();
    this.OverflowDay = day;
    this.OverflowItems = [...items];
    this.cdr.markForCheck();
  }

  public CloseOverflow(): void {
    if (!this.OverflowDay) return;
    this.OverflowDay = null;
    this.OverflowItems = [];
    this.cdr.markForCheck();
  }

  // ── Template Helpers ───────────────────────────────────────────────────────

  public GetDayKey(day: Date): number {
    return DayKey(day);
  }

  public FormatDayIso(day: Date): string {
    return FormatIsoDateLocal(day);
  }

  public FormatAgendaDayHeading(day: Date): string {
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(day);
  }

  public IsToday(day: Date): boolean {
    return DayKey(day) === DayKey(StartOfDay(new Date()));
  }

  public IsSameDay(a: Date, b: Date): boolean {
    return DayKey(a) === DayKey(b);
  }

  public GetEventKey(item: CalendarItem): string {
    return this.itemKeyMap.get(item) ?? String(item.Record[this.rowKeyField] ?? '');
  }

  public GetEventTitle(item: CalendarItem): string {
    const field = this.titleFieldName || this.schema?.TitleField || 'Name';
    const raw = item.Record[field] ?? item.Record['Title'] ?? item.Record['Name'];
    return raw !== null && raw !== undefined && String(raw).trim().length > 0 ? String(raw) : '(Untitled)';
  }

  public GetEventColor(item: CalendarItem): string {
    if (!this.colorByField) return CALENDAR_COLOR_PALETTE[0]!;
    const raw = item.Record[this.colorByField];
    const key = raw !== null && raw !== undefined && String(raw).trim().length > 0 ? String(raw).trim() : '(Blank)';
    return this.colorMap.get(key) ?? CALENDAR_COLOR_PALETTE[0]!;
  }

  public GetEventAriaLabel(item: CalendarItem): string {
    const range = IsSameCalendarDay(item.FirstDay, item.LastDay)
      ? FormatIsoDateLocal(item.FirstDay)
      : `${FormatIsoDateLocal(item.FirstDay)} to ${FormatIsoDateLocal(item.LastDay)}`;
    const hints = this.CanMutateEvents && this.AllowDragReschedule ? '. Alt+Arrows to move' : '';
    const resizeHint = this.CanMutateEvents && this.AllowResize && this.EndFieldMeta ? ', Shift+Arrows to resize' : '';
    return `${this.GetEventTitle(item)}, ${range}${hints}${resizeHint}`;
  }

  public GetOverflowForDay(row: CalendarWeekRenderRow, day: Date): CalendarItem[] {
    return row.Layout.OverflowByDay.get(DayKey(day)) ?? [];
  }

  public GetItemsForDay(day: Date): CalendarItem[] {
    const d = StartOfDay(day);
    return this.Items.filter((it) => it.FirstDay <= d && it.LastDay >= d);
  }

  public GetSegmentsStartingOnDay(row: CalendarWeekRenderRow, colIndex: number): CalendarWeekSpanSegment[] {
    return row.Layout.VisibleSegments.filter((seg) => seg.StartCol === colIndex);
  }

  public GetCellTabIndex(day: Date): number {
    return DayKey(day) === this.getEffectiveFocusedDayKey() ? 0 : -1;
  }

  public GetDayCellAriaLabel(day: Date, eventCount: number): string {
    const formatted = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(day);
    return eventCount === 0
      ? formatted
      : `${formatted}, ${eventCount} event${eventCount === 1 ? '' : 's'}`;
  }

  public GetDayColumnHeaderLabel(day: Date): string {
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(day);
  }

  public GetSegmentGridColumn(seg: CalendarWeekSpanSegment): string {
    return `${seg.StartCol + 1} / span ${seg.SpanCols}`;
  }

  public ToggleMiniMonth(): void {
    this.ShowMiniMonth = !this.ShowMiniMonth;
    this.cdr.markForCheck();
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private rebuild(): void {
    this.resolveDateFields();
    this.Items = CalendarPlacementEngine.BuildItems(this.records, this.StartFieldMeta, this.EndFieldMeta);
    this.itemKeyMap = new WeakMap<CalendarItem, string>();
    this.Items.forEach((item, idx) => {
      const raw = item.Record[this.rowKeyField];
      const key = raw !== null && raw !== undefined && String(raw).length > 0 ? String(raw) : `event-${idx}`;
      this.itemKeyMap.set(item, key);
    });
    this.buildColorLegend();
    this.rebuildView();
  }

  private resolveDateFields(): void {
    if (this.startFieldName) {
      const schemaStart = this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.startFieldName.toLowerCase());
      const schemaEnd = this.endFieldName
        ? this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.endFieldName.toLowerCase())
        : undefined;
      this.StartFieldMeta = {
        Name: schemaStart?.Name ?? this.startFieldName,
        DateOnly: Boolean(schemaStart?.IsDateOnly || schemaStart?.DataType === 'date'),
      };
      this.EndFieldMeta =
        this.endFieldName && this.endFieldName.toLowerCase() !== this.startFieldName.toLowerCase()
          ? {
              Name: schemaEnd?.Name ?? this.endFieldName,
              DateOnly: Boolean(schemaEnd?.IsDateOnly || schemaEnd?.DataType === 'date'),
            }
          : null;
      return;
    }
    const resolved = CalendarPlacementEngine.ResolveFields(this.schema, undefined, this.endFieldName || undefined);
    this.StartFieldMeta = resolved.Start;
    this.EndFieldMeta = resolved.End;
  }

  private rebuildView(): void {
    this.MiniMonthWeeks = CalendarPlacementEngine.GetMonthWeeks(this.miniMonthAnchor);
    this.VisibleDays = CalendarPlacementEngine.GetVisibleDays(this.mode, this.anchorDate);
    if (this.mode === 'month') {
      this.MonthWeekRows = CalendarPlacementEngine.GetMonthWeeks(this.anchorDate).map((days) => ({
        Days: days,
        Layout: CalendarPlacementEngine.PackWeekSpanLanes(this.Items, days, this.maxVisibleLanes),
      }));
    } else {
      this.MonthWeekRows = [];
    }
    this.AgendaGroups =
      this.mode === 'agenda'
        ? CalendarPlacementEngine.GroupItemsForAgenda(this.Items, this.VisibleDays)
        : [];
    this.cdr.markForCheck();
  }

  private buildColorLegend(): void {
    this.colorMap.clear();
    if (!this.colorByField) {
      this.ColorLegendChips = [];
      return;
    }
    const counts = new Map<string, number>();
    for (const item of this.Items) {
      const raw = item.Record[this.colorByField];
      const key = raw !== null && raw !== undefined && String(raw).trim().length > 0 ? String(raw).trim() : '(Blank)';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    this.ColorLegendChips = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, count], idx) => {
        const token = CALENDAR_COLOR_PALETTE[idx % CALENDAR_COLOR_PALETTE.length]!;
        this.colorMap.set(value, token);
        return { Value: value, ColorToken: token, Count: count };
      });
  }

  private navigateTo(target: Date): boolean {
    const beforeArgs = new BeforeCalendarDateNavigateEventArgs(this, this.anchorDate, target);
    this.BeforeDateNavigate.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.anchorDate = target;
    this.miniMonthAnchor = new Date(target.getFullYear(), target.getMonth(), 1);
    this.rebuildView();
    this.AnchorDateChange.emit(new Date(this.anchorDate.getTime()));
    this.AfterDateNavigate.emit(new AfterCalendarDateNavigateEventArgs(this, this.anchorDate));
    this.announce(`Navigated to ${this.Title}`);
    return true;
  }

  private moveItemToDay(eventKey: string, item: CalendarItem, targetDay: Date): boolean {
    if (!this.StartFieldMeta) return false;
    const deltaDays = CalendarDayDelta(item.FirstDay, StartOfDay(targetDay));
    if (deltaDays === 0) return false;
    const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(item, targetDay, this.StartFieldMeta, this.EndFieldMeta);
    const beforeArgs = new BeforeCalendarEventMoveEventArgs(this, eventKey, item, targetDay, deltaDays, patch);
    this.BeforeEventMove.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Move canceled for ${this.GetEventTitle(item)}`);
      return false;
    }
    for (const [field, nextVal] of Object.entries(patch)) {
      item.Record[field] = nextVal;
    }
    this.rebuild();
    this.AfterEventMove.emit(new AfterCalendarEventMoveEventArgs(this, eventKey, item, targetDay, deltaDays, patch));
    this.announce(`Moved ${this.GetEventTitle(item)} to ${FormatIsoDateLocal(targetDay)}`);
    return true;
  }

  private findItemByKey(eventKey: string): CalendarItem | null {
    return this.Items.find((item) => this.GetEventKey(item) === eventKey) ?? null;
  }

  private restoreEventFocus(eventKey: string): void {
    this.cdr.detectChanges();
    const escaped = EscapeAttrValue(eventKey);
    const target = this.hostRef.nativeElement.querySelector(
      `.mj-cal-main button[data-event-key="${escaped}"]`,
    ) as HTMLElement | null;
    target?.focus();
  }

  private focusGridCell(targetDay: Date): void {
    const normalized = StartOfDay(targetDay);
    this.focusedDayKey = DayKey(normalized);
    this.cdr.detectChanges();
    const iso = FormatIsoDateLocal(normalized);
    const cell = this.hostRef.nativeElement.querySelector(
      `.mj-cal-main [role="gridcell"][data-date="${iso}"]`,
    ) as HTMLElement | null;
    if (cell) {
      cell.focus();
      return;
    }
    if (this.mode === 'month' || this.mode === 'week' || this.mode === 'day') {
      this.navigateTo(normalized);
      this.cdr.detectChanges();
      const shiftedCell = this.hostRef.nativeElement.querySelector(
        `.mj-cal-main [role="gridcell"][data-date="${iso}"]`,
      ) as HTMLElement | null;
      shiftedCell?.focus();
    }
  }

  private getEffectiveFocusedDayKey(): number | null {
    const visibleDays =
      this.mode === 'month'
        ? this.MonthWeekRows.flatMap((row) => row.Days)
        : this.VisibleDays;
    if (visibleDays.length === 0) return null;
    const keys = new Set(visibleDays.map((d) => DayKey(d)));
    if (this.focusedDayKey !== null && keys.has(this.focusedDayKey)) {
      return this.focusedDayKey;
    }
    const anchorKey = DayKey(this.anchorDate);
    return keys.has(anchorKey) ? anchorKey : DayKey(visibleDays[0]!);
  }

  private clearDragState(): void {
    if (this.dragClassTimer !== null) {
      clearTimeout(this.dragClassTimer);
      this.dragClassTimer = null;
    }
    this.draggingEventKey = null;
    this.isDraggingClassActive = false;
    this.DragOverDayKey = null;
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    this.cdr.markForCheck();
  }
}

function EscapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function IsSameCalendarDay(a: Date, b: Date): boolean {
  return DayKey(a) === DayKey(b);
}
