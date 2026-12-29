import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IMetadataProvider, RunViewParams } from '@memberjunction/core';
import { MJSplitTestGoalEntity, MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import {
    ComputeSplitTestAnalytics,
    EngagementEventRow,
    SplitTestAnalytics,
    SplitTestAssignmentRow,
    SplitTestRow,
} from '../split-test-analytics';
import type * as SplitTestDataModule from '../split-test-data';
import { INTERVAL_CHART_WIDTH, LINE_CHART_WIDTH } from '../split-test-charts';
import { SplitTestAnalyticsPanel, SplitTestAnalyticsWidgetComponent, SplitTestChartLayout } from './split-test-analytics-widget.component';

/** Test hook: when set, replaces `LoadSplitTestAnalyticsData` so a spec can hold loads in flight. */
const loadControl = vi.hoisted(() => ({
    Hook: null as null | ((provider: IMetadataProvider, test: SplitTestRow) => Promise<SplitTestAnalytics>),
}));

vi.mock('../split-test-data', async (importOriginal) => {
    const actual = await importOriginal<typeof SplitTestDataModule>();
    return {
        ...actual,
        LoadSplitTestAnalyticsData: (provider: IMetadataProvider, test: SplitTestRow, now?: Date): Promise<SplitTestAnalytics> =>
            loadControl.Hook ? loadControl.Hook(provider, test) : actual.LoadSplitTestAnalyticsData(provider, test, now),
    };
});

/** One load held in flight by {@link holdLoads}. */
interface PendingLoad {
    Provider: IMetadataProvider;
    TestID: string;
    Resolve: (analytics: SplitTestAnalytics) => void;
}

/** Makes every widget load wait until the spec resolves it; returns the live list of pending loads. */
function holdLoads(): PendingLoad[] {
    const pending: PendingLoad[] = [];
    loadControl.Hook = (provider, test) =>
        new Promise<SplitTestAnalytics>((resolve) => {
            pending.push({ Provider: provider, TestID: test.ID, Resolve: resolve });
        });
    return pending;
}

/**
 * DOM coverage for `<mj-split-test-analytics>`: a 6-arm (A–F) test rendered from host-supplied
 * analytics and via `AutoLoad` through `ProviderToUse` — KPIs with the dynamic `P(<best> beats
 * <control>)` label, every arm in the table / line chart / interval chart / legend / guardrails
 * with distinct `data-series` 0..5, non-colliding SVG end labels, plus the error / retry / empty
 * states and the Open test button.
 */

const TEST_ID = 'ST000000-0000-4000-8000-000000000006';
const DAY = 86_400_000;
const START = Date.UTC(2027, 1, 1, 12);
const NOW = new Date(START + 12 * DAY);
const ARM_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
/** Conversions per 400 exposed visitors: F is the clear winner (13%) over control A (5%). */
const CONVERSIONS: Readonly<Record<(typeof ARM_KEYS)[number], number>> = { A: 20, B: 24, C: 26, D: 28, E: 30, F: 52 };
const PER_ARM = 400;

function variantID(key: string): string {
    return `SV000000-0000-4000-8000-0000000000${key}0`;
}

const TEST: SplitTestRow = {
    ID: TEST_ID, Name: 'Six-way hero test', Slug: 'six-way-hero', Status: 'Running', TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling',
    MinSampleSizePerVariant: 100, ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedAt: new Date(START), EndedAt: null, WinnerVariantID: null,
};

const VARIANTS: Partial<MJSplitTestVariantEntity>[] = ARM_KEYS.map((k, i) => ({
    ID: variantID(k), SplitTestID: TEST_ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: false, TrafficWeight: 1, AlphaPrior: null, BetaPrior: null,
}));
const GOALS: Partial<MJSplitTestGoalEntity>[] = [
    { ID: 'G1', SplitTestID: TEST_ID, Name: 'Form Submit', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } },
    { ID: 'G2', SplitTestID: TEST_ID, Name: 'Bounce rate', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: 0.65, ConfigurationObject: { EventType: 'Custom', Channel: 'Web' } },
];

