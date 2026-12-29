import type { TemplateRef } from '@angular/core';
import type { GanttBaselineVariance, GanttDependencyType, GanttResourceLoadBucket } from '@memberjunction/display-core';

export {
    GANTT_ZOOM_LEVEL_NAMES,
    GANTT_ZOOM_PERCENT,
    AfterZoomChangeEventArgs,
    BeforeZoomChangeEventArgs,
    CancellableGanttEventArgs,
    GanttZoomLevelFromPercent,
    GanttZoomPercent,
    IsGanttZoomLevelName,
    NextZoomInLevel,
    NextZoomOutLevel,
} from './gantt-zoom';
export type { GanttZoomLevelName } from './gantt-zoom';
export {
    AfterColumnResizeEventArgs,
    AfterGridResizeEventArgs,
    BeforeColumnResizeEventArgs,
    BeforeGridResizeEventArgs,
    ClampGanttGridWidth,
    GANTT_DEFAULT_GRID_WIDTH,
    GANTT_MAX_GRID_WIDTH,
    GANTT_MIN_GRID_WIDTH,
    SanitizeColumnWidths,
} from './gantt-layout';
export {
    BuildGanttTaskTooltipHtml,
    EscapeGanttHtml,
    GANTT_GRID_CELL_TOOLTIP_SELECTOR,
} from './gantt-tooltip';
export type { GanttTooltipFields } from './gantt-tooltip';
export {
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
} from './gantt-events';

/** Supported imperative export formats for {@link MjGanttChartComponent.Export}. */
export type GanttExportFormat = 'svg' | 'png' | 'csv' | 'json';

/** Semantic status tone used for WBS status pills. */
export type GanttStatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

/**
 * A single item (bar, summary bracket, or milestone) on the Gantt timeline.
 */
export interface GanttItemData<TData = unknown> {
    /** Unique identifier. */
    ID: string;
    /** Display name shown in the WBS grid and on the timeline bar. */
    Name: string;
    /** Start date for the bar. */
    StartDate: Date;
    /** End date for the bar. If omitted, `Duration` is used instead. */
    EndDate?: Date;
    /** Duration in days. Used when `EndDate` is not provided. */
    Duration?: number;
    /** Planned baseline start date for ghost bar rendering. */
    BaselineStartDate?: Date | null;
    /** Planned baseline end date for ghost bar and variance badge rendering. */
    BaselineEndDate?: Date | null;
    /** Completion percentage (0–100) or fraction (0–1) depending on {@link ProgressScale}. */
    Progress?: number;
    /**
     * Explicit scale for {@link Progress}:
     * - `'percent'`: `0..100` (e.g. `1` = `1%`, `100` = `100%`)
     * - `'fraction'`: `0..1` (e.g. `0.01` = `1%`, `1` = `100%`)
     * When omitted, values strictly between `0` and `1` are treated as fractions and values `>= 1` as percentages (`0..100`).
     */
    ProgressScale?: 'percent' | 'fraction';
    /** Parent item ID for multi-level WBS tree hierarchy. Omit for top-level items. */
    ParentID?: string;
    /** Whether this item's children are expanded in the WBS tree. Default: true. */
    Open?: boolean;
    /** Optional bar fill color (CSS color or `--mj-*` CSS custom property). */
    Color?: string;
    /** Gantt item rendering type: standard `'task'`, summary `'project'`, or diamond `'milestone'`. */
    Type?: 'task' | 'project' | 'milestone';
    /** When true, prevents drag/resize/progress edits on this item even when the chart is editable. */
    ReadOnly?: boolean;
    /** Optional assignee display name for avatar chips and resource load strip. */
    Assignee?: string | null;
    /** Optional assignee avatar image URL. */
    AssigneeAvatarUrl?: string | null;
    /** Optional status badge text. */
    Status?: string | null;
    /** Optional semantic status tone driving `--mj-status-*` pill styling. */
    StatusTone?: GanttStatusTone;
    /** Optional total effort hours used for WBS rollup and daily resource load. */
    EffortHours?: number;
    /** Optional explicit daily hours allocation override for resource load strip. */
    DailyHours?: number;
    /** Optional minimum start date constraint respected by CPM auto-scheduling. */
    ConstraintMinStart?: Date | null;
    /** Optional extra field map readable by custom columns. */
    CustomFields?: Record<string, string | number | boolean | null | undefined>;
    /** Arbitrary strongly typed consumer payload passed through with events. */
    Data?: TData;
}

