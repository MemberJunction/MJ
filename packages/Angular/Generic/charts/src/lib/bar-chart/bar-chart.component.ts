import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { ChartViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import type { ChartVariant } from '@memberjunction/display-core/dom';
import { BarOrientation, ChartPointEvent, ChartSeries } from '../chart.types';
import { L1_CHART_HOST_STYLES, L1_CHART_HOST_TEMPLATE, MJBaseChartComponent } from '../internal/base-chart.component';

/**
 * Pure L1A thin Angular containment shell for bar charts (`<mj-bar-chart>`) over
 * `@memberjunction/display-core/dom` `MJChartController`.
 */
@Component({
    selector: 'mj-bar-chart',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-bar-chart' },
    standalone: true,
    template: L1_CHART_HOST_TEMPLATE,
    styles: L1_CHART_HOST_STYLES,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJBarChartComponent extends MJBaseChartComponent {
    protected readonly ChartKind = 'bar';

    private _categories: ReadonlyArray<string> = [];
    private _series: ReadonlyArray<ChartSeries> = [];
    private _orientation: BarOrientation = 'vertical';
    private _stacked: boolean = false;
    private _showGridlines: boolean = true;

    @Input()
    public set Categories(value: ReadonlyArray<string>) {
        this._categories = value ?? [];
        this.SyncController();
    }
    public get Categories(): ReadonlyArray<string> {
        return this._categories;
    }

    @Input()
    public set Series(value: ReadonlyArray<ChartSeries>) {
        this._series = value ?? [];
        this.SyncController();
    }
    public get Series(): ReadonlyArray<ChartSeries> {
        return this._series;
    }

    @Input()
    public set Orientation(value: BarOrientation | null | undefined) {
        this._orientation = value ?? 'vertical';
        this.SyncController();
    }
    public get Orientation(): BarOrientation {
        return this._orientation;
    }

    @Input()
    public set Stacked(value: boolean | null | undefined) {
        this._stacked = Boolean(value);
        this.SyncController();
    }
    public get Stacked(): boolean {
        return this._stacked;
    }

    @Input()
    public set ShowGridlines(value: boolean | null | undefined) {
        this._showGridlines = value ?? true;
    }
    public get ShowGridlines(): boolean {
        return this._showGridlines;
    }

    @Output() SegmentClick = new EventEmitter<ChartPointEvent>();

    protected ResolveChartVariant(): ChartVariant {
        if (this._stacked) return 'stacked-bar';
        if (this._orientation === 'horizontal') return 'horizontal-bar';
        return 'bar';
    }

    protected BuildL1Records(): DisplayRecord[] {
        const records: DisplayRecord[] = [];
        for (let ci = 0; ci < this._categories.length; ci++) {
            const category = this._categories[ci];
            for (const s of this._series) {
                const val = s.Values[ci];
                if (typeof val === 'number' && Number.isFinite(val)) {
                    records.push({ Category: category, Series: s.Name, Value: val });
                }
            }
        }
        return records;
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: 'bar',
            categoryField: 'Category',
            valueField: 'Value',
            seriesField: 'Series',
            op: 'sum',
            stacked: this._stacked,
            orientation: this._orientation,
        };
    }

    protected override GetPrimarySeries(): readonly ChartSeries[] {
        return this._series;
    }

    protected ResolveSeriesNames(): string[] {
        return this._series.map((s) => s.Name);
    }

    protected ResolvePointIndices(category: string, seriesName: string): { SeriesIndex: number; PointIndex: number } {
        return {
            SeriesIndex: Math.max(0, this._series.findIndex((s) => s.Name === seriesName)),
            PointIndex: Math.max(0, this._categories.indexOf(category)),
        };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null {
        const cat = this._categories[index];
        const firstSeries = this._series[0];
        if (cat === undefined || !firstSeries) return null;
        return { Category: cat, SeriesName: firstSeries.Name, Value: firstSeries.Values[index] ?? null };
    }

    protected EmitDomainPoint(category: string, seriesName: string, value: number | null): void {
        const categoryIndex = Math.max(0, this._categories.indexOf(category));
        const seriesIndex = Math.max(0, this._series.findIndex((s) => s.Name === seriesName));
        const raw = this._series[seriesIndex]?.Values[categoryIndex] ?? value;
        this.SegmentClick.emit({
            CategoryIndex: categoryIndex,
            Category: category,
            SeriesIndex: seriesIndex,
            SeriesName: seriesName,
            Value: raw,
            Percent: null,
        });
    }
}
