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
import { SplitTestAnalyticsWidgetComponent } from './split-test-analytics-widget.component';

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
