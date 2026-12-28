import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJDonutChartComponent } from './donut-chart.component';
import { ChartSliceEvent } from '../chart.types';

describe('MJDonutChartComponent (L1A pure containment over MJChartController)', () => {
    it('mounts MJChartController in donut mode and switches to pie mode when InnerRadiusRatio is 0', () => {
        const fixture = RenderComponentFixture(MJDonutChartComponent, {
            inputs: {
                AriaLabel: 'Market Share',
                Slices: [
                    { Label: 'Enterprise', Value: 60 },
                    { Label: 'SMB', Value: 40, Color: 'var(--brand-bars)' },
                ],
                InnerRadiusRatio: 0.65,
            },
        });
        const comp = fixture.componentInstance;
        const mark = fixture.nativeElement.querySelector('.mj-chart-slice[data-category="SMB"]') as SVGElement;
        expect(mark.getAttribute('fill')).toBe('var(--brand-bars)');
        expect(comp.Controller!.ChartVariant).toBe('donut');

        const slices: ChartSliceEvent[] = [];
        comp.SliceClick.subscribe((e) => slices.push(e));
        expect(comp.SelectPointAt(0)).toBe(true);
        expect(slices).toHaveLength(1);
        expect(slices[0].Label).toBe('Enterprise');
        expect(slices[0].Percent).toBeCloseTo(60);

        comp.InnerRadiusRatio = 0;
        expect(comp.Controller!.ChartVariant).toBe('pie');
    });
});
