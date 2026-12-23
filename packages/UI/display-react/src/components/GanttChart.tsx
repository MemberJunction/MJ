/**
 * Pure L1R `GanttChart` widget — 100% MJ-owned pure L0 CPM / auto-schedule / WBS rollup /
 * baseline variance / milestones / resource load / Bezier dependency arrows / pointer & keyboard editing.
 *
 * ZERO `dhtmlx-gantt`, ZERO third-party Gantt libraries, ZERO MemberJunction runtime dependencies!
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  AddDays,
  CalendarDayDelta,
  CountWorkingDays,
  DEFAULT_WORKING_DAYS,
  GanttCpmEngine,
  GanttWbsEngine,
  IsWorkingDay,
  type GanttDependencyLink,
  type GanttDependencyType,
  type GanttViewConfigSpec,
  type GanttWbsNode,
  type GanttWbsTaskInput,
  type GanttZoomLevel,
} from '@memberjunction/display-core';
import { DEFAULT_GANTT_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterLinkCreateEventArgs,
  AfterLinkDeleteEventArgs,
  AfterTaskRescheduleEventArgs,
  AfterTaskResizeEventArgs,
  BeforeExportEventArgs,
  BeforeGanttRowToggleEventArgs,
  BeforeLinkCreateEventArgs,
  BeforeLinkDeleteEventArgs,
  BeforeTaskProgressChangeEventArgs,
  BeforeTaskRescheduleEventArgs,
  BeforeTaskResizeEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { SerializeSvgElement } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, GetSeriesColorToken, ReadFieldText, ResolveDatasetSchema } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';
import {
  BuildBezierLinkPath,
  DateToPixelX,
  ExtractGanttTasksAndLinks,
  FilterVisibleWbsNodes,
} from './gantt/gantt-data.js';

const GANTT_SOURCE = 'GanttChart';
const ROW_HEIGHT_PX = 38; // Comfortable WBS row & bar track height
const HEADER_HEIGHT_PX = 36; // Time-axis header height
const BAR_HEIGHT_PX = 20; // Task bar pill height
const PROGRESS_STEP_PCT = 10; // Keyboard [ / ] progress increment
const MIN_SPLIT_WIDTH_PX = 160; // Minimum left WBS pane width
const MAX_SPLIT_WIDTH_PX = 720; // Maximum left WBS pane width
const RESIZE_HANDLE_PX = 6; // Hit target width on task bar right edge for pointer resize
const MONTH_ABBR: readonly string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MIN_TICK_SPACING_PX = 64; // Minimum horizontal gap between time-axis tick labels
const NICE_TICK_STEP_DAYS: readonly number[] = [1, 2, 3, 7, 14, 30, 60, 90, 180, 365];
const ZOOM_ORDER: readonly GanttZoomLevel[] = ['hour', 'day', 'week', 'month', 'quarter', 'year', 'fit_all'];

type GanttDisplayRow =
  | { Kind: 'swimlane'; Key: string; Label: string; Count: number }
  | { Kind: 'task'; Key: string; Node: GanttWbsNode };

/** Active pointer interaction state inside the Gantt SVG stage. */
interface ActiveDragState {
  Mode: 'move' | 'resize' | 'progress' | 'link' | 'split';
  TaskId: string;
  StartClientX: number;
  StartSplitWidth: number;
  BarStartX: number;
  BarWidthPx: number;
  DeltaPx: number;
}

/** Props for the pure L1R `GanttChart` widget. */
export interface GanttChartProps extends CommonDisplayWidgetProps {
  Config?: GanttViewConfigSpec;
  Links?: readonly GanttDependencyLink[];
  RenderTaskBar?: (node: GanttWbsNode) => ReactNode;
  OnBeforeTaskReschedule?: (args: BeforeTaskRescheduleEventArgs) => void;
  OnAfterTaskReschedule?: (args: AfterTaskRescheduleEventArgs) => void;
  OnBeforeTaskResize?: (args: BeforeTaskResizeEventArgs) => void;
  OnAfterTaskResize?: (args: AfterTaskResizeEventArgs) => void;
  OnBeforeTaskProgressChange?: (args: BeforeTaskProgressChangeEventArgs) => void;
  OnBeforeLinkCreate?: (args: BeforeLinkCreateEventArgs) => void;
  OnAfterLinkCreate?: (args: AfterLinkCreateEventArgs) => void;
  OnBeforeLinkDelete?: (args: BeforeLinkDeleteEventArgs) => void;
  OnAfterLinkDelete?: (args: AfterLinkDeleteEventArgs) => void;
  OnBeforeGanttRowToggle?: (args: BeforeGanttRowToggleEventArgs) => void;
}

