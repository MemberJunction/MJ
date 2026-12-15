import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import {
    ChartValueFormatter,
    DefaultValueFormatter,
    ScatterChartPoint,
    ScatterChartPointEvent,
    ScatterChartTrendline,
} from '../chart.types';
import { MJBaseChartComponent } from '../internal/base-chart.component';
import { ChartController, ChartPreparation } from '../internal/chart-controller';
import { MJChartFrameComponent } from '../internal/chart-frame.component';
import { ResolveColor } from '../internal/colors';
import { ActivePoint, ChartAnchor, ChartTableModel, ChartTooltipModel, LegendItem } from '../internal/geometry.types';
import { NavigateList } from '../internal/hit-test';
import { ChartIssueLog } from '../internal/issue-log';
import { LocalPoint } from '../internal/pointer';
import { LogMissingAriaLabel } from '../internal/prepare-helpers';
import { TypeMetrics } from '../internal/scales';
import { ComputeScatterLayout, ScatterGeometry } from '../internal/scatter-layout';

const HIT_RADIUS_PX = 18; // Max pointer distance in px to snap hover/click to nearest scatter dot

/**
 * Cartesian SVG Scatter Chart (`<mj-scatter-chart>`): nice X/Y axes, dashed gridlines,
 * series-colored points, interactive hover tooltip, optional dashed OLS regression trendline
 * with `R²` badge, click & double-click drill-down, and 100% `--mj-*` tokens.
 */
