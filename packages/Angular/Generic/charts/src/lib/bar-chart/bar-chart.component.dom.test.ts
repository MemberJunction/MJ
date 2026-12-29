import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJBarChartComponent } from './bar-chart.component';
import { BeforeChartPointSelectEventArgs, BeforeChartSeriesToggleEventArgs, ChartPointEvent } from '../chart.types';

describe('MJBarChartComponent (L1A pure containment over MJChartController)', () => {
    it('mounts MJChartController with vertical, horizontal, and stacked bar variants and cleans up on destroy', () => {
        const fixture = RenderComponentFixture(MJBarChartComponent, {
            inputs: {
                AriaLabel: 'Quarterly Revenue',
                Categories: ['Q1', 'Q2', 'Q3'],
                Series: [
                    { Name: 'North', Values: [100, 150, 200], Color: 'var(--brand-bars)' },
                    { Name: 'South', Values: [80, 120, 140] },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const mark = fixture.nativeElement.querySelector('.mj-chart-bar[data-series="North"]') as SVGElement;
        expect(mark.getAttribute('fill')).toBe('var(--brand-bars)');
        expect(comp.Controller).not.toBeNull();
        expect(comp.Controller!.IsMounted).toBe(true);
        expect(comp.Controller!.ChartVariant).toBe('bar');
        expect(fixture.nativeElement.querySelector('.mj-ng-l1-host [data-mj-chart="true"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('svg.mj-chart-svg')).not.toBeNull();

        comp.Orientation = 'horizontal';
        expect(comp.Controller!.ChartVariant).toBe('horizontal-bar');

        comp.Stacked = true;
        expect(comp.Controller!.ChartVariant).toBe('stacked-bar');

        const ctrl = comp.Controller!;
        fixture.destroy();
        expect(ctrl.IsDestroyed).toBe(true);
        expect(ctrl.ActiveDomListenerCount).toBe(0);
    });

    it('bridges cancelable BeforePointSelect / SegmentClick and BeforeSeriesToggle / SeriesToggle', () => {
        const fixture = RenderComponentFixture(MJBarChartComponent, {
            inputs: {
                AriaLabel: 'Sales',
                Categories: ['Q1', 'Q2'],
                Series: [
                    { Name: 'Direct', Values: [10, 20] },
                    { Name: 'Partner', Values: [15, 25] },
                ],
            },
        });
        const comp = fixture.componentInstance;
        const clicks: ChartPointEvent[] = [];
        comp.SegmentClick.subscribe((e) => clicks.push(e));

        const vetoPoint = comp.BeforePointSelect.subscribe((e: BeforeChartPointSelectEventArgs<unknown>) => {
            e.Cancel = true;
            e.CancelReason = 'readonly';
        });
        expect(comp.SelectPointAt(0)).toBe(false);
        expect(clicks).toHaveLength(0);

        vetoPoint.unsubscribe();
        expect(comp.SelectPointAt(1)).toBe(true);
        expect(clicks).toHaveLength(1);
        expect(clicks[0].Category).toBe('Q2');
        expect(clicks[0].Value).toBe(20);

        const toggled: string[] = [];
        comp.SeriesToggle.subscribe((e) => toggled.push(`${e.SeriesName}:${e.Visible}`));
        const vetoSeries = comp.BeforeSeriesToggle.subscribe((e: BeforeChartSeriesToggleEventArgs<unknown>) => {
            e.Cancel = true;
        });
        expect(comp.ToggleSeries('Partner')).toBe(false);
        expect(toggled).toEqual([]);

        vetoSeries.unsubscribe();
        expect(comp.ToggleSeries('Partner')).toBe(true);
        expect(toggled).toEqual(['Partner:false']);
        expect(comp.HiddenSeries).toContain('Partner');
    });

    it('preserves signed values and worksheet point order', () => {
        const categories = ['Mar', 'Feb', 'Jan', 'Feb'];
        const f = RenderComponentFixture(MJBarChartComponent, {
            inputs: {
                Categories: categories,
                Series: [{ Name: 'Sales', Values: [-50, 15, 22, 20] }],
                Orientation: 'horizontal',
            },
        });
        const root = f.nativeElement as HTMLElement;
        const bars = Array.from(root.querySelectorAll('.mj-chart-bar'));
        expect.soft(bars.map(b => b.getAttribute('data-category'))).toEqual(categories);
        const march = bars.find(b => b.getAttribute('data-category') === 'Mar')!;
        expect(Number(march.getAttribute('width'))).toBeGreaterThan(0);

        const zero = Number(root.querySelector('.mj-chart-zero-line')!.getAttribute('x1'));
        expect(Number(march.getAttribute('x')) + Number(march.getAttribute('width'))).toBeCloseTo(zero);
        expect(march.getAttribute('data-bar-direction')).toBe('left');
        expect(Number(bars[1].getAttribute('x'))).toBeCloseTo(zero);
        expect(new Set(bars.map(b => b.getAttribute('y'))).size).toBe(4);

        const clicks: ChartPointEvent[] = [];
        f.componentInstance.SegmentClick.subscribe(e => clicks.push(e));
        bars[3].dispatchEvent(new MouseEvent('click'));
        expect(clicks[0]).toMatchObject({ CategoryIndex: 3, Category: 'Feb', Value: 20 });
        f.componentInstance.Orientation = 'vertical';
        const vertical = root.querySelector('.mj-chart-bar')!;
        expect(Number(vertical.getAttribute('height'))).toBeGreaterThan(0);
        expect(vertical.getAttribute('data-bar-direction')).toBe('down');
        expect(vertical.getAttribute('y')).toBe(root.querySelector('.mj-chart-zero-line')!.getAttribute('y1'));
        expect(Array.from(root.querySelectorAll('.mj-chart-axis-x text'), el => el.textContent)).toEqual(categories);
    });

    it('shows real mixed-unit value labels for both orientations only when requested', () => {
        const f = RenderComponentFixture(MJBarChartComponent, {
            inputs: {
                Categories: ['Feb'],
                Series: [
                    { Name: 'Revenue', Values: [-50], ValueFormatter: (v: number) => `USD ${v}` },
                    { Name: 'TicketsClosed', Values: [42] },
                ],
                ShowDataLabels: true,
            },
        });
        const root: HTMLElement = f.nativeElement;
        const labels = () => Array.from(root.querySelectorAll('svg text.mj-chart-data-label'), el => el.textContent);
        expect(labels()).toEqual(['USD -50', '42']);
        f.componentInstance.Orientation = 'horizontal';
        expect(labels()).toEqual(['USD -50', '42']);
        f.componentInstance.ShowDataLabels = false;
        expect(labels()).toEqual([]);
        f.componentInstance.Orientation = 'vertical';
        expect(labels()).toEqual([]);
    });
});
