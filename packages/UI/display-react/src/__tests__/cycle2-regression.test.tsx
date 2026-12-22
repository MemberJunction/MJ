/**
 * Cycle 2 regression tests covering findings F-1 through F-9.
 */

import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarDisplay,
  ChartDisplay,
  DataGrid,
  EscapeCsvCell,
  EscapeTsvCell,
  ExportRecordsToCsv,
  ExportRecordsToTsv,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  RecordCard,
  TimelineFeed,
  TreeView,
  type DisplayWidgetHandle,
} from '../index.js';

describe('Cycle 2 Regression Suite (F-1..F-9)', () => {
  afterEach(() => {
    cleanup();
  });

  it('F-1: DataGrid virtualizes with spacer rows and reaches the last row of an 80-row dataset', () => {
    const rows = Array.from({ length: 80 }, (_, idx) => ({ ID: `r${idx}`, Name: `Row ${idx}`, Value: idx }));
    const { container } = render(<DataGrid Data={rows} Config={{ showPager: false, rowHeight: 40 }} />);

    const scrollEl = container.querySelector('.mj-grid-scroll') as HTMLDivElement;
    expect(scrollEl).not.toBeNull();
    expect(scrollEl.style.maxHeight).toBe('480px');
    expect(screen.getByTestId('grid-spacer-bottom')).toBeTruthy();
    expect(screen.queryByText('Row 79')).toBeNull();

    Object.defineProperty(scrollEl, 'scrollTop', { value: 80 * 40 - 480, writable: true, configurable: true });
    fireEvent.scroll(scrollEl);

    expect(screen.getByTestId('grid-spacer-top')).toBeTruthy();
    expect(screen.getByText('Row 79')).toBeTruthy();
  });

  it('F-2: GanttChart computes working-day durations and cascades across weekends without inflating duration', () => {
    const tasks = [
      { ID: 'a', Name: 'Task A', StartDate: '2026-06-01', EndDate: '2026-06-03' }, // Mon -> Wed (2 working days)
      { ID: 'b', Name: 'Task B', StartDate: '2026-06-03', EndDate: '2026-06-10' }, // Wed -> next Wed (5 working days, 7 calendar days)
    ];
    const onAfterReschedule = vi.fn();
    const { container } = render(
      <GanttChart
        Data={tasks}
        Links={[{ ID: 'l1', PredecessorID: 'a', SuccessorID: 'b', Type: 'FS' }]}
        Config={{ startDateField: 'StartDate', endDateField: 'EndDate', autoSchedule: true }}
        OnAfterTaskReschedule={onAfterReschedule}
      />,
    );

    const treegrid = screen.getByRole('treegrid', { name: /Gantt chart task list/i });
    fireEvent.keyDown(within(treegrid).getByRole('row', { name: /Task A/i }), { key: 'ArrowRight' });

    expect(onAfterReschedule).toHaveBeenCalledTimes(1);
    expect(onAfterReschedule.mock.calls[0]![0].CascadedTaskIds).toContain('b');

    // Task A moved Mon->Tue (finishing Thu 2026-06-04).
    // Task B (5 working days) must start Thu 2026-06-04 and finish Thu 2026-06-11 (skipping Sat/Sun), NOT 2026-06-16.
    const srTable = container.querySelector('table.mj-sr-only')!;
    const bRow = Array.from(srTable.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes('Task B'))!;
    const cells = Array.from(bRow.querySelectorAll('td')).map((td) => td.textContent);
    expect(cells[1]).toBe('2026-06-04');
    expect(cells[2]).toBe('2026-06-11');
  });

  it('F-3: GanttChart supports pointer reschedule, resize, progress drag, drag-to-link, and splitter resize', () => {
    const firePointer = (target: EventTarget, type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clientX', { value: clientX });
      act(() => {
        target.dispatchEvent(ev);
      });
    };

    const onReschedule = vi.fn();
    const onResize = vi.fn();
    const onProgress = vi.fn();
    const onLinkCreate = vi.fn();

    const { container } = render(
      <GanttChart
        Data={[
          { ID: 't1', Name: 'Alpha', StartDate: '2026-06-01', EndDate: '2026-06-05', ProgressPct: 20 },
          { ID: 't2', Name: 'Beta', StartDate: '2026-06-06', EndDate: '2026-06-10', ProgressPct: 10 },
        ]}
        Config={{ startDateField: 'StartDate', endDateField: 'EndDate', progressField: 'ProgressPct', zoomLevel: 'week' }}
        OnAfterTaskReschedule={onReschedule}
        OnAfterTaskResize={onResize}
        OnBeforeTaskProgressChange={onProgress}
        OnAfterLinkCreate={onLinkCreate}
      />,
    );

    // Drag to reschedule
    const bar1 = container.querySelector('[data-gantt-bar="t1"]')!;
    firePointer(bar1, 'pointerdown', 100);
    firePointer(window, 'pointerup', 144); // ~2 days at 22px/day
    expect(onReschedule).toHaveBeenCalledTimes(1);

    // Drag to resize
    const resizeHandle = container.querySelector('[data-gantt-resize-handle="t1"]')!;
    firePointer(resizeHandle, 'pointerdown', 200);
    firePointer(window, 'pointerup', 244);
    expect(onResize).toHaveBeenCalledTimes(1);

    // Progress drag
    const progressHandle = container.querySelector('[data-gantt-progress-handle="t1"]')!;
    firePointer(progressHandle, 'pointerdown', 100);
    firePointer(window, 'pointerup', 140);
    expect(onProgress).toHaveBeenCalledTimes(1);

    // Drag to link
    const linkHandle = container.querySelector('[data-gantt-link-handle="t1"]')!;
    const targetTask = container.querySelector('[data-gantt-task-id="t2"]')!;
    firePointer(linkHandle, 'pointerdown', 150);
    firePointer(targetTask, 'pointerup', 260);
    expect(onLinkCreate).toHaveBeenCalledTimes(1);

    // Pointer splitter resize
    const splitter = screen.getByRole('separator', { name: 'Resize WBS pane' });
    firePointer(splitter, 'pointerdown', 280);
    firePointer(window, 'pointermove', 340);
    firePointer(window, 'pointerup', 340);
    expect(splitter.getAttribute('aria-valuenow')).toBe('340');
  });

  it('F-3: HierarchyTree, TreeView, and CalendarDisplay support pointer drag operations routed through cancelable events', () => {
    const onHierReparent = vi.fn();
    const { container: hCont } = render(
      <HierarchyTree
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'Root', ParentID: null },
          { ID: 'a', Name: 'Node A', ParentID: 'root' },
          { ID: 'b', Name: 'Node B', ParentID: 'root' },
        ]}
        OnAfterNodeReparent={onHierReparent}
      />,
    );
    fireEvent.pointerDown(hCont.querySelector('[data-node-id="a"]')!);
    fireEvent.pointerUp(hCont.querySelector('[data-node-id="b"]')!);
    expect(onHierReparent).toHaveBeenCalledTimes(1);
    expect(onHierReparent.mock.calls[0]![0].NewParentId).toBe('b');
    cleanup();

    const onTreeReparent = vi.fn();
    const { container: tCont } = render(
      <TreeView
        Data={[]}
        Nodes={[
          { ID: 'r', Name: 'Root', ParentID: null },
          { ID: 'x', Name: 'Item X', ParentID: 'r' },
          { ID: 'y', Name: 'Item Y', ParentID: 'r' },
        ]}
        OnAfterNodeReparent={onTreeReparent}
      />,
    );
    const treeItemX = tCont.querySelector('[data-node-id="x"]')!;
    const treeItemY = tCont.querySelector('[data-node-id="y"]')!;
    fireEvent.dragStart(treeItemX);
    fireEvent.dragOver(treeItemY);
    fireEvent.drop(treeItemY);
    expect(onTreeReparent).toHaveBeenCalledTimes(1);
    expect(onTreeReparent.mock.calls[0]![0].NewParentId).toBe('y');
    cleanup();

    const onCalMove = vi.fn();
    const { container: cCont } = render(
      <CalendarDisplay
        Data={[{ ID: 'ev1', Name: 'Standup', StartDate: '2026-05-10' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', titleField: 'Name', mode: 'month' }}
        OnAfterCalendarEventMove={onCalMove}
      />,
    );
    const pill = screen.getByRole('button', { name: 'Standup' });
    const targetCell = cCont.querySelector('[data-calendar-day="2026-05-12"]')!;
    fireEvent.dragStart(pill);
    fireEvent.dragOver(targetCell);
    fireEvent.drop(targetCell);
    expect(onCalMove).toHaveBeenCalledTimes(1);
  });

  it('F-4: Keyboard activation works for ChartDisplay marks, DataGrid edit, Gantt links, Pivot cells, Graph edges, Calendar quick-create, TreeView roving focus, and RecordCard nested buttons', () => {
    // ChartDisplay scatter, horizontal bar, line dots
    for (const cfg of [
      { chartType: 'scatter' as const, categoryField: 'X', valueField: 'Y' },
      { chartType: 'bar' as const, orientation: 'horizontal' as const, categoryField: 'Cat', valueField: 'Val' },
      { chartType: 'line' as const, categoryField: 'Cat', valueField: 'Val' },
    ]) {
      const onClick = vi.fn();
      const { container } = render(
        <ChartDisplay
          Data={[{ Cat: 'Q1', X: 1, Y: 2, Val: 10 }]}
          Config={cfg}
          OnAfterChartSegmentClick={onClick}
        />,
      );
      const mark = container.querySelector('svg [role="button"]')!;
      fireEvent.keyDown(mark, { key: 'Enter' });
      fireEvent.keyDown(mark, { key: ' ' });
      expect(onClick).toHaveBeenCalledTimes(2);
      cleanup();
    }

    // DataGrid keyboard inline edit
    const onAfterEdit = vi.fn();
    render(
      <DataGrid
        Data={[{ ID: '1', Name: 'Acme' }]}
        Config={{ enableInlineEdit: true }}
        OnAfterCellEdit={onAfterEdit}
      />,
    );
    const cell = screen.getByText('Acme').closest('td')!;
    expect(cell.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(cell, { key: 'Enter' });
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Acme Updated' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAfterEdit).toHaveBeenCalledTimes(1);
    expect(onAfterEdit.mock.calls[0]![0].NewValue).toBe('Acme Updated');
    cleanup();

    // Gantt link keyboard selection + Delete
    const onLinkDelete = vi.fn();
    const { container: gCont } = render(
      <GanttChart
        Data={[
          { ID: 't1', Name: 'One', StartDate: '2026-06-01', EndDate: '2026-06-03' },
          { ID: 't2', Name: 'Two', StartDate: '2026-06-04', EndDate: '2026-06-06' },
        ]}
        Links={[{ ID: 'l1', PredecessorID: 't1', SuccessorID: 't2', Type: 'FS' }]}
        OnAfterLinkDelete={onLinkDelete}
      />,
    );
    const linkPath = gCont.querySelector('[data-link-id="l1"]')!;
    expect(linkPath.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(linkPath, { key: 'Enter' });
    expect(linkPath.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(linkPath, { key: 'Delete' });
    expect(onLinkDelete).toHaveBeenCalledTimes(1);
    cleanup();

    // Pivot cell keyboard drill-down
    const onPivotClick = vi.fn();
    render(
      <PivotTable
        Data={[{ Region: 'East', Quarter: 'Q1', Revenue: 100 }]}
        Config={{ rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Revenue', op: 'sum' }] }}
        OnAfterPivotCellClick={onPivotClick}
      />,
    );
    const pivotCell = screen.getAllByRole('cell')[0]!;
    expect(pivotCell.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(pivotCell, { key: 'Enter' });
    expect(onPivotClick).toHaveBeenCalledTimes(1);
    cleanup();

    // Graph edge keyboard selection
    const onEdgeSelect = vi.fn();
    const { container: grCont } = render(
      <GraphDisplay
        Data={[]}
        Nodes={[{ ID: 'n1', Label: 'A' }, { ID: 'n2', Label: 'B' }]}
        Edges={[{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'rel' }]}
        OnBeforeGraphEdgeSelect={onEdgeSelect}
      />,
    );
    const edgeEl = grCont.querySelector('[data-edge-id="e1"]')!;
    expect(edgeEl.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(edgeEl, { key: 'Enter' });
    expect(onEdgeSelect).toHaveBeenCalledTimes(1);
    cleanup();

    // Calendar quick-create keyboard focusability
    const onQuickCreate = vi.fn();
    const { container: calCont } = render(
      <CalendarDisplay
        Data={[{ ID: 'e1', Name: 'Demo', StartDate: '2026-05-10' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', enableQuickCreate: true }}
        OnBeforeCalendarQuickCreate={onQuickCreate}
      />,
    );
    const dayCell = calCont.querySelector('[data-calendar-day="2026-05-15"]')!;
    expect(dayCell.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(dayCell, { key: 'Enter' });
    expect(onQuickCreate).toHaveBeenCalledTimes(1);
    cleanup();

    // TreeView roving tabindex + ArrowDown/Up/Home/End + nested button guard
    const onTreeSelect = vi.fn();
    render(
      <TreeView
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'Root', ParentID: null },
          { ID: 'c1', Name: 'Child 1', ParentID: 'root' },
          { ID: 'c2', Name: 'Child 2', ParentID: 'root' },
        ]}
        OnAfterNodeSelect={onTreeSelect}
      />,
    );
    const items = screen.getAllByRole('treeitem');
    expect(items[0]!.getAttribute('tabindex')).toBe('0');
    expect(items[1]!.getAttribute('tabindex')).toBe('-1');
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(items[1]!.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(items[2]!.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(items[2]!, { key: 'Home' });
    expect(items[0]!.getAttribute('tabindex')).toBe('0');

    // Pressing Enter on nested expand button must NOT select the node
    const expandBtn = screen.getByRole('button', { name: 'Collapse Root' });
    fireEvent.keyDown(expandBtn, { key: 'Enter' });
    expect(onTreeSelect).not.toHaveBeenCalled();
    cleanup();

    // RecordCard ignores Enter/Space originating from nested action button
    const onActivate = vi.fn();
    render(
      <RecordCard
        Record={{ ID: '1', Name: 'Card One' }}
        RecordKey="1"
        OnActivate={onActivate}
        RenderCardActions={() => <button type="button">Edit</button>}
      />,
    );
    const editBtn = screen.getByRole('button', { name: 'Edit' });
    fireEvent.keyDown(editBtn, { key: 'Enter' });
    fireEvent.keyDown(editBtn, { key: ' ' });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('F-5: HierarchyTree seeds collapsedIds from initialExpandDepth once so nodes can be expanded interactively and via ExpandAll', () => {
    const ref = createRef<DisplayWidgetHandle>();
    render(
      <HierarchyTree
        ref={ref}
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'CEO', ParentID: null },
          { ID: 'mid', Name: 'VP', ParentID: 'root' },
          { ID: 'leaf', Name: 'Engineer', ParentID: 'mid' },
        ]}
        Config={{ initialExpandDepth: 1 }}
      />,
    );

    // Leaf is initially collapsed behind depth 1
    expect(screen.queryByRole('treeitem', { name: /Engineer/i })).toBeNull();

    // Expand VP via Space -> Engineer becomes visible
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /VP/i }), { key: ' ' });
    expect(screen.getByRole('treeitem', { name: /Engineer/i })).toBeTruthy();

    // CollapseAll then ExpandAll also expands everything
    act(() => {
      ref.current!.CollapseAll();
    });
    expect(screen.queryByRole('treeitem', { name: /Engineer/i })).toBeNull();
    act(() => {
      ref.current!.ExpandAll();
    });
    expect(screen.getByRole('treeitem', { name: /Engineer/i })).toBeTruthy();
  });

  it('F-8: MapDisplay, TimelineFeed, GanttChart, KanbanBoard, ChartDisplay, CalendarDisplay, and PivotTable honor advertised config keys', () => {
    // MapDisplay cluster + choropleth
    const { container: mapCluster } = render(
      <MapDisplay
        Data={[
          { ID: '1', Name: 'SF1', Latitude: 37.77, Longitude: -122.41, Region: 'West', Sales: 50 },
          { ID: '2', Name: 'SF2', Latitude: 37.78, Longitude: -122.42, Region: 'West', Sales: 70 },
        ]}
        Config={{ renderMode: 'cluster', latitudeField: 'Latitude', longitudeField: 'Longitude' }}
      />,
    );
    expect(mapCluster.querySelector('[data-map-cluster="true"]')).not.toBeNull();
    cleanup();

    const { container: mapChoro } = render(
      <MapDisplay
        Data={[{ ID: '1', Name: 'NYC', Latitude: 40.71, Longitude: -74.0, Region: 'East', Sales: 120 }]}
        Config={{ renderMode: 'choropleth', regionField: 'Region', metricField: 'Sales' }}
      />,
    );
    expect(mapChoro.querySelector('[data-map-region="East"]')).not.toBeNull();
    cleanup();

    // TimelineFeed today marker + zoom grouping + progress + swimlane
    const { container: tlCont } = render(
      <TimelineFeed
        Data={[{ ID: '1', Name: 'Launch', Date: '2026-03-01', EndDate: '2026-03-05', Lane: 'Core', Progress: 60 }]}
        Config={{ dateFieldName: 'Date', endDateFieldName: 'EndDate', swimlaneField: 'Lane', progressField: 'Progress', showTodayMarker: true }}
      />,
    );
    expect(screen.getByTestId('timeline-today-marker')).toBeTruthy();
    expect(tlCont.textContent).toContain('Core');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(tlCont.querySelector('[data-zoom-grouping="week"]')).not.toBeNull();
    cleanup();

    // GanttChart leftColumns, swimlaneField, statusField, colorByField
    const { container: ganttCont } = render(
      <GanttChart
        Data={[
          { ID: '1', Name: 'Design', StartDate: '2026-06-01', EndDate: '2026-06-03', Team: 'UX', Status: 'Active', Category: 'A' },
        ]}
        Config={{ leftColumns: ['Name', 'Status', 'Duration'], swimlaneField: 'Team', statusField: 'Status', colorByField: 'Category' }}
      />,
    );
    expect(ganttCont.textContent).toContain('UX');
    expect(ganttCont.textContent).toContain('Active');
    cleanup();

    // KanbanBoard card fields + summary
    render(
      <KanbanBoard
        Data={[{ ID: '1', Title: 'Task 1', Status: 'Todo', Sub: 'Backend', Badge: 'Bug', Priority: 'High', Due: '2026-06-10', Owner: 'AL', Pct: 40, Points: 5 }]}
        Config={{
          groupByField: 'Status',
          titleField: 'Title',
          subtitleField: 'Sub',
          badgeField: 'Badge',
          priorityField: 'Priority',
          dueDateField: 'Due',
          avatarField: 'Owner',
          progressField: 'Pct',
          summaryField: 'Points',
          summaryOp: 'sum',
        }}
      />,
    );
    expect(screen.getByText('Backend')).toBeTruthy();
    expect(screen.getByText('Bug')).toBeTruthy();
    expect(screen.getByText('High')).toBeTruthy();
    expect(screen.getByTestId('kanban-summary-Todo').textContent).toBe('5');
    cleanup();

    // ChartDisplay showDataLabels + legendPosition
    const { container: chartCont } = render(
      <ChartDisplay
        Data={[{ Cat: 'Q1', Val: 42 }]}
        Config={{ chartType: 'bar', categoryField: 'Cat', valueField: 'Val', op: 'sum', showDataLabels: true, legendPosition: 'right' }}
      />,
    );
    expect(chartCont.textContent).toContain('42');
    expect(chartCont.querySelector('.mj-display-legend--side')).not.toBeNull();
    cleanup();

    // CalendarDisplay showMiniMonth
    render(
      <CalendarDisplay
        Data={[{ ID: '1', Name: 'Event', StartDate: '2026-05-01' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', showMiniMonth: true }}
      />,
    );
    expect(screen.getByRole('navigation', { name: 'Mini month navigator' })).toBeTruthy();
    cleanup();

    // PivotTable collapsedColumnKeys
    const { container: pivotCont } = render(
      <PivotTable
        Data={[
          { Region: 'East', Quarter: 'Q1', Revenue: 10 },
          { Region: 'East', Quarter: 'Q2', Revenue: 20 },
        ]}
        Config={{ rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Revenue', op: 'sum' }], collapsedColumnKeys: ['Q2'] }}
      />,
    );
    expect(pivotCont.querySelector('thead')?.textContent).toContain('Q1');
    expect(pivotCont.querySelector('thead')?.textContent).not.toContain('Q2');
  });

  it('F-9: Export utilities keep negative numbers numeric and neutralize formula strings in both CSV and TSV', () => {
    expect(EscapeCsvCell(-5)).toBe('-5');
    expect(EscapeCsvCell(-3.14)).toBe('-3.14');
    expect(EscapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(EscapeCsvCell('+cmd')).toBe("'+cmd");
    expect(EscapeCsvCell('-1+1')).toBe("'-1+1");
    expect(EscapeCsvCell('@SUM(1)')).toBe("'@SUM(1)");

    expect(EscapeTsvCell(-5)).toBe('-5');
    expect(EscapeTsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(EscapeTsvCell('a\tb\nc')).toBe('a b c');

    const records = [{ Amount: -5, Note: '=HYPERLINK("https://evil")' }];
    const csv = ExportRecordsToCsv(records, ['Amount', 'Note']);
    expect(csv).toContain('\n-5,');
    expect(csv).toContain("'=HYPERLINK");

    const tsv = ExportRecordsToTsv(records, ['Amount', 'Note']);
    expect(tsv).toContain('\n-5\t');
    expect(tsv).toContain("'=HYPERLINK");
  });

  it('F-10: Aborted drags clear state on dragend/pointercancel across all 4 widgets, drop path works, and Gantt SVG handles set touch-action: none', () => {
    const firePointer = (target: EventTarget, type: 'pointerdown' | 'pointerup' | 'pointercancel', clientX: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clientX', { value: clientX });
      act(() => {
        target.dispatchEvent(ev);
      });
    };

    // --- CalendarDisplay: no conflicting pointer path, abort on dragend (not pointercancel), real onDrop ---
    const onCalMove = vi.fn();
    const { container: cCont } = render(
      <CalendarDisplay
        Data={[{ ID: 'ev1', Name: 'Standup', StartDate: '2026-05-10' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', titleField: 'Name', mode: 'month' }}
        OnAfterCalendarEventMove={onCalMove}
      />,
    );
    const pill = screen.getByRole('button', { name: 'Standup' });
    const day12 = cCont.querySelector('[data-calendar-day="2026-05-12"]')!;
    const day14 = cCont.querySelector('[data-calendar-day="2026-05-14"]')!;

    // Conflicting pointerdown -> pointerup path is removed
    fireEvent.pointerDown(pill);
    fireEvent.pointerUp(day12);
    expect(onCalMove).not.toHaveBeenCalled();

    // dragStart -> dragEnd -> click/pointerUp/drop must NOT move
    fireEvent.dragStart(pill);
    fireEvent.dragEnd(pill);
    fireEvent.click(day12);
    fireEvent.pointerUp(day12);
    fireEvent.drop(day12);
    expect(onCalMove).not.toHaveBeenCalled();

    // dragStart -> pointerCancel (element & window) -> dragEnd -> drop must NOT move
    fireEvent.dragStart(pill);
    fireEvent.pointerCancel(pill);
    act(() => { window.dispatchEvent(new Event('pointercancel')); });
    fireEvent.dragEnd(pill);
    fireEvent.drop(day12);
    expect(onCalMove).not.toHaveBeenCalled();

    fireEvent.dragStart(pill);
    act(() => { window.dispatchEvent(new Event('dragend')); });
    fireEvent.drop(day12);
    expect(onCalMove).not.toHaveBeenCalled();

    // Pointer Events L3: native drag emits pointercancel when drag begins;
    // dragStart -> pointerCancel -> dragOver -> drop must still move once and clear state
    fireEvent.dragStart(pill);
    fireEvent.pointerCancel(pill);
    act(() => { window.dispatchEvent(new Event('pointercancel')); });
    fireEvent.dragOver(day14);
    fireEvent.drop(day14);
    expect(onCalMove).toHaveBeenCalledTimes(1);
    fireEvent.drop(day12);
    expect(onCalMove).toHaveBeenCalledTimes(1);
    cleanup();

    // --- TreeView: no conflicting pointer path, abort on dragend (not pointercancel), real onDrop ---
    const onTreeReparent = vi.fn();
    const { container: tCont } = render(
      <TreeView
        Data={[]}
        Nodes={[
          { ID: 'r', Name: 'Root', ParentID: null },
          { ID: 'x', Name: 'Item X', ParentID: 'r' },
          { ID: 'y', Name: 'Item Y', ParentID: 'r' },
        ]}
        OnAfterNodeReparent={onTreeReparent}
      />,
    );
    const itemX = tCont.querySelector('[data-node-id="x"]')!;
    const itemY = tCont.querySelector('[data-node-id="y"]')!;

    // Conflicting pointerdown -> pointerup path is removed
    fireEvent.pointerDown(itemX);
    fireEvent.pointerUp(itemY);
    expect(onTreeReparent).not.toHaveBeenCalled();

    // dragStart -> dragEnd -> click/pointerUp/drop must NOT reparent
    fireEvent.dragStart(itemX);
    fireEvent.dragEnd(itemX);
    fireEvent.click(itemY);
    fireEvent.pointerUp(itemY);
    fireEvent.drop(itemY);
    expect(onTreeReparent).not.toHaveBeenCalled();

    // dragStart -> pointerCancel (element & window) -> dragEnd -> drop must NOT reparent
    fireEvent.dragStart(itemX);
    fireEvent.pointerCancel(itemX);
    act(() => { window.dispatchEvent(new Event('pointercancel')); });
    fireEvent.dragEnd(itemX);
    fireEvent.drop(itemY);
    expect(onTreeReparent).not.toHaveBeenCalled();

    fireEvent.dragStart(itemX);
    act(() => { window.dispatchEvent(new Event('dragend')); });
    fireEvent.drop(itemY);
    expect(onTreeReparent).not.toHaveBeenCalled();

    // Pointer Events L3: native drag emits pointercancel when drag begins;
    // dragStart -> pointerCancel -> dragOver -> drop must still reparent once and clear state
    fireEvent.dragStart(itemX);
    fireEvent.pointerCancel(itemX);
    act(() => { window.dispatchEvent(new Event('pointercancel')); });
    fireEvent.dragOver(itemY);
    fireEvent.drop(itemY);
    expect(onTreeReparent).toHaveBeenCalledTimes(1);
    expect(onTreeReparent.mock.calls[0]![0].NewParentId).toBe('y');
    fireEvent.drop(itemY);
    expect(onTreeReparent).toHaveBeenCalledTimes(1);
    cleanup();

    // --- HierarchyTree: abort on pointercancel & dragend (element + window) ---
    const onHierReparent = vi.fn();
    const { container: hCont } = render(
      <HierarchyTree
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'Root', ParentID: null },
          { ID: 'a', Name: 'Node A', ParentID: 'root' },
          { ID: 'b', Name: 'Node B', ParentID: 'root' },
        ]}
        OnAfterNodeReparent={onHierReparent}
      />,
    );
    const nodeA = hCont.querySelector('[data-node-id="a"]')!;
    const nodeB = hCont.querySelector('[data-node-id="b"]')!;

    fireEvent.pointerDown(nodeA);
    fireEvent.pointerCancel(nodeA);
    fireEvent.click(nodeB);
    fireEvent.pointerUp(nodeB);
    expect(onHierReparent).not.toHaveBeenCalled();

    fireEvent.pointerDown(nodeA);
    fireEvent.dragEnd(nodeA);
    fireEvent.click(nodeB);
    fireEvent.pointerUp(nodeB);
    expect(onHierReparent).not.toHaveBeenCalled();

    fireEvent.pointerDown(nodeA);
    act(() => { window.dispatchEvent(new Event('pointercancel')); });
    fireEvent.pointerUp(nodeB);
    expect(onHierReparent).not.toHaveBeenCalled();

    fireEvent.pointerDown(nodeA);
    act(() => { window.dispatchEvent(new Event('dragend')); });
    fireEvent.pointerUp(nodeB);
    expect(onHierReparent).not.toHaveBeenCalled();

    // Real pointerDown -> pointerUp still works
    fireEvent.pointerDown(nodeA);
    fireEvent.pointerUp(nodeB);
    expect(onHierReparent).toHaveBeenCalledTimes(1);
    expect(onHierReparent.mock.calls[0]![0].NewParentId).toBe('b');
    cleanup();

    // --- GanttChart: abort on pointercancel & dragend, touch-action: none on SVG handles ---
    const onGanttReschedule = vi.fn();
    const { container: gCont } = render(
      <GanttChart
        Data={[
          { ID: 't1', Name: 'Alpha', StartDate: '2026-06-01', EndDate: '2026-06-05', ProgressPct: 20 },
          { ID: 'm1', Name: 'Gate', StartDate: '2026-06-06', EndDate: '2026-06-06', ProgressPct: 0 },
        ]}
        Config={{ startDateField: 'StartDate', endDateField: 'EndDate', progressField: 'ProgressPct', zoomLevel: 'week' }}
        OnAfterTaskReschedule={onGanttReschedule}
      />,
    );
    const bar1 = gCont.querySelector('[data-gantt-bar="t1"]') as HTMLElement | SVGElement;
    const progressHandle = gCont.querySelector('[data-gantt-progress-handle="t1"]') as SVGElement;
    const resizeHandle = gCont.querySelector('[data-gantt-resize-handle="t1"]') as SVGElement;
    const linkHandle = gCont.querySelector('[data-gantt-link-handle="t1"]') as SVGElement;
    const milestone = gCont.querySelector('polygon') as SVGElement;
    const splitter = screen.getByRole('separator', { name: 'Resize WBS pane' }) as HTMLElement;

    for (const handle of [bar1, progressHandle, resizeHandle, linkHandle, milestone, splitter]) {
      expect(handle.style.touchAction).toBe('none');
    }

    firePointer(bar1, 'pointerdown', 100);
    firePointer(window, 'pointercancel', 144);
    firePointer(window, 'pointerup', 144);
    expect(onGanttReschedule).not.toHaveBeenCalled();

    firePointer(bar1, 'pointerdown', 100);
    act(() => { window.dispatchEvent(new Event('dragend')); });
    firePointer(window, 'pointerup', 144);
    expect(onGanttReschedule).not.toHaveBeenCalled();
  });
});