@Component({
    selector: 'mj-scatter-chart',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [MJChartFrameComponent],
    styleUrls: ['../internal/chart-svg.css'],
    template: `
        @let view = Controller.View;
        @let pointer = Controller.Pointer;
        <mj-chart-frame
            [Height]="HeightValue" [AspectRatio]="AspectRatioValue" [AriaLabel]="AriaLabelText"
            [Status]="view.Status" [EmptyMessage]="EmptyMessage"
            [ShowLegend]="ShowLegend" [Legend]="view.Legend" [InteractiveLegend]="InteractiveLegend"
            [Table]="view.Table"
            [Announcement]="pointer.KeyboardActive ? (pointer.Description?.Announcement ?? '') : ''"
            [Tooltip]="ShowTooltip && pointer.TooltipOpen ? (pointer.Description?.Tooltip ?? null) : null"
            [TooltipAnchor]="pointer.Description?.Anchor ?? null"
            (SurfaceChange)="Controller.SetSurface($event)"
            (KeyCommand)="OnKeyCommand($event)"
            (FocusChange)="Controller.FocusChange($event)"
            (TooltipHoverChange)="Controller.TooltipHover($event)"
            (LegendItemClick)="OnScatterLegendClick($event)">
            @if (view.Geometry; as g) {
                <svg class="mj-chart-svg" aria-hidden="true" [attr.width]="g.Size.Width" [attr.height]="g.Size.Height"
                    (pointermove)="OnPointerMove($event)" (pointerleave)="OnPointerLeave($event)"
                    (pointerup)="OnPointerUp($event)" (click)="OnClick($event)" (dblclick)="OnDoubleClick($event)">
                    @for (tick of g.YAxis; track tick.Key) {
                        @if (ShowGridlines) {
                            <line class="mj-chart-grid-dashed" [attr.x1]="g.Box.X" [attr.x2]="g.Box.X + g.Box.Width"
                                [attr.y1]="tick.Position" [attr.y2]="tick.Position" />
                        }
                        <text class="mj-chart-axis-label" [attr.x]="g.Box.X - g.Type.AxisGap" [attr.y]="tick.Position"
                            text-anchor="end" dominant-baseline="middle">{{ tick.Label }}</text>
                    }
                    @for (tick of g.XAxis; track tick.Key) {
                        @if (ShowGridlines) {
                            <line class="mj-chart-grid-dashed" [attr.x1]="tick.Position" [attr.x2]="tick.Position"
                                [attr.y1]="g.Box.Y" [attr.y2]="g.Box.Y + g.Box.Height" />
                        }
                        <text class="mj-chart-axis-label" [attr.x]="tick.Position" [attr.y]="g.Box.Y + g.Box.Height + g.Type.LineHeight"
                            text-anchor="middle">{{ tick.Label }}</text>
                    }
                    @if (XAxisLabel) {
                        <text class="mj-chart-axis-title" [attr.x]="g.Box.X + g.Box.Width / 2"
                            [attr.y]="g.Size.Height - 4" text-anchor="middle">{{ XAxisLabel }}</text>
                    }
                    @if (g.Trendline; as tr) {
                        <line class="mj-chart-trendline" data-testid="scatter-trendline"
                            [attr.x1]="tr.X1" [attr.y1]="tr.Y1" [attr.x2]="tr.X2" [attr.y2]="tr.Y2" />
                        <g data-testid="scatter-r2-badge">
                            <rect class="mj-chart-r2-bg" [attr.x]="tr.BadgeX" [attr.y]="tr.BadgeY"
                                [attr.width]="tr.BadgeWidth" height="22" rx="6" />
                            <text class="mj-chart-r2-text" [attr.x]="tr.BadgeX + tr.BadgeWidth / 2"
                                [attr.y]="tr.BadgeY + 11" text-anchor="middle" dominant-baseline="middle">{{ tr.R2Text }}</text>
                        </g>
                    }
                    @for (dot of g.Dots; track dot.Key) {
                        <circle class="mj-chart-scatter-dot"
                            [class.mj-chart-scatter-dot-active]="pointer.Active?.CategoryIndex === dot.VisibleIndex"
                            [class.mj-chart-mark-inactive]="pointer.Active !== null && pointer.Active.CategoryIndex !== dot.VisibleIndex"
                            [attr.cx]="dot.X" [attr.cy]="dot.Y"
                            [attr.r]="pointer.Active?.CategoryIndex === dot.VisibleIndex ? 7 : 5.5"
                            [style.fill]="dot.Fill" />
                        @if (ShowDataLabels && dot.Label) {
                            <text class="mj-chart-data-label" [attr.x]="dot.X" [attr.y]="dot.Y - 9" text-anchor="middle">{{ dot.Label }}</text>
                        }
                    }
                </svg>
            }
        </mj-chart-frame>
    `,
})
export class MJScatterChartComponent extends MJBaseChartComponent<ScatterGeometry> {
    protected readonly ChartKind = 'scatter';
    private points: ReadonlyArray<ScatterChartPoint> = [];
    private trendline: ScatterChartTrendline | null = null;
    private showTrendline = false;
    private showGridlines = true;
    private xFormatter: ChartValueFormatter = DefaultValueFormatter;
    private yFormatter: ChartValueFormatter = DefaultValueFormatter;
    private xAxisLabel = '';
    private yAxisLabel = '';

    private seriesNames: string[] = [];
    private seriesColorMap = new Map<string, string>();
    private visiblePoints: ScatterChartPoint[] = [];
    private visibleIndexMap: number[] = [];
    private visibleFills: string[] = [];
    private visibleSeriesIndices: number[] = [];

    public readonly Controller: ChartController<ScatterGeometry> = new ChartController<ScatterGeometry>({
        Context: () => this.Context(),
        Prepare: (log) => this.prepare(log),
        Table: () => this.buildTable(),
        Layout: (surface) => ComputeScatterLayout({
            Points: this.visiblePoints,
            PointIndexMap: this.visibleIndexMap,
            PointFills: this.visibleFills,
            PointSeriesIndices: this.visibleSeriesIndices,
            Trendline: this.trendline,
            ShowTrendline: this.showTrendline,
            Size: surface.Size,
            Measure: surface.Measure,
            Type: TypeMetrics(surface.FontSize),
            XFormatter: this.xFormatter,
            YFormatter: this.yFormatter,
            HasXAxisLabel: this.xAxisLabel.length > 0,
            HasYAxisLabel: this.yAxisLabel.length > 0,
        }),
        Points: (g) => g.Dots.map((d) => ({ CategoryIndex: d.VisibleIndex, SeriesIndex: d.SeriesIndex })),
        HitTest: (g, x, y) => this.hitTest(g, x, y),
        Navigate: (points, current, key) => NavigateList(points, current, key),
        Describe: (g, p) => this.describePoint(g, p),
        RequestRender: () => this.cdr.markForCheck(),
    });

