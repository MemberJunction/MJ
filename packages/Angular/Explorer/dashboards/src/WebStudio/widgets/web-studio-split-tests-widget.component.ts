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
    LoadSplitTestSummaryData,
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
import { WebStudioWidgetBase } from './web-studio-widget-base';
import { OpenInWebStudio, ResolveMaxSetting, WidgetErrorMessage } from './web-studio-widget-helpers';
import {
    GuardrailPresentationState,
    GuardrailStateOf,
    LeadingArmOf,
    SummarizeGuardrailKpi,
} from './web-studio-widget-summaries';

/** Registered ClassFactory key for {@link WebStudioSplitTestsWidgetComponent}. */
export const WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS = 'WebStudioSplitTestsWidget';

/** Default maximum number of split-test cards rendered inside {@link WebStudioSplitTestsWidgetComponent}. */
const DEFAULT_MAX_TESTS = 3; // Each card carries a chart, so 3 keeps a half-width Home tile scannable

/** Row height of the compact credible-interval chart (SVG units = CSS px). */
export const WIDGET_INTERVAL_ROW_HEIGHT = 26; // dot (r=5) + ±6 caps + the 10px point label, tighter than the dashboard's 38

/** Font size (px) of the compact chart's arm labels — must match `.wst-arm-label` so truncation fits the gutter. */
export const WIDGET_ARM_LABEL_FONT_SIZE = 11; // one step smaller than the dashboard's 12px labels for the compact card

/** Gap (px) between an arm label's right edge and the plot. */
export const WIDGET_ARM_LABEL_OFFSET = 8; // tighter than the dashboard's 12px to give the compact gutter more label room

/** Upper bound on one compact interval chart's height. */
export const MAX_WIDGET_INTERVAL_CHART_HEIGHT = 200; // ~6 arms at 26px plus axis padding; many-arm tests compress rows instead

/** Entities {@link LoadSplitTestSummaryData} may read; analytics are skipped when any is absent. */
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
    GuardrailState: GuardrailPresentationState;
    GuardrailLabel: string;
    GuardrailTone: WebStudioSplitTestTone;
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
export class WebStudioSplitTestsWidgetComponent extends WebStudioWidgetBase {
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
    /** Tests whose evaluable guardrails are all within limit. */
    public HealthyGuardrailCount = 0;
    /** Tests whose guardrails had enough data to evaluate (insufficient / unconfigured tests excluded). */
    public EvaluableGuardrailCount = 0;
    public Cards: WebStudioSplitTestCard[] = [];
    /** Measured chart width in CSS px (= SVG units); the shared default until the host is measured. */
    public ChartWidth = INTERVAL_CHART_WIDTH;

    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });
    private cardSources: CardSource[] = [];
    private resizeObserver: ResizeObserver | null = null;
    private observedHost: HTMLElement | null = null;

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

    /** True when at least one shown test has guardrails with enough data to judge. */
    public get HasEvaluableGuardrails(): boolean {
        return this.EvaluableGuardrailCount > 0;
    }

    public get AllGuardrailsHealthy(): boolean {
        return this.HasEvaluableGuardrails && this.HealthyGuardrailCount === this.EvaluableGuardrailCount;
    }

    protected override cleanup(): void {
        super.cleanup();
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.observedHost = null;
    }

    public async loadContent(): Promise<void> {
        await this.RunLoad({
            RequiredEntity: 'MJ: Split Tests',
            Fetch: provider => this.fetchTests(provider, this.EffectiveMaxTests),
            Apply: data => this.applyCards(data),
            Reset: () => this.resetTests(),
            ErrorFallback: 'Unable to load split tests.',
        });
    }

    public OnOpenTest(card: WebStudioSplitTestCard): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Split Tests', QueryParams: { test: card.ID }, EntityName: 'MJ: Split Tests', RecordID: card.ID },
        );
    }

    /** Loads the tests, then a snapshot-first summary for each shown test (live scans only when snapshots are missing). */
    private async fetchTests(provider: IMetadataProvider, maxTests: number): Promise<SplitTestsWidgetData> {
        const result = await RunView.FromMetadataProvider(provider).RunView<MJSplitTestEntity>({
            EntityName: 'MJ: Split Tests',
            OrderBy: 'StartedAt DESC, Name',
            ResultType: 'entity_object',
        });
        if (!result.Success) throw new Error(result.ErrorMessage || 'Unable to load split tests.');
        const running = result.Results.filter(t => t.Status === 'Running');
        const chosen = (running.length > 0 ? running : result.Results).slice(0, maxTests);
        const canAnalyze = ANALYTICS_ENTITIES.every(name => Boolean(provider.EntityByName(name)));
        const analyses = await Promise.all(chosen.map(test => loadAnalytics(provider, test, canAnalyze)));
        return { RunningCount: running.length, Tests: chosen, Analyses: analyses };
    }

    private applyCards(data: SplitTestsWidgetData): void {
        this.RunningCount = data.RunningCount;
        this.cardSources = data.Analyses.map(a => ({
            Analytics: a.Analytics,
            ColorMap: a.Analytics ? BuildVariantColorIndexMap(a.Analytics.Variants) : new UUIDMap<number>(),
        }));
        this.Cards = data.Tests.map((test, i) => toCard(test, data.Analyses[i]));
        const kpi = SummarizeGuardrailKpi(this.Cards.map(c => c.GuardrailState));
        this.HealthyGuardrailCount = kpi.HealthyCount;
        this.EvaluableGuardrailCount = kpi.EvaluableCount;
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
                      LabelFontSize: WIDGET_ARM_LABEL_FONT_SIZE,
                      LabelOffset: WIDGET_ARM_LABEL_OFFSET,
                  })
                : null;
            return { ...card, Chart: chart };
        });
    }

    private observeChartHost(host: HTMLElement | null): void {
        if (host === this.observedHost) return;
        this.resizeObserver?.disconnect();
        this.observedHost = host;
        if (!host || typeof ResizeObserver === 'undefined' || this.IsDestroyed) return;
        if (!this.resizeObserver) {
            this.resizeObserver = new ResizeObserver(entries => this.onChartHostResize(entries));
        }
        this.resizeObserver.observe(host);
    }

    private onChartHostResize(entries: readonly ResizeObserverEntry[]): void {
        const width = Math.round(entries[0]?.contentRect.width ?? 0);
        if (width < 1 || width === this.ChartWidth || this.IsDestroyed) return;
        this.ChartWidth = width;
        this.rebuildCharts();
        this.cdr.markForCheck();
        this.cdr.detectChanges();
    }

    private resetTests(): void {
        this.RunningCount = 0;
        this.HealthyGuardrailCount = 0;
        this.EvaluableGuardrailCount = 0;
        this.Cards = [];
        this.cardSources = [];
    }
}

