import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SimpleChange } from '@angular/core';
import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import type { GanttStatic, Task as DHTask } from 'dhtmlx-gantt';
import { MjGanttChartComponent } from './gantt-chart.component';
import type { GanttItemData } from '../models/gantt.models';

interface AngularCmpDef {
  outputs: Record<string, string>;
}

interface AngularCmpInputs {
  inputs: Record<string, [string, number, unknown]>;
}

interface FakeGanttHarness {
  gantt: GanttStatic;
  handlers: Map<string, (...args: unknown[]) => unknown>;
  parsedData: Partial<DHTask>[];
  renderSpy: ReturnType<typeof vi.fn>;
  setSizesSpy: ReturnType<typeof vi.fn>;
  tasksById: Map<string, Partial<DHTask>>;
}

function createFakeGantt(): FakeGanttHarness {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const parsedData: Partial<DHTask>[] = [];
  const tasksById = new Map<string, Partial<DHTask>>();
  const renderSpy = vi.fn();
  const setSizesSpy = vi.fn();

  const fake = {
    config: {} as Record<string, unknown>,
    templates: {} as Record<string, unknown>,
    ext: {
      zoom: { init: vi.fn(), setLevel: vi.fn() },
      tooltips: { detach: vi.fn(), tooltipFor: vi.fn() },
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
      handlers.set(eventName, cb);
      return eventName;
    }),
    parse: vi.fn((payload: { data: Partial<DHTask>[] }) => {
      parsedData.length = 0;
      for (const task of payload.data) {
        parsedData.push(task);
        tasksById.set(String(task.id), task);
      }
    }),
  } as unknown as GanttStatic;

  return { gantt: fake, handlers, parsedData, renderSpy, setSizesSpy, tasksById };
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
});
