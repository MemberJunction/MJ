import {
    AfterViewInit,
    ChangeDetectorRef,
    Directive,
    ElementRef,
    EventEmitter,
    HostBinding,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import type { ChartViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import {
    MJChartController,
    type AfterChartPointSelectEventArgs as L1AfterChartPointSelectEventArgs,
    type AfterSeriesToggleEventArgs as L1AfterSeriesToggleEventArgs,
    type BeforeChartPointSelectEventArgs as L1BeforeChartPointSelectEventArgs,
    type BeforeSeriesToggleEventArgs as L1BeforeSeriesToggleEventArgs,
    type ChartVariant,
} from '@memberjunction/display-core/dom';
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

const DEFAULT_HEIGHT_PX = 300; // Default chart height when Height input is omitted
const MIN_HEIGHT_PX = 120; // Minimum legible chart height in pixels
const MIN_ASPECT_RATIO = 0.25; // Narrowest supported aspect ratio
const MAX_ASPECT_RATIO = 8; // Widest supported aspect ratio

export const L1_CHART_HOST_TEMPLATE = `<div #l1Host class="mj-ng-l1-host"></div>`;
export const L1_CHART_HOST_STYLES: string[] = [
    `
        :host {
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            min-width: 0;
            min-height: 0;
        }
        .mj-ng-l1-host {
            flex: 1 1 auto;
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            min-width: 0;
            min-height: 0;
        }
    `,
];

/**
 * Shared pure-containment base class for all `@memberjunction/ng-charts` L1A widgets.
 * Mounts `@memberjunction/display-core/dom` `MJChartController` into `<div #l1Host>`,
 * bridges `@Input()` setters to `controller.Update(...)`, bridges L1 `Before*`/`After*`
 * events synchronously to Angular `@Output()` emitters (honoring `Cancel`/`CancelReason`),
 * and destroys the controller deterministically in `ngOnDestroy()`.
 */
@Directive()
export abstract class MJBaseChartComponent implements AfterViewInit, OnDestroy {
    protected readonly cdr = inject(ChangeDetectorRef);

    @ViewChild('l1Host', { static: true })
    private l1Host?: ElementRef<HTMLDivElement>;

    protected abstract readonly ChartKind: string;
    protected abstract ResolveChartVariant(): ChartVariant;
    protected abstract BuildL1Records(): DisplayRecord[];
    protected abstract BuildL1Config(): ChartViewConfigSpec;
    protected abstract ResolveSeriesNames(): string[];
    protected abstract ResolvePointIndices(category: string, seriesName: string): { SeriesIndex: number; PointIndex: number };
    protected abstract EmitDomainPoint(category: string, seriesName: string, value: number | null): void;
    protected abstract ResolvePointForIndex(index: number): { Category: string; SeriesName: string; Value: number | null } | null;

    private _height: number | 'fill' = DEFAULT_HEIGHT_PX;
    private _aspectRatio: number | null = null;
    protected formatter: ChartValueFormatter = DefaultValueFormatter;
    protected ariaLabel: string = '';
    protected hiddenSeries: ReadonlyArray<string> = [];
    protected showDataLabels: boolean = false;
    protected _showLegend: boolean = true;
    protected _showTooltip: boolean = true;
    protected _interactiveLegend: boolean = false;
    protected _emptyMessage: string = 'No data';
    protected _config?: Partial<ChartViewConfigSpec>;

    private controller: MJChartController | null = null;

    /** Underlying pure L1 `MJChartController` instance once mounted. */
    public get Controller(): MJChartController | null {
        return this.controller;
    }

    @Input()
    public set Height(value: number | 'fill' | null | undefined) {
        if (value === 'fill') {
            this._height = 'fill';
        } else if (typeof value === 'number' && Number.isFinite(value)) {
            this._height = Math.max(MIN_HEIGHT_PX, value);
        } else {
            this._height = DEFAULT_HEIGHT_PX;
        }
    }
    public get Height(): number | 'fill' {
        return this._height;
    }

    @Input()
    public set AspectRatio(value: number | null | undefined) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            this._aspectRatio = Math.max(MIN_ASPECT_RATIO, Math.min(MAX_ASPECT_RATIO, value));
        } else {
            this._aspectRatio = null;
        }
    }
    public get AspectRatio(): number | null {
        return this._aspectRatio;
    }

    @Input()
    public set ValueFormatter(value: ChartValueFormatter | null | undefined) {
        this.formatter = value ?? DefaultValueFormatter;
    }
    public get ValueFormatter(): ChartValueFormatter {
        return this.formatter;
    }

    
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.SyncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.SyncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.SyncController();
  }

  @Input()
    public set AriaLabel(value: string | null | undefined) {
        this.ariaLabel = value ?? '';
        this.SyncController();
    }
    public get AriaLabel(): string {
        return this.ariaLabel;
    }

    @Input()
    public set ShowLegend(value: boolean) {
        this._showLegend = Boolean(value);
        this.SyncController();
    }
    public get ShowLegend(): boolean {
        return this._showLegend;
    }

    @Input()
    public set ShowTooltip(value: boolean) {
        this._showTooltip = Boolean(value);
    }
    public get ShowTooltip(): boolean {
        return this._showTooltip;
    }

    @Input()
    public set InteractiveLegend(value: boolean) {
        this._interactiveLegend = Boolean(value);
    }
    public get InteractiveLegend(): boolean {
        return this._interactiveLegend;
    }

    @Input()
    public set EmptyMessage(value: string) {
        this._emptyMessage = value || 'No data';
        this.SyncController();
    }
    public get EmptyMessage(): string {
        return this._emptyMessage;
    }

    @Input()
    public set ShowDataLabels(value: boolean | null | undefined) {
        this.showDataLabels = Boolean(value);
        this.SyncController();
    }
    public get ShowDataLabels(): boolean {
        return this.showDataLabels;
    }

    @Input()
    public set HiddenSeries(value: ReadonlyArray<string> | null | undefined) {
        this.hiddenSeries = value ? [...value] : [];
        this.SyncController();
    }
    public get HiddenSeries(): ReadonlyArray<string> {
        return this.hiddenSeries;
    }

    @Input()
    public set Config(value: Partial<ChartViewConfigSpec> | undefined) {
        this._config = value;
        this.SyncController();
    }
    public get Config(): Partial<ChartViewConfigSpec> | undefined {
        return this._config;
    }

    @Output() BeforePointSelect = new EventEmitter<BeforeChartPointSelectEventArgs<MJBaseChartComponent>>();
    @Output() AfterPointSelect = new EventEmitter<AfterChartPointSelectEventArgs<MJBaseChartComponent>>();
    @Output() BeforeSeriesToggle = new EventEmitter<BeforeChartSeriesToggleEventArgs<MJBaseChartComponent>>();
    @Output() AfterSeriesToggle = new EventEmitter<AfterChartSeriesToggleEventArgs<MJBaseChartComponent>>();
    @Output() SeriesToggle = new EventEmitter<ChartSeriesToggleEvent>();

    @HostBinding('style.height')
    public get HostHeightStyle(): string | null {
        if (this._aspectRatio !== null) return null;
        return this._height === 'fill' ? '100%' : `${this._height}px`;
    }

    @HostBinding('style.aspect-ratio')
    public get HostAspectRatioStyle(): string | null {
        return this._aspectRatio !== null ? String(this._aspectRatio) : null;
    }

    public get AriaLabelText(): string {
        return this.ariaLabel || 'Chart';
    }

    public ngAfterViewInit(): void {
        this.mountController();
    }

    public ngOnDestroy(): void {
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
    }

    // ---- Imperative Public API ----

    public Refresh(): void {
        this.SyncController();
        this.controller?.Refresh();
        this.cdr.markForCheck();
    }

    public ClearActive(): void {
        this.controller?.ClearSelection();
        this.cdr.markForCheck();
    }

    public SelectPointAt(index: number): boolean {
        const resolved = this.ResolvePointForIndex(index);
        if (!resolved) return false;
        if (this.controller && !this.controller.IsDestroyed) {
            return this.controller.SelectPoint(resolved.Category, resolved.SeriesName, resolved.Value);
        }
        return false;
    }

    public ToggleSeries(seriesName: string): boolean {
        if (this.controller && !this.controller.IsDestroyed) {
            return this.controller.ToggleSeries(seriesName);
        }
        return false;
    }

    public SetHiddenSeries(series: ReadonlyArray<string>): void {
        this.hiddenSeries = [...series];
        this.SyncController();
        this.cdr.markForCheck();
    }

    public ExportCsv(): string {
        return this.controller?.Export('csv') ?? '';
    }

    public GetState(): ChartViewState {
        return {
            HiddenSeries: [...this.hiddenSeries],
            ShowLegend: this._showLegend,
            ShowDataLabels: this.showDataLabels,
            ShowTooltip: this._showTooltip,
        };
    }

    public ApplyState(state: Partial<ChartViewState>): void {
        if (state.HiddenSeries !== undefined) this.hiddenSeries = [...state.HiddenSeries];
        if (state.ShowLegend !== undefined) this._showLegend = state.ShowLegend;
        if (state.ShowDataLabels !== undefined) this.showDataLabels = state.ShowDataLabels;
        if (state.ShowTooltip !== undefined) this._showTooltip = state.ShowTooltip;
        this.SyncController();
        this.cdr.markForCheck();
    }

    // ---- Pure L1 Containment Wiring ----

    protected SyncController(): void {
        if (!this.controller || this.controller.IsDestroyed) return;
        const variant = this.ResolveChartVariant();
        this.controller.ChartVariant = variant;
        this.controller.Update({
            Records: this.BuildL1Records(),
            Config: {
                ...(this._config ?? {}),
                ...this.BuildL1Config(),
                hiddenSeries: [...this.hiddenSeries],
                showDataLabels: this.showDataLabels,
            },
            AriaLabel: this.AriaLabelText,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            EmptyMessage: this._emptyMessage,
        });
    }

    private mountController(): void {
        const hostEl = this.l1Host?.nativeElement;
        if (!hostEl) return;

        const ctrl = new MJChartController({
            Container: hostEl,
            ChartVariant: this.ResolveChartVariant(),
            Records: this.BuildL1Records(),
            Config: {
                ...(this._config ?? {}),
                ...this.BuildL1Config(),
                hiddenSeries: [...this.hiddenSeries],
                showDataLabels: this.showDataLabels,
            },
            AriaLabel: this.AriaLabelText,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            EmptyMessage: this._emptyMessage,
        });
        this.controller = ctrl;

        ctrl.On('BeforeChartPointSelect', (l1Args: L1BeforeChartPointSelectEventArgs) => {
            const { SeriesIndex, PointIndex } = this.ResolvePointIndices(l1Args.Category, l1Args.SeriesName);
            const before = new BeforeChartPointSelectEventArgs<MJBaseChartComponent>(
                SeriesIndex,
                PointIndex,
                this.ChartKind,
                this,
            );
            this.BeforePointSelect.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterChartPointSelect', (l1Args: L1AfterChartPointSelectEventArgs) => {
            const { SeriesIndex, PointIndex } = this.ResolvePointIndices(l1Args.Category, l1Args.SeriesName);
            this.AfterPointSelect.emit(
                new AfterChartPointSelectEventArgs<MJBaseChartComponent>(SeriesIndex, PointIndex, this.ChartKind, this),
            );
            this.EmitDomainPoint(l1Args.Category, l1Args.SeriesName, l1Args.Value);
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeSeriesToggle', (l1Args: L1BeforeSeriesToggleEventArgs) => {
            const names = this.ResolveSeriesNames();
            const seriesIndex = Math.max(0, names.indexOf(l1Args.SeriesName));
            const nextVisible = !l1Args.NextHidden;
            const before = new BeforeChartSeriesToggleEventArgs<MJBaseChartComponent>(
                l1Args.SeriesName,
                seriesIndex,
                nextVisible,
                this,
            );
            this.BeforeSeriesToggle.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterSeriesToggle', (l1Args: L1AfterSeriesToggleEventArgs) => {
            this.hiddenSeries = [...l1Args.HiddenSeries];
            const names = this.ResolveSeriesNames();
            const seriesIndex = Math.max(0, names.indexOf(l1Args.SeriesName));
            const visible = !l1Args.Hidden;
            this.AfterSeriesToggle.emit(
                new AfterChartSeriesToggleEventArgs<MJBaseChartComponent>(
                    l1Args.SeriesName,
                    seriesIndex,
                    visible,
                    this,
                ),
            );
            this.SeriesToggle.emit({ SeriesName: l1Args.SeriesName, SeriesIndex: seriesIndex, Visible: visible });
            this.cdr.markForCheck();
        });
    }
}
