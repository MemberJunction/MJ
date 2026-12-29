import {
    AddDays,
    AddWorkingDays,
    CountWorkingDays,
    GanttCpmEngine,
    GanttWbsEngine,
    StartOfDay,
    type GanttCpmTaskInput,
    type GanttDependencyLink,
    type GanttViewportScale,
    type GanttWbsNode,
    type GanttWbsTaskInput,
    type GanttWorkingCalendar,
    type GanttZoomLevel,
} from '@memberjunction/display-core';
import { GanttIdsEqual, GanttNormalizeIdKey } from './gantt-id.util';
import { BuildDependencyBezierPath, DateToGanttX } from './gantt-svg.helper';
import {
    ComputeGanttDisplayDurationDays,
    NormalizeGanttProgressPct,
    type GanttComputedLink,
    type GanttComputedRow,
    type GanttItemData,
    type GanttLinkData,
    type GanttScheduleSummary,
} from './gantt.models';

/** Input snapshot consumed by {@link BuildGanttViewModel}. */
export interface GanttViewModelParams {
    Items: readonly GanttItemData[];
    Links: readonly GanttLinkData[];
    ZoomLevel: GanttZoomLevel;
    ViewportWidthPx: number;
    RowHeight: number;
    Calendar?: GanttWorkingCalendar | null;
    DailyCapacityHours: number;
    CollapsedIds: ReadonlySet<string>;
    AutoSchedule: boolean;
    Today: Date;
}

/** Complete projected view model powering the virtualized split-pane Gantt canvas. */
export interface GanttViewModelResult {
    AllNodes: GanttWbsNode[];
    VisibleRows: GanttComputedRow[];
    Links: GanttComputedLink[];
    Scale: GanttViewportScale;
    Summary: GanttScheduleSummary;
}

const MIN_BAR_WIDTH_PX = 10; // Minimum clickable horizontal bar width at macro zoom levels

/**
 * Resolves an item's effective start and exclusive end calendar dates.
 * Non-milestone items always normalize EndDate to `AddDays(StartOfDay(start), ComputeGanttDisplayDurationDays(start, end))`
 * so both date-only exclusive-midnight spans and timed inclusive spans stay aligned with consumers.
 */
export function ResolveItemDates(item: GanttItemData): { StartDate: Date; EndDate: Date; IsMilestone: boolean } {
    const start = item.StartDate instanceof Date ? item.StartDate : new Date(item.StartDate);
    const safeStart = Number.isNaN(start.getTime()) ? StartOfDay(new Date()) : StartOfDay(start);
    if (item.Type === 'milestone') {
        return { StartDate: safeStart, EndDate: safeStart, IsMilestone: true };
    }
    if (item.EndDate) {
        const end = item.EndDate instanceof Date ? item.EndDate : new Date(item.EndDate);
        if (!Number.isNaN(end.getTime())) {
            const dur = ComputeGanttDisplayDurationDays(start, end);
            return { StartDate: safeStart, EndDate: AddDays(safeStart, dur), IsMilestone: false };
        }
    }
    const dur = Math.max(0, Math.round(item.Duration ?? 1));
    return { StartDate: safeStart, EndDate: AddDays(safeStart, dur), IsMilestone: dur === 0 };
}

/**
 * Derives a CPM working-day duration for a task given its normalized `[startDate, endDate)` span
 * and active working calendar. Milestones always return `0`; non-milestone tasks clamp to at least `1`
 * so weekend-only spans never silently collapse into milestones.
 */
export function ComputeCpmDurationWorkingDays(
    startDate: Date,
    endDate: Date,
    isMilestone: boolean,
    calendar?: GanttWorkingCalendar | null,
): number {
    if (isMilestone) {
        return 0;
    }
    return Math.max(1, CountWorkingDays(startDate, endDate, calendar));
}

/**
 * Computes the exclusive end date for a scheduled CPM task.
 * Milestones return `earlyStart`; non-milestone tasks end the calendar day after their final working day
 * (`AddDays(AddWorkingDays(earlyStart, Math.max(1, durationDays) - 1, calendar), 1)`), keeping
 * Friday-ending tasks at Saturday `00:00` instead of skipping across the weekend to Monday.
 */
