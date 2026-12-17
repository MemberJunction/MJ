import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { IMetadataProvider, RunView } from '@memberjunction/core';
import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDMap } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import {
    BuildIntervalChart,
    BuildVariantColorIndexMap,
    FormatPercent,
    INTERVAL_CHART_WIDTH,
    IntervalChartGeometry,
    LoadSplitTestAnalyticsData,
    SplitTestAnalytics,
    VariantMetrics,
} from '@memberjunction/ng-pages';
import { NavigationService } from '@memberjunction/ng-shared';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJIconComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { OpenInWebStudio, ResolveMaxSetting, WidgetErrorMessage } from './web-studio-widget-helpers';

/** Registered ClassFactory key for {@link WebStudioSplitTestsWidgetComponent}. */
export const WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS = 'WebStudioSplitTestsWidget';

/** Default maximum number of split-test cards rendered inside {@link WebStudioSplitTestsWidgetComponent}. */
const DEFAULT_MAX_TESTS = 3; // Each card carries a chart, so 3 keeps a half-width Home tile scannable

/** Row height of the compact credible-interval chart (SVG units = CSS px). */
export const WIDGET_INTERVAL_ROW_HEIGHT = 26; // dot (r=5) + ±6 caps + the 10px point label, tighter than the dashboard's 38

/** Upper bound on one compact interval chart's height. */
export const MAX_WIDGET_INTERVAL_CHART_HEIGHT = 200; // ~6 arms at 26px plus axis padding; many-arm tests compress rows instead

/** Entities {@link LoadSplitTestAnalyticsData} reads; analytics are skipped when any is absent. */
const ANALYTICS_ENTITIES: readonly string[] = [
    'MJ: Split Test Variants',
    'MJ: Split Test Goals',
    'MJ: Split Test Snapshots',
    'MJ: Split Test Assignments',
    'MJ: Engagement Events',
];

/** Tone of a badge in a split-test card. */
export type WebStudioSplitTestTone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

/** Display model for one split-test card rendered in {@link WebStudioSplitTestsWidgetComponent}. */
export interface WebStudioSplitTestCard {
    ID: string;
    Name: string;
    Status: MJSplitTestEntity['Status'];
    StatusTone: WebStudioSplitTestTone;
    LeadingKey: string | null;
    LiftLabel: string;
    ProbBestLabel: string;
    GuardrailLabel: string;
    GuardrailTone: WebStudioSplitTestTone;
    GuardrailsHealthy: boolean | null;
    Note: string | null;
    Chart: IntervalChartGeometry | null;
}

/** Per-card analytics kept so charts can be rebuilt when the measured width changes. */
interface CardSource {
    Analytics: SplitTestAnalytics | null;
    ColorMap: UUIDMap<number>;
}

/**
 * Standalone compiled dashboard widget summarizing running split tests — leading arm, lift vs
 * control, P(best), guardrail health and a compact credible-interval chart laid out 1:1 at the
 * measured card width — on Home and Dashboard surfaces.
 */
