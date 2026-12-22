/**
 * Pure L1R `GanttChart` widget — 100% MJ-owned pure L0 CPM / auto-schedule / WBS rollup /
 * baseline variance / milestones / resource load / Bezier dependency arrows / keyboard editing.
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
  type ReactNode,
} from 'react';
import {
  AddDays,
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
import { ClampNumber, ResolveDatasetSchema } from '../core/record-utils.js';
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
const ZOOM_ORDER: readonly GanttZoomLevel[] = ['hour', 'day', 'week', 'month', 'quarter', 'year', 'fit_all'];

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

  const extracted = useMemo(
    () => ExtractGanttTasksAndLinks(Data, mergedConfig, resolvedSchema, GetRecordKey),
    [Data, mergedConfig, resolvedSchema, GetRecordKey],
  );

  const [tasks, setTasks] = useState<GanttWbsTaskInput[]>(() => extracted.Tasks);
  const [links, setLinks] = useState<GanttDependencyLink[]>(() => [...(propLinks ?? extracted.Links)]);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set(mergedConfig.collapsedTaskIds ?? []));
  const [zoomLevel, setZoomLevel] = useState<GanttZoomLevel>(mergedConfig.zoomLevel ?? 'week');
  const [splitWidthPx, setSplitWidthPx] = useState<number>(mergedConfig.splitPaneWidthPx ?? 280);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [pendingLinkFromId, setPendingLinkFromId] = useState<string | null>(null);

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

  const cpmSchedule = useMemo(() => {
    const parentIdSet = new Set(tasks.map((t) => t.ParentID).filter((p): p is string => Boolean(p)));
    const leafInputs = tasks
      .filter((t) => !parentIdSet.has(t.ID))
      .map((t) => ({
        ID: t.ID,
        Name: t.Name,
        StartDate: t.StartDate,
        DurationDays: Math.max(0, Math.round((t.EndDate.getTime() - t.StartDate.getTime()) / 86_400_000)),
      }));
    return GanttCpmEngine.ComputeSchedule(leafInputs, links, calendar);
  }, [tasks, links, calendar]);

  const criticalTaskSet = useMemo(() => new Set(cpmSchedule.CriticalTaskIds), [cpmSchedule.CriticalTaskIds]);
  const criticalLinkSet = useMemo(() => new Set(cpmSchedule.CriticalLinkIds), [cpmSchedule.CriticalLinkIds]);

  const wbsNodes = useMemo(() => {
    const enriched = tasks.map((t) => ({ ...t, IsCritical: criticalTaskSet.has(t.ID) }));
    return GanttWbsEngine.ComputeRollups(enriched);
  }, [tasks, criticalTaskSet]);

  const visibleNodes = useMemo(() => FilterVisibleWbsNodes(wbsNodes, collapsedIds), [wbsNodes, collapsedIds]);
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
    visibleNodes.forEach((n, idx) => map.set(n.ID, idx));
    return map;
  }, [visibleNodes]);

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
      if (ReadOnly || mergedConfig.allowDragReschedule === false) return;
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
        const cpmInputs = nextTasks.map((t) => ({
          ID: t.ID,
          Name: t.Name,
          StartDate: t.StartDate,
          DurationDays: Math.max(0, Math.round((t.EndDate.getTime() - t.StartDate.getTime()) / 86_400_000)),
        }));
        const cascaded = GanttCpmEngine.CascadeReschedule(cpmInputs, links, taskId, newStart, calendar);
        if (!cascaded.HasCycle) {
          const byId = new Map(cascaded.Tasks.map((ct) => [ct.ID, ct]));
          nextTasks = nextTasks.map((t) => {
            const c = byId.get(t.ID);
            if (!c || t.ID === taskId) return t;
            if (c.EarlyStart.getTime() !== t.StartDate.getTime()) {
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
    [ReadOnly, mergedConfig.allowDragReschedule, mergedConfig.autoSchedule, tasks, links, calendar, OnBeforeTaskReschedule, OnAfterTaskReschedule, Announce],
  );

  const resizeTask = useCallback(
    (taskId: string, deltaEndDays: number) => {
      if (ReadOnly || mergedConfig.allowDragResize === false) return;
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

  const adjustProgress = useCallback(
    (taskId: string, deltaPct: number) => {
      if (ReadOnly) return;
      const target = tasks.find((t) => t.ID === taskId);
      if (!target) return;
      const oldPct = target.ProgressPct ?? 0;
      const newPct = ClampNumber(oldPct + deltaPct, 0, 100);
      const before = new BeforeTaskProgressChangeEventArgs(GANTT_SOURCE, taskId, oldPct, newPct);
      OnBeforeTaskProgressChange?.(before);
      if (before.Cancel) return;
      setTasks((prev) => prev.map((t) => (t.ID === taskId ? { ...t, ProgressPct: newPct } : t)));
      Announce(`${target.Name} progress ${newPct}%`);
    },
    [ReadOnly, tasks, OnBeforeTaskProgressChange, Announce],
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
      SelectItems: (keys) => setSelectedTaskId(keys[0] ?? null),
      ClearSelection: () => { setSelectedTaskId(null); setSelectedLinkId(null); setPendingLinkFromId(null); },
      ExpandAll: () => setCollapsedIds(new Set()),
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
    [extracted.Tasks, shiftZoom, wbsNodes, handleExport, zoomLevel, splitWidthPx, collapsedIds, selectedTaskId, OnStateChange],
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
      else setSelectedTaskId(node.ID);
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
    if (event.key === 'Delete' && selectedLinkId) {
      event.preventDefault();
      deleteLink(selectedLinkId);
    }
  };

  const chartHeight = HEADER_HEIGHT_PX + Math.max(1, visibleNodes.length) * ROW_HEIGHT_PX;
  const chartWidth = Math.max(480, viewport.TotalWidthPx);

  // Build non-working day bands for shading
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
                style={{
                  height: `${HEADER_HEIGHT_PX}px`,
                  display: 'flex',
                  alignItems: 'center',
                  padding: '0 10px',
                  fontWeight: 600,
                  fontSize: '0.75rem',
                  borderBottom: '1px solid var(--mj-display-border-strong)',
                  background: 'var(--mj-display-bg-elevated)',
                }}
              >
                Task / WBS
              </div>
              {visibleNodes.map((node) => {
                const isSelected = selectedTaskId === node.ID;
                const isCollapsed = collapsedIds.has(node.ID);
                return (
                  <div
                    key={node.ID}
                    role="row"
                    aria-level={node.Depth + 1}
                    tabIndex={0}
                    aria-selected={isSelected}
                    aria-expanded={node.IsSummary ? !isCollapsed : undefined}
                    onClick={() => setSelectedTaskId(node.ID)}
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
                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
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
                    </span>
                    <span style={{ fontSize: '0.7rem', color: 'var(--mj-display-text-muted)', flexShrink: 0 }}>
                      {node.IsMilestone ? '◆' : `${node.DurationDays}d`} · {node.ProgressPct}%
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
                role="img"
                aria-label={`${AriaLabel} timeline bars`}
              >
                {/* Weekend / holiday bands */}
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

                {/* Header divider */}
                <rect x={0} y={0} width={chartWidth} height={HEADER_HEIGHT_PX} fill="var(--mj-display-bg-elevated)" />
                <line x1={0} y1={HEADER_HEIGHT_PX} x2={chartWidth} y2={HEADER_HEIGHT_PX} stroke="var(--mj-display-border-strong)" />

                {/* Today marker line */}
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

                {/* Bezier dependency arrows */}
                {mergedConfig.showDependencies !== false &&
                  links.map((link) => {
                    const fromIdx = rowIndexById.get(link.PredecessorID);
                    const toIdx = rowIndexById.get(link.SuccessorID);
                    if (fromIdx === undefined || toIdx === undefined) return null;
                    const fromNode = visibleNodes[fromIdx]!;
                    const toNode = visibleNodes[toIdx]!;
                    const fx = DateToPixelX(fromNode.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                    const fw = Math.max(8, fromNode.DurationDays * viewport.PixelsPerDay);
                    const tx = DateToPixelX(toNode.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                    const tw = Math.max(8, toNode.DurationDays * viewport.PixelsPerDay);
                    const d = BuildBezierLinkPath(
                      link.Type,
                      { X: fx, Width: fw, CenterY: HEADER_HEIGHT_PX + fromIdx * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2 },
                      { X: tx, Width: tw, CenterY: HEADER_HEIGHT_PX + toIdx * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2 },
                    );
                    const isCritical = mergedConfig.showCriticalPath !== false && criticalLinkSet.has(link.ID);
                    return (
                      <path
                        key={link.ID}
                        d={d}
                        fill="none"
                        stroke={isCritical ? 'var(--mj-display-gantt-critical-link)' : 'var(--mj-display-border-strong)'}
                        strokeWidth={selectedLinkId === link.ID ? 3 : isCritical ? 2 : 1.5}
                        data-critical={isCritical ? 'true' : 'false'}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setSelectedLinkId(link.ID)}
                      />
                    );
                  })}

                {/* Task bars, summary bars, baseline ghost bars, and diamond milestones */}
                {visibleNodes.map((node, idx) => {
                  const rowY = HEADER_HEIGHT_PX + idx * ROW_HEIGHT_PX;
                  const barY = rowY + (ROW_HEIGHT_PX - BAR_HEIGHT_PX) / 2;
                  const x = DateToPixelX(node.StartDate, viewport.WindowStart, viewport.PixelsPerDay);
                  const w = Math.max(10, node.DurationDays * viewport.PixelsPerDay);
                  const isCrit = mergedConfig.showCriticalPath !== false && node.IsCritical;
                  const rawTask = tasks.find((t) => t.ID === node.ID);

                  const fill = node.IsSummary
                    ? 'var(--mj-display-gantt-summary-bg)'
                    : isCrit
                      ? 'var(--mj-display-gantt-critical-bg)'
                      : 'var(--mj-display-gantt-bar-bg)';

                  return (
                    <g key={node.ID}>
                      <line x1={0} y1={rowY + ROW_HEIGHT_PX} x2={chartWidth} y2={rowY + ROW_HEIGHT_PX} stroke="var(--mj-display-border)" />

                      {/* Baseline ghost bar */}
                      {mergedConfig.showBaselines !== false && rawTask?.BaselineStartDate && rawTask.BaselineEndDate && (
                        <rect
                          x={DateToPixelX(rawTask.BaselineStartDate, viewport.WindowStart, viewport.PixelsPerDay)}
                          y={barY + BAR_HEIGHT_PX - 4}
                          width={Math.max(
                            8,
                            Math.round((rawTask.BaselineEndDate.getTime() - rawTask.BaselineStartDate.getTime()) / 86_400_000) *
                              viewport.PixelsPerDay,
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
                          onClick={() => setSelectedTaskId(node.ID)}
                          onKeyDown={(e) => handleRowKeyDown(e as unknown as ReactKeyboardEvent<HTMLElement>, node)}
                        />
                      ) : RenderTaskBar ? (
                        <foreignObject x={x} y={barY} width={w} height={BAR_HEIGHT_PX}>
                          {RenderTaskBar(node)}
                        </foreignObject>
                      ) : (
                        <g
                          role="button"
                          tabIndex={0}
                          aria-label={`${node.Name}, ${node.DurationDays} days, ${node.ProgressPct}% complete${isCrit ? ', critical path' : ''}${node.Variance ? `, ${node.Variance.Label}` : ''}`}
                          onClick={() => setSelectedTaskId(node.ID)}
                          onKeyDown={(e) => handleRowKeyDown(e as unknown as ReactKeyboardEvent<HTMLElement>, node)}
                        >
                          <rect x={x} y={barY} width={w} height={BAR_HEIGHT_PX} rx={4} fill={fill} />
                          {node.ProgressPct > 0 && (
                            <rect
                              x={x}
                              y={barY}
                              width={(w * node.ProgressPct) / 100}
                              height={BAR_HEIGHT_PX}
                              rx={4}
                              fill="var(--mj-display-gantt-bar-progress-bg)"
                            />
                          )}
                          {node.Variance && (
                            <text x={x + w + 6} y={barY + 14} fontSize={10} fill="var(--mj-display-text-muted)">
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
