import { describe, expect, it } from 'vitest';
import {
  AddWorkingDays,
  CountWorkingDays,
  GanttCpmEngine,
  GanttWbsEngine,
  IsWorkingDay,
  FormatIsoDateLocal,
  type GanttCpmTaskInput,
  type GanttDependencyLink,
} from '../index.js';

function d(iso: string): Date {
  const [y, m, day] = iso.split('-').map(Number);
  return new Date(y!, (m ?? 1) - 1, day ?? 1);
}

describe('Gantt Working Calendar Engine', () => {
  const calendar = { WorkingDays: [1, 2, 3, 4, 5], Holidays: ['2026-01-01', '2026-01-19'] };

  it('skips weekends and configured holidays', () => {
    expect(IsWorkingDay(d('2026-01-01'), calendar)).toBe(false); // Holiday
    expect(IsWorkingDay(d('2026-01-02'), calendar)).toBe(true); // Friday
    expect(IsWorkingDay(d('2026-01-03'), calendar)).toBe(false); // Saturday
    expect(IsWorkingDay(d('2026-01-04'), calendar)).toBe(false); // Sunday

    // Friday Jan 2 + 1 working day = Monday Jan 5
    expect(FormatIsoDateLocal(AddWorkingDays(d('2026-01-02'), 1, calendar))).toBe('2026-01-05');
    // Dec 31 + 1 working day skips Jan 1 holiday -> Friday Jan 2
    expect(FormatIsoDateLocal(AddWorkingDays(d('2025-12-31'), 1, calendar))).toBe('2026-01-02');
    // Count working days from Jan 1 through Jan 6 excludes Jan 1 holiday + weekend
    expect(CountWorkingDays(d('2026-01-01'), d('2026-01-06'), calendar)).toBe(2);
  });
});

