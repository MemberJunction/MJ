/**
 * Pure L1 Vanilla DOM Split-Pane Virtualized Gantt Controller (`MJGanttController`).
 *
 * **100% MJ-owned pure SVG/DOM engine — ZERO third-party Gantt libraries.**
 * Consumes L0 `GanttCpmEngine`, `GanttWbsEngine`, and `gantt-calendar.engine.ts`:
 * - Deterministic CPM forward/backward pass, float, & Critical Path highlighting
 * - `FS`/`SS`/`FF`/`SF` Bezier dependency connectors with lag/lead & cycle detection
 * - Cascade auto-scheduling honoring working days & holidays
 * - Multi-level WBS summary rollups (collapsible) + planned baseline ghost bars & variance
 * - Diamond milestones, live Today marker, weekend/holiday shading bands
 * - Optional resource load / over-allocation strip
 * - Virtualized viewport windowing (`RowHeightPx`, `ScrollTopPx`, `ViewportHeightPx`, `OverscanRows`)
 * - Full WCAG 2.1 AA keyboard equivalents:
 *   - `ArrowDown` / `ArrowUp` / `Home` / `End` task navigation
 *   - `ArrowRight` / `ArrowLeft` expand / collapse WBS summary task
 *   - `Alt+ArrowRight` / `Alt+ArrowLeft` reschedule focused task ±1 working day
 *   - `Shift+ArrowRight` / `Shift+ArrowLeft` resize focused task duration ±1 working day
 *   - `Alt+L` two-step keyboard dependency linking
 *   - Live-region announcements + screen-reader `<table>` fallback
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
import type { GanttViewConfigSpec, GanttZoomLevel } from '../types/display-config.js';
import { AddDays, CalendarDayDelta, FormatIsoDateLocal, StartOfDay } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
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
}

/** Computed snapshot of virtualized rows rendered inside the Gantt canvas. */
export interface GanttVisibleWindow {
  StartIndex: number;
  EndIndex: number;
  TotalRows: number;
}

