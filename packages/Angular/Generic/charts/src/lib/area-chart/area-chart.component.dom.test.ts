import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJAreaChartComponent } from './area-chart.component';
import { ChartPointEvent } from '../chart.types';

describe('MJAreaChartComponent (L1A pure containment over MJChartController)', () => {
    it('mounts MJChartController in area mode and switches to line mode when FillOpacity is 0', () => {
        const fixture = RenderComponentFixture(MJAreaChartComponent, {
            inputs: {
                AriaLabel: 'Monthly Traffic',
                Categories: ['Jan', 'Feb', 'Mar'],
                Series: [{ Name: 'Visits', Values: [120, 180, 240], Color: 'var(--brand-bars)' }],
            },
        });
        const comp = fixture.componentInstance;
        const mark = fixture.nativeElement.querySelector('.mj-chart-line[data-series="Visits"]') as SVGElement;
        expect(mark.getAttribute('stroke')).toBe('var(--brand-bars)');
        expect(comp.Controller!.ChartVariant).toBe('area');
        expect(fixture.nativeElement.querySelector('[data-chart-variant="area"]')).not.toBeNull();

        comp.FillOpacity = 0;
        expect(comp.Controller!.ChartVariant).toBe('line');
        expect(fixture.nativeElement.querySelector('[data-chart-variant="line"]')).not.toBeNull();

        const points: ChartPointEvent[] = [];
        comp.PointClick.subscribe((e) => points.push(e));
        expect(comp.SelectPointAt(2)).toBe(true);
        expect(points).toHaveLength(1);
        expect(points[0].Category).toBe('Mar');
        expect(points[0].Value).toBe(240);
    });
});