/** A dependency link (curved Bezier arrow) between two Gantt items. */
export interface GanttLinkData {
    /** Unique identifier for this link. */
    ID: string;
    /** ID of the source (predecessor) item. */
    SourceID: string;
    /** ID of the target (successor) item. */
    TargetID: string;
    /** Dependency type. Default: `'FS'` (Finish-to-Start). */
    Type?: GanttDependencyType;
    /** Optional lag (`> 0`) or lead (`< 0`) in working days. */
    LagDays?: number;
}

/** Built-in column rendering kinds supported by the pure L1A WBS grid. */
export type GanttColumnKind =
    | 'tree'
    | 'text'
    | 'date'
    | 'duration'
    | 'progress'
    | 'status'
    | 'assignee'
    | 'effort'
    | 'variance'
    | 'custom';

/** Legacy-compatible cell template object passed to `GanttColumnDef.Template`. */
export interface GanttColumnTemplateItem {
    id: string;
    text: string;
    start_date: Date;
    end_date: Date;
    duration: number;
    progress: number;
    parent: string | number;
    open: boolean;
    type: 'task' | 'project' | 'milestone';
    status?: string | null;
    assignee?: string | null;
    effort?: number;
    variance?: string | null;
    critical?: boolean;
    totalFloat?: number;
    item: GanttItemData;
}

/** Template context provided to Angular `TemplateRef` custom cell slots. */
export interface GanttCellTemplateContext {
    $implicit: GanttComputedRow;
    Row: GanttComputedRow;
    Item: GanttItemData;
    Column: GanttColumnDef;
}

/** Defines a column in the collapsible left WBS grid. */
export interface GanttColumnDef {
    /** Column key (e.g. `'text'`, `'status'`, `'assignee'`, `'start_date'`, `'duration'`, `'progress'`, `'effort'`, `'variance'`). */
    Name: string;
    /** Display label for the column header. */
    Label: string;
    /** Optional built-in renderer kind (inferred automatically from `Name` / `Tree` when omitted). */
    Kind?: GanttColumnKind;
    /** Column width in pixels. Use `'*'` for flexible fill width. */
    Width?: number | string;
    /** Allow the user to drag the column border. Default follows `EnableColumnResize`. */
    Resize?: boolean;
    /** Text alignment. */
    Align?: 'left' | 'center' | 'right';
    /** Show as tree column with indentation and expand/collapse chevron. */
    Tree?: boolean;
    /** Custom string formatter for cell rendering (kept compatible with legacy callers). */
    Template?: (item: GanttColumnTemplateItem) => string;
    /** Optional Angular `TemplateRef` slot overriding cell markup with zero MJ coupling. */
    CellTemplate?: TemplateRef<GanttCellTemplateContext>;
}

/** Computed visible row produced by the L0 WBS rollup + CPM engine. */
export interface GanttComputedRow {
    ID: string;
    Item: GanttItemData;
    Name: string;
    ParentID: string | null;
    Depth: number;
    RowIndex: number;
    VisibleChildIndex: number;
    SiblingCount: number;
    HasChildren: boolean;
    IsExpanded: boolean;
    IsSummary: boolean;
    IsMilestone: boolean;
    StartDate: Date;
    EndDate: Date;
    BaselineStartDate: Date | null;
    BaselineEndDate: Date | null;
    DurationDays: number;
    ProgressPct: number;
    EffortHours: number;
    Assignee: string | null;
    AssigneeAvatarUrl: string | null;
    Status: string | null;
    StatusTone: GanttStatusTone;
    IsCritical: boolean;
    TotalFloat: number;
    FreeFloat: number;
    Variance: GanttBaselineVariance | null;
    Color: string | null;
    ReadOnly: boolean;
    DependencySummary: string;
    BarX: number;
    BarWidth: number;
    BaselineX: number | null;
    BaselineWidth: number | null;
    DiamondX: number | null;
}

