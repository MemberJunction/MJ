import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { ChartViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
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
    private _innerRadiusRatio: number = DEFAULT_INNER_RADIUS_RATIO;
    private _showPercentLabels: boolean = false;

    @Input()
    public set Slices(value: ReadonlyArray<DonutSlice>) {
        this._slices = value ?? [];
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
        this._showPercentLabels = Boolean(value);
        this.SyncController();
    }
    public get ShowPercentLabels(): boolean {
        return this._showPercentLabels;
    }

    @Input() CenterLabel?: string;
    @Input() CenterTitle?: string;
    @Input() CenterValue?: string;

    @Output() SliceClick = new EventEmitter<ChartSliceEvent>();

    protected ResolveChartVariant(): ChartVariant {
        return this._innerRadiusRatio === 0 ? 'pie' : 'donut';
    }

    protected BuildL1Records(): DisplayRecord[] {
        const records: DisplayRecord[] = [];
        for (const slice of this._slices) {
            if (typeof slice.Value === 'number' && Number.isFinite(slice.Value) && slice.Value > 0) {
                records.push({ Category: slice.Label, Value: slice.Value });
            }
        }
        return records;
    }

    protected BuildL1Config(): ChartViewConfigSpec {
        return {
            chartType: this._innerRadiusRatio === 0 ? 'pie' : 'donut',
            categoryField: 'Category',
            valueField: 'Value',
            op: 'sum',
            showDataLabels: this.ShowDataLabels || this._showPercentLabels,
        };
    }

    protected override GetPrimarySeries(): readonly DonutSlice[] {
        return this._slices;
    }

    protected ResolveSeriesNames(): string[] {
        return this._slices.map((s) => s.Label);
    }

    protected ResolvePointIndices(category: string, _seriesName: string): { SeriesIndex: number; PointIndex: number } {
        const idx = Math.max(0, this._slices.findIndex((s) => s.Label === category));
        return { SeriesIndex: 0, PointIndex: idx };
    }

    protected ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null {
        const slice = this._slices[index];
        if (!slice) return null;
        return { Category: slice.Label, SeriesName: 'Value', Value: slice.Value };
    }

    protected EmitDomainPoint(category: string, _seriesName: string, value: number | null): void {
        const sliceIndex = Math.max(0, this._slices.findIndex((s) => s.Label === category));
        const slice = this._slices[sliceIndex];
        const raw = slice?.Value ?? value;
        const total = this._slices.reduce(
            (sum, s) => sum + (typeof s.Value === 'number' && s.Value > 0 ? s.Value : 0),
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