const GANTT_ZOOM_ORDER: readonly GanttZoomLevel[] = ['hour', 'day', 'week', 'month', 'quarter', 'year'];
const DEFAULT_ROW_HEIGHT_PX = 36; // Balanced height for bar + baseline ghost + label
const DEFAULT_VIEWPORT_HEIGHT_PX = 480; // Default virtualized pane height
const DEFAULT_OVERSCAN_ROWS = 4; // Extra buffered rows above/below viewport
const DEFAULT_SPLIT_WIDTH_PX = 320; // Default left WBS table width
const BAR_HEIGHT_PX = 20; // Primary task bar height within row
const BASELINE_BAR_HEIGHT_PX = 6; // Baseline ghost bar height
const MIN_BAR_WIDTH_PX = 6; // Minimum interactive bar width in pixels
const MILESTONE_DIAMOND_HALF_PX = 7; // Half-diagonal of milestone diamond polygon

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

  private links: GanttDependencyLink[];
  private collapsedTaskIds: Set<string>;
  private zoomLevel: GanttZoomLevel;
  private splitPaneWidthPx: number;
  private rowHeightPx: number;
  private viewportHeightPx: number;
  private overscanRows: number;
  private scrollTopPx: number = 0;
  private today: Date;
  private pendingLinkSourceId: string | null = null;
  private lastCpmResult: GanttCpmScheduleResult | null = null;
  private lastWbsNodes: GanttWbsNode[] = [];
  private lastVisibleNodes: GanttWbsNode[] = [];
  private lastScale: GanttViewportScale | null = null;
  private lastResourceLoad: GanttResourceLoadBucket[] = [];
  private lastVisibleWindow: GanttVisibleWindow = { StartIndex: 0, EndIndex: 0, TotalRows: 0 };

  constructor(options: MJGanttControllerOptions = {}) {
    super(DEFAULT_GANTT_CONFIG, options);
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
    this.splitPaneWidthPx = Math.max(120, Math.min(1200, Math.round(value)));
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

  /** Sets virtual scroll offset in pixels and re-renders the visible row window. */
  public SetScrollTop(scrollTopPx: number): void {
    if (this.destroyed) return;
    this.scrollTopPx = Math.max(0, scrollTopPx);
    if (this.IsMounted) this.Refresh();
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
      this.Announce(`Reschedule canceled${before.CancelReason ? `: ${before.CancelReason}` : '.'}`);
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
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterLinkDelete', new AfterLinkDeleteEventArgs(this, linkId));
    this.Announce(`Deleted dependency link ${linkId}.`);
    return true;
  }

  /** Updates a task's completion percentage (`0..100`); cancelable via `BeforeTaskProgressChange`. */
  public SetTaskProgress(taskId: string, progressPct: number): boolean {
    if (this.destroyed) return false;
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

  public override ApplyState(state: Partial<GanttControllerState>): boolean {
    if (state.zoomLevel) this.zoomLevel = state.zoomLevel;
    if (state.collapsedTaskIds) this.collapsedTaskIds = new Set(state.collapsedTaskIds);
    if (typeof state.splitPaneWidthPx === 'number') this.splitPaneWidthPx = state.splitPaneWidthPx;
    return super.ApplyState(state);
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
    this.lastScale = GanttWbsEngine.ComputeViewportScale({
      ZoomLevel: this.zoomLevel,
      Tasks: model.WbsNodes,
      ViewportWidthPx: 800,
      Today: this.today,
    });

    const totalRows = this.lastVisibleNodes.length;
    const startIdx = Math.max(0, Math.floor(this.scrollTopPx / this.rowHeightPx) - this.overscanRows);
    const visibleCount = Math.ceil(this.viewportHeightPx / this.rowHeightPx) + this.overscanRows * 2;
    const endIdx = Math.min(totalRows, startIdx + visibleCount);
    this.lastVisibleWindow = { StartIndex: startIdx, EndIndex: endIdx, TotalRows: totalRows };

    const container = CreateHtmlElement(doc, 'div', {
      'data-mj-gantt': 'true',
      'data-zoom-level': this.zoomLevel,
      'data-has-cycle': String(model.Cpm.HasCycle),
      'aria-label': this.ariaLabel,
      style: `display:grid;grid-template-columns:${this.splitPaneWidthPx}px 1fr;`,
    });

    if (model.Cpm.HasCycle) {
      container.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert', 'data-mj-gantt-cycle-alert': 'true' }, model.Cpm.Error ?? 'Dependency cycle detected.'));
    }

    const windowed = this.lastVisibleNodes.slice(startIdx, endIdx);
    const rowElements: HTMLElement[] = [];
    container.appendChild(this.renderWbsPane(doc, windowed, startIdx, rowElements));
    container.appendChild(this.renderSvgTimelinePane(doc, windowed, startIdx, totalRows, model.Cpm, model.WbsNodes, this.lastScale));

    if (this.config.showResourceLoad && model.ResourceLoad.length > 0) {
      container.appendChild(this.renderResourceLoadStrip(doc, model.ResourceLoad));
    }

    container.appendChild(this.renderAccessibleTable(doc, model.WbsNodes));
    SetRovingTabIndex(rowElements, 0);
    content.appendChild(container);
  }

  private renderWbsPane(
    doc: Document,
    windowed: readonly GanttWbsNode[],
    startIdx: number,
    rowElements: HTMLElement[],
  ): HTMLElement {
    const table = CreateHtmlElement(doc, 'table', {
      role: 'treegrid',
      'aria-label': `${this.ariaLabel} task list`,
      'aria-rowcount': String(this.lastVisibleNodes.length),
      'data-mj-gantt-wbs': 'true',
    });
    const thead = doc.createElement('thead');
    const hRow = CreateHtmlElement(doc, 'tr', { role: 'row' });
    for (const h of ['Task', 'Dur', '%', 'Assignee', 'Variance']) {
      hRow.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col' }, h));
    }
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    windowed.forEach((node, offset) => {
      const isCollapsed = this.collapsedTaskIds.has(node.ID);
      const tr = CreateHtmlElement(doc, 'tr', {
        role: 'row',
        'aria-level': String(node.Depth + 1),
        'aria-rowindex': String(startIdx + offset + 1),
        ...(node.IsSummary ? { 'aria-expanded': String(!isCollapsed) } : {}),
        'aria-selected': String(this.IsKeySelected(node.ID)),
        'data-task-id': node.ID,
        'data-critical': String(node.IsCritical),
        'data-summary': String(node.IsSummary),
      });
      this.RegisterItemElement(node.ID, tr);

      const titleTd = CreateHtmlElement(doc, 'td', { role: 'gridcell' });
      if (node.IsSummary) {
        const toggleBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          'aria-expanded': String(!isCollapsed),
          'aria-label': `${isCollapsed ? 'Expand' : 'Collapse'} ${node.Name}`,
          'data-mj-gantt-toggle': node.ID,
        }, `${isCollapsed ? '▸' : '▾'} ${node.Name}`);
        this.Listen(toggleBtn, 'click', (e) => {
          e.stopPropagation();
          this.ToggleTaskCollapse(node.ID);
        });
        titleTd.appendChild(toggleBtn);
      } else {
        titleTd.textContent = node.Name;
      }
      tr.appendChild(titleTd);
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }, `${node.DurationDays}d`));
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }, `${node.ProgressPct}%`));
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }, node.Assignee ?? '—'));
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }, node.Variance?.Label ?? '—'));

      this.Listen(tr, 'click', () => this.SelectItems([node.ID]));
      this.Listen(tr, 'keydown', (ev) => this.handleTaskKeydown(ev as KeyboardEvent, node, rowElements, tr));
      rowElements.push(tr);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }

  private renderSvgTimelinePane(
    doc: Document,
    windowed: readonly GanttWbsNode[],
    startIdx: number,
    totalRows: number,
    cpm: GanttCpmScheduleResult,
    allNodes: readonly GanttWbsNode[],
    scale: GanttViewportScale,
  ): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'div', { 'data-mj-gantt-timeline': 'true' });
    const totalHeight = Math.max(this.rowHeightPx, totalRows * this.rowHeightPx);
    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: `0 0 ${scale.TotalWidthPx} ${totalHeight}`,
      role: 'img',
      'aria-label': `${this.ariaLabel} Gantt schedule bars`,
      'data-mj-gantt-svg': 'true',
      'data-virtual-start': String(startIdx),
      'data-virtual-count': String(windowed.length),
    });

    const calendar = this.getCalendar();
    this.drawHolidayBands(doc, svg, scale, totalHeight, calendar);

    if (this.config.showTodayMarker && scale.TodayMarkerX !== null) {
      svg.appendChild(CreateSvgElement(doc, 'line', {
        x1: String(scale.TodayMarkerX),
        y1: '0',
        x2: String(scale.TodayMarkerX),
        y2: String(totalHeight),
        stroke: 'var(--mj-display-gantt-today-line)',
        'stroke-width': '2',
        'data-mj-today-marker': 'true',
      }));
    }

    const rowIndexMap = new Map<string, number>();
    this.lastVisibleNodes.forEach((n, i) => rowIndexMap.set(n.ID, i));
    const nodeMap = new Map(allNodes.map((n) => [n.ID, n]));
    const taskInputs = new Map(this.buildWbsInputs(this.records).map((t) => [t.ID, t]));

    if (this.config.showDependencies) {
      this.drawDependencyLinks(doc, svg, cpm, nodeMap, rowIndexMap, scale);
    }

    windowed.forEach((node, offset) => {
      const globalRow = startIdx + offset;
      const yCenter = globalRow * this.rowHeightPx + this.rowHeightPx / 2;
      const xStart = CalendarDayDelta(scale.WindowStart, node.StartDate) * scale.PixelsPerDay;
      const width = Math.max(MIN_BAR_WIDTH_PX, node.DurationDays * scale.PixelsPerDay);
      const rawTask = taskInputs.get(node.ID);

      if (this.config.showBaselines && rawTask?.BaselineStartDate && rawTask?.BaselineEndDate) {
        const bx = CalendarDayDelta(scale.WindowStart, rawTask.BaselineStartDate) * scale.PixelsPerDay;
        const bw = Math.max(MIN_BAR_WIDTH_PX, CalendarDayDelta(rawTask.BaselineStartDate, rawTask.BaselineEndDate) * scale.PixelsPerDay);
        svg.appendChild(CreateSvgElement(doc, 'rect', {
          x: String(Number(bx.toFixed(2))),
          y: String(Number((yCenter + BAR_HEIGHT_PX / 2 + 1).toFixed(2))),
          width: String(Number(bw.toFixed(2))),
          height: String(BASELINE_BAR_HEIGHT_PX),
          fill: 'var(--mj-display-gantt-baseline-bg)',
          'data-baseline-for': node.ID,
        }));
      }

      if (node.IsMilestone) {
        const pts = `${xStart},${yCenter - MILESTONE_DIAMOND_HALF_PX} ${xStart + MILESTONE_DIAMOND_HALF_PX},${yCenter} ${xStart},${yCenter + MILESTONE_DIAMOND_HALF_PX} ${xStart - MILESTONE_DIAMOND_HALF_PX},${yCenter}`;
        svg.appendChild(CreateSvgElement(doc, 'polygon', {
          points: pts,
          fill: 'var(--mj-display-gantt-milestone-bg)',
          'data-milestone-id': node.ID,
          'aria-label': `Milestone: ${node.Name}`,
        }));
      } else {
        const isCrit = Boolean(this.config.showCriticalPath && node.IsCritical);
        const fill = node.IsSummary
          ? 'var(--mj-display-gantt-summary-bg)'
          : isCrit
            ? 'var(--mj-display-gantt-critical-bg)'
            : 'var(--mj-display-gantt-bar-bg)';
        const bar = CreateSvgElement(doc, 'rect', {
          x: String(Number(xStart.toFixed(2))),
          y: String(Number((yCenter - BAR_HEIGHT_PX / 2).toFixed(2))),
          width: String(Number(width.toFixed(2))),
          height: String(BAR_HEIGHT_PX),
          rx: '3',
          fill,
          'data-gantt-bar-id': node.ID,
          'data-critical': String(isCrit),
          'aria-label': `${node.Name}: ${FormatIsoDateLocal(node.StartDate)} to ${FormatIsoDateLocal(node.EndDate)}, ${node.ProgressPct}% complete`,
        });
        this.Listen(bar, 'click', () => this.SelectItems([node.ID]));
        svg.appendChild(bar);

        if (node.ProgressPct > 0) {
          svg.appendChild(CreateSvgElement(doc, 'rect', {
            x: String(Number(xStart.toFixed(2))),
            y: String(Number((yCenter - BAR_HEIGHT_PX / 2).toFixed(2))),
            width: String(Number(((width * node.ProgressPct) / 100).toFixed(2))),
            height: String(BAR_HEIGHT_PX),
            rx: '3',
            fill: 'var(--mj-display-gantt-bar-progress-bg)',
            'data-progress-for': node.ID,
          }));
        }
      }
    });

    wrap.appendChild(svg);
    return wrap;
  }

  private drawHolidayBands(
    doc: Document,
    svg: SVGSVGElement,
    scale: GanttViewportScale,
    totalHeight: number,
    calendar: GanttWorkingCalendar,
  ): void {
    const totalDays = Math.min(365, Math.max(0, CalendarDayDelta(scale.WindowStart, scale.WindowEnd)));
    for (let d = 0; d < totalDays; d++) {
      const day = AddDays(scale.WindowStart, d);
      if (!IsWorkingDay(day, calendar)) {
        svg.appendChild(CreateSvgElement(doc, 'rect', {
          x: String(Number((d * scale.PixelsPerDay).toFixed(2))),
          y: '0',
          width: String(Number(Math.max(1, scale.PixelsPerDay).toFixed(2))),
          height: String(totalHeight),
          fill: 'var(--mj-display-gantt-holiday-bg)',
          'data-nonworking-day': FormatIsoDateLocal(day),
        }));
      }
    }
  }

  private drawDependencyLinks(
    doc: Document,
    svg: SVGSVGElement,
    cpm: GanttCpmScheduleResult,
    nodeMap: ReadonlyMap<string, GanttWbsNode>,
    rowIndexMap: ReadonlyMap<string, number>,
    scale: GanttViewportScale,
  ): void {
    const linkList = cpm.Links.length > 0 ? cpm.Links : this.links.map((l) => ({ ...l, IsCritical: false }));
    for (const link of linkList) {
      const pred = nodeMap.get(link.PredecessorID);
      const succ = nodeMap.get(link.SuccessorID);
      const r1 = rowIndexMap.get(link.PredecessorID);
      const r2 = rowIndexMap.get(link.SuccessorID);
      if (!pred || !succ || r1 === undefined || r2 === undefined) continue;

      const x1 = CalendarDayDelta(scale.WindowStart, link.Type === 'SS' || link.Type === 'SF' ? pred.StartDate : pred.EndDate) * scale.PixelsPerDay;
      const y1 = r1 * this.rowHeightPx + this.rowHeightPx / 2;
      const x2 = CalendarDayDelta(scale.WindowStart, link.Type === 'FF' || link.Type === 'SF' ? succ.EndDate : succ.StartDate) * scale.PixelsPerDay;
      const y2 = r2 * this.rowHeightPx + this.rowHeightPx / 2;
      const cxOffset = Math.max(18, Math.abs(x2 - x1) * 0.4);
      const isCrit = Boolean(this.config.showCriticalPath && link.IsCritical);
      const path = CreateSvgElement(doc, 'path', {
        d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + cxOffset).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - cxOffset).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
        fill: 'none',
        stroke: isCrit ? 'var(--mj-display-gantt-critical-link)' : 'var(--mj-display-graph-edge)',
        'stroke-width': isCrit ? '2' : '1.25',
        'data-link-id': link.ID,
        'data-link-type': link.Type,
        'data-critical': String(isCrit),
      });
      svg.appendChild(path);
    }
  }

  private renderResourceLoadStrip(doc: Document, buckets: readonly GanttResourceLoadBucket[]): HTMLElement {
    const strip = CreateHtmlElement(doc, 'div', {
      role: 'region',
      'aria-label': 'Resource load summary',
      'data-mj-gantt-resource-load': 'true',
    });
    const overAllocated = buckets.filter((b) => b.IsOverAllocated);
    strip.textContent = overAllocated.length > 0
      ? `${overAllocated.length} over-allocated resource day(s) detected.`
      : 'All resources within daily capacity.';
    return strip;
  }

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
    if (!this.keyboardNavigation) return;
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
    const idx = rowElements.indexOf(tr);
    if (ev.key === 'ArrowDown') { ev.preventDefault(); MoveRovingFocus(rowElements, idx, 1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); MoveRovingFocus(rowElements, idx, -1); }
    else if (ev.key === 'Home') { ev.preventDefault(); SetRovingTabIndex(rowElements, 0); rowElements[0]?.focus(); }
    else if (ev.key === 'End') { ev.preventDefault(); SetRovingTabIndex(rowElements, rowElements.length - 1); rowElements[rowElements.length - 1]?.focus(); }
    else if (ev.key === 'ArrowRight' && node.IsSummary && this.collapsedTaskIds.has(node.ID)) {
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
    const resourceLoad = GanttWbsEngine.ComputeResourceLoad(wbsInputs, undefined, calendar);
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
        Name: String(rec[titleField] ?? id),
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
      const parentVal = parentField ? rec[parentField] : null;
      return {
        ID: id,
        Name: String(rec[titleField] ?? id),
        ParentID: parentVal !== null && parentVal !== undefined && String(parentVal).trim() ? String(parentVal) : null,
        StartDate: start,
        EndDate: end < start ? start : end,
        BaselineStartDate: baseStartField ? ParseGanttDate(rec[baseStartField] as Date | string) : null,
        BaselineEndDate: baseEndField ? ParseGanttDate(rec[baseEndField] as Date | string) : null,
        ProgressPct: progressField && rec[progressField] != null ? Number(rec[progressField]) : 0,
        EffortHours: effortField && rec[effortField] != null ? Number(rec[effortField]) : 0,
        Assignee: assigneeField && rec[assigneeField] != null ? String(rec[assigneeField]) : null,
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

  private getCalendar(): GanttWorkingCalendar {
    return {
      WorkingDays: this.config.workingDays ?? DEFAULT_WORKING_DAYS,
      Holidays: this.config.holidays ?? [],
    };
  }
}
