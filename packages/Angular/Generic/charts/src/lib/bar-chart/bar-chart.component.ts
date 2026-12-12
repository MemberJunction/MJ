import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { BarOrientation, ChartPointEvent, ChartSeries } from '../chart.types';
import { MJChartFrameComponent, TooltipPlacement } from '../internal/chart-frame.component';
import { ChartController, ChartPreparation } from '../internal/chart-controller';
import { ActivePoint, BarGeometry, BarSegment, LegendItem } from '../internal/geometry.types';
import { ChartIssueLog } from '../internal/issue-log';
import { LogMissingAriaLabel, LogSoftCap, ResolveFills } from '../internal/prepare-helpers';
import { MJBaseChartComponent } from '../internal/base-chart.component';
import { ValidateCategorySeries } from '../internal/validate';
import { ComputeBarLayout } from '../internal/bar-layout';
import { TypeMetrics } from '../internal/scales';
import { BarAnchor, BarCategoryAnchor, BarPoints, HitTestBar, NavigateGrid } from '../internal/hit-test';
import { BuildCategoryTable, BuildCategoryTooltip, BuildPointEvent, DescribeCategoryPoint } from '../internal/describe';

export const BarSoftCaps = { Categories: 200, Series: 10 } as const;

/**
 * Bar chart: horizontal or vertical, grouped or stacked (negatives stack away
 * from zero). Colors come from `Color` tokens or `var(--mj-viz-N)`.
 *
 * @example
 * <mj-bar-chart AriaLabel="Score bands by model" [Categories]="models" [Series]="bands"
 *     Orientation="horizontal" [Stacked]="true" (SegmentClick)="open($event)"></mj-bar-chart>
 */
@Component({
    selector: 'mj-bar-chart',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [MJChartFrameComponent],
    styleUrls: ['../internal/chart-svg.css'],
    template: `
        @let view = Controller.View;
        @let pointer = Controller.Pointer;
        <mj-chart-frame
            [Height]="HeightValue" [AspectRatio]="AspectRatioValue" [AriaLabel]="AriaLabelText" [Status]="view.Status" [EmptyMessage]="EmptyMessage"
            [ShowLegend]="ShowLegend" [Legend]="view.Legend" [InteractiveLegend]="InteractiveLegend" [Table]="view.Table"
            [Announcement]="pointer.KeyboardActive ? (pointer.Description?.Announcement ?? '') : ''"
            [Tooltip]="ShowTooltip && pointer.TooltipOpen ? (pointer.Description?.Tooltip ?? null) : null"
            [TooltipAnchor]="pointer.Description?.Anchor ?? null"
            [TooltipPlacement]="TooltipPlacementValue"
            (SurfaceChange)="Controller.SetSurface($event)"
            (KeyCommand)="OnKeyCommand($event)"
            (FocusChange)="Controller.FocusChange($event)"
            (TooltipHoverChange)="Controller.TooltipHover($event)"
            (LegendItemClick)="OnBarLegendClick($event)">
            @if (view.Geometry; as g) {
                <svg class="mj-chart-svg" aria-hidden="true" [attr.width]="g.Size.Width" [attr.height]="g.Size.Height"
                    (pointermove)="OnPointerMove($event)" (pointerleave)="OnPointerLeave($event)"
                    (pointerup)="OnPointerUp($event)" (click)="OnClick($event)">
                    @for (tick of g.ValueAxis; track tick.Key) {
                        @if (g.Orientation === 'horizontal') {
                            @if (ShowGridlines) {
                                <line class="mj-chart-grid" [attr.x1]="tick.Position" [attr.x2]="tick.Position" [attr.y1]="g.Box.Y" [attr.y2]="g.Box.Y + g.Box.Height" />
                            }
                            <text class="mj-chart-axis-label" [attr.x]="tick.Position" [attr.y]="g.Box.Y + g.Box.Height + g.Type.LineHeight" [attr.text-anchor]="tick.Anchor">{{ tick.Label }}</text>
                        } @else {
                            @if (ShowGridlines) {
                                <line class="mj-chart-grid" [attr.x1]="g.Box.X" [attr.x2]="g.Box.X + g.Box.Width" [attr.y1]="tick.Position" [attr.y2]="tick.Position" />
                            }
                            <text class="mj-chart-axis-label" [attr.x]="g.Box.X - g.Type.AxisGap" [attr.y]="tick.Position" [attr.text-anchor]="tick.Anchor" dominant-baseline="middle">{{ tick.Label }}</text>
                        }
                    }
                    @for (seg of g.Segments; track seg.Key) {
                        <path class="mj-chart-mark" [attr.d]="seg.Path" [style.fill]="seg.Fill"
                            [class.mj-chart-mark-inactive]="pointer.Active !== null && !IsActive(seg, pointer.Active)" />
                    }
                    @if (ShowDataLabels) {
                        @for (lbl of DataLabels(g); track lbl.Key) {
                            <text class="mj-chart-data-label" [attr.x]="lbl.X" [attr.y]="lbl.Y"
                                [attr.text-anchor]="lbl.Anchor" [attr.dominant-baseline]="lbl.Baseline">{{ lbl.Text }}</text>
                        }
                    }
                    @for (tick of g.CategoryAxis; track tick.Key) {
                        @if (g.Orientation === 'horizontal') {
                            <text class="mj-chart-axis-label" [attr.x]="g.Box.X - g.Type.AxisGap" [attr.y]="tick.Position" [attr.text-anchor]="tick.Anchor" dominant-baseline="middle">{{ tick.Label }}</text>
                        } @else {
                            <text class="mj-chart-axis-label" [attr.x]="tick.Position" [attr.y]="g.Box.Y + g.Box.Height + g.Type.LineHeight" [attr.text-anchor]="tick.Anchor">{{ tick.Label }}</text>
                        }
                    }
                    @if (pointer.KeyboardActive && pointer.Active; as active) {
                        @if (FocusSegment(g, active); as seg) {
                            <rect class="mj-chart-focus" [attr.x]="seg.X - 2" [attr.y]="seg.Y - 2" [attr.width]="seg.Width + 4" [attr.height]="seg.Height + 4" rx="4" />
                        }
                    }
                </svg>
            }
        </mj-chart-frame>
    `,
})
export class MJBarChartComponent extends MJBaseChartComponent<BarGeometry> {
    protected readonly ChartKind = 'bar';
    private categories: ReadonlyArray<string> = [];
    private series: ReadonlyArray<ChartSeries> = [];
    private orientation: BarOrientation = 'vertical';
    private stacked = false;
    private showGridlines = true;
    private fills: string[] = [];
    private visibleSeries: ChartSeries[] = [];
    private visibleFills: string[] = [];
    private visibleIndexMap: number[] = [];