describe('Gantt CPM Engine', () => {
  it('computes diamond graph critical path, floats, and flips critical path on lag change', () => {
    // Diamond: A(2) -> B(5) -> D(2), A(2) -> C(3) -> D(2)
    // Critical path: A -> B -> D (length 9), C has TotalFloat=2, FreeFloat=2
    const tasks: GanttCpmTaskInput[] = [
      { ID: 'A', Name: 'Start', StartDate: d('2026-03-02'), DurationDays: 2 },
      { ID: 'B', Name: 'Long Branch', StartDate: d('2026-03-02'), DurationDays: 5 },
      { ID: 'C', Name: 'Short Branch', StartDate: d('2026-03-02'), DurationDays: 3 },
      { ID: 'D', Name: 'Finish', StartDate: d('2026-03-02'), DurationDays: 2 },
    ];
    const links: GanttDependencyLink[] = [
      { ID: 'L1', PredecessorID: 'A', SuccessorID: 'B', Type: 'FS' },
      { ID: 'L2', PredecessorID: 'A', SuccessorID: 'C', Type: 'FS' },
      { ID: 'L3', PredecessorID: 'B', SuccessorID: 'D', Type: 'FS' },
      { ID: 'L4', PredecessorID: 'C', SuccessorID: 'D', Type: 'FS' },
    ];

    const res = GanttCpmEngine.ComputeSchedule(tasks, links);
    expect(res.HasCycle).toBe(false);
    expect(res.ProjectDurationWorkingDays).toBe(9);
    expect(res.CriticalTaskIds).toEqual(['A', 'B', 'D']);
    expect(res.CriticalLinkIds).toEqual(['L1', 'L3']);

    const taskC = res.Tasks.find((t) => t.ID === 'C')!;
    expect(taskC.TotalFloat).toBe(2);
    expect(taskC.FreeFloat).toBe(2);
    expect(taskC.IsCritical).toBe(false);

    // Add +4 day lag on A->C so C path becomes 2+4+3+2 = 11 -> flips critical path to A->C->D!
    const flippedLinks = links.map((l) => (l.ID === 'L2' ? { ...l, LagDays: 4 } : l));
    const flipped = GanttCpmEngine.ComputeSchedule(tasks, flippedLinks);
    expect(flipped.ProjectDurationWorkingDays).toBe(11);
    expect(flipped.CriticalTaskIds).toEqual(['A', 'C', 'D']);
    expect(flipped.CriticalLinkIds).toEqual(['L2', 'L4']);
    expect(flipped.Tasks.find((t) => t.ID === 'B')!.TotalFloat).toBe(2);
  });

  it('supports FS, SS, FF, SF links and negative lead time', () => {
    const tasks: GanttCpmTaskInput[] = [
      { ID: 'T1', Name: 'Spec', StartDate: d('2026-04-06'), DurationDays: 4 },
      { ID: 'T2', Name: 'Design', StartDate: d('2026-04-06'), DurationDays: 3 },
      { ID: 'T3', Name: 'Build', StartDate: d('2026-04-06'), DurationDays: 4 },
      { ID: 'T4', Name: 'QA', StartDate: d('2026-04-06'), DurationDays: 2 },
      { ID: 'T5', Name: 'Handover', StartDate: d('2026-04-06'), DurationDays: 2 },
    ];
    const links: GanttDependencyLink[] = [
      { ID: 'ss', PredecessorID: 'T1', SuccessorID: 'T2', Type: 'SS', LagDays: 1 }, // T2 ES = 1
      { ID: 'fs-lead', PredecessorID: 'T1', SuccessorID: 'T3', Type: 'FS', LagDays: -1 }, // T3 ES = 3
      { ID: 'ff', PredecessorID: 'T3', SuccessorID: 'T4', Type: 'FF', LagDays: 1 }, // T3 EF=7 -> T4 EF=8 -> ES=6
      { ID: 'sf', PredecessorID: 'T4', SuccessorID: 'T5', Type: 'SF', LagDays: 4 }, // T4 ES=6 -> T5 EF=10 -> ES=8
    ];

    const res = GanttCpmEngine.ComputeSchedule(tasks, links);
    const byId = new Map(res.Tasks.map((t) => [t.ID, t]));
    expect(byId.get('T2')!.EarlyStartOffset).toBe(1);
    expect(byId.get('T3')!.EarlyStartOffset).toBe(3);
    expect(byId.get('T4')!.EarlyFinishOffset).toBe(8);
    expect(byId.get('T5')!.EarlyFinishOffset).toBe(10);
  });

  it('cascades reschedules forward over working calendar', () => {
    const tasks: GanttCpmTaskInput[] = [
      { ID: '1', Name: 'Phase 1', StartDate: d('2026-05-04'), DurationDays: 2 },
      { ID: '2', Name: 'Phase 2', StartDate: d('2026-05-06'), DurationDays: 3 },
    ];
    const links: GanttDependencyLink[] = [{ ID: 'e1', PredecessorID: '1', SuccessorID: '2', Type: 'FS' }];
    // Move Phase 1 to Thu May 7 -> finishes Mon May 11 (2 working days), so Phase 2 starts Mon May 11
    const res = GanttCpmEngine.CascadeReschedule(tasks, links, '1', d('2026-05-07'));
    const p2 = res.Tasks.find((t) => t.ID === '2')!;
    expect(FormatIsoDateLocal(p2.EarlyStart)).toBe('2026-05-11');
  });

  it('detects dependency cycles cleanly without infinite loops', () => {
    const tasks: GanttCpmTaskInput[] = [
      { ID: 'A', Name: 'A', StartDate: d('2026-05-04'), DurationDays: 2 },
      { ID: 'B', Name: 'B', StartDate: d('2026-05-04'), DurationDays: 2 },
      { ID: 'C', Name: 'C', StartDate: d('2026-05-04'), DurationDays: 2 },
    ];
    const links: GanttDependencyLink[] = [
      { ID: '1', PredecessorID: 'A', SuccessorID: 'B', Type: 'FS' },
      { ID: '2', PredecessorID: 'B', SuccessorID: 'C', Type: 'FS' },
      { ID: '3', PredecessorID: 'C', SuccessorID: 'A', Type: 'FS' },
    ];
    const res = GanttCpmEngine.ComputeSchedule(tasks, links);
    expect(res.HasCycle).toBe(true);
    expect(res.CycleTaskIds.sort()).toEqual(['A', 'B', 'C']);
    expect(res.Error).toContain('cycle');
  });
});

