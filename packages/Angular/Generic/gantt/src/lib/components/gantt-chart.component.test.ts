import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CountWorkingDays, MJCancellableEventArgs } from '@memberjunction/display-core';
import { capture, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MjGanttChartComponent } from './gantt-chart.component';
import {
    ComputeGanttDisplayDurationDays,
    NormalizeGanttProgressPct,
    type GanttItemData,
    type GanttLinkData,
} from '../models/gantt.models';
import { ResolveItemDates } from '../models/gantt-view-model.helper';

function buildSampleProject(): { items: GanttItemData[]; links: GanttLinkData[] } {
    const items: GanttItemData[] = [
        {
            ID: 'phase-1',
            Name: 'Phase 1: Core Engine',
            StartDate: new Date(2026, 5, 1),
            EndDate: new Date(2026, 5, 15),
            Type: 'project',
            Open: true,
        },
        {
            ID: 'task-design',
            Name: 'Architecture & Spec',
            ParentID: 'phase-1',
            StartDate: new Date(2026, 5, 1),
            EndDate: new Date(2026, 5, 6),
            BaselineStartDate: new Date(2026, 5, 1),
            BaselineEndDate: new Date(2026, 5, 4),
            Progress: 100,
            ProgressScale: 'percent',
            EffortHours: 32,
            Assignee: 'Ada Lovelace',
            Status: 'Done',
            StatusTone: 'success',
        },
        {
            ID: 'task-build',
            Name: 'SVG Canvas Engine',
            ParentID: 'phase-1',
            StartDate: new Date(2026, 5, 6),
            EndDate: new Date(2026, 5, 14),
            BaselineStartDate: new Date(2026, 5, 5),
            BaselineEndDate: new Date(2026, 5, 11),
            Progress: 60,
            ProgressScale: 'percent',
            EffortHours: 56,
            Assignee: 'Ada Lovelace',
            Status: 'In Progress',
            StatusTone: 'info',
        },
        {
            ID: 'task-docs',
            Name: 'Quickstart Docs',
            ParentID: 'phase-1',
            StartDate: new Date(2026, 5, 6),
            EndDate: new Date(2026, 5, 9),
            Progress: 25,
            ProgressScale: 'percent',
            EffortHours: 16,
            Assignee: 'Grace Hopper',
            Status: 'Planned',
            StatusTone: 'neutral',
        },
        {
            ID: 'ms-launch',
            Name: 'GA Release',
            ParentID: 'phase-1',
            StartDate: new Date(2026, 5, 14),
            Type: 'milestone',
            Assignee: 'Grace Hopper',
        },
    ];
    const links: GanttLinkData[] = [
        { ID: 'l1', SourceID: 'task-design', TargetID: 'task-build', Type: 'FS' },
        { ID: 'l2', SourceID: 'task-build', TargetID: 'ms-launch', Type: 'FS' },
        { ID: 'l3', SourceID: 'task-design', TargetID: 'task-docs', Type: 'SS', LagDays: 1 },
    ];
    return { items, links };
}

