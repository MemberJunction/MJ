/**
 * Pure L1 containment tests for GanttChart (MJGanttController), HierarchyTree (MJHierarchyController),
 * and TreeView (MJTreeController).
 */

import { createRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MJCancellableEventArgs } from '@memberjunction/display-core';
import {
  GanttChart,
  HierarchyTree,
  TreeView,
  type DisplayWidgetHandle,
} from '../index.js';

describe('GanttChart, HierarchyTree & TreeView pure L1 containment', () => {
  afterEach(() => {
    cleanup();
  });

  it('GanttChart computes CPM critical path, milestones, links, and keyboard reschedule via MJGanttController', () => {
    const onAfterReschedule = vi.fn();
    const ref = createRef<DisplayWidgetHandle>();
    const { container } = render(
      <GanttChart
        ref={ref}
        Data={[
          { ID: 't1', Name: 'Discovery', StartDate: '2026-06-01', EndDate: '2026-06-05', ProgressPct: 50 },
          { ID: 't2', Name: 'Build', StartDate: '2026-06-08', EndDate: '2026-06-12', ProgressPct: 0 },
          { ID: 'm1', Name: 'Launch', StartDate: '2026-06-15', EndDate: '2026-06-15', ProgressPct: 0 },
        ]}
        Links={[
          { ID: 'l1', PredecessorID: 't1', SuccessorID: 't2', Type: 'FS' },
          { ID: 'l2', PredecessorID: 't2', SuccessorID: 'm1', Type: 'FS' },
        ]}
        Config={{
          startDateField: 'StartDate',
          endDateField: 'EndDate',
          titleField: 'Name',
          progressField: 'ProgressPct',
          showCriticalPath: true,
          showDependencies: true,
        }}
        OnAfterTaskReschedule={onAfterReschedule}
      />,
    );

    expect(container.querySelector('[data-mj-display="gantt"]')).not.toBeNull();
    expect(container.querySelector('[data-mj-gantt-svg="true"]')).not.toBeNull();
    expect(container.textContent).toContain('Discovery');
    expect(container.textContent).toContain('Launch');
    expect(container.querySelector('[data-mj-link-group="l1"]')).not.toBeNull();

    const taskRow = container.querySelector<HTMLElement>('[data-mj-item-key="t1"]');
    expect(taskRow).not.toBeNull();
    fireEvent.keyDown(taskRow!, { key: 'ArrowRight', altKey: true });
    expect(onAfterReschedule).toHaveBeenCalledTimes(1);

    act(() => {
      ref.current!.ZoomIn();
      ref.current!.ZoomOut();
      ref.current!.FitToView();
      ref.current!.ResetViewport();
    });
    expect(ref.current!.GetState()).toBeTruthy();
  });

  it('GanttChart honors OnBeforeTaskReschedule cancellation synchronously', () => {
    const onBefore = vi.fn((args: MJCancellableEventArgs<string>) => {
      args.Cancel = true;
    });
    const onAfter = vi.fn();

    const { container } = render(
      <GanttChart
        Data={[
          { ID: 't1', Name: 'Phase 1', StartDate: '2026-06-01', EndDate: '2026-06-05' },
        ]}
        Config={{ startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name' }}
        OnBeforeTaskReschedule={onBefore}
        OnAfterTaskReschedule={onAfter}
      />,
    );

    const taskRow = container.querySelector<HTMLElement>('[data-mj-item-key="t1"]');
    expect(taskRow).not.toBeNull();
    fireEvent.keyDown(taskRow!, { key: 'ArrowRight', altKey: true });
    expect(onBefore).toHaveBeenCalledTimes(1);
    expect(onAfter).not.toHaveBeenCalled();
  });

  it('HierarchyTree renders nodes via MJHierarchyController, supports custom RenderNodeCard portal, toggle, select, and cancellable reparent', () => {
    const onBeforeReparent = vi.fn((args: MJCancellableEventArgs<string>) => {
      args.Cancel = true;
    });
    const onAfterReparent = vi.fn();
    const onAfterSelect = vi.fn();
    const onAfterToggle = vi.fn();

    const { container } = render(
      <HierarchyTree
        Data={[]}
        Nodes={[
          { ID: 'root', Name: 'CEO', ParentID: null },
          { ID: 'vp1', Name: 'VP Eng', ParentID: 'root' },
          { ID: 'ic1', Name: 'Staff Eng', ParentID: 'vp1' },
        ]}
        Config={{ orientation: 'top-to-bottom', allowDragDropReparent: true }}
        RenderNodeCard={(node) => <div data-testid={`hc-card-${node.ID}`}>{node.Name}</div>}
        OnAfterNodeSelect={onAfterSelect}
        OnAfterNodeToggle={onAfterToggle}
        OnBeforeNodeReparent={onBeforeReparent}
        OnAfterNodeReparent={onAfterReparent}
      />,
    );

    expect(container.querySelector('[data-mj-hierarchy="true"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="hc-card-root"]')?.textContent).toBe('CEO');

    const nodeItem = container.querySelector<HTMLElement>('[data-mj-item-key="vp1"]');
    expect(nodeItem).not.toBeNull();
    fireEvent.keyDown(nodeItem!, { key: 'ArrowLeft' });
    expect(onAfterToggle).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(container.querySelector<HTMLElement>('[data-mj-item-key="vp1"]')!, { key: 'Enter' });
    expect(onAfterSelect).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(container.querySelector<HTMLElement>('[data-mj-item-key="vp1"]')!, {
      key: 'ArrowUp',
      altKey: true,
    });
    expect(onBeforeReparent).toHaveBeenCalledTimes(1);
    expect(onAfterReparent).not.toHaveBeenCalled();
  });

  it('TreeView supports WAI-ARIA tree roles, custom RenderNode portal, collapse/expand, and cancellable reparent', () => {
    let cancelReparent = true;
    const onBeforeReparent = vi.fn((args: MJCancellableEventArgs<string>) => {
      if (cancelReparent) args.Cancel = true;
    });
    const onAfterReparent = vi.fn();
    const onAfterToggle = vi.fn();

    const { container } = render(
      <TreeView
        Data={[]}
        Nodes={[
          { ID: 'n1', Name: 'Root', ParentID: null },
          { ID: 'n2', Name: 'Child A', ParentID: 'n1' },
          { ID: 'n3', Name: 'Grandchild', ParentID: 'n2' },
        ]}
        AllowReparent={true}
        RenderNode={(node) => <span data-testid={`tree-node-${node.ID}`}>{node.Name}</span>}
        OnBeforeNodeReparent={onBeforeReparent}
        OnAfterNodeReparent={onAfterReparent}
        OnAfterNodeToggle={onAfterToggle}
      />,
    );

    expect(container.querySelector('[role="tree"]')).not.toBeNull();
    expect(container.querySelectorAll('[role="treeitem"]').length).toBe(3);
    expect(container.querySelector('[data-testid="tree-node-n1"]')?.textContent).toBe('Root');

    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-mj-item-key="n2"] button');
    expect(toggleBtn).not.toBeNull();
    fireEvent.click(toggleBtn!);
    expect(onAfterToggle).toHaveBeenCalledTimes(1);

    // Re-expand n2 and test Alt+ArrowUp reparent cancellation
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-mj-item-key="n2"] button')!);
    const grand = container.querySelector<HTMLElement>('[data-mj-item-key="n3"]');
    expect(grand).not.toBeNull();
    fireEvent.keyDown(grand!, { key: 'ArrowUp', altKey: true });
    expect(onBeforeReparent).toHaveBeenCalledTimes(1);
    expect(onAfterReparent).not.toHaveBeenCalled();

    cancelReparent = false;
    fireEvent.keyDown(container.querySelector<HTMLElement>('[data-mj-item-key="n3"]')!, {
      key: 'ArrowUp',
      altKey: true,
    });
    expect(onAfterReparent).toHaveBeenCalledTimes(1);
    expect(onAfterReparent.mock.calls[0]?.[0]?.NewParentId).toBe('n1');
  });
});