/** Pure L1R `GanttChart` component powered by L0 `GanttCpmEngine` and `GanttWbsEngine`. */
export const GanttChart = forwardRef<DisplayWidgetHandle, GanttChartProps>(function GanttChart(props, ref) {
  const {
    Data,
    Schema,
    Config,
    Links: propLinks,
    GetRecordKey,
    SelectedKeys,
    RenderTaskBar,
    RenderEmpty,
    EmptyLabel = 'No tasks to schedule.',
    AriaLabel = 'Gantt chart',
    ClassName,
    Style,
    Id,
    TestId,
    ReadOnly = false,
    OnBeforeTaskReschedule,
    OnAfterTaskReschedule,
    OnBeforeTaskResize,
    OnAfterTaskResize,
    OnBeforeTaskProgressChange,
    OnBeforeLinkCreate,
    OnAfterLinkCreate,
    OnBeforeLinkDelete,
    OnAfterLinkDelete,
    OnBeforeGanttRowToggle,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<GanttViewConfigSpec>(
    () => ({ ...DEFAULT_GANTT_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    GANTT_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const extracted = useMemo(
    () => ExtractGanttTasksAndLinks(Data, mergedConfig, resolvedSchema, GetRecordKey),
    [Data, mergedConfig, resolvedSchema, GetRecordKey],
  );

  const [tasks, setTasks] = useState<GanttWbsTaskInput[]>(() => extracted.Tasks);
  const [links, setLinks] = useState<GanttDependencyLink[]>(() => [...(propLinks ?? extracted.Links)]);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set(mergedConfig.collapsedTaskIds ?? []));
  const [collapsedSwimlanes, setCollapsedSwimlanes] = useState<Set<string>>(() => new Set());
  const [zoomLevel, setZoomLevel] = useState<GanttZoomLevel>(mergedConfig.zoomLevel ?? 'week');
  const [splitWidthPx, setSplitWidthPx] = useState<number>(mergedConfig.splitPaneWidthPx ?? 280);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [pendingLinkFromId, setPendingLinkFromId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  dragStateRef.current = dragState;

  useEffect(() => {
    setTasks(extracted.Tasks);
  }, [extracted.Tasks]);

  useEffect(() => {
    setLinks([...(propLinks ?? extracted.Links)]);
  }, [propLinks, extracted.Links]);

  const calendar = useMemo(
    () => ({
      WorkingDays: mergedConfig.workingDays ?? DEFAULT_WORKING_DAYS,
      Holidays: mergedConfig.holidays ?? [],
    }),
    [mergedConfig.workingDays, mergedConfig.holidays],
  );

  const toCpmInputs = useCallback(
    (sourceTasks: readonly GanttWbsTaskInput[]) => {
      const parentIdSet = new Set(sourceTasks.map((t) => t.ParentID).filter((p): p is string => Boolean(p)));
      return sourceTasks
        .filter((t) => !parentIdSet.has(t.ID))
        .map((t) => ({
          ID: t.ID,
          Name: t.Name,
          StartDate: t.StartDate,
          DurationDays: Math.max(0, CountWorkingDays(t.StartDate, t.EndDate, calendar)),
        }));
    },
    [calendar],
  );

  const cpmSchedule = useMemo(
    () => GanttCpmEngine.ComputeSchedule(toCpmInputs(tasks), links, calendar),
    [toCpmInputs, tasks, links, calendar],
  );

  const criticalTaskSet = useMemo(() => new Set(cpmSchedule.CriticalTaskIds), [cpmSchedule.CriticalTaskIds]);
  const criticalLinkSet = useMemo(() => new Set(cpmSchedule.CriticalLinkIds), [cpmSchedule.CriticalLinkIds]);

  const wbsNodes = useMemo(() => {
    const enriched = tasks.map((t) => ({ ...t, IsCritical: criticalTaskSet.has(t.ID) }));
    return GanttWbsEngine.ComputeRollups(enriched);
  }, [tasks, criticalTaskSet]);

  const visibleNodes = useMemo(() => FilterVisibleWbsNodes(wbsNodes, collapsedIds), [wbsNodes, collapsedIds]);

  const displayRows = useMemo<GanttDisplayRow[]>(() => {
    if (!mergedConfig.swimlaneField) {
      return visibleNodes.map((node) => ({ Kind: 'task', Key: node.ID, Node: node }));
    }
    const groups = new Map<string, GanttWbsNode[]>();
    for (const node of visibleNodes) {
      const lane = extracted.MetaById.get(node.ID)?.Swimlane ?? 'Unassigned';
      const bucket = groups.get(lane) ?? [];
      bucket.push(node);
      groups.set(lane, bucket);
    }
    const rows: GanttDisplayRow[] = [];
    for (const [lane, nodes] of groups.entries()) {
      rows.push({ Kind: 'swimlane', Key: `lane-${lane}`, Label: lane, Count: nodes.length });
      if (!collapsedSwimlanes.has(lane)) {
        for (const node of nodes) {
          rows.push({ Kind: 'task', Key: node.ID, Node: node });
        }
      }
    }
    return rows;
  }, [mergedConfig.swimlaneField, visibleNodes, extracted.MetaById, collapsedSwimlanes]);

  const colorKeyIndex = useMemo(() => {
    const map = new Map<string, number>();
    if (!mergedConfig.colorByField) return map;
    for (const meta of extracted.MetaById.values()) {
      if (meta.ColorKey && !map.has(meta.ColorKey)) {
        map.set(meta.ColorKey, map.size);
      }
    }
    return map;
  }, [mergedConfig.colorByField, extracted.MetaById]);

  const viewport = useMemo(
    () =>
      GanttWbsEngine.ComputeViewportScale({
        ZoomLevel: zoomLevel,
        Tasks: visibleNodes,
        ViewportWidthPx: 800,
      }),
    [zoomLevel, visibleNodes],
  );

  const resourceLoad = useMemo(
    () => (mergedConfig.showResourceLoad ? GanttWbsEngine.ComputeResourceLoad(tasks, 8, calendar) : []),
    [mergedConfig.showResourceLoad, tasks, calendar],
  );

  const rowIndexById = useMemo(() => {
    const map = new Map<string, number>();
    displayRows.forEach((row, idx) => {
      if (row.Kind === 'task') map.set(row.Node.ID, idx);
    });
    return map;
  }, [displayRows]);

  const selectedTaskId = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);
  const leftColumns = useMemo(
    () => (mergedConfig.leftColumns && mergedConfig.leftColumns.length > 0 ? mergedConfig.leftColumns : ['Name', 'Duration', 'Progress']),
    [mergedConfig.leftColumns],
  );

  const toggleCollapse = useCallback(
    (taskId: string) => {
      const collapsing = !collapsedIds.has(taskId);
      const before = new BeforeGanttRowToggleEventArgs(GANTT_SOURCE, taskId, collapsing);
      OnBeforeGanttRowToggle?.(before);
      if (before.Cancel) return;
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (collapsing) next.add(taskId);
        else next.delete(taskId);
        return next;
      });
      Announce(`Task ${taskId} ${collapsing ? 'collapsed' : 'expanded'}`);
    },
    [collapsedIds, OnBeforeGanttRowToggle, Announce],
  );

  const rescheduleTask = useCallback(
    (taskId: string, deltaDays: number) => {
      if (ReadOnly || mergedConfig.allowDragReschedule === false || !Number.isFinite(deltaDays) || deltaDays === 0) return;
      const target = tasks.find((t) => t.ID === taskId);
      if (!target) return;
      const newStart = AddDays(target.StartDate, deltaDays);
      const newEnd = AddDays(target.EndDate, deltaDays);
      const before = new BeforeTaskRescheduleEventArgs(GANTT_SOURCE, taskId, target.StartDate, target.EndDate, newStart, newEnd);
      OnBeforeTaskReschedule?.(before);
      if (before.Cancel) {
        Announce(`Reschedule canceled for ${target.Name}`);
        return;
      }

      const cascadedIds: string[] = [];
      let nextTasks = tasks.map((t) => (t.ID === taskId ? { ...t, StartDate: newStart, EndDate: newEnd } : t));
      if (mergedConfig.autoSchedule !== false && links.length > 0) {
        const cascaded = GanttCpmEngine.CascadeReschedule(toCpmInputs(nextTasks), links, taskId, newStart, calendar);
        if (!cascaded.HasCycle) {
          const byId = new Map(cascaded.Tasks.map((ct) => [ct.ID, ct]));
          nextTasks = nextTasks.map((t) => {
            const c = byId.get(t.ID);
            if (!c || t.ID === taskId) return t;
            if (c.EarlyStart.getTime() !== t.StartDate.getTime() || c.EarlyFinish.getTime() !== t.EndDate.getTime()) {
              cascadedIds.push(t.ID);
              return { ...t, StartDate: c.EarlyStart, EndDate: c.EarlyFinish };
            }
            return t;
          });
        }
      }
      setTasks(nextTasks);
      OnAfterTaskReschedule?.(new AfterTaskRescheduleEventArgs(GANTT_SOURCE, taskId, newStart, newEnd, cascadedIds));
      Announce(`Moved ${target.Name} by ${deltaDays > 0 ? '+' : ''}${deltaDays} day(s)`);
    },
    [ReadOnly, mergedConfig.allowDragReschedule, mergedConfig.autoSchedule, tasks, links, toCpmInputs, calendar, OnBeforeTaskReschedule, OnAfterTaskReschedule, Announce],
  );

  const resizeTask = useCallback(
    (taskId: string, deltaEndDays: number) => {
      if (ReadOnly || mergedConfig.allowDragResize === false || !Number.isFinite(deltaEndDays) || deltaEndDays === 0) return;
      const target = tasks.find((t) => t.ID === taskId);
      if (!target) return;
      const candidateEnd = AddDays(target.EndDate, deltaEndDays);
      const newEnd = candidateEnd < target.StartDate ? target.StartDate : candidateEnd;
      const before = new BeforeTaskResizeEventArgs(GANTT_SOURCE, taskId, target.StartDate, target.EndDate, target.StartDate, newEnd);
      OnBeforeTaskResize?.(before);
      if (before.Cancel) return;
      setTasks((prev) => prev.map((t) => (t.ID === taskId ? { ...t, EndDate: newEnd } : t)));
      OnAfterTaskResize?.(new AfterTaskResizeEventArgs(GANTT_SOURCE, taskId, target.StartDate, newEnd));
      Announce(`Resized ${target.Name} duration by ${deltaEndDays > 0 ? '+' : ''}${deltaEndDays} day(s)`);
    },
    [ReadOnly, mergedConfig.allowDragResize, tasks, OnBeforeTaskResize, OnAfterTaskResize, Announce],
  );

  const setProgress = useCallback(
    (taskId: string, nextPct: number) => {
      if (ReadOnly) return;
      const target = tasks.find((t) => t.ID === taskId);
      if (!target) return;
      const oldPct = target.ProgressPct ?? 0;
      const newPct = ClampNumber(Math.round(nextPct), 0, 100);
      if (newPct === oldPct) return;
      const before = new BeforeTaskProgressChangeEventArgs(GANTT_SOURCE, taskId, oldPct, newPct);
      OnBeforeTaskProgressChange?.(before);
      if (before.Cancel) return;
      setTasks((prev) => prev.map((t) => (t.ID === taskId ? { ...t, ProgressPct: newPct } : t)));
      Announce(`${target.Name} progress ${newPct}%`);
    },
    [ReadOnly, tasks, OnBeforeTaskProgressChange, Announce],
  );

  const adjustProgress = useCallback(
    (taskId: string, deltaPct: number) => {
      const target = tasks.find((t) => t.ID === taskId);
      if (!target) return;
      setProgress(taskId, (target.ProgressPct ?? 0) + deltaPct);
    },
    [tasks, setProgress],
  );

  const createLink = useCallback(
    (predId: string, succId: string, type: GanttDependencyType = 'FS', lagDays: number = 0) => {
      if (ReadOnly || mergedConfig.allowLinkEditing === false || predId === succId) return;
      const before = new BeforeLinkCreateEventArgs(GANTT_SOURCE, predId, succId, type, lagDays);
      OnBeforeLinkCreate?.(before);
      if (before.Cancel) return;
      const linkId = `${predId}->${succId}-${links.length}`;
      setLinks((prev) => [...prev, { ID: linkId, PredecessorID: predId, SuccessorID: succId, Type: type, LagDays: lagDays }]);
      OnAfterLinkCreate?.(new AfterLinkCreateEventArgs(GANTT_SOURCE, linkId, predId, succId, type, lagDays));
      Announce(`Linked ${predId} to ${succId} (${type})`);
    },
    [ReadOnly, mergedConfig.allowLinkEditing, links.length, OnBeforeLinkCreate, OnAfterLinkCreate, Announce],
  );

  const deleteLink = useCallback(
    (linkId: string) => {
      if (ReadOnly || mergedConfig.allowLinkEditing === false) return;
      const target = links.find((l) => l.ID === linkId);
      if (!target) return;
      const before = new BeforeLinkDeleteEventArgs(GANTT_SOURCE, target.ID, target.PredecessorID, target.SuccessorID);
      OnBeforeLinkDelete?.(before);
      if (before.Cancel) return;
      setLinks((prev) => prev.filter((l) => l.ID !== linkId));
      setSelectedLinkId(null);
      OnAfterLinkDelete?.(new AfterLinkDeleteEventArgs(GANTT_SOURCE, target.ID));
      Announce(`Removed link ${target.PredecessorID} to ${target.SuccessorID}`);
    },
    [ReadOnly, mergedConfig.allowLinkEditing, links, OnBeforeLinkDelete, OnAfterLinkDelete, Announce],
  );

  const selectTask = useCallback(
    (taskId: string) => {
      CommitSelection([taskId]);
    },
    [CommitSelection],
  );

  const startDrag = useCallback((next: ActiveDragState) => {
    dragStateRef.current = next;
    setDragState(next);
  }, []);

  const clearDragState = useCallback(() => {
    dragStateRef.current = null;
    setDragState(null);
  }, []);

  // Window pointer tracking for drag-reschedule, resize, progress, link, and splitter
  useEffect(() => {
    if (!dragState) return;
    const handlePointerMove = (e: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || !Number.isFinite(e.clientX) || !Number.isFinite(current.StartClientX)) return;
      const deltaPx = e.clientX - current.StartClientX;
      if (current.Mode === 'split') {
        setSplitWidthPx(ClampNumber(current.StartSplitWidth + deltaPx, MIN_SPLIT_WIDTH_PX, MAX_SPLIT_WIDTH_PX));
        return;
      }
      setDragState({ ...current, DeltaPx: deltaPx });
    };
    const handlePointerUp = (e: PointerEvent) => {
      const current = dragStateRef.current;
      clearDragState();
      if (!current || current.Mode === 'split') return;
      const deltaPx =
        Number.isFinite(e.clientX) && Number.isFinite(current.StartClientX)
          ? e.clientX - current.StartClientX
          : current.DeltaPx;
      if (!Number.isFinite(deltaPx)) return;
      const deltaDays = Math.round(deltaPx / Math.max(0.5, viewport.PixelsPerDay));
      if (current.Mode === 'move' && deltaDays !== 0) {
        rescheduleTask(current.TaskId, deltaDays);
      } else if (current.Mode === 'resize' && deltaDays !== 0) {
        resizeTask(current.TaskId, deltaDays);
      } else if (current.Mode === 'progress' && current.BarWidthPx > 0) {
        const target = tasks.find((t) => t.ID === current.TaskId);
        const startRatio = (target?.ProgressPct ?? 0) / 100;
        const nextRatio = ClampNumber(startRatio + deltaPx / current.BarWidthPx, 0, 1);
        setProgress(current.TaskId, Math.round(nextRatio * 100));
      } else if (current.Mode === 'link') {
        const el = e.target instanceof Element ? e.target.closest('[data-gantt-task-id]') : null;
        const targetId = el?.getAttribute('data-gantt-task-id');
        if (targetId && targetId !== current.TaskId) {
          createLink(current.TaskId, targetId, 'FS', 0);
        }
      }
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', clearDragState);
    window.addEventListener('dragend', clearDragState);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', clearDragState);
      window.removeEventListener('dragend', clearDragState);
    };
  }, [Boolean(dragState), clearDragState, viewport.PixelsPerDay, rescheduleTask, resizeTask, setProgress, createLink, tasks]);

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(GANTT_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload =
        format === 'json'
          ? GanttWbsEngine.ExportToJson(wbsNodes)
          : format === 'svg'
            ? SerializeSvgElement(svgRef.current)
            : GanttWbsEngine.ExportToCsv(wbsNodes);
      OnAfterExport?.(new AfterExportEventArgs(GANTT_SOURCE, format, payload));
      return payload;
    },
    [wbsNodes, OnBeforeExport, OnAfterExport],
  );

  const shiftZoom = useCallback((delta: -1 | 1) => {
    setZoomLevel((curr) => {
      const idx = ZOOM_ORDER.indexOf(curr);
      const nextIdx = ClampNumber((idx < 0 ? 2 : idx) + delta, 0, ZOOM_ORDER.length - 2);
      return ZOOM_ORDER[nextIdx] ?? 'week';
    });
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setTasks([...extracted.Tasks]),
      FitToView: () => setZoomLevel('fit_all'),
      ZoomIn: () => shiftZoom(-1),
      ZoomOut: () => shiftZoom(1),
      SelectItems: (keys) => {
        CommitSelection(keys.slice(0, 1));
      },
      ClearSelection: () => {
        CommitSelection([]);
        setSelectedLinkId(null);
        setPendingLinkFromId(null);
      },
      ExpandAll: () => {
        setCollapsedIds(new Set());
        setCollapsedSwimlanes(new Set());
      },
      CollapseAll: () => setCollapsedIds(new Set(wbsNodes.filter((n) => n.IsSummary).map((n) => n.ID))),
      Export: handleExport,
      GetState: () => ({
        ZoomLevel: zoomLevel,
        SplitPaneWidthPx: splitWidthPx,
        CollapsedTaskIds: Array.from(collapsedIds),
        SelectedTaskId: selectedTaskId,
      }),
      ApplyState: (state) => {
        if (typeof state['ZoomLevel'] === 'string' && ZOOM_ORDER.includes(state['ZoomLevel'] as GanttZoomLevel)) {
          setZoomLevel(state['ZoomLevel'] as GanttZoomLevel);
        }
        if (typeof state['SplitPaneWidthPx'] === 'number') {
          setSplitWidthPx(ClampNumber(state['SplitPaneWidthPx'], MIN_SPLIT_WIDTH_PX, MAX_SPLIT_WIDTH_PX));
        }
        if (Array.isArray(state['CollapsedTaskIds'])) setCollapsedIds(new Set(state['CollapsedTaskIds'] as string[]));
        OnStateChange?.(new DisplayStateChangeEventArgs(GANTT_SOURCE, state));
      },
    }),
    [extracted.Tasks, shiftZoom, CommitSelection, wbsNodes, handleExport, zoomLevel, splitWidthPx, collapsedIds, selectedTaskId, OnStateChange],
  );

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLElement>, node: GanttWbsNode) => {
    if (event.key === 'Escape') {
      setPendingLinkFromId(null);
      Announce('Link creation canceled');
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (node.IsSummary) toggleCollapse(node.ID);
      else selectTask(node.ID);
      return;
    }
    if (event.key === 'ArrowRight' && event.altKey) {
      event.preventDefault();
      resizeTask(node.ID, 1);
      return;
    }
    if (event.key === 'ArrowLeft' && event.altKey) {
      event.preventDefault();
      resizeTask(node.ID, -1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      rescheduleTask(node.ID, 1);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      rescheduleTask(node.ID, -1);
      return;
    }
    if (event.key === ']') {
      event.preventDefault();
      adjustProgress(node.ID, PROGRESS_STEP_PCT);
      return;
    }
    if (event.key === '[') {
      event.preventDefault();
      adjustProgress(node.ID, -PROGRESS_STEP_PCT);
      return;
    }
    if (event.key.toLowerCase() === 'l' && mergedConfig.allowLinkEditing !== false) {
      event.preventDefault();
      if (!pendingLinkFromId) {
        setPendingLinkFromId(node.ID);
        Announce(`Select successor task to link from ${node.Name}. Press Escape to cancel.`);
      } else {
        createLink(pendingLinkFromId, node.ID, 'FS', 0);
        setPendingLinkFromId(null);
      }
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedLinkId) {
      event.preventDefault();
      deleteLink(selectedLinkId);
    }
  };

  const renderLeftColumnCell = (colName: string, node: GanttWbsNode) => {
    const lower = colName.toLowerCase();
    const meta = extracted.MetaById.get(node.ID);
    if (lower === 'duration') return node.IsMilestone ? '◆' : `${node.DurationDays}d`;
    if (lower === 'progress') return `${node.ProgressPct}%`;
    if (lower === 'assignee') return node.Assignee ?? '—';
    if (lower === 'effort') return node.EffortHours > 0 ? `${node.EffortHours}h` : '—';
    if (lower === 'status') {
      return meta?.Status ? <span className="mj-display-badge">{meta.Status}</span> : '—';
    }
    return meta?.Record ? ReadFieldText(meta.Record, colName, '—') : '—';
  };

  const chartHeight = HEADER_HEIGHT_PX + Math.max(1, displayRows.length) * ROW_HEIGHT_PX;
  const chartWidth = Math.max(480, viewport.TotalWidthPx);

  const timeAxisTicks = useMemo(() => {
    const totalDays = Math.max(1, CalendarDayDelta(viewport.WindowStart, viewport.WindowEnd));
    const rawStepDays = Math.ceil(MIN_TICK_SPACING_PX / Math.max(0.01, viewport.PixelsPerDay));
    const stepDays = NICE_TICK_STEP_DAYS.find((s) => s >= rawStepDays) ?? Math.max(365, rawStepDays);
    // Keep month+day labels for short ranges (including Fit All) so ticks stay distinct.
    const includeYear = stepDays >= 60;
    const ticks: Array<{ Key: string; X: number; Label: string }> = [];
    for (let d = 0; d <= totalDays; d += stepDays) {
      const date = AddDays(viewport.WindowStart, d);
      const x = d * viewport.PixelsPerDay;
      if (x > chartWidth - 20) break;
      const month = MONTH_ABBR[date.getMonth()] ?? '';
      const label = includeYear ? `${month} '${String(date.getFullYear()).slice(2)}` : `${month} ${date.getDate()}`;
      ticks.push({ Key: `tick-${d}`, X: x, Label: label });
    }
    return ticks;
  }, [viewport.WindowStart, viewport.WindowEnd, viewport.PixelsPerDay, chartWidth]);

  const holidayBands = useMemo(() => {
    const bands: number[] = [];
    const totalDays = Math.min(365, Math.ceil((viewport.WindowEnd.getTime() - viewport.WindowStart.getTime()) / 86_400_000));
    for (let d = 0; d < totalDays; d++) {
      const day = AddDays(viewport.WindowStart, d);
      if (!IsWorkingDay(day, calendar)) bands.push(d);
    }
    return bands;
  }, [viewport.WindowStart, viewport.WindowEnd, calendar]);

  const srRows = visibleNodes.map((n) => [
    n.Name,
    n.StartDate.toISOString().slice(0, 10),
    n.EndDate.toISOString().slice(0, 10),
    `${n.DurationDays}d`,
    `${n.ProgressPct}%`,
    n.IsCritical ? 'Critical' : 'Normal',
    n.Variance?.Label ?? '',
  ]);

  const extraColumns = leftColumns.filter((c) => c.toLowerCase() !== 'name');

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          <span className="mj-display-badge">{visibleNodes.length} tasks</span>
          <span className="mj-display-badge">{zoomLevel}</span>
          {cpmSchedule.HasCycle && (
            <span className="mj-display-badge mj-display-badge--error" role="alert">
              Cycle detected: {cpmSchedule.CycleTaskIds.join(', ')}
            </span>
          )}
          {pendingLinkFromId && (
            <span className="mj-display-badge mj-display-badge--info">
              Linking from {pendingLinkFromId} (press L on target, Esc cancels)
            </span>
          )}
        </div>
        <div className="mj-display-toolbar-group">
          <button type="button" className="mj-display-btn" onClick={() => shiftZoom(-1)} aria-label="Zoom in">
            Zoom +
          </button>
          <button type="button" className="mj-display-btn" onClick={() => shiftZoom(1)} aria-label="Zoom out">
            Zoom −
          </button>
          <button type="button" className="mj-display-btn" onClick={() => setZoomLevel('fit_all')}>
            Fit All
          </button>
          <button type="button" className="mj-display-btn" onClick={() => handleExport('csv')}>
            Export CSV
          </button>
        </div>
      </div>

      {tasks.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-gantt-split" role="region" aria-label={AriaLabel}>
            <div className="mj-gantt-pane-left" role="treegrid" aria-label={`${AriaLabel} task list`} style={{ width: `${splitWidthPx}px` }}>
              <div
                role="row"
                style={{
                  height: `${HEADER_HEIGHT_PX}px`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0 10px',
                  fontWeight: 600,
                  fontSize: '0.75rem',
                  borderBottom: '1px solid var(--mj-display-border-strong)',
                  background: 'var(--mj-display-bg-elevated)',
                  gap: '8px',
                }}
              >
                <span role="columnheader">Task / WBS</span>
                <span style={{ display: 'flex', gap: '8px', color: 'var(--mj-display-text-muted)' }}>
                  {extraColumns.map((col) => (
                    <span key={col} role="columnheader">{col}</span>
                  ))}
                </span>
              </div>
              {displayRows.map((row) => {
                if (row.Kind === 'swimlane') {
                  const collapsed = collapsedSwimlanes.has(row.Label);
                  return (
                    <div
                      key={row.Key}
                      role="row"
                      style={{
                        height: `${ROW_HEIGHT_PX}px`,
                        display: 'flex',
                        alignItems: 'center',
                        padding: '0 10px',
                        fontWeight: 600,
                        fontSize: '0.75rem',
                        background: 'var(--mj-display-bg-subtle)',
                        borderBottom: '1px solid var(--mj-display-border)',
                      }}
                    >
                      <span role="gridcell">
                        <button
                        type="button"
                        className="mj-display-btn"
                        aria-expanded={!collapsed}
                        onClick={() =>
                          setCollapsedSwimlanes((prev) => {
                            const next = new Set(prev);
                            if (next.has(row.Label)) next.delete(row.Label);
                            else next.add(row.Label);
                            return next;
                          })
                        }
                      >
                        {collapsed ? '▸' : '▾'} {row.Label} ({row.Count})
                      </button>
                      </span>
                    </div>
                  );
                }
                const node = row.Node;
                const isSelected = selectedTaskId === node.ID;
                const isCollapsed = collapsedIds.has(node.ID);
                const status = extracted.MetaById.get(node.ID)?.Status;
                return (
                  <div
                    key={node.ID}
                    role="row"
                    aria-level={node.Depth + 1}
                    tabIndex={0}
                    aria-selected={isSelected}
                    aria-expanded={node.IsSummary ? !isCollapsed : undefined}
                    onClick={() => selectTask(node.ID)}
                    onKeyDown={(e) => handleRowKeyDown(e, node)}
                    style={{
                      height: `${ROW_HEIGHT_PX}px`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '6px',
                      paddingLeft: `${10 + node.Depth * 14}px`,
                      paddingRight: '8px',
                      fontSize: '0.8125rem',
                      borderBottom: '1px solid var(--mj-display-border)',
                      background: isSelected
                        ? 'color-mix(in srgb, var(--mj-display-accent) 10%, var(--mj-bg-surface))'
                        : undefined,
                    }}
                  >
                    <span role="gridcell" style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                      {node.IsSummary && (
                        <button
                          type="button"
                          className="mj-display-btn"
                          style={{ padding: '1px 5px', fontSize: '0.7rem' }}
                          aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${node.Name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleCollapse(node.ID);
                          }}
                        >
                          {isCollapsed ? '▸' : '▾'}
                        </button>
                      )}
                      <span style={{ fontWeight: node.IsSummary ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {node.Name}
                      </span>
                      {mergedConfig.statusField && status && !extraColumns.some((c) => c.toLowerCase() === 'status') && (
                        <span className="mj-display-badge">{status}</span>
                      )}
                    </span>
                    <span style={{ display: 'flex', gap: '6px', fontSize: '0.7rem', color: 'var(--mj-display-text-muted)', flexShrink: 0 }}>
                      {extraColumns.map((col) => (
                        <span key={`${node.ID}-${col}`} role="gridcell">{renderLeftColumnCell(col, node)}</span>
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>

            <div
              className="mj-gantt-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize WBS pane"
              aria-valuemin={MIN_SPLIT_WIDTH_PX}
              aria-valuemax={MAX_SPLIT_WIDTH_PX}
              aria-valuenow={splitWidthPx}
              tabIndex={0}
              style={{ touchAction: 'none' }}
              onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
                e.preventDefault();
                startDrag({
                  Mode: 'split',
                  TaskId: '',
                  StartClientX: e.clientX,
                  StartSplitWidth: splitWidthPx,
                  BarStartX: 0,
                  BarWidthPx: 0,
                  DeltaPx: 0,
                });
              }}
              onPointerCancel={clearDragState}
              onDragEnd={clearDragState}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') setSplitWidthPx((w) => ClampNumber(w - 20, MIN_SPLIT_WIDTH_PX, MAX_SPLIT_WIDTH_PX));
                if (e.key === 'ArrowRight') setSplitWidthPx((w) => ClampNumber(w + 20, MIN_SPLIT_WIDTH_PX, MAX_SPLIT_WIDTH_PX));
              }}
            />

            <div className="mj-gantt-pane-right">
              <svg
                ref={svgRef}
                width={chartWidth}
                height={chartHeight}
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                role="group"
                aria-label={`${AriaLabel} timeline bars`}
              >
                {holidayBands.map((dayIdx) => (
                  <rect
                    key={`hol-${dayIdx}`}
                    x={dayIdx * viewport.PixelsPerDay}
                    y={HEADER_HEIGHT_PX}
                    width={viewport.PixelsPerDay}
                    height={chartHeight - HEADER_HEIGHT_PX}
                    fill="var(--mj-display-gantt-holiday-bg)"
                  />
                ))}

                <rect x={0} y={0} width={chartWidth} height={HEADER_HEIGHT_PX} fill="var(--mj-display-bg-elevated)" />
                <g className="mj-gantt-time-ticks" data-gantt-time-axis="true">
                  {timeAxisTicks.map((tick) => (
                    <g key={tick.Key} data-gantt-tick={tick.Key}>
                      <line
                        x1={tick.X}
                        y1={HEADER_HEIGHT_PX - 8}
                        x2={tick.X}
                        y2={HEADER_HEIGHT_PX}
                        stroke="var(--mj-display-border-strong)"
                      />
                      <text
                        x={tick.X + 4}
                        y={HEADER_HEIGHT_PX - 12}
                        fontSize={10}
                        fill="var(--mj-display-text-muted)"
                      >
                        {tick.Label}
                      </text>
                    </g>
                  ))}
                </g>
                <line x1={0} y1={HEADER_HEIGHT_PX} x2={chartWidth} y2={HEADER_HEIGHT_PX} stroke="var(--mj-display-border-strong)" />

                {mergedConfig.showTodayMarker !== false && viewport.TodayMarkerX !== null && (
                  <line
                    x1={viewport.TodayMarkerX}
                    y1={0}
                    x2={viewport.TodayMarkerX}
                    y2={chartHeight}
                    stroke="var(--mj-display-gantt-today-line)"
                    strokeWidth={2}
                    strokeDasharray="4 3"
                  />
                )}

                {mergedConfig.showDependencies !== false &&
                  links.map((link) => {
                    const fromIdx = rowIndexById.get(link.PredecessorID);
                    const toIdx = rowIndexById.get(link.SuccessorID);
                    if (fromIdx === undefined || toIdx === undefined) return null;
                    const fromRow = displayRows[fromIdx];
                    const toRow = displayRows[toIdx];
                    if (fromRow?.Kind !== 'task' || toRow?.Kind !== 'task') return null;
                    const fromNode = fromRow.Node;
                    const toNode = toRow.Node;
                    const fx = DateToPixelX(fromNode.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                    const fw = Math.max(8, CalendarDayDelta(fromNode.StartDate, fromNode.EndDate) * viewport.PixelsPerDay);
                    const tx = DateToPixelX(toNode.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                    const tw = Math.max(8, CalendarDayDelta(toNode.StartDate, toNode.EndDate) * viewport.PixelsPerDay);
                    const d = BuildBezierLinkPath(
                      link.Type,
                      { X: fx, Width: fw, CenterY: HEADER_HEIGHT_PX + fromIdx * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2 },
                      { X: tx, Width: tw, CenterY: HEADER_HEIGHT_PX + toIdx * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2 },
                    );
                    const isCritical = mergedConfig.showCriticalPath !== false && criticalLinkSet.has(link.ID);
                    const isSelectedLink = selectedLinkId === link.ID;
                    return (
                      <path
                        key={link.ID}
                        d={d}
                        fill="none"
                        stroke={isCritical ? 'var(--mj-display-gantt-critical-link)' : 'var(--mj-display-border-strong)'}
                        strokeWidth={isSelectedLink ? 3 : isCritical ? 2 : 1.5}
                        data-critical={isCritical ? 'true' : 'false'}
                        data-link-id={link.ID}
                        role="button"
                        tabIndex={0}
                        aria-label={`Dependency link from ${fromNode.Name} to ${toNode.Name} (${link.Type})${isCritical ? ', critical' : ''}`}
                        aria-pressed={isSelectedLink}
                        style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
                        onClick={() => setSelectedLinkId(link.ID)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedLinkId(link.ID);
                          } else if (e.key === 'Delete' || e.key === 'Backspace') {
                            e.preventDefault();
                            deleteLink(link.ID);
                          }
                        }}
                      />
                    );
                  })}

                {displayRows.map((row, idx) => {
                  const rowY = HEADER_HEIGHT_PX + idx * ROW_HEIGHT_PX;
                  if (row.Kind === 'swimlane') {
                    return (
                      <rect
                        key={row.Key}
                        x={0}
                        y={rowY}
                        width={chartWidth}
                        height={ROW_HEIGHT_PX}
                        fill="var(--mj-display-bg-subtle)"
                      />
                    );
                  }
                  const node = row.Node;
                  const barY = rowY + (ROW_HEIGHT_PX - BAR_HEIGHT_PX) / 2;
                  const baseX = DateToPixelX(node.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                  const baseW = Math.max(10, CalendarDayDelta(node.StartDate, node.EndDate) * viewport.PixelsPerDay);
                  const dragPreviewMove = dragState?.Mode === 'move' && dragState.TaskId === node.ID ? dragState.DeltaPx : 0;
                  const dragPreviewResize = dragState?.Mode === 'resize' && dragState.TaskId === node.ID ? dragState.DeltaPx : 0;
                  const x = baseX + dragPreviewMove;
                  const w = Math.max(10, baseW + dragPreviewResize);
                  const isCrit = mergedConfig.showCriticalPath !== false && node.IsCritical;
                  const rawTask = tasks.find((t) => t.ID === node.ID);
                  const colorKey = extracted.MetaById.get(node.ID)?.ColorKey;
                  const colorFill = colorKey && colorKeyIndex.has(colorKey)
                    ? GetSeriesColorToken(colorKeyIndex.get(colorKey)!)
                    : null;

                  const fill = node.IsSummary
                    ? 'var(--mj-display-gantt-summary-bg)'
                    : isCrit
                      ? 'var(--mj-display-gantt-critical-bg)'
                      : colorFill ?? 'var(--mj-display-gantt-bar-bg)';

                  const progressW = (w * node.ProgressPct) / 100;

                  return (
                    <g key={node.ID} data-gantt-task-id={node.ID}>
                      <line x1={0} y1={rowY + ROW_HEIGHT_PX} x2={chartWidth} y2={rowY + ROW_HEIGHT_PX} stroke="var(--mj-display-border)" />

                      {mergedConfig.showBaselines !== false && rawTask?.BaselineStartDate && rawTask.BaselineEndDate && (
                        <rect
                          x={DateToPixelX(rawTask.BaselineStartDate, viewport.WindowStart, viewport.PixelsPerDay)}
                          y={barY + BAR_HEIGHT_PX - 4}
                          width={Math.max(
                            8,
                            CalendarDayDelta(rawTask.BaselineStartDate, rawTask.BaselineEndDate) * viewport.PixelsPerDay,
                          )}
                          height={4}
                          rx={2}
                          fill="var(--mj-display-gantt-baseline-bg)"
                        />
                      )}

                      {node.IsMilestone ? (
                        <polygon
                          points={`${x},${rowY + ROW_HEIGHT_PX / 2 - 9} ${x + 9},${rowY + ROW_HEIGHT_PX / 2} ${x},${rowY + ROW_HEIGHT_PX / 2 + 9} ${x - 9},${rowY + ROW_HEIGHT_PX / 2}`}
                          fill="var(--mj-display-gantt-milestone-bg)"
                          role="button"
                          tabIndex={0}
                          aria-label={`Milestone ${node.Name}`}
                          onClick={() => selectTask(node.ID)}
                          onPointerDown={(e) => {
                            if (ReadOnly || mergedConfig.allowDragReschedule === false) return;
                            startDrag({ Mode: 'move', TaskId: node.ID, StartClientX: e.clientX, StartSplitWidth: splitWidthPx, BarStartX: baseX, BarWidthPx: baseW, DeltaPx: 0 });
                          }}
                          onPointerCancel={clearDragState}
                          onDragEnd={clearDragState}
                          onKeyDown={(e) => handleRowKeyDown(e as unknown as ReactKeyboardEvent<HTMLElement>, node)}
                          style={{
                            cursor: ReadOnly || mergedConfig.allowDragReschedule === false ? 'pointer' : 'grab',
                            touchAction: ReadOnly || mergedConfig.allowDragReschedule === false ? undefined : 'none',
                          }}
                        />
                      ) : RenderTaskBar ? (
                        <foreignObject x={x} y={barY} width={w} height={BAR_HEIGHT_PX}>
                          {RenderTaskBar(node)}
                        </foreignObject>
                      ) : (
                        <g
                          role="button"
                          tabIndex={0}
                          data-gantt-bar={node.ID}
                          aria-label={`${node.Name}, ${node.DurationDays} days, ${node.ProgressPct}% complete${isCrit ? ', critical path' : ''}${node.Variance ? `, ${node.Variance.Label}` : ''}`}
                          onClick={() => selectTask(node.ID)}
                          onPointerDown={(e) => {
                            if (ReadOnly || mergedConfig.allowDragReschedule === false) return;
                            startDrag({ Mode: 'move', TaskId: node.ID, StartClientX: e.clientX, StartSplitWidth: splitWidthPx, BarStartX: baseX, BarWidthPx: baseW, DeltaPx: 0 });
                          }}
                          onPointerCancel={clearDragState}
                          onDragEnd={clearDragState}
                          onKeyDown={(e) => handleRowKeyDown(e as unknown as ReactKeyboardEvent<HTMLElement>, node)}
                          style={{
                            cursor: ReadOnly || mergedConfig.allowDragReschedule === false ? 'pointer' : 'grab',
                            touchAction: ReadOnly || mergedConfig.allowDragReschedule === false ? undefined : 'none',
                          }}
                        >
                          <rect x={x} y={barY} width={w} height={BAR_HEIGHT_PX} rx={4} fill={fill} />
                          {node.ProgressPct > 0 && (
                            <rect
                              x={x}
                              y={barY}
                              width={progressW}
                              height={BAR_HEIGHT_PX}
                              rx={4}
                              fill="var(--mj-display-gantt-bar-progress-bg)"
                            />
                          )}
                          {/* Pointer progress drag handle */}
                          {!ReadOnly && (
                            <circle
                              cx={x + progressW}
                              cy={barY + BAR_HEIGHT_PX}
                              r={4}
                              fill="var(--mj-display-accent)"
                              data-gantt-progress-handle={node.ID}
                              style={{ cursor: 'ew-resize', touchAction: 'none' }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                startDrag({ Mode: 'progress', TaskId: node.ID, StartClientX: e.clientX, StartSplitWidth: splitWidthPx, BarStartX: baseX, BarWidthPx: baseW, DeltaPx: 0 });
                              }}
                              onPointerCancel={clearDragState}
                              onDragEnd={clearDragState}
                            />
                          )}
                          {/* Pointer resize handle on right edge */}
                          {!ReadOnly && mergedConfig.allowDragResize !== false && (
                            <rect
                              x={x + w - RESIZE_HANDLE_PX}
                              y={barY}
                              width={RESIZE_HANDLE_PX}
                              height={BAR_HEIGHT_PX}
                              rx={2}
                              fill="transparent"
                              data-gantt-resize-handle={node.ID}
                              style={{ cursor: 'ew-resize', touchAction: 'none' }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                startDrag({ Mode: 'resize', TaskId: node.ID, StartClientX: e.clientX, StartSplitWidth: splitWidthPx, BarStartX: baseX, BarWidthPx: baseW, DeltaPx: 0 });
                              }}
                              onPointerCancel={clearDragState}
                              onDragEnd={clearDragState}
                            />
                          )}
                          {/* Pointer link connector dot */}
                          {!ReadOnly && mergedConfig.allowLinkEditing !== false && (
                            <circle
                              cx={x + w + 6}
                              cy={barY + BAR_HEIGHT_PX / 2}
                              r={4}
                              fill="var(--mj-display-bg-elevated)"
                              stroke="var(--mj-display-border-strong)"
                              data-gantt-link-handle={node.ID}
                              style={{ cursor: 'crosshair', touchAction: 'none' }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                startDrag({ Mode: 'link', TaskId: node.ID, StartClientX: e.clientX, StartSplitWidth: splitWidthPx, BarStartX: baseX, BarWidthPx: baseW, DeltaPx: 0 });
                              }}
                              onPointerCancel={clearDragState}
                              onDragEnd={clearDragState}
                            />
                          )}
                          {node.Variance && (
                            <text x={x + w + 14} y={barY + 14} fontSize={10} fill="var(--mj-display-text-muted)">
                              {node.Variance.Label}
                            </text>
                          )}
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {mergedConfig.showResourceLoad && resourceLoad.length > 0 && (
            <div className="mj-gantt-resource-strip" aria-label="Resource load strip">
              {resourceLoad.slice(0, 12).map((bucket) => (
                <span
                  key={`${bucket.Assignee}-${bucket.DateIso}`}
                  className={`mj-display-badge${bucket.IsOverAllocated ? ' mj-gantt-resource-over' : ''}`}
                >
                  {bucket.Assignee} ({bucket.DateIso}): {bucket.AllocatedHours}h/{bucket.CapacityHours}h
                </span>
              ))}
            </div>
          )}

          <ScreenReaderDataTable
            Caption={`${AriaLabel} schedule table`}
            Headers={['Task', 'Start', 'End', 'Duration', 'Progress', 'Path', 'Variance']}
            Rows={srRows}
          />
        </>
      )}
    </div>
  );
});