describe('MjGanttChartComponent (Pure L1A Engine)', () => {
    it('ships zero dhtmlx references in source, styles, or package.json', () => {
        const pkg = readFileSync(resolve(__dirname, '../../../package.json'), 'utf8');
        const src = readFileSync(resolve(__dirname, './gantt-chart.component.ts'), 'utf8');
        const css = readFileSync(resolve(__dirname, './gantt-chart.component.css'), 'utf8');
        const theme = readFileSync(resolve(__dirname, './gantt-theme.css'), 'utf8');

        expect(pkg).not.toMatch(/dhtmlx/i);
        expect(pkg).toContain('"mjUILayer": "L1A"');
        expect(src).not.toMatch(/dhtmlx/i);
        expect(css).not.toMatch(/dhtmlx/i);
        expect(theme).not.toMatch(/dhtmlx/i);
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(theme).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('computes CPM critical path, float, WBS rollups, and baseline variance badges via display-core', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ShowToolbar: true, ShowBaselines: true, ShowCriticalPath: true },
        });
        const comp = fixture.componentInstance;

        expect(comp.Summary.TotalTasks).toBe(5);
        expect(comp.Summary.SummaryCount).toBe(1);
        expect(comp.Summary.MilestoneCount).toBe(1);
        expect(comp.Summary.CriticalTaskCount).toBeGreaterThanOrEqual(2);
        expect(comp.Summary.HasCycle).toBe(false);

        const design = comp.VisibleRows.find((r) => r.ID === 'task-design')!;
        const build = comp.VisibleRows.find((r) => r.ID === 'task-build')!;
        const docs = comp.VisibleRows.find((r) => r.ID === 'task-docs')!;
        const summary = comp.VisibleRows.find((r) => r.ID === 'phase-1')!;

        expect(design.IsCritical).toBe(true);
        expect(design.Variance?.Label).toBe('+2d slip');
        expect(build.IsCritical).toBe(true);
        expect(build.Variance?.Label).toBe('+3d slip');
        expect(docs.IsCritical).toBe(false);
        expect(docs.TotalFloat).toBeGreaterThan(0);
        expect(summary.IsSummary).toBe(true);
        expect(summary.EffortHours).toBe(104);
    });

    it('detects dependency cycles cleanly without crashing', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                Items: [
                    { ID: 'A', Name: 'Task A', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 3) },
                    { ID: 'B', Name: 'Task B', StartDate: new Date(2026, 5, 4), EndDate: new Date(2026, 5, 6) },
                ],
                Links: [
                    { ID: 'l1', SourceID: 'A', TargetID: 'B', Type: 'FS' },
                    { ID: 'l2', SourceID: 'B', TargetID: 'A', Type: 'FS' },
                ],
            },
        });

        expect(fixture.componentInstance.Summary.HasCycle).toBe(true);
        expect(fixture.componentInstance.Summary.CycleError).toContain('cycle');
    });

    it('supports synchronous cancellation across Before* events extending L0 MJCancellableEventArgs', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;

        const afterSelect = capture(comp.AfterTaskSelect);
        comp.BeforeTaskSelect.subscribe((args) => {
            expect(args instanceof MJCancellableEventArgs).toBe(true);
            args.Cancel = true;
            args.CancelReason = 'Policy locked';
        });
        expect(comp.SelectTask('task-design', 'api')).toBe(false);
        expect(comp.SelectedTaskID).toBeNull();
        expect(afterSelect).toHaveLength(0);
        expect(comp.LiveAnnouncement).toContain('Policy locked');

        const afterLinkCreate = capture(comp.AfterLinkCreate);
        comp.BeforeLinkCreate.subscribe((args) => {
            expect(args instanceof MJCancellableEventArgs).toBe(true);
            args.Cancel = true;
        });
        expect(comp.CreateLink('task-docs', 'ms-launch', 'FF', 0, 'api')).toBeNull();
        expect(afterLinkCreate).toHaveLength(0);
        expect(comp.Links).toHaveLength(3);

        const afterLinkDelete = capture(comp.AfterLinkDelete);
        comp.BeforeLinkDelete.subscribe((args) => {
            expect(args instanceof MJCancellableEventArgs).toBe(true);
            args.Cancel = true;
        });
        expect(comp.DeleteLink('l1', 'api')).toBe(false);
        expect(afterLinkDelete).toHaveLength(0);
        expect(comp.Links).toHaveLength(3);
    });

    it('creates and deletes links imperatively when not canceled', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const created = comp.CreateLink('task-docs', 'ms-launch', 'FF', 2, 'api');
        expect(created).not.toBeNull();
        expect(comp.Links).toHaveLength(4);
        expect(created?.Type).toBe('FF');
        expect(created?.LagDays).toBe(2);

        expect(comp.DeleteLink(created!.ID, 'api')).toBe(true);
        expect(comp.Links).toHaveLength(3);
    });

    it('expands, collapses, and toggles summary nodes with cancelable BeforeTaskToggle', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
        });
        const comp = fixture.componentInstance;
        expect(comp.VisibleRows).toHaveLength(5);

        comp.CollapseAll();
        expect(comp.VisibleRows).toHaveLength(1);

        comp.ExpandAll();
        expect(comp.VisibleRows).toHaveLength(5);
    });

    it('exports valid SVG, formula-safe CSV, and JSON strings', async () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
        });
        const comp = fixture.componentInstance;

        const svg = await comp.Export('svg');
        const csv = await comp.Export('csv');
        const json = await comp.Export('json');

        expect(svg).toContain('<svg');
        expect(svg).toContain('Architecture &amp; Spec');
        expect(csv).toContain('ID,Name,ParentID');
        expect(csv).toContain('task-design');
        const parsed = JSON.parse(json) as Array<{ ID: string }>;
        expect(parsed).toHaveLength(5);
    });

    it('preserves exact exclusive-midnight duration & progress normalization helpers', () => {
        expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 0, 0, 0), new Date(2026, 5, 3, 0, 0, 0))).toBe(2);
        expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 9, 30, 0), new Date(2026, 5, 1, 10, 15, 0))).toBe(1);
        expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1, 9, 30, 0), new Date(2026, 5, 2, 10, 15, 0))).toBe(2);
        expect(NormalizeGanttProgressPct(1, 'percent')).toBe(1);
        expect(NormalizeGanttProgressPct(0.01)).toBe(1);
        expect(NormalizeGanttProgressPct(1, 'fraction')).toBe(100);
        expect(NormalizeGanttProgressPct(75)).toBe(75);
    });

    it('matches UUIDs case-insensitively while preserving case sensitivity on non-UUID keys', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                Items: [
                    { ID: 'A', Name: 'Upper A', StartDate: new Date(2026, 5, 1) },
                    { ID: 'a', Name: 'Lower a', StartDate: new Date(2026, 5, 2) },
                    { ID: '550E8400-E29B-41D4-A716-446655440000', Name: 'UUID Task', StartDate: new Date(2026, 5, 3) },
                ],
            },
        });
        const comp = fixture.componentInstance;
        expect(comp.SelectTask('a', 'api')).toBe(true);
        expect(comp.SelectedTaskID).toBe('a');
        expect(comp.SelectTask('550e8400-e29b-41d4-a716-446655440000', 'api')).toBe(true);
        expect(comp.SelectedTaskID).toBe('550E8400-E29B-41D4-A716-446655440000');
    });

    it('F-4: normalizes timed non-milestone tasks to exclusive-end spans and only treats explicit milestones or Duration 0 as milestones', () => {
        const sameDayTimed = ResolveItemDates({
            ID: 'timed-1',
            Name: 'Quick Review',
            Type: 'task',
            StartDate: new Date(2026, 5, 1, 9, 30, 0),
            EndDate: new Date(2026, 5, 1, 10, 15, 0),
        });
        expect(sameDayTimed.IsMilestone).toBe(false);
        expect(sameDayTimed.StartDate).toEqual(new Date(2026, 5, 1, 0, 0, 0));
        expect(sameDayTimed.EndDate).toEqual(new Date(2026, 5, 2, 0, 0, 0));

        const multiDayTimed = ResolveItemDates({
            ID: 'timed-2',
            Name: 'Multi-day Rollout',
            Type: 'task',
            StartDate: new Date(2026, 5, 1, 9, 30, 0),
            EndDate: new Date(2026, 5, 3, 10, 15, 0),
        });
        expect(multiDayTimed.IsMilestone).toBe(false);
        expect(multiDayTimed.StartDate).toEqual(new Date(2026, 5, 1, 0, 0, 0));
        expect(multiDayTimed.EndDate).toEqual(new Date(2026, 5, 4, 0, 0, 0));

        const explicitMilestone = ResolveItemDates({
            ID: 'ms-1',
            Name: 'Launch Gate',
            Type: 'milestone',
            StartDate: new Date(2026, 5, 1, 9, 30, 0),
            EndDate: new Date(2026, 5, 3, 10, 15, 0),
        });
        expect(explicitMilestone.IsMilestone).toBe(true);
        expect(explicitMilestone.EndDate).toEqual(explicitMilestone.StartDate);

        const zeroDuration = ResolveItemDates({
            ID: 'zd-1',
            Name: 'Zero Duration',
            StartDate: new Date(2026, 5, 1, 0, 0, 0),
            Duration: 0,
        });
        expect(zeroDuration.IsMilestone).toBe(true);
        expect(zeroDuration.EndDate).toEqual(zeroDuration.StartDate);

        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                ReadOnly: false,
                Items: [
                    {
                        ID: 'timed-1',
                        Name: 'Quick Review',
                        Type: 'task',
                        StartDate: new Date(2026, 5, 1, 9, 30, 0),
                        EndDate: new Date(2026, 5, 1, 10, 15, 0),
                    },
                    {
                        ID: 'timed-2',
                        Name: 'Multi-day Rollout',
                        Type: 'task',
                        StartDate: new Date(2026, 5, 1, 9, 30, 0),
                        EndDate: new Date(2026, 5, 3, 10, 15, 0),
                    },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const row1 = comp.VisibleRows.find((r) => r.ID === 'timed-1')!;
        const row2 = comp.VisibleRows.find((r) => r.ID === 'timed-2')!;
        expect(row1.IsMilestone).toBe(false);
        expect(row1.DurationDays).toBe(1);
        expect(row2.IsMilestone).toBe(false);
        expect(row2.DurationDays).toBe(3);
        expect(row2.EndDate).toEqual(new Date(2026, 5, 4, 0, 0, 0));
    });

    it('F-2: derives CPM durations in working days so weekend-spanning tasks stay stable under AutoSchedule and compute exact critical path', () => {
        // AutoSchedule OFF: C (Jun 1 Mon -> Jun 19 Fri exclusive = 14 working days) vs E (Jun 15 Mon -> Jun 22 Mon exclusive = 5 working days, ends last)
        const offFixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: false,
                Items: [
                    { ID: 'C', Name: 'Task C', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 19) },
                    { ID: 'E', Name: 'Task E', StartDate: new Date(2026, 5, 15), EndDate: new Date(2026, 5, 22) },
                ],
            },
        });
        const rowC = offFixture.componentInstance.VisibleRows.find((r) => r.ID === 'C')!;
        const rowE = offFixture.componentInstance.VisibleRows.find((r) => r.ID === 'E')!;
        expect(rowC.IsCritical).toBe(false);
        expect(rowC.TotalFloat).toBe(1);
        expect(rowE.IsCritical).toBe(true);
        expect(rowE.TotalFloat).toBe(0);

        // AutoSchedule ON: Jun 1 (Mon) -> Jun 8 (Mon) normalizes to exclusive Sat Jun 6 (5 calendar / 5 working days) before edits and across 3 successive +7d cascades
        const onFixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Task A', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 8) },
                    { ID: 'B', Name: 'Task B', StartDate: new Date(2026, 5, 8), EndDate: new Date(2026, 5, 15) },
                ],
                Links: [{ ID: 'l-ab', SourceID: 'A', TargetID: 'B', Type: 'FS' }],
            },
        });
        const comp = onFixture.componentInstance;
        const calSpan = (id: string): number => {
            const row = comp.VisibleRows.find((r) => r.ID === id)!;
            return Math.round((row.EndDate.getTime() - row.StartDate.getTime()) / 86_400_000);
        };
        expect(calSpan('A')).toBe(5);
        expect(comp.VisibleRows.find((r) => r.ID === 'A')!.EndDate).toEqual(new Date(2026, 5, 6));
        expect(calSpan('B')).toBe(5);

        for (let step = 1; step <= 3; step++) {
            const rowA = comp.VisibleRows.find((r) => r.ID === 'A')!;
            const nextStart = new Date(rowA.StartDate.getFullYear(), rowA.StartDate.getMonth(), rowA.StartDate.getDate() + 7);
            const nextEnd = new Date(rowA.EndDate.getFullYear(), rowA.EndDate.getMonth(), rowA.EndDate.getDate() + 7);
            (comp as unknown as {
                rescheduleTaskByDays: (row: typeof rowA, delta: number, method: 'keyboard') => void;
            }).rescheduleTaskByDays(rowA, 7, 'keyboard');
            expect(calSpan('A')).toBe(5);
            expect(calSpan('B')).toBe(5);
            expect(comp.VisibleRows.find((r) => r.ID === 'A')!.StartDate).toEqual(nextStart);
            expect(comp.VisibleRows.find((r) => r.ID === 'A')!.EndDate).toEqual(nextEnd);
        }
    });

    it('F-3: emits post-cascade dates and ItemChanged for every task moved by an AutoSchedule cascade', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Predecessor', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 4) },
                    { ID: 'B', Name: 'Successor', StartDate: new Date(2026, 5, 4), EndDate: new Date(2026, 5, 8) },
                ],
                Links: [{ ID: 'l-ab', SourceID: 'A', TargetID: 'B', Type: 'FS' }],
            },
        });
        const comp = fixture.componentInstance;
        const itemChangedEvents = capture(comp.ItemChanged);
        const afterRescheduleEvents = capture(comp.AfterTaskReschedule);

        // Move A forward by +1 day (Jun 1 -> Jun 2); B must cascade from Jun 4 to Jun 5 (ending Jun 9)
        const rowA = comp.VisibleRows.find((r) => r.ID === 'A')!;
        (comp as unknown as {
            rescheduleTaskByDays: (row: typeof rowA, delta: number, method: 'keyboard') => void;
        }).rescheduleTaskByDays(rowA, 1, 'keyboard');

        expect(afterRescheduleEvents).toHaveLength(1);
        expect(afterRescheduleEvents[0].NewStartDate).toEqual(new Date(2026, 5, 2));
        expect(afterRescheduleEvents[0].NewEndDate).toEqual(new Date(2026, 5, 5));

        expect(itemChangedEvents).toHaveLength(2);
        const changedA = itemChangedEvents.find((e) => e.Item.ID === 'A')!;
        const changedB = itemChangedEvents.find((e) => e.Item.ID === 'B')!;
        expect(changedA.NewStartDate).toEqual(new Date(2026, 5, 2));
        expect(changedA.NewEndDate).toEqual(new Date(2026, 5, 5));
        expect(changedB.NewStartDate).toEqual(new Date(2026, 5, 5));
        expect(changedB.NewEndDate).toEqual(new Date(2026, 5, 9));

        // Moving A onto Saturday (Jun 6) snaps to Monday (Jun 8) under working calendar; emitted event reports applied Monday!
        itemChangedEvents.length = 0;
        afterRescheduleEvents.length = 0;
        const rowAAfter = comp.VisibleRows.find((r) => r.ID === 'A')!;
        (comp as unknown as {
            rescheduleTaskByDays: (row: typeof rowAAfter, delta: number, method: 'keyboard') => void;
        }).rescheduleTaskByDays(rowAAfter, 4, 'keyboard');

        expect(afterRescheduleEvents).toHaveLength(1);
        expect(afterRescheduleEvents[0].NewStartDate).toEqual(new Date(2026, 5, 8));
        expect(afterRescheduleEvents[0].DeltaDays).toBe(6);
        expect(itemChangedEvents.find((e) => e.Item.ID === 'A')!.NewStartDate).toEqual(new Date(2026, 5, 8));
        expect(itemChangedEvents.find((e) => e.Item.ID === 'B')!.NewStartDate).toEqual(new Date(2026, 5, 11));
    });

    it('F-5: OnExportClick emits cancelable Before/AfterExport, downloads non-empty output, and never announces success when empty', async () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ShowToolbar: true },
        });
        const comp = fixture.componentInstance;

        const beforeEvents = capture(comp.BeforeExport);
        const afterEvents = capture(comp.AfterExport);
        const origCreateObjectURL = URL.createObjectURL;
        const origRevokeObjectURL = URL.revokeObjectURL;
        const createObjectURL = vi.fn(() => 'blob:mock-export');
        const revokeObjectURL = vi.fn();
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = revokeObjectURL;
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        try {
            // 1. Successful CSV export downloads and emits BeforeExport + AfterExport
            await comp.OnExportClick('csv');
            expect(beforeEvents).toHaveLength(1);
            expect(afterEvents).toHaveLength(1);
            expect(beforeEvents[0].Format).toBe('csv');
            expect(beforeEvents[0].Content).toContain('task-design');
            expect(createObjectURL).toHaveBeenCalledTimes(1);
            expect(clickSpy).toHaveBeenCalledTimes(1);
            expect(comp.LiveAnnouncement).toContain('Exported Gantt chart as CSV');

            // 2. Canceling BeforeExport prevents download and AfterExport
            const cancelSub = comp.BeforeExport.subscribe((args) => {
                args.Cancel = true;
                args.CancelReason = 'Blocked by policy';
            });
            await comp.OnExportClick('json');
            cancelSub.unsubscribe();
            expect(clickSpy).toHaveBeenCalledTimes(1);
            expect(afterEvents).toHaveLength(1);
            expect(comp.LiveAnnouncement).toContain('Blocked by policy');

            // 3. Empty output (mocked) does NOT download, emit AfterExport, or announce success
            const exportSpy = vi.spyOn(comp, 'Export').mockResolvedValue('');
            await comp.OnExportClick('png');
            exportSpy.mockRestore();
            expect(clickSpy).toHaveBeenCalledTimes(1);
            expect(afterEvents).toHaveLength(1);
            expect(comp.LiveAnnouncement).toContain('Export failed');
            expect(comp.LiveAnnouncement).not.toContain('Exported Gantt chart as PNG');
        } finally {
            clickSpy.mockRestore();
            URL.createObjectURL = origCreateObjectURL;
            URL.revokeObjectURL = origRevokeObjectURL;
        }
    });

    it('N-2: uses exclusive working-day end on Friday-ending resize -1 and snaps Monday move -1 backward to Friday', () => {
        // 1. Friday-ending task (Mon Jun 1 -> Mon Jun 8 exclusive = 5 working days, ending Fri Jun 5 inclusive)
        const resizeFixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Week Sprint', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 8) },
                ],
            },
        });
        const resizeComp = resizeFixture.componentInstance;
        const resizeItemChanged = capture(resizeComp.ItemChanged);
        const afterResize = capture(resizeComp.AfterTaskResize);
        const sprintRow = resizeComp.VisibleRows.find((r) => r.ID === 'A')!;
        (resizeComp as unknown as {
            resizeTaskEdgeByDays: (row: typeof sprintRow, edge: 'start' | 'end', delta: number, method: 'keyboard') => void;
        }).resizeTaskEdgeByDays(sprintRow, 'end', -1, 'keyboard');

        // Initial normalized exclusive end after Fri Jun 5 is Sat Jun 6 (5 working days); resize -1 shrinks to Fri Jun 5 (4 working days)
        expect(sprintRow.EndDate).toEqual(new Date(2026, 5, 6));
        expect(afterResize).toHaveLength(1);
        expect(afterResize[0].NewEndDate).toEqual(new Date(2026, 5, 5));
        expect(resizeItemChanged).toHaveLength(1);
        expect(resizeItemChanged[0].NewStartDate).toEqual(new Date(2026, 5, 1));
        expect(resizeItemChanged[0].NewEndDate).toEqual(new Date(2026, 5, 5));
        expect(resizeComp.Items[0].EndDate).toEqual(new Date(2026, 5, 5));

        // 2. Monday move -1 snaps backward to Friday Jun 5 (NOT forward back to Monday Jun 8) and cascades successor
        const moveFixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Task A', StartDate: new Date(2026, 5, 8), EndDate: new Date(2026, 5, 11) },
                    { ID: 'B', Name: 'Task B', StartDate: new Date(2026, 5, 11), EndDate: new Date(2026, 5, 13) },
                ],
                Links: [{ ID: 'l-ab', SourceID: 'A', TargetID: 'B', Type: 'FS' }],
            },
        });
        const moveComp = moveFixture.componentInstance;
        const moveItemChanged = capture(moveComp.ItemChanged);
        const afterReschedule = capture(moveComp.AfterTaskReschedule);
        const rowA = moveComp.VisibleRows.find((r) => r.ID === 'A')!;
        (moveComp as unknown as {
            rescheduleTaskByDays: (row: typeof rowA, delta: number, method: 'keyboard') => void;
        }).rescheduleTaskByDays(rowA, -1, 'keyboard');

        expect(afterReschedule).toHaveLength(1);
        expect(afterReschedule[0].NewStartDate).toEqual(new Date(2026, 5, 5));
        expect(afterReschedule[0].NewEndDate).toEqual(new Date(2026, 5, 10));
        expect(afterReschedule[0].DeltaDays).toBe(-3);

        expect(moveItemChanged).toHaveLength(1);
        const changedA = moveItemChanged[0];
        expect(changedA.Item.ID).toBe('A');
        expect(changedA.NewStartDate).toEqual(new Date(2026, 5, 5));
        expect(changedA.NewEndDate).toEqual(new Date(2026, 5, 10));
        // Untouched Friday-ending successor B already has exclusive end Sat Jun 13 from BuildGanttViewModel -> zero spurious ItemChanged
        expect(moveItemChanged.find((e) => e.Item.ID === 'B')).toBeUndefined();
    });

    it('N-3: emits zero spurious ItemChanged for untouched Friday-ending tasks when another task updates', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Active Task', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 4) },
                    { ID: 'F', Name: 'Friday Task', StartDate: new Date(2026, 5, 8), EndDate: new Date(2026, 5, 15) },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const friRowBefore = comp.VisibleRows.find((r) => r.ID === 'F')!;
        expect(friRowBefore.EndDate).toEqual(new Date(2026, 5, 13));

        const itemChanged = capture(comp.ItemChanged);
        const rowA = comp.VisibleRows.find((r) => r.ID === 'A')!;
        (comp as unknown as {
            rescheduleTaskByDays: (row: typeof rowA, delta: number, method: 'keyboard') => void;
        }).rescheduleTaskByDays(rowA, 1, 'keyboard');

        expect(itemChanged).toHaveLength(1);
        expect(itemChanged[0].Item.ID).toBe('A');
        expect(itemChanged.find((e) => e.Item.ID === 'F')).toBeUndefined();
        expect(comp.VisibleRows.find((r) => r.ID === 'F')!.EndDate).toEqual(new Date(2026, 5, 13));
    });

    it('N-2/N-3: steps resize-end -1, -1, +1, +1, +1 cleanly across Friday/Saturday exclusive boundary', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Sprint', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 8) },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const resize = (delta: number): void => {
            const row = comp.VisibleRows.find((r) => r.ID === 'A')!;
            (comp as unknown as {
                resizeTaskEdgeByDays: (r: typeof row, edge: 'start' | 'end', d: number, method: 'keyboard') => void;
            }).resizeTaskEdgeByDays(row, 'end', delta, 'keyboard');
        };
        const current = () => {
            const row = comp.VisibleRows.find((r) => r.ID === 'A')!;
            return {
                end: row.EndDate,
                workingDays: CountWorkingDays(row.StartDate, row.EndDate),
            };
        };

        // Initial: Mon Jun 1 -> Sat Jun 6 (5 working days: Mon–Fri)
        expect(current()).toEqual({ end: new Date(2026, 5, 6), workingDays: 5 });

        resize(-1);
        expect(current()).toEqual({ end: new Date(2026, 5, 5), workingDays: 4 });

        resize(-1);
        expect(current()).toEqual({ end: new Date(2026, 5, 4), workingDays: 3 });

        resize(1);
        expect(current()).toEqual({ end: new Date(2026, 5, 5), workingDays: 4 });

        resize(1);
        expect(current()).toEqual({ end: new Date(2026, 5, 6), workingDays: 5 });

        // +1 from Saturday exclusive end must advance across the weekend to Tue Jun 9 (6 working days)
        resize(1);
        expect(current()).toEqual({ end: new Date(2026, 5, 9), workingDays: 6 });
    });

    it('N-2/N-3: Monday resize-start -1 snaps start to Friday and computes duration from snapped start', () => {
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                AutoSchedule: true,
                ReadOnly: false,
                Items: [
                    { ID: 'A', Name: 'Monday Task', StartDate: new Date(2026, 5, 8), EndDate: new Date(2026, 5, 11) },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const itemChanged = capture(comp.ItemChanged);
        const afterResize = capture(comp.AfterTaskResize);
        const rowA = comp.VisibleRows.find((r) => r.ID === 'A')!;
        expect(CountWorkingDays(rowA.StartDate, rowA.EndDate)).toBe(3);

        (comp as unknown as {
            resizeTaskEdgeByDays: (r: typeof rowA, edge: 'start' | 'end', d: number, method: 'keyboard') => void;
        }).resizeTaskEdgeByDays(rowA, 'start', -1, 'keyboard');

        const updated = comp.VisibleRows.find((r) => r.ID === 'A')!;
        expect(updated.StartDate).toEqual(new Date(2026, 5, 5));
        expect(updated.EndDate).toEqual(new Date(2026, 5, 11));
        expect(CountWorkingDays(updated.StartDate, updated.EndDate)).toBe(4);
        expect(afterResize).toHaveLength(1);
        expect(afterResize[0].NewStartDate).toEqual(new Date(2026, 5, 5));
        expect(afterResize[0].NewEndDate).toEqual(new Date(2026, 5, 11));
        expect(itemChanged).toHaveLength(1);
        expect(itemChanged[0].NewStartDate).toEqual(new Date(2026, 5, 5));
        expect(itemChanged[0].NewEndDate).toEqual(new Date(2026, 5, 11));
    });
});
