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
});
