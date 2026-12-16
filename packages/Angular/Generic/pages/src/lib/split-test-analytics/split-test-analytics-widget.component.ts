import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { IMetadataProvider, LogError } from '@memberjunction/core';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { SplitTestAnalytics, SplitTestRow, VariantMetrics } from '../split-test-analytics';
import { BuildIntervalChart, BuildLineChart, BuildVariantColorIndexMap, FormatPercent, IntervalChartGeometry, LineChartGeometry, SeriesIndexOf } from '../split-test-charts';
import { LoadSplitTestAnalyticsData } from '../split-test-data';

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
 */
@Component({
    standalone: true,
    selector: 'mj-split-test-analytics',
    imports: [DecimalPipe, MJButtonDirective, MJEmptyStateComponent, SharedGenericModule],
    templateUrl: './split-test-analytics-widget.component.html',
    styleUrls: ['./split-test-analytics-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SplitTestAnalyticsWidgetComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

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

    /** Show the "Open test" button in the Variants card header. */
    @Input() ShowOpenTestButton = false;

    /** Emitted when the user clicks "Open test". */
    @Output() OpenTestRequested = new EventEmitter<void>();
    /** Emitted when the user clicks Retry and the host owns loading (`AutoLoad` is false or `Analytics` is host-supplied). */
    @Output() RetryRequested = new EventEmitter<void>();
    /** Emitted after an `AutoLoad` load settles (null when it failed). Never emitted for a superseded load. */
    @Output() AnalyticsLoaded = new EventEmitter<SplitTestAnalytics | null>();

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

    ngOnDestroy(): void {
        this.destroyed = true;
        this.loadGeneration++;
        this.reconcileToken++;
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
        this.LineChart = a ? BuildLineChart(a.Series, this.colorIndexByVariant) : null;
        this.IntervalChart = a ? BuildIntervalChart(a.Variants, this.colorIndexByVariant) : null;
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
