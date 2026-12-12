import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import {
    ChartSeries,
    ChartValueFormatter,
    ComboChartPointEvent,
    DefaultValueFormatter,
} from '../chart.types';
import { MJBaseChartComponent } from '../internal/base-chart.component';
import { ChartController, ChartPreparation } from '../internal/chart-controller';
import { MJChartFrameComponent } from '../internal/chart-frame.component';
import { DefaultVizColor, ResolveColor } from '../internal/colors';
import { ComboGeometry, ComputeComboLayout } from '../internal/combo-layout';
import { FormatValue } from '../internal/describe';
import { ActivePoint, ChartAnchor, ChartTableModel, ChartTooltipModel, LegendItem } from '../internal/geometry.types';
import { NavigateGrid } from '../internal/hit-test';
import { ChartIssueLog } from '../internal/issue-log';
import { LogMissingAriaLabel } from '../internal/prepare-helpers';
import { TypeMetrics } from '../internal/scales';
import { IsFiniteValue } from '../internal/validate';

/**
 * Dual-axis Combo Chart (`<mj-combo-chart>`): grouped or stacked primary Bar series
 * on the left Y-axis overlaid with secondary Line series on the right Y-axis.
 * 100% `--mj-viz-*` / `--mj-*` design tokens.
 */
@Component({
    selector: 'mj-combo-chart',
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
            (LegendItemClick)="OnComboLegendClick($event)">
            @if (view.Geometry; as g) {
                <svg class="mj-chart-svg" aria-hidden="true" [attr.width]="g.Size.Width" [attr.height]="g.Size.Height"
                    (pointermove)="OnPointerMove($event)" (pointerleave)="OnPointerLeave($event)"
                    (pointerup)="OnPointerUp($event)" (click)="OnClick($event)">
                    @for (tick of g.PrimaryValueAxis; track tick.Key) {
                        @if (ShowGridlines) {
                            <line class="mj-chart-grid" [attr.x1]="g.Box.X" [attr.x2]="g.Box.X + g.Box.Width"
                                [attr.y1]="tick.Position" [attr.y2]="tick.Position" />
                        }
                        <text class="mj-chart-axis-label" [attr.x]="g.Box.X - g.Type.AxisGap" [attr.y]="tick.Position"
                            text-anchor="end" dominant-baseline="middle">{{ tick.Label }}</text>
                    }
                    @for (tick of g.SecondaryValueAxis; track tick.Key) {
                        <text class="mj-chart-axis-label" [attr.x]="g.Box.X + g.Box.Width + g.Type.AxisGap" [attr.y]="tick.Position"
                            text-anchor="start" dominant-baseline="middle">{{ tick.Label }}</text>
                    }
                    @for (seg of g.BarSegments; track seg.Key) {
                        <path class="mj-chart-mark" [attr.d]="seg.Path" [style.fill]="seg.Fill"
                            [class.mj-chart-mark-inactive]="pointer.Active !== null && pointer.Active.CategoryIndex !== seg.CategoryIndex" />
                    }
                    @for (lp of g.LinePaths; track lp.SeriesIndex) {
                        @if (lp.Path) {
                            <path class="mj-chart-combo-line" [attr.d]="lp.Path" [style.stroke]="lp.Stroke" />
                        }
                        @for (dot of lp.Dots; track dot.Key) {
                            <circle class="mj-chart-combo-dot" [attr.cx]="dot.X" [attr.cy]="dot.Y"
                                [attr.r]="pointer.Active?.CategoryIndex === dot.CategoryIndex ? 5 : 3.5"
                                [style.stroke]="lp.Stroke" />
                        }
                    }
                    @if (ShowDataLabels) {
                        @for (lbl of g.DataLabels; track lbl.Key) {
                            <text class="mj-chart-data-label" [attr.x]="lbl.X" [attr.y]="lbl.Y" text-anchor="middle">{{ lbl.Text }}</text>
                        }
                    }
                    @for (tick of g.CategoryAxis; track tick.Key) {
                        <text class="mj-chart-axis-label" [attr.x]="tick.Position" [attr.y]="g.Box.Y + g.Box.Height + g.Type.LineHeight"
                            text-anchor="middle">{{ tick.Label }}</text>
                    }
                </svg>
            }
        </mj-chart-frame>
    `,
})
export class MJComboChartComponent extends MJBaseChartComponent<ComboGeometry> {
    protected readonly ChartKind = 'combo';
    private categories: ReadonlyArray<string> = [];
    private barSeries: ReadonlyArray<ChartSeries> = [];
    private lineSeries: ReadonlyArray<ChartSeries> = [];
    private stacked = false;
    private showGridlines = true;
    private secondaryFormatter: ChartValueFormatter = DefaultValueFormatter;

    private barFills: string[] = [];
    private lineStrokes: string[] = [];
    private visibleBars: ChartSeries[] = [];
    private visibleBarFills: string[] = [];
    private visibleLines: ChartSeries[] = [];
    private visibleLineStrokes: string[] = [];

    public readonly Controller: ChartController<ComboGeometry> = new ChartController<ComboGeometry>({
        Context: () => this.Context(),
        Prepare: (log) => this.prepare(log),
        Table: () => this.buildTable(),
        Layout: (surface) => ComputeComboLayout({
            Categories: this.categories,
            BarSeries: this.visibleBars,
            BarFills: this.visibleBarFills,
            LineSeries: this.visibleLines,
            LineStrokes: this.visibleLineStrokes,
            Stacked: this.stacked,
            Size: surface.Size,
            Measure: surface.Measure,
            Type: TypeMetrics(surface.FontSize),
            PrimaryFormatter: this.formatter,
            SecondaryFormatter: this.secondaryFormatter,
        }),
        Points: (g) => this.buildNavPoints(g),
        HitTest: (g, x, y) => this.hitTest(g, x, y),
        Navigate: (points, current, key) => NavigateGrid(points, current, key, 'x'),
        Describe: (g, p) => this.describePoint(g, p),
        RequestRender: () => this.cdr.markForCheck(),
    });

    @Input() set Categories(value: ReadonlyArray<string>) { this.categories = value ?? []; this.Controller.MarkDirty(); }
    get Categories(): ReadonlyArray<string> { return this.categories; }

    @Input() set BarSeries(value: ReadonlyArray<ChartSeries>) { this.barSeries = value ?? []; this.Controller.MarkDirty(); }
    get BarSeries(): ReadonlyArray<ChartSeries> { return this.barSeries; }

    @Input() set LineSeries(value: ReadonlyArray<ChartSeries>) { this.lineSeries = value ?? []; this.Controller.MarkDirty(); }
    get LineSeries(): ReadonlyArray<ChartSeries> { return this.lineSeries; }

    @Input() set Stacked(value: boolean | null | undefined) { this.stacked = value ?? false; this.Controller.MarkDirty(); }
    get Stacked(): boolean { return this.stacked; }

    @Input() set ShowGridlines(value: boolean | null | undefined) { this.showGridlines = value ?? true; }
    get ShowGridlines(): boolean { return this.showGridlines; }

    @Input() set SecondaryValueFormatter(value: ChartValueFormatter | null | undefined) {
        this.secondaryFormatter = value ?? DefaultValueFormatter;
        this.Controller.MarkDirty();
    }
    get SecondaryValueFormatter(): ChartValueFormatter { return this.secondaryFormatter; }

    @Output() SegmentClick = new EventEmitter<ComboChartPointEvent>();

    public OnComboLegendClick(item: LegendItem): void {
        const allNames = [...this.barSeries.map((s) => s.Name), ...this.lineSeries.map((s) => s.Name)];
        const idx = allNames.indexOf(item.Label);
        this.EmitLegendToggle(item, idx >= 0 ? idx : 0);
    }

    protected EmitPoint(point: ActivePoint): void {
        const isSecondary = point.SeriesIndex >= this.visibleBars.length;
        const series = isSecondary
            ? this.visibleLines[point.SeriesIndex - this.visibleBars.length]
            : this.visibleBars[point.SeriesIndex];
        if (!series) return;
        const raw = series.Values[point.CategoryIndex];
        this.SegmentClick.emit({
            CategoryIndex: point.CategoryIndex,
            Category: this.categories[point.CategoryIndex] ?? '',
            SeriesIndex: point.SeriesIndex,
            SeriesName: series.Name,
            Value: IsFiniteValue(raw) ? raw : null,
            AxisIndex: isSecondary ? 1 : 0,
        });
    }

    private prepare(log: ChartIssueLog): ChartPreparation {
        const context = this.Context();
        LogMissingAriaLabel(this.ariaLabel, log, context);

        this.barFills = this.barSeries.map((s, i) => ResolveColor(s.Color, i).Fill);
        this.lineStrokes = this.lineSeries.map((s, i) => {
            if (s.Color) {
                return ResolveColor(s.Color, this.barSeries.length + i).Fill;
            }
            return i === 0 ? 'var(--mj-text-primary)' : DefaultVizColor(this.barSeries.length + i);
        });

        this.visibleBars = [];
        this.visibleBarFills = [];
        this.barSeries.forEach((s, i) => {
            if (!this.IsSeriesHidden(s.Name)) {
                this.visibleBars.push(s);
                this.visibleBarFills.push(this.barFills[i]);
            }
        });

        this.visibleLines = [];
        this.visibleLineStrokes = [];
        this.lineSeries.forEach((s, i) => {
            if (!this.IsSeriesHidden(s.Name)) {
                this.visibleLines.push(s);
                this.visibleLineStrokes.push(this.lineStrokes[i]);
            }
        });

        const hasData = this.categories.length > 0 && (this.visibleBars.length > 0 || this.visibleLines.length > 0);
        const legend: LegendItem[] = [
            ...this.barSeries.map((s, i) => ({
                Label: s.Name,
                Color: this.barFills[i],
                Key: `b${i}`,
                Muted: this.IsSeriesHidden(s.Name),
            })),
            ...this.lineSeries.map((s, i) => ({
                Label: s.Name,
                Color: this.lineStrokes[i],
                Key: `l${i}`,
                Muted: this.IsSeriesHidden(s.Name),
                LineStyle: true,
            })),
        ];
        return { Status: hasData ? { Kind: 'ok' } : { Kind: 'empty' }, Legend: legend };
    }

    private buildTable(): ChartTableModel {
        const allSeries = [...this.visibleBars, ...this.visibleLines];
        return {
            Caption: this.AriaLabelText,
            ColumnHeaders: allSeries.map((s) => s.Name),
            Rows: this.categories.map((cat, c) => ({
                Header: cat,
                Cells: [
                    ...this.visibleBars.map((s) => FormatValue(s.Values[c], this.formatter)),
                    ...this.visibleLines.map((s) => FormatValue(s.Values[c], this.secondaryFormatter)),
                ],
                Key: `r${c}`,
            })),
            TruncatedNote: null,
        };
    }

    private buildNavPoints(g: ComboGeometry): ActivePoint[] {
        const pts: ActivePoint[] = [];
        for (let c = 0; c < this.categories.length; c++) {
            const bar = g.BarSegments.find((s) => s.CategoryIndex === c);
            if (bar) {
                pts.push({ CategoryIndex: c, SeriesIndex: bar.SeriesIndex });
            } else if (this.visibleLines.length > 0) {
                pts.push({ CategoryIndex: c, SeriesIndex: this.visibleBars.length });
            }
        }
        return pts;
    }

    private hitTest(g: ComboGeometry, x: number, y: number): ActivePoint | null {
        if (x < g.Box.X || x > g.Box.X + g.Box.Width || y < g.Box.Y || y > g.Box.Y + g.Box.Height) {
            return null;
        }
        // Check line dots first (precise hit within 8px)
        for (const lp of g.LinePaths) {
            for (const dot of lp.Dots) {
                if (Math.hypot(x - dot.X, y - dot.Y) <= 8) {
                    return { CategoryIndex: dot.CategoryIndex, SeriesIndex: this.visibleBars.length + lp.SeriesIndex };
                }
            }
        }
        // Check exact bar segment hit
        for (const seg of g.BarSegments) {
            if (x >= seg.X && x <= seg.X + seg.Width && y >= seg.Y && y <= seg.Y + seg.Height) {
                return { CategoryIndex: seg.CategoryIndex, SeriesIndex: seg.SeriesIndex };
            }
        }
        // Fallback to category band
        const band = g.CategoryBands.find((b) => x >= b.Start && x <= b.Start + b.Size);
        if (!band) return null;
        const firstBar = g.BarSegments.find((s) => s.CategoryIndex === band.CategoryIndex);
        return {
            CategoryIndex: band.CategoryIndex,
            SeriesIndex: firstBar ? firstBar.SeriesIndex : this.visibleBars.length,
        };
    }

    private describePoint(g: ComboGeometry, p: ActivePoint): { Tooltip: ChartTooltipModel; Anchor: ChartAnchor; Announcement: string } {
        const cat = this.categories[p.CategoryIndex] ?? '';
        const rows = [
            ...this.visibleBars.map((s, si) => ({
                Label: s.Name,
                Value: FormatValue(s.Values[p.CategoryIndex], this.formatter),
                Color: this.visibleBarFills[si],
                Active: si === p.SeriesIndex,
                Key: `tb${si}`,
            })),
            ...this.visibleLines.map((s, li) => ({
                Label: s.Name,
                Value: FormatValue(s.Values[p.CategoryIndex], this.secondaryFormatter),
                Color: this.visibleLineStrokes[li],
                Active: this.visibleBars.length + li === p.SeriesIndex,
                Key: `tl${li}`,
            })),
        ];
        const band = g.CategoryBands[p.CategoryIndex];
        const barTops = g.BarSegments.filter((s) => s.CategoryIndex === p.CategoryIndex).map((s) => s.Y);
        const lineTops = g.LinePaths.flatMap((lp) => lp.Dots.filter((d) => d.CategoryIndex === p.CategoryIndex).map((d) => d.Y));
        const anchorY = Math.min(...(barTops.length + lineTops.length > 0 ? [...barTops, ...lineTops] : [g.Box.Y]));
        const anchorX = band ? band.Start + band.Size / 2 : g.Box.X;
        const activeRow = rows.find((r) => r.Active) ?? rows[0];
        return {
            Tooltip: { Title: cat, Rows: rows },
            Anchor: { X: anchorX, Y: anchorY },
            Announcement: activeRow ? `${cat}, ${activeRow.Label}, ${activeRow.Value}` : cat,
        };
    }
}
