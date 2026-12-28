import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJComboChartComponent } from './combo-chart.component';
import { ComboChartPointEvent } from '../chart.types';

describe('MJComboChartComponent (L1A pure containment over MJChartController)', () => {
    it('mounts MJChartController in combo variant and emits dual-axis SegmentClick events', () => {
        const fixture = RenderComponentFixture(MJComboChartComponent, {
            inputs: {
                AriaLabel: 'Revenue vs Margin',
                Categories: ['Q1', 'Q2', 'Q3'],
                BarSeries: [{ Name: 'Revenue', Values: [100, 140, 180] }],
                LineSeries: [{ Name: 'Margin %', Values: [22, 25, 28] }],
            },
        });
        const comp = fixture.componentInstance;
        expect(comp.Controller!.ChartVariant).toBe('combo');
        expect(fixture.nativeElement.querySelector('[data-chart-variant="combo"]')).not.toBeNull();

        const events: ComboChartPointEvent[] = [];
        comp.SegmentClick.subscribe((e) => events.push(e));
        expect(comp.SelectPointAt(1)).toBe(true);
        expect(events).toHaveLength(1);
        expect(events[0].Category).toBe('Q2');
        expect(events[0].AxisIndex).toBe(0);
    });

    it('forwards formatter, token and embedded chart inputs at mount and on later changes', () => {
        const fixture = RenderComponentFixture(MJComboChartComponent, {
            inputs: {
                Categories: ['Q1', 'Q2', 'Q3'],
                BarSeries: [{ Name: 'TotalGross', Values: [100, 140, 180], Color: 'var(--brand-bars)' }],
                LineSeries: [{ Name: 'Orders', Values: [22, 25, 28], Color: 'var(--brand-line)' }],
                ValueFormatter: (value: number) => `USD ${value}`,
                SecondaryValueFormatter: (value: number) => `${value} orders`,
                LegendPosition: 'top',
                HideSummaryVisually: true,
                ShowPeakCallouts: false,
                ReferenceLine: { value: 125, label: 'Budget' },
            },
        });
        const comp = fixture.componentInstance;
        const host: HTMLElement = fixture.nativeElement;
        expect(comp.Controller?.Config).toMatchObject({
            legendPosition: 'top', showPeakCallouts: false, referenceLine: { value: 125, label: 'Budget' },
        });
        expect(host.querySelector('[data-mj-summary].mj-a11y-sr-only')).not.toBeNull();
        expect(host.querySelector('.mj-chart-bar[data-series="TotalGross"]')?.getAttribute('fill')).toBe('var(--brand-bars)');
        expect(host.querySelector('.mj-chart-combo-line')?.getAttribute('stroke')).toBe('var(--brand-line)');
        expect(host.querySelector('.mj-chart-bar')?.getAttribute('aria-label')).toContain('USD 100');
        expect(host.querySelector('.mj-chart-combo-dot')?.getAttribute('aria-label')).toContain('22 orders');

        comp.ValueFormatter = (value) => `EUR ${value}`;
        comp.SecondaryValueFormatter = (value) => `${value} items`;
        comp.LegendPosition = 'hidden';
        comp.HideSummaryVisually = false;
        comp.ReferenceLine = undefined;
        expect(host.querySelector('.mj-chart-bar')?.getAttribute('aria-label')).toContain('EUR 100');
        expect(host.querySelector('.mj-chart-combo-dot')?.getAttribute('aria-label')).toContain('22 items');
        expect(host.querySelector('[data-mj-summary].mj-a11y-sr-only')).toBeNull();
        expect(comp.Controller?.Config.legendPosition).toBe('hidden');
        expect(comp.Controller?.Config.referenceLine).toBeUndefined();

        comp.LineSeries = [{ Name: 'AvgTicket', Values: [368, 240, 232] }];
        comp.ValueFormatter = undefined;
        comp.SecondaryValueFormatter = undefined;
        expect(host.querySelector('.mj-chart-bar')?.getAttribute('aria-label')).toContain('$100');
        expect(host.querySelector('.mj-chart-combo-dot')?.getAttribute('aria-label')).toContain('$368');
    });

    it('renders repeated labels and signed observations separately on both axes', () => {
        const categories = ['Mar', 'Feb', 'Jan', 'Feb'];
        const f = RenderComponentFixture(MJComboChartComponent, {
            inputs: {
                Categories: categories,
                BarSeries: [{ Name: 'Delta', Values: [-50, 0, 22, 20] }],
                LineSeries: [{ Name: 'Change', Values: [-8, 0, 1, 4] }],
            },
        });
        const root: HTMLElement = f.nativeElement;
        const bars = Array.from(root.querySelectorAll('.mj-chart-bar'));
        const dots = Array.from(root.querySelectorAll('.mj-chart-combo-dot'));
        expect(bars.map(el => el.getAttribute('data-category'))).toEqual(categories);
        expect(dots.map(el => el.getAttribute('data-category'))).toEqual(categories);
        expect(Number(bars[0].getAttribute('height'))).toBeGreaterThan(0);
        expect(Number(dots[0].getAttribute('cy'))).toBeGreaterThan(Number(dots[1].getAttribute('cy')));
        const clicks: ComboChartPointEvent[] = [];
        f.componentInstance.SegmentClick.subscribe(e => clicks.push(e));
        dots[3].dispatchEvent(new MouseEvent('click'));
        expect(clicks[0]).toMatchObject({ CategoryIndex: 3, AxisIndex: 1, Value: 4 });
    });
});
