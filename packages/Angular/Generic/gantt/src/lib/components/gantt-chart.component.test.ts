import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SimpleChange } from '@angular/core';
import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import type { GanttStatic, Task as DHTask } from 'dhtmlx-gantt';
import { MjGanttChartComponent } from './gantt-chart.component';
import { ComputeGanttDisplayDurationDays, GANTT_GRID_CELL_TOOLTIP_SELECTOR, type GanttItemData } from '../models/gantt.models';

interface AngularCmpDef {
  outputs: Record<string, string>;
}

interface AngularCmpInputs {
  inputs: Record<string, [string, number, unknown]>;
}

interface FakeGanttHarness {
  gantt: GanttStatic;
  handlers: Map<string, (...args: unknown[]) => unknown>;
  listeners: Map<string, { eventName: string; cb: (...args: unknown[]) => unknown }>;
  callEvent: (eventName: string, ...args: unknown[]) => boolean;
  detachEventSpy: ReturnType<typeof vi.fn>;
  tooltipDetachSpy: ReturnType<typeof vi.fn>;
  parsedData: Partial<DHTask>[];
  renderSpy: ReturnType<typeof vi.fn>;
  setSizesSpy: ReturnType<typeof vi.fn>;
  tasksById: Map<string, Partial<DHTask>>;
}

function createFakeGantt(): FakeGanttHarness {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, { eventName: string; cb: (...args: unknown[]) => unknown }>();
  const parsedData: Partial<DHTask>[] = [];
  const tasksById = new Map<string, Partial<DHTask>>();
  const renderSpy = vi.fn();
  const setSizesSpy = vi.fn();
  const tooltipDetachSpy = vi.fn();
  let nextListenerId = 1;

  const detachEventSpy = vi.fn((id: string) => {
    listeners.delete(id);
  });

  const callEvent = (eventName: string, ...args: unknown[]): boolean => {
    let result = true;
    for (const entry of listeners.values()) {
      if (entry.eventName === eventName) {
        const ret = entry.cb(...args);
        if (ret === false) {
          result = false;
        }
      }
    }
    return result;
  };

  const fake = {
    config: {} as Record<string, unknown>,
    templates: {} as Record<string, unknown>,
    ext: {
      zoom: { init: vi.fn(), setLevel: vi.fn() },
      tooltips: { detach: tooltipDetachSpy, tooltipFor: vi.fn() },
    },
    plugins: vi.fn(),
    clearAll: vi.fn(() => {
      parsedData.length = 0;
      tasksById.clear();
    }),
    init: vi.fn(),
    render: renderSpy,
    setSizes: setSizesSpy,
    locate: vi.fn(),
    isTaskExists: vi.fn((id: string | number) => tasksById.has(String(id))),
    getTask: vi.fn((id: string | number) => tasksById.get(String(id))),
    attachEvent: vi.fn((eventName: string, cb: (...args: unknown[]) => unknown) => {
      const id = `ev-${nextListenerId++}`;
      listeners.set(id, { eventName, cb });
      handlers.set(eventName, cb);
      return id;
    }),
    detachEvent: detachEventSpy,
    parse: vi.fn((payload: { data: Partial<DHTask>[] }) => {
      parsedData.length = 0;
      for (const task of payload.data) {
        parsedData.push(task);
        tasksById.set(String(task.id), task);
      }
    }),
  } as unknown as GanttStatic;

  return {
    gantt: fake,
    handlers,
    listeners,
    callEvent,
    detachEventSpy,
    tooltipDetachSpy,
    parsedData,
    renderSpy,
    setSizesSpy,
    tasksById,
  };
}

function attachFakeGantt(component: MjGanttChartComponent, harness: FakeGanttHarness): void {
  const internal = component as unknown as {
    gantt: GanttStatic | null;
    initGantt: () => void;
  };
  internal.gantt = harness.gantt;
  internal.initGantt();
}

