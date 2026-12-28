import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { ChartViewConfigSpec } from '@memberjunction/display-core';
import type { ChartVariant } from '@memberjunction/display-core/dom';
import { AreaCurve, AreaStackMode, ChartPointEvent, ChartSeries } from '../chart.types';
import { L1_CHART_HOST_STYLES, L1_CHART_HOST_TEMPLATE, MJBaseChartComponent } from '../internal/base-chart.component';

const DEFAULT_FILL_OPACITY = 0.28; // Standard area chart translucent fill opacity
const LINE_MODE_OPACITY_THRESHOLD = 0.05; // FillOpacity <= threshold selects crisp L1 line variant

/**
 * Pure L1A thin Angular containment shell for area & line charts (`<mj-area-chart>`) over
 * `@memberjunction/display-core/dom` `MJChartController`.
 */
@Component({
    selector: 'mj-area-chart',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-area-chart' },
    standalone: true,
    template: L1_CHART_HOST_TEMPLATE,
    styles: L1_CHART_HOST_STYLES,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJAreaChartComponent extends MJBaseChartComponent {
    protected readonly ChartKind = 'area';

    private _categories: ReadonlyArray<string> = [];
    private _series: ReadonlyArray<ChartSeries> = [];
    private _stackMode: AreaStackMode = 'none';
    private _curve: AreaCurve = 'smooth';
    private _fillOpacity: number = DEFAULT_FILL_OPACITY;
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
    public set StackMode(value: AreaStackMode | null | undefined) {
        this._stackMode = value ?? 'none';
        this.SyncController();
    }
    public get StackMode(): AreaStackMode {
        return this._stackMode;
    }

    @Input()
    public set Curve(value: AreaCurve | null | undefined) {
        this._curve = value ?? 'smooth';
        this.SyncController();
    }
    public get Curve(): AreaCurve {
        return this._curve;
    }

    @Input()
    public set FillOpacity(value: number | null | undefined) {
        this._fillOpacity = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : DEFAULT_FILL_OPACITY;
        this.SyncController();
    }
    public get FillOpacity(): number {
        return this._fillOpacity;
    }

    @Input()
    public set ShowGridlines(value: boolean | null | undefined) {
        this._showGridlines = value ?? true;
    }
    public get ShowGridlines(): boolean {
        return this._showGridlines;
    }

    @Output() PointClick = new EventEmitter<ChartPointEvent>();

    protected ResolveChartVariant(): ChartVariant {
        return this._fillOpacity <= LINE_MODE_OPACITY_THRESHOLD ? 'line' : 'area';
    }

    protected BuildL1Data() {
        return this.BuildOrderedData(this._categories, this._series);
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: this.ResolveChartVariant() === 'line' ? 'line' : 'area',
            categoryField: 'Category',
            valueField: 'Value',
            stacked: this._stackMode !== 'none',
        };
    }

    protected override GetPrimarySeries(): readonly ChartSeries[] {
        return this._series;
    }

    protected ResolveSeriesNames(): string[] {
        return this._series.map((s) => s.Name);
    }

    protected ResolvePointIndices(category: string, seriesName: string, categoryIndex?: number): { SeriesIndex: number; PointIndex: number } {
        return {
            SeriesIndex: Math.max(0, this._series.findIndex((s) => s.Name === seriesName)),
            PointIndex: categoryIndex ?? Math.max(0, this._categories.indexOf(category)),
        };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null {
        const cat = this._categories[index];
        const firstSeries = this._series[0];
        if (cat === undefined || !firstSeries) return null;
        return { Category: cat, SeriesName: firstSeries.Name, Value: firstSeries.Values[index] ?? null };
    }

    protected EmitDomainPoint(category: string, seriesName: string, value: number | null, categoryIndex: number): void {
        const seriesIndex = Math.max(0, this._series.findIndex((s) => s.Name === seriesName));
        const raw = this._series[seriesIndex]?.Values[categoryIndex] ?? value;
        let percent: number | null = null;
        if (this._stackMode === 'percent' && raw !== null) {
            const total = this._series.reduce((sum, s) => sum + Math.max(0, s.Values[categoryIndex] ?? 0), 0);
            percent = total > 0 ? (raw / total) * 100 : 0;
        }
        this.PointClick.emit({
            CategoryIndex: categoryIndex,
            Category: category,
            SeriesIndex: seriesIndex,
            SeriesName: seriesName,
            Value: raw,
            Percent: percent,
        });
    }
}
