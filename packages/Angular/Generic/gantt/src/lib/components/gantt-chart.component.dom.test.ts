import { describe, expect, it } from 'vitest';
import { capture, query, queryAll, renderComponentFixture, text } from '@memberjunction/ng-test-utils';
import { MjGanttChartComponent } from './gantt-chart.component';
import type { GanttItemData, GanttLinkData } from '../models/gantt.models';

function buildFixtureData(): { items: GanttItemData[]; links: GanttLinkData[] } {
    return {
        items: [
            {
                ID: 'root-1',
                Name: 'Launch Initiative',
                StartDate: new Date(2026, 5, 1),
                EndDate: new Date(2026, 5, 14),
                Type: 'project',
                Open: true,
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

describe('MjGanttChartComponent (DOM & WCAG 2.1 AA)', () => {
    it('renders treegrid, SVG bars, summary bracket, baselines, variance badge, Bezier links, and Today marker synchronously', () => {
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

        expect((query(fixture, '[data-testid="mj-gantt-shell"]') as HTMLElement).style.height).toBe('640px');
        expect(query(fixture, '[data-testid="mj-gantt-treegrid"]')?.getAttribute('role')).toBe('treegrid');
        expect(queryAll(fixture, '[data-testid="mj-gantt-summary-bar"]')).toHaveLength(1);
        expect(queryAll(fixture, '[data-testid="mj-gantt-task-bar"]')).toHaveLength(2);
        expect(queryAll(fixture, '[data-testid="mj-gantt-baseline-bar"]')).toHaveLength(1);
        expect(query(fixture, '[data-testid="mj-gantt-variance-badge"]')?.textContent?.trim()).toBe('+2d slip');
        expect(queryAll(fixture, '[data-testid="mj-gantt-links-layer"] path.mj-gantt-link-path')).toHaveLength(1);
        expect(query(fixture, '[data-testid="mj-gantt-today-marker"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="mj-gantt-resource-strip"]')).not.toBeNull();
    });

    it('renders an accessible screen-reader schedule table summarizing dates, float, critical path, and dependencies', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links },
        });

        const srTable = query(fixture, '[data-testid="mj-gantt-sr-table"]');
        expect(srTable).not.toBeNull();
        expect(srTable?.textContent).toContain('Build Pure Gantt');
        expect(srTable?.textContent).toContain('Critical');
        expect(srTable?.textContent).toContain('Build Pure Gantt (FS)');
        expect(srTable?.textContent).toContain('+2d slip');
    });

    it('supports full keyboard editing: reschedule (Shift+Arrow), resize (Alt+Arrow), progress (]), link mode (L), and cancel', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const rescheduled = capture(comp.AfterTaskReschedule);
        const resized = capture(comp.AfterTaskResize);
        const progressed = capture(comp.AfterProgressChange);
        const rowEl = query(fixture, '.mj-gantt-grid-row[data-task-id="t-1"]') as HTMLElement;

        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
        fixture.detectChanges();
        expect(rescheduled).toHaveLength(1);
        expect(rescheduled[0].InputMethod).toBe('keyboard');
        expect(rescheduled[0].DeltaDays).toBe(1);

        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
        fixture.detectChanges();
        expect(resized).toHaveLength(1);
        expect(resized[0].InputMethod).toBe('keyboard');
        expect(resized[0].Edge).toBe('end');

        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
        fixture.detectChanges();
        expect(progressed).toHaveLength(1);
        expect(progressed[0].NewProgressPct).toBe(55);

        // Keyboard link mode
        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="mj-gantt-link-mode-banner"]')).not.toBeNull();

        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="mj-gantt-link-mode-banner"]')).toBeNull();
    });

    it('cancels keyboard reschedule synchronously when BeforeTaskReschedule sets Cancel = true', () => {
        const { items, links } = buildFixtureData();
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: items, Links: links, ReadOnly: false },
        });
        const comp = fixture.componentInstance;
        const afterReschedule = capture(comp.AfterTaskReschedule);
        comp.BeforeTaskReschedule.subscribe((args) => {
            args.Cancel = true;
            args.CancelReason = 'Milestone freeze';
        });

        const rowEl = query(fixture, '.mj-gantt-grid-row[data-task-id="t-1"]') as HTMLElement;
        rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
        fixture.detectChanges();

        expect(afterReschedule).toHaveLength(0);
        expect(text(fixture, '[data-testid="mj-gantt-live-region"]')).toContain('Milestone freeze');
    });

    it('virtualizes large schedules cleanly so only the visible slice is mounted in DOM', () => {
        const largeItems: GanttItemData[] = Array.from({ length: 250 }, (_, idx) => ({
            ID: `task-${idx}`,
            Name: `Work Package ${idx}`,
            StartDate: new Date(2026, 5, 1 + (idx % 10)),
            EndDate: new Date(2026, 5, 4 + (idx % 10)),
        }));
        const fixture = renderComponentFixture(MjGanttChartComponent, {
            inputs: { Items: largeItems, Height: '400px' },
        });

        const mountedRows = queryAll(fixture, '.mj-gantt-grid-row');
        expect(mountedRows.length).toBeGreaterThan(0);
        expect(mountedRows.length).toBeLessThan(largeItems.length);
        expect(fixture.componentInstance.VisibleRows).toHaveLength(250);
    });
});