/** Computed curved Bezier dependency arrow positioned in canvas coordinates. */
export interface GanttComputedLink {
    ID: string;
    SourceID: string;
    TargetID: string;
    Type: GanttDependencyType;
    LagDays: number;
    IsCritical: boolean;
    SlackDays: number;
    PathD: string;
    LabelX: number;
    LabelY: number;
    Label: string;
    Link: GanttLinkData;
}

/** Summary metrics surfaced in the Gantt toolbar, status bar, and screen-reader description. */
export interface GanttScheduleSummary {
    TotalTasks: number;
    SummaryCount: number;
    MilestoneCount: number;
    CriticalTaskCount: number;
    LinkCount: number;
    OverAllocatedBucketCount: number;
    HasCycle: boolean;
    CycleError: string | null;
    ProjectDurationWorkingDays: number;
    ResourceBuckets: GanttResourceLoadBucket[];
}

/** Event emitted when an item is clicked on the Gantt chart. */
export interface GanttItemClickedEvent {
    /** The item that was clicked. */
    Item: GanttItemData;
}

/** Event emitted when an item is changed via drag, resize, or keyboard editing. */
export interface GanttItemChangedEvent {
    /** The item that was changed. */
    Item: GanttItemData;
    /** New start date after the change. */
    NewStartDate: Date;
    /** New end date after the change. */
    NewEndDate: Date;
    /** New duration in days after the change. */
    NewDuration: number;
}

const GANTT_MS_PER_DAY = 86_400_000; // Time invariant: milliseconds per calendar day

/**
 * Computes the Gantt display duration (in whole days) for a `[startDate, endDate]` span:
 * - Midnight end dates (e.g. date-only `Jun 1 00:00` → `Jun 3 00:00`) are treated as exclusive
 *   (`calendarDayDiff = 2` → duration `2`).
 * - Non-midnight end dates (e.g. `Jun 1 09:30` → `Jun 1 10:15` or `Jun 1 09:30` → `Jun 2 10:15`)
 *   include the partial end day (`calendarDayDiff + 1`, so same-day = `1`, next-day = `2`).
 * - Any zero or negative span clamps to `1`.
 */
export function ComputeGanttDisplayDurationDays(startDate: Date, endDate: Date): number {
    const startUtc = Date.UTC(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const endUtc = Date.UTC(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    const calendarDayDiff = Math.round((endUtc - startUtc) / GANTT_MS_PER_DAY);
    const endHasTimeOfDay =
        endDate.getHours() !== 0 ||
        endDate.getMinutes() !== 0 ||
        endDate.getSeconds() !== 0 ||
        endDate.getMilliseconds() !== 0;
    if (calendarDayDiff <= 0) {
        return 1;
    }
    return endHasTimeOfDay ? calendarDayDiff + 1 : calendarDayDiff;
}

/** Normalizes progress input to an integer percentage `0..100`. */
export function NormalizeGanttProgressPct(
    rawProgress: number | undefined,
    scale?: 'percent' | 'fraction',
): number {
    if (typeof rawProgress !== 'number' || !Number.isFinite(rawProgress) || rawProgress <= 0) {
        return 0;
    }
    const pct =
        scale === 'percent'
            ? rawProgress
            : scale === 'fraction'
              ? rawProgress * 100
              : rawProgress > 0 && rawProgress < 1
                ? rawProgress * 100
                : rawProgress;
    return Math.max(0, Math.min(100, Math.round(pct)));
}
