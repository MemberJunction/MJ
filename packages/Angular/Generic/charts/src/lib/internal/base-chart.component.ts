import { ChangeDetectorRef, Directive, EventEmitter, HostBinding, inject, Input, OnDestroy, Output } from '@angular/core';
import {
    AfterChartPointSelectEventArgs,
    AfterChartSeriesToggleEventArgs,
    BeforeChartPointSelectEventArgs,
    BeforeChartSeriesToggleEventArgs,
    ChartSeriesToggleEvent,
    ChartValueFormatter,
    ChartViewState,
    DefaultValueFormatter,
} from '../chart.types';
import { ChartController } from './chart-controller';
import { ActivePoint, ChartFrameKey, LegendItem } from './geometry.types';
import { DeferredInput, ResolveAspectRatioInput, ResolveHeightInput } from './inputs';
import { ChartContext } from './prepare-helpers';
import { LocalPoint, PointerKindOf } from './pointer';

/**
 * What the three charts share: the sizing/labelling inputs, the pointer/keyboard plumbing into the
 * ChartController, and teardown. A chart supplies its Controller, its kind (for log lines) and how
 * an activated point becomes its own click event. Not exported from public-api.ts.
 */
@Directive()
export abstract class MJBaseChartComponent<TGeometry> implements OnDestroy {
    protected readonly cdr = inject(ChangeDetectorRef);
    protected formatter: ChartValueFormatter = DefaultValueFormatter;
    protected ariaLabel = '';
    protected hiddenSeries: ReadonlyArray<string> = [];
    protected showDataLabels = false;
    // Checked on first read (see DeferredInput) so a clamp log names the chart even when AriaLabel is bound after these.
    private readonly height = new DeferredInput<number | 'fill' | null | undefined, number | 'fill'>(
        undefined, (v) => ResolveHeightInput(v, this.Controller.Log, this.Context()));
    private readonly aspectRatio = new DeferredInput<number | null | undefined, number | null>(
        undefined, (v) => ResolveAspectRatioInput(v, this.Controller.Log, this.Context()));

    public abstract readonly Controller: ChartController<TGeometry>;
    /** e.g. 'bar' — the start of every log line this chart writes. */
    protected abstract readonly ChartKind: string;
    /** Emit the chart's click event for an activated point (mouse click, second touch tap, Enter/Space). */
    protected abstract EmitPoint(point: ActivePoint): void;

    // Height and AspectRatio skip MarkDirty on purpose: they don't change the controller's view, so the template/frame react to the input change directly.
    /** A px height (minimum 120; clamped and logged), or `'fill'` to take the parent's height. `undefined`/`null` (an unset binding) means 300 and is not a caller mistake. */
    @Input() set Height(value: number | 'fill' | null | undefined) { this.height.Set(value); }
    get Height(): number | 'fill' { return this.height.Value; }

    /** Width ÷ height (e.g. `16 / 9`); wins over `Height`. `undefined`/`null` is off; invalid values are logged and ignored, finite ones clamped to [0.25, 8]. */
    @Input() set AspectRatio(value: number | null | undefined) { this.aspectRatio.Set(value); }
    get AspectRatio(): number | null { return this.aspectRatio.Value; }

    @Input() set ValueFormatter(value: ChartValueFormatter) { this.formatter = value ?? DefaultValueFormatter; this.Controller.MarkDirty(); }
    get ValueFormatter(): ChartValueFormatter { return this.formatter; }

    @Input() set AriaLabel(value: string) { this.ariaLabel = value ?? ''; this.Controller.MarkDirty(); }
    get AriaLabel(): string { return this.ariaLabel; }

    @Input() ShowLegend = true;
    @Input() ShowTooltip = true;
    @Input() InteractiveLegend = false;
    @Input() EmptyMessage = 'No data';

    @Input() set ShowDataLabels(value: boolean | null | undefined) {
        this.showDataLabels = Boolean(value);
        this.Controller.MarkDirty();
    }
    get ShowDataLabels(): boolean { return this.showDataLabels; }

    @Input() set HiddenSeries(value: ReadonlyArray<string> | null | undefined) {
        this.hiddenSeries = value ?? [];
        this.Controller.MarkDirty();
    }
    get HiddenSeries(): ReadonlyArray<string> { return this.hiddenSeries; }

    @Output() BeforePointSelect = new EventEmitter<BeforeChartPointSelectEventArgs<MJBaseChartComponent<TGeometry>>>();
    @Output() AfterPointSelect = new EventEmitter<AfterChartPointSelectEventArgs<MJBaseChartComponent<TGeometry>>>();
    @Output() BeforeSeriesToggle = new EventEmitter<BeforeChartSeriesToggleEventArgs<MJBaseChartComponent<TGeometry>>>();
    @Output() AfterSeriesToggle = new EventEmitter<AfterChartSeriesToggleEventArgs<MJBaseChartComponent<TGeometry>>>();
    @Output() SeriesToggle = new EventEmitter<ChartSeriesToggleEvent>();

    protected get HeightValue(): number | 'fill' { return this.height.Value; }
    protected get AspectRatioValue(): number | null { return this.aspectRatio.Value; }