describe('Gantt WBS Rollups, Variance, Resource Load & Export', () => {
  it('computes WBS summary rollups, weighted progress, baseline variance, milestones, and exports', () => {
    const nodes = GanttWbsEngine.ComputeRollups([
      {
        ID: 'P1',
        Name: 'Release',
        StartDate: d('2026-06-01'),
        EndDate: d('2026-06-01'),
        BaselineStartDate: d('2026-06-01'),
        BaselineEndDate: d('2026-06-08'),
      },
      {
        ID: 'C1',
        Name: 'Build',
        ParentID: 'P1',
        StartDate: d('2026-06-01'),
        EndDate: d('2026-06-03'), // 2 days @ 100%
        ProgressPct: 100,
        EffortHours: 16,
        Assignee: 'Alice',
        IsCritical: true,
      },
      {
        ID: 'C2',
        Name: 'Deploy',
        ParentID: 'P1',
        StartDate: d('2026-06-03'),
        EndDate: d('2026-06-11'), // 8 days @ 50%
        ProgressPct: 50,
        EffortHours: 24,
        Assignee: 'Bob',
      },
      {
        ID: 'M1',
        Name: 'Go Live',
        ParentID: 'P1',
        StartDate: d('2026-06-11'),
        EndDate: d('2026-06-11'), // milestone
        ProgressPct: 0,
      },
    ]);

    const p1 = nodes.find((n) => n.ID === 'P1')!;
    expect(p1.IsSummary).toBe(true);
    expect(FormatIsoDateLocal(p1.StartDate)).toBe('2026-06-01');
    expect(FormatIsoDateLocal(p1.EndDate)).toBe('2026-06-11');
    // Duration-weighted progress: (2*100 + 8*50 + 0*0) / 10 = 60%
    expect(p1.ProgressPct).toBe(60);
    expect(p1.EffortHours).toBe(40);
    expect(p1.IsCritical).toBe(true);
    expect(p1.Variance?.Label).toBe('+3d slip');

    const m1 = nodes.find((n) => n.ID === 'M1')!;
    expect(m1.IsMilestone).toBe(true);

    expect(GanttWbsEngine.ComputeBaselineVariance(d('2026-06-01'), d('2026-06-06'), d('2026-06-01'), d('2026-06-08'))?.Label).toBe('2d ahead');
    expect(GanttWbsEngine.ComputeBaselineVariance(d('2026-06-01'), d('2026-06-08'), d('2026-06-01'), d('2026-06-08'))?.Label).toBe('on track');

    const csv = GanttWbsEngine.ExportToCsv(nodes);
    expect(csv).toContain('ID,Name,ParentID');
    expect(csv).toContain('+3d slip');
    const json = JSON.parse(GanttWbsEngine.ExportToJson(nodes)) as Array<{ ID: string }>;
    expect(json).toHaveLength(4);
  });

  it('falls back to simple average progress when child durations sum to 0', () => {
    const nodes = GanttWbsEngine.ComputeRollups([
      { ID: 'P', Name: 'Gates', StartDate: d('2026-06-01'), EndDate: d('2026-06-01') },
      { ID: 'M1', Name: 'G1', ParentID: 'P', StartDate: d('2026-06-01'), EndDate: d('2026-06-01'), ProgressPct: 100 },
      { ID: 'M2', Name: 'G2', ParentID: 'P', StartDate: d('2026-06-01'), EndDate: d('2026-06-01'), ProgressPct: 0 },
    ]);
    expect(nodes.find((n) => n.ID === 'P')!.ProgressPct).toBe(50);
  });

  it('detects resource over-allocation and computes viewport fit_all + today marker', () => {
    const load = GanttWbsEngine.ComputeResourceLoad(
      [
        { ID: 'T1', Name: 'A', StartDate: d('2026-06-01'), EndDate: d('2026-06-03'), EffortHours: 12, Assignee: 'Alice' },
        { ID: 'T2', Name: 'B', StartDate: d('2026-06-01'), EndDate: d('2026-06-02'), EffortHours: 6, Assignee: 'Alice' },
      ],
      8,
    );
    const day1 = load.find((b) => b.DateIso === '2026-06-01')!;
    expect(day1.AllocatedHours).toBe(12);
    expect(day1.IsOverAllocated).toBe(true);

    const day2 = load.find((b) => b.DateIso === '2026-06-02')!;
    expect(day2.AllocatedHours).toBe(6);
    expect(day2.IsOverAllocated).toBe(false);

    const scale = GanttWbsEngine.ComputeViewportScale({
      ZoomLevel: 'fit_all',
      Tasks: [{ StartDate: d('2026-06-01'), EndDate: d('2026-06-15') }],
      ViewportWidthPx: 1000,
      Today: d('2026-06-08'),
    });
    expect(scale.TodayMarkerX).not.toBeNull();
    expect(scale.TotalWidthPx).toBeGreaterThanOrEqual(999);
  });
});
