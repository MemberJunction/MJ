import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentFixture } from '@angular/core/testing';
import type { EntityInfo, IMetadataProvider, RunViewParams } from '@memberjunction/core';
import type { MJSplitTestGoalEntity, MJSplitTestSnapshotEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { BaseDashboardPart, DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { EngagementEventRow, INTERVAL_CHART_WIDTH, SplitTestAssignmentRow, SplitTestRow } from '@memberjunction/ng-pages';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    LoadWebStudioSplitTestsWidget,
    MAX_WIDGET_INTERVAL_CHART_HEIGHT,
    WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS,
    WebStudioSplitTestsWidgetComponent,
} from './web-studio-split-tests-widget.component';

// ── Fixture world: one running 2-arm test with data, one running test with no variants, one draft ──

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1, 12);
const PER_ARM = 120; // < keyset page size, so the fake provider's single page ends the scan

function testRow(id: string, name: string, status: SplitTestRow['Status']): SplitTestRow {
    return {
        ID: id, Name: name, Slug: name.toLowerCase().replace(/\s+/g, '-'), Status: status, TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling',
        MinSampleSizePerVariant: 50, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedAt: new Date(START), EndedAt: null, WinnerVariantID: null,
    };
}

const HERO = testRow('T-HERO', 'Hero headline', 'Running');
const EMPTY = testRow('T-EMPTY', 'Footer CTA', 'Running');
const DRAFT = testRow('T-DRAFT', 'Pricing table', 'Draft');

const VARIANTS: Partial<MJSplitTestVariantEntity>[] = ['A', 'B'].map((k, i) => ({
    ID: `SV-${k}`, SplitTestID: HERO.ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: false, TrafficWeight: 1, AlphaPrior: null, BetaPrior: null,
}));
const GOALS: Partial<MJSplitTestGoalEntity>[] = [
    { ID: 'G1', SplitTestID: HERO.ID, Name: 'Form Submit', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } },
];

function buildWorld(): { Assignments: SplitTestAssignmentRow[]; Events: EngagementEventRow[] } {
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const [key, conversions] of [['A', 12], ['B', 30]] as const) {
        for (let i = 0; i < PER_ARM; i++) {
            const vid = `VI-${key}-${i}`;
            const exposed = new Date(START + (i % 5) * DAY);
            assignments.push({ ID: `AS-${vid}`, SplitTestID: HERO.ID, SplitTestVariantID: `SV-${key}`, VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: vid, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            if (i < conversions) {
                events.push({ ID: `EV-${vid}`, VisitorID: vid, EventType: 'Form Submit', Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: HERO.ID, SplitTestVariantID: `SV-${key}`, IsMachineEvent: false, OccurredAt: new Date(exposed.getTime() + 3_600_000) });
            }
        }
    }
    return { Assignments: assignments, Events: events };
}

const WORLD = buildWorld();
const ALL_ENTITIES = ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Split Test Goals', 'MJ: Split Test Snapshots', 'MJ: Split Test Assignments', 'MJ: Engagement Events'];

/** A guardrail goal on the hero test: Form Submit rate must stay under `threshold` (both arms have 120 exposures). */
function guardrail(threshold: number): Partial<MJSplitTestGoalEntity> {
    return { ID: 'G-GUARD', SplitTestID: HERO.ID, Name: 'Bounce guard', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: threshold, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } };
}

/** Latest snapshots for every hero arm on the primary goal (A 12/120, B 30/120). */
const SNAPSHOTS: Partial<MJSplitTestSnapshotEntity>[] = [['A', 12], ['B', 30]].map(([k, conv]) => ({
    SplitTestID: HERO.ID, SplitTestVariantID: `SV-${k}`, SplitTestGoalID: 'G1', AssignedCount: PER_ARM, ExposedCount: PER_ARM, ConversionsCount: Number(conv),
    ConversionRate: Number(conv) / PER_ARM, BayesianProbBeatBest: null, FrequentistPValue: null, CredibleIntervalLow: null, CredibleIntervalHigh: null, SnapshotAt: new Date(START + 4 * DAY),
}));

interface WorldOptions {
    Goals?: Partial<MJSplitTestGoalEntity>[];
    Snapshots?: Partial<MJSplitTestSnapshotEntity>[];
}

function rowsFor(params: RunViewParams, tests: SplitTestRow[], world: WorldOptions = {}): object[] {
    const forHero = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(HERO.ID);
    switch (params.EntityName) {
        case 'MJ: Split Tests': return tests;
        case 'MJ: Split Test Variants': return forHero ? VARIANTS : [];
        case 'MJ: Split Test Goals': return forHero ? (world.Goals ?? GOALS) : [];
        case 'MJ: Split Test Snapshots': return forHero ? (world.Snapshots ?? []) : [];
        case 'MJ: Split Test Assignments': return forHero ? WORLD.Assignments : [];
        case 'MJ: Engagement Events': return forHero ? WORLD.Events : [];
        default: return [];
    }
}