export function ComputeExclusiveTaskEndDate(
    earlyStart: Date,
    durationDays: number,
    isMilestone: boolean,
    calendar?: GanttWorkingCalendar | null,
): Date {
    if (isMilestone) {
        return earlyStart;
    }
    return AddDays(AddWorkingDays(earlyStart, Math.max(1, durationDays) - 1, calendar), 1);
}

/**
 * Pure projection pipeline combining L0 `GanttCpmEngine` and `GanttWbsEngine`
 * to compute critical paths, float, WBS summary rollups, baseline variances,
 * resource load buckets, virtualizable visible rows, and curved Bezier link paths.
 */
export function BuildGanttViewModel(params: GanttViewModelParams): GanttViewModelResult {
    const itemByKey = new Map<string, GanttItemData>();
    const childKeySet = new Set<string>();
    for (const item of params.Items) {
        itemByKey.set(GanttNormalizeIdKey(item.ID), item);
    }
    for (const item of params.Items) {
        if (item.ParentID && !GanttIdsEqual(item.ParentID, item.ID) && itemByKey.has(GanttNormalizeIdKey(item.ParentID))) {
            childKeySet.add(GanttNormalizeIdKey(item.ParentID));
        }
    }

    const cpmInputs: GanttCpmTaskInput[] = [];
    for (const item of params.Items) {
        const key = GanttNormalizeIdKey(item.ID);
        if (childKeySet.has(key) || item.Type === 'project') {
            continue;
        }
        const dates = ResolveItemDates(item);
        const durDays = ComputeCpmDurationWorkingDays(dates.StartDate, dates.EndDate, dates.IsMilestone, params.Calendar);
        cpmInputs.push({
            ID: item.ID,
            Name: item.Name,
            StartDate: dates.StartDate,
            DurationDays: durDays,
            ConstraintMinStart: item.ConstraintMinStart ?? null,
        });
    }

    const linkInputs: GanttDependencyLink[] = params.Links.map((l) => ({
        ID: l.ID,
        PredecessorID: l.SourceID,
        SuccessorID: l.TargetID,
        Type: l.Type ?? 'FS',
        LagDays: l.LagDays ?? 0,
    }));

    const cpm = GanttCpmEngine.ComputeSchedule(cpmInputs, linkInputs, params.Calendar);
    const cpmByKey = new Map(cpm.Tasks.map((t) => [GanttNormalizeIdKey(t.ID), t]));
    const cpmLinkById = new Map(cpm.Links.map((l) => [l.ID, l]));

    const wbsInputs: GanttWbsTaskInput[] = params.Items.map((item) => {
        const dates = ResolveItemDates(item);
        const cpmTask = cpmByKey.get(GanttNormalizeIdKey(item.ID));
        const useScheduled = params.AutoSchedule && !cpm.HasCycle && cpmTask !== undefined;
        const startDate = useScheduled ? cpmTask.EarlyStart : dates.StartDate;
        const endDate = useScheduled
            ? ComputeExclusiveTaskEndDate(cpmTask.EarlyStart, cpmTask.DurationDays, cpmTask.IsMilestone, params.Calendar)
            : dates.EndDate;
        return {
            ID: item.ID,
            Name: item.Name,
            ParentID: item.ParentID ?? null,
            StartDate: startDate,
            EndDate: endDate,
            BaselineStartDate: item.BaselineStartDate ?? null,
            BaselineEndDate: item.BaselineEndDate ?? null,
            ProgressPct: NormalizeGanttProgressPct(item.Progress, item.ProgressScale),
            EffortHours: item.EffortHours ?? 0,
            DailyHours: item.DailyHours,
            Assignee: item.Assignee ?? null,
            IsCritical: cpmTask?.IsCritical ?? false,
        };
    });

    const allNodes = GanttWbsEngine.ComputeRollups(wbsInputs);
    const scale = GanttWbsEngine.ComputeViewportScale({
        ZoomLevel: params.ZoomLevel,
        Tasks: allNodes,
        ViewportWidthPx: params.ViewportWidthPx,
        Today: params.Today,
    });
    const resourceBuckets = GanttWbsEngine.ComputeResourceLoad(
        wbsInputs,
        params.DailyCapacityHours,
        params.Calendar,
    );

    const visibleNodes = filterCollapsedNodes(allNodes, params.CollapsedIds);
    const dependencySummaryByKey = buildDependencySummaries(params.Links, itemByKey);
    const visibleRows = visibleNodes.map((node, rowIndex) =>
        mapNodeToRow({
            Node: node,
            RowIndex: rowIndex,
            AllVisible: visibleNodes,
            ItemByKey: itemByKey,
            CpmByKey: cpmByKey,
            CollapsedIds: params.CollapsedIds,
            Scale: scale,
            DependencySummaryByKey: dependencySummaryByKey,
        }),
    );

    const rowByKey = new Map(visibleRows.map((r) => [GanttNormalizeIdKey(r.ID), r]));
    const computedLinks: GanttComputedLink[] = [];
    for (const link of params.Links) {
        const sourceRow = rowByKey.get(GanttNormalizeIdKey(link.SourceID));
        const targetRow = rowByKey.get(GanttNormalizeIdKey(link.TargetID));
        if (!sourceRow || !targetRow) {
            continue;
        }
        const type = link.Type ?? 'FS';
        const lagDays = Math.round(link.LagDays ?? 0);
        const cpmLink = cpmLinkById.get(link.ID);
        const path = BuildDependencyBezierPath({
            Type: type,
            SourceRow: sourceRow,
            TargetRow: targetRow,
            RowHeight: params.RowHeight,
        });
        const lagSuffix = lagDays > 0 ? `+${lagDays}d` : lagDays < 0 ? `${lagDays}d` : '';
        computedLinks.push({
            ID: link.ID,
            SourceID: link.SourceID,
            TargetID: link.TargetID,
            Type: type,
            LagDays: lagDays,
            IsCritical: cpmLink?.IsCritical ?? false,
            SlackDays: cpmLink?.SlackDays ?? 0,
            PathD: path.PathD,
            LabelX: path.LabelX,
            LabelY: path.LabelY,
            Label: `${type}${lagSuffix}`,
            Link: link,
        });
    }

    const summary: GanttScheduleSummary = {
        TotalTasks: allNodes.length,
        SummaryCount: allNodes.filter((n) => n.IsSummary).length,
        MilestoneCount: allNodes.filter((n) => n.IsMilestone).length,
        CriticalTaskCount: allNodes.filter((n) => !n.IsSummary && n.IsCritical).length,
        LinkCount: params.Links.length,
        OverAllocatedBucketCount: resourceBuckets.filter((b) => b.IsOverAllocated).length,
        HasCycle: cpm.HasCycle,
        CycleError: cpm.Error ?? null,
        ProjectDurationWorkingDays: cpm.ProjectDurationWorkingDays,
        ResourceBuckets: resourceBuckets,
    };

    return { AllNodes: allNodes, VisibleRows: visibleRows, Links: computedLinks, Scale: scale, Summary: summary };
}

