import { DecimalPipe } from '@angular/common';
import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, NgZone, OnDestroy, OnInit, Output, ViewChild } from '@angular/core';
import { IMetadataProvider, LogError } from '@memberjunction/core';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { SplitTestAnalytics, SplitTestRow, VariantMetrics } from '../split-test-analytics';
import {
    BuildIntervalChart,
    BuildLineChart,
    BuildVariantColorIndexMap,
    FormatPercent,
    INTERVAL_CHART_WIDTH,
    IntervalChartGeometry,
    LINE_CHART_WIDTH,
    LineChartGeometry,
    SeriesIndexOf,
} from '../split-test-charts';
import { LoadSplitTestAnalyticsData } from '../split-test-data';

/** How the line and interval charts share the row: side by side, or one above the other full width. */
export type SplitTestChartLayout = 'split' | 'stacked';

/** A collapsible card of the widget. */
export type SplitTestAnalyticsPanel = 'variants' | 'line' | 'interval' | 'guardrails';

/** Every collapsible panel, in render order (collapsed lists are emitted in this order). */
export const SPLIT_TEST_ANALYTICS_PANELS: ReadonlyArray<SplitTestAnalyticsPanel> = ['variants', 'line', 'interval', 'guardrails'];

/** Per-instance counter so each widget's `aria-controls` ids are unique on the page. */
let nextSplitTestWidgetInstanceId = 0;

/**
 * `<mj-split-test-analytics>` — Bayesian A/B/n results for one `MJ: Split Tests` record (L2 widget):
 * KPI cards, the variants table, the cumulative conversion-rate line chart, the posterior 95%
 * credible-interval chart and guardrail goals. Built for multi-arm tests — up to 8 distinct
 * design-token series colors (wrapping beyond), de-collided chart end labels with leader lines,
 * and a wrapping legend.
 *
 * Two modes: a host passes `Analytics` it already computed (the Web Studio dashboard), or sets
 * `AutoLoad` and the widget loads + computes through `ProviderToUse` via
 * {@link LoadSplitTestAnalyticsData} (entity forms). Never navigates: "Open test" emits
 * `OpenTestRequested`, Retry emits `RetryRequested` when the host owns loading.
 *
 * Input reconciliation: every input setter (`Test`, `Analytics`, `AutoLoad`, `RefreshToken`) only
 * records state and schedules ONE microtask reconcile, so a host that sets several inputs in the
 * same turn triggers at most one load. A change of test identity, `AutoLoad`, or external-analytics
 * ownership advances `loadGeneration` (dropping any in-flight result) and clears the widget's own
 * loading / error / cached state. Loads are de-duplicated by `(provider, testID)`; `Reload()` and a
 * `RefreshToken` bump force a fresh one. `Provider` is a plain field on `BaseAngularComponent`
 * (an accessor override is a TS2610 error), so a provider swap is detected by identity: a result
 * whose provider is no longer `ProviderToUse` is discarded and the widget reloads through the new one.
 *
 * Responsive charts: each chart SVG sits in a measured wrapper; a `ResizeObserver` feeds the wrapper's
 * width into the chart builders so the SVG lays out 1:1 in CSS px (constant text size, bounded height)
 * at every viewport. The `@ViewChild` setters re-observe whenever a wrapper is re-created (layout
 * toggle, panel expand). Without `ResizeObserver` (SSR / jsdom) the fixed default widths are used.
 *
 * Presentation state is host-ownable: `ChartLayout` / `CollapsedPanels` are inputs, and every user
 * toggle emits `ChartLayoutChange` / `CollapsedPanelsChange` (two-way bindable) so hosts can persist them.
 */