    public readonly Controller: ChartController<BarGeometry> = new ChartController<BarGeometry>({
        Context: () => this.Context(),
        Prepare: (log) => this.prepare(log),
        Table: () => BuildCategoryTable(this.AriaLabelText, this.categories, this.visibleSeries, this.formatter, null),
        Layout: (surface) => ComputeBarLayout({
            Categories: this.categories, Series: this.visibleSeries, Fills: this.visibleFills, Orientation: this.orientation,
            Stacked: this.stacked, Size: surface.Size, Measure: surface.Measure, Type: TypeMetrics(surface.FontSize), Formatter: this.formatter,
        }),
        Points: (g) => BarPoints(g),
        HitTest: (g, x, y) => HitTestBar(g, x, y),
        Navigate: (points, current, key) => NavigateGrid(points, current, key, this.orientation === 'horizontal' ? 'y' : 'x'),
        Describe: (g, p) => ({
            Tooltip: BuildCategoryTooltip(p.CategoryIndex, p.SeriesIndex, this.categories, this.visibleSeries, this.visibleFills, this.formatter, null),
            Anchor: BarCategoryAnchor(g, p.CategoryIndex) ?? { X: 0, Y: 0 },
            Announcement: DescribeCategoryPoint(p.CategoryIndex, p.SeriesIndex, this.categories, this.visibleSeries, this.formatter, null),
        }),
        RequestRender: () => this.cdr.markForCheck(),
    });

    @Input() set Categories(value: ReadonlyArray<string>) { this.categories = value ?? []; this.Controller.MarkDirty(); }
    get Categories(): ReadonlyArray<string> { return this.categories; }

    @Input() set Series(value: ReadonlyArray<ChartSeries>) { this.series = value ?? []; this.Controller.MarkDirty(); }
    get Series(): ReadonlyArray<ChartSeries> { return this.series; }

    /** `undefined`/`null` (an unset binding) means "vertical". */
    @Input() set Orientation(value: BarOrientation | null | undefined) { this.orientation = value ?? 'vertical'; this.Controller.MarkDirty(); }
    get Orientation(): BarOrientation { return this.orientation; }

    /** `undefined`/`null` (an unset binding) means "grouped". */
    @Input() set Stacked(value: boolean | null | undefined) { this.stacked = value ?? false; this.Controller.MarkDirty(); }
    get Stacked(): boolean { return this.stacked; }

    // No MarkDirty: gridlines are template-only, so the input change re-renders them directly.
    /** `undefined`/`null` (an unset binding) means true. Axis labels stay; only the lines go. */
    @Input() set ShowGridlines(value: boolean | null | undefined) { this.showGridlines = value ?? true; }
    get ShowGridlines(): boolean { return this.showGridlines; }

    @Output() SegmentClick = new EventEmitter<ChartPointEvent>();

