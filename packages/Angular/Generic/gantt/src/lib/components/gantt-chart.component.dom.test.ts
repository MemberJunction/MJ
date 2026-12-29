import { describe, expect, it } from 'vitest';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MjGanttChartComponent } from './gantt-chart.component';
import type { GanttItemData, GanttLinkData } from '../models/gantt.models';

function buildFixtureData(): { items: GanttItemData[]; links: GanttLinkData[] } {
    return {
        items: [
            {
                ID: 'root-1',
                Name: 'Release Train',
                StartDate: new Date(2026, 5, 1),
                EndDate: new Date(2026, 5, 12),
                Type: 'project',
            },
            {
                ID: 't-1',
                Name: 'Build Pure Gantt',
                ParentID: 'root-1',
                StartDate: new Date(2026, 5, 1),
                EndDate: new Date(2026, 5, 6),
                BaselineStartDate: new Date(2026, 5, 1),
                BaselineEndDate: new Date(2026, 5, 4),
                Progress: 50,
                ProgressScale: 'percent',
                EffortHours: 40,
                Assignee: 'Ada Lovelace',
                Status: 'Active',
                StatusTone: 'info',
            },
            {
                ID: 't-2',
                Name: 'Verify A11y',
                ParentID: 'root-1',
                StartDate: new Date(2026, 5, 6),
                EndDate: new Date(2026, 5, 12),
                Progress: 20,
                ProgressScale: 'percent',
                EffortHours: 36,
                Assignee: 'Ada Lovelace',
                Status: 'Queued',
                StatusTone: 'neutral',
            },
        ],
        links: [{ ID: 'lnk-1', SourceID: 't-1', TargetID: 't-2', Type: 'FS' }],
    };
}

describe('MjGanttChartComponent (DOM — L1A Pure Containment)', () => {
    it('mounts MJGanttController into .mj-ng-l1-host and destroys cleanly on unmount', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, Height: '640px' },
        });
        const comp = fixture.componentInstance;
        const ctrl = comp.Controller;
        expect(ctrl).not.toBeNull();
        expect(ctrl?.IsMounted).toBe(true);
        expect((query(fixture, '.mj-ng-l1-host') as HTMLElement).style.height).toBe('640px');
        expect(query(fixture, '[data-mj-gantt-shell="true"]')).not.toBeNull();

        fixture.destroy();
        expect(ctrl?.IsDestroyed).toBe(true);
        expect(comp.Controller).toBeNull();
    });

    it('renders L1 treegrid, SVG bars, dependency links, toolbar, and resource load strip', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: {
                Items: items,
                Links: links,
                ShowToolbar: true,
                ShowBaselines: true,
                ShowDependencies: true,
                ShowCriticalPath: true,
                ShowTodayMarker: true,
                ShowResourceLoad: true,
                Today: new Date(2026, 5, 5),
                Height: '640px',
            },
        });

        expect(query(fixture, '[data-mj-gantt-toolbar="true"]')).not.toBeNull();
        expect(query(fixture, '[data-mj-gantt-wbs="true"]')?.getAttribute('role')).toBe('treegrid');
        expect(query(fixture, '[data-mj-gantt-svg="true"]')).not.toBeNull();
        expect(query(fixture, '[data-mj-gantt-bars="true"]')).not.toBeNull();
        expect(query(fixture, '[data-mj-gantt-links="true"]')).not.toBeNull();
        expect(query(fixture, '[data-mj-gantt-resource-load="true"]')).not.toBeNull();
        expect(queryAll(fixture, '[data-task-id]').length).toBeGreaterThanOrEqual(3);
    });

    it('supports keyboard editing on L1 WBS rows (Alt+Arrow reschedule, Shift+Arrow resize, ] progress)', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const rescheduled = capture(comp.AfterTaskReschedule);
        const resized = capture(comp.AfterTaskResize);
        const progressed = capture(comp.AfterProgressChange);

        const rowEl = query(fixture, '[data-mj-gantt-wbs="true"] [data-task-id="t-1"]') as HTMLElement;
        expect(rowEl).not.toBeNull();

        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
        expect(rescheduled).toHaveLength(1);
        expect(rescheduled[0].InputMethod).toBe('keyboard');

        const rowAfterMove = query(fixture, '[data-mj-gantt-wbs="true"] [data-task-id="t-1"]') as HTMLElement;
        rowAfterMove.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
        expect(resized).toHaveLength(1);

        const rowAfterResize = query(fixture, '[data-mj-gantt-wbs="true"] [data-task-id="t-1"]') as HTMLElement;
        rowAfterResize.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
        expect(progressed).toHaveLength(1);
        expect(progressed[0].NewProgressPct).toBe(55);
    });

    it('cancels keyboard reschedule synchronously when BeforeTaskReschedule sets Cancel = true', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const after = capture(comp.AfterTaskReschedule);
        comp.BeforeTaskReschedule.subscribe((e) => {
            e.Cancel = true;
            e.CancelReason = 'Frozen sprint';
        });

        const rowEl = query(fixture, '[data-mj-gantt-wbs="true"] [data-task-id="t-1"]') as HTMLElement;
        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));

        expect(after).toHaveLength(0);
    });

    it('supports AddQuickTask with cancelable BeforeTaskAdd / AfterTaskAdd', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false, EnableQuickAdd: true },
        });
        const comp = fixture.componentInstance;
        const added = capture(comp.AfterTaskAdd);

        const task = comp.AddQuickTask('Ship v6.3', 'root-1');
        expect(task).not.toBeNull();
        expect(task?.Name).toBe('Ship v6.3');
        expect(added).toHaveLength(1);
        expect(comp.Items).toHaveLength(4);
    });
});