function makeProvider(options: { entityNames?: string[]; tests?: SplitTestRow[]; fail?: boolean; queried?: string[]; world?: WorldOptions } = {}): IMetadataProvider {
    const entities: Array<Partial<EntityInfo>> = (options.entityNames ?? ALL_ENTITIES).map(Name => ({ Name, Fields: [] }));
    return CreateFakeProvider<object>({
        entities,
        entityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo | undefined,
        runViewResults: (params: RunViewParams) => {
            options.queried?.push(params.EntityName ?? '');
            if (options.fail) throw new Error('Split test query exploded');
            return rowsFor(params, options.tests ?? [HERO, EMPTY, DRAFT], options.world);
        },
    });
}

// ── ResizeObserver test double ──────────────────────────────────────────────────────────────────

class FakeResizeObserver {
    public static Instances: FakeResizeObserver[] = [];
    public readonly Observed: Element[] = [];
    public readonly disconnect = vi.fn(() => {
        this.Observed.length = 0;
    });
    constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.Instances.push(this);
    }
    public observe(target: Element): void {
        this.Observed.push(target);
    }
    public unobserve(): void {
        /* not used by the widget */
    }
    /** Simulates the browser reporting a new content-box width for every observed element. */
    public Resize(width: number): void {
        const entries = this.Observed.map(target => ({ target, contentRect: { width, height: 0 } }) as ResizeObserverEntry);
        this.callback(entries, this as unknown as ResizeObserver);
    }
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

async function flushWidgetLoad(fixture: ComponentFixture<WebStudioSplitTestsWidgetComponent>): Promise<void> {
    await Promise.resolve();
    for (let i = 0; i < 12; i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges(false);
}

function makeHostProps(overrides: Partial<WidgetHostProps> = {}): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'home',
        placementId: 'web-studio-split-tests',
        sizeClass: 'md',
        hostContext: { userId: 'test-user-id' },
        userSettings: {},
        onOpenRecord: vi.fn(),
        onInvokeAction: vi.fn(async () => ({ success: true })),
        onNotify: vi.fn(),
        onSaveUserSettings: vi.fn(),
        ...overrides,
    };
}

function render(provider: IMetadataProvider, setup?: (c: WebStudioSplitTestsWidgetComponent) => void) {
    const navSpy = { SwitchToApp: vi.fn(async () => undefined), OpenEntityRecord: vi.fn() };
    const appManagerSpy = { GetAppByName: vi.fn((name: string) => (name === 'Web Studio' ? { ID: 'APP-WS', Name: name } : undefined)) };
    const fixture = RenderComponentFixture(WebStudioSplitTestsWidgetComponent, {
        imports: [WebStudioSplitTestsWidgetComponent],
        providers: [
            { provide: NavigationService, useValue: navSpy },
            { provide: ApplicationManager, useValue: appManagerSpy },
        ],
        setup: (instance) => {
            instance.Provider = provider;
            setup?.(instance);
        },
    });
    return { fixture, navSpy, appManagerSpy };
}

function chartSvg(fixture: ComponentFixture<WebStudioSplitTestsWidgetComponent>): SVGSVGElement {
    const svgs = QueryAll(fixture, 'svg[data-testid="wst-interval-chart"]') as SVGSVGElement[];
    expect(svgs).toHaveLength(1);
    return svgs[0];
}

