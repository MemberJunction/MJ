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

    it('keeps signed, duplicate observations on distinct points in both area and line modes', () => {
        const categories = ['Mar', 'Feb', 'Jan', 'Feb'];
        const f = RenderComponentFixture(MJAreaChartComponent, {
            inputs: {
                Categories: categories,
                Series: [{ Name: 'Delta', Values: [-50, 0, 22, 20] }],
                ShowDataLabels: true,
            },
        });
        const root: HTMLElement = f.nativeElement;
        const clicks: ChartPointEvent[] = [];
        f.componentInstance.PointClick.subscribe(e => clicks.push(e));
        for (const opacity of [0.5, 0]) {
            f.componentInstance.FillOpacity = opacity;
            const points = Array.from(root.querySelectorAll('.mj-chart-point'));
            expect(points.map(el => el.getAttribute('data-category'))).toEqual(categories);
            expect(new Set(points.map(el => el.getAttribute('cx'))).size).toBe(4);
            const zero = Number(root.querySelector('.mj-chart-zero-line')!.getAttribute('y1'));
            expect(Number(points[0].getAttribute('cy'))).toBeGreaterThan(zero);
            expect(Number(points[1].getAttribute('cy'))).toBeCloseTo(zero);
            expect(Number(points[2].getAttribute('cy'))).toBeLessThan(zero);
            expect(Array.from(root.querySelectorAll('svg text.mj-chart-data-label'), el => el.textContent))
                .toEqual(['-50', '0', '22', '20']);
            points[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
            expect(clicks.at(-1)).toMatchObject({ CategoryIndex: 3, Value: 20 });
            f.componentInstance.ShowDataLabels = false;
            expect(root.querySelector('.mj-chart-data-label')).toBeNull();
            f.componentInstance.ShowDataLabels = true;
        }
    });
});
