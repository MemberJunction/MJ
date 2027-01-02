/**
 * Pure L1 Vanilla DOM Split-Pane Virtualized Gantt Controller (`MJGanttController`).
 *
 * **100% MJ-owned pure SVG/DOM engine — ZERO third-party Gantt libraries.**
 * Consumes L0 `GanttCpmEngine`, `GanttWbsEngine`, and `gantt-calendar.engine.ts`:
 * - Top production toolbar: Zoom segmented control (Day|Week|Month|Quarter|Year|Fit),
 *   Critical Path, Baselines, Links, Auto-Schedule, Resource Load toggles, Expand/Collapse All, Today
 * - Synchronized Left WBS Tree Table (resizable splitter, hierarchical indentation,
 *   expand/collapse chevrons, start/end dates, duration, `%` progress badge, critical dot, assignee, variance)
 * - Right SVG/HTML Timeline Grid (two-tier anti-collision sticky header, weekend/holiday shading,
 *   Today vertical line + pill badge, rounded task bars with progress fill & inline labels,
 *   summary bracket bars with end caps, milestone diamonds, baseline ghost bars,
 *   FS/SS/FF/SF Bezier & wrap-around dependency arrows with crisp arrowheads)
 * - Direct manipulation: pointer drag-to-reschedule, start/end edge drag-to-resize,
 *   progress drag handle, drag-to-link with live preview, hover tooltip with float/slack,
 *   optional synchronized Resource Load histogram drawer
 * - DOM Slot Hooks (`GanttSlotHooks`: `RenderTaskBar`, `RenderTaskRow`, `RenderTooltip`)
 *   enabling zero-duplication containment in Angular (L1A) and React (L1R)
 * - Virtualized viewport windowing (`RowHeightPx`, `ScrollTopPx`, `ViewportHeightPx`, `OverscanRows`)
 * - Full WCAG 2.1 AA keyboard equivalents & screen-reader fallback table
 */

import {
  AddWorkingDays,
  CountWorkingDays,
  DEFAULT_WORKING_DAYS,
  IsWorkingDay,
  NextWorkingDay,
  ParseGanttDate,
  type GanttWorkingCalendar,
} from '../engines/gantt-calendar.engine.js';
import {
  GanttCpmEngine,
  type GanttCpmScheduleResult,
  type GanttCpmTaskInput,
  type GanttCpmTaskResult,
  type GanttDependencyLink,
  type GanttDependencyType,
} from '../engines/gantt-cpm.engine.js';
import {
  GanttWbsEngine,
  type GanttResourceLoadBucket,
  type GanttViewportScale,
  type GanttWbsNode,
  type GanttWbsTaskInput,
} from '../engines/gantt-wbs.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ExportColumnSpec, TabularExportSnapshot } from '../utils/export-workbook.util.js';
import type { GanttViewConfigSpec, GanttZoomLevel } from '../types/display-config.js';
import { AddDays, CalendarDayDelta, FormatIsoDateLocal, StartOfDay } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  ApplySrOnlyStyles,
  BuildAccessibleDataTable,
  CreateHtmlElement,
  NextA11yId,
  OpenAccessibleModalDialog,
  CreateSvgElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterLinkCreateEventArgs,
  AfterLinkDeleteEventArgs,
  AfterTaskProgressChangeEventArgs,
  AfterTaskRescheduleEventArgs,
  AfterTaskResizeEventArgs,
  AfterTaskToggleEventArgs,
  BeforeLinkCreateEventArgs,
  BeforeLinkDeleteEventArgs,
  BeforeTaskProgressChangeEventArgs,
  BeforeTaskRescheduleEventArgs,
  BeforeTaskResizeEventArgs,
  BeforeTaskToggleEventArgs,
  type BaseDisplayEventMap,
  type DisplayExportFormat,
} from './dom-events.js';

/** Optional Gantt DOM/SVG mount slots enabling Angular/React hosts to customize rendering. */
export interface GanttSlotHooks extends DisplaySlotHooks {
  RenderTaskBar?: (container: SVGGElement, node: GanttWbsNode, record: DisplayRecord | null) => void;
  RenderTaskRow?: (container: HTMLTableRowElement, node: GanttWbsNode, record: DisplayRecord | null) => void;
  RenderTooltip?: (container: HTMLElement, record: DisplayRecord, node?: GanttWbsNode) => void;
}

/** Persisted Gantt controller state. */
export interface GanttControllerState extends BaseDisplayControllerState<GanttViewConfigSpec> {
  zoomLevel: GanttZoomLevel; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsedTaskIds: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  splitPaneWidthPx: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Gantt controller event map. */
export interface GanttEventMap extends BaseDisplayEventMap<GanttControllerState> {
  BeforeTaskReschedule: BeforeTaskRescheduleEventArgs;
  AfterTaskReschedule: AfterTaskRescheduleEventArgs;
  BeforeTaskResize: BeforeTaskResizeEventArgs;
  AfterTaskResize: AfterTaskResizeEventArgs;
  BeforeLinkCreate: BeforeLinkCreateEventArgs;
  AfterLinkCreate: AfterLinkCreateEventArgs;
  BeforeLinkDelete: BeforeLinkDeleteEventArgs;
  AfterLinkDelete: AfterLinkDeleteEventArgs;
  BeforeTaskProgressChange: BeforeTaskProgressChangeEventArgs;
  AfterTaskProgressChange: AfterTaskProgressChangeEventArgs;
  BeforeTaskToggle: BeforeTaskToggleEventArgs;
  AfterTaskToggle: AfterTaskToggleEventArgs;
}

/** Constructor options for {@link MJGanttController}. */
export interface MJGanttControllerOptions extends BaseDisplayControllerOptions<GanttViewConfigSpec> {
  Links?: readonly GanttDependencyLink[];
  RowHeightPx?: number;
  ViewportHeightPx?: number;
  OverscanRows?: number;
  Today?: Date;
  ShowToolbar?: boolean;
  DailyCapacityHours?: number;
  Slots?: Partial<GanttSlotHooks>;
}

/** Computed snapshot of virtualized rows rendered inside the Gantt canvas. */
export interface GanttVisibleWindow {
  StartIndex: number;
  EndIndex: number;
  TotalRows: number;
}

/** Single tick cell in the two-tier timeline scale header. */
export interface GanttScaleTick {
  Key: string;
  Label: string;
  DisplayLabel: string;
  X: number;
  Width: number;
  IsCurrent?: boolean;
}

/** Two-tier scale header rendered above the SVG Gantt canvas. */
export interface GanttScaleHeader {
  TopTicks: GanttScaleTick[];
  BottomTicks: GanttScaleTick[];
}

/** Shaded vertical weekend or holiday band inside the timeline canvas. */
export interface GanttNonWorkingBand {
  Key: string;
  DateIso: string;
  X: number;
  Width: number;
  Kind: 'weekend' | 'holiday';
}

/** Daily aggregated bar in the synchronized Resource Load histogram strip. */
export interface GanttResourceHistogramBar {
  Key: string;
  DateIso: string;
  X: number;
  Y: number;
  Width: number;
  Height: number;
  IsOverAllocated: boolean;
  Title: string;
}

const GANTT_ZOOM_ORDER: readonly GanttZoomLevel[] = ['hour', 'day', 'week', 'month', 'quarter', 'year'];
const TOOLBAR_ZOOM_LEVELS: readonly GanttZoomLevel[] = ['day', 'week', 'month', 'quarter', 'year', 'fit_all'];
const ZOOM_PERCENT_LABELS: Readonly<Record<GanttZoomLevel, string>> = {
  hour: '150%',
  day: '125%',
  week: '100%',
  month: '75%',
  quarter: '50%',
  year: '33%',
  fit_all: 'Fit',
};
const ZOOM_BUTTON_LABELS: Readonly<Record<GanttZoomLevel, string>> = {
  hour: 'Hour',
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
  fit_all: 'Fit',
};
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const WEEKDAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;

const DEFAULT_ROW_HEIGHT_PX = 36; // Balanced row height for task bar + baseline ghost + label
const DEFAULT_VIEWPORT_HEIGHT_PX = 480; // Default virtualized viewport pane height
const DEFAULT_OVERSCAN_ROWS = 4; // Buffered rows rendered above/below visible scroll window
const DEFAULT_SPLIT_WIDTH_PX = 320; // Default left WBS table width preserving persisted state contract
const MIN_SPLIT_WIDTH_PX = 120; // Minimum usable left WBS pane width
const MAX_SPLIT_WIDTH_PX = 1200; // Maximum left WBS pane width
const SPLITTER_WIDTH_PX = 6; // Interactive drag handle width between WBS and timeline panes
const SPLITTER_KEY_STEP_PX = 24; // Keyboard ArrowLeft/ArrowRight splitter resize increment
const DEFAULT_TIMELINE_VIEWPORT_WIDTH_PX = 800; // Fallback viewport width in non-layout environments (e.g. jsdom)
const DEFAULT_DAILY_CAPACITY_HOURS = 8; // Standard 8-hour daily capacity threshold for resource histogram
const HEADER_HEIGHT_PX = 52; // Combined two-tier timeline header height (24px top + 28px bottom)
const BAR_HEIGHT_PX = 20; // Primary task bar height within row
const BAR_CORNER_RADIUS_PX = 5; // Smooth rounded corner radius for task bars
const BASELINE_BAR_HEIGHT_PX = 5; // Compact baseline ghost bar height
const SUMMARY_BRACKET_HEIGHT_PX = 12; // Total height of summary bracket with downward end caps
const SUMMARY_BRACKET_BAR_PX = 6; // Top horizontal bar thickness of summary bracket
const SUMMARY_BRACKET_CAP_PX = 5; // Horizontal width of summary bracket end cap bevel
const MIN_SUMMARY_WIDTH_PX = 14; // Minimum horizontal span for crisp summary bracket end caps
const MIN_BAR_WIDTH_PX = 8; // Minimum interactive bar width at macro zoom levels
const MILESTONE_DIAMOND_HALF_PX = 8; // Half-diagonal of milestone diamond polygon
const RESIZE_HANDLE_WIDTH_PX = 8; // Hit area width for start/end duration resize handles
const PROGRESS_HANDLE_HALF_W_PX = 5; // Half-width of triangular progress drag handle
const PROGRESS_HANDLE_HEIGHT_PX = 8; // Vertical height of triangular progress drag handle
const LINK_HANDLE_RADIUS_PX = 5; // Radius of right-edge dependency drag-to-link handle
const LINK_HANDLE_OFFSET_PX = 7; // Horizontal clearance between bar edge and link port center
const KEYBOARD_PROGRESS_STEP_PCT = 5; // 5% increment/decrement step for [ / ] progress keys
const TREE_INDENT_PX = 14; // Per-depth WBS indentation inside task column
const LABEL_CHAR_WIDTH_PX = 6.6; // Average glyph width at 11px font for inside-vs-outside bar label fit
const LABEL_PADDING_PX = 18; // Horizontal inner padding required to fit label cleanly inside a task bar
const LABEL_OUTSIDE_GAP_PX = 8; // Gap between bar right edge and outside bar label
const VARIANCE_GAP_PX = 10; // Gap between bar/label and inline baseline variance text
const LINK_ELBOW_PX = 18; // Horizontal Bezier exit/entry offset for clean arrow routing
const LINK_MAX_HANDLE_PX = 48; // Upper cap on Bezier control-point handle length
const LINK_WRAP_THRESHOLD_PX = 10; // Minimum forward gap before routing orthogonal wrap-around connector
const LINK_WRAP_CLEARANCE_PX = 14; // Vertical clearance when routing backward links on the same row
const MAX_RENDERED_BANDS = 1500; // Safety bound for daily weekend/holiday shading bands
const MAX_HOUR_TICKS = 400; // Safety bound for hour-level timeline ticks
const MIN_BAND_PX_PER_DAY = 4; // Skip individual daily non-working bands at very coarse multi-year zooms
const MIN_TOP_TICK_LABEL_PX = 44; // Minimum pixel width before macro period label is suppressed to prevent collision
const MIN_BOTTOM_TICK_LABEL_PX = 30; // Minimum pixel width before micro tick label is suppressed to prevent collision
const FIT_ALL_DAY_PX_THRESHOLD = 34; // Pixels/day threshold above which fit_all uses Day ticks cleanly
const FIT_ALL_WEEK_PX_THRESHOLD = 8; // Pixels/day threshold above which fit_all uses Week ticks cleanly
const FIT_ALL_MONTH_PX_THRESHOLD = 1.6; // Pixels/day threshold above which fit_all uses Month ticks cleanly
const FIT_ALL_QUARTER_PX_THRESHOLD = 0.5; // Pixels/day threshold above which fit_all uses Quarter ticks cleanly
const TODAY_BADGE_WIDTH_PX = 40; // Width of TODAY pill badge at top of today indicator line
const TODAY_BADGE_HEIGHT_PX = 15; // Height of TODAY pill badge
const RESOURCE_STRIP_HEIGHT_PX = 56; // Height of SVG histogram inside Resource Load drawer
const RESOURCE_BAR_MIN_HEIGHT_PX = 4; // Minimum visible height for non-zero daily resource load bars
const TOOLTIP_MAX_WIDTH_PX = 280; // Maximum tooltip width used for viewport edge clamping
const TOOLTIP_OFFSET_PX = 12; // Cursor offset when positioning floating tooltip
const WBS_COLUMN_COUNT = 7; // Task, Start, End, Dur, %, Assignee, Var
const WBS_COL_WIDTHS_PX = [180, 68, 68, 44, 68, 102, 66] as const; // Readable column widths inside scrollable WBS table

let nextGanttInstanceId = 0;

const DEFAULT_GANTT_CONFIG: GanttViewConfigSpec = {
  startDateField: 'StartDate',
  endDateField: 'EndDate',
  titleField: 'Name',
  parentField: 'ParentID',
  progressField: 'ProgressPct',
  assigneeField: 'Assignee',
  effortField: 'EffortHours',
  baselineStartField: 'BaselineStartDate',
  baselineEndField: 'BaselineEndDate',
  zoomLevel: 'week',
  showCriticalPath: true,
  showBaselines: true,
  showDependencies: true,
  showTodayMarker: true,
  showResourceLoad: false,
  autoSchedule: true,
  allowDragReschedule: true,
  allowDragResize: true,
  allowLinkEditing: true,
  splitPaneWidthPx: DEFAULT_SPLIT_WIDTH_PX,
  workingDays: [...DEFAULT_WORKING_DAYS],
  holidays: [],
  collapsedTaskIds: [],
};

/** Pure L1 MJ-owned SVG/DOM virtualized split-pane Gantt controller. */
export class MJGanttController extends BaseDisplayController<
  GanttViewConfigSpec,
  GanttControllerState,
  GanttEventMap
> {
  public readonly Modality = 'Gantt';

  private readonly instanceId: number = ++nextGanttInstanceId;
  private readonly ganttSlots: Partial<GanttSlotHooks>;
  private readonly showToolbar: boolean;
  private readonly dailyCapacityHours: number;
  private readonly hasExplicitViewportHeight: boolean;
  private links: GanttDependencyLink[];
  private collapsedTaskIds: Set<string>;
  private zoomLevel: GanttZoomLevel;
  private splitPaneWidthPx: number;
  private rowHeightPx: number;
  private viewportHeightPx: number;
  private overscanRows: number;
  private scrollTopPx: number = 0;
  private scrollLeftPx: number = 0;
  private today: Date;
  private pendingLinkSourceId: string | null = null;
  private selectedLinkId: string | null = null;
  private lastCpmResult: GanttCpmScheduleResult | null = null;
  private lastWbsNodes: GanttWbsNode[] = [];
  private lastVisibleNodes: GanttWbsNode[] = [];
  private lastScale: GanttViewportScale | null = null;
  private lastScaleHeader: GanttScaleHeader | null = null;
  private lastResourceLoad: GanttResourceLoadBucket[] = [];
  private lastVisibleWindow: GanttVisibleWindow = { StartIndex: 0, EndIndex: 0, TotalRows: 0 };
  private shellElement: HTMLElement | null = null;
  private viewportElement: HTMLElement | null = null;
  private bodyElement: HTMLElement | null = null;
  private timelineElement: HTMLElement | null = null;
  private resourceScrollElement: HTMLElement | null = null;
  private resourceLabelElement: HTMLElement | null = null;
  private tooltipElement: HTMLElement | null = null;
  private activeDragCleanup: (() => void) | null = null;
  private isDragging: boolean = false;
  private readonly instructionsId: string = `mj-gantt-instructions-${this.instanceId}`;
  private readonly markerPrefix: string = `mj-gantt-arrow-${this.instanceId}`;

  constructor(options: MJGanttControllerOptions = {}) {
    super(DEFAULT_GANTT_CONFIG, options);
    this.ganttSlots = { ...(options.Slots ?? {}) };
    this.showToolbar = options.ShowToolbar !== false;
    this.dailyCapacityHours = options.DailyCapacityHours ?? DEFAULT_DAILY_CAPACITY_HOURS;
    this.hasExplicitViewportHeight = typeof options.ViewportHeightPx === 'number';
    this.links = options.Links ? options.Links.map((l) => ({ ...l })) : [];
    this.collapsedTaskIds = new Set(this.config.collapsedTaskIds ?? []);
    this.zoomLevel = this.config.zoomLevel ?? 'week';
    this.splitPaneWidthPx = this.config.splitPaneWidthPx ?? DEFAULT_SPLIT_WIDTH_PX;
    this.rowHeightPx = options.RowHeightPx ?? DEFAULT_ROW_HEIGHT_PX;
    this.viewportHeightPx = options.ViewportHeightPx ?? DEFAULT_VIEWPORT_HEIGHT_PX;
    this.overscanRows = options.OverscanRows ?? DEFAULT_OVERSCAN_ROWS;
    this.today = StartOfDay(options.Today ?? new Date());
    this.MountIfProvided(options.Container);
  }

  public get Links(): readonly GanttDependencyLink[] {
    return this.links;
  }

  public set Links(value: readonly GanttDependencyLink[]) {
    this.links = value.map((l) => ({ ...l }));
    if (this.IsMounted) this.Refresh();
  }

  public get ZoomLevel(): GanttZoomLevel {
    return this.zoomLevel;
  }

  public set ZoomLevel(value: GanttZoomLevel) {
    this.zoomLevel = value;
    this.config = { ...this.config, zoomLevel: value };
    if (this.IsMounted) this.Refresh();
  }

  public get SplitPaneWidthPx(): number {
    return this.splitPaneWidthPx;
  }

  public set SplitPaneWidthPx(value: number) {
    this.splitPaneWidthPx = Math.max(MIN_SPLIT_WIDTH_PX, Math.min(MAX_SPLIT_WIDTH_PX, Math.round(value)));
    this.config = { ...this.config, splitPaneWidthPx: this.splitPaneWidthPx };
    if (this.IsMounted) this.Refresh();
  }

  public get CpmResult(): GanttCpmScheduleResult | null {
    return this.lastCpmResult;
  }

  public get WbsNodes(): readonly GanttWbsNode[] {
    return this.lastWbsNodes;
  }

  public get ResourceLoad(): readonly GanttResourceLoadBucket[] {
    return this.lastResourceLoad;
  }

  public get VisibleWindow(): GanttVisibleWindow {
    return this.lastVisibleWindow;
  }

  public get Scale(): GanttViewportScale | null {
    return this.lastScale;
  }

  public get ScaleHeader(): GanttScaleHeader | null {
    return this.lastScaleHeader;
  }

  /** Sets virtual scroll offset in pixels and re-renders the visible row window. */
  public SetScrollTop(scrollTopPx: number): void {
    if (this.destroyed) return;
    const clamped = this.clampScrollTop(scrollTopPx);
    this.scrollTopPx = clamped;
    if (this.viewportElement) {
      this.viewportElement.scrollTop = clamped;
    }
    if (this.IsMounted) this.Refresh();
  }

  /** Scrolls the horizontal timeline to center the Today vertical indicator line. */
  public ScrollToToday(): void {
    if (this.destroyed || !this.lastScale || this.lastScale.TodayMarkerX === null) return;
    const visibleWidth =
      this.timelineElement && this.timelineElement.clientWidth > 0
        ? this.timelineElement.clientWidth
        : DEFAULT_TIMELINE_VIEWPORT_WIDTH_PX;
    const targetLeft = Math.max(0, Math.round(this.lastScale.TodayMarkerX - visibleWidth / 2));
    this.scrollLeftPx = targetLeft;
    if (this.timelineElement) {
      this.timelineElement.scrollLeft = targetLeft;
    }
    if (this.resourceScrollElement) {
      this.resourceScrollElement.scrollLeft = targetLeft;
    }
    this.Announce('Scrolled timeline to today.');
  }

  /** Toggles Critical Path highlighting on/off. */
  public ToggleCriticalPath(): void {
    if (this.destroyed) return;
    const next = !this.config.showCriticalPath;
    this.config = { ...this.config, showCriticalPath: next };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Critical path highlighting ${next ? 'enabled' : 'disabled'}.`);
  }

  /** Toggles planned Baseline ghost bars & variance badges on/off. */
  public ToggleBaselines(): void {
    if (this.destroyed) return;
    const next = !this.config.showBaselines;
    this.config = { ...this.config, showBaselines: next };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Baselines ${next ? 'shown' : 'hidden'}.`);
  }