    @Input() set Points(value: ReadonlyArray<ScatterChartPoint>) { this.points = value ?? []; this.Controller.MarkDirty(); }
    get Points(): ReadonlyArray<ScatterChartPoint> { return this.points; }

    @Input() set Trendline(value: ScatterChartTrendline | null | undefined) { this.trendline = value ?? null; this.Controller.MarkDirty(); }
    get Trendline(): ScatterChartTrendline | null { return this.trendline; }

    @Input() set ShowTrendline(value: boolean | null | undefined) { this.showTrendline = Boolean(value); this.Controller.MarkDirty(); }
    get ShowTrendline(): boolean { return this.showTrendline; }

    @Input() set ShowGridlines(value: boolean | null | undefined) { this.showGridlines = value ?? true; }
    get ShowGridlines(): boolean { return this.showGridlines; }

    @Input() set XAxisLabel(value: string | null | undefined) { this.xAxisLabel = value ?? ''; this.Controller.MarkDirty(); }
    get XAxisLabel(): string { return this.xAxisLabel; }

    @Input() set YAxisLabel(value: string | null | undefined) { this.yAxisLabel = value ?? ''; this.Controller.MarkDirty(); }
    get YAxisLabel(): string { return this.yAxisLabel; }

    @Input() set XValueFormatter(value: ChartValueFormatter | null | undefined) {
        this.xFormatter = value ?? DefaultValueFormatter;
        this.Controller.MarkDirty();
    }
    get XValueFormatter(): ChartValueFormatter { return this.xFormatter; }

    @Input() set YValueFormatter(value: ChartValueFormatter | null | undefined) {
        this.yFormatter = value ?? DefaultValueFormatter;
        this.Controller.MarkDirty();
    }
    get YValueFormatter(): ChartValueFormatter { return this.yFormatter; }

    @Output() PointClick = new EventEmitter<ScatterChartPointEvent>();
    @Output() PointDoubleClick = new EventEmitter<ScatterChartPointEvent>();

    public OnScatterLegendClick(item: LegendItem): void {
        const idx = this.seriesNames.indexOf(item.Label);
        this.EmitLegendToggle(item, idx >= 0 ? idx : 0);
    }

    public OnDoubleClick(event: MouseEvent): void {
        const g = this.Controller.View.Geometry;
        if (!g) return;
        const p = LocalPoint(event);
        const hit = this.hitTest(g, p.X, p.Y);
        if (!hit) return;
        const pt = this.visiblePoints[hit.CategoryIndex];
        if (!pt) return;
        this.PointDoubleClick.emit({
            PointIndex: this.visibleIndexMap[hit.CategoryIndex] ?? hit.CategoryIndex,
            Point: pt,
        });
    }

    protected EmitPoint(point: ActivePoint): void {
        const pt = this.visiblePoints[point.CategoryIndex];
        if (!pt) return;
        this.PointClick.emit({
            PointIndex: this.visibleIndexMap[point.CategoryIndex] ?? point.CategoryIndex,
            Point: pt,
        });
    }