/** One load's result: the running count, the shown tests and their analytics (same order). */
interface SplitTestsWidgetData {
    RunningCount: number;
    Tests: MJSplitTestEntity[];
    Analyses: AnalyticsOutcome[];
}

/** Analytics for one test, or the reason it is unavailable. */
interface AnalyticsOutcome {
    Analytics: SplitTestAnalytics | null;
    Note: string | null;
}

async function loadAnalytics(provider: IMetadataProvider, test: MJSplitTestEntity, canAnalyze: boolean): Promise<AnalyticsOutcome> {
    if (!canAnalyze) return { Analytics: null, Note: 'Analytics unavailable.' };
    try {
        const analytics = await LoadSplitTestSummaryData(provider, test);
        return { Analytics: analytics, Note: analytics.DataNote ?? (analytics.Variants.length === 0 ? 'No variants yet.' : null) };
    } catch (err) {
        return { Analytics: null, Note: WidgetErrorMessage(err instanceof Error ? err : String(err), 'Analytics failed to load.') };
    }
}

function liftLabel(arm: VariantMetrics | null): string {
    if (!arm) return '—';
    if (arm.IsControl) return 'Control';
    if (arm.LiftVsControl == null) return '—';
    const sign = arm.LiftVsControl > 0 ? '+' : '';
    return `${sign}${FormatPercent(arm.LiftVsControl)}`;
}

/** Badge copy + tone for each guardrail presentation state. */
const GUARDRAIL_BADGES: Record<GuardrailPresentationState, Pick<WebStudioSplitTestCard, 'GuardrailLabel' | 'GuardrailTone'>> = {
    healthy: { GuardrailLabel: 'Guardrails healthy', GuardrailTone: 'success' },
    breached: { GuardrailLabel: 'Guardrail breached', GuardrailTone: 'error' },
    insufficient: { GuardrailLabel: 'Not enough data', GuardrailTone: 'neutral' },
    unconfigured: { GuardrailLabel: 'No guardrails', GuardrailTone: 'neutral' },
};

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
    const arm = LeadingArmOf(outcome.Analytics);
    const guardrailState = GuardrailStateOf(outcome.Analytics);
    return {
        ID: test.ID,
        Name: test.Name,
        Status: test.Status,
        StatusTone: statusTone(test.Status),
        LeadingKey: arm?.VariantKey ?? null,
        LiftLabel: liftLabel(arm),
        ProbBestLabel: FormatPercent(arm?.ProbBeatBest),
        GuardrailState: guardrailState,
        ...GUARDRAIL_BADGES[guardrailState],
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
