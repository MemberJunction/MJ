import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { ChartViewConfigSpec } from '@memberjunction/display-core';
import type { ChartVariant } from '@memberjunction/display-core/dom';
import { ChartSliceEvent, DonutSlice } from '../chart.types';
import { L1_CHART_HOST_STYLES, L1_CHART_HOST_TEMPLATE, MJBaseChartComponent } from '../internal/base-chart.component';

const DEFAULT_INNER_RADIUS_RATIO = 0.62; // Default donut cutout ratio (0 renders a solid pie)

/**
 * Pure L1A thin Angular containment shell for donut & pie charts (`<mj-donut-chart>`) over
 * `@memberjunction/display-core/dom` `MJChartController`.
 */
@Component({
    selector: 'mj-donut-chart',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-donut-chart' },
    standalone: true,
    template: L1_CHART_HOST_TEMPLATE,
    styles: L1_CHART_HOST_STYLES,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJDonutChartComponent extends MJBaseChartComponent {
    protected readonly ChartKind = 'donut';

    private _slices: ReadonlyArray<DonutSlice> = [];
    private visibleIndices: number[] = [];
    private _innerRadiusRatio: number = DEFAULT_INNER_RADIUS_RATIO;
    private _showPercentLabels?: boolean;

    @Input()
    public set Slices(value: ReadonlyArray<DonutSlice>) {
        this._slices = value ?? [];
        this.visibleIndices = this._slices.flatMap((slice, i) =>
            slice.Value != null && Number.isFinite(slice.Value) && slice.Value > 0 ? [i] : []);
        this.SyncController();
    }
    public get Slices(): ReadonlyArray<DonutSlice> {
        return this._slices;
    }

    @Input()
    public set InnerRadiusRatio(value: number | null | undefined) {
        this._innerRadiusRatio =
            typeof value === 'number' && Number.isFinite(value)
                ? Math.max(0, Math.min(0.9, value))
                : DEFAULT_INNER_RADIUS_RATIO;
        this.SyncController();
    }
    public get InnerRadiusRatio(): number {
        return this._innerRadiusRatio;
    }

    @Input()
    public set ShowPercentLabels(value: boolean | null | undefined) {
        this._showPercentLabels = value ?? undefined;
        this.SyncController();
    }
    public get ShowPercentLabels(): boolean {
        return this._showPercentLabels ?? this.ShowDataLabels;
    }

    @Input() CenterLabel?: string;
    @Input() CenterTitle?: string;
    @Input() CenterValue?: string;

    @Output() SliceClick = new EventEmitter<ChartSliceEvent>();

    protected ResolveChartVariant(): ChartVariant {
        return this._innerRadiusRatio === 0 ? 'pie' : 'donut';
    }

    protected BuildL1Data() {
        const records = this.visibleIndices.map(i => ({
            Category: this._slices[i].Label, Value: this._slices[i].Value,
        }));
        return { Records: records, OrderedSeries: [{ Name: 'Value', Field: 'Value' }] };
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: this._innerRadiusRatio === 0 ? 'pie' : 'donut',
            categoryField: 'Category',
            valueField: 'Value',
            showDataLabels: this.ShowPercentLabels,
        };
    }

    protected override GetPrimarySeries(): readonly DonutSlice[] {
        return this._slices;
    }

    protected ResolveSeriesNames(): string[] {
        return this._slices.map((s) => s.Label);
    }

    protected ResolvePointIndices(category: string, _seriesName: string, categoryIndex?: number): { SeriesIndex: number; PointIndex: number } {
        const idx = categoryIndex == null ? this._slices.findIndex((s) => s.Label === category)
            : this.visibleIndices[categoryIndex];
        return { SeriesIndex: 0, PointIndex: Math.max(0, idx ?? 0) };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null; Ordinal: number } | null {
        const slice = this._slices[index];
        const ordinal = this.visibleIndices.indexOf(index);
        if (!slice || ordinal < 0) return null;
        return { Category: slice.Label, SeriesName: 'Value', Value: slice.Value, Ordinal: ordinal };
    }

    protected EmitDomainPoint(category: string, _seriesName: string, value: number | null, sliceIndex: number): void {
        const slice = this._slices[sliceIndex];
        const raw = slice?.Value ?? value;
        const total = this._slices.reduce(
            (sum, s) => sum + (typeof s.Value === 'number' && Number.isFinite(s.Value) && s.Value > 0 ? s.Value : 0),
            0,
        );
        const pct = total > 0 && raw != null && raw > 0 ? (raw / total) * 100 : 0;
        this.SliceClick.emit({
            SliceIndex: sliceIndex,
            Label: slice?.Label ?? category,
            Value: raw,
            Percent: pct,
        });
    }
}