function filterCollapsedNodes(
    allNodes: readonly GanttWbsNode[],
    collapsedIds: ReadonlySet<string>,
): GanttWbsNode[] {
    const visible: GanttWbsNode[] = [];
    const hiddenDepthStack: number[] = [];
    for (const node of allNodes) {
        while (hiddenDepthStack.length > 0 && node.Depth <= hiddenDepthStack[hiddenDepthStack.length - 1]!) {
            hiddenDepthStack.pop();
        }
        if (hiddenDepthStack.length > 0) {
            continue;
        }
        visible.push(node);
        if (node.ChildrenIds.length > 0 && collapsedIds.has(GanttNormalizeIdKey(node.ID))) {
            hiddenDepthStack.push(node.Depth);
        }
    }
    return visible;
}

function buildDependencySummaries(
    links: readonly GanttLinkData[],
    itemByKey: ReadonlyMap<string, GanttItemData>,
): Map<string, string> {
    const incoming = new Map<string, string[]>();
    for (const link of links) {
        const targetKey = GanttNormalizeIdKey(link.TargetID);
        const srcName = itemByKey.get(GanttNormalizeIdKey(link.SourceID))?.Name ?? link.SourceID;
        const type = link.Type ?? 'FS';
        const lag = link.LagDays ? `${link.LagDays > 0 ? '+' : ''}${link.LagDays}d` : '';
        const list = incoming.get(targetKey) ?? [];
        list.push(`${srcName} (${type}${lag})`);
        incoming.set(targetKey, list);
    }
    const map = new Map<string, string>();
    for (const [k, list] of incoming.entries()) {
        map.set(k, list.join(', '));
    }
    return map;
}