  /** Toggles SVG dependency link connectors on/off. */
  public ToggleDependencies(): void {
    if (this.destroyed) return;
    const next = !this.config.showDependencies;
    this.config = { ...this.config, showDependencies: next };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Dependency links ${next ? 'shown' : 'hidden'}.`);
  }

  /** Toggles CPM cascade auto-scheduling on/off. */
  public ToggleAutoSchedule(): void {
    if (this.destroyed) return;
    const next = !this.config.autoSchedule;
    this.config = { ...this.config, autoSchedule: next };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Auto-schedule ${next ? 'enabled' : 'disabled'}.`);
  }

  /** Toggles the bottom Resource Load histogram drawer on/off. */
  public ToggleResourceLoad(): void {
    if (this.destroyed) return;
    const next = !this.config.showResourceLoad;
    this.config = { ...this.config, showResourceLoad: next };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Resource load histogram ${next ? 'shown' : 'hidden'}.`);
  }

  /** Reschedules a task to `newStartDate`, optionally cascading dependents via L0 CPM. */
  public RescheduleTask(taskId: string, newStartDate: Date): boolean {
    if (this.destroyed || !this.config.allowDragReschedule) return false;
    const idx = this.findTaskIndex(taskId);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    const prevStart = ParseGanttDate(rec[startField] as Date | string) ?? this.today;
    const prevEnd = ParseGanttDate(rec[endField] as Date | string) ?? prevStart;
    const calendar = this.getCalendar();
    const snappedNext = NextWorkingDay(newStartDate, calendar);
    const deltaDays = CalendarDayDelta(prevStart, snappedNext);
    if (deltaDays === 0) return false;

    const before = new BeforeTaskRescheduleEventArgs(this, taskId, prevStart, snappedNext, deltaDays);
    if (!this.EmitBefore('BeforeTaskReschedule', before)) {
      return false;
    }

    const durationSpan = Math.max(0, CalendarDayDelta(prevStart, prevEnd));
    const nextEnd = AddDays(snappedNext, durationSpan);
    this.records[idx] = {
      ...rec,
      [startField]: FormatIsoDateLocal(snappedNext),
      [endField]: FormatIsoDateLocal(nextEnd),
    };

    const cascadedIds: string[] = [];
    if (this.config.autoSchedule) {
      const cpmInputs = this.buildCpmInputs(this.records, calendar);
      const cascade = GanttCpmEngine.CascadeReschedule(cpmInputs, this.links, taskId, snappedNext, calendar);
      if (!cascade.HasCycle) {
        this.applyCascadeDates(cascade, taskId, cascadedIds);
      }
    }

    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTaskReschedule', new AfterTaskRescheduleEventArgs(this, taskId, prevStart, snappedNext, cascadedIds));
    this.Announce(`Task ${taskId} moved to ${FormatIsoDateLocal(snappedNext)}${cascadedIds.length > 0 ? `; cascaded ${cascadedIds.length} dependent task(s)` : ''}.`);
    return true;
  }

  /** Resizes a task's end date (preserving start); cancelable via `BeforeTaskResize`. */
  public ResizeTask(taskId: string, newEndDate: Date): boolean {
    if (this.destroyed || !this.config.allowDragResize) return false;
    const idx = this.findTaskIndex(taskId);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    const start = ParseGanttDate(rec[startField] as Date | string) ?? this.today;
    const prevEnd = ParseGanttDate(rec[endField] as Date | string) ?? start;
    const clampedEnd = StartOfDay(newEndDate) < start ? start : StartOfDay(newEndDate);

    const before = new BeforeTaskResizeEventArgs(this, taskId, prevEnd, clampedEnd);
    if (!this.EmitBefore('BeforeTaskResize', before)) return false;

    this.records[idx] = { ...rec, [endField]: FormatIsoDateLocal(clampedEnd) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTaskResize', new AfterTaskResizeEventArgs(this, taskId, prevEnd, clampedEnd));
    this.Announce(`Task ${taskId} end date resized to ${FormatIsoDateLocal(clampedEnd)}.`);
    return true;
  }

  /** Resizes a task's start edge (preserving end date); cancelable via `BeforeTaskReschedule`. */
  public ResizeTaskStart(taskId: string, newStartDate: Date): boolean {
    if (this.destroyed || !this.config.allowDragResize) return false;
    const idx = this.findTaskIndex(taskId);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    const prevStart = ParseGanttDate(rec[startField] as Date | string) ?? this.today;
    const end = ParseGanttDate(rec[endField] as Date | string) ?? prevStart;
    const rawNext = StartOfDay(newStartDate);
    const clampedStart = rawNext > end ? end : rawNext;
    const deltaDays = CalendarDayDelta(prevStart, clampedStart);
    if (deltaDays === 0) return false;

    const before = new BeforeTaskRescheduleEventArgs(this, taskId, prevStart, clampedStart, deltaDays);
    if (!this.EmitBefore('BeforeTaskReschedule', before)) return false;

    this.records[idx] = { ...rec, [startField]: FormatIsoDateLocal(clampedStart) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTaskReschedule', new AfterTaskRescheduleEventArgs(this, taskId, prevStart, clampedStart, []));
    this.Announce(`Task ${taskId} start date resized to ${FormatIsoDateLocal(clampedStart)}.`);
    return true;
  }

  /** Creates a dependency link (`FS`/`SS`/`FF`/`SF`), blocking cycles and cancelable via `BeforeLinkCreate`. */
  public CreateLink(
    predecessorId: string,
    successorId: string,
    type: GanttDependencyType = 'FS',
    lagDays: number = 0,
  ): boolean {
    if (this.destroyed || !this.config.allowLinkEditing) return false;
    if (IdsEqual(predecessorId, successorId)) return false;
    const duplicate = this.links.some(
      (l) => IdsEqual(l.PredecessorID, predecessorId) && IdsEqual(l.SuccessorID, successorId),
    );
    if (duplicate) return false;

    const before = new BeforeLinkCreateEventArgs(this, predecessorId, successorId, type, lagDays);
    if (!this.EmitBefore('BeforeLinkCreate', before)) return false;

    const linkId = `link-${predecessorId}-${successorId}-${this.links.length + 1}`;
    const candidateLinks: GanttDependencyLink[] = [
      ...this.links,
      { ID: linkId, PredecessorID: predecessorId, SuccessorID: successorId, Type: type, LagDays: lagDays },
    ];
    const check = GanttCpmEngine.ComputeSchedule(this.buildCpmInputs(this.records, this.getCalendar()), candidateLinks, this.getCalendar());
    if (check.HasCycle) {
      this.Announce(`Cannot create link: cycle detected involving ${check.CycleTaskIds.join(', ')}.`);
      return false;
    }

    this.links = candidateLinks;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterLinkCreate', new AfterLinkCreateEventArgs(this, linkId, predecessorId, successorId, type, lagDays));
    this.Announce(`Created ${type} dependency from ${predecessorId} to ${successorId}.`);
    return true;
  }

  /** Removes a dependency link by ID; cancelable via `BeforeLinkDelete`. */
  public DeleteLink(linkId: string): boolean {
    if (this.destroyed || !this.config.allowLinkEditing) return false;
    if (!this.links.some((l) => IdsEqual(l.ID, linkId))) return false;
    const before = new BeforeLinkDeleteEventArgs(this, linkId);
    if (!this.EmitBefore('BeforeLinkDelete', before)) return false;

    this.links = this.links.filter((l) => !IdsEqual(l.ID, linkId));
    if (this.selectedLinkId && IdsEqual(this.selectedLinkId, linkId)) {
      this.selectedLinkId = null;
    }
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterLinkDelete', new AfterLinkDeleteEventArgs(this, linkId));
    this.Announce(`Deleted dependency link ${linkId}.`);
    return true;
  }

  /** Updates a task's completion percentage (`0..100`); cancelable via `BeforeTaskProgressChange`. */
  public SetTaskProgress(taskId: string, progressPct: number): boolean {
    if (this.destroyed || !this.canEditProgress()) return false;
    const idx = this.findTaskIndex(taskId);
    if (idx < 0) return false;
    const field = this.config.progressField ?? 'ProgressPct';
    const rec = this.records[idx]!;
    const prev = Math.max(0, Math.min(100, Number(rec[field] ?? 0)));
    const next = Math.max(0, Math.min(100, Math.round(progressPct)));

    const before = new BeforeTaskProgressChangeEventArgs(this, taskId, prev, next);
    if (!this.EmitBefore('BeforeTaskProgressChange', before)) return false;

    this.records[idx] = { ...rec, [field]: next };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTaskProgressChange', new AfterTaskProgressChangeEventArgs(this, taskId, next));
    this.Announce(`Task ${taskId} progress set to ${next}%.`);
    return true;
  }

  /**
   * Opens an accessible modal dialog for keyboard task reschedule, resize, progress, and
   * predecessor editing, invoking the exact same `Before*` / `After*` methods as bar drag (D6).
   */
  public OpenTaskEditDialog(taskId: string, opener?: HTMLElement | null): void {
    if (this.destroyed || !this.rootElement) return;
    const node = this.lastWbsNodes.find((n) => IdsEqual(n.ID, taskId));
    if (!node) return;
    const doc = this.rootElement.ownerDocument;
    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: `Edit task: ${node.Name}`,
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => { untrackOverlay?.(); untrackOverlay = null; },
      RestoreFocus: () => this.FocusItemOrContainer(taskId),
      RenderBody: (body, dismiss) => {
        const startId = NextA11yId('gantt-start');
        const endId = NextA11yId('gantt-end');
        const pctId = NextA11yId('gantt-pct');
        const predId = NextA11yId('gantt-pred');

        const startField = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        startField.appendChild(CreateHtmlElement(doc, 'label', { for: startId }, 'Start date'));
        const startInput = CreateHtmlElement(doc, 'input', {
          id: startId,
          type: 'date',
          'data-mj-gantt-edit-start': taskId,
        });
        startInput.value = FormatIsoDateLocal(node.StartDate);
        if (!this.config.allowDragReschedule) startInput.disabled = true;
        startField.appendChild(startInput);
        body.appendChild(startField);

        const endField = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        endField.appendChild(CreateHtmlElement(doc, 'label', { for: endId }, 'End date'));
        const endInput = CreateHtmlElement(doc, 'input', {
          id: endId,
          type: 'date',
          'data-mj-gantt-edit-end': taskId,
        });
        endInput.value = FormatIsoDateLocal(node.EndDate);
        if (!this.config.allowDragResize) endInput.disabled = true;
        endField.appendChild(endInput);
        body.appendChild(endField);

        const pctField = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        pctField.appendChild(CreateHtmlElement(doc, 'label', { for: pctId }, 'Progress (%)'));
        const pctInput = CreateHtmlElement(doc, 'input', {
          id: pctId,
          type: 'number',
          min: '0',
          max: '100',
          'data-mj-gantt-edit-progress': taskId,
        });
        pctInput.value = String(Math.round(node.ProgressPct));
        if (!this.canEditProgress()) pctInput.disabled = true;
        pctField.appendChild(pctInput);
        body.appendChild(pctField);

        const predField = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        predField.appendChild(CreateHtmlElement(doc, 'label', { for: predId }, 'Add predecessor link'));
        const predSelect = CreateHtmlElement(doc, 'select', {
          id: predId,
          'data-mj-gantt-edit-predecessor': taskId,
        });
        predSelect.appendChild(CreateHtmlElement(doc, 'option', { value: '' }, '— None —'));
        for (const candidate of this.lastWbsNodes) {
          if (!IdsEqual(candidate.ID, taskId)) {
            predSelect.appendChild(CreateHtmlElement(doc, 'option', { value: candidate.ID }, candidate.Name));
          }
        }
        predField.appendChild(predSelect);
        body.appendChild(predField);

        const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
        const saveBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
          'data-mj-gantt-edit-save': taskId,
        }, 'Save changes');
        const cancelBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
        }, 'Cancel');

        saveBtn.addEventListener('click', () => {
          const nextStart = ParseGanttDate(startInput.value);
          if (nextStart && FormatIsoDateLocal(nextStart) !== FormatIsoDateLocal(node.StartDate)) {
            this.RescheduleTask(taskId, nextStart);
          }
          const nextEnd = ParseGanttDate(endInput.value);
          if (nextEnd && FormatIsoDateLocal(nextEnd) !== FormatIsoDateLocal(node.EndDate)) {
            this.ResizeTask(taskId, nextEnd);
          }
          const nextPct = Number(pctInput.value);
          if (Number.isFinite(nextPct) && Math.round(nextPct) !== Math.round(node.ProgressPct)) {
            this.SetTaskProgress(taskId, nextPct);
          }
          if (predSelect.value) {
            this.CreateLink(predSelect.value, taskId, 'FS');
          }
          dismiss();
        });
        cancelBtn.addEventListener('click', dismiss);

        footer.appendChild(saveBtn);
        footer.appendChild(cancelBtn);
        body.appendChild(footer);
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
  }

  public override ResetViewport(): void {
    this.scrollTopPx = 0;
    this.scrollLeftPx = 0;
    if (this.viewportElement) this.viewportElement.scrollTop = 0;
    if (this.timelineElement) this.timelineElement.scrollLeft = 0;
    if (this.resourceScrollElement) this.resourceScrollElement.scrollLeft = 0;
    super.ResetViewport();
  }

  /** Collapses or expands a WBS summary task; cancelable via `BeforeTaskToggle`. */
  public ToggleTaskCollapse(taskId: string): boolean {
    if (this.destroyed) return false;
    const currentlyCollapsed = this.collapsedTaskIds.has(taskId);
    const before = new BeforeTaskToggleEventArgs(this, taskId, !currentlyCollapsed);
    if (!this.EmitBefore('BeforeTaskToggle', before)) return false;

    if (currentlyCollapsed) this.collapsedTaskIds.delete(taskId);
    else this.collapsedTaskIds.add(taskId);
    this.config = { ...this.config, collapsedTaskIds: Array.from(this.collapsedTaskIds) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTaskToggle', new AfterTaskToggleEventArgs(this, taskId, !currentlyCollapsed, this.zoomLevel));
    this.Announce(`Task ${taskId} ${!currentlyCollapsed ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  public override FitToView(): void {
    this.ZoomLevel = 'fit_all';
    super.FitToView();
  }

  public override ZoomIn(): void {
    const idx = GANTT_ZOOM_ORDER.indexOf(this.zoomLevel === 'fit_all' ? 'month' : this.zoomLevel);
    if (idx > 0) this.ZoomLevel = GANTT_ZOOM_ORDER[idx - 1]!;
    super.ZoomIn();
  }

  public override ZoomOut(): void {
    const idx = GANTT_ZOOM_ORDER.indexOf(this.zoomLevel === 'fit_all' ? 'month' : this.zoomLevel);
    if (idx >= 0 && idx < GANTT_ZOOM_ORDER.length - 1) this.ZoomLevel = GANTT_ZOOM_ORDER[idx + 1]!;
    super.ZoomOut();
  }

  public override ExpandAll(): void {
    this.collapsedTaskIds.clear();
    this.config = { ...this.config, collapsedTaskIds: [] };
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    this.collapsedTaskIds = new Set(this.lastWbsNodes.filter((n) => n.IsSummary).map((n) => n.ID));
    this.config = { ...this.config, collapsedTaskIds: Array.from(this.collapsedTaskIds) };
    super.CollapseAll();
  }

  public override GetState(): GanttControllerState {
    return {
      ...super.GetState(),
      zoomLevel: this.zoomLevel,
      collapsedTaskIds: Array.from(this.collapsedTaskIds),
      splitPaneWidthPx: this.splitPaneWidthPx,
    };
  }

  protected override OnConfigChange(): void {
    this.zoomLevel = this.config.zoomLevel ?? 'week';
    this.collapsedTaskIds = new Set(this.config.collapsedTaskIds ?? []);
    this.splitPaneWidthPx = this.config.splitPaneWidthPx ?? DEFAULT_SPLIT_WIDTH_PX;
  }

  protected override OnStateApply(state: Partial<GanttControllerState>): void {
    if (state.zoomLevel) this.zoomLevel = state.zoomLevel;
    if (state.collapsedTaskIds) this.collapsedTaskIds = new Set(state.collapsedTaskIds);
    if (typeof state.splitPaneWidthPx === 'number') this.splitPaneWidthPx = state.splitPaneWidthPx;
  }

  protected override CleanupBeforeRender(): void {
    this.cancelActiveDrag();
    if (this.viewportElement) {
      this.scrollTopPx = this.viewportElement.scrollTop;
    }
    if (this.timelineElement) {
      this.scrollLeftPx = this.timelineElement.scrollLeft;
    }
    this.shellElement = null;
    this.viewportElement = null;
    this.bodyElement = null;
    this.timelineElement = null;
    this.resourceScrollElement = null;
    this.resourceLabelElement = null;
    this.tooltipElement = null;
  }

  protected override OnDestroyInstance(): void {
    this.cancelActiveDrag();
  }

  public override GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  public override GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    const wbs = this.filterVisibleWbsNodes(this.computeProjectModel(this.FilterRecords(records)).WbsNodes);
    const columns: ExportColumnSpec[] = [
      { Name: 'ID', Header: 'ID', Type: 'string' },
      { Name: 'Name', Header: 'Task', Type: 'string' },
      { Name: 'StartDate', Header: 'Start', Type: 'date' },
      { Name: 'EndDate', Header: 'End', Type: 'date' },
      { Name: 'DurationDays', Header: 'Duration (Days)', Type: 'number' },
      { Name: 'ProgressPct', Header: 'Progress %', Type: 'number' },
      { Name: 'IsCritical', Header: 'Critical', Type: 'boolean' },
      { Name: 'Assignee', Header: 'Assignee', Type: 'string' },
    ];
    const rows: DisplayRecord[] = wbs.map((node) => ({
      ID: node.ID,
      Name: node.Name,
      StartDate: FormatIsoDateLocal(node.StartDate),
      EndDate: FormatIsoDateLocal(node.EndDate),
      DurationDays: node.DurationDays,
      ProgressPct: node.ProgressPct,
      IsCritical: node.IsCritical,
      Assignee: node.Assignee ?? null,
    }));
    return { Columns: columns, Rows: rows };
  }

  protected override SerializeExport(format: DisplayExportFormat, records: readonly DisplayRecord[]): string {
    if (format === 'svg' || format === 'tsv') return super.SerializeExport(format, records);
    const wbs = this.computeProjectModel(records).WbsNodes;
    return format === 'csv' ? GanttWbsEngine.ExportToCsv(wbs) : GanttWbsEngine.ExportToJson(wbs);
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const model = this.computeProjectModel(records);
    this.lastCpmResult = model.Cpm;
    this.lastWbsNodes = model.WbsNodes;
    this.lastResourceLoad = model.ResourceLoad;
    this.lastVisibleNodes = this.filterVisibleWbsNodes(model.WbsNodes);

    const measuredWidth =
      content.clientWidth > this.splitPaneWidthPx + SPLITTER_WIDTH_PX
        ? content.clientWidth - this.splitPaneWidthPx - SPLITTER_WIDTH_PX
        : DEFAULT_TIMELINE_VIEWPORT_WIDTH_PX;
    this.lastScale = GanttWbsEngine.ComputeViewportScale({
      ZoomLevel: this.zoomLevel,
      Tasks: model.WbsNodes,
      ViewportWidthPx: measuredWidth,
      Today: this.today,
    });
    this.lastScaleHeader = this.buildScaleHeaderTicks(this.lastScale, this.today);

    const totalRows = this.lastVisibleNodes.length;
    this.scrollTopPx = this.clampScrollTop(this.scrollTopPx);
    const { startIdx, endIdx } = this.computeVisibleWindow(this.scrollTopPx, totalRows);
    this.lastVisibleWindow = { StartIndex: startIdx, EndIndex: endIdx, TotalRows: totalRows };

    const recordMap = new Map<string, DisplayRecord>();
    records.forEach((rec, i) => recordMap.set(ResolveRecordKey(rec, this.keyField, i), rec));
    const cpmTaskMap = new Map<string, GanttCpmTaskResult>(model.Cpm.Tasks.map((t) => [t.ID, t]));

    const shell = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-shell',
      'data-mj-gantt-shell': 'true',
    });
    this.shellElement = shell;

    shell.appendChild(this.renderKeyboardInstructions(doc));

    if (this.showToolbar && !this.ganttSlots.RenderToolbar) {
      shell.appendChild(this.renderToolbar(doc, model));
    }

    if (model.Cpm.HasCycle) {
      shell.appendChild(CreateHtmlElement(doc, 'div', {
        class: 'mj-gantt-cycle-banner',
        'data-mj-gantt-cycle-alert': 'true',
      }, model.Cpm.Error ?? 'Dependency cycle detected.'));
    }

    if (this.pendingLinkSourceId) {
      shell.appendChild(this.renderLinkModeBanner(doc, model.WbsNodes));
    }

    const viewportStyle = this.hasExplicitViewportHeight
      ? `overflow-y:auto;height:${this.viewportHeightPx}px;position:relative;`
      : 'overflow-y:auto;position:relative;';
    const viewport = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-viewport',
      'data-mj-gantt-viewport': 'true',
      style: viewportStyle,
    });
    this.viewportElement = viewport;

    const body = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-body',
      'data-mj-gantt': 'true',
      'data-zoom-level': this.zoomLevel,
      'data-has-cycle': String(model.Cpm.HasCycle),
      'aria-label': this.ariaLabel,
      style: `display:grid;grid-template-columns:${this.splitPaneWidthPx}px ${SPLITTER_WIDTH_PX}px minmax(0, 1fr);align-items:start;`,
    });
    this.bodyElement = body;

    const windowed = this.lastVisibleNodes.slice(startIdx, endIdx);
    const rowElements: HTMLElement[] = [];

    const gridPane = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-grid-pane' });
    gridPane.appendChild(
      this.renderWbsPane(doc, windowed, startIdx, endIdx, totalRows, rowElements, recordMap, cpmTaskMap),
    );
    const splitter = this.renderSplitter(doc);
    const timelinePane = this.renderTimelinePane(
      doc,
      windowed,
      startIdx,
      totalRows,
      model.Cpm,
      model.WbsNodes,
      this.lastScale,
      this.lastScaleHeader,
      recordMap,
      cpmTaskMap,
    );
    timelinePane.setAttribute('aria-hidden', 'true');
    timelinePane.setAttribute('data-mj-gantt-visual-bars', 'true');
    this.timelineElement = timelinePane;

    body.appendChild(gridPane);
    body.appendChild(splitter);
    body.appendChild(timelinePane);
    viewport.appendChild(body);
    shell.appendChild(viewport);

    if (this.config.showResourceLoad && model.ResourceLoad.length > 0) {
      shell.appendChild(this.renderResourceLoadDrawer(doc, model.ResourceLoad, this.lastScale));
    }

    const tooltip = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-tooltip',
      role: 'tooltip',
      hidden: 'true',
      'data-mj-gantt-tooltip': 'true',
    });
    this.tooltipElement = tooltip;
    shell.appendChild(tooltip);

    shell.appendChild(this.renderAccessibleTable(doc, model.WbsNodes));
    content.appendChild(shell);

    viewport.scrollTop = this.scrollTopPx;
    timelinePane.scrollLeft = this.scrollLeftPx;
    if (this.resourceScrollElement) {
      this.resourceScrollElement.scrollLeft = this.scrollLeftPx;
    }

    this.Listen(viewport, 'scroll', () => {
      const nextTop = this.clampScrollTop(viewport.scrollTop);
      this.scrollTopPx = nextTop;
      const nextWin = this.computeVisibleWindow(nextTop, this.lastVisibleNodes.length);
      if (nextWin.startIdx !== this.lastVisibleWindow.StartIndex || nextWin.endIdx !== this.lastVisibleWindow.EndIndex) {
        this.Refresh();
      }
    });
    this.Listen(timelinePane, 'scroll', () => {
      this.scrollLeftPx = Math.max(0, timelinePane.scrollLeft);
      if (this.resourceScrollElement && this.resourceScrollElement.scrollLeft !== this.scrollLeftPx) {
        this.resourceScrollElement.scrollLeft = this.scrollLeftPx;
      }
    });

    SetRovingTabIndex(rowElements, 0);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Top Toolbar & Banners
  // ───────────────────────────────────────────────────────────────────────────

  private renderToolbar(
    doc: Document,
    model: { Cpm: GanttCpmScheduleResult; WbsNodes: GanttWbsNode[]; ResourceLoad: GanttResourceLoadBucket[] },
  ): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-toolbar',
      role: 'toolbar',
      'aria-label': `${this.ariaLabel} controls`,
      'data-mj-gantt-toolbar': 'true',
    });

    // Left group: Expand All, Collapse All, Today, summary badges
    const leftGroup = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-toolbar__group' });
    const expandBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn',
      'data-mj-gantt-action': 'expand-all',
      title: 'Expand all WBS groups',
    }, 'Expand All');
    this.Listen(expandBtn, 'click', () => this.ExpandAll());
    leftGroup.appendChild(expandBtn);

    const collapseBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn',
      'data-mj-gantt-action': 'collapse-all',
      title: 'Collapse all WBS groups',
    }, 'Collapse All');
    this.Listen(collapseBtn, 'click', () => this.CollapseAll());
    leftGroup.appendChild(collapseBtn);

    const todayBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn',
      'data-mj-gantt-action': 'today',
      title: 'Jump to today',
    }, 'Today');
    this.Listen(todayBtn, 'click', () => this.ScrollToToday());
    leftGroup.appendChild(todayBtn);

    leftGroup.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-gantt-toolbar__divider', 'aria-hidden': 'true' }));
    leftGroup.appendChild(CreateHtmlElement(doc, 'span', {
      class: 'mj-gantt-summary-badge',
      'data-mj-gantt-task-count': String(model.WbsNodes.length),
    }, `${model.WbsNodes.length} tasks`));

    const critCount = model.Cpm.CriticalTaskIds.length;
    if (critCount > 0) {
      leftGroup.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-gantt-summary-badge mj-gantt-summary-badge--critical',
        'data-mj-gantt-critical-count': String(critCount),
      }, `${critCount} critical`));
    }

    const overCount = model.ResourceLoad.filter((b) => b.IsOverAllocated).length;
    if (overCount > 0) {
      leftGroup.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-gantt-summary-badge mj-gantt-summary-badge--warn',
        'data-mj-gantt-overallocation-count': String(overCount),
      }, `${overCount} over-allocated`));
    }
    toolbar.appendChild(leftGroup);

    // Center group: Zoom level segmented control + zoom in/out buttons
    const zoomGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-toolbar__group',
      role: 'group',
      'aria-label': 'Timeline zoom',
    });
    const pills = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-zoom-pills' });
    for (const level of TOOLBAR_ZOOM_LEVELS) {
      const isActive = this.zoomLevel === level;
      const pill = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-gantt-zoom-pill${isActive ? ' mj-gantt-zoom-pill--active' : ''}`,
        'aria-pressed': String(isActive),
        'data-mj-gantt-zoom': level,
      }, ZOOM_BUTTON_LABELS[level]);
      this.Listen(pill, 'click', () => {
        if (level === 'fit_all') this.FitToView();
        else this.ZoomLevel = level;
      });
      pills.appendChild(pill);
    }
    zoomGroup.appendChild(pills);

    const zoomOutBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn mj-gantt-tool-btn--icon',
      'aria-label': 'Zoom out',
      title: 'Zoom out',
      'data-mj-gantt-action': 'zoom-out',
    }, '−');
    if (this.zoomLevel === 'year') zoomOutBtn.disabled = true;
    this.Listen(zoomOutBtn, 'click', () => this.ZoomOut());
    zoomGroup.appendChild(zoomOutBtn);

    zoomGroup.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-gantt-zoom-label' }, ZOOM_PERCENT_LABELS[this.zoomLevel]));

    const zoomInBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn mj-gantt-tool-btn--icon',
      'aria-label': 'Zoom in',
      title: 'Zoom in',
      'data-mj-gantt-action': 'zoom-in',
    }, '+');
    if (this.zoomLevel === 'hour') zoomInBtn.disabled = true;
    this.Listen(zoomInBtn, 'click', () => this.ZoomIn());
    zoomGroup.appendChild(zoomInBtn);
    toolbar.appendChild(zoomGroup);

    // Right group: Feature toggle pills
    const rightGroup = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-toolbar__group' });
    rightGroup.appendChild(this.createTogglePill(
      doc,
      'Critical Path',
      Boolean(this.config.showCriticalPath),
      'critical-path',
      () => this.ToggleCriticalPath(),
      'mj-gantt-tool-btn--critical',
    ));
    rightGroup.appendChild(this.createTogglePill(
      doc,
      'Baselines',
      Boolean(this.config.showBaselines),
      'baselines',
      () => this.ToggleBaselines(),
    ));
    rightGroup.appendChild(this.createTogglePill(
      doc,
      'Links',
      Boolean(this.config.showDependencies),
      'dependencies',
      () => this.ToggleDependencies(),
    ));
    rightGroup.appendChild(this.createTogglePill(
      doc,
      'Auto-Schedule',
      Boolean(this.config.autoSchedule),
      'auto-schedule',
      () => this.ToggleAutoSchedule(),
    ));
    rightGroup.appendChild(this.createTogglePill(
      doc,
      'Resources',
      Boolean(this.config.showResourceLoad),
      'resource-load',
      () => this.ToggleResourceLoad(),
    ));
    toolbar.appendChild(rightGroup);

    return toolbar;
  }

  private createTogglePill(
    doc: Document,
    label: string,
    active: boolean,
    featureKey: string,
    onClick: () => void,
    extraClass: string = '',
  ): HTMLButtonElement {
    const cls = [
      'mj-gantt-tool-btn',
      extraClass,
      active ? 'mj-gantt-tool-btn--active' : '',
    ].filter(Boolean).join(' ');
    const btn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: cls,
      'aria-pressed': String(active),
      'data-mj-gantt-toggle-feature': featureKey,
    }, label);
    this.Listen(btn, 'click', onClick);
    return btn;
  }

  private renderLinkModeBanner(doc: Document, nodes: readonly GanttWbsNode[]): HTMLElement {
    const srcName = nodes.find((n) => IdsEqual(n.ID, this.pendingLinkSourceId ?? ''))?.Name ?? this.pendingLinkSourceId ?? '';
    const banner = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-link-mode-banner',
      'data-mj-gantt-link-banner': 'true',
    });
    banner.appendChild(CreateHtmlElement(doc, 'span', {}, `Linking from "${srcName}" — press Alt+L on target task to finish, or click Cancel.`));
    const cancelBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-gantt-tool-btn',
    }, 'Cancel');
    this.Listen(cancelBtn, 'click', () => {
      this.pendingLinkSourceId = null;
      this.Announce('Link creation canceled.');
      this.Refresh();
    });
    banner.appendChild(cancelBtn);
    return banner;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Left WBS Tree Table & Resizable Splitter
  // ───────────────────────────────────────────────────────────────────────────

  private renderKeyboardInstructions(doc: Document): HTMLElement {
    const editable = this.canEditProgress();
    const text = editable
      ? 'Use Arrow keys to navigate tasks, ArrowLeft or ArrowRight to collapse or expand summary tasks, Alt+ArrowLeft or Alt+ArrowRight to reschedule, Shift+ArrowLeft or Shift+ArrowRight to resize, Alt+L to link tasks, and [ or ] to adjust progress by 5%.'
      : 'Use Arrow keys to navigate tasks and ArrowLeft or ArrowRight to collapse or expand summary tasks. Progress editing is read-only.';
    const el = CreateHtmlElement(doc, 'div', {
      id: this.instructionsId,
      'data-mj-gantt-instructions': 'true',
    }, text);
    ApplySrOnlyStyles(el);
    return el;
  }

  private renderWbsPane(
    doc: Document,
    windowed: readonly GanttWbsNode[],
    startIdx: number,
    endIdx: number,
    totalRows: number,
    rowElements: HTMLElement[],
    recordMap: ReadonlyMap<string, DisplayRecord>,
    cpmTaskMap: ReadonlyMap<string, GanttCpmTaskResult>,
  ): HTMLElement {
    const table = CreateHtmlElement(doc, 'table', {
      class: 'mj-gantt-wbs-table',
      role: 'treegrid',
      'aria-label': `${this.ariaLabel} task list`,
      'aria-describedby': this.instructionsId,
      'aria-rowcount': String(totalRows),
      'aria-colcount': String(WBS_COLUMN_COUNT),
      'data-mj-gantt-wbs': 'true',
      'data-testid': 'mj-gantt-treegrid',
    });

    const colgroup = doc.createElement('colgroup');
    for (const colWidth of WBS_COL_WIDTHS_PX) {
      colgroup.appendChild(CreateHtmlElement(doc, 'col', { style: `width:${colWidth}px;` }));
    }
    table.appendChild(colgroup);

    const thead = CreateHtmlElement(doc, 'thead', { class: 'mj-gantt-wbs-head' });
    const hRow = CreateHtmlElement(doc, 'tr', {
      class: 'mj-gantt-wbs-head-row',
      role: 'row',
      style: `height:${HEADER_HEIGHT_PX}px;`,
    });
    const headers: readonly { Label: string; Align: 'left' | 'center' | 'right' }[] = [
      { Label: 'Task', Align: 'left' },
      { Label: 'Start', Align: 'center' },
      { Label: 'End', Align: 'center' },
      { Label: 'Dur', Align: 'right' },
      { Label: '%', Align: 'center' },
      { Label: 'Assignee', Align: 'left' },
      { Label: 'Var', Align: 'center' },
    ];
    for (const h of headers) {
      const alignCls = h.Align === 'center' ? ' mj-gantt-wbs-th--center' : h.Align === 'right' ? ' mj-gantt-wbs-th--right' : '';
      hRow.appendChild(CreateHtmlElement(doc, 'th', {
        class: `mj-gantt-wbs-th${alignCls}`,
        role: 'columnheader',
        scope: 'col',
      }, h.Label));
    }
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    const topSpacerPx = startIdx * this.rowHeightPx;
    if (topSpacerPx > 0) {
      tbody.appendChild(this.createSpacerRow(doc, 'top', topSpacerPx));
    }

    const siblingCounts = new Map<string, number>();
    const siblingIndexById = new Map<string, number>();
    for (const n of this.lastWbsNodes) {
      const parentBucket = (n.ParentID ?? '__root__').toLowerCase();
      const nextPos = (siblingCounts.get(parentBucket) ?? 0) + 1;
      siblingCounts.set(parentBucket, nextPos);
      siblingIndexById.set(n.ID.toLowerCase(), nextPos);
    }

    windowed.forEach((node, offset) => {
      const globalIdx = startIdx + offset;
      const parentBucket = (node.ParentID ?? '__root__').toLowerCase();
      const posInSet = siblingIndexById.get(node.ID.toLowerCase()) ?? 1;
      const setSize = siblingCounts.get(parentBucket) ?? 1;
      const isCollapsed = this.collapsedTaskIds.has(node.ID);
      const isSelected = this.IsKeySelected(node.ID);
      const isCrit = Boolean(this.config.showCriticalPath && node.IsCritical);
      const isLinkSource = Boolean(this.pendingLinkSourceId && IdsEqual(this.pendingLinkSourceId, node.ID));
      const rowClasses = [
        'mj-gantt-wbs-row',
        globalIdx % 2 === 1 ? 'mj-gantt-wbs-row--alt' : '',
        node.IsSummary ? 'mj-gantt-wbs-row--summary' : '',
        isSelected ? 'mj-gantt-wbs-row--selected' : '',
        isLinkSource ? 'mj-gantt-wbs-row--link-source' : '',
      ].filter(Boolean).join(' ');

      const tr = CreateHtmlElement(doc, 'tr', {
        class: rowClasses,
        role: 'row',
        'aria-level': String(node.Depth + 1),
        'aria-posinset': String(posInSet),
        'aria-setsize': String(setSize),
        'aria-rowindex': String(globalIdx + 1),
        ...(node.IsSummary ? { 'aria-expanded': String(!isCollapsed) } : {}),
        ...(this.canEditProgress() ? { 'aria-keyshortcuts': '[ ]' } : {}),
        'aria-selected': String(isSelected),
        'data-task-id': node.ID,
        'data-critical': String(node.IsCritical),
        'data-summary': String(node.IsSummary),
        style: `height:${this.rowHeightPx}px;`,
      });
      this.RegisterItemElement(node.ID, tr);

      const rawRecord = recordMap.get(node.ID) ?? null;
      if (this.ganttSlots.RenderTaskRow) {
        this.ganttSlots.RenderTaskRow(tr, node, rawRecord);
      } else {
        this.populateDefaultWbsCells(doc, tr, node, isCollapsed, isCrit);
      }

      const cpmTask = cpmTaskMap.get(node.ID) ?? null;
      this.Listen(tr, 'click', () => this.SelectItems([node.ID]));
      this.Listen(tr, 'keydown', (ev) => this.handleTaskKeydown(ev as KeyboardEvent, node, rowElements, tr));
      this.Listen(tr, 'pointerenter', (ev) => this.showTooltip(doc, ev as MouseEvent, node, rawRecord, cpmTask));
      this.Listen(tr, 'pointerleave', () => this.hideTooltip());

      rowElements.push(tr);
      tbody.appendChild(tr);
    });

    const bottomSpacerPx = Math.max(0, totalRows - endIdx) * this.rowHeightPx;
    if (bottomSpacerPx > 0) {
      tbody.appendChild(this.createSpacerRow(doc, 'bottom', bottomSpacerPx));
    }

    table.appendChild(tbody);
    return table;
  }

  private populateDefaultWbsCells(
    doc: Document,
    tr: HTMLTableRowElement,
    node: GanttWbsNode,
    isCollapsed: boolean,
    isCrit: boolean,
  ): void {
    // 1. Task hierarchy cell (indentation + toggle chevron + icon + title)
    const titleTd = CreateHtmlElement(doc, 'td', { class: 'mj-gantt-wbs-td', role: 'gridcell' });
    const treeWrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-tree-cell',
      style: `padding-left:${node.Depth * TREE_INDENT_PX}px;`,
    });
    if (node.IsSummary) {
      const toggleBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-gantt-tree-toggle',
        'aria-expanded': String(!isCollapsed),
        'aria-label': `${isCollapsed ? 'Expand' : 'Collapse'} ${node.Name}`,
        'data-mj-gantt-toggle': node.ID,
      }, isCollapsed ? '▸' : '▾');
      this.Listen(toggleBtn, 'click', (e) => {
        e.stopPropagation();
        this.ToggleTaskCollapse(node.ID);
      });
      treeWrap.appendChild(toggleBtn);
    } else {
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-gantt-tree-spacer', 'aria-hidden': 'true' }));
    }
    if (node.IsMilestone) {
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-gantt-row-icon mj-gantt-row-icon--milestone',
        'aria-hidden': 'true',
      }, '◆'));
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-a11y-status-pill',
        'data-mj-gantt-milestone-badge': node.ID,
      }, 'Milestone'));
    } else if (isCrit && !node.IsSummary) {
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-gantt-row-icon mj-gantt-row-icon--critical',
        'aria-hidden': 'true',
        'data-mj-gantt-critical-dot': node.ID,
      }, '●'));
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-a11y-status-pill',
        'data-mj-gantt-critical-badge': node.ID,
      }, 'Critical'));
    }
    const preds = this.links
      .filter((l) => IdsEqual(l.SuccessorID, node.ID))
      .map((l) => {
        const predNode = this.lastWbsNodes.find((n) => IdsEqual(n.ID, l.PredecessorID));
        return predNode ? predNode.Name : l.PredecessorID;
      });
    if (preds.length > 0) {
      treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
        class: 'mj-a11y-sr-only',
        'data-mj-gantt-preds': node.ID,
      }, `Predecessors: ${preds.join(', ')}`));
    }
    treeWrap.appendChild(CreateHtmlElement(doc, 'span', {
      class: 'mj-gantt-tree-label',
      title: node.Name,
    }, node.Name));
    titleTd.appendChild(treeWrap);
    tr.appendChild(titleTd);

    // 2. Start date
    tr.appendChild(CreateHtmlElement(doc, 'td', {
      class: 'mj-gantt-wbs-td mj-gantt-wbs-td--center mj-gantt-wbs-td--muted',
      role: 'gridcell',
    }, this.formatShortDate(node.StartDate)));

    // 3. End date
    tr.appendChild(CreateHtmlElement(doc, 'td', {
      class: 'mj-gantt-wbs-td mj-gantt-wbs-td--center mj-gantt-wbs-td--muted',
      role: 'gridcell',
    }, this.formatShortDate(node.EndDate)));

    // 4. Duration
    tr.appendChild(CreateHtmlElement(doc, 'td', {
      class: 'mj-gantt-wbs-td mj-gantt-wbs-td--right mj-gantt-wbs-td--muted',
      role: 'gridcell',
    }, node.IsMilestone ? '0d' : `${node.DurationDays}d`));

    // 5. Progress % badge with mini progress bar
    const progTd = CreateHtmlElement(doc, 'td', { class: 'mj-gantt-wbs-td mj-gantt-wbs-td--center', role: 'gridcell' });
    const progCell = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-progress-cell' });
    const miniTrack = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-progress-mini', 'aria-hidden': 'true' });
    miniTrack.appendChild(CreateHtmlElement(doc, 'div', {
      class: `mj-gantt-progress-mini__fill${isCrit && !node.IsSummary ? ' mj-gantt-progress-mini__fill--critical' : ''}`,
      style: `width:${node.ProgressPct}%;`,
    }));
    progCell.appendChild(miniTrack);
    progCell.appendChild(CreateHtmlElement(doc, 'span', {}, `${node.ProgressPct}%`));
    progTd.appendChild(progCell);
    tr.appendChild(progTd);

    // 6. Assignee with initials avatar
    const assigneeTd = CreateHtmlElement(doc, 'td', { class: 'mj-gantt-wbs-td', role: 'gridcell' });
    if (node.Assignee) {
      const wrap = CreateHtmlElement(doc, 'span', { class: 'mj-gantt-assignee', title: node.Assignee });
      wrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-gantt-avatar', 'aria-hidden': 'true' }, this.getInitials(node.Assignee)));
      wrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-gantt-assignee-name' }, node.Assignee));
      assigneeTd.appendChild(wrap);
    } else {
      assigneeTd.textContent = '—';
    }
    tr.appendChild(assigneeTd);

    // 7. Baseline variance pill
    const varTd = CreateHtmlElement(doc, 'td', { class: 'mj-gantt-wbs-td mj-gantt-wbs-td--center', role: 'gridcell' });
    if (node.Variance) {
      const varCls =
        node.Variance.EndVarianceDays > 0
          ? 'mj-gantt-variance-pill--slip'
          : node.Variance.EndVarianceDays < 0
            ? 'mj-gantt-variance-pill--ahead'
            : 'mj-gantt-variance-pill--ontrack';
      varTd.appendChild(CreateHtmlElement(doc, 'span', {
        class: `mj-gantt-variance-pill ${varCls}`,
      }, node.Variance.Label));
    } else {
      varTd.textContent = '—';
    }
    tr.appendChild(varTd);
  }

  private renderSplitter(doc: Document): HTMLElement {
    const splitter = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-splitter',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': 'Resize task table pane',
      'aria-valuemin': String(MIN_SPLIT_WIDTH_PX),
      'aria-valuemax': String(MAX_SPLIT_WIDTH_PX),
      'aria-valuenow': String(this.splitPaneWidthPx),
      tabindex: '0',
      'data-mj-gantt-splitter': 'true',
    });

    this.Listen(splitter, 'pointerdown', (ev) => {
      ev.preventDefault();
      const startX = (ev as MouseEvent).clientX;
      const startWidth = this.splitPaneWidthPx;
      let latestWidth = startWidth;
      splitter.classList.add('mj-gantt-splitter--dragging');
      this.isDragging = true;
      this.hideTooltip();

      const onMove = (moveEv: Event): void => {
        const dx = (moveEv as MouseEvent).clientX - startX;
        latestWidth = Math.max(MIN_SPLIT_WIDTH_PX, Math.min(MAX_SPLIT_WIDTH_PX, Math.round(startWidth + dx)));
        if (this.bodyElement) {
          this.bodyElement.style.gridTemplateColumns = `${latestWidth}px ${SPLITTER_WIDTH_PX}px minmax(0, 1fr)`;
        }
        if (this.resourceLabelElement) {
          this.resourceLabelElement.style.width = `${latestWidth}px`;
        }
        splitter.setAttribute('aria-valuenow', String(latestWidth));
      };
      const cleanup = (): void => {
        splitter.classList.remove('mj-gantt-splitter--dragging');
        this.isDragging = false;
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', cleanup);
        if (this.activeDragCleanup === cleanup) this.activeDragCleanup = null;
      };
      const onUp = (): void => {
        cleanup();
        if (latestWidth !== this.splitPaneWidthPx) {
          this.SplitPaneWidthPx = latestWidth;
        }
      };

      this.cancelActiveDrag();
      this.activeDragCleanup = cleanup;
      doc.addEventListener('pointermove', onMove);
      doc.addEventListener('pointerup', onUp);
      doc.addEventListener('pointercancel', cleanup);
    });

    this.Listen(splitter, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key !== 'ArrowLeft' && ke.key !== 'ArrowRight') return;
      ke.preventDefault();
      const delta = ke.key === 'ArrowRight' ? SPLITTER_KEY_STEP_PX : -SPLITTER_KEY_STEP_PX;
      this.SplitPaneWidthPx = this.splitPaneWidthPx + delta;
      this.Announce(`Task table width set to ${this.splitPaneWidthPx} pixels.`);
    });

    return splitter;
  }

  private createSpacerRow(doc: Document, position: 'top' | 'bottom', heightPx: number): HTMLTableRowElement {
    const tr = CreateHtmlElement(doc, 'tr', {
      'aria-hidden': 'true',
      'data-mj-gantt-spacer': position,
      style: `height:${heightPx}px;`,
    });
    tr.appendChild(CreateHtmlElement(doc, 'td', {
      colspan: String(WBS_COLUMN_COUNT),
      style: `padding:0;border:0;height:${heightPx}px;`,
    }));
    return tr;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Right Synchronized SVG Timeline Pane & Two-Tier Header
  // ───────────────────────────────────────────────────────────────────────────

  private renderTimelinePane(
    doc: Document,
    windowed: readonly GanttWbsNode[],
    startIdx: number,
    totalRows: number,
    cpm: GanttCpmScheduleResult,
    allNodes: readonly GanttWbsNode[],
    scale: GanttViewportScale,
    header: GanttScaleHeader,
    recordMap: ReadonlyMap<string, DisplayRecord>,
    cpmTaskMap: ReadonlyMap<string, GanttCpmTaskResult>,
  ): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-timeline-pane',
      'data-mj-gantt-timeline': 'true',
      style: 'overflow-x:auto;',
    });

    // Two-tier sticky scale header (macro + micro ticks with anti-collision thinning)
    wrap.appendChild(this.renderScaleHeader(doc, header, scale.TotalWidthPx));

    const totalHeight = Math.max(this.rowHeightPx, totalRows * this.rowHeightPx);
    const canvasWrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-canvas-wrap',
      style: `width:${scale.TotalWidthPx}px;height:${totalHeight}px;`,
    });

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-gantt-svg',
      viewBox: `0 0 ${scale.TotalWidthPx} ${totalHeight}`,
      width: String(scale.TotalWidthPx),
      height: String(totalHeight),
      role: 'img',
      'aria-label': `${this.ariaLabel} Gantt schedule bars`,
      'data-mj-gantt-svg': 'true',
      'data-testid': 'mj-gantt-svg',
      'data-virtual-start': String(startIdx),
      'data-virtual-count': String(windowed.length),
    });

    svg.appendChild(this.createArrowMarkerDefs(doc));

    const calendar = this.getCalendar();
    this.drawNonWorkingBands(doc, svg, scale, totalHeight, calendar);
    this.drawVerticalGridLines(doc, svg, header, totalHeight);
    this.drawRowBackgrounds(doc, svg, windowed, startIdx, scale.TotalWidthPx);

    if (this.config.showTodayMarker && scale.TodayMarkerX !== null) {
      svg.appendChild(CreateSvgElement(doc, 'line', {
        class: 'mj-gantt-today-line',
        x1: String(scale.TodayMarkerX),
        y1: '0',
        x2: String(scale.TodayMarkerX),
        y2: String(totalHeight),
        stroke: 'var(--mj-display-gantt-today-line)',
        'stroke-width': '2',
        'pointer-events': 'none',
        'data-mj-today-marker': 'true',
      }));
    }

    const rowIndexMap = new Map<string, number>();
    this.lastVisibleNodes.forEach((n, i) => rowIndexMap.set(n.ID, i));
    const nodeMap = new Map(allNodes.map((n) => [n.ID, n]));
    const taskInputs = new Map(this.buildWbsInputs(this.records).map((t) => [t.ID, t]));

    const linksLayer = CreateSvgElement(doc, 'g', { class: 'mj-gantt-links', 'data-mj-gantt-links': 'true' });
    if (this.config.showDependencies) {
      this.drawDependencyLinks(doc, linksLayer, cpm, nodeMap, rowIndexMap, scale);
    }
    svg.appendChild(linksLayer);

    const barsLayer = CreateSvgElement(doc, 'g', { class: 'mj-gantt-bars', 'data-mj-gantt-bars': 'true' });
    windowed.forEach((node, offset) => {
      const globalRow = startIdx + offset;
      const rawRecord = recordMap.get(node.ID) ?? null;
      const cpmTask = cpmTaskMap.get(node.ID) ?? null;
      const rawTask = taskInputs.get(node.ID);
      const group = this.renderTaskBarGroup(
        doc,
        svg,
        linksLayer,
        node,
        globalRow,
        scale,
        rawTask,
        rawRecord,
        cpmTask,
      );
      barsLayer.appendChild(group);
    });
    svg.appendChild(barsLayer);

    if (this.config.showTodayMarker && scale.TodayMarkerX !== null) {
      const badgeGroup = CreateSvgElement(doc, 'g', { 'pointer-events': 'none' });
      badgeGroup.appendChild(CreateSvgElement(doc, 'rect', {
        class: 'mj-gantt-today-badge',
        x: String(Number((scale.TodayMarkerX - TODAY_BADGE_WIDTH_PX / 2).toFixed(2))),
        y: '2',
        width: String(TODAY_BADGE_WIDTH_PX),
        height: String(TODAY_BADGE_HEIGHT_PX),
        rx: '4',
        'pointer-events': 'none',
      }));
      badgeGroup.appendChild(CreateSvgElement(doc, 'text', {
        class: 'mj-gantt-today-badge-text',
        x: String(scale.TodayMarkerX),
        y: '12.5',
        'text-anchor': 'middle',
        'pointer-events': 'none',
      }, 'TODAY'));
      svg.appendChild(badgeGroup);
    }

    canvasWrap.appendChild(svg);
    wrap.appendChild(canvasWrap);
    return wrap;
  }

  private renderScaleHeader(doc: Document, header: GanttScaleHeader, totalWidthPx: number): HTMLElement {
    const headerEl = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-timeline-header',
      'data-mj-gantt-scale-header': 'true',
      style: `width:${totalWidthPx}px;`,
    });

    const topTier = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-header-tier',
      'data-mj-gantt-scale-tier': 'top',
    });
    for (const tick of header.TopTicks) {
      topTier.appendChild(CreateHtmlElement(doc, 'div', {
        class: `mj-gantt-header-tick${tick.IsCurrent ? ' mj-gantt-header-tick--current' : ''}`,
        style: `left:${tick.X}px;width:${tick.Width}px;`,
        title: tick.Label,
      }, tick.DisplayLabel));
    }
    headerEl.appendChild(topTier);

    const bottomTier = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-header-tier mj-gantt-header-tier--bottom',
      'data-mj-gantt-scale-tier': 'bottom',
    });
    for (const tick of header.BottomTicks) {
      bottomTier.appendChild(CreateHtmlElement(doc, 'div', {
        class: `mj-gantt-header-tick${tick.IsCurrent ? ' mj-gantt-header-tick--current' : ''}`,
        style: `left:${tick.X}px;width:${tick.Width}px;`,
        title: tick.Label,
      }, tick.DisplayLabel));
    }
    headerEl.appendChild(bottomTier);

    return headerEl;
  }

  private createArrowMarkerDefs(doc: Document): SVGDefsElement {
    const defs = CreateSvgElement(doc, 'defs');
    const variants: readonly { Suffix: string; ClassName: string }[] = [
      { Suffix: 'default', ClassName: 'mj-gantt-link-arrow' },
      { Suffix: 'critical', ClassName: 'mj-gantt-link-arrow mj-gantt-link-arrow--critical' },
      { Suffix: 'selected', ClassName: 'mj-gantt-link-arrow mj-gantt-link-arrow--selected' },
    ];
    for (const v of variants) {
      const marker = CreateSvgElement(doc, 'marker', {
        id: `${this.markerPrefix}-${v.Suffix}`,
        viewBox: '0 0 10 10',
        refX: '9',
        refY: '5',
        markerWidth: '6',
        markerHeight: '6',
        orient: 'auto-start-reverse',
      });
      marker.appendChild(CreateSvgElement(doc, 'path', {
        class: v.ClassName,
        d: 'M 0 1 L 10 5 L 0 9 z',
      }));
      defs.appendChild(marker);
    }
    return defs;
  }

  private drawNonWorkingBands(
    doc: Document,
    svg: SVGSVGElement,
    scale: GanttViewportScale,
    totalHeight: number,
    calendar: GanttWorkingCalendar,
  ): void {
    const bands = this.buildNonWorkingBands(scale, calendar);
    if (bands.length === 0) return;
    const bandGroup = CreateSvgElement(doc, 'g', { class: 'mj-gantt-bands' });
    for (const band of bands) {
      bandGroup.appendChild(CreateSvgElement(doc, 'rect', {
        class: band.Kind === 'holiday' ? 'mj-gantt-band--holiday' : 'mj-gantt-band--weekend',
        x: String(band.X),
        y: '0',
        width: String(band.Width),
        height: String(totalHeight),
        fill: 'var(--mj-display-gantt-holiday-bg)',
        'pointer-events': 'none',
        'data-nonworking-day': band.DateIso,
        'data-nonworking-kind': band.Kind,
      }));
    }
    svg.appendChild(bandGroup);
  }

  private drawVerticalGridLines(
    doc: Document,
    svg: SVGSVGElement,
    header: GanttScaleHeader,
    totalHeight: number,
  ): void {
    const linesGroup = CreateSvgElement(doc, 'g', { class: 'mj-gantt-grid-lines', 'pointer-events': 'none' });
    for (const tick of header.BottomTicks) {
      if (tick.X <= 0) continue;
      linesGroup.appendChild(CreateSvgElement(doc, 'line', {
        class: 'mj-gantt-col-line',
        x1: String(Number(tick.X.toFixed(2))),
        y1: '0',
        x2: String(Number(tick.X.toFixed(2))),
        y2: String(totalHeight),
        'pointer-events': 'none',
      }));
    }
    svg.appendChild(linesGroup);
  }

  private drawRowBackgrounds(
    doc: Document,
    svg: SVGSVGElement,
    windowed: readonly GanttWbsNode[],
    startIdx: number,
    totalWidthPx: number,
  ): void {
    const rowsGroup = CreateSvgElement(doc, 'g', { class: 'mj-gantt-rows' });
    windowed.forEach((node, offset) => {
      const globalRow = startIdx + offset;
      const y = globalRow * this.rowHeightPx;
      const isSelected = this.IsKeySelected(node.ID);
      const cls = [
        'mj-gantt-row-bg',
        globalRow % 2 === 1 ? 'mj-gantt-row-bg--alt' : '',
        isSelected ? 'mj-gantt-row-bg--selected' : '',
      ].filter(Boolean).join(' ');
      const bgRect = CreateSvgElement(doc, 'rect', {
        class: cls,
        x: '0',
        y: String(y),
        width: String(totalWidthPx),
        height: String(this.rowHeightPx),
      });
      this.Listen(bgRect, 'click', () => this.SelectItems([node.ID]));
      rowsGroup.appendChild(bgRect);

      rowsGroup.appendChild(CreateSvgElement(doc, 'line', {
        class: 'mj-gantt-row-line',
        x1: '0',
        y1: String(y + this.rowHeightPx),
        x2: String(totalWidthPx),
        y2: String(y + this.rowHeightPx),
        'pointer-events': 'none',
      }));
    });
    svg.appendChild(rowsGroup);
  }

  private drawDependencyLinks(
    doc: Document,
    layer: SVGGElement,
    cpm: GanttCpmScheduleResult,
    nodeMap: ReadonlyMap<string, GanttWbsNode>,
    rowIndexMap: ReadonlyMap<string, number>,
    scale: GanttViewportScale,
  ): void {
    const linkList = cpm.Links.length > 0 ? cpm.Links : this.links.map((l) => ({ ...l, IsCritical: false, SlackDays: 0 }));
    for (const link of linkList) {
      const pred = nodeMap.get(link.PredecessorID);
      const succ = nodeMap.get(link.SuccessorID);
      const r1 = rowIndexMap.get(link.PredecessorID);
      const r2 = rowIndexMap.get(link.SuccessorID);
      if (!pred || !succ || r1 === undefined || r2 === undefined) continue;

      const geom = this.buildDependencyBezierPath(link.Type, pred, r1, succ, r2, scale);
      const isCrit = Boolean(this.config.showCriticalPath && link.IsCritical);
      const isSelected = Boolean(this.selectedLinkId && IdsEqual(this.selectedLinkId, link.ID));
      const markerVariant = isSelected ? 'selected' : isCrit ? 'critical' : 'default';

      const linkGroup = CreateSvgElement(doc, 'g', {
        'data-mj-link-group': link.ID,
      });

      const hitPath = CreateSvgElement(doc, 'path', {
        class: 'mj-gantt-link-hit',
        d: geom.PathD,
      });
      this.Listen(hitPath, 'click', (e) => {
        e.stopPropagation();
        this.selectedLinkId = isSelected ? null : link.ID;
        this.Refresh();
      });
      linkGroup.appendChild(hitPath);

      const pathCls = [
        'mj-gantt-link-path',
        isCrit ? 'mj-gantt-link-path--critical' : '',
        isSelected ? 'mj-gantt-link-path--selected' : '',
      ].filter(Boolean).join(' ');
      const path = CreateSvgElement(doc, 'path', {
        class: pathCls,
        d: geom.PathD,
        fill: 'none',
        stroke: isCrit ? 'var(--mj-display-gantt-critical-link)' : 'var(--mj-display-graph-edge)',
        'stroke-width': isCrit ? '2.1' : '1.5',
        'marker-end': `url(#${this.markerPrefix}-${markerVariant})`,
        'data-link-id': link.ID,
        'data-link-type': link.Type,
        'data-critical': String(isCrit),
      });
      linkGroup.appendChild(path);

      const lagDays = link.LagDays ?? 0;
      if (link.Type !== 'FS' || lagDays !== 0) {
        const lagText = lagDays !== 0 ? `${lagDays > 0 ? '+' : ''}${lagDays}d` : '';
        linkGroup.appendChild(CreateSvgElement(doc, 'text', {
          class: 'mj-gantt-link-label',
          x: String(Number(geom.LabelX.toFixed(1))),
          y: String(Number(geom.LabelY.toFixed(1))),
          'text-anchor': 'middle',
          'pointer-events': 'none',
        }, `${link.Type}${lagText}`));
      }

      layer.appendChild(linkGroup);
    }
  }

  private renderTaskBarGroup(
    doc: Document,
    svg: SVGSVGElement,
    linksLayer: SVGGElement,
    node: GanttWbsNode,
    globalRow: number,
    scale: GanttViewportScale,
    rawTask: GanttWbsTaskInput | undefined,
    rawRecord: DisplayRecord | null,
    cpmTask: GanttCpmTaskResult | null,
  ): SVGGElement {
    const group = CreateSvgElement(doc, 'g', {
      class: 'mj-gantt-bar-group',
      'data-gantt-bar-group': node.ID,
      'data-critical': String(Boolean(this.config.showCriticalPath && node.IsCritical)),
      'data-summary': String(node.IsSummary),
      'data-milestone': String(node.IsMilestone),
    });

    this.Listen(group, 'pointerenter', (ev) => this.showTooltip(doc, ev as MouseEvent, node, rawRecord, cpmTask));
    this.Listen(group, 'pointermove', (ev) => this.positionTooltip(ev as MouseEvent));
    this.Listen(group, 'pointerleave', () => this.hideTooltip());

    if (this.ganttSlots.RenderTaskBar) {
      this.ganttSlots.RenderTaskBar(group, node, rawRecord);
      return group;
    }

    const rowTop = globalRow * this.rowHeightPx;
    const yCenter = rowTop + this.rowHeightPx / 2;
    const xStart = CalendarDayDelta(scale.WindowStart, node.StartDate) * scale.PixelsPerDay;
    const width = Math.max(MIN_BAR_WIDTH_PX, node.DurationDays * scale.PixelsPerDay);
    const isCrit = Boolean(this.config.showCriticalPath && node.IsCritical);

    // Baseline ghost bar
    if (this.config.showBaselines && rawTask?.BaselineStartDate && rawTask?.BaselineEndDate) {
      const bx = CalendarDayDelta(scale.WindowStart, rawTask.BaselineStartDate) * scale.PixelsPerDay;
      const bw = Math.max(MIN_BAR_WIDTH_PX, CalendarDayDelta(rawTask.BaselineStartDate, rawTask.BaselineEndDate) * scale.PixelsPerDay);
      group.appendChild(CreateSvgElement(doc, 'rect', {
        class: 'mj-gantt-baseline',
        x: String(Number(bx.toFixed(2))),
        y: String(Number((rowTop + this.rowHeightPx - BASELINE_BAR_HEIGHT_PX - 2).toFixed(2))),
        width: String(Number(bw.toFixed(2))),
        height: String(BASELINE_BAR_HEIGHT_PX),
        rx: '2.5',
        fill: 'var(--mj-display-gantt-baseline-bg)',
        'pointer-events': 'none',
        'data-baseline-for': node.ID,
      }));
    }

    if (node.IsMilestone) {
      const pts = `${xStart},${yCenter - MILESTONE_DIAMOND_HALF_PX} ${xStart + MILESTONE_DIAMOND_HALF_PX},${yCenter} ${xStart},${yCenter + MILESTONE_DIAMOND_HALF_PX} ${xStart - MILESTONE_DIAMOND_HALF_PX},${yCenter}`;
      const diamond = CreateSvgElement(doc, 'polygon', {
        class: `mj-gantt-milestone${isCrit ? ' mj-gantt-milestone--critical' : ''}`,
        points: pts,
        fill: isCrit ? 'var(--mj-display-gantt-critical-bg)' : 'var(--mj-display-gantt-milestone-bg)',
        'data-milestone-id': node.ID,
        role: 'img',
        'aria-label': `Milestone: ${node.Name}`,
      });
      this.Listen(diamond, 'click', (e) => {
        e.stopPropagation();
        this.SelectItems([node.ID]);
      });
      if (this.config.allowDragReschedule) {
        this.attachHorizontalDrag(doc, diamond, (deltaPx) => {
          const deltaDays = Math.round(deltaPx / Math.max(1e-6, scale.PixelsPerDay));
          if (deltaDays !== 0) {
            this.RescheduleTask(node.ID, AddDays(node.StartDate, deltaDays));
          }
        }, (deltaPx) => {
          group.setAttribute('transform', `translate(${deltaPx}, 0)`);
        });
      }
      group.appendChild(diamond);
      group.appendChild(CreateSvgElement(doc, 'text', {
        class: 'mj-gantt-bar-label mj-gantt-bar-label--outside',
        x: String(Number((xStart + MILESTONE_DIAMOND_HALF_PX + LABEL_OUTSIDE_GAP_PX).toFixed(2))),
        y: String(Number((yCenter + 4).toFixed(2))),
        'pointer-events': 'none',
      }, node.Name));
      return group;
    }

    if (node.IsSummary) {
      const sw = Math.max(MIN_SUMMARY_WIDTH_PX, width);
      const sy = yCenter - SUMMARY_BRACKET_HEIGHT_PX / 2;
      const bracketD = [
        `M ${xStart.toFixed(2)} ${sy.toFixed(2)}`,
        `L ${(xStart + sw).toFixed(2)} ${sy.toFixed(2)}`,
        `L ${(xStart + sw).toFixed(2)} ${(sy + SUMMARY_BRACKET_HEIGHT_PX).toFixed(2)}`,
        `L ${(xStart + sw - SUMMARY_BRACKET_CAP_PX).toFixed(2)} ${(sy + SUMMARY_BRACKET_BAR_PX).toFixed(2)}`,
        `L ${(xStart + SUMMARY_BRACKET_CAP_PX).toFixed(2)} ${(sy + SUMMARY_BRACKET_BAR_PX).toFixed(2)}`,
        `L ${xStart.toFixed(2)} ${(sy + SUMMARY_BRACKET_HEIGHT_PX).toFixed(2)}`,
        'Z',
      ].join(' ');
      const summaryPath = CreateSvgElement(doc, 'path', {
        class: `mj-gantt-summary-bar${isCrit ? ' mj-gantt-summary-bar--critical' : ''}`,
        d: bracketD,
        fill: isCrit ? 'var(--mj-display-gantt-critical-bg)' : 'var(--mj-display-gantt-summary-bg)',
        'data-gantt-bar-id': node.ID,
        'data-critical': String(isCrit),
        'aria-label': `Summary ${node.Name}: ${FormatIsoDateLocal(node.StartDate)} to ${FormatIsoDateLocal(node.EndDate)}, ${node.ProgressPct}% complete`,
      });
      this.Listen(summaryPath, 'click', (e) => {
        e.stopPropagation();
        this.SelectItems([node.ID]);
      });
      group.appendChild(summaryPath);

      if (node.ProgressPct > 0) {
        group.appendChild(CreateSvgElement(doc, 'rect', {
          class: 'mj-gantt-summary-progress',
          x: String(Number(xStart.toFixed(2))),
          y: String(Number(sy.toFixed(2))),
          width: String(Number(((sw * node.ProgressPct) / 100).toFixed(2))),
          height: String(SUMMARY_BRACKET_BAR_PX),
          rx: '2',
          fill: 'var(--mj-display-gantt-bar-progress-bg)',
          'pointer-events': 'none',
          'data-progress-for': node.ID,
        }));
      }

      group.appendChild(CreateSvgElement(doc, 'text', {
        class: 'mj-gantt-bar-label mj-gantt-bar-label--outside',
        x: String(Number((xStart + sw + LABEL_OUTSIDE_GAP_PX).toFixed(2))),
        y: String(Number((yCenter + 4).toFixed(2))),
        'pointer-events': 'none',
      }, `${node.Name} (${node.ProgressPct}%)`));
      return group;
    }

    // Standard task bar
    const barY = yCenter - BAR_HEIGHT_PX / 2;
    const barFill = isCrit ? 'var(--mj-display-gantt-critical-bg)' : 'var(--mj-display-gantt-bar-bg)';
    const bar = CreateSvgElement(doc, 'rect', {
      class: `mj-gantt-bar-rect${isCrit ? ' mj-gantt-bar-rect--critical' : ''}`,
      x: String(Number(xStart.toFixed(2))),
      y: String(Number(barY.toFixed(2))),
      width: String(Number(width.toFixed(2))),
      height: String(BAR_HEIGHT_PX),
      rx: String(BAR_CORNER_RADIUS_PX),
      fill: barFill,
      'data-gantt-bar-id': node.ID,
      'data-critical': String(isCrit),
      'aria-label': `${node.Name}: ${FormatIsoDateLocal(node.StartDate)} to ${FormatIsoDateLocal(node.EndDate)}, ${node.ProgressPct}% complete`,
    });
    this.Listen(bar, 'click', (e) => {
      e.stopPropagation();
      this.SelectItems([node.ID]);
    });
    if (this.config.allowDragReschedule) {
      this.attachHorizontalDrag(doc, bar, (deltaPx) => {
        const deltaDays = Math.round(deltaPx / Math.max(1e-6, scale.PixelsPerDay));
        if (deltaDays !== 0) {
          this.RescheduleTask(node.ID, AddDays(node.StartDate, deltaDays));
        }
      }, (deltaPx) => {
        group.setAttribute('transform', `translate(${deltaPx}, 0)`);
      });
    }
    group.appendChild(bar);

    if (node.ProgressPct > 0) {
      group.appendChild(CreateSvgElement(doc, 'rect', {
        class: 'mj-gantt-bar-progress',
        x: String(Number(xStart.toFixed(2))),
        y: String(Number(barY.toFixed(2))),
        width: String(Number(((width * node.ProgressPct) / 100).toFixed(2))),
        height: String(BAR_HEIGHT_PX),
        rx: String(BAR_CORNER_RADIUS_PX),
        fill: 'var(--mj-display-gantt-bar-progress-bg)',
        'pointer-events': 'none',
        'data-progress-for': node.ID,
      }));
    }

    // Inline bar label (inside when wide enough, outside right when narrow)
    const fitsInside = width >= node.Name.length * LABEL_CHAR_WIDTH_PX + LABEL_PADDING_PX;
    const labelX = fitsInside ? xStart + LABEL_OUTSIDE_GAP_PX : xStart + width + LABEL_OUTSIDE_GAP_PX;
    const labelCls = fitsInside
      ? `mj-gantt-bar-label${isCrit ? ' mj-gantt-bar-label--critical' : ''}`
      : 'mj-gantt-bar-label mj-gantt-bar-label--outside';
    group.appendChild(CreateSvgElement(doc, 'text', {
      class: labelCls,
      x: String(Number(labelX.toFixed(2))),
      y: String(Number((yCenter + 4).toFixed(2))),
      'pointer-events': 'none',
    }, node.Name));

    // Inline baseline variance indicator
    if (this.config.showBaselines && node.Variance && node.Variance.EndVarianceDays !== 0) {
      const varX = fitsInside
        ? xStart + width + VARIANCE_GAP_PX
        : xStart + width + LABEL_OUTSIDE_GAP_PX + node.Name.length * LABEL_CHAR_WIDTH_PX + VARIANCE_GAP_PX;
      const varCls = node.Variance.EndVarianceDays > 0
        ? 'mj-gantt-bar-variance--slip'
        : 'mj-gantt-bar-variance--ahead';
      group.appendChild(CreateSvgElement(doc, 'text', {
        class: `mj-gantt-bar-variance ${varCls}`,
        x: String(Number(varX.toFixed(2))),
        y: String(Number((yCenter + 4).toFixed(2))),
        'pointer-events': 'none',
      }, node.Variance.Label));
    }

    // Left & right edge drag-to-resize handles
    if (this.config.allowDragResize) {
      const leftResize = CreateSvgElement(doc, 'rect', {
        class: 'mj-gantt-resize-handle',
        x: String(Number((xStart - RESIZE_HANDLE_WIDTH_PX / 2).toFixed(2))),
        y: String(Number(barY.toFixed(2))),
        width: String(RESIZE_HANDLE_WIDTH_PX),
        height: String(BAR_HEIGHT_PX),
        rx: '2',
        fill: 'transparent',
        'data-gantt-resize-start-handle': node.ID,
        'aria-label': `Resize start date for ${node.Name}`,
      });
      this.attachHorizontalDrag(doc, leftResize, (deltaPx) => {
        const deltaDays = Math.round(deltaPx / Math.max(1e-6, scale.PixelsPerDay));
        if (deltaDays !== 0) {
          this.ResizeTaskStart(node.ID, AddDays(node.StartDate, deltaDays));
        }
      });
      group.appendChild(leftResize);

      const rightResize = CreateSvgElement(doc, 'rect', {
        class: 'mj-gantt-resize-handle',
        x: String(Number((xStart + width - RESIZE_HANDLE_WIDTH_PX / 2).toFixed(2))),
        y: String(Number(barY.toFixed(2))),
        width: String(RESIZE_HANDLE_WIDTH_PX),
        height: String(BAR_HEIGHT_PX),
        rx: '2',
        fill: 'transparent',
        'data-gantt-resize-handle': node.ID,
        'aria-label': `Resize duration for ${node.Name}`,
      });
      this.attachHorizontalDrag(doc, rightResize, (deltaPx) => {
        const deltaDays = Math.round(deltaPx / Math.max(1e-6, scale.PixelsPerDay));
        if (deltaDays !== 0) {
          this.ResizeTask(node.ID, AddDays(node.EndDate, deltaDays));
        }
      }, (deltaPx) => {
        bar.setAttribute('width', String(Number(Math.max(MIN_BAR_WIDTH_PX, width + deltaPx).toFixed(2))));
      });
      group.appendChild(rightResize);
    }

    // Progress drag handle
    if (this.canEditProgress()) {
      const progressX = xStart + (width * node.ProgressPct) / 100;
      const handleBottom = barY + BAR_HEIGHT_PX + 2;
      const pts = [
        `${progressX.toFixed(1)},${(handleBottom - PROGRESS_HANDLE_HEIGHT_PX).toFixed(1)}`,
        `${(progressX + PROGRESS_HANDLE_HALF_W_PX).toFixed(1)},${handleBottom.toFixed(1)}`,
        `${(progressX - PROGRESS_HANDLE_HALF_W_PX).toFixed(1)},${handleBottom.toFixed(1)}`,
      ].join(' ');
      const progressHandle = CreateSvgElement(doc, 'polygon', {
        class: 'mj-gantt-progress-handle',
        points: pts,
        'data-gantt-progress-handle': node.ID,
        'aria-label': `Adjust progress for ${node.Name}`,
      });
      this.attachHorizontalDrag(doc, progressHandle, (deltaPx) => {
        if (deltaPx === 0) return;
        const nextPct = Math.round(((progressX + deltaPx - xStart) / Math.max(1, width)) * 100);
        this.SetTaskProgress(node.ID, Math.max(0, Math.min(100, nextPct)));
      });
      group.appendChild(progressHandle);
    }

    // Dependency drag-to-link port
    if (this.config.allowLinkEditing) {
      const portX = xStart + width + LINK_HANDLE_OFFSET_PX;
      const linkHandle = CreateSvgElement(doc, 'circle', {
        class: 'mj-gantt-link-port',
        cx: String(Number(portX.toFixed(2))),
        cy: String(Number(yCenter.toFixed(2))),
        r: String(LINK_HANDLE_RADIUS_PX),
        'data-gantt-link-handle': node.ID,
        'aria-label': `Drag to link from ${node.Name}`,
      });
      this.attachLinkDrag(doc, svg, linksLayer, group, linkHandle, node.ID, portX, yCenter);
      group.appendChild(linkHandle);
    }

    return group;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Resource Load Histogram Drawer
  // ───────────────────────────────────────────────────────────────────────────

  private renderResourceLoadDrawer(
    doc: Document,
    buckets: readonly GanttResourceLoadBucket[],
    scale: GanttViewportScale,
  ): HTMLElement {
    const overAllocated = buckets.filter((b) => b.IsOverAllocated);
    const hasOver = overAllocated.length > 0;
    const strip = CreateHtmlElement(doc, 'div', {
      class: `mj-gantt-resource-strip${hasOver ? ' mj-gantt-resource-strip--over' : ''}`,
      role: 'region',
      'aria-label': 'Resource load summary',
      'data-mj-gantt-resource-load': 'true',
    });

    const labelPane = CreateHtmlElement(doc, 'div', {
      class: 'mj-gantt-resource-label',
      style: `width:${this.splitPaneWidthPx + SPLITTER_WIDTH_PX}px;`,
    });
    this.resourceLabelElement = labelPane;
    labelPane.appendChild(CreateHtmlElement(doc, 'strong', {}, 'Resource Load'));
    labelPane.appendChild(CreateHtmlElement(
      doc,
      'span',
      {},
      hasOver
        ? `${overAllocated.length} over-allocated resource day(s) detected.`
        : 'All resources within daily capacity.',
    ));
    strip.appendChild(labelPane);

    const scrollPane = CreateHtmlElement(doc, 'div', { class: 'mj-gantt-resource-scroll' });
    this.resourceScrollElement = scrollPane;
    const bars = this.buildResourceHistogramBars(buckets, scale);
    const histSvg = CreateSvgElement(doc, 'svg', {
      width: String(scale.TotalWidthPx),
      height: String(RESOURCE_STRIP_HEIGHT_PX),
      'aria-hidden': 'true',
      'data-mj-gantt-resource-svg': 'true',
    });

    // Capacity reference line
    const maxHours = Math.max(
      this.dailyCapacityHours,
      ...buckets.map((b) => b.AllocatedHours),
    );
    const capY = Math.max(
      4,
      RESOURCE_STRIP_HEIGHT_PX - Math.round((this.dailyCapacityHours / Math.max(1, maxHours)) * (RESOURCE_STRIP_HEIGHT_PX - 10)) - 4,
    );
    histSvg.appendChild(CreateSvgElement(doc, 'line', {
      class: 'mj-gantt-resource-capacity-line',
      x1: '0',
      y1: String(capY),
      x2: String(scale.TotalWidthPx),
      y2: String(capY),
    }));

    for (const bar of bars) {
      const rect = CreateSvgElement(doc, 'rect', {
        class: `mj-gantt-resource-bar${bar.IsOverAllocated ? ' mj-gantt-resource-bar--over' : ''}`,
        x: String(bar.X),
        y: String(bar.Y),
        width: String(bar.Width),
        height: String(bar.Height),
        rx: '2',
        'data-resource-date': bar.DateIso,
        'data-over-allocated': String(bar.IsOverAllocated),
      });
      rect.appendChild(CreateSvgElement(doc, 'title', {}, bar.Title));
      histSvg.appendChild(rect);
    }

    scrollPane.appendChild(histSvg);
    this.Listen(scrollPane, 'scroll', () => {
      this.scrollLeftPx = Math.max(0, scrollPane.scrollLeft);
      if (this.timelineElement && this.timelineElement.scrollLeft !== this.scrollLeftPx) {
        this.timelineElement.scrollLeft = this.scrollLeftPx;
      }
    });
    strip.appendChild(scrollPane);
    return strip;
  }

  private buildResourceHistogramBars(
    buckets: readonly GanttResourceLoadBucket[],
    scale: GanttViewportScale,
  ): GanttResourceHistogramBar[] {
    const byDay = new Map<string, { Hours: number; Over: boolean; Assignees: string[] }>();
    for (const b of buckets) {
      const entry = byDay.get(b.DateIso) ?? { Hours: 0, Over: false, Assignees: [] };
      entry.Hours = Number((entry.Hours + b.AllocatedHours).toFixed(1));
      entry.Over = entry.Over || b.IsOverAllocated;
      entry.Assignees.push(`${b.Assignee} (${b.AllocatedHours}h)`);
      byDay.set(b.DateIso, entry);
    }
    const maxHours = Math.max(
      this.dailyCapacityHours,
      ...Array.from(byDay.values()).map((d) => d.Hours),
    );
    const bars: GanttResourceHistogramBar[] = [];
    for (const [dateIso, info] of byDay.entries()) {
      const parsed = ParseGanttDate(dateIso);
      if (!parsed) continue;
      const x = Number((CalendarDayDelta(scale.WindowStart, parsed) * scale.PixelsPerDay).toFixed(2));
      const barH = Math.max(
        RESOURCE_BAR_MIN_HEIGHT_PX,
        Math.round((info.Hours / Math.max(1, maxHours)) * (RESOURCE_STRIP_HEIGHT_PX - 10)),
      );
      bars.push({
        Key: dateIso,
        DateIso: dateIso,
        X: x,
        Y: RESOURCE_STRIP_HEIGHT_PX - barH - 4,
        Width: Math.max(3, Number((scale.PixelsPerDay - 1).toFixed(2))),
        Height: barH,
        IsOverAllocated: info.Over,
        Title: `${dateIso}: ${info.Hours}h — ${info.Assignees.join(', ')}`,
      });
    }
    return bars;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Hover Tooltip (with Slot Hook Support)
  // ───────────────────────────────────────────────────────────────────────────

  private showTooltip(
    doc: Document,
    ev: MouseEvent,
    node: GanttWbsNode,
    record: DisplayRecord | null,
    cpmTask: GanttCpmTaskResult | null,
  ): void {
    if (this.isDragging || !this.tooltipElement) return;
    this.tooltipElement.textContent = '';

    const customRenderer = this.ganttSlots.RenderTooltip ?? this.slots.RenderTooltip;
    if (customRenderer && record) {
      customRenderer(this.tooltipElement, record, node);
    } else {
      this.tooltipElement.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-gantt-tooltip__name' }, node.Name));
      const metaParts = [
        `${this.formatShortDate(node.StartDate)} – ${this.formatShortDate(node.EndDate)}`,
        node.IsMilestone ? 'Milestone' : `${node.DurationDays}d`,
        `${node.ProgressPct}%`,
        node.Assignee ?? '',
      ].filter(Boolean);
      this.tooltipElement.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-gantt-tooltip__meta' }, metaParts.join(' · ')));

      if (node.Variance) {
        this.tooltipElement.appendChild(CreateHtmlElement(
          doc,
          'div',
          { class: 'mj-gantt-tooltip__variance' },
          `Baseline: ${node.Variance.Label}`,
        ));
      }
      if (node.IsCritical) {
        this.tooltipElement.appendChild(CreateHtmlElement(
          doc,
          'div',
          { class: 'mj-gantt-tooltip__critical' },
          'Critical path (0d slack)',
        ));
      } else if (cpmTask && Number.isFinite(cpmTask.TotalFloat)) {
        this.tooltipElement.appendChild(CreateHtmlElement(
          doc,
          'div',
          { class: 'mj-gantt-tooltip__float' },
          `Slack / Float: ${cpmTask.TotalFloat}d`,
        ));
      }
    }

    this.tooltipElement.hidden = false;
    this.positionTooltip(ev);
  }

  private positionTooltip(ev: MouseEvent): void {
    if (!this.tooltipElement || this.tooltipElement.hidden || !this.shellElement) return;
    const rect = this.shellElement.getBoundingClientRect();
    const maxX = Math.max(8, rect.width - TOOLTIP_MAX_WIDTH_PX);
    const x = Math.max(8, Math.min(maxX, ev.clientX - rect.left + TOOLTIP_OFFSET_PX));
    const y = Math.max(8, ev.clientY - rect.top + TOOLTIP_OFFSET_PX);
    this.tooltipElement.style.left = `${x}px`;
    this.tooltipElement.style.top = `${y}px`;
  }

  private hideTooltip(): void {
    if (this.tooltipElement) {
      this.tooltipElement.hidden = true;
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Two-Tier Scale Header & Geometry Helpers (Anti-Collision)
  // ───────────────────────────────────────────────────────────────────────────

  private buildNonWorkingBands(scale: GanttViewportScale, calendar: GanttWorkingCalendar): GanttNonWorkingBand[] {
    if (scale.PixelsPerDay < MIN_BAND_PX_PER_DAY) return [];
    const holidaySet = new Set((calendar.Holidays ?? []).map((h) => h.trim()).filter(Boolean));
    const totalDays = Math.min(MAX_RENDERED_BANDS, Math.max(0, CalendarDayDelta(scale.WindowStart, scale.WindowEnd)));
    const bands: GanttNonWorkingBand[] = [];
    for (let d = 0; d < totalDays; d++) {
      const day = AddDays(scale.WindowStart, d);
      const iso = FormatIsoDateLocal(day);
      const isHoliday = holidaySet.has(iso);
      if (isHoliday || !IsWorkingDay(day, calendar)) {
        bands.push({
          Key: `${iso}-${isHoliday ? 'h' : 'w'}`,
          DateIso: iso,
          X: Number((d * scale.PixelsPerDay).toFixed(2)),
          Width: Number(Math.max(1, scale.PixelsPerDay).toFixed(2)),
          Kind: isHoliday ? 'holiday' : 'weekend',
        });
      }
    }
    return bands;
  }

  private buildScaleHeaderTicks(scale: GanttViewportScale, today: Date): GanttScaleHeader {
    const start = StartOfDay(scale.WindowStart);
    const end = StartOfDay(scale.WindowEnd);
    const todayIso = FormatIsoDateLocal(StartOfDay(today));
    const effectiveZoom = this.resolveEffectiveHeaderZoom(scale);

    let rawHeader: GanttScaleHeader;
    switch (effectiveZoom) {
      case 'hour':
        rawHeader = this.buildHourHeader(start, end, scale, todayIso);
        break;
      case 'day':
        rawHeader = this.buildDayHeader(start, end, scale, todayIso);
        break;
      case 'week':
        rawHeader = this.buildWeekHeader(start, end, scale, todayIso);
        break;
      case 'month':
        rawHeader = this.buildMonthHeader(start, end, scale);
        break;
      case 'quarter':
        rawHeader = this.buildQuarterHeader(start, end, scale);
        break;
      case 'year':
      default:
        rawHeader = this.buildYearHeader(start, end, scale);
        break;
    }

    return {
      TopTicks: this.suppressCollidingTickLabels(rawHeader.TopTicks, MIN_TOP_TICK_LABEL_PX),
      BottomTicks: this.suppressCollidingTickLabels(rawHeader.BottomTicks, MIN_BOTTOM_TICK_LABEL_PX),
    };
  }

  private resolveEffectiveHeaderZoom(scale: GanttViewportScale): Exclude<GanttZoomLevel, 'fit_all'> {
    if (scale.ZoomLevel !== 'fit_all') return scale.ZoomLevel;
    if (scale.PixelsPerDay >= FIT_ALL_DAY_PX_THRESHOLD) return 'day';
    if (scale.PixelsPerDay >= FIT_ALL_WEEK_PX_THRESHOLD) return 'week';
    if (scale.PixelsPerDay >= FIT_ALL_MONTH_PX_THRESHOLD) return 'month';
    if (scale.PixelsPerDay >= FIT_ALL_QUARTER_PX_THRESHOLD) return 'quarter';
    return 'year';
  }

  private suppressCollidingTickLabels(ticks: readonly GanttScaleTick[], minWidthPx: number): GanttScaleTick[] {
    let lastLabeledRight = -Infinity;
    return ticks.map((tick) => {
      const estimatedLabelPx = Math.max(minWidthPx, tick.Label.length * LABEL_CHAR_WIDTH_PX + 8);
      const fitsWidth = tick.Width >= minWidthPx;
      const clearOfPrevious = tick.X >= lastLabeledRight;
      if (fitsWidth && clearOfPrevious) {
        lastLabeledRight = tick.X + Math.max(tick.Width, estimatedLabelPx);
        return { ...tick, DisplayLabel: tick.Label };
      }
      return { ...tick, DisplayLabel: '' };
    });
  }

  private buildHourHeader(start: Date, end: Date, scale: GanttViewportScale, todayIso: string): GanttScaleHeader {
    const topTicks: GanttScaleTick[] = [];
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.min(Math.floor(MAX_HOUR_TICKS / 24) + 1, Math.max(1, CalendarDayDelta(start, end)));
    const hourWidth = scale.PixelsPerDay / 24;
    for (let d = 0; d < totalDays; d++) {
      const day = AddDays(start, d);
      const dayIso = FormatIsoDateLocal(day);
      const x = d * scale.PixelsPerDay;
      const dayLabel = `${MONTH_SHORT[day.getMonth()]} ${day.getDate()}`;
      topTicks.push({
        Key: `d-${dayIso}`,
        Label: dayLabel,
        DisplayLabel: dayLabel,
        X: x,
        Width: scale.PixelsPerDay,
        IsCurrent: dayIso === todayIso,
      });
      for (let h = 0; h < 24; h += 2) {
        const hLabel = `${String(h).padStart(2, '0')}:00`;
        bottomTicks.push({
          Key: `h-${dayIso}-${h}`,
          Label: hLabel,
          DisplayLabel: hLabel,
          X: x + h * hourWidth,
          Width: hourWidth * 2,
        });
      }
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
  }

  private buildDayHeader(start: Date, end: Date, scale: GanttViewportScale, todayIso: string): GanttScaleHeader {
    const topTicks = this.buildMonthSpans(start, end, scale, true);
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.min(MAX_RENDERED_BANDS, Math.max(1, CalendarDayDelta(start, end)));
    for (let i = 0; i < totalDays; i++) {
      const cursor = AddDays(start, i);
      const iso = FormatIsoDateLocal(cursor);
      const label = `${WEEKDAY_SHORT[cursor.getDay()]} ${cursor.getDate()}`;
      bottomTicks.push({
        Key: `day-${iso}`,
        Label: label,
        DisplayLabel: label,
        X: i * scale.PixelsPerDay,
        Width: scale.PixelsPerDay,
        IsCurrent: iso === todayIso,
      });
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
  }

  private buildWeekHeader(start: Date, end: Date, scale: GanttViewportScale, todayIso: string): GanttScaleHeader {
    const topTicks = this.buildMonthSpans(start, end, scale, true);
    const bottomTicks: GanttScaleTick[] = [];
    const totalDays = Math.max(1, CalendarDayDelta(start, end));
    const offsetToMonday = (8 - start.getDay()) % 7;
    let cursor = start;
    let idx = 0;
    while (cursor < end && idx < MAX_RENDERED_BANDS) {
      const step = idx === 0 && offsetToMonday > 0 ? Math.min(offsetToMonday, totalDays) : 7;
      const next = AddDays(cursor, step);
      const clampedNext = next > end ? end : next;
      const spanDays = Math.max(1, CalendarDayDelta(cursor, clampedNext));
      const x = CalendarDayDelta(start, cursor) * scale.PixelsPerDay;
      const isCurrent = todayIso >= FormatIsoDateLocal(cursor) && todayIso < FormatIsoDateLocal(clampedNext);
      const label = `${MONTH_SHORT[cursor.getMonth()]} ${cursor.getDate()}`;
      bottomTicks.push({
        Key: `wk-${FormatIsoDateLocal(cursor)}`,
        Label: label,
        DisplayLabel: label,
        X: x,
        Width: spanDays * scale.PixelsPerDay,
        IsCurrent: isCurrent,
      });
      cursor = clampedNext;
      idx++;
    }
    return { TopTicks: topTicks, BottomTicks: bottomTicks };
  }

  private buildMonthHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    return {
      TopTicks: this.buildYearSpans(start, end, scale),
      BottomTicks: this.buildMonthSpans(start, end, scale, false),
    };
  }

  private buildQuarterHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    const bottomTicks: GanttScaleTick[] = [];
    let cursor = new Date(start.getFullYear(), Math.floor(start.getMonth() / 3) * 3, 1);
    while (cursor < end) {
      const next = new Date(cursor.getFullYear(), cursor.getMonth() + 3, 1);
      const segStart = cursor < start ? start : cursor;
      const segEnd = next > end ? end : next;
      const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
      if (span > 0) {
        const quarter = Math.floor(cursor.getMonth() / 3) + 1;
        const label = `Q${quarter}`;
        bottomTicks.push({
          Key: `q-${cursor.getFullYear()}-${quarter}`,
          Label: label,
          DisplayLabel: label,
          X: CalendarDayDelta(start, segStart) * scale.PixelsPerDay,
          Width: span * scale.PixelsPerDay,
        });
      }
      cursor = next;
    }
    return { TopTicks: this.buildYearSpans(start, end, scale), BottomTicks: bottomTicks };
  }

  private buildYearHeader(start: Date, end: Date, scale: GanttViewportScale): GanttScaleHeader {
    const years = this.buildYearSpans(start, end, scale);
    const quarters = this.buildQuarterHeader(start, end, scale).BottomTicks;
    const useQuartersOnBottom = quarters.length > 0 && quarters.some((q) => q.Width >= MIN_BOTTOM_TICK_LABEL_PX);
    return {
      TopTicks: years,
      BottomTicks: useQuartersOnBottom ? quarters : years,
    };
  }

  private buildMonthSpans(
    start: Date,
    end: Date,
    scale: GanttViewportScale,
    includeYear: boolean,
  ): GanttScaleTick[] {
    const ticks: GanttScaleTick[] = [];
    let cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    while (cursor < end) {
      const next = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
      const segStart = cursor < start ? start : cursor;
      const segEnd = next > end ? end : next;
      const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
      if (span > 0) {
        const label = includeYear
          ? `${MONTH_SHORT[cursor.getMonth()]} ${cursor.getFullYear()}`
          : MONTH_SHORT[cursor.getMonth()]!;
        ticks.push({
          Key: `mo-${cursor.getFullYear()}-${cursor.getMonth()}`,
          Label: label,
          DisplayLabel: label,
          X: CalendarDayDelta(start, segStart) * scale.PixelsPerDay,
          Width: span * scale.PixelsPerDay,
        });
      }
      cursor = next;
    }
    return ticks;
  }

  private buildYearSpans(start: Date, end: Date, scale: GanttViewportScale): GanttScaleTick[] {
    const ticks: GanttScaleTick[] = [];
    for (let y = start.getFullYear(); y <= end.getFullYear(); y++) {
      const yearStart = new Date(y, 0, 1);
      const yearEnd = new Date(y + 1, 0, 1);
      const segStart = yearStart < start ? start : yearStart;
      const segEnd = yearEnd > end ? end : yearEnd;
      const span = Math.max(0, CalendarDayDelta(segStart, segEnd));
      if (span > 0) {
        const label = String(y);
        ticks.push({
          Key: `yr-${y}`,
          Label: label,
          DisplayLabel: label,
          X: CalendarDayDelta(start, segStart) * scale.PixelsPerDay,
          Width: span * scale.PixelsPerDay,
        });
      }
    }
    return ticks;
  }

  private buildDependencyBezierPath(
    type: GanttDependencyType,
    pred: GanttWbsNode,
    predRowIdx: number,
    succ: GanttWbsNode,
    succRowIdx: number,
    scale: GanttViewportScale,
  ): { PathD: string; LabelX: number; LabelY: number } {
    const predStartPx = CalendarDayDelta(scale.WindowStart, pred.StartDate) * scale.PixelsPerDay;
    const predWidth = Math.max(MIN_BAR_WIDTH_PX, pred.DurationDays * scale.PixelsPerDay);
    const succStartPx = CalendarDayDelta(scale.WindowStart, succ.StartDate) * scale.PixelsPerDay;
    const succWidth = Math.max(MIN_BAR_WIDTH_PX, succ.DurationDays * scale.PixelsPerDay);

    const srcLeft = pred.IsMilestone ? predStartPx - MILESTONE_DIAMOND_HALF_PX : predStartPx;
    const srcRight = pred.IsMilestone ? predStartPx + MILESTONE_DIAMOND_HALF_PX : predStartPx + predWidth;
    const tgtLeft = succ.IsMilestone ? succStartPx - MILESTONE_DIAMOND_HALF_PX : succStartPx;
    const tgtRight = succ.IsMilestone ? succStartPx + MILESTONE_DIAMOND_HALF_PX : succStartPx + succWidth;

    const startX = type === 'FS' || type === 'FF' ? srcRight : srcLeft;
    const endX = type === 'FS' || type === 'SS' ? tgtLeft : tgtRight;
    const startDir = type === 'FS' || type === 'FF' ? 1 : -1;
    const endDir = type === 'FS' || type === 'SS' ? -1 : 1;

    const startY = predRowIdx * this.rowHeightPx + this.rowHeightPx / 2;
    const endY = succRowIdx * this.rowHeightPx + this.rowHeightPx / 2;
    const forwardGap = (endX - startX) * startDir;
    const shouldWrap =
      (type === 'FS' && endX <= startX + LINK_WRAP_THRESHOLD_PX) ||
      (type === 'SF' && endX >= startX - LINK_WRAP_THRESHOLD_PX) ||
      (startDir === 1 && endDir === -1 && forwardGap < LINK_WRAP_THRESHOLD_PX);

    if (!shouldWrap) {
      const handle = Math.max(LINK_ELBOW_PX, Math.min(LINK_MAX_HANDLE_PX, Math.abs(endX - startX) * 0.45 + 14));
      const cp1x = startX + startDir * handle;
      const cp2x = endX + endDir * handle;
      return {
        PathD: `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${cp1x.toFixed(1)} ${startY.toFixed(1)}, ${cp2x.toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`,
        LabelX: (startX + endX) / 2,
        LabelY: (startY + endY) / 2 - 4,
      };
    }

    const exitX = startX + startDir * LINK_ELBOW_PX;
    const entryX = endX + endDir * LINK_ELBOW_PX;
    const midY = startY + (endY >= startY ? this.rowHeightPx / 2 + 2 : -this.rowHeightPx / 2 - 2);
    const detourY = Math.abs(endY - startY) < this.rowHeightPx
      ? startY - this.rowHeightPx / 2 + LINK_WRAP_CLEARANCE_PX
      : midY;
    const pathD = [
      `M ${startX.toFixed(1)} ${startY.toFixed(1)}`,
      `L ${exitX.toFixed(1)} ${startY.toFixed(1)}`,
      `L ${exitX.toFixed(1)} ${detourY.toFixed(1)}`,
      `L ${entryX.toFixed(1)} ${detourY.toFixed(1)}`,
      `L ${entryX.toFixed(1)} ${endY.toFixed(1)}`,
      `L ${endX.toFixed(1)} ${endY.toFixed(1)}`,
    ].join(' ');
    return {
      PathD: pathD,
      LabelX: (exitX + entryX) / 2,
      LabelY: detourY - 4,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Accessible Fallback, Keyboard Nav, & Pointer Drag Interactions
  // ───────────────────────────────────────────────────────────────────────────

  private renderAccessibleTable(doc: Document, nodes: readonly GanttWbsNode[]): HTMLTableElement {
    const headers = ['Task', 'Start', 'End', 'Duration', 'Progress', 'Critical', 'Variance'];
    const rows = nodes.map((n) => [
      n.Name,
      FormatIsoDateLocal(n.StartDate),
      FormatIsoDateLocal(n.EndDate),
      `${n.DurationDays}d`,
      `${n.ProgressPct}%`,
      n.IsCritical ? 'Yes' : 'No',
      n.Variance?.Label ?? '—',
    ]);
    return BuildAccessibleDataTable(doc, `${this.ariaLabel} schedule table`, headers, rows);
  }

  private handleTaskKeydown(
    ev: KeyboardEvent,
    node: GanttWbsNode,
    rowElements: HTMLElement[],
    tr: HTMLElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    const calendar = this.getCalendar();
    if (ev.altKey && (ev.key === 'l' || ev.key === 'L')) {
      ev.preventDefault();
      if (!this.pendingLinkSourceId) {
        this.pendingLinkSourceId = node.ID;
        this.Announce(`Link source set to ${node.Name}. Press Alt+L on target task.`);
      } else if (!IdsEqual(this.pendingLinkSourceId, node.ID)) {
        const src = this.pendingLinkSourceId;
        this.pendingLinkSourceId = null;
        this.CreateLink(src, node.ID, 'FS', 0);
      } else {
        this.pendingLinkSourceId = null;
        this.Announce('Link creation canceled.');
      }
      return;
    }
    if (ev.altKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      ev.preventDefault();
      const step = ev.key === 'ArrowRight' ? 1 : -1;
      this.RescheduleTask(node.ID, AddWorkingDays(node.StartDate, step, calendar));
      return;
    }
    if (ev.shiftKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      ev.preventDefault();
      const step = ev.key === 'ArrowRight' ? 1 : -1;
      this.ResizeTask(node.ID, AddWorkingDays(node.EndDate, step, calendar));
      return;
    }
    if ((ev.key === 'e' || ev.key === 'E' || ev.key === 'Enter') && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      this.OpenTaskEditDialog(node.ID, tr);
      return;
    }
    if (ev.key === ']' || ev.key === '[') {
      if (!this.canEditProgress()) {
        this.Announce(`Progress editing is read-only for ${node.Name}.`);
        return;
      }
      ev.preventDefault();
      const step = ev.key === ']' ? KEYBOARD_PROGRESS_STEP_PCT : -KEYBOARD_PROGRESS_STEP_PCT;
      this.SetTaskProgress(node.ID, node.ProgressPct + step);
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      this.navigateGlobalRow(ev.key, node.ID, rowElements, tr);
      return;
    }
    if (ev.key === 'ArrowRight' && node.IsSummary && this.collapsedTaskIds.has(node.ID)) {
      ev.preventDefault();
      this.ToggleTaskCollapse(node.ID);
    } else if (ev.key === 'ArrowLeft' && node.IsSummary && !this.collapsedTaskIds.has(node.ID)) {
      ev.preventDefault();
      this.ToggleTaskCollapse(node.ID);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      this.SelectItems([node.ID]);
    }
  }

  private navigateGlobalRow(
    key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
    currentTaskId: string,
    rowElements: HTMLElement[],
    currentRow: HTMLElement,
  ): void {
    const total = this.lastVisibleNodes.length;
    if (total === 0) return;
    const globalIdx = this.lastVisibleNodes.findIndex((n) => IdsEqual(n.ID, currentTaskId));
    const currentIdx = globalIdx >= 0 ? globalIdx : 0;
    let targetIdx = currentIdx;
    if (key === 'ArrowDown') targetIdx = Math.min(total - 1, currentIdx + 1);
    else if (key === 'ArrowUp') targetIdx = Math.max(0, currentIdx - 1);
    else if (key === 'Home') targetIdx = 0;
    else if (key === 'End') targetIdx = total - 1;

    const targetNode = this.lastVisibleNodes[targetIdx];
    if (!targetNode) return;

    const targetTop = targetIdx * this.rowHeightPx;
    const targetBottom = targetTop + this.rowHeightPx;
    let nextScroll = this.scrollTopPx;
    if (targetTop < nextScroll) {
      nextScroll = targetTop;
    } else if (targetBottom > nextScroll + this.viewportHeightPx) {
      nextScroll = targetBottom - this.viewportHeightPx;
    }
    nextScroll = this.clampScrollTop(nextScroll);
    const nextWin = this.computeVisibleWindow(nextScroll, total);
    const windowChanged =
      nextWin.startIdx !== this.lastVisibleWindow.StartIndex ||
      nextWin.endIdx !== this.lastVisibleWindow.EndIndex ||
      targetIdx < this.lastVisibleWindow.StartIndex ||
      targetIdx >= this.lastVisibleWindow.EndIndex;

    if (windowChanged) {
      this.scrollTopPx = nextScroll;
      if (this.viewportElement) {
        this.viewportElement.scrollTop = nextScroll;
      }
      this.RequestFocusKey(targetNode.ID);
      this.Refresh();
      return;
    }

    const domIdx = rowElements.indexOf(currentRow);
    const delta = targetIdx - currentIdx;
    const targetDomIdx = domIdx + delta;
    if (targetDomIdx >= 0 && targetDomIdx < rowElements.length) {
      SetRovingTabIndex(rowElements, targetDomIdx);
      rowElements[targetDomIdx]?.focus();
    } else {
      MoveRovingFocus(rowElements, domIdx, delta);
    }
  }

  private attachHorizontalDrag(
    doc: Document,
    target: SVGElement,
    onCommit: (deltaPx: number) => void,
    onPreview?: (deltaPx: number) => void,
  ): void {
    this.Listen(target, 'pointerdown', (ev) => {
      ev.stopPropagation();
      const startX = (ev as MouseEvent).clientX;
      this.isDragging = true;
      this.hideTooltip();

      const onMove = (moveEv: Event): void => {
        if (onPreview) {
          onPreview((moveEv as MouseEvent).clientX - startX);
        }
      };
      const cleanup = (): void => {
        this.isDragging = false;
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', cleanup);
        if (this.activeDragCleanup === cleanup) this.activeDragCleanup = null;
      };
      const onUp = (upEv: Event): void => {
        const endX = (upEv as MouseEvent).clientX;
        cleanup();
        onCommit(endX - startX);
      };
      this.cancelActiveDrag();
      this.activeDragCleanup = cleanup;
      doc.addEventListener('pointermove', onMove);
      doc.addEventListener('pointerup', onUp);
      doc.addEventListener('pointercancel', cleanup);
    });
  }

  private attachLinkDrag(
    doc: Document,
    svg: SVGSVGElement,
    linksLayer: SVGGElement,
    barGroup: SVGGElement,
    handle: SVGElement,
    sourceTaskId: string,
    originX: number,
    originY: number,
  ): void {
    this.Listen(handle, 'pointerdown', (ev) => {
      ev.stopPropagation();
      this.isDragging = true;
      this.hideTooltip();
      barGroup.classList.add('mj-gantt-bar-group--linking');
      let previewPath: SVGPathElement | null = null;

      const onMove = (moveEv: Event): void => {
        const me = moveEv as MouseEvent;
        const rect = svg.getBoundingClientRect();
        const tx = me.clientX - rect.left;
        const ty = me.clientY - rect.top;
        if (!previewPath) {
          previewPath = CreateSvgElement(doc, 'path', { class: 'mj-gantt-link-path--preview' });
          linksLayer.appendChild(previewPath);
        }
        previewPath.setAttribute('d', `M ${originX.toFixed(1)} ${originY.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`);
      };
      const cleanup = (): void => {
        this.isDragging = false;
        barGroup.classList.remove('mj-gantt-bar-group--linking');
        previewPath?.remove();
        previewPath = null;
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', cleanup);
        if (this.activeDragCleanup === cleanup) this.activeDragCleanup = null;
      };
      const onUp = (upEv: Event): void => {
        cleanup();
        const dropTarget = upEv.target as Element | null;
        const targetId =
          dropTarget?.getAttribute?.('data-gantt-bar-id') ??
          dropTarget?.getAttribute?.('data-gantt-link-handle') ??
          dropTarget?.getAttribute?.('data-milestone-id') ??
          dropTarget?.getAttribute?.('data-task-id') ??
          null;
        if (targetId && !IdsEqual(sourceTaskId, targetId)) {
          this.CreateLink(sourceTaskId, targetId, 'FS', 0);
        }
      };
      this.cancelActiveDrag();
      this.activeDragCleanup = cleanup;
      doc.addEventListener('pointermove', onMove);
      doc.addEventListener('pointerup', onUp);
      doc.addEventListener('pointercancel', cleanup);
    });
  }

  private cancelActiveDrag(): void {
    if (this.activeDragCleanup) {
      this.activeDragCleanup();
      this.activeDragCleanup = null;
    }
    this.isDragging = false;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Virtualization, Model Projection, & Formatting Helpers
  // ───────────────────────────────────────────────────────────────────────────

  private computeVisibleWindow(scrollTopPx: number, totalRows: number): { startIdx: number; endIdx: number } {
    const startIdx = Math.max(0, Math.floor(scrollTopPx / this.rowHeightPx) - this.overscanRows);
    const visibleCount = Math.ceil(this.viewportHeightPx / this.rowHeightPx) + this.overscanRows * 2;
    const endIdx = Math.min(totalRows, startIdx + visibleCount);
    return { startIdx, endIdx };
  }

  private clampScrollTop(scrollTopPx: number): number {
    const totalHeight = this.lastVisibleNodes.length * this.rowHeightPx;
    const maxScroll = Math.max(0, totalHeight - this.viewportHeightPx);
    return Math.max(0, Math.min(maxScroll, scrollTopPx));
  }

  private computeProjectModel(records: readonly DisplayRecord[]): {
    Cpm: GanttCpmScheduleResult;
    WbsNodes: GanttWbsNode[];
    ResourceLoad: GanttResourceLoadBucket[];
  } {
    const calendar = this.getCalendar();
    const cpmInputs = this.buildCpmInputs(records, calendar);
    const cpm = GanttCpmEngine.ComputeSchedule(cpmInputs, this.links, calendar);
    const critSet = new Set(cpm.CriticalTaskIds);
    const wbsInputs = this.buildWbsInputs(records).map((t) => ({
      ...t,
      IsCritical: critSet.has(t.ID),
    }));
    const wbsNodes = GanttWbsEngine.ComputeRollups(wbsInputs);
    const resourceLoad = GanttWbsEngine.ComputeResourceLoad(wbsInputs, this.dailyCapacityHours, calendar);
    return { Cpm: cpm, WbsNodes: wbsNodes, ResourceLoad: resourceLoad };
  }

  private buildCpmInputs(records: readonly DisplayRecord[], calendar: GanttWorkingCalendar): GanttCpmTaskInput[] {
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    const titleField = this.config.titleField ?? 'Name';
    return records.map((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      const start = ParseGanttDate(rec[startField] as Date | string) ?? this.today;
      const end = ParseGanttDate(rec[endField] as Date | string) ?? start;
      const rawSpan = CalendarDayDelta(start, end);
      const workingDur = rawSpan <= 0 ? 0 : Math.max(1, CountWorkingDays(start, end, calendar));
      return {
        ID: id,
        Name: this.GetAllowedFieldText(rec, titleField, id),
        StartDate: start,
        DurationDays: workingDur,
      };
    });
  }

  private buildWbsInputs(records: readonly DisplayRecord[]): GanttWbsTaskInput[] {
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    const titleField = this.config.titleField ?? 'Name';
    const parentField = this.config.parentField ?? 'ParentID';
    const progressField = this.config.progressField ?? 'ProgressPct';
    const assigneeField = this.config.assigneeField ?? 'Assignee';
    const effortField = this.config.effortField ?? 'EffortHours';
    const baseStartField = this.config.baselineStartField ?? 'BaselineStartDate';
    const baseEndField = this.config.baselineEndField ?? 'BaselineEndDate';

    return records.map((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      const start = ParseGanttDate(rec[startField] as Date | string) ?? this.today;
      const end = ParseGanttDate(rec[endField] as Date | string) ?? start;
      const parentVal = parentField ? this.GetAllowedFieldValue(rec, parentField) : null;
      const baseStartVal = baseStartField ? this.GetAllowedFieldValue(rec, baseStartField) : null;
      const baseEndVal = baseEndField ? this.GetAllowedFieldValue(rec, baseEndField) : null;
      const progressVal = progressField ? this.GetAllowedFieldValue(rec, progressField) : null;
      const effortVal = effortField ? this.GetAllowedFieldValue(rec, effortField) : null;
      const assigneeVal = assigneeField ? this.GetAllowedFieldValue(rec, assigneeField) : null;
      return {
        ID: id,
        Name: this.GetAllowedFieldText(rec, titleField, id),
        ParentID: parentVal !== null && parentVal !== undefined && String(parentVal).trim() ? String(parentVal) : null,
        StartDate: start,
        EndDate: end < start ? start : end,
        BaselineStartDate: ParseGanttDate(baseStartVal as Date | string),
        BaselineEndDate: ParseGanttDate(baseEndVal as Date | string),
        ProgressPct: progressVal != null ? Number(progressVal) : 0,
        EffortHours: effortVal != null ? Number(effortVal) : 0,
        Assignee: assigneeVal != null && String(assigneeVal).trim() ? String(assigneeVal) : null,
      };
    });
  }

  private filterVisibleWbsNodes(nodes: readonly GanttWbsNode[]): GanttWbsNode[] {
    const byId = new Map(nodes.map((n) => [n.ID, n]));
    return nodes.filter((node) => {
      let cur = node.ParentID;
      while (cur) {
        if (this.collapsedTaskIds.has(cur)) return false;
        cur = byId.get(cur)?.ParentID ?? null;
      }
      return true;
    });
  }

  private applyCascadeDates(
    cascade: GanttCpmScheduleResult,
    movedTaskId: string,
    cascadedIds: string[],
  ): void {
    const startField = this.config.startDateField ?? 'StartDate';
    const endField = this.config.endDateField ?? 'EndDate';
    for (const taskRes of cascade.Tasks) {
      if (IdsEqual(taskRes.ID, movedTaskId)) continue;
      const idx = this.findTaskIndex(taskRes.ID);
      if (idx < 0) continue;
      const rec = this.records[idx]!;
      const oldStart = ParseGanttDate(rec[startField] as Date | string);
      if (!oldStart || CalendarDayDelta(oldStart, taskRes.EarlyStart) === 0) continue;
      this.records[idx] = {
        ...rec,
        [startField]: FormatIsoDateLocal(taskRes.EarlyStart),
        [endField]: FormatIsoDateLocal(taskRes.EarlyFinish),
      };
      cascadedIds.push(taskRes.ID);
    }
  }

  private findTaskIndex(taskId: string): number {
    return this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), taskId));
  }

  private canEditProgress(): boolean {
    if (this.config.progressField === null) return false;
    const fieldName = this.config.progressField ?? 'ProgressPct';
    if (this.IsFieldDenied(fieldName)) return false;
    const schemaField = this.schema?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    if (schemaField && schemaField.IsEditable === false) return false;
    return Boolean(
      this.config.allowDragReschedule ||
      this.config.allowDragResize ||
      this.config.allowLinkEditing,
    );
  }

  private getCalendar(): GanttWorkingCalendar {
    return {
      WorkingDays: this.config.workingDays ?? DEFAULT_WORKING_DAYS,
      Holidays: this.config.holidays ?? [],
    };
  }

  private formatShortDate(date: Date): string {
    return `${MONTH_SHORT[date.getMonth()]} ${date.getDate()}`;
  }

  private getInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
    return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
  }
}