    /** Horizontal bars are stacked rows: a tooltip above the anchor would cover the row above and be unreachable by mouse. */
    public get TooltipPlacementValue(): TooltipPlacement { return this.orientation === 'horizontal' ? 'right' : 'above'; }

    public IsActive(seg: BarSegment, active: ActivePoint): boolean {
        return seg.CategoryIndex === active.CategoryIndex && seg.SeriesIndex === active.SeriesIndex;
    }

    public FocusSegment(g: BarGeometry, active: ActivePoint): BarSegment | undefined {
        return g.Segments.find((s) => this.IsActive(s, active));
    }

    public OnBarLegendClick(item: LegendItem): void {
        const idx = this.series.findIndex((s) => s.Name === item.Label);
        this.EmitLegendToggle(item, idx >= 0 ? idx : 0);
    }

    public DataLabels(g: BarGeometry): Array<{ Key: string; X: number; Y: number; Anchor: string; Baseline: string; Text: string }> {
        const horizontal = g.Orientation === 'horizontal';
        if (this.stacked) {
            return this.buildStackedDataLabels(g, horizontal);
        }
        return g.Segments.map((seg) => ({
            Key: `dl:${seg.Key}`,
            X: horizontal ? seg.X + seg.Width + 6 : seg.X + seg.Width / 2,
            Y: horizontal ? seg.Y + seg.Height / 2 : Math.max(g.Type.LineHeight, seg.Y - 5),
            Anchor: horizontal ? 'start' : 'middle',
            Baseline: horizontal ? 'middle' : 'auto',
            Text: this.formatter(seg.Value),
        }));
    }

    protected EmitPoint(point: ActivePoint): void {
        const event = BuildPointEvent(point, this.categories, this.visibleSeries, null);
        const origIndex = this.visibleIndexMap[point.SeriesIndex] ?? point.SeriesIndex;
        this.SegmentClick.emit({ ...event, SeriesIndex: origIndex });
    }

    private buildStackedDataLabels(
        g: BarGeometry,
        horizontal: boolean
    ): Array<{ Key: string; X: number; Y: number; Anchor: string; Baseline: string; Text: string }> {
        const byCat = new Map<number, { sum: number; topY: number; rightX: number; midX: number; midY: number }>();
        for (const seg of g.Segments) {
            const cur = byCat.get(seg.CategoryIndex);
            if (!cur) {
                byCat.set(seg.CategoryIndex, {
                    sum: seg.Value,
                    topY: seg.Y,
                    rightX: seg.X + seg.Width,
                    midX: seg.X + seg.Width / 2,
                    midY: seg.Y + seg.Height / 2,
                });
            } else {
                cur.sum += seg.Value;
                if (seg.Y < cur.topY) cur.topY = seg.Y;
                if (seg.X + seg.Width > cur.rightX) cur.rightX = seg.X + seg.Width;
            }
        }
        return Array.from(byCat.entries()).map(([catIdx, info]) => ({
            Key: `dl-stack:${catIdx}`,
            X: horizontal ? info.rightX + 6 : info.midX,
            Y: horizontal ? info.midY : Math.max(g.Type.LineHeight, info.topY - 5),
            Anchor: horizontal ? 'start' : 'middle',
            Baseline: horizontal ? 'middle' : 'auto',
            Text: this.formatter(info.sum),
        }));
    }

    private prepare(log: ChartIssueLog): ChartPreparation {
        const context = this.Context();
        this.fills = ResolveFills(this.series, (i) => this.series[i].Name, 'series', log, context);
        LogMissingAriaLabel(this.ariaLabel, log, context);
        LogSoftCap(
            this.categories.length > BarSoftCaps.Categories || this.series.length > BarSoftCaps.Series,
            `${this.categories.length} categories × ${this.series.length} series exceeds the documented cap of ${BarSoftCaps.Categories} × ${BarSoftCaps.Series}; aggregate before charting.`,
            log, context,
        );
        this.visibleSeries = [];
        this.visibleFills = [];
        this.visibleIndexMap = [];
        this.series.forEach((s, i) => {
            if (!this.IsSeriesHidden(s.Name)) {
                this.visibleSeries.push(s);
                this.visibleFills.push(this.fills[i]);
                this.visibleIndexMap.push(i);
            }
        });
        const status = ValidateCategorySeries(this.categories, this.series, 'bar');
        const effectiveStatus = status.Kind === 'ok' && this.visibleSeries.length === 0 ? { Kind: 'empty' as const } : status;
        return {
            Status: effectiveStatus,
            Legend: this.series.map((s, i) => ({
                Label: s.Name,
                Color: this.fills[i],
                Key: `s${i}`,
                Muted: this.IsSeriesHidden(s.Name),
            })),
        };
    }
}