    private prepare(log: ChartIssueLog): ChartPreparation {
        const context = this.Context();
        LogMissingAriaLabel(this.ariaLabel, log, context);

        this.seriesNames = [];
        this.seriesColorMap.clear();
        for (const pt of this.points) {
            if (!this.seriesColorMap.has(pt.Series)) {
                const idx = this.seriesNames.length;
                this.seriesNames.push(pt.Series);
                this.seriesColorMap.set(pt.Series, ResolveColor(pt.Color, idx).Fill);
            }
        }

        this.visiblePoints = [];
        this.visibleIndexMap = [];
        this.visibleFills = [];
        this.visibleSeriesIndices = [];
        this.points.forEach((pt, i) => {
            if (!Number.isFinite(pt.X) || !Number.isFinite(pt.Y)) return;
            if (this.IsSeriesHidden(pt.Series)) return;
            const sIdx = this.seriesNames.indexOf(pt.Series);
            const fill = pt.Color ? ResolveColor(pt.Color, sIdx).Fill : (this.seriesColorMap.get(pt.Series) ?? ResolveColor(undefined, 0).Fill);
            this.visiblePoints.push(pt);
            this.visibleIndexMap.push(i);
            this.visibleFills.push(fill);
            this.visibleSeriesIndices.push(sIdx >= 0 ? sIdx : 0);
        });

        const legend: LegendItem[] = this.seriesNames.map((name, i) => ({
            Label: name,
            Color: this.seriesColorMap.get(name) ?? ResolveColor(undefined, i).Fill,
            Key: `ss${i}`,
            Muted: this.IsSeriesHidden(name),
        }));

        return {
            Status: this.visiblePoints.length > 0 ? { Kind: 'ok' } : { Kind: 'empty' },
            Legend: legend,
        };
    }

    private buildTable(): ChartTableModel {
        return {
            Caption: this.AriaLabelText,
            ColumnHeaders: ['Series', this.xAxisLabel || 'X', this.yAxisLabel || 'Y'],
            Rows: this.visiblePoints.map((pt, i) => ({
                Header: pt.Label ?? `Point ${i + 1}`,
                Cells: [pt.Series, this.xFormatter(pt.X), this.yFormatter(pt.Y)],
                Key: `sr${i}`,
            })),
            TruncatedNote: null,
        };
    }

    private hitTest(g: ScatterGeometry, x: number, y: number): ActivePoint | null {
        let bestIdx = -1;
        let bestDist = HIT_RADIUS_PX;
        let bestSeries = 0;
        for (const dot of g.Dots) {
            const dist = Math.hypot(x - dot.X, y - dot.Y);
            if (dist <= bestDist) {
                bestDist = dist;
                bestIdx = dot.VisibleIndex;
                bestSeries = dot.SeriesIndex;
            }
        }
        return bestIdx >= 0 ? { CategoryIndex: bestIdx, SeriesIndex: bestSeries } : null;
    }

    private describePoint(g: ScatterGeometry, p: ActivePoint): { Tooltip: ChartTooltipModel; Anchor: ChartAnchor; Announcement: string } {
        const dot = g.Dots[p.CategoryIndex];
        if (!dot) {
            return { Tooltip: { Title: '', Rows: [] }, Anchor: { X: 0, Y: 0 }, Announcement: '' };
        }
        const xVal = this.xFormatter(dot.RawX);
        const yVal = this.yFormatter(dot.RawY);
        const xLabel = this.xAxisLabel || 'X';
        const yLabel = this.yAxisLabel || 'Y';
        return {
            Tooltip: {
                Title: dot.Label !== dot.Series ? `${dot.Label} (${dot.Series})` : dot.Series,
                Rows: [
                    { Label: xLabel, Value: xVal, Color: dot.Fill, Active: true, Key: 'sx' },
                    { Label: yLabel, Value: yVal, Color: dot.Fill, Active: true, Key: 'sy' },
                ],
            },
            Anchor: { X: dot.X, Y: dot.Y - 6 },
            Announcement: `${dot.Series}, ${xLabel} ${xVal}, ${yLabel} ${yVal}`,
        };
    }
}