describe('WebStudioSplitTestsWidgetComponent', () => {
    const originalResizeObserver = globalThis.ResizeObserver;

    beforeEach(() => {
        FakeResizeObserver.Instances = [];
        globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    });

    afterEach(() => {
        globalThis.ResizeObserver = originalResizeObserver;
    });

    it('registers under BaseDashboardPart and publishes discovery metadata', () => {
        LoadWebStudioSplitTestsWidget();
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, WEB_STUDIO_SPLIT_TESTS_WIDGET_CLASS);
        expect(reg?.SubClass).toBe(WebStudioSplitTestsWidgetComponent);
        const meta = WebStudioSplitTestsWidgetComponent.WidgetDiscoveryMetadata;
        expect(meta.CompiledWidgetClassName).toBe('WebStudioSplitTestsWidget');
        expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect((meta.Properties ?? []).map(p => p.name)).toEqual(['maxTests']);
    });

    it('renders running tests with leading arm, lift, P(best), guardrail badge and a compact interval chart', async () => {
        const { fixture } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.RunningCount).toBe(2);
        expect(comp.Cards.map(c => c.Name)).toEqual(['Hero headline', 'Footer CTA']);
        const hero = comp.Cards[0];
        expect(hero.LeadingKey).toBe('B');
        expect(hero.LiftLabel.startsWith('+')).toBe(true);
        expect(hero.ProbBestLabel).toMatch(/%$/);
        expect(hero.GuardrailState).toBe('unconfigured');
        expect(hero.GuardrailLabel).toBe('No guardrails');
        expect(hero.Chart?.Rows).toHaveLength(2);
        expect(comp.Cards[1].Chart).toBeNull();
        expect(comp.Cards[1].Note).toBe('No variants yet.');
        // Neither test has guardrails to evaluate: the KPI is neutral, never a green "all healthy".
        expect(comp.EvaluableGuardrailCount).toBe(0);
        expect(comp.HasEvaluableGuardrails).toBe(false);
        expect(fixture.nativeElement.querySelector('mj-stat-tile.wst-guardrail-kpi')?.getAttribute('BadgeText')).toBe('Not enough data');

        expect(QueryAll(fixture, 'mj-card.wst-card')).toHaveLength(2);
        expect(QueryAll(fixture, 'mj-row.wst-row')).toHaveLength(2);
        expect(fixture.nativeElement.textContent).toContain('No variants yet.');
        const svg = chartSvg(fixture);
        expect(svg.querySelectorAll('circle.wst-dot')).toHaveLength(2);
        // Before any measurement the chart is laid out at the shared default width.
        expect(svg.getAttribute('width')).toBe(String(INTERVAL_CHART_WIDTH));
    });

    it('lays the chart out 1:1 at the measured width with a bounded, width-independent height', async () => {
        const { fixture } = render(makeProvider());
        await flushWidgetLoad(fixture);
        expect(FakeResizeObserver.Instances).toHaveLength(1);
        const observer = FakeResizeObserver.Instances[0];
        expect(observer.Observed).toHaveLength(1);
        expect((observer.Observed[0] as HTMLElement).classList.contains('wst-chart-host')).toBe(true);

        observer.Resize(319.6);
        fixture.detectChanges(false);
        const narrow = chartSvg(fixture);
        expect(fixture.componentInstance.ChartWidth).toBe(320);
        expect(narrow.getAttribute('width')).toBe('320');
        const narrowHeight = Number(narrow.getAttribute('height'));
        expect(narrow.getAttribute('viewBox')).toBe(`0 0 320 ${narrowHeight}`);

        observer.Resize(2400);
        fixture.detectChanges(false);
        const wide = chartSvg(fixture);
        expect(wide.getAttribute('width')).toBe('2400');
        expect(wide.getAttribute('viewBox')).toBe(`0 0 2400 ${narrowHeight}`);
        expect(Number(wide.getAttribute('height'))).toBe(narrowHeight);
        expect(narrowHeight).toBeGreaterThan(0);
        expect(narrowHeight).toBeLessThanOrEqual(MAX_WIDGET_INTERVAL_CHART_HEIGHT);

        // Sub-pixel / collapsed reports are ignored.
        observer.Resize(0.4);
        expect(fixture.componentInstance.ChartWidth).toBe(2400);

        fixture.destroy();
        expect(observer.disconnect).toHaveBeenCalled();
    });

    it('renders at the default width when ResizeObserver is unavailable', async () => {
        globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver;
        const { fixture } = render(makeProvider());
        await flushWidgetLoad(fixture);
        expect(chartSvg(fixture).getAttribute('width')).toBe(String(INTERVAL_CHART_WIDTH));
    });

    it('falls back to the newest tests when none are running', async () => {
        const { fixture } = render(makeProvider({ tests: [DRAFT] }));
        await flushWidgetLoad(fixture);
        expect(fixture.componentInstance.RunningCount).toBe(0);
        expect(fixture.componentInstance.Cards.map(c => c.Name)).toEqual(['Pricing table']);
    });

    it('lists tests without analytics when the analytics entities are absent', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ entityNames: ['MJ: Split Tests'], queried }));
        await flushWidgetLoad(fixture);
        expect(queried).toEqual(['MJ: Split Tests']);
        const comp = fixture.componentInstance;
        expect(comp.Cards).toHaveLength(2);
        expect(comp.Cards.every(c => c.Chart === null && c.Note === 'Analytics unavailable.')).toBe(true);
        expect(comp.Cards.every(c => c.GuardrailState === 'insufficient' && c.LeadingKey === null)).toBe(true);
        expect(comp.EvaluableGuardrailCount).toBe(0);
    });

    it('does nothing when MJ: Split Tests is absent', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ entityNames: [], queried }));
        await flushWidgetLoad(fixture);
        expect(queried).toEqual([]);
        expect(fixture.componentInstance.Cards).toEqual([]);
    });

    it('shows the empty state', async () => {
        const { fixture } = render(makeProvider({ tests: [] }));
        await flushWidgetLoad(fixture);
        expect(fixture.nativeElement.textContent).toContain('No split tests yet.');
    });

    it('shows the error state', async () => {
        const { fixture } = render(makeProvider({ fail: true }));
        await flushWidgetLoad(fixture);
        expect(fixture.componentInstance.ErrorMessage).toContain('Split test query exploded');
        expect(QueryAll(fixture, 'mj-card.wst-error')).toHaveLength(1);
    });

    it('resolves maxTests from user settings, then panel props, then the input', async () => {
        const { fixture } = render(makeProvider(), c => (c.MaxTests = 1));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.Cards).toHaveLength(1);
        comp.Panel = { id: 'p', title: 'Tests', partTypeId: '', config: { type: 'Component', props: { maxTests: 4 } } };
        expect(comp.EffectiveMaxTests).toBe(4);
        comp.WidgetHostProps = makeHostProps({ userSettings: { maxTests: 2 } });
        expect(comp.EffectiveMaxTests).toBe(2);
    });

    it('navigates through the panel, the widget host, then Explorer navigation', async () => {
        const { fixture, navSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        const card = comp.Cards[0];

        const hostProps = makeHostProps();
        comp.WidgetHostProps = hostProps;
        comp.OnOpenTest(card);
        expect(hostProps.onOpenRecord).toHaveBeenCalledWith({ entityName: 'MJ: Split Tests', primaryKey: [{ fieldName: 'ID', value: 'T-HERO' }], openMode: 'default' });

        comp.WidgetHostProps = null;
        comp.OnOpenTest(card);
        expect(navSpy.SwitchToApp).toHaveBeenCalledWith('APP-WS', 'Split Tests', { test: 'T-HERO' });

        comp.Panel = { id: 'panel-1', title: 'Tests', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        comp.NavigationRequested.subscribe(e => events.push(e));
        comp.OnOpenTest(card);
        expect(events[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Web Studio', navItemName: 'Split Tests', queryParams: { test: 'T-HERO' } });
    });
    it('counts a test whose guardrails are within limit as healthy', async () => {
        const { fixture } = render(makeProvider({ tests: [HERO, EMPTY], world: { Goals: [...GOALS, guardrail(0.5)] } }));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        // The goal-less test is unconfigured and excluded from the KPI denominator.
        expect(comp.Cards.map(c => c.GuardrailState)).toEqual(['healthy', 'unconfigured']);
        expect(comp.HealthyGuardrailCount).toBe(1);
        expect(comp.EvaluableGuardrailCount).toBe(1);
        expect(comp.AllGuardrailsHealthy).toBe(true);
    });

    it('counts a breached guardrail against the KPI', async () => {
        const { fixture } = render(makeProvider({ tests: [HERO], world: { Goals: [...GOALS, guardrail(0.15)] } }));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.Cards[0]).toMatchObject({ GuardrailState: 'breached', GuardrailTone: 'error' });
        expect(comp.HealthyGuardrailCount).toBe(0);
        expect(comp.EvaluableGuardrailCount).toBe(1);
        expect(comp.AllGuardrailsHealthy).toBe(false);
    });

    it('reads snapshots first and never scans assignments / events when snapshots cover every goal', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ tests: [HERO], queried, world: { Snapshots: SNAPSHOTS } }));
        await flushWidgetLoad(fixture);
        expect(queried).not.toContain('MJ: Split Test Assignments');
        expect(queried).not.toContain('MJ: Engagement Events');
        expect(fixture.componentInstance.Cards[0].LeadingKey).toBe('B');
    });

    it('falls back to the live scans when snapshots are missing', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ tests: [HERO], queried }));
        await flushWidgetLoad(fixture);
        expect(queried).toContain('MJ: Split Test Assignments');
        expect(queried).toContain('MJ: Engagement Events');
    });

    it('draws arm labels at the chart label edge with a truncated key and a full-key <title>', async () => {
        const longKey = 'homepage-hero-variant-with-a-very-long-descriptive-key-1234567890';
        const original = VARIANTS[1].VariantKey;
        VARIANTS[1].VariantKey = longKey;
        try {
            const { fixture } = render(makeProvider({ tests: [HERO] }));
            await flushWidgetLoad(fixture);
            const chart = fixture.componentInstance.Cards[0].Chart!;
            const labels = Array.from(chartSvg(fixture).querySelectorAll('text.wst-arm-label'));
            expect(labels).toHaveLength(2);
            const long = labels.find(l => l.querySelector('title')?.textContent === longKey)!;
            expect(long).toBeTruthy();
            expect(long.getAttribute('x')).toBe(String(chart.LabelX));
            const visible = Array.from(long.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join('');
            expect(visible).not.toContain(longKey.slice(-10));
            expect(visible).toContain('…');
        } finally {
            VARIANTS[1].VariantKey = original;
        }
    });
});
