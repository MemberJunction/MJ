import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { ComponentFixture } from '@angular/core/testing';
import { LogError } from '@memberjunction/core';
import { ClearOverlayContainers, ExpectNoAxeViolations, OverlayQuery } from '@memberjunction/ng-test-utils';
import { ChartSeries, ChartSeriesToggleEvent, ComboChartPointEvent } from '../chart.types';
import { ChartSvg, RenderChart, Settle } from '../internal/testing/chart-test-utils';
import { MJComboChartComponent } from './combo-chart.component';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: vi.fn() };
});

const barSeries: ChartSeries[] = [
    { Name: 'Enterprise', Values: [150, 170, 210] },
    { Name: 'Specialty', Values: [80, 95, 110] },
];
const lineSeries: ChartSeries[] = [
    { Name: 'Avg Order Value', Values: [4200, 4800, 5600] },
];
const defaults = {
    Categories: ['Jan', 'Feb', 'Mar'],
    BarSeries: barSeries,
    LineSeries: lineSeries,
    Stacked: true,
    AriaLabel: 'Monthly Revenue and AOV',
};

const render = (inputs: Record<string, unknown> = {}): Promise<ComponentFixture<MJComboChartComponent>> =>
    RenderChart(MJComboChartComponent, defaults, inputs);

beforeEach(() => vi.mocked(LogError).mockClear());
afterEach(() => ClearOverlayContainers());

describe('MJComboChartComponent (DOM)', () => {
    it('renders stacked bar segments, overlay line path, line dots, and dual Y-axes', async () => {
        const f = await render();
        expect(f.nativeElement.querySelectorAll('path.mj-chart-mark')).toHaveLength(6);
        expect(f.nativeElement.querySelectorAll('path.mj-chart-combo-line')).toHaveLength(1);
        expect(f.nativeElement.querySelectorAll('circle.mj-chart-combo-dot')).toHaveLength(3);
        const geom = f.componentInstance.Controller.View.Geometry!;
        expect(geom.PrimaryValueAxis.length).toBeGreaterThan(0);
        expect(geom.SecondaryValueAxis.length).toBeGreaterThan(0);
    });

    it('renders data labels when ShowDataLabels is true', async () => {
        const f = await render({ ShowDataLabels: true });
        const labels = Array.from(f.nativeElement.querySelectorAll('text.mj-chart-data-label')).map((el) =>
            (el as SVGTextElement).textContent?.trim()
        );
        expect(labels).toEqual(['230', '265', '320']);
    });

    it('opens dual-series tooltip on hover and emits SegmentClick on click', async () => {
        const f = await render();
        const clicks: ComboChartPointEvent[] = [];
        f.componentInstance.SegmentClick.subscribe((e) => clicks.push(e));

        const seg = f.componentInstance.Controller.View.Geometry!.BarSegments[0];
        const cx = seg.X + seg.Width / 2;
        const cy = seg.Y + seg.Height / 2;
        ChartSvg(f).dispatchEvent(new MouseEvent('pointermove', { clientX: cx, clientY: cy, bubbles: true }));
        await Settle(f);

        const tip = OverlayQuery('.mj-chart-tooltip');
        expect(tip?.textContent).toContain('Jan');
        expect(tip?.textContent).toContain('Enterprise');
        expect(tip?.textContent).toContain('Avg Order Value');

        ChartSvg(f).dispatchEvent(new MouseEvent('click', { clientX: cx, clientY: cy, bubbles: true }));
        expect(clicks).toHaveLength(1);
        expect(clicks[0].Category).toBe('Jan');
        expect(clicks[0].AxisIndex).toBe(0);
    });

    it('supports interactive legend clicks and hides muted series', async () => {
        const f = await render({ InteractiveLegend: true, HiddenSeries: ['Specialty'] });
        const toggles: ChartSeriesToggleEvent[] = [];
        f.componentInstance.SeriesToggle.subscribe((e) => toggles.push(e));

        // Only Enterprise bars (3) remain rendered while Specialty is hidden
        expect(f.nativeElement.querySelectorAll('path.mj-chart-mark')).toHaveLength(3);
        const legendBtns = Array.from(f.nativeElement.querySelectorAll('button.mj-chart-legend-btn')) as HTMLButtonElement[];
        expect(legendBtns).toHaveLength(3);
        expect(legendBtns[1].classList.contains('mj-chart-legend-btn-muted')).toBe(true);

        legendBtns[1].click();
        expect(toggles).toEqual([{ SeriesName: 'Specialty', SeriesIndex: 1, Visible: true }]);
    });

    it('has no axe violations', async () => {
        const f = await render({ InteractiveLegend: true });
        await ExpectNoAxeViolations(f);
    });
});
