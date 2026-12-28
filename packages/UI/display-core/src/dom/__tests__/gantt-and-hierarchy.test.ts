// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MJGanttController } from '../index.js';

describe('MJGanttController — 100% MJ-Owned Pure SVG/DOM Virtualized Gantt', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const makeTasks = () => [
    { ID: 'phase', Name: 'Phase 1', ParentID: null, StartDate: '2026-03-02', EndDate: '2026-03-13', ProgressPct: 0, EffortHours: 0 },
    { ID: 't1', Name: 'Design', ParentID: 'phase', StartDate: '2026-03-02', EndDate: '2026-03-04', BaselineStartDate: '2026-03-02', BaselineEndDate: '2026-03-03', ProgressPct: 100, EffortHours: 24, Assignee: 'Alice' },
    { ID: 't2', Name: 'Build', ParentID: 'phase', StartDate: '2026-03-05', EndDate: '2026-03-11', ProgressPct: 50, EffortHours: 40, Assignee: 'Alice' },
    { ID: 'ms1', Name: 'Launch', ParentID: 'phase', StartDate: '2026-03-11', EndDate: '2026-03-11', ProgressPct: 0, EffortHours: 0 },
  ];

  it('renders split-pane WBS treegrid, virtualized SVG bars, baselines, milestones, critical links, and sr-only table', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJGanttController({
      Container: host,
      Records: makeTasks(),
      Links: [
        { ID: 'l1', PredecessorID: 't1', SuccessorID: 't2', Type: 'FS', LagDays: 0 },
        { ID: 'l2', PredecessorID: 't2', SuccessorID: 'ms1', Type: 'FS', LagDays: 0 },
      ],
      Config: {
        showCriticalPath: true,
        showBaselines: true,
        showDependencies: true,
        showTodayMarker: true,
        showResourceLoad: true,
        autoSchedule: true,
      },
      Today: new Date(2026, 2, 6),
      AriaLabel: 'Release schedule',
    });

    expect(host.querySelector('[data-mj-gantt="true"]')).toBeTruthy();
    expect(host.querySelector('table[role="treegrid"]')).toBeTruthy();
    expect(host.querySelector('svg[data-mj-gantt-svg="true"]')).toBeTruthy();
    expect(host.querySelector('[data-baseline-for="t1"]')).toBeTruthy();
    expect(host.querySelector('[data-milestone-id="ms1"]')).toBeTruthy();
    expect(host.querySelector('[data-mj-today-marker="true"]')).toBeTruthy();
    expect(host.querySelector('[data-link-id="l1"]')).toBeTruthy();
    expect(host.querySelector('[data-mj-gantt-resource-load="true"]')).toBeTruthy();
    expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();

    // WBS rollup computed duration-weighted summary on phase
    const phaseNode = ctrl.WbsNodes.find((n) => n.ID === 'phase');
    expect(phaseNode?.IsSummary).toBe(true);
    expect(phaseNode?.EffortHours).toBe(64);

    // Baseline slip variance computed (+1d slip)
    const t1Node = ctrl.WbsNodes.find((n) => n.ID === 't1');
    expect(t1Node?.Variance?.Label).toBe('+1d slip');

    // Exports CSV and JSON cleanly
    expect(ctrl.Export('csv')).toContain('Design');
    expect(ctrl.Export('json')).toContain('"IsMilestone": true');
    expect(ctrl.Export('svg')).toContain('<svg');

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('supports cancelable Before* events, keyboard reschedule/resize/link, cycle prevention, and virtualization windowing', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJGanttController({
      Container: host,
      Records: makeTasks(),
      Links: [{ ID: 'l1', PredecessorID: 't1', SuccessorID: 't2', Type: 'FS' }],
      Config: { autoSchedule: true, allowDragReschedule: true, allowDragResize: true, allowLinkEditing: true },
      RowHeightPx: 40,
      ViewportHeightPx: 80,
      OverscanRows: 0,
      Today: new Date(2026, 2, 2),
    });

    // Virtualization window limits rendered rows
    expect(ctrl.VisibleWindow.EndIndex - ctrl.VisibleWindow.StartIndex).toBe(2);
    ctrl.SetScrollTop(80);
    expect(ctrl.VisibleWindow.StartIndex).toBe(2);

    // Cancelable BeforeTaskReschedule suppresses AfterTaskReschedule
    const afterResched = vi.fn();
    const cancelOnce = (e: { Cancel: boolean; CancelReason?: string }) => {
      e.Cancel = true;
      e.CancelReason = 'Locked milestone';
    };
    ctrl.On('BeforeTaskReschedule', cancelOnce);
    ctrl.On('AfterTaskReschedule', afterResched);
    expect(ctrl.RescheduleTask('t1', new Date(2026, 2, 9))).toBe(false);
    expect(afterResched).not.toHaveBeenCalled();

    // Removing veto allows reschedule + CPM cascade to t2
    ctrl.Off('BeforeTaskReschedule', cancelOnce);
    expect(ctrl.RescheduleTask('t1', new Date(2026, 2, 9))).toBe(true);
    expect(afterResched).toHaveBeenCalledTimes(1);
    expect(ctrl.Records.find((r) => r.ID === 't1')?.StartDate).toBe('2026-03-09');

    // Keyboard Alt+ArrowRight reschedules & Shift+ArrowRight resizes
    ctrl.SetScrollTop(0);
    const t1Row = host.querySelector('[data-task-id="t1"]') as HTMLElement;
    t1Row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(ctrl.Records.find((r) => r.ID === 't1')?.StartDate).toBe('2026-03-10');

    const t1RowAfter = host.querySelector('[data-task-id="t1"]') as HTMLElement;
    const prevEnd = ctrl.Records.find((r) => r.ID === 't1')?.EndDate;
    t1RowAfter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    expect(ctrl.Records.find((r) => r.ID === 't1')?.EndDate).not.toBe(prevEnd);

    // Cycle detection blocks creating reverse link t2 -> t1
    expect(ctrl.CreateLink('t2', 't1', 'FS')).toBe(false);

    // Two-step keyboard link creation Alt+L creates t2 -> ms1 (scroll into virtual window first)
    ctrl.SetScrollTop(80);
    const t2Row = host.querySelector('[data-task-id="t2"]') as HTMLElement;
    t2Row.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', altKey: true, bubbles: true }));
    ctrl.SetScrollTop(120);
    const msRow = host.querySelector('[data-task-id="ms1"]') as HTMLElement;
    msRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', altKey: true, bubbles: true }));
    expect(ctrl.Links.some((l) => l.PredecessorID === 't2' && l.SuccessorID === 'ms1')).toBe(true);

    // Progress + Collapse + Delete link
    expect(ctrl.SetTaskProgress('t2', 80)).toBe(true);
    expect(ctrl.ToggleTaskCollapse('phase')).toBe(true);
    expect(ctrl.DeleteLink('l1')).toBe(true);

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });
});
