import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { ChartViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import type { ChartVariant } from '@memberjunction/display-core/dom';
import {
    ChartValueFormatter,
    DefaultValueFormatter,
    ScatterChartPoint,
    ScatterChartPointEvent,
    ScatterChartTrendline,
} from '../chart.types';
import { L1_CHART_HOST_STYLES, L1_CHART_HOST_TEMPLATE, MJBaseChartComponent } from '../internal/base-chart.component';

/**
 * Pure L1A thin Angular containment shell for cartesian scatter plots (`<mj-scatter-chart>`)
 * over `@memberjunction/display-core/dom` `MJChartController`.
 */
@Component({
    selector: 'mj-scatter-chart',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-scatter-chart' },
    standalone: true,
    template: L1_CHART_HOST_TEMPLATE,
    styles: L1_CHART_HOST_STYLES,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJScatterChartComponent extends MJBaseChartComponent {
    protected readonly ChartKind = 'scatter';

    private _points: ReadonlyArray<ScatterChartPoint> = [];
    private _trendline: ScatterChartTrendline | null = null;
    private _showTrendline: boolean = false;
    private _showGridlines: boolean = true;
    private _xAxisLabel: string = '';
    private _yAxisLabel: string = '';
    private _xFormatter: ChartValueFormatter = DefaultValueFormatter;
    private _yFormatter: ChartValueFormatter = DefaultValueFormatter;

    @Input()
    public set Points(value: ReadonlyArray<ScatterChartPoint>) {
        this._points = value ?? [];
        this.SyncController();
    }
    public get Points(): ReadonlyArray<ScatterChartPoint> {
        return this._points;
    }

    @Input()
    public set Trendline(value: ScatterChartTrendline | null | undefined) {
        this._trendline = value ?? null;
    }
    public get Trendline(): ScatterChartTrendline | null {
        return this._trendline;
    }

    @Input()
    public set ShowTrendline(value: boolean | null | undefined) {
        this._showTrendline = Boolean(value);
        this.SyncController();
    }
    public get ShowTrendline(): boolean {
        return this._showTrendline;
    }

    @Input()
    public set ShowGridlines(value: boolean | null | undefined) {
        this._showGridlines = value ?? true;
    }
    public get ShowGridlines(): boolean {
        return this._showGridlines;
    }

    @Input()
    public set XAxisLabel(value: string | null | undefined) {
        this._xAxisLabel = value ?? '';
    }
    public get XAxisLabel(): string {
        return this._xAxisLabel;
    }

    @Input()
    public set YAxisLabel(value: string | null | undefined) {
        this._yAxisLabel = value ?? '';
    }
    public get YAxisLabel(): string {
        return this._yAxisLabel;
    }

    @Input()
    public set XValueFormatter(value: ChartValueFormatter | null | undefined) {
        this._xFormatter = value ?? DefaultValueFormatter;
    }
    public get XValueFormatter(): ChartValueFormatter {
        return this._xFormatter;
    }

    @Input()
    public set YValueFormatter(value: ChartValueFormatter | null | undefined) {
        this._yFormatter = value ?? DefaultValueFormatter;
    }
    public get YValueFormatter(): ChartValueFormatter {
        return this._yFormatter;
    }

    @Output() PointClick = new EventEmitter<ScatterChartPointEvent>();
    @Output() PointDoubleClick = new EventEmitter<ScatterChartPointEvent>();

    protected ResolveChartVariant(): ChartVariant {
        return 'scatter';
    }

    protected BuildL1Records(): DisplayRecord[] {
        const records: DisplayRecord[] = [];
        for (const pt of this._points) {
            if (Number.isFinite(pt.X) && Number.isFinite(pt.Y)) {
                records.push({
                    X: pt.X,
                    Y: pt.Y,
                    Series: pt.Series,
                    Label: pt.Label ?? pt.Series,
                });
            }
        }
        return records;
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: 'scatter',
            categoryField: 'X',
            valueField: 'Y',
            seriesField: 'Series',
            showTrendline: this._showTrendline,
        };
    }

    protected ResolveSeriesNames(): string[] {
        return Array.from(new Set(this._points.map((p) => p.Series)));
    }

    protected ResolvePointIndices(category: string, seriesName: string): { SeriesIndex: number; PointIndex: number } {
        const seriesNames = this.ResolveSeriesNames();
        const xNum = Number(category);
        const pointIdx = this._points.findIndex((p) => p.Series === seriesName && p.X === xNum);
        return {
            SeriesIndex: Math.max(0, seriesNames.indexOf(seriesName)),
            PointIndex: Math.max(0, pointIdx),
        };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null {
        const pt = this._points[index];
        if (!pt) return null;
        return { Category: String(pt.X), SeriesName: pt.Series, Value: pt.Y };
    }

    protected EmitDomainPoint(category: string, seriesName: string, value: number | null): void {
        const xNum = Number(category);
        let idx = this._points.findIndex(
            (p) => p.Series === seriesName && p.X === xNum && (value === null || p.Y === value),
        );
        if (idx < 0) {
            idx = this._points.findIndex((p) => p.Series === seriesName);
        }
        const pt = this._points[idx];
        if (!pt) return;
        this.PointClick.emit({ PointIndex: idx, Point: pt });
    }
}