    /** Lets the host fill its parent (the frame measures that height); see Height. Needs no check, so it reads the raw binding. */
    @HostBinding('class.mj-chart-fill') protected get FillsParent(): boolean { return this.height.Raw === 'fill'; }
    public get AriaLabelText(): string { return this.ariaLabel || 'Chart'; }

    public OnPointerMove(event: PointerEvent): void {
        // Ignore touch moves so a scroll or drag gesture neither moves nor dismisses the value the first tap showed
        // (a miss goes through Leave(), which would also clear the armed point). Otherwise the second tap's target
        // would be ambiguous: it could emit a value the user is no longer looking at.
        if (PointerKindOf(event) === 'touch') {
            return;
        }
        const p = LocalPoint(event);
        this.Controller.PointerMove(p.X, p.Y);
    }

    public OnPointerLeave(event: PointerEvent): void {
        this.Controller.PointerLeave(PointerKindOf(event));
    }

    public OnPointerUp(event: PointerEvent): void {
        const p = LocalPoint(event);
        this.emitIfAny(this.Controller.PointerUp(p.X, p.Y, PointerKindOf(event)));
    }

    public OnClick(event: MouseEvent): void {
        const p = LocalPoint(event);
        this.emitIfAny(this.Controller.Click(p.X, p.Y));
    }

    public OnKeyCommand(key: ChartFrameKey): void {
        this.emitIfAny(this.Controller.Key(key));
    }

    protected IsSeriesHidden(name: string): boolean {
        if (this.hiddenSeries.length === 0) {
            return false;
        }
        const needle = name.trim().toLowerCase();
        return this.hiddenSeries.some((h) => h.trim().toLowerCase() === needle);
    }

    /** Forces layout & view recomputation. */
    public Refresh(): void {
        this.Controller.MarkDirty();
    }

    /** Clears active keyboard/hover selection and dismisses any open tooltip. */
    public ClearActive(): void {
        this.Controller.Interaction.Reset();
        this.Controller.MarkDirty();
    }

    /** Programmatically selects and activates the point at `index` in the current view. */
    public SelectPointAt(index: number): boolean {
        const points = this.Controller.View.Points;
        const target = points[index];
        if (!target) {
            return false;
        }
        this.Controller.Interaction.Navigate(target);
        this.emitIfAny(target);
        this.cdr.markForCheck();
        return true;
    }

    /** Updates the list of hidden series names and recomputes layout. */
    public SetHiddenSeries(series: ReadonlyArray<string>): void {
        this.hiddenSeries = [...series];
        this.Controller.MarkDirty();
    }

    /** Exports the chart's accessible data table as formula-neutralized CSV. */
    public ExportCsv(): string {
        const table = this.Controller.View.Table;
        if (!table) {
            return '';
        }
        const esc = (v: string): string => {
            const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
            return `"${safe.replace(/"/g, '""')}"`;
        };
        const header = [esc(table.Caption || 'Category'), ...table.ColumnHeaders.map(esc)].join(',');
        const rows = table.Rows.map((row) => [esc(row.Header), ...row.Cells.map(esc)].join(','));
        return [header, ...rows].join('\n');
    }

    /** Captures serializable chart display state. */
    public GetState(): ChartViewState {
        return {
            HiddenSeries: [...this.hiddenSeries],
            ShowLegend: this.ShowLegend,
            ShowDataLabels: this.showDataLabels,
            ShowTooltip: this.ShowTooltip,
        };
    }

    /** Restores serializable chart display state. */
    public ApplyState(state: Partial<ChartViewState>): void {
        if (state.HiddenSeries !== undefined) this.hiddenSeries = [...state.HiddenSeries];
        if (state.ShowLegend !== undefined) this.ShowLegend = state.ShowLegend;
        if (state.ShowDataLabels !== undefined) this.showDataLabels = state.ShowDataLabels;
        if (state.ShowTooltip !== undefined) this.ShowTooltip = state.ShowTooltip;
        this.Controller.MarkDirty();
    }

    protected EmitLegendToggle(item: LegendItem, seriesIndex: number): void {
        const nextVisible = Boolean(item.Muted);
        const before = new BeforeChartSeriesToggleEventArgs(item.Label, seriesIndex, nextVisible, this);
        this.BeforeSeriesToggle.emit(before);
        if (before.Cancel) {
            return;
        }
        this.AfterSeriesToggle.emit(new AfterChartSeriesToggleEventArgs(item.Label, seriesIndex, nextVisible, this));
        this.SeriesToggle.emit({
            SeriesName: item.Label,
            SeriesIndex: seriesIndex,
            Visible: nextVisible,
        });
    }

    public ngOnDestroy(): void {
        this.Controller.Destroy();
    }

    /** e.g. `bar chart "Revenue"` — prefixes every log line. */
    protected Context(): string {
        return ChartContext(this.ChartKind, this.ariaLabel);
    }

    private emitIfAny(point: ActivePoint | null): void {
        if (point === null) {
            return;
        }
        const before = new BeforeChartPointSelectEventArgs(point.SeriesIndex, point.CategoryIndex, this.ChartKind, this);
        this.BeforePointSelect.emit(before);
        if (before.Cancel) {
            return;
        }
        this.EmitPoint(point);
        this.AfterPointSelect.emit(new AfterChartPointSelectEventArgs(point.SeriesIndex, point.CategoryIndex, this.ChartKind, this));
    }
}
