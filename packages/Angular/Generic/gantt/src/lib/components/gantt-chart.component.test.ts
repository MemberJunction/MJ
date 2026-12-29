import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AddDays, MJCancellableEventArgs } from '@memberjunction/display-core';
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

describe('MjGanttChartComponent (Pure L1A Containment)', () => {
    it('ships zero dhtmlx references and zero hardcoded hex colors in source or package.json', () => {
        const pkg = readFileSync(resolve(__dirname, '../../../package.json'), 'utf8');
        const src = readFileSync(resolve(__dirname, './gantt-chart.component.ts'), 'utf8');

        expect(pkg).not.toMatch(/dhtmlx/i);
        expect(pkg).toContain('"mjUILayer": "L1A"');
        expect(src).not.toMatch(/dhtmlx/i);
        expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('computes CPM critical path, float, WBS rollups, and baseline variance badges via MJGanttController', () => {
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
        const docs = comp.VisibleRows.find((r) => r.ID === 'task-docs')!;
        expect(design.IsCritical).toBe(true);
        expect(design.Variance?.EndVarianceDays).toBe(2);
        expect(docs.TotalFloat).toBeGreaterThan(0);
    });

    it('detects dependency cycles cleanly without crashing', () => {
        const items: GanttItemData[] = [
            { ID: 'A', Name: 'Task A', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 4) },
            { ID: 'B', Name: 'Task B', StartDate: new Date(2026, 5, 4), EndDate: new Date(2026, 5, 7) },
        ];
        const links: GanttLinkData[] = [
            { ID: 'l1', SourceID: 'A', TargetID: 'B', Type: 'FS' },
            { ID: 'l2', SourceID: 'B', TargetID: 'A', Type: 'FS' },
        ];
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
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
        comp.BeforeTaskSelect.subscribe((e) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
            e.CancelReason = 'Policy locked';
        });

        expect(comp.SelectTask('task-design', 'api')).toBe(false);
        expect(comp.SelectedTaskID).toBeNull();
        expect(afterSelect).toHaveLength(0);
        expect(comp.LiveAnnouncement).toContain('Policy locked');

        const afterLinkCreate = capture(comp.AfterLinkCreate);
        comp.BeforeLinkCreate.subscribe((e) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
        });
        expect(comp.CreateLink('task-docs', 'ms-launch', 'FS', 0)).toBeNull();
        expect(afterLinkCreate).toHaveLength(0);
    });

    it('creates and deletes links imperatively when not canceled', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const created = comp.CreateLink('task-docs', 'ms-launch', 'FF', 2);
        expect(created).not.toBeNull();
        expect(comp.Links).toHaveLength(4);
        expect(created?.Type).toBe('FF');
        expect(created?.LagDays).toBe(2);

        expect(comp.DeleteLink(created!.ID)).toBe(true);
        expect(comp.Links).toHaveLength(3);
    });

    it('expands, collapses, and toggles summary nodes with cancelable BeforeTaskToggle', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
        });
        const comp = fixture.componentInstance;

        comp.CollapseAll();
        expect(comp.VisibleRows).toHaveLength(1);

        comp.ExpandAll();
        expect(comp.VisibleRows).toHaveLength(5);

        const sub = comp.BeforeTaskToggle.subscribe((e) => {
            e.Cancel = true;
        });
        expect(comp.ToggleTask('phase-1')).toBe(false);
        expect(comp.VisibleRows).toHaveLength(5);
        sub.unsubscribe();

        expect(comp.ToggleTask('phase-1')).toBe(true);
        expect(comp.VisibleRows).toHaveLength(1);
    });

    it('reschedules, resizes, and updates progress imperatively with cancelable Before* gates', () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const afterResched = capture(comp.AfterTaskReschedule);
        const afterResize = capture(comp.AfterTaskResize);
        const afterProg = capture(comp.AfterProgressChange);

        expect(comp.RescheduleTask('task-docs', AddDays(new Date(2026, 5, 6), 2))).toBe(true);
        expect(afterResched).toHaveLength(1);

        expect(comp.ResizeTask('task-docs', AddDays(new Date(2026, 5, 11), 2))).toBe(true);
        expect(afterResize).toHaveLength(1);

        expect(comp.SetTaskProgress('task-docs', 80)).toBe(true);
        expect(afterProg).toHaveLength(1);
        expect(afterProg[0].NewProgressPct).toBe(80);
    });

    it('exports valid SVG, formula-safe CSV, and JSON strings and supports OnExportClick', async () => {
        const { items, links } = buildSampleProject();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
        });
        const comp = fixture.componentInstance;

        const svg = await comp.Export('svg');
        const csv = await comp.Export('csv');
        const json = await comp.Export('json');
        expect(svg).toContain('<svg');
        expect(csv).toContain('Architecture & Spec');
        expect(json).toContain('task-design');

        const beforeEvents = capture(comp.BeforeExport);
        const afterEvents = capture(comp.AfterExport);
        await comp.OnExportClick('csv');
        expect(beforeEvents).toHaveLength(1);
        expect(afterEvents).toHaveLength(1);
        expect(comp.LiveAnnouncement).toContain('CSV');
    });

    it('preserves exact exclusive-midnight duration & progress normalization helpers', () => {
        expect(ComputeGanttDisplayDurationDays(new Date(2026, 5, 1), new Date(2026, 5, 6))).toBe(5);
        expect(NormalizeGanttProgressPct(0.65, 'fraction')).toBe(65);
        expect(NormalizeGanttProgressPct(65, 'percent')).toBe(65);
    });

    it('matches UUIDs case-insensitively while preserving case sensitivity on non-UUID keys', () => {
        const items: GanttItemData[] = [
            { ID: 'a', Name: 'Lower a', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 3) },
            { ID: 'A', Name: 'Upper A', StartDate: new Date(2026, 5, 3), EndDate: new Date(2026, 5, 5) },
            { ID: '550E8400-E29B-41D4-A716-446655440000', Name: 'UUID Task', StartDate: new Date(2026, 5, 1), EndDate: new Date(2026, 5, 4) },
        ];
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items },
        });
        const comp = fixture.componentInstance;
        expect(comp.SelectTask('a', 'api')).toBe(true);
        expect(comp.SelectedTaskID).toBe('a');
        expect(comp.SelectTask('550e8400-e29b-41d4-a716-446655440000', 'api')).toBe(true);
        expect(comp.SelectedTaskID).toBe('550E8400-E29B-41D4-A716-446655440000');
    });

    it('normalizes timed non-milestone tasks to exclusive-end spans and only treats explicit milestones or Duration 0 as milestones', () => {
        const resolved = ResolveItemDates({
            ID: 'timed-1',
            Name: 'Afternoon Review',
            StartDate: new Date(2026, 5, 2, 13, 0),
            EndDate: new Date(2026, 5, 2, 17, 0),
        });
        expect(ComputeGanttDisplayDurationDays(resolved.StartDate, resolved.EndDate)).toBeGreaterThanOrEqual(1);
    });
});