/** 400 exposed visitors per arm over 10 days, conversions per {@link CONVERSIONS}, ~20% bounce. */
function buildWorld(keys: readonly string[] = ARM_KEYS, conversionsOf: (key: string) => number = (k) => CONVERSIONS[k as (typeof ARM_KEYS)[number]]): { Assignments: SplitTestAssignmentRow[]; Events: EngagementEventRow[] } {
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const key of keys) {
        const arm = variantID(key);
        for (let i = 0; i < PER_ARM; i++) {
            const vid = `VI0000${key}0-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
            const exposed = new Date(START + (i % 10) * DAY);
            assignments.push({ ID: `AS-${vid}`, SplitTestID: TEST_ID, SplitTestVariantID: arm, VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: vid, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            const ev = (type: EngagementEventRow['EventType'], offset: number): EngagementEventRow => ({
                ID: `${type}-${vid}`, VisitorID: vid, EventType: type, Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: arm, IsMachineEvent: false, OccurredAt: new Date(exposed.getTime() + offset),
            });
            if (i < conversionsOf(key)) events.push(ev('Form Submit', 3_600_000));
            if (i % 5 === 0) events.push(ev('Custom', 60_000));
        }
    }
    return { Assignments: assignments, Events: events };
}

function sixArmAnalytics(): SplitTestAnalytics {
    const world = buildWorld();
    return ComputeSplitTestAnalytics({
        Test: TEST,
        Variants: VARIANTS as MJSplitTestVariantEntity[],
        Goals: GOALS as MJSplitTestGoalEntity[],
        Snapshots: [],
        Assignments: world.Assignments,
        Events: world.Events,
        Now: NOW,
    });
}

const EIGHT_ARM_KEYS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;

/** An 8-arm (A–H) variant of the world; `holdoutKey` marks one arm as a holdout. */
function armAnalytics(keys: readonly string[], holdoutKey: string | null = null): SplitTestAnalytics {
    const world = buildWorld(keys, (k) => 20 + 4 * keys.indexOf(k));
    const variants = keys.map((k, i) => ({
        ID: variantID(k), SplitTestID: TEST_ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: k === holdoutKey, TrafficWeight: 1, AlphaPrior: null, BetaPrior: null,
    }));
    return ComputeSplitTestAnalytics({
        Test: TEST, Variants: variants as MJSplitTestVariantEntity[], Goals: GOALS as MJSplitTestGoalEntity[], Snapshots: [], Assignments: world.Assignments, Events: world.Events, Now: NOW,
    });
}

/** A provider over the 6-arm world; `failWith()` returning a message makes every load throw it. */
function sixArmProvider(failWith: () => string | null = () => null) {
    const world = buildWorld();
    return CreateFakeProvider<object>({
        runViewResults: (params: RunViewParams) => {
            const failure = failWith();
            if (failure) throw new Error(failure);
            const forTest = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(TEST_ID);
            if (!forTest) return [];
            switch (params.EntityName) {
                case 'MJ: Split Test Variants': return VARIANTS;
                case 'MJ: Split Test Goals': return GOALS;
                case 'MJ: Split Test Assignments': return world.Assignments;
                case 'MJ: Engagement Events': return world.Events;
                default: return [];
            }
        },
    });
}

function render(inputs: Record<string, unknown>): ComponentFixture<SplitTestAnalyticsWidgetComponent> {
    return RenderComponentFixture(SplitTestAnalyticsWidgetComponent, { inputs: { Provider: CreateFakeProvider(), ...inputs } });
}

async function settle(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

function seriesOf(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>, selector: string): string[] {
    return QueryAll(fixture, selector).map((el) => el.getAttribute('data-series') ?? '');
}

/** Asserts every 6-arm surface renders all arms with distinct series colors. */
function expectSixArms(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>): void {
    const distinct = ['0', '1', '2', '3', '4', '5'];
    const rows = QueryAll(fixture, '[data-testid="st-variant-row"]');
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.querySelector('.st-key')?.textContent?.trim())).toEqual([...ARM_KEYS]);
    expect(seriesOf(fixture, '[data-testid="st-variant-row"] .st-key')).toEqual(distinct);
    expect(seriesOf(fixture, '[data-testid="st-line-chart"] path.st-line')).toEqual(distinct);
    expect(seriesOf(fixture, '[data-testid="st-legend-item"] .st-legend-swatch')).toEqual(distinct);
    expect(QueryAll(fixture, '[data-testid="st-legend-item"]').map((l) => l.textContent?.trim())).toEqual(ARM_KEYS.map((k, i) => `${k} · ${i === 0 ? 'Control' : 'Treatment'}`));
    expect(seriesOf(fixture, '[data-testid="st-interval-chart"] circle.st-dot')).toEqual(distinct);
    expect(seriesOf(fixture, '[data-testid="st-interval-chart"] line.st-whisker')).toEqual(distinct);
    const arms = QueryAll(fixture, '[data-testid="st-guardrail-arm"]').map((a) => a.textContent?.trim().split(' ')[0]);
    expect(arms).toEqual([...ARM_KEYS]);
}

describe('SplitTestAnalyticsWidgetComponent (DOM)', () => {
    afterEach(() => {
        loadControl.Hook = null;
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('renders a 6-arm test from host analytics across table, charts, legend and guardrails with distinct series', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        expectSixArms(fixture);
        expect(Text(fixture, '[data-testid="st-kpi-assigned"]')).toBe('2,400');
        expect(Text(fixture, '[data-testid="st-kpi-conversions"]')).toBe('180');
        expect(Text(fixture, '[data-testid="st-kpi-prob-label"]')).toBe('P(F beats A)');
        expect(Text(fixture, '[data-testid="st-kpi-prob"]')).toMatch(/^(9\d\.\d|100\.0)%$/);
        expect(Text(fixture, '[data-testid="st-kpi-guardrails"]')).toContain('Healthy');
        expect(Query(fixture, '[data-testid="st-variant-row"].st-row--winner')?.textContent).toContain('Variant F');
    });

    it('draws 6 de-collided SVG end labels inside the plot (leader lines when shifted)', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        const labels = QueryAll(fixture, '[data-testid="st-end-label"]');
        expect(labels).toHaveLength(6);
        const ys = labels.map((l) => Number(l.getAttribute('y'))).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) {
            expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(14 - 1e-6);
        }
        const chart = fixture.componentInstance.LineChart!;
        for (const s of chart.Series) {
            expect(s.EndLabelY).toBeGreaterThanOrEqual(chart.PlotTop);
            expect(s.EndLabelY).toBeLessThanOrEqual(chart.PlotBottom);
        }
        expect(QueryAll(fixture, '[data-testid="st-end-leader"]')).toHaveLength(chart.Series.filter((s) => s.HasLeaderLine).length);
        expect(QueryAll(fixture, '[data-testid="st-interval-chart"] line.st-whisker-cap')).toHaveLength(12);
    });

    it('AutoLoad: loads a 6-arm test through ProviderToUse and emits AnalyticsLoaded', async () => {
        let loaded: Array<SplitTestAnalytics | null> = [];
        const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
            inputs: { Provider: sixArmProvider(), Test: TEST, AutoLoad: true },
            setup: (instance) => {
                loaded = Capture(instance.AnalyticsLoaded);
            },
        });
        await settle(fixture);
        expectSixArms(fixture);
        expect(Text(fixture, '[data-testid="st-kpi-prob-label"]')).toBe('P(F beats A)');
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.TestID).toBe(TEST_ID);
    });

    it('AutoLoad: shows an error with Retry that reloads through the provider', async () => {
        let fail = true;
        const fixture = render({ Provider: sixArmProvider(() => (fail ? 'boom' : null)), Test: TEST, AutoLoad: true });
        await settle(fixture);
        expect(Text(fixture, 'mj-empty-state')).toContain('boom');
        fail = false;
        await fixture.componentInstance.Reload();
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(6);
    });

    it('without AutoLoad, Retry emits RetryRequested for the host to reload', async () => {
        const fixture = render({ Test: TEST, ErrorMessage: 'Split tests could not be loaded' });
        await settle(fixture);
        const retries = Capture(fixture.componentInstance.RetryRequested);
        await fixture.componentInstance.Reload();
        expect(retries).toHaveLength(1);
    });

    it('shows Open test only when asked, and emits OpenTestRequested', async () => {
        const hidden = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(hidden);
        expect(Query(hidden, '[data-testid="st-open-test"]')).toBeNull();
        TestBed.resetTestingModule();

        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics(), ShowOpenTestButton: true });
        await settle(fixture);
        const opens = Capture(fixture.componentInstance.OpenTestRequested);
        Click(fixture, '[data-testid="st-open-test"]');
        expect(opens).toHaveLength(1);
    });

    it('ignores analytics computed for a different test and shows loading / empty states', async () => {
        const fixture = render({ Test: { ...TEST, ID: 'ST000000-0000-4000-8000-0000000000FF' }, Analytics: sixArmAnalytics() });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="st-kpis"]')).toBeNull();
        expect(Text(fixture, 'mj-empty-state')).toContain('No split test results yet');
        fixture.componentRef.setInput('Analytics', null);
        fixture.componentRef.setInput('Loading', true);
        await settle(fixture);
        expect(Query(fixture, 'mj-loading')).not.toBeNull();
    });

    it('renders 8 arms with 8 distinct series colors across table, line chart, legend and interval chart', async () => {
        const fixture = render({ Test: TEST, Analytics: armAnalytics(EIGHT_ARM_KEYS) });
        await settle(fixture);
        const distinct = ['0', '1', '2', '3', '4', '5', '6', '7'];
        expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(8);
        expect(seriesOf(fixture, '[data-testid="st-variant-row"] .st-key')).toEqual(distinct);
        expect(seriesOf(fixture, '[data-testid="st-line-chart"] path.st-line')).toEqual(distinct);
        expect(seriesOf(fixture, '[data-testid="st-legend-item"] .st-legend-swatch')).toEqual(distinct);
        expect(seriesOf(fixture, '[data-testid="st-interval-chart"] circle.st-dot')).toEqual(distinct);
        expect(QueryAll(fixture, '[data-testid="st-end-label"]')).toHaveLength(8);
    });

    it('keeps each arm on its table color in the interval chart when a holdout is excluded from it', async () => {
        const fixture = render({ Test: TEST, Analytics: armAnalytics(ARM_KEYS, 'C') });
        await settle(fixture);
        expect(seriesOf(fixture, '[data-testid="st-variant-row"] .st-key')).toEqual(['0', '1', '2', '3', '4', '5']);
        expect(seriesOf(fixture, '[data-testid="st-interval-chart"] circle.st-dot')).toEqual(['0', '1', '3', '4', '5']);
    });

    describe('input state transitions', () => {
        it('loads as soon as the host relinquishes external Analytics while AutoLoad is on', async () => {
            const pending = holdLoads();
            let loaded: Array<SplitTestAnalytics | null> = [];
            const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
                inputs: { Provider: CreateFakeProvider(), Test: TEST, AutoLoad: true, Analytics: sixArmAnalytics() },
                setup: (instance) => {
                    loaded = Capture(instance.AnalyticsLoaded);
                },
            });
            await settle(fixture);
            expect(pending).toHaveLength(0);
            expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(6);

            fixture.componentRef.setInput('Analytics', null);
            await settle(fixture);
            expect(pending).toHaveLength(1);
            expect(Query(fixture, 'mj-loading')).not.toBeNull();

            pending[0].Resolve(sixArmAnalytics());
            await settle(fixture);
            expect(loaded).toHaveLength(1);
            expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(6);
        });

        it('Test becoming null mid-load stops loading and never applies or emits the stale result', async () => {
            const pending = holdLoads();
            let loaded: Array<SplitTestAnalytics | null> = [];
            const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
                inputs: { Provider: CreateFakeProvider(), Test: TEST, AutoLoad: true },
                setup: (instance) => {
                    loaded = Capture(instance.AnalyticsLoaded);
                },
            });
            await settle(fixture);
            expect(pending).toHaveLength(1);
            expect(fixture.componentInstance.Loading).toBe(true);

            fixture.componentRef.setInput('Test', null);
            await settle(fixture);
            expect(fixture.componentInstance.Loading).toBe(false);
            expect(Query(fixture, 'mj-loading')).toBeNull();

            pending[0].Resolve(sixArmAnalytics());
            await settle(fixture);
            expect(loaded).toHaveLength(0);
            expect(Query(fixture, '[data-testid="st-kpis"]')).toBeNull();
            fixture.componentRef.setInput('Test', TEST);
            await settle(fixture);
            expect(fixture.componentInstance.EffectiveAnalytics).toBeNull();
            expect(pending).toHaveLength(2);
        });

        it('AutoLoad flipping false mid-load clears loading and never emits the stale result', async () => {
            const pending = holdLoads();
            let loaded: Array<SplitTestAnalytics | null> = [];
            const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
                inputs: { Provider: CreateFakeProvider(), Test: TEST, AutoLoad: true },
                setup: (instance) => {
                    loaded = Capture(instance.AnalyticsLoaded);
                },
            });
            await settle(fixture);
            expect(pending).toHaveLength(1);

            fixture.componentRef.setInput('AutoLoad', false);
            await settle(fixture);
            expect(fixture.componentInstance.Loading).toBe(false);

            pending[0].Resolve(sixArmAnalytics());
            await settle(fixture);
            expect(loaded).toHaveLength(0);
            expect(fixture.componentInstance.EffectiveAnalytics).toBeNull();
            expect(Query(fixture, '[data-testid="st-kpis"]')).toBeNull();
        });

        it('discards the old provider result when Provider swaps mid-load and reloads through the new one', async () => {
            const pending = holdLoads();
            const first = CreateFakeProvider();
            const second = CreateFakeProvider();
            let loaded: Array<SplitTestAnalytics | null> = [];
            const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
                inputs: { Provider: first, Test: TEST, AutoLoad: true },
                setup: (instance) => {
                    loaded = Capture(instance.AnalyticsLoaded);
                },
            });
            await settle(fixture);
            expect(pending.map((l) => l.Provider)).toEqual([first]);

            fixture.componentRef.setInput('Provider', second);
            pending[0].Resolve(sixArmAnalytics());
            await settle(fixture);
            expect(loaded).toHaveLength(0);
            expect(pending.map((l) => l.Provider)).toEqual([first, second]);
            expect(fixture.componentInstance.EffectiveAnalytics).toBeNull();

            pending[1].Resolve(sixArmAnalytics());
            await settle(fixture);
            expect(loaded).toHaveLength(1);
            expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(6);
        });

        it('coalesces same-turn input updates into one load and de-duplicates by (provider, test) until a RefreshToken bump', async () => {
            const pending = holdLoads();
            const fixture = render({ Test: TEST, AutoLoad: true });
            await settle(fixture);
            expect(pending).toHaveLength(1);
            pending[0].Resolve(sixArmAnalytics());
            await settle(fixture);

            fixture.componentRef.setInput('Test', { ...TEST });
            fixture.componentRef.setInput('ShowOpenTestButton', true);
            await settle(fixture);
            expect(pending).toHaveLength(1);

            fixture.componentRef.setInput('RefreshToken', 1);
            fixture.componentRef.setInput('Test', { ...TEST });
            await settle(fixture);
            expect(pending).toHaveLength(2);
        });

        it('a destroyed widget never applies or emits an in-flight result', async () => {
            const pending = holdLoads();
            let loaded: Array<SplitTestAnalytics | null> = [];
            const fixture = RenderComponentFixture(SplitTestAnalyticsWidgetComponent, {
                inputs: { Provider: CreateFakeProvider(), Test: TEST, AutoLoad: true },
                setup: (instance) => {
                    loaded = Capture(instance.AnalyticsLoaded);
                },
            });
            await settle(fixture);
            const widget = fixture.componentInstance;
            fixture.destroy();
            pending[0].Resolve(sixArmAnalytics());
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(loaded).toHaveLength(0);
            expect(widget.EffectiveAnalytics).toBeNull();
        });
    });
});

/** A `DOMRectReadOnly` of the given width (only `width` matters to the widget). */
function rectOfWidth(width: number): DOMRectReadOnly {
    return { x: 0, y: 0, width, height: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({ width }) };
}

/** Deterministic stand-in for `ResizeObserver`: records observed elements and fires entries on demand. */
class FakeResizeObserver implements ResizeObserver {
    public static Instances: FakeResizeObserver[] = [];
    public readonly Observed = new Set<Element>();
    public DisconnectCount = 0;

    constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.Instances.push(this);
    }

    public observe(target: Element): void {
        this.Observed.add(target);
    }

    public unobserve(target: Element): void {
        this.Observed.delete(target);
    }

    public disconnect(): void {
        this.DisconnectCount++;
        this.Observed.clear();
    }

    /** Delivers one entry with `width` for `target`, as the browser would after a layout. */
    public Fire(target: Element, width: number): void {
        const entry: ResizeObserverEntry = { target, contentRect: rectOfWidth(width), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] };
        this.callback([entry], this);
    }
}

function latestObserver(): FakeResizeObserver {
    const ro = FakeResizeObserver.Instances.at(-1);
    if (!ro) throw new Error('no ResizeObserver was created');
    return ro;
}

function requireEl(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>, selector: string): Element {
    const el = Query(fixture, selector);
    if (!el) throw new Error(`no element matched "${selector}"`);
    return el;
}

const LINE_WRAP = '[data-testid="st-panel-body-line"]';
const INTERVAL_WRAP = '[data-testid="st-panel-body-interval"]';
const LINE_SVG = '[data-testid="st-line-chart"]';
const INTERVAL_SVG = '[data-testid="st-interval-chart"]';

/** The SVG's `width`, `height`, `viewBox` attributes and inline CSS height. */
function svgSize(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>, selector: string): { Width: number; Height: number; ViewBox: string; CssHeight: string } {
    const svg = requireEl(fixture, selector) as SVGSVGElement;
    return { Width: Number(svg.getAttribute('width')), Height: Number(svg.getAttribute('height')), ViewBox: svg.getAttribute('viewBox') ?? '', CssHeight: svg.style.height };
}

describe('SplitTestAnalyticsWidgetComponent — responsive charts', () => {
    afterEach(() => {
        FakeResizeObserver.Instances = [];
        vi.unstubAllGlobals();
        TestBed.resetTestingModule();
    });

    async function renderObserved(inputs: Record<string, unknown> = {}): Promise<ComponentFixture<SplitTestAnalyticsWidgetComponent>> {
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics(), ...inputs });
        await settle(fixture);
        return fixture;
    }

    it('observes both chart wrappers and lays the SVGs out 1:1 at ultrawide 2400px with bounded height', async () => {
        const fixture = await renderObserved();
        const ro = latestObserver();
        const lineWrap = requireEl(fixture, LINE_WRAP);
        const intervalWrap = requireEl(fixture, INTERVAL_WRAP);
        expect(ro.Observed.has(lineWrap)).toBe(true);
        expect(ro.Observed.has(intervalWrap)).toBe(true);

        ro.Fire(lineWrap, 2400);
        ro.Fire(intervalWrap, 2400);
        fixture.detectChanges();
        const line = svgSize(fixture, LINE_SVG);
        expect(line.Width).toBe(2400);
        expect(line.Height).toBeLessThanOrEqual(300);
        expect(line.ViewBox).toBe(`0 0 2400 ${line.Height}`);
        expect(line.CssHeight).toBe(`${line.Height}px`);
        const interval = svgSize(fixture, INTERVAL_SVG);
        expect(interval.Width).toBe(2400);
        expect(interval.ViewBox).toBe(`0 0 2400 ${interval.Height}`);
        expect(interval.Height).toBeLessThanOrEqual(300);
    });

    it('re-lays out at a narrow 320px and ignores zero widths and sub-pixel noise', async () => {
        const fixture = await renderObserved();
        const ro = latestObserver();
        const lineWrap = requireEl(fixture, LINE_WRAP);
        ro.Fire(lineWrap, 320);
        fixture.detectChanges();
        expect(svgSize(fixture, LINE_SVG).Width).toBe(320);
        const built = fixture.componentInstance.LineChart;
        ro.Fire(lineWrap, 320.6);
        ro.Fire(lineWrap, 0);
        fixture.detectChanges();
        expect(fixture.componentInstance.LineChart).toBe(built); // no rebuild
        expect(svgSize(fixture, LINE_SVG).Width).toBe(320);
        ro.Fire(lineWrap, 900.4);
        fixture.detectChanges();
        expect(svgSize(fixture, LINE_SVG).Width).toBe(900);
    });

    it('disconnects the observer on destroy', async () => {
        const fixture = await renderObserved();
        const ro = latestObserver();
        fixture.destroy();
        expect(ro.DisconnectCount).toBe(1);
    });

    it('falls back to the default chart widths without ResizeObserver (SSR / jsdom)', async () => {
        vi.stubGlobal('ResizeObserver', undefined);
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        expect(svgSize(fixture, LINE_SVG).Width).toBe(LINE_CHART_WIDTH);
        expect(svgSize(fixture, INTERVAL_SVG).Width).toBe(INTERVAL_CHART_WIDTH);
        expect(FakeResizeObserver.Instances).toHaveLength(0);
    });

    it('re-observes a chart wrapper re-created by collapsing and re-expanding its panel', async () => {
        const fixture = await renderObserved();
        const ro = latestObserver();
        const first = requireEl(fixture, LINE_WRAP);
        Click(fixture, '[data-testid="st-toggle-line"]');
        fixture.detectChanges();
        expect(Query(fixture, LINE_WRAP)).toBeNull();
        expect(ro.Observed.has(first)).toBe(false);
        Click(fixture, '[data-testid="st-toggle-line"]');
        fixture.detectChanges();
        const second = requireEl(fixture, LINE_WRAP);
        expect(second).not.toBe(first);
        expect(ro.Observed.has(second)).toBe(true);
        ro.Fire(second, 1500);
        fixture.detectChanges();
        expect(svgSize(fixture, LINE_SVG).Width).toBe(1500);
    });

    it('re-observes the wrappers when the chart layout changes', async () => {
        const fixture = await renderObserved();
        const ro = latestObserver();
        Click(fixture, '[data-testid="st-layout-toggle"]');
        fixture.detectChanges();
        expect(ro.Observed.has(requireEl(fixture, LINE_WRAP))).toBe(true);
        expect(ro.Observed.has(requireEl(fixture, INTERVAL_WRAP))).toBe(true);
    });
});

describe('SplitTestAnalyticsWidgetComponent — layout + collapsible panels', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
    });

    it('M7: truncates 64-char interval row labels with the full key in <title>, and titles the table key badge', async () => {
        const base = sixArmAnalytics();
        const longKey = (k: string): string => `${k}${'w'.repeat(63)}`;
        const analytics: SplitTestAnalytics = { ...base, Variants: base.Variants.map((v) => ({ ...v, VariantKey: longKey(v.VariantKey) })) };
        const fixture = render({ Test: TEST, Analytics: analytics });
        await settle(fixture);
        const labels = QueryAll(fixture, '[data-testid="st-row-label"]');
        expect(labels.length).toBe(6);
        for (const label of labels) {
            const title = label.querySelector('title')?.textContent ?? '';
            expect(title).toHaveLength(64);
            expect((label.textContent ?? '').replace(title, '').endsWith('…')).toBe(true);
        }
        const badge = Query(fixture, '[data-testid="st-key"]');
        expect(badge?.getAttribute('title')).toBe(longKey('A'));
        expect(QueryAll(fixture, '[data-testid="st-variant-role"]').map((e) => e.textContent?.trim())).toContain('Control');
    });

    it('L4: the layout toolbar is a stable hook the narrow-width container query hides', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="st-charts-toolbar"] [data-testid="st-layout-toggle"]')).not.toBeNull();
    });

    it('toggles the chart layout, emitting ChartLayoutChange and switching the grid class', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        const emitted: SplitTestChartLayout[] = Capture(fixture.componentInstance.ChartLayoutChange);
        expect(Query(fixture, '[data-testid="st-bottom"]')?.classList.contains('st-bottom--stacked')).toBe(false);
        Click(fixture, '[data-testid="st-layout-toggle"]');
        fixture.detectChanges();
        expect(emitted).toEqual(['stacked']);
        expect(Query(fixture, '[data-testid="st-bottom"]')?.classList.contains('st-bottom--stacked')).toBe(true);
        expect(Text(fixture, '[data-testid="st-layout-toggle"]')).toContain('Side by side');
        Click(fixture, '[data-testid="st-layout-toggle"]');
        fixture.detectChanges();
        expect(emitted).toEqual(['stacked', 'split']);
        fixture.componentInstance.SetChartLayout('split'); // unchanged → no emit
        expect(emitted).toHaveLength(2);
    });

    it('honors a host-supplied ChartLayout', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics(), ChartLayout: 'stacked' });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="st-bottom"]')?.getAttribute('data-layout')).toBe('stacked');
    });

    it('collapses and expands panels with aria-expanded, hidden content and CollapsedPanelsChange', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics() });
        await settle(fixture);
        const emitted: SplitTestAnalyticsPanel[][] = Capture(fixture.componentInstance.CollapsedPanelsChange);
        const toggle = requireEl(fixture, '[data-testid="st-toggle-variants"]');
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.getAttribute('aria-controls')).toBe(fixture.componentInstance.PanelBodyId('variants'));
        Click(fixture, '[data-testid="st-toggle-variants"]');
        Click(fixture, '[data-testid="st-toggle-interval"]');
        fixture.detectChanges();
        expect(emitted).toEqual([['variants'], ['variants', 'interval']]);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(0);
        expect(Query(fixture, INTERVAL_SVG)).toBeNull();
        expect(Query(fixture, LINE_SVG)).not.toBeNull();
        expect(fixture.componentInstance.IsPanelCollapsed('interval')).toBe(true);
        Click(fixture, '[data-testid="st-toggle-variants"]');
        fixture.detectChanges();
        expect(emitted.at(-1)).toEqual(['interval']);
        expect(QueryAll(fixture, '[data-testid="st-variant-row"]')).toHaveLength(6);
    });

    it('renders host-supplied CollapsedPanels collapsed', async () => {
        const fixture = render({ Test: TEST, Analytics: sixArmAnalytics(), CollapsedPanels: ['guardrails', 'line'] });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="st-toggle-guardrails"]')?.getAttribute('aria-expanded')).toBe('false');
        expect(QueryAll(fixture, '[data-testid="st-guardrail"]')).toHaveLength(0);
        expect(Query(fixture, LINE_SVG)).toBeNull();
        expect(Query(fixture, '[data-testid="st-legend"]')).toBeNull();
        expect(Query(fixture, '[data-testid="st-toggle-variants"]')?.getAttribute('aria-expanded')).toBe('true');
    });
});

describe('SplitTestAnalyticsWidgetComponent — elimination, expected loss, value remaining, ROPE', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
    });

    const ROPE_TEST: SplitTestRow = { ...TEST, Configuration: JSON.stringify({ RopeHalfWidth: 0.02, BanditAlgorithm: 'Top-Two Thompson Sampling' }) };

    /** A–D arms; `eliminated` maps a key to its elimination reason (its Configuration). */
    function managedAnalytics(eliminated: Record<string, 'manual' | 'bayesian_prob_below_threshold'> = {}, keys: readonly string[] = ['A', 'B', 'C', 'D'], test: SplitTestRow = ROPE_TEST): SplitTestAnalytics {
        const world = buildWorld(keys, (k) => 20 + 6 * keys.indexOf(k));
        const variants = keys.map((k, i) => ({
            ID: variantID(k), SplitTestID: TEST_ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: false, TrafficWeight: eliminated[k] ? 0 : 1, AlphaPrior: null, BetaPrior: null,
            Configuration: eliminated[k]
                ? JSON.stringify({ Eliminated: true, EliminatedAt: '2027-02-05T00:00:00.000Z', EliminationReason: eliminated[k], EliminationProbBeatBest: 0.012, PreviousTrafficWeight: 1 })
                : null,
        }));
        return ComputeSplitTestAnalytics({
            Test: test, Variants: variants as MJSplitTestVariantEntity[], Goals: GOALS as MJSplitTestGoalEntity[], Snapshots: [], Assignments: world.Assignments, Events: world.Events, Now: NOW,
        });
    }

    function rowFor(fixture: ComponentFixture<SplitTestAnalyticsWidgetComponent>, key: string): Element | undefined {
        return QueryAll(fixture, '[data-testid="st-variant-row"]').find((r) => r.querySelector('.st-key')?.textContent?.trim() === key);
    }

    it('renders the Expected loss column with its header tooltip, and — for eliminated arms', async () => {
        const analytics = managedAnalytics({ C: 'manual' });
        const fixture = render({ Test: ROPE_TEST, Analytics: analytics });
        await settle(fixture);
        const header = Query(fixture, '[data-testid="st-expected-loss-header"]');
        expect(header?.textContent?.trim()).toBe('Expected loss');
        expect(header?.getAttribute('title')).toBe("Expected conversion rate lost if you pick this arm and it isn't actually best");
        const cells = QueryAll(fixture, '[data-testid="st-expected-loss"]').map((c) => c.textContent?.trim());
        expect(cells).toHaveLength(4);
        const d = analytics.Variants.find((v) => v.VariantKey === 'D');
        expect(rowFor(fixture, 'D')?.querySelector('[data-testid="st-expected-loss"]')?.textContent?.trim()).toBe(`${((d?.ExpectedLoss ?? 0) * 100).toFixed(2)}%`);
        expect(rowFor(fixture, 'C')?.querySelector('[data-testid="st-expected-loss"]')?.textContent?.trim()).toBe('—');
    });

    it('shows Value remaining and ROPE chips in the posterior header, and the bandit algorithm in the subtitle', async () => {
        const analytics = managedAnalytics();
        const fixture = render({ Test: ROPE_TEST, Analytics: analytics });
        await settle(fixture);
        expect(analytics.ValueRemaining).not.toBeNull();
        expect(Text(fixture, '[data-testid="st-value-remaining"]')).toBe(`Value remaining ${((analytics.ValueRemaining ?? 0) * 100).toFixed(2)}%`);
        expect(Query(fixture, '[data-testid="st-value-remaining"]')?.getAttribute('title')).toContain('95th percentile');
        expect(Text(fixture, '[data-testid="st-prob-rope"]')).toBe(`ROPE ${((analytics.ProbInROPE ?? 0) * 100).toFixed(1)}%`);
        expect(Query(fixture, '[data-testid="st-prob-rope"]')?.getAttribute('title')).toContain('Region of Practical Equivalence');
        expect(Text(fixture, '[data-testid="st-variants-subtitle"]')).toContain('Top-Two Thompson Sampling');
    });

    it('hides the ROPE chip without a configured ROPE and falls back to PartitionStrategy', async () => {
        const fixture = render({ Test: TEST, Analytics: managedAnalytics({}, ['A', 'B', 'C', 'D'], TEST) });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="st-prob-rope"]')).toBeNull();
        expect(Text(fixture, '[data-testid="st-variants-subtitle"]')).toContain('Thompson Sampling');
    });

    it('badges eliminated (auto) and dropped (manual) arms, mutes their rows, and explains them in a tooltip', async () => {
        const fixture = render({ Test: ROPE_TEST, Analytics: managedAnalytics({ B: 'bayesian_prob_below_threshold', C: 'manual' }) });
        await settle(fixture);
        const auto = rowFor(fixture, 'B');
        const manual = rowFor(fixture, 'C');
        expect(auto?.classList.contains('st-row--eliminated')).toBe(true);
        expect(manual?.classList.contains('st-row--eliminated')).toBe(true);
        expect(rowFor(fixture, 'A')?.classList.contains('st-row--eliminated')).toBe(false);
        const autoBadge = auto?.querySelector('[data-testid="st-arm-badge"]');
        expect(autoBadge?.textContent?.trim()).toBe('Eliminated');
        expect(autoBadge?.classList.contains('st-arm-badge--auto')).toBe(true);
        expect(autoBadge?.getAttribute('title')).toContain('P(best) fell below the elimination threshold');
        expect(autoBadge?.getAttribute('title')).toContain('P(best) was 1.2%');
        const manualBadge = manual?.querySelector('[data-testid="st-arm-badge"]');
        expect(manualBadge?.textContent?.trim()).toBe('Dropped');
        expect(manualBadge?.classList.contains('st-arm-badge--manual')).toBe(true);
        expect(manualBadge?.getAttribute('title')).toContain('Dropped manually');
        expect(QueryAll(fixture, '[data-testid="st-arm-badge"]')).toHaveLength(2);
    });

    it('renders no Actions column and no Drop/Restore buttons unless CanManageVariants', async () => {
        const fixture = render({ Test: ROPE_TEST, Analytics: managedAnalytics({ C: 'manual' }) });
        await settle(fixture);
        expect(QueryAll(fixture, 'th').map((t) => t.textContent?.trim())).not.toContain('Actions');
        expect(Query(fixture, '[data-testid="st-drop-variant"]')).toBeNull();
        expect(Query(fixture, '[data-testid="st-restore-variant"]')).toBeNull();
    });

    it('emits DropVariant / RestoreVariant with the variant ID', async () => {
        const fixture = render({ Test: ROPE_TEST, Analytics: managedAnalytics({ C: 'manual' }), CanManageVariants: true });
        await settle(fixture);
        expect(QueryAll(fixture, 'th').map((t) => t.textContent?.trim())).toContain('Actions');
        expect(QueryAll(fixture, '[data-testid="st-drop-variant"]')).toHaveLength(3);
        expect(QueryAll(fixture, '[data-testid="st-restore-variant"]')).toHaveLength(1);
        const drops = Capture(fixture.componentInstance.DropVariant);
        const restores = Capture(fixture.componentInstance.RestoreVariant);
        (rowFor(fixture, 'B')?.querySelector('[data-testid="st-drop-variant"]') as HTMLElement).click();
        (rowFor(fixture, 'C')?.querySelector('[data-testid="st-restore-variant"]') as HTMLElement).click();
        expect(drops).toEqual([variantID('B')]);
        expect(restores).toEqual([variantID('C')]);
    });

    it('hides Drop when only one active arm remains (Restore still offered)', async () => {
        const fixture = render({ Test: ROPE_TEST, Analytics: managedAnalytics({ B: 'manual' }, ['A', 'B']), CanManageVariants: true });
        await settle(fixture);
        expect(fixture.componentInstance.ActiveNonHoldoutCount).toBe(1);
        expect(Query(fixture, '[data-testid="st-drop-variant"]')).toBeNull();
        expect(QueryAll(fixture, '[data-testid="st-restore-variant"]')).toHaveLength(1);
        expect(rowFor(fixture, 'A')?.querySelector('.st-muted')?.textContent?.trim()).toBe('—');
    });
});
