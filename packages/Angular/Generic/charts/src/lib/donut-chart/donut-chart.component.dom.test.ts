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

    it('honors explicit percent label and data label settings on the SVG', () => {
        const f = RenderComponentFixture(MJDonutChartComponent, {
            inputs: {
                Slices: [{ Label: 'A', Value: 1 }, { Label: 'B', Value: 3 }],
                ShowDataLabels: false,
            },
        });
        const root: HTMLElement = f.nativeElement;
        const labels = () => Array.from(root.querySelectorAll('svg text.mj-chart-percent-label'), el => el.textContent);
        expect(labels()).toEqual([]);
        f.componentInstance.ShowDataLabels = true;
        expect(labels()).toEqual(['25%', '75%']);
        f.componentInstance.ShowPercentLabels = false;
        expect(labels()).toEqual([]);
        f.componentInstance.ShowPercentLabels = true;
        expect(labels()).toEqual(['25%', '75%']);
    });

    it('retains the original index of a repeated slice even after skipping invalid amounts', () => {
        const f = RenderComponentFixture(MJDonutChartComponent, {
            inputs: { Slices: [
                { Label: 'Mar', Value: 2 }, { Label: 'Feb', Value: 1 },
                { Label: 'Jan', Value: -20 }, { Label: 'Feb', Value: 3 },
            ] },
        });
        const root: HTMLElement = f.nativeElement;
        const slices = root.querySelectorAll('.mj-chart-slice');
        expect(Array.from(slices, el => el.getAttribute('data-category'))).toEqual(['Mar', 'Feb', 'Feb']);
        const clicks: ChartSliceEvent[] = [];
        f.componentInstance.SliceClick.subscribe(e => clicks.push(e));
        slices[2].dispatchEvent(new MouseEvent('click'));
        f.componentInstance.SelectPointAt(3);
        expect(clicks).toHaveLength(2);
        for (const click of clicks) expect(click).toMatchObject({ Label: 'Feb', Value: 3, SliceIndex: 3, Percent: 50 });
    });
});
