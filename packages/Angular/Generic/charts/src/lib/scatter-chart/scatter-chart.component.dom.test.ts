import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { ComponentFixture } from '@angular/core/testing';
import { LogError } from '@memberjunction/core';
import { ClearOverlayContainers, ExpectNoAxeViolations, OverlayQuery } from '@memberjunction/ng-test-utils';
import { ScatterChartPoint, ScatterChartPointEvent, ScatterChartTrendline } from '../chart.types';
import { ChartSvg, RenderChart, Settle } from '../internal/testing/chart-test-utils';
import { MJScatterChartComponent } from './scatter-chart.component';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: vi.fn() };
});

const points: ScatterChartPoint[] = [
    { X: 10, Y: 25, Series: 'Enterprise', Label: 'Deal A' },
    { X: 20, Y: 32, Series: 'Enterprise', Label: 'Deal B' },
    { X: 30, Y: 44, Series: 'Specialty', Label: 'Deal C' },
];
const trendline: ScatterChartTrendline = {
    Slope: 0.95,
    Intercept: 14.67,
    R2: 0.98,
    StartX: 10,
    StartY: 24.17,
    EndX: 30,
    EndY: 43.17,
};
const defaults = {
    Points: points,
    Trendline: trendline,
    ShowTrendline: true,
    XAxisLabel: 'Order Value',
    YAxisLabel: 'Margin %',
    AriaLabel: 'Order Value vs Margin',
};

const render = (inputs: Record<string, unknown> = {}): Promise<ComponentFixture<MJScatterChartComponent>> =>
    RenderChart(MJScatterChartComponent, defaults, inputs);

beforeEach(() => vi.mocked(LogError).mockClear());
afterEach(() => ClearOverlayContainers());

describe('MJScatterChartComponent (DOM)', () => {
    it('renders cartesian axes, dashed gridlines, series dots, and OLS trendline with R² badge', async () => {
        const f = await render();
        expect(f.nativeElement.querySelectorAll('circle.mj-chart-scatter-dot')).toHaveLength(3);
        expect(f.nativeElement.querySelectorAll('line.mj-chart-grid-dashed').length).toBeGreaterThan(2);
        expect(f.nativeElement.querySelector('[data-testid="scatter-trendline"]')).not.toBeNull();
        expect(f.nativeElement.querySelector('[data-testid="scatter-r2-badge"]')?.textContent).toContain('R² = 0.98');
    });

    it('hides trendline when ShowTrendline is false', async () => {
        const f = await render({ ShowTrendline: false });
        expect(f.nativeElement.querySelector('[data-testid="scatter-trendline"]')).toBeNull();
    });

    it('shows interactive hover tooltip and emits PointClick on dot click', async () => {
        const f = await render();
        const clicks: ScatterChartPointEvent[] = [];
        f.componentInstance.PointClick.subscribe((e) => clicks.push(e));

        const dot = f.componentInstance.Controller.View.Geometry!.Dots[1];
        ChartSvg(f).dispatchEvent(new MouseEvent('pointermove', { clientX: dot.X, clientY: dot.Y, bubbles: true }));
        await Settle(f);

        const tip = OverlayQuery('.mj-chart-tooltip');
        expect(tip?.textContent).toContain('Deal B');
        expect(tip?.textContent).toContain('Order Value');

        ChartSvg(f).dispatchEvent(new MouseEvent('click', { clientX: dot.X, clientY: dot.Y, bubbles: true }));
        expect(clicks).toHaveLength(1);
        expect(clicks[0].Point.Label).toBe('Deal B');
    });

    it('filters hidden series and has no axe violations', async () => {
        const f = await render({ InteractiveLegend: true, HiddenSeries: ['Specialty'] });
        expect(f.nativeElement.querySelectorAll('circle.mj-chart-scatter-dot')).toHaveLength(2);
        await ExpectNoAxeViolations(f);
    });
});