@Component({
    standalone: true,
    selector: 'mj-split-test-analytics',
    imports: [DecimalPipe, MJButtonDirective, MJEmptyStateComponent, SharedGenericModule],
    templateUrl: './split-test-analytics-widget.component.html',
    styleUrls: ['./split-test-analytics-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SplitTestAnalyticsWidgetComponent extends BaseAngularComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly zone = inject(NgZone);

    private _test: SplitTestRow | null = null;
    private _analytics: SplitTestAnalytics | null = null;
    private _autoLoad = false;
    private _refreshToken = 0;
    private _loading = false;
    private _errorMessage: string | null = null;
    private loadedAnalytics: SplitTestAnalytics | null = null;
    private internalLoading = false;
    private internalError: string | null = null;
    /** Advanced whenever an in-flight internal load must no longer apply its result. */
    private loadGeneration = 0;
    /** Advanced per scheduled reconcile; only the latest queued microtask runs. */
    private reconcileToken = 0;
    /** `(provider, testID)` of the in-flight internal load, if any. */
    private inFlightKey: LoadKey | null = null;
    /** `(provider, testID)` the current internal result / error belongs to. */
    private loadedKey: LoadKey | null = null;
    /** Set by a `RefreshToken` bump: the next reconcile loads even when the key is unchanged. */
    private forceReload = false;
    private initialized = false;
    private destroyed = false;
    private colorIndexByVariant = new UUIDMap<number>();

    /** Measured width (CSS px = SVG units) of the line-chart wrapper; the default until measured. */
    private lineChartWidth = LINE_CHART_WIDTH;
    /** Measured width (CSS px = SVG units) of the interval-chart wrapper; the default until measured. */
    private intervalChartWidth = INTERVAL_CHART_WIDTH;
    private resizeObserver: ResizeObserver | null = null;
    private lineChartEl: HTMLElement | null = null;
    private intervalChartEl: HTMLElement | null = null;
    private _chartLayout: SplitTestChartLayout = 'split';
    private _collapsedPanels: ReadonlyArray<SplitTestAnalyticsPanel> = [];

    /** Unique prefix for this instance's panel-body ids (`aria-controls` targets). */
    public readonly InstanceId = `st-analytics-${++nextSplitTestWidgetInstanceId}`;

    /** Emitted with the new layout whenever the user (or `SetChartLayout`) changes it. */
    @Output() ChartLayoutChange = new EventEmitter<SplitTestChartLayout>();
    /** Emitted with the new collapsed-panel list (render order) whenever the user toggles a panel. */
    @Output() CollapsedPanelsChange = new EventEmitter<SplitTestAnalyticsPanel[]>();

    /** `split` = line and interval charts side by side (stacking in narrow containers); `stacked` = full width, one above the other. */
    @Input()
    set ChartLayout(value: SplitTestChartLayout | null) {
        this._chartLayout = value ?? 'split';
        this.cdr.markForCheck();
    }
    get ChartLayout(): SplitTestChartLayout {
        return this._chartLayout;
    }

    /** Panels rendered collapsed (header only). Bind two-way with `CollapsedPanelsChange` to persist. */
    @Input()
    set CollapsedPanels(value: ReadonlyArray<SplitTestAnalyticsPanel> | null) {
        this._collapsedPanels = value ?? [];
        this.cdr.markForCheck();
    }
    get CollapsedPanels(): ReadonlyArray<SplitTestAnalyticsPanel> {
        return this._collapsedPanels;
    }

    /** The line-chart wrapper; re-observed whenever it enters or leaves the DOM. */
    @ViewChild('lineChartContainer')
    set LineChartContainer(ref: ElementRef<HTMLElement> | undefined) {
        this.lineChartEl = this.swapObserved(this.lineChartEl, ref?.nativeElement ?? null);
    }

    /** The interval-chart wrapper; re-observed whenever it enters or leaves the DOM. */
    @ViewChild('intervalChartContainer')
    set IntervalChartContainer(ref: ElementRef<HTMLElement> | undefined) {
        this.intervalChartEl = this.swapObserved(this.intervalChartEl, ref?.nativeElement ?? null);
    }

    /** Show the "Open test" button in the Variants card header. */
    @Input() ShowOpenTestButton = false;

    /** Emitted when the user clicks "Open test". */
    @Output() OpenTestRequested = new EventEmitter<void>();
    /** Emitted when the user clicks Retry and the host owns loading (`AutoLoad` is false or `Analytics` is host-supplied). */
    @Output() RetryRequested = new EventEmitter<void>();
    /** Emitted after an `AutoLoad` load settles (null when it failed). Never emitted for a superseded load. */
    @Output() AnalyticsLoaded = new EventEmitter<SplitTestAnalytics | null>();

    /**
     * When true, each active arm shows a Drop button and each eliminated arm a Restore button. The
     * widget never mutates data: it emits `DropVariant` / `RestoreVariant` and the host confirms + saves.
     */
    @Input() CanManageVariants = false;
    /** Emitted with a variant ID when the user clicks Drop on an active arm. */
    @Output() DropVariant = new EventEmitter<string>();
    /** Emitted with a variant ID when the user clicks Restore on an eliminated arm. */
    @Output() RestoreVariant = new EventEmitter<string>();

    public LineChart: LineChartGeometry | null = null;
    public IntervalChart: IntervalChartGeometry | null = null;

    /** The split test whose results are shown. */
    @Input()
    set Test(value: SplitTestRow | null) {
        const changed = !UUIDsEqual(value?.ID ?? '', this._test?.ID ?? '');
        this._test = value;
        if (changed) {
            this.invalidateInternalLoad();
        }
        this.onInputChanged();
    }
    get Test(): SplitTestRow | null {
        return this._test;
    }

    /** Analytics computed by the host. When set, they are shown as-is and nothing is fetched. */
    @Input()
    set Analytics(value: SplitTestAnalytics | null) {
        const ownershipChanged = (value == null) !== (this._analytics == null);
        this._analytics = value;
        if (ownershipChanged) {
            this.invalidateInternalLoad();
        }
        this.onInputChanged();
    }
    get Analytics(): SplitTestAnalytics | null {
        return this._analytics;
    }

    /** When true and no external `Analytics` is given, the widget loads the test's rows itself. */
    @Input()
    set AutoLoad(value: boolean) {
        if (value === this._autoLoad) return;
        this._autoLoad = value;
        this.invalidateInternalLoad();
        this.onInputChanged();
    }
    get AutoLoad(): boolean {
        return this._autoLoad;
    }

    /** Bump to force a fresh `AutoLoad` load of the current test (e.g. after the record was saved). */
    @Input()
    set RefreshToken(value: number) {
        if (value === this._refreshToken) return;
        this._refreshToken = value;
        this.forceReload = true;
        this.onInputChanged();
    }
    get RefreshToken(): number {
        return this._refreshToken;
    }

    /** Host-driven loading flag (combined with the widget's own `AutoLoad` loading). */
    @Input()
    set Loading(value: boolean) {
        this._loading = value;
        this.cdr.markForCheck();
    }
    get Loading(): boolean {
        return this._loading || this.internalLoading;
    }

    /** Host-driven error (combined with the widget's own `AutoLoad` error). */
    @Input()
    set ErrorMessage(value: string | null) {
        this._errorMessage = value;
        this.cdr.markForCheck();
    }
    get ErrorMessage(): string | null {
        return this._errorMessage ?? this.internalError;
    }

    /** The analytics being displayed: the host's, else the widget's own `AutoLoad` result. */
    public get EffectiveAnalytics(): SplitTestAnalytics | null {
        const a = this._analytics ?? this.loadedAnalytics;
        return a && this._test && UUIDsEqual(a.TestID, this._test.ID) ? a : null;
    }

    ngOnInit(): void {
        this.initialized = true;
        this.reconcile();
    }

    ngAfterViewInit(): void {
        if (typeof ResizeObserver === 'undefined' || this.destroyed) return;
        this.resizeObserver = new ResizeObserver((entries) => this.onChartResize(entries));
        for (const el of [this.lineChartEl, this.intervalChartEl]) {
            if (el) this.resizeObserver.observe(el);
        }
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.loadGeneration++;
        this.reconcileToken++;
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
    }

    // ── Layout + collapsible panels ──────────────────────────────────────────────────────────

    /** True when `panel`'s body is collapsed. */
    public IsPanelCollapsed(panel: SplitTestAnalyticsPanel): boolean {
        return this._collapsedPanels.includes(panel);
    }

    /** Flips `panel` and emits the new collapsed list (render order) via `CollapsedPanelsChange`. */
    public TogglePanel(panel: SplitTestAnalyticsPanel): void {
        const collapse = !this.IsPanelCollapsed(panel);
        const next = SPLIT_TEST_ANALYTICS_PANELS.filter((p) => (p === panel ? collapse : this.IsPanelCollapsed(p)));
        this._collapsedPanels = next;
        this.CollapsedPanelsChange.emit([...next]);
        this.cdr.markForCheck();
    }

    /** The DOM id of `panel`'s collapsible body (its toggle button's `aria-controls` target). */
    public PanelBodyId(panel: SplitTestAnalyticsPanel): string {
        return `${this.InstanceId}-${panel}-body`;
    }

    /** Switches the chart layout; emits `ChartLayoutChange` only when it actually changes. */
    public SetChartLayout(layout: SplitTestChartLayout): void {
        if (layout === this._chartLayout) return;
        this._chartLayout = layout;
        this.ChartLayoutChange.emit(layout);
        this.cdr.markForCheck();
    }

    /** Flips between `split` and `stacked`. */
    public ToggleChartLayout(): void {
        this.SetChartLayout(this._chartLayout === 'split' ? 'stacked' : 'split');
    }

    // ── Chart sizing ─────────────────────────────────────────────────────────────────────────

    /** Moves observation from `previous` to `next` (either may be null); returns `next`. */
    private swapObserved(previous: HTMLElement | null, next: HTMLElement | null): HTMLElement | null {
        if (previous === next) return next;
        if (previous) this.resizeObserver?.unobserve(previous);
        if (next) this.resizeObserver?.observe(next);
        return next;
    }

    /** Applies measured wrapper widths (zero widths and sub-pixel changes ignored) and rebuilds the charts. */
    private onChartResize(entries: ReadonlyArray<ResizeObserverEntry>): void {
        if (this.destroyed) return;
        let changed = false;
        for (const entry of entries) {
            if (entry.target === this.lineChartEl) {
                changed = this.applyMeasuredWidth(entry.contentRect.width, this.lineChartWidth, (w) => (this.lineChartWidth = w)) || changed;
            } else if (entry.target === this.intervalChartEl) {
                changed = this.applyMeasuredWidth(entry.contentRect.width, this.intervalChartWidth, (w) => (this.intervalChartWidth = w)) || changed;
            }
        }
        if (!changed) return;
        this.zone.run(() => {
            this.rebuildCharts();
            this.cdr.markForCheck();
        });
    }

    /** Stores `measured` (rounded to whole px) via `store` when it is positive and differs from `current` by ≥ 1px. */
    private applyMeasuredWidth(measured: number, current: number, store: (width: number) => void): boolean {
        if (!(measured >= 1) || Math.abs(measured - current) < 1) return false;
        const rounded = Math.round(measured);
        if (rounded === current) return false;
        store(rounded);
        return true;
    }

    /** Reloads through `ProviderToUse` when the widget owns loading; otherwise asks the host (`RetryRequested`). */
    public async Reload(): Promise<void> {
        if (!this._autoLoad || this._analytics) {
            this.RetryRequested.emit();
            return;
        }
        const test = this._test;
        if (!test || this.destroyed) return;
        this.forceReload = false;
        await this.startLoad(this.ProviderToUse, test);
    }

    // ── View helpers ─────────────────────────────────────────────────────────────────────────

    /** Series color slot for the arm at `index` (wraps past 8 arms). */
    public SeriesIndex(index: number): number {
        return SeriesIndexOf(index);
    }

    /** Stable series color slot of a variant — the same slot the charts use for it, holdouts included. */
    public ColorIndexOf(variant: Pick<VariantMetrics, 'VariantID'>, index: number): number {
        return this.colorIndexByVariant.Get(variant.VariantID) ?? SeriesIndexOf(index);
    }

    public IsRecommendedWinner(variant: Pick<VariantMetrics, 'VariantID'>): boolean {
        const winner = this.EffectiveAnalytics?.RecommendedWinner;
        return !!winner && UUIDsEqual(winner.VariantID, variant.VariantID);
    }

    public get BurnInLabel(): string {
        const a = this.EffectiveAnalytics;
        const test = this._test;
        if (!a || !test) return '';
        return a.InBurnIn ? `burn-in · ${a.MinExposedPerArm.toLocaleString()} / ${test.MinSampleSizePerVariant.toLocaleString()} exposed per arm` : 'burn-in complete';
    }

    public Percent(value: number | null | undefined, digits = 1): string {
        return FormatPercent(value, digits);
    }

    public Lift(value: number | null): string {
        if (value == null) return '—';
        const pct = (value * 100).toFixed(1);
        return `${value >= 0 ? '+' : ''}${pct}%`;
    }

    /**
     * The allocation strategy label. The configured bandit algorithm is only in effect on a bandit
     * strategy (`Thompson Sampling` / `Upper Confidence Bound`); `Random` / `Stratified` tests ignore
     * it, so they show their `PartitionStrategy`.
     */
    public get EffectiveStrategyLabel(): string {
        const strategy = this._test?.PartitionStrategy ?? '';
        const isBandit = strategy === 'Thompson Sampling' || strategy === 'Upper Confidence Bound';
        return (isBandit ? this.EffectiveAnalytics?.BanditAlgorithm : null) ?? strategy;
    }

    // ── Arm management (Drop / Restore) ──────────────────────────────────────────────────────

    /** Arms still competing for traffic (non-holdout, non-eliminated). */
    public get ActiveNonHoldoutCount(): number {
        return (this.EffectiveAnalytics?.Variants ?? []).filter((v) => !v.IsHoldout && !v.Eliminated).length;
    }

    /** True when `v` may be dropped: management enabled, an active non-holdout arm, and not the last one. */
    public CanDropVariant(v: Pick<VariantMetrics, 'IsHoldout' | 'Eliminated'>): boolean {
        return this.CanManageVariants && !v.IsHoldout && !v.Eliminated && this.ActiveNonHoldoutCount > 1;
    }

    /** True when `v` may be restored: management enabled and an eliminated non-holdout arm. */
    public CanRestoreVariant(v: Pick<VariantMetrics, 'IsHoldout' | 'Eliminated'>): boolean {
        return this.CanManageVariants && v.Eliminated && !v.IsHoldout;
    }

    /** Human-readable explanation of why / when an arm was eliminated (badge tooltip). */
    public EliminationTooltip(v: Pick<VariantMetrics, 'EliminationReason' | 'EliminatedAt' | 'EliminationProbBeatBest'>): string {
        const parts = [v.EliminationReason === 'manual' ? 'Dropped manually' : v.EliminationReason === 'bayesian_prob_below_threshold' ? 'Eliminated automatically: P(best) fell below the elimination threshold' : 'Eliminated'];
        const at = v.EliminatedAt ? new Date(v.EliminatedAt) : null;
        if (at && Number.isFinite(at.getTime())) {
            parts.push(`on ${at.toLocaleString()}`);
        }
        if (v.EliminationProbBeatBest != null) {
            parts.push(`(P(best) was ${FormatPercent(v.EliminationProbBeatBest, 1)})`);
        }
        return `${parts.join(' ')}. It no longer receives traffic.`;
    }

    public OnDropVariant(variantID: string): void {
        this.DropVariant.emit(variantID);
    }

    public OnRestoreVariant(variantID: string): void {
        this.RestoreVariant.emit(variantID);
    }

    public OnOpenTest(): void {
        this.OpenTestRequested.emit();
    }

    public OnRetry(): void {
        void this.Reload();
    }

    // ── Input reconciliation ─────────────────────────────────────────────────────────────────

    /** Common setter tail: refresh the view now, reconcile loading once the current turn's inputs settle. */
    private onInputChanged(): void {
        this.rebuildCharts();
        this.cdr.markForCheck();
        this.scheduleReconcile();
    }

    /** Coalesces synchronous input updates into one reconcile on the next microtask. */
    private scheduleReconcile(): void {
        if (!this.initialized || this.destroyed) return;
        const token = ++this.reconcileToken;
        queueMicrotask(() => {
            if (this.destroyed || token !== this.reconcileToken) return;
            this.reconcile();
        });
    }

    /** Starts a load when the widget owns loading and the `(provider, test)` key is new (or a refresh was forced). */
    private reconcile(): void {
        this.rebuildCharts();
        this.cdr.markForCheck();
        const test = this._test;
        if (!this._autoLoad || this._analytics || !test) {
            this.forceReload = false;
            return;
        }
        const provider = this.ProviderToUse;
        const current = this.inFlightKey ?? this.loadedKey;
        if (!this.forceReload && current && sameLoadKey(current, provider, test.ID)) return;
        this.forceReload = false;
        void this.startLoad(provider, test);
    }

    /** Drops any in-flight internal load and every piece of internal loading / error / result state. */
    private invalidateInternalLoad(): void {
        this.loadGeneration++;
        this.inFlightKey = null;
        this.loadedKey = null;
        this.loadedAnalytics = null;
        this.internalLoading = false;
        this.internalError = null;
        this.forceReload = false;
    }

    /** One internal load; its result applies only if nothing superseded it while awaiting. */
    private async startLoad(provider: IMetadataProvider, test: SplitTestRow): Promise<void> {
        const generation = ++this.loadGeneration;
        this.inFlightKey = { Provider: provider, TestID: test.ID };
        this.internalLoading = true;
        this.internalError = null;
        this.cdr.markForCheck();
        let result: SplitTestAnalytics | null = null;
        let error: string | null = null;
        try {
            result = await LoadSplitTestAnalyticsData(provider, test);
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        }
        if (this.destroyed || generation !== this.loadGeneration) return;
        this.inFlightKey = null;
        if (provider !== this.ProviderToUse) {
            this.discardForProviderSwap();
            return;
        }
        this.applyLoadResult({ Provider: provider, TestID: test.ID }, result, error);
    }

    /** The host swapped `Provider` mid-load: drop the old provider's result and load through the new one. */
    private discardForProviderSwap(): void {
        this.internalLoading = false;
        this.loadedKey = null;
        this.loadedAnalytics = null;
        this.forceReload = true;
        this.reconcile();
    }

    private applyLoadResult(key: LoadKey, result: SplitTestAnalytics | null, error: string | null): void {
        this.loadedKey = key;
        this.internalLoading = false;
        this.internalError = error;
        if (error) {
            LogError(`SplitTestAnalyticsWidget: ${error}`);
        }
        this.loadedAnalytics = result;
        this.rebuildCharts();
        this.AnalyticsLoaded.emit(result);
        this.cdr.markForCheck();
    }

    private rebuildCharts(): void {
        const a = this.EffectiveAnalytics;
        this.colorIndexByVariant = a ? BuildVariantColorIndexMap(a.Variants) : new UUIDMap<number>();
        this.LineChart = a ? BuildLineChart(a.Series, this.colorIndexByVariant, { Width: this.lineChartWidth }) : null;
        this.IntervalChart = a ? BuildIntervalChart(a.Variants, this.colorIndexByVariant, { Width: this.intervalChartWidth }) : null;
    }
}

/** Identity of one internal load: the provider instance and the test it was issued for. */
interface LoadKey {
    Provider: IMetadataProvider;
    TestID: string;
}

function sameLoadKey(key: LoadKey, provider: IMetadataProvider, testID: string): boolean {
    return key.Provider === provider && UUIDsEqual(key.TestID, testID);
}
