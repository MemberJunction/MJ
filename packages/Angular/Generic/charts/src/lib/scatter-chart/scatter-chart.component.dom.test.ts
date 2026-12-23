import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJScatterChartComponent } from './scatter-chart.component';
import { ScatterChartPointEvent } from '../chart.types';

describe('MJScatterChartComponent (L1A pure containment over MJChartController)', () => {
    it('mounts MJChartController in scatter variant with trendline and emits PointClick', () => {
        const fixture = RenderComponentFixture(MJScatterChartComponent, {
            inputs: {
                AriaLabel: 'Spend vs Conversion',
                Points: [
                    { X: 10, Y: 25, Series: 'Campaign A', Label: 'A1' },
                    { X: 20, Y: 48, Series: 'Campaign A', Label: 'A2' },
                    { X: 30, Y: 72, Series: 'Campaign B', Label: 'B1' },
                ],
                ShowTrendline: true,
            },
        });
        const comp = fixture.componentInstance;
        expect(comp.Controller!.ChartVariant).toBe('scatter');
        expect(fixture.nativeElement.querySelector('[data-chart-variant="scatter"]')).not.toBeNull();

        const clicks: ScatterChartPointEvent[] = [];
        comp.PointClick.subscribe((e) => clicks.push(e));
        expect(comp.SelectPointAt(1)).toBe(true);
        expect(clicks).toHaveLength(1);
        expect(clicks[0].PointIndex).toBe(1);
        expect(clicks[0].Point.X).toBe(20);
        expect(clicks[0].Point.Y).toBe(48);
    });
});