function mapNodeToRow(params: {
    Node: GanttWbsNode;
    RowIndex: number;
    AllVisible: readonly GanttWbsNode[];
    ItemByKey: ReadonlyMap<string, GanttItemData>;
    CpmByKey: ReadonlyMap<string, { TotalFloat: number; FreeFloat: number; IsCritical: boolean }>;
    CollapsedIds: ReadonlySet<string>;
    Scale: GanttViewportScale;
    DependencySummaryByKey: ReadonlyMap<string, string>;
}): GanttComputedRow {
    const { Node, RowIndex, AllVisible, ItemByKey, CpmByKey, CollapsedIds, Scale, DependencySummaryByKey } = params;
    const key = GanttNormalizeIdKey(Node.ID);
    const item = ItemByKey.get(key)!;
    const cpmTask = CpmByKey.get(key);
    const isSummary = Node.IsSummary || item.Type === 'project';
    const isMilestone = !isSummary && (Node.IsMilestone || item.Type === 'milestone');
    const hasChildren = Node.ChildrenIds.length > 0;
    const siblings = AllVisible.filter((n) => (n.ParentID ?? null) === (Node.ParentID ?? null));
    const posInSet = Math.max(1, siblings.findIndex((n) => GanttIdsEqual(n.ID, Node.ID)) + 1);

    const barX = DateToGanttX(Node.StartDate, Scale);
    const barEndX = DateToGanttX(Node.EndDate, Scale);
    const rawWidth = Math.max(0, barEndX - barX);
    const barWidth = isMilestone ? 0 : Math.max(MIN_BAR_WIDTH_PX, rawWidth);

    let baselineX: number | null = null;
    let baselineWidth: number | null = null;
    if (item.BaselineStartDate && item.BaselineEndDate) {
        baselineX = DateToGanttX(item.BaselineStartDate, Scale);
        baselineWidth = Math.max(MIN_BAR_WIDTH_PX, DateToGanttX(item.BaselineEndDate, Scale) - baselineX);
    }

    return {
        ID: Node.ID,
        Item: item,
        Name: Node.Name,
        ParentID: Node.ParentID,
        Depth: Node.Depth,
        RowIndex,
        VisibleChildIndex: posInSet,
        SiblingCount: Math.max(1, siblings.length),
        HasChildren: hasChildren,
        IsExpanded: !CollapsedIds.has(key),
        IsSummary: isSummary,
        IsMilestone: isMilestone,
        StartDate: Node.StartDate,
        EndDate: Node.EndDate,
        BaselineStartDate: item.BaselineStartDate ?? null,
        BaselineEndDate: item.BaselineEndDate ?? null,
        DurationDays: Node.DurationDays,
        ProgressPct: Node.ProgressPct,
        EffortHours: Node.EffortHours,
        Assignee: Node.Assignee,
        AssigneeAvatarUrl: item.AssigneeAvatarUrl ?? null,
        Status: item.Status ?? null,
        StatusTone: item.StatusTone ?? 'neutral',
        IsCritical: cpmTask?.IsCritical ?? Node.IsCritical,
        TotalFloat: cpmTask?.TotalFloat ?? 0,
        FreeFloat: cpmTask?.FreeFloat ?? 0,
        Variance: Node.Variance,
        Color: item.Color ?? null,
        ReadOnly: Boolean(item.ReadOnly) || isSummary,
        DependencySummary: DependencySummaryByKey.get(key) ?? '',
        BarX: barX,
        BarWidth: barWidth,
        BaselineX: baselineX,
        BaselineWidth: baselineWidth,
        DiamondX: isMilestone ? barX : null,
    };
}
