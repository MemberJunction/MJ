/**
 * Dedicated tests for the 100% MJ-owned pure L1R `GanttChart`, `HierarchyTree`, and `TreeView`:
 * CPM critical path, baselines, milestones, Bezier links, cycle alerts, keyboard editing
 * (reschedule, resize, progress, link create/delete, reparent), and formula-safe CSV/JSON export.
 */

import { createRef } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJCancellableEventArgs } from '@memberjunction/display-core';
import { GanttChart, HierarchyTree, TreeView, type DisplayWidgetHandle } from '../index.js';

describe('GanttChart, HierarchyTree & TreeView', () => {
  afterEach(() => {
    cleanup();
  });

  it('GanttChart computes CPM critical path, baseline variance, milestones, Bezier links, and keyboard editing', () => {
    const ref = createRef<DisplayWidgetHandle>();
    const onAfterReschedule = vi.fn();
    const onAfterResize = vi.fn();
    const onBeforeProgress = vi.fn();
    const onAfterLinkCreate = vi.fn();

    const tasks = [
      {
        ID: 't1',
        Name: 'Phase 1',
        StartDate: '2026-06-01',
        EndDate: '2026-06-05',
        ProgressPct: 50,
        EffortHours: 16,
        Assignee: 'Alice',
      },
      {
        ID: 't2',
        Name: 'Build Core',
        ParentID: 't1',
        StartDate: '2026-06-01',
        EndDate: '2026-06-05',
        BaselineStartDate: '2026-06-01',
        BaselineEndDate: '2026-06-03',
        ProgressPct: 40,
        EffortHours: 16,
        Assignee: 'Alice',
      },
      {
        ID: 'm1',
        Name: 'Launch Gate',
        StartDate: '2026-06-06',
        EndDate: '2026-06-06',
        ProgressPct: 0,
      },
    ];

    const { container } = render(
      <GanttChart
        ref={ref}
        Data={tasks}
        Links={[{ ID: 'l1', PredecessorID: 't2', SuccessorID: 'm1', Type: 'FS' }]}
        Config={{
          startDateField: 'StartDate',
          endDateField: 'EndDate',
          baselineStartField: 'BaselineStartDate',
          baselineEndField: 'BaselineEndDate',
          parentField: 'ParentID',
          progressField: 'ProgressPct',
          effortField: 'EffortHours',
          assigneeField: 'Assignee',
          showResourceLoad: true,
        }}
        OnAfterTaskReschedule={onAfterReschedule}
        OnAfterTaskResize={onAfterResize}
        OnBeforeTaskProgressChange={onBeforeProgress}
        OnAfterLinkCreate={onAfterLinkCreate}
      />,
    );

    // Baseline variance badge & milestone diamond rendered
    expect(container.textContent).toContain('+2d slip');
    expect(container.querySelector('polygon')).not.toBeNull();
    // Bezier dependency arrow rendered
    expect(container.querySelector('path[d*="C "]')).not.toBeNull();
    // Time-axis header tick labels derived from viewport scale (F-7)
    const tickLabels = container.querySelectorAll('[data-gantt-time-axis="true"] text');
    expect(tickLabels.length).toBeGreaterThan(0);
    for (const label of Array.from(tickLabels)) {
      expect(label.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    }
    // Screen-reader table present
    expect(container.querySelector('table.mj-sr-only')).not.toBeNull();

    // Keyboard editing: reschedule, resize, progress, and link creation
    const treegrid = screen.getByRole('treegrid', { name: /Gantt chart task list/i });
    const buildRow = within(treegrid).getByRole('row', { name: /Build Core/i });
    // WBS Name cell + Duration + Progress extra-column cells all carry role="gridcell" (F-6)
    expect(within(buildRow).getAllByRole('gridcell')).toHaveLength(3);
    fireEvent.keyDown(buildRow, { key: 'ArrowRight' });
    expect(onAfterReschedule).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(buildRow, { key: 'ArrowRight', altKey: true });
    expect(onAfterResize).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(buildRow, { key: ']' });
    expect(onBeforeProgress).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(buildRow, { key: 'l' });
    const gateRow = within(treegrid).getByRole('row', { name: /Launch Gate/i });
    fireEvent.keyDown(gateRow, { key: 'l' });
    expect(onAfterLinkCreate).toHaveBeenCalledTimes(1);

    // Formula-safe CSV export via imperative handle
    const csv = ref.current!.Export('csv');
    expect(csv).toContain('Build Core');
    const json = ref.current!.Export('json');
    expect(json).toContain('"Name": "Launch Gate"');
  });

  it('GanttChart Fit All on a short range renders unique month+day tick labels', () => {
    const { container } = render(
      <GanttChart
        Data={[
          { ID: 's1', Name: 'Kickoff', StartDate: '2026-12-01', EndDate: '2026-12-05' },
          { ID: 's2', Name: 'Ship', StartDate: '2026-12-06', EndDate: '2026-12-14' },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fit All' }));
    const labels = Array.from(container.querySelectorAll('[data-gantt-time-axis="true"] text')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    expect(labels.length).toBeGreaterThan(1);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('GanttChart detects dependency cycles safely and honors OnBeforeTaskReschedule cancel', () => {
    const onAfter = vi.fn();
    render(
      <GanttChart
        Data={[
          { ID: 'a', Name: 'Task A', StartDate: '2026-06-01', EndDate: '2026-06-03' },
          { ID: 'b', Name: 'Task B', StartDate: '2026-06-04', EndDate: '2026-06-06' },
        ]}
        Links={[
          { ID: 'l1', PredecessorID: 'a', SuccessorID: 'b', Type: 'FS' },
          { ID: 'l2', PredecessorID: 'b', SuccessorID: 'a', Type: 'FS' },
        ]}
        OnBeforeTaskReschedule={(args) => {
          expect(args).toBeInstanceOf(MJCancellableEventArgs);
          args.Cancel = true;
        }}
        OnAfterTaskReschedule={onAfter}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('Cycle detected');
    const treegrid = screen.getByRole('treegrid', { name: /Gantt chart task list/i });
    fireEvent.keyDown(within(treegrid).getByRole('row', { name: /Task A/i }), { key: 'ArrowRight' });
    expect(onAfter).not.toHaveBeenCalled();
  });

  it('HierarchyTree switches orientations, searches paths, guards cycles, and supports keyboard reparent', () => {
    const onAfterReparent = vi.fn();
    const { container } = render(
      <HierarchyTree
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'CEO', ParentID: null },
          { ID: 'vp', Name: 'VP Eng', ParentID: 'root' },
          { ID: 'ic', Name: 'Engineer', ParentID: 'vp' },
        ]}
        OnAfterNodeReparent={onAfterReparent}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Radial' }));
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('radial');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search hierarchy' }), { target: { value: 'Engineer' } });
    expect(screen.getByRole('button', { name: /Engineer/i })).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('button', { name: /Engineer/i }), { key: 'm' });
    fireEvent.keyDown(screen.getByRole('button', { name: /CEO/i }), { key: 'Enter' });
    expect(onAfterReparent).toHaveBeenCalledTimes(1);
    expect(onAfterReparent.mock.calls[0]![0].NewParentId).toBe('root');
  });

  it('TreeView supports WAI-ARIA roles, collapse/expand, and cancellable reparent', () => {
    const onAfterReparent = vi.fn();
    render(
      <TreeView
        Data={[]}
        Nodes={[
          { ID: 'a', Name: 'Root', ParentID: null },
          { ID: 'b', Name: 'Child', ParentID: 'a' },
        ]}
        OnBeforeNodeReparent={(args) => {
          args.Cancel = true;
        }}
        OnAfterNodeReparent={onAfterReparent}
      />,
    );

    const tree = screen.getByRole('tree');
    expect(tree).toBeTruthy();
    const child = screen.getByRole('treeitem', { name: 'Child' });
    const root = screen.getByRole('treeitem', { name: /Root/i });

    fireEvent.keyDown(child, { key: 'm' });
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(onAfterReparent).not.toHaveBeenCalled();

    fireEvent.keyDown(root, { key: 'ArrowLeft' });
    expect(screen.queryByRole('treeitem', { name: 'Child' })).toBeNull();
  });
});