@RegisterClass(BaseDashboardPart, 'WebStudioSplitTestsWidget')
@Component({
    standalone: true,
    selector: 'mj-web-studio-split-tests-widget',
    imports: [
        CommonModule,
        SharedGenericModule,
        MJSurfaceComponent,
        MJCardComponent,
        MJStatTileComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowLeadingDirective,
        MJRowContentDirective,
        MJRowTrailingDirective,
        MJIconComponent,
    ],
    templateUrl: './web-studio-split-tests-widget.component.html',
    styleUrls: ['./web-studio-split-tests-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WebStudioSplitTestsWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS,
        {
            Title: 'Split Tests',
            Description: 'Running split tests with leading arm, lift, probability of being best, guardrail health, and credible intervals.',
            Icon: 'fa-solid fa-flask',
            SupportedSurfaces: ['home', 'dashboard'],
            Category: 'Web Studio',
            SelfHeaded: false,
            DefaultSizeClass: 'md',
            DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
            DefaultRowSpan: 3, // KPI strip plus up to 3 test cards, each with a compact interval chart
            Properties: [
                {
                    name: 'maxTests',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_TESTS,
                    description: 'Maximum number of split tests displayed.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Split Tests Settings',
                properties: {
                    maxTests: { type: 'number', title: 'Maximum split tests shown', default: DEFAULT_MAX_TESTS },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxTests: number = DEFAULT_MAX_TESTS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public RunningCount = 0;
    public HealthyGuardrailCount = 0;
    public AnalyzedCount = 0;
    public Cards: WebStudioSplitTestCard[] = [];
    /** Measured chart width in CSS px (= SVG units); the shared default until the host is measured. */
    public ChartWidth = INTERVAL_CHART_WIDTH;

    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });
    private cardSources: CardSource[] = [];
    private resizeObserver: ResizeObserver | null = null;
    private observedHost: HTMLElement | null = null;
    private loadGeneration = 0;
    private isDestroyed = false;

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    /** First chart host in the list; (re)observed whenever the `@if`/`@for` block recreates it. */
    @ViewChild('chartHost')
    set ChartHost(ref: ElementRef<HTMLElement> | undefined) {
        this.observeChartHost(ref?.nativeElement ?? null);
    }

    public get EffectiveMaxTests(): number {
        return ResolveMaxSetting(this, this.WidgetHostProps, 'maxTests', this.MaxTests);
    }

    public ViewBox(chart: IntervalChartGeometry): string {
        return `0 0 ${chart.Width} ${chart.Height}`;
    }

    protected override initialize(): void {
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    protected override cleanup(): void {
        this.isDestroyed = true;
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.observedHost = null;
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName('MJ: Split Tests')) {
            this.resetTests();
            return;
        }
        const generation = ++this.loadGeneration;
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.loadTests(provider, generation);
        } catch (err) {
            if (generation !== this.loadGeneration) return;
            this.ErrorMessage = WidgetErrorMessage(err instanceof Error ? err : String(err), 'Unable to load split tests.');
            this.resetTests();
        } finally {
            if (generation === this.loadGeneration) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    public OnOpenTest(card: WebStudioSplitTestCard): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Split Tests', QueryParams: { test: card.ID }, EntityName: 'MJ: Split Tests', RecordID: card.ID },
        );
    }

    private async loadTests(provider: IMetadataProvider, generation: number): Promise<void> {
        const result = await RunView.FromMetadataProvider(provider).RunView<MJSplitTestEntity>({
            EntityName: 'MJ: Split Tests',
            OrderBy: 'StartedAt DESC, Name',
            ResultType: 'entity_object',
        });
        if (!result.Success) throw new Error(result.ErrorMessage || 'Unable to load split tests.');
        const running = result.Results.filter(t => t.Status === 'Running');
        const chosen = (running.length > 0 ? running : result.Results).slice(0, this.EffectiveMaxTests);
        const canAnalyze = ANALYTICS_ENTITIES.every(name => Boolean(provider.EntityByName(name)));
        const analyses = await Promise.all(chosen.map(test => loadAnalytics(provider, test, canAnalyze)));
        if (generation !== this.loadGeneration) return;
        this.RunningCount = running.length;
        this.applyCards(chosen, analyses);
    }

    private applyCards(tests: readonly MJSplitTestEntity[], analyses: readonly AnalyticsOutcome[]): void {
        this.cardSources = analyses.map(a => ({
            Analytics: a.Analytics,
            ColorMap: a.Analytics ? BuildVariantColorIndexMap(a.Analytics.Variants) : new UUIDMap<number>(),
        }));
        this.Cards = tests.map((test, i) => toCard(test, analyses[i]));
        const analyzed = analyses.filter(a => a.Analytics != null);
        this.AnalyzedCount = analyzed.length;
        this.HealthyGuardrailCount = analyzed.filter(a => a.Analytics?.GuardrailsHealthy).length;
        this.rebuildCharts();
    }

    /** Lays every card's interval chart out at the current measured width (height depends only on arm count). */
    private rebuildCharts(): void {
        this.Cards = this.Cards.map((card, i) => {
            const source = this.cardSources[i];
            const chart = source?.Analytics
                ? BuildIntervalChart(source.Analytics.Variants, source.ColorMap, {
                      Width: this.ChartWidth,
                      RowHeight: WIDGET_INTERVAL_ROW_HEIGHT,
                      MaxHeight: MAX_WIDGET_INTERVAL_CHART_HEIGHT,
                  })
                : null;
            return { ...card, Chart: chart };
        });
    }

    private observeChartHost(host: HTMLElement | null): void {
        if (host === this.observedHost) return;
        this.resizeObserver?.disconnect();
        this.observedHost = host;
        if (!host || typeof ResizeObserver === 'undefined' || this.isDestroyed) return;
        if (!this.resizeObserver) {
            this.resizeObserver = new ResizeObserver(entries => this.onChartHostResize(entries));
        }
        this.resizeObserver.observe(host);
    }

    private onChartHostResize(entries: readonly ResizeObserverEntry[]): void {
        const width = Math.round(entries[0]?.contentRect.width ?? 0);
        if (width < 1 || width === this.ChartWidth || this.isDestroyed) return;
        this.ChartWidth = width;
        this.rebuildCharts();
        this.cdr.markForCheck();
        this.cdr.detectChanges();
    }

    private resetTests(): void {
        this.RunningCount = 0;
        this.HealthyGuardrailCount = 0;
        this.AnalyzedCount = 0;
        this.Cards = [];
        this.cardSources = [];
        this.cdr.markForCheck();
    }
}

/** Analytics for one test, or the reason it is unavailable. */
interface AnalyticsOutcome {
    Analytics: SplitTestAnalytics | null;
    Note: string | null;
}

async function loadAnalytics(provider: IMetadataProvider, test: MJSplitTestEntity, canAnalyze: boolean): Promise<AnalyticsOutcome> {
    if (!canAnalyze) return { Analytics: null, Note: 'Analytics unavailable.' };
    try {
        const analytics = await LoadSplitTestAnalyticsData(provider, test);
        return { Analytics: analytics, Note: analytics.DataNote ?? (analytics.Variants.length === 0 ? 'No variants yet.' : null) };
    } catch (err) {
        return { Analytics: null, Note: WidgetErrorMessage(err instanceof Error ? err : String(err), 'Analytics failed to load.') };
    }
}

/** The arm to headline: the recommended winner, else the highest P(best), else the highest rate. */
function leadingArm(analytics: SplitTestAnalytics | null): VariantMetrics | null {
    if (!analytics) return null;
    if (analytics.RecommendedWinner) return analytics.RecommendedWinner;
    const arms = analytics.Variants.filter(v => !v.IsHoldout);
    if (arms.length === 0) return null;
    const score = (v: VariantMetrics): number => v.ProbBeatBest ?? v.ConversionRate;
    return arms.reduce((best, v) => (score(v) > score(best) ? v : best), arms[0]);
}

function liftLabel(arm: VariantMetrics | null): string {
    if (!arm) return '—';
    if (arm.IsControl) return 'Control';
    if (arm.LiftVsControl == null) return '—';
    const sign = arm.LiftVsControl > 0 ? '+' : '';
    return `${sign}${FormatPercent(arm.LiftVsControl)}`;
}

function guardrailBadge(analytics: SplitTestAnalytics | null): Pick<WebStudioSplitTestCard, 'GuardrailLabel' | 'GuardrailTone' | 'GuardrailsHealthy'> {
    if (!analytics) return { GuardrailLabel: 'No data', GuardrailTone: 'neutral', GuardrailsHealthy: null };
    if (analytics.Guardrails.length === 0) return { GuardrailLabel: 'No guardrails', GuardrailTone: 'neutral', GuardrailsHealthy: true };
    return analytics.GuardrailsHealthy
        ? { GuardrailLabel: 'Guardrails healthy', GuardrailTone: 'success', GuardrailsHealthy: true }
        : { GuardrailLabel: 'Guardrail breached', GuardrailTone: 'error', GuardrailsHealthy: false };
}

function statusTone(status: MJSplitTestEntity['Status']): WebStudioSplitTestTone {
    switch (status) {
        case 'Running':
            return 'info';
        case 'Completed':
        case 'Promoted':
            return 'success';
        case 'Paused':
        case 'Scheduled':
            return 'warning';
        case 'Killed':
            return 'error';
        default:
            return 'neutral';
    }
}

function toCard(test: MJSplitTestEntity, outcome: AnalyticsOutcome): WebStudioSplitTestCard {
    const arm = leadingArm(outcome.Analytics);
    return {
        ID: test.ID,
        Name: test.Name,
        Status: test.Status,
        StatusTone: statusTone(test.Status),
        LeadingKey: arm?.VariantKey ?? null,
        LiftLabel: liftLabel(arm),
        ProbBestLabel: FormatPercent(arm?.ProbBeatBest),
        ...guardrailBadge(outcome.Analytics),
        Note: outcome.Note,
        Chart: null,
    };
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'WebStudioSplitTestsWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadWebStudioSplitTestsWidget(): void {
    void WebStudioSplitTestsWidgetComponent;
}