describe('MjGanttChartComponent', () => {
  it('exposes ItemDoubleClicked as a public output', () => {
    const cmp = (MjGanttChartComponent as unknown as { ɵcmp: AngularCmpDef }).ɵcmp;
    expect(cmp.outputs['ItemDoubleClicked']).toBe('ItemDoubleClicked');
  });

  it('exposes BeforeZoomChange and AfterZoomChange as public outputs', () => {
    const cmp = (MjGanttChartComponent as unknown as { ɵcmp: AngularCmpDef }).ɵcmp;
    expect(cmp.outputs['BeforeZoomChange']).toBe('BeforeZoomChange');
    expect(cmp.outputs['AfterZoomChange']).toBe('AfterZoomChange');
  });

  it('exposes EnableTooltips as a public input', () => {
    const cmp = (MjGanttChartComponent as unknown as { ɵcmp: AngularCmpInputs }).ɵcmp;
    expect(cmp.inputs['EnableTooltips'][0]).toBe('EnableTooltips');
  });

  it('maps Type, Color, ReadOnly, and milestone duration=0 cleanly in updateData()', () => {
    const fixture = renderComponentFixture(MjGanttChartComponent);
    const component = fixture.componentInstance;
    const harness = createFakeGantt();

    component.Items = [
      {
        ID: '__lane__Shipped',
        Name: 'Shipped',
        StartDate: new Date(2026, 5, 1),
        EndDate: new Date(2026, 5, 10),
        Type: 'project',
        ReadOnly: true,
        Open: true,
      },
      {
        ID: 'ORD-1',
        Name: 'Order 1',
        StartDate: new Date(2026, 5, 1),
        EndDate: new Date(2026, 5, 5),
        ParentID: '__lane__Shipped',
        Progress: 75,
        Type: 'task',
        Color: 'var(--mj-status-success)',
      },
      {
        ID: 'ORD-2',
        Name: 'Launch Milestone',
        StartDate: new Date(2026, 5, 10),
        ParentID: '__lane__Shipped',
        Type: 'milestone',
        Color: 'var(--mj-brand-primary)',
      },
    ];

    attachFakeGantt(component, harness);

    expect(harness.parsedData).toHaveLength(3);
    expect(harness.parsedData[0]).toMatchObject({
      id: '__lane__Shipped',
      text: 'Shipped',
      type: 'project',
      readonly: true,
      open: true,
    });
    expect(harness.parsedData[1]).toMatchObject({
      id: 'ORD-1',
      text: 'Order 1',
      duration: 4,
      progress: 0.75,
      parent: '__lane__Shipped',
      type: 'task',
      color: 'var(--mj-status-success)',
    });
    expect(harness.parsedData[2]).toMatchObject({
      id: 'ORD-2',
      text: 'Launch Milestone',
      duration: 0,
      parent: '__lane__Shipped',
      type: 'milestone',
      color: 'var(--mj-brand-primary)',
    });
  });

  it('updates gantt.config.readonly on ReadOnly ngOnChanges and guards onAfterTaskDrag dynamically', () => {
    const fixture = renderComponentFixture(MjGanttChartComponent);
    const component = fixture.componentInstance;
    const harness = createFakeGantt();

    const items: GanttItemData[] = [
      {
        ID: '__lane__Eng',
        Name: 'Eng',
        StartDate: new Date(2026, 5, 1),
        EndDate: new Date(2026, 5, 10),
        Type: 'project',
        ReadOnly: true,
      },
      {
        ID: 'TASK-LOCKED',
        Name: 'Locked Task',
        StartDate: new Date(2026, 5, 2),
        EndDate: new Date(2026, 5, 4),
        Type: 'task',
        ReadOnly: true,
      },
      {
        ID: 'TASK-EDIT',
        Name: 'Editable Task',
        StartDate: new Date(2026, 5, 3),
        EndDate: new Date(2026, 5, 6),
        Type: 'task',
      },
    ];
    component.ReadOnly = true;
    component.Items = items;
    attachFakeGantt(component, harness);

    const changedEvents = capture(component.ItemChanged);
    const afterDrag = harness.handlers.get('onAfterTaskDrag');
    const beforeDrag = harness.handlers.get('onBeforeTaskDrag');
    expect(afterDrag).toBeDefined();
    expect(beforeDrag).toBeDefined();

    // Chart starts ReadOnly=true -> drag is ignored
    harness.tasksById.set('TASK-EDIT', {
      id: 'TASK-EDIT',
      start_date: new Date(2026, 5, 5),
      end_date: new Date(2026, 5, 8),
      duration: 3,
    });
    expect(beforeDrag?.('TASK-EDIT', 'move', {})).toBe(false);
    afterDrag?.('TASK-EDIT', 'move', {});
    expect(changedEvents).toHaveLength(0);

    // Flip ReadOnly -> false via ngOnChanges
    component.ReadOnly = false;
    component.ngOnChanges({ ReadOnly: new SimpleChange(true, false, false) });
    expect(harness.gantt.config.readonly).toBe(false);
    expect(harness.renderSpy).toHaveBeenCalledTimes(1);

    // Project and ReadOnly items stay blocked
    expect(beforeDrag?.('__lane__Eng', 'move', {})).toBe(false);
    expect(beforeDrag?.('TASK-LOCKED', 'move', {})).toBe(false);
    afterDrag?.('__lane__Eng', 'move', {});
    afterDrag?.('TASK-LOCKED', 'move', {});
    expect(changedEvents).toHaveLength(0);

    // Editable task emits ItemChanged
    expect(beforeDrag?.('TASK-EDIT', 'move', {})).toBe(true);
    afterDrag?.('TASK-EDIT', 'move', {});
    expect(changedEvents).toHaveLength(1);
    expect(changedEvents[0].Item.ID).toBe('TASK-EDIT');
    expect(changedEvents[0].NewDuration).toBe(3);
  });

  it('matches non-UUID IDs (including case-sensitive keys) and case-insensitive UUIDs on click/dblclick', () => {
    const fixture = renderComponentFixture(MjGanttChartComponent);
    const component = fixture.componentInstance;
    const harness = createFakeGantt();

    component.Items = [
      { ID: '__lane__Shipped', Name: 'Shipped', StartDate: new Date(2026, 5, 1), Type: 'project' },
      { ID: 'ORD-1', Name: 'Order 1', StartDate: new Date(2026, 5, 2) },
      { ID: 'A', Name: 'Upper A', StartDate: new Date(2026, 5, 3) },
      { ID: 'a', Name: 'Lower a', StartDate: new Date(2026, 5, 4) },
      { ID: '550E8400-E29B-41D4-A716-446655440000', Name: 'UUID Row', StartDate: new Date(2026, 5, 5) },
    ];
    attachFakeGantt(component, harness);

    const clicked = capture(component.ItemClicked);
    const dblClicked = capture(component.ItemDoubleClicked);
    const onClick = harness.handlers.get('onTaskClick')!;
    const onDblClick = harness.handlers.get('onTaskDblClick')!;

    onClick('__lane__Shipped');
    onClick('ORD-1');
    onClick('a');
    onClick('550e8400-e29b-41d4-a716-446655440000');
    onDblClick('ORD-1');

    expect(clicked.map((e) => e.Item.Name)).toEqual(['Shipped', 'Order 1', 'Lower a', 'UUID Row']);
    expect(dblClicked.map((e) => e.Item.Name)).toEqual(['Order 1']);
  });

  it('styles hover cursors as pointer on bars/rows and ew-resize on resize handles without hardcoded colors', () => {
    const css = readFileSync(resolve(__dirname, './gantt-theme.css'), 'utf8');
    expect(css).toContain('.gantt_task_line');
    expect(css).toContain('.gantt_row_project');
    expect(css).toContain('cursor: pointer;');
    expect(css).toContain('.gantt_task_line .gantt_task_drag');
    expect(css).toContain('cursor: ew-resize;');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('P1-7: detaches all DHTMLX singleton event handlers and tooltips on ngOnDestroy and before re-init', () => {
    // Shared DHTMLX singleton across Chart A -> destroy -> Chart B
    const sharedHarness = createFakeGantt();

    // Mount Chart A (editable)
    const fixtureA = renderComponentFixture(MjGanttChartComponent);
    const chartA = fixtureA.componentInstance;
    chartA.ReadOnly = false;
    chartA.Items = [
      { ID: 'TASK-A', Name: 'Task A', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 3), Type: 'task' },
    ];
    attachFakeGantt(chartA, sharedHarness);
    const changedA = capture(chartA.ItemChanged);
    expect(sharedHarness.listeners.size).toBe(8);

    // Destroy Chart A -> every attached listener & grid-cell tooltip MUST be detached
    chartA.ngOnDestroy();
    expect(sharedHarness.listeners.size).toBe(0);
    expect(sharedHarness.detachEventSpy).toHaveBeenCalledTimes(8);
    expect(sharedHarness.tooltipDetachSpy).toHaveBeenCalledWith(GANTT_GRID_CELL_TOOLTIP_SELECTOR);

    // Mount Chart B (editable) on the SAME DHTMLX singleton
    const fixtureB = renderComponentFixture(MjGanttChartComponent);
    const chartB = fixtureB.componentInstance;
    chartB.ReadOnly = false;
    chartB.Items = [
      { ID: 'TASK-B', Name: 'Task B', StartDate: new Date(2026, 5, 4), EndDate: new Date(2026, 5, 7), Type: 'task' },
    ];
    attachFakeGantt(chartB, sharedHarness);
    const changedB = capture(chartB.ItemChanged);
    expect(sharedHarness.listeners.size).toBe(8);

    // onBeforeTaskDrag('TASK-B') MUST return true (no leaked Chart A handler returning false!)
    expect(sharedHarness.callEvent('onBeforeTaskDrag', 'TASK-B', 'move', {})).toBe(true);

    // Dragging TASK-B emits ItemChanged on Chart B exactly once, and never on Chart A
    sharedHarness.tasksById.set('TASK-B', {
      id: 'TASK-B',
      start_date: new Date(2026, 5, 5),
      end_date: new Date(2026, 5, 8),
      duration: 3,
    });
    sharedHarness.callEvent('onAfterTaskDrag', 'TASK-B', 'move', {});
    expect(changedB).toHaveLength(1);
    expect(changedB[0].Item.ID).toBe('TASK-B');
    expect(changedA).toHaveLength(0);

    // Re-running initGantt() on Chart B detaches previous handlers first -> zero duplicate events
    attachFakeGantt(chartB, sharedHarness);
    expect(sharedHarness.listeners.size).toBe(8);
    sharedHarness.tasksById.set('TASK-B', {
      id: 'TASK-B',
      start_date: new Date(2026, 5, 6),
      end_date: new Date(2026, 5, 9),
      duration: 3,
    });
    sharedHarness.callEvent('onAfterTaskDrag', 'TASK-B', 'move', {});
    expect(changedB).toHaveLength(2);
  });

  it('P1-8: computes inclusive calendar-day duration for datetime end timestamps while preserving exclusive midnight spans', () => {
    const fixture = renderComponentFixture(MjGanttChartComponent);
    const component = fixture.componentInstance;
    const harness = createFakeGantt();

    component.Items = [
      {
        ID: 'SAME-DAY-TIME',
        Name: 'Same Day Timed',
        StartDate: new Date(2026, 5, 1, 9, 30),
        EndDate: new Date(2026, 5, 1, 10, 15),
        Type: 'task',
      },
      {
        ID: 'CROSS-DAY-SHORT',
        Name: 'Cross Day 24h45m',
        StartDate: new Date(2026, 5, 1, 9, 30),
        EndDate: new Date(2026, 5, 2, 10, 15),
        Type: 'task',
      },
      {
        ID: 'CROSS-DAY-WORK',
        Name: 'Two Workdays',
        StartDate: new Date(2026, 5, 1, 9, 0),
        EndDate: new Date(2026, 5, 2, 17, 0),
        Type: 'task',
      },
      {
        ID: 'MIDNIGHT-1D',
        Name: 'Midnight 1 Day',
        StartDate: new Date(2026, 5, 1, 0, 0),
        EndDate: new Date(2026, 5, 2, 0, 0),
        Type: 'task',
      },
      {
        ID: 'MIDNIGHT-7D',
        Name: 'Midnight 7 Days',
        StartDate: new Date(2026, 5, 1, 0, 0),
        EndDate: new Date(2026, 5, 8, 0, 0),
        Type: 'task',
      },
    ];

    attachFakeGantt(component, harness);

    const byId = new Map(harness.parsedData.map((t) => [String(t.id), t]));
    expect(byId.get('SAME-DAY-TIME')?.duration).toBe(1);
    expect(byId.get('CROSS-DAY-SHORT')?.duration).toBe(2);
    expect(byId.get('CROSS-DAY-WORK')?.duration).toBe(2);
    expect(byId.get('MIDNIGHT-1D')?.duration).toBe(1);
    expect(byId.get('MIDNIGHT-7D')?.duration).toBe(7);
  });

  it('P1-9: scales 1% progress (Progress=1, ProgressScale="percent" or raw 0.01) to DHTMLX progress=0.01 (displayed 1%, NOT 100%)', () => {
    const fixture = renderComponentFixture(MjGanttChartComponent);
    const component = fixture.componentInstance;
    const harness = createFakeGantt();

    component.Items = [
      { ID: 'PCT-1', Name: 'One Percent Explicit', StartDate: new Date(2026, 5, 1), Progress: 1, ProgressScale: 'percent' },
      { ID: 'PCT-0', Name: 'Zero Percent Explicit', StartDate: new Date(2026, 5, 1), Progress: 0, ProgressScale: 'percent' },
      { ID: 'PCT-50', Name: 'Fifty Percent Explicit', StartDate: new Date(2026, 5, 1), Progress: 50, ProgressScale: 'percent' },
      { ID: 'PCT-100', Name: 'Hundred Percent Explicit', StartDate: new Date(2026, 5, 1), Progress: 100, ProgressScale: 'percent' },
      { ID: 'FRAC-001', Name: 'Raw 0.01', StartDate: new Date(2026, 5, 1), Progress: 0.01 },
      { ID: 'FRAC-045', Name: 'Raw 0.45', StartDate: new Date(2026, 5, 1), Progress: 0.45 },
      { ID: 'IMPLICIT-1', Name: 'Implicit 1%', StartDate: new Date(2026, 5, 1), Progress: 1 },
      { ID: 'IMPLICIT-75', Name: 'Implicit 75%', StartDate: new Date(2026, 5, 1), Progress: 75 },
      { ID: 'IMPLICIT-100', Name: 'Implicit 100%', StartDate: new Date(2026, 5, 1), Progress: 100 },
      { ID: 'FRAC-EXPLICIT-1', Name: 'Explicit Fraction 1.0', StartDate: new Date(2026, 5, 1), Progress: 1, ProgressScale: 'fraction' },
    ];

    attachFakeGantt(component, harness);

    const byId = new Map(harness.parsedData.map((t) => [String(t.id), t]));
    const columns = harness.gantt.config.columns as Array<{ name: string; template?: (obj: DHTask) => string }>;
    const progressCol = columns.find((c) => c.name === 'progress')!;

    expect(byId.get('PCT-1')?.progress).toBeCloseTo(0.01, 6);
    expect(progressCol.template!(byId.get('PCT-1') as DHTask)).toBe('1%');
    expect(byId.get('PCT-0')?.progress).toBe(0);
    expect(progressCol.template!(byId.get('PCT-0') as DHTask)).toBe('0%');
    expect(byId.get('PCT-50')?.progress).toBeCloseTo(0.5, 6);
    expect(progressCol.template!(byId.get('PCT-50') as DHTask)).toBe('50%');
    expect(byId.get('PCT-100')?.progress).toBe(1);
    expect(progressCol.template!(byId.get('PCT-100') as DHTask)).toBe('100%');

    expect(byId.get('FRAC-001')?.progress).toBeCloseTo(0.01, 6);
    expect(progressCol.template!(byId.get('FRAC-001') as DHTask)).toBe('1%');
    expect(byId.get('FRAC-045')?.progress).toBeCloseTo(0.45, 6);
    expect(progressCol.template!(byId.get('FRAC-045') as DHTask)).toBe('45%');
    expect(byId.get('IMPLICIT-1')?.progress).toBeCloseTo(0.01, 6);
    expect(progressCol.template!(byId.get('IMPLICIT-1') as DHTask)).toBe('1%');
    expect(byId.get('IMPLICIT-75')?.progress).toBeCloseTo(0.75, 6);
    expect(progressCol.template!(byId.get('IMPLICIT-75') as DHTask)).toBe('75%');
    expect(byId.get('IMPLICIT-100')?.progress).toBe(1);
    expect(progressCol.template!(byId.get('IMPLICIT-100') as DHTask)).toBe('100%');
    expect(byId.get('FRAC-EXPLICIT-1')?.progress).toBe(1);
    expect(progressCol.template!(byId.get('FRAC-EXPLICIT-1') as DHTask)).toBe('100%');
  });

  it('P1-10: ComputeGanttDisplayDurationDays applies exclusive-midnight rule consistently for date-only and datetime spans', () => {
    // Date-only midnight end: exclusive (Jun 1 -> Jun 3 = 2 days)
    expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 0, 0, 0), new Date(2026, 5, 3, 0, 0, 0))).toBe(2);
    expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 0, 0, 0), new Date(2026, 5, 2, 0, 0, 0))).toBe(1);
    // Same-day datetime: 1 day
    expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 9, 30, 0), new Date(2026, 5, 1, 10, 15, 0))).toBe(1);
    // Cross-day non-midnight datetime: inclusive (+1 day)
    expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 9, 30, 0), new Date(2026, 5, 2, 10, 15, 0))).toBe(2);
  });
});
