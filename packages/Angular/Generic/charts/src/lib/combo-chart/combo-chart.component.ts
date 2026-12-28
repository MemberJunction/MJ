import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { ChartSeriesEngine, type ChartViewConfigSpec, type DisplayRecord } from '@memberjunction/display-core';
import type { ChartVariant, MJChartControllerOptions } from '@memberjunction/display-core/dom';
import { ChartSeries, ChartValueFormatter, ComboChartPointEvent, DefaultValueFormatter } from '../chart.types';
import { L1_CHART_HOST_STYLES, L1_CHART_HOST_TEMPLATE, MJBaseChartComponent } from '../internal/base-chart.component';

/**
 * Pure L1A thin Angular containment shell for dual-axis combo charts (`<mj-combo-chart>`) over
 * `@memberjunction/display-core/dom` `MJChartController`.
 */
@Component({
    selector: 'mj-combo-chart',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-combo-chart' },
    standalone: true,
    template: L1_CHART_HOST_TEMPLATE,
    styles: L1_CHART_HOST_STYLES,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJComboChartComponent extends MJBaseChartComponent {
    protected readonly ChartKind = 'combo';

    private _categories: ReadonlyArray<string> = [];
    private _barSeries: ReadonlyArray<ChartSeries> = [];
    private _lineSeries: ReadonlyArray<ChartSeries> = [];
    private _stacked: boolean = false;
    private _showGridlines: boolean = true;
    private _secondaryFormatter?: ChartValueFormatter;

    @Input()
    public set Categories(value: ReadonlyArray<string>) {
        this._categories = value ?? [];
        this.SyncController();
    }
    public get Categories(): ReadonlyArray<string> {
        return this._categories;
    }

    @Input()
    public set BarSeries(value: ReadonlyArray<ChartSeries>) {
        this._barSeries = value ?? [];
        this.SyncController();
    }
    public get BarSeries(): ReadonlyArray<ChartSeries> {
        return this._barSeries;
    }

    @Input()
    public set LineSeries(value: ReadonlyArray<ChartSeries>) {
        this._lineSeries = value ?? [];
        this.SyncController();
    }
    public get LineSeries(): ReadonlyArray<ChartSeries> {
        return this._lineSeries;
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

    @Input()
    public set SecondaryValueFormatter(value: ChartValueFormatter | null | undefined) {
        this._secondaryFormatter = value ?? undefined;
        this.SyncController();
    }
    public get SecondaryValueFormatter(): ChartValueFormatter {
        return this._secondaryFormatter ?? DefaultValueFormatter;
    }

    @Output() SegmentClick = new EventEmitter<ComboChartPointEvent>();

    protected ResolveChartVariant(): ChartVariant {
        return 'combo';
    }

    protected BuildL1Records(): DisplayRecord[] {
        const records: DisplayRecord[] = [];
        const primary = this._barSeries.length > 0 ? this._barSeries : [{ Name: 'Value', Values: [] }];
        const secondary = this._lineSeries[0];
        for (let ci = 0; ci < this._categories.length; ci++) {
            const category = this._categories[ci];
            const secVal = secondary?.Values[ci];
            primary.forEach((s, sIdx) => {
                const val = s.Values[ci];
                const rec: DisplayRecord = { Category: category, Series: s.Name };
                if (typeof val === 'number' && Number.isFinite(val)) {
                    rec['Value'] = val;
                }
                if (sIdx === 0 && typeof secVal === 'number' && Number.isFinite(secVal)) {
                    rec['SecondaryValue'] = secVal;
                }
                if (rec['Value'] !== undefined || rec['SecondaryValue'] !== undefined) {
                    records.push(rec);
                }
            });
        }
        return records;
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: 'combo',
            categoryField: 'Category',
            valueField: 'Value',
            secondaryValueField: 'SecondaryValue',
            secondaryOp: 'sum',
            secondarySeriesLabel: this._lineSeries[0]?.Name ?? 'Trend',
            seriesField: 'Series',
            op: 'sum',
            stacked: this._stacked,
        };
    }

    protected override BuildControllerOptions(): MJChartControllerOptions {
        const field = this.Config?.secondaryValueField ?? this._lineSeries[0]?.Name;
        return {
            ...super.BuildControllerOptions(),
            SecondaryValueFormatter: this._secondaryFormatter ??
                ChartSeriesEngine.BuildChartValueFormatter(this.Config?.secondaryValueFormat, field, this.Schema),
        };
    }

    protected override GetPrimarySeries(): readonly ChartSeries[] {
        return this._barSeries;
    }

    protected override GetSecondarySeries(): readonly ChartSeries[] {
        return this._lineSeries;
    }

    protected ResolveSeriesNames(): string[] {
        return [...this._barSeries.map((s) => s.Name), ...this._lineSeries.map((s) => s.Name)];
    }

    protected ResolvePointIndices(category: string, seriesName: string): { SeriesIndex: number; PointIndex: number } {
        const names = this.ResolveSeriesNames();
        return {
            SeriesIndex: Math.max(0, names.indexOf(seriesName)),
            PointIndex: Math.max(0, this._categories.indexOf(category)),
        };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null {
        const cat = this._categories[index];
        const firstSeries = this._barSeries[0] ?? this._lineSeries[0];
        if (cat === undefined || !firstSeries) return null;
        return { Category: cat, SeriesName: firstSeries.Name, Value: firstSeries.Values[index] ?? null };
    }

    protected EmitDomainPoint(category: string, seriesName: string, value: number | null): void {
        const categoryIndex = Math.max(0, this._categories.indexOf(category));
        const barIdx = this._barSeries.findIndex((s) => s.Name === seriesName);
        if (barIdx >= 0) {
            this.SegmentClick.emit({
                CategoryIndex: categoryIndex,
                Category: category,
                SeriesIndex: barIdx,
                SeriesName: seriesName,
                Value: this._barSeries[barIdx].Values[categoryIndex] ?? value,
                AxisIndex: 0,
            });
            return;
        }
        const lineIdx = Math.max(0, this._lineSeries.findIndex((s) => s.Name === seriesName));
        this.SegmentClick.emit({
            CategoryIndex: categoryIndex,
            Category: category,
            SeriesIndex: lineIdx,
            SeriesName: seriesName,
            Value: this._lineSeries[lineIdx]?.Values[categoryIndex] ?? value,
            AxisIndex: 1,
        });
    }
}
