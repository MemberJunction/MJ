import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { EMPTY, Observable, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, RunViewResult, TransactionGroupBase } from '@memberjunction/core';
import { MJPageEntity, MJSplitTestEntity, MJSplitTestGoalEntity, MJSplitTestVariantEntity, ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CancelPendingUserJsonSetting, FlushPendingUserJsonSetting, NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { WebStudioDashboardsModule } from '../web-studio-dashboards.module';
import type { EngagementEventRow, SplitTestAssignmentRow } from '@memberjunction/ng-pages';
import { SplitTestsResourceComponent } from './split-tests-resource.component';
import { SPLIT_TESTS_PREFS_KEY } from './web-studio-prefs';

/**
 * DOM coverage for Web Studio → Split Tests: chrome + NotifyLoadComplete, KPI cards, the variants
 * table, the SVG line + interval charts and guardrails — all computed from assignment/event rows —
 * plus confirmed Pause and Promote, ?test= round trip, and the read-only agent tools.
 */

const TEST_ID = 'ST000000-0000-4000-8000-000000000001';
const OTHER_TEST_ID = 'ST000000-0000-4000-8000-000000000002';
const A = 'SV000000-0000-4000-8000-0000000000A0';
const B = 'SV000000-0000-4000-8000-0000000000B0';
const DAY = 86_400_000;
const START = Date.now() - 12 * DAY;

interface AgentTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

type TestRow = Partial<MJSplitTestEntity> & { Save: Mock<() => Promise<boolean>>; Revert: Mock<() => boolean> };

function testRow(id: string, name: string, status: MJSplitTestEntity['Status'], saveOk = true): TestRow {
    return {
        ID: id, Name: name, Slug: name.toLowerCase().replace(/\s+/g, '-'), Status: status, TargetKind: 'Page', PartitionStrategy: 'Thompson Sampling', MinSampleSizePerVariant: 1000,
        ConfidenceThreshold: 0.95, AttributionWindowHours: 168, StartedAt: new Date(START), EndedAt: null, WinnerVariantID: null,
        Save: vi.fn(async () => saveOk), Revert: vi.fn(() => true),
    };
}

const VARIANTS: Partial<MJSplitTestVariantEntity>[] = [
    { ID: A, SplitTestID: TEST_ID, VariantKey: 'A', Name: 'Reserve your seat', IsControl: true, IsHoldout: false, TrafficWeight: 34, AlphaPrior: null, BetaPrior: null },
    { ID: B, SplitTestID: TEST_ID, VariantKey: 'B', Name: 'Save my early-bird seat', IsControl: false, IsHoldout: false, TrafficWeight: 66, AlphaPrior: null, BetaPrior: null },
];
const GOALS: Partial<MJSplitTestGoalEntity>[] = [
    { ID: 'G1', SplitTestID: TEST_ID, Name: 'Form Submit', GoalRole: 'Primary', GoalKind: 'Engagement Event', Direction: 'Maximize', GuardrailKillThreshold: null, ConfigurationObject: { EventType: 'Form Submit', Channel: 'Web' } },
    { ID: 'G2', SplitTestID: TEST_ID, Name: 'Bounce rate', GoalRole: 'Guardrail', GoalKind: 'Engagement Event', Direction: 'Minimize', GuardrailKillThreshold: 0.65, ConfigurationObject: { EventType: 'Custom', Channel: 'Web' } },
];
const PAGES: Partial<MJPageEntity>[] = [{ ID: 'PG1', Slug: 'summit-2027', SplitTestID: TEST_ID }];

/** 300 A / 600 B assignments over 10 days; 9% vs 13.5% Form Submit; ~40% bounce; one machine event. */
function buildWorld(): { Assignments: SplitTestAssignmentRow[]; Events: EngagementEventRow[] } {
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const [arm, n, conv] of [[A, 300, 27], [B, 600, 81]] as const) {
        for (let i = 0; i < n; i++) {
            const vid = `VI${arm.slice(-2)}${String(i).padStart(4, '0')}-0000-4000-8000-000000000000`;
            const exposed = new Date(START + (i % 10) * DAY);
            assignments.push({ ID: `AS${vid}`, SplitTestID: TEST_ID, SplitTestVariantID: arm, VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: vid, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            const ev = (type: EngagementEventRow['EventType'], offset: number, machine = false): EngagementEventRow => ({ ID: `${type}-${vid}`, VisitorID: vid, EventType: type, Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: TEST_ID, SplitTestVariantID: arm, IsMachineEvent: machine, OccurredAt: new Date(exposed.getTime() + offset) });
            if (i < conv) events.push(ev('Form Submit', 3_600_000));
            if (i % 5 < 2) events.push(ev('Custom', 60_000));
        }
    }
    events.push({ ...events[0], ID: 'machine-1', IsMachineEvent: true });
    return { Assignments: assignments, Events: events };
}

function createProvider(tests: TestRow[]) {
    const world = buildWorld();
    return CreateFakeProvider<object>({
        runViewResults: (params: RunViewParams) => {
            const filterText = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
            const forTest = filterText.includes(TEST_ID);
            switch (params.EntityName) {
                case 'MJ: Split Tests': return tests;
                case 'MJ: Pages': return PAGES;
                case 'MJ: Split Test Variants': return forTest ? VARIANTS : [];
                case 'MJ: Split Test Goals': return forTest ? GOALS : [];
                case 'MJ: Split Test Assignments': return forTest ? world.Assignments : [];
                case 'MJ: Engagement Events': return forTest ? world.Events : [];
                default: return [];
            }
        },
    });
}

function createNavigationStub() {
    return {
        QueryParamChanged$: EMPTY,
        ResourceReattached$: EMPTY,
        ObserveTabQueryParams: vi.fn((): Observable<Record<string, string>> => EMPTY),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn(),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(),
    };
}

async function settle(fixture: ComponentFixture<SplitTestsResourceComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(queryParams: Record<string, string> = {}, tests = [testRow(TEST_ID, 'Summit 2027 Hero CTA', 'Running'), testRow(OTHER_TEST_ID, 'Renewal Subject', 'Draft')], nav = createNavigationStub()) {
    const notifySpy = vi.spyOn(SplitTestsResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    const fixture = RenderComponentFixture(SplitTestsResourceComponent, {
        imports: [WebStudioDashboardsModule],
        providers: [{ provide: NavigationService, useValue: nav }],
        inputs: { Provider: createProvider(tests), ParentTabId: 'tab-1' },
        setup: (instance) => {
            instance.Data = new ResourceData({ Configuration: { queryParams } });
        },
    });
    await settle(fixture);
    return { fixture, nav, notifySpy, component: fixture.componentInstance, tests };
}

function tools(nav: ReturnType<typeof createNavigationStub>): AgentTool[] {
    const calls = nav.SetAgentClientTools.mock.calls;
    return (calls[calls.length - 1]?.[1] ?? []) as AgentTool[];
}

describe('SplitTestsResourceComponent (DOM)', () => {
    let notify: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        notify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders chrome, status/target meta and KPI cards computed from assignments + human events', async () => {
        const { fixture, notifySpy } = await render();
        expect(Query(fixture, 'mj-page-layout mj-page-header')).not.toBeNull();
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(Query(fixture, '[data-testid="st-status"]')?.textContent).toContain('Running');
        expect(Query(fixture, '[data-testid="st-target"]')?.textContent).toContain('Target: Page /summit-2027');
        expect(Query(fixture, '[data-testid="st-target"]')?.textContent).toContain('day 13');
        expect(Query(fixture, '[data-testid="st-kpi-assigned"]')?.textContent?.trim()).toBe('900');
        expect(Query(fixture, '[data-testid="st-kpi-exposed"]')?.textContent?.trim()).toBe('900');
        expect(Query(fixture, '[data-testid="st-kpi-conversions"]')?.textContent?.trim()).toBe('108');
        expect(Query(fixture, '[data-testid="st-kpi-prob"]')?.textContent).toMatch(/9\d\.\d%/);
        expect(Query(fixture, '[data-testid="st-kpi-guardrails"]')?.textContent).toContain('Healthy');
    });

    it('renders the variants table, both SVG charts and guardrail rows', async () => {
        const { fixture } = await render();
        const rows = QueryAll(fixture, '[data-testid="st-variant-row"]');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('Reserve your seat');
        expect(rows[0].textContent).toContain('9.00%');
        expect(rows[1].textContent).toContain('13.50%');
        expect(rows[1].textContent).toContain('+50.0%');
        expect(QueryAll(fixture, '[data-testid="st-line-chart"] path.st-line')).toHaveLength(2);
        expect(QueryAll(fixture, '[data-testid="st-interval-chart"] circle.st-dot')).toHaveLength(2);
        expect(Query(fixture, '[data-testid="st-pvalue"]')?.textContent).toContain('p = 0.050');
        const guardrail = Query(fixture, '[data-testid="st-guardrail"]');
        expect(guardrail?.textContent).toContain('Bounce rate');
        expect(guardrail?.textContent).toContain('Within limit');
        expect(Query(fixture, '[data-testid="st-variants-card"]')?.textContent).toContain('1 machine events excluded');
    });

    it('promotes the recommended winner after a confirm and saves through the entity', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const { fixture, component, tests } = await render();
        expect(Query(fixture, '[data-testid="st-promote"]')?.textContent).toContain('Promote B');
        await component.PromoteWinner();
        expect(tests[0].Save).toHaveBeenCalledTimes(1);
        expect(tests[0].Status).toBe('Promoted');
        expect(tests[0].WinnerVariantID).toBe(B);
        expect(notify).toHaveBeenCalledWith('Promoted variant B.', 'success', 3000);
    });

    it('pauses after a confirm, and reverts when the save fails', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const failing = [testRow(TEST_ID, 'Summit 2027 Hero CTA', 'Running', false)];
        const { component, tests } = await render({}, failing);
        await component.TogglePause();
        expect(tests[0].Save).toHaveBeenCalledTimes(1);
        expect(tests[0].Revert).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith(expect.any(String), 'error', 5000);
    });

    it('never saves when the confirm is cancelled', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(false);
        const { component, tests } = await render();
        await component.TogglePause();
        await component.PromoteWinner();
        expect(tests[0].Save).not.toHaveBeenCalled();
    });

    it('honors ?test= and OnQueryParamsChanged; selection writes back to the URL', async () => {
        const { fixture, nav, component } = await render({ test: OTHER_TEST_ID });
        expect(component.SelectedTest?.Name).toBe('Renewal Subject');
        expect(component.Analytics?.Variants).toEqual([]);
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ test: TEST_ID }, 'popstate');
        await settle(fixture);
        expect(component.SelectedTest?.Name).toBe('Summit 2027 Hero CTA');
        await component.OnTestSelected(OTHER_TEST_ID);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { test: OTHER_TEST_ID }, expect.anything());
    });

    it('publishes stats context and exposes only refresh / select tools', async () => {
        const { nav, component } = await render();
        const context = nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        expect(context).toMatchObject({ Surface: 'Split Tests', SelectedTestName: 'Summit 2027 Hero CTA', Assigned: 900, RecommendedWinnerKey: 'B', GuardrailsHealthy: true });
        const names = tools(nav).map((t) => t.Name);
        expect(names).toEqual(['RefreshSplitTests', 'SelectSplitTest']);
        expect(names.some((n) => /promote|pause|resume|kill|save|delete/i.test(n))).toBe(false);
        const result = (await tools(nav).find((t) => t.Name === 'SelectSplitTest')?.Handler({ test: 'renewal' })) as { Success: boolean };
        expect(result.Success).toBe(true);
        expect(component.SelectedTest?.ID).toBe(OTHER_TEST_ID);
    });

    it('cannot promote stale analytics while switching tests', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const { component, tests } = await render({}, [
            testRow(TEST_ID, 'First', 'Running'),
            testRow(OTHER_TEST_ID, 'Second', 'Running'),
        ]);
        const pending = component.OnTestSelected(OTHER_TEST_ID);
        await component.PromoteWinner();
        await pending;
        expect(tests[1].Save).not.toHaveBeenCalled();
    });
});

// ── Open test + 6-arm (A/B/C/D/E/F) coverage ────────────────────────────────────────────────

const SIX_TEST_ID = 'ST000000-0000-4000-8000-000000000006';
const SIX_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
/** Conversions per 400 exposed visitors: F is the clear winner (13%) over control A (5%). */
const SIX_CONVERSIONS: Readonly<Record<(typeof SIX_KEYS)[number], number>> = { A: 20, B: 24, C: 26, D: 28, E: 30, F: 52 };

function sixVariantID(key: string): string {
    return `SV000000-0000-4000-8000-0000000006${key}0`;
}

function sixArmProvider(tests: TestRow[]) {
    const variants: Partial<MJSplitTestVariantEntity>[] = SIX_KEYS.map((k, i) => ({
        ID: sixVariantID(k), SplitTestID: SIX_TEST_ID, VariantKey: k, Name: `Variant ${k}`, IsControl: i === 0, IsHoldout: false, TrafficWeight: 1, AlphaPrior: null, BetaPrior: null,
    }));
    const goals = GOALS.map((g) => ({ ...g, SplitTestID: SIX_TEST_ID }));
    const assignments: SplitTestAssignmentRow[] = [];
    const events: EngagementEventRow[] = [];
    for (const key of SIX_KEYS) {
        for (let i = 0; i < 400; i++) {
            const vid = `VI0006${key}0-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
            const exposed = new Date(START + (i % 10) * DAY);
            assignments.push({ ID: `AS-${vid}`, SplitTestID: SIX_TEST_ID, SplitTestVariantID: sixVariantID(key), VisitorID: vid, PromotedFromVisitorID: null, SubjectKey: vid, AssignedAt: exposed, FirstExposedAt: exposed, ExposureCount: 1 });
            const ev = (type: EngagementEventRow['EventType'], offset: number): EngagementEventRow => ({ ID: `${type}-${vid}`, VisitorID: vid, EventType: type, Channel: 'Web', SourceEntityID: null, SourceRecordID: null, SplitTestID: SIX_TEST_ID, SplitTestVariantID: sixVariantID(key), IsMachineEvent: false, OccurredAt: new Date(exposed.getTime() + offset) });
            if (i < SIX_CONVERSIONS[key]) events.push(ev('Form Submit', 3_600_000));
            if (i % 5 === 0) events.push(ev('Custom', 60_000));
        }
    }
    return CreateFakeProvider<object>({
        runViewResults: (params: RunViewParams) => {
            const forTest = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(SIX_TEST_ID);
            switch (params.EntityName) {
                case 'MJ: Split Tests': return tests;
                case 'MJ: Pages': return [];
                case 'MJ: Split Test Variants': return forTest ? variants : [];
                case 'MJ: Split Test Goals': return forTest ? goals : [];
                case 'MJ: Split Test Assignments': return forTest ? assignments : [];
                case 'MJ: Engagement Events': return forTest ? events : [];
                default: return [];
            }
        },
    });
}

describe('SplitTestsResourceComponent — Open test + 6-arm tests (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: vi.fn() } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('opens the selected test record through NavigationService from the header "Open test" button', async () => {
        const { fixture, nav, component } = await render();
        const button = Query(fixture, '[data-testid="st-open-test"]') as HTMLButtonElement | null;
        expect(button?.classList.contains('mj-btn')).toBe(true);
        expect(button?.disabled).toBe(false);
        button?.click();
        expect(nav.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(nav.OpenEntityRecord.mock.calls[0][0]).toBe('MJ: Split Tests');
        expect(nav.OpenEntityRecord.mock.calls[0][1].GetValueByFieldName('ID')).toBe(TEST_ID);
        component.OpenTestRecord();
        expect(nav.OpenEntityRecord).toHaveBeenCalledTimes(2);
    });

    it('disables "Open test" when there is no test', async () => {
        const { fixture } = await render({}, []);
        expect((Query(fixture, '[data-testid="st-open-test"]') as HTMLButtonElement | null)?.disabled).toBe(true);
    });

    it('renders all 6 arms with distinct series colors, a dynamic P(F beats A) KPI and Promote F', async () => {
        const nav = createNavigationStub();
        const tests = [testRow(SIX_TEST_ID, 'Six-way hero', 'Running')];
        tests[0].MinSampleSizePerVariant = 100;
        const fixture = RenderComponentFixture(SplitTestsResourceComponent, {
            imports: [WebStudioDashboardsModule],
            providers: [{ provide: NavigationService, useValue: nav }],
            inputs: { Provider: sixArmProvider(tests), ParentTabId: 'tab-1' },
            setup: (instance) => {
                instance.Data = new ResourceData({ Configuration: { queryParams: {} } });
            },
        });
        await settle(fixture);

        const distinct = ['0', '1', '2', '3', '4', '5'];
        const series = (selector: string): string[] => QueryAll(fixture, selector).map((el) => el.getAttribute('data-series') ?? '');
        const rows = QueryAll(fixture, '[data-testid="st-variant-row"]');
        expect(rows).toHaveLength(6);
        expect(series('[data-testid="st-variant-row"] .st-key')).toEqual(distinct);
        expect(series('[data-testid="st-line-chart"] path.st-line')).toEqual(distinct);
        expect(series('[data-testid="st-interval-chart"] circle.st-dot')).toEqual(distinct);
        expect(QueryAll(fixture, '[data-testid="st-legend-item"]')).toHaveLength(6);
        const labelYs = QueryAll(fixture, '[data-testid="st-end-label"]').map((l) => Number(l.getAttribute('y'))).sort((a, b) => a - b);
        expect(labelYs).toHaveLength(6);
        for (let i = 1; i < labelYs.length; i++) {
            expect(labelYs[i] - labelYs[i - 1]).toBeGreaterThanOrEqual(14 - 1e-6);
        }
        expect(Query(fixture, '[data-testid="st-kpi-prob-label"]')?.textContent?.trim()).toBe('P(F beats A)');
        expect(Query(fixture, '[data-testid="st-kpi-assigned"]')?.textContent?.trim()).toBe('2,400');
        expect(QueryAll(fixture, '[data-testid="st-guardrail-arm"]')).toHaveLength(6);
        expect(Query(fixture, '[data-testid="st-promote"]')?.textContent).toContain('Promote F');
    });
});

/** In-memory `MJ: User Settings` behind `UserInfoEngine.Instance` (what the ng-shared pref helpers call). */
function installUserSettings(saved: Record<string, string> = {}) {
    const settings = new Map<string, string>(Object.entries(saved));
    const stub = {
        GetSetting: vi.fn((key: string) => settings.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            settings.set(key, value);
            return true;
        }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(stub as object as UserInfoEngine);
    return stub;
}

function savedPrefs(stub: ReturnType<typeof installUserSettings>): Record<string, unknown> | null {
    const call = stub.SetSetting.mock.calls.filter((c) => c[0] === SPLIT_TESTS_PREFS_KEY).at(-1);
    return call ? (JSON.parse(call[1]) as Record<string, unknown>) : null;
}

describe('SplitTestsResourceComponent — persisted prefs (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: vi.fn() } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        CancelPendingUserJsonSetting();
        vi.restoreAllMocks();
    });

    it('restores the last viewed test, chart layout and collapsed panels (invalid values dropped)', async () => {
        installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ LastTestID: OTHER_TEST_ID, ChartLayout: 'stacked', CollapsedPanels: ['line', 'x', 'guardrails'] }) });
        const { component } = await render();
        expect(component.SelectedTest?.Name).toBe('Renewal Subject');
        expect(component.ChartLayout).toBe('stacked');
        expect(component.CollapsedPanels).toEqual(['line', 'guardrails']);
    });

    it('falls back to the split layout when the saved layout is unknown', async () => {
        installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ ChartLayout: 'grid' }) });
        const { component } = await render();
        expect(component.ChartLayout).toBe('split');
        expect(component.SelectedTest?.ID).toBe(TEST_ID); // first Running test
    });

    it('lets a ?test= deep link beat the saved test', async () => {
        installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ LastTestID: OTHER_TEST_ID }) });
        const { component } = await render({ test: TEST_ID });
        expect(component.SelectedTest?.Name).toBe('Summit 2027 Hero CTA');
    });

    it('ignores a saved test that no longer exists', async () => {
        installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ LastTestID: 'ST000000-0000-4000-8000-0000000000FF' }) });
        const { component } = await render();
        expect(component.SelectedTest?.ID).toBe(TEST_ID);
    });

    it('persists test selection, layout and panel toggles through the debounced write', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        await component.OnTestSelected(OTHER_TEST_ID);
        component.OnChartLayoutChange('stacked');
        component.OnChartLayoutChange('bogus'); // rejected, keeps 'stacked'
        component.OnCollapsedPanelsChange(['interval', 'nope']);
        expect(stub.SetSetting).not.toHaveBeenCalled();
        await FlushPendingUserJsonSetting(SPLIT_TESTS_PREFS_KEY);
        expect(savedPrefs(stub)).toEqual({ LastTestID: OTHER_TEST_ID, ChartLayout: 'stacked', CollapsedPanels: ['interval'] });
    });

    it('flushes the pending write on destroy', async () => {
        const stub = installUserSettings();
        const { fixture, component } = await render();
        component.OnChartLayoutChange('stacked');
        fixture.destroy();
        await Promise.resolve();
        expect(savedPrefs(stub)).toMatchObject({ LastTestID: TEST_ID, ChartLayout: 'stacked' });
    });

    // Needs the rebuilt @memberjunction/ng-pages dist (ChartLayout / CollapsedPanels inputs + change outputs on the widget).
    it('binds ChartLayout + CollapsedPanels into <mj-split-test-analytics> and persists its change events', async () => {
        const stub = installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ ChartLayout: 'stacked', CollapsedPanels: ['variants'] }) });
        const { fixture } = await render();
        const widget = fixture.debugElement.query(By.css('mj-split-test-analytics')).componentInstance as {
            ChartLayout: string;
            CollapsedPanels: ReadonlyArray<string>;
            ChartLayoutChange: { emit(v: string): void };
            CollapsedPanelsChange: { emit(v: string[]): void };
        };
        expect(widget.ChartLayout).toBe('stacked');
        expect([...widget.CollapsedPanels]).toEqual(['variants']);
        widget.ChartLayoutChange.emit('split');
        widget.CollapsedPanelsChange.emit(['line']);
        await FlushPendingUserJsonSetting(SPLIT_TESTS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ ChartLayout: 'split', CollapsedPanels: ['line'] });
    });

    it('keeps saved prefs when the tab synchronously replays a ?test= deep link before they are restored (H1)', async () => {
        const stub = installUserSettings({ [SPLIT_TESTS_PREFS_KEY]: JSON.stringify({ LastTestID: TEST_ID, ChartLayout: 'stacked', CollapsedPanels: ['line'] }) });
        const params = { test: OTHER_TEST_ID };
        const nav = { ...createNavigationStub(), ObserveTabQueryParams: vi.fn(() => of(params)) };
        const { fixture, component } = await render(params, undefined, nav);
        expect(component.SelectedTestID).toBe(OTHER_TEST_ID);
        expect(component.ChartLayout).toBe('stacked');
        expect(component.CollapsedPanels).toEqual(['line']);
        fixture.destroy();
        await FlushPendingUserJsonSetting(SPLIT_TESTS_PREFS_KEY);
        expect(JSON.parse(stub.GetSetting(SPLIT_TESTS_PREFS_KEY) ?? '{}')).toEqual({ LastTestID: TEST_ID, ChartLayout: 'stacked', CollapsedPanels: ['line'] });
    });
});

/** Holds the `MJ: Split Tests` list request until `release()` — everything else resolves normally. */
function gateTestList(provider: IMetadataProvider): { release: () => void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const batch = provider as object as { RunViews(list: RunViewParams[]): Promise<RunViewResult[]> };
    const original = batch.RunViews.bind(batch);
    batch.RunViews = async (list: RunViewParams[]) => {
        if (list[0]?.EntityName === 'MJ: Split Tests') await gate;
        return original(list);
    };
    return { release };
}

describe('SplitTestsResourceComponent — list-load vs deep-link race (DOM)', () => {
    afterEach(() => {
        CancelPendingUserJsonSetting();
        vi.restoreAllMocks();
    });

    it('records a ?test= delivered while the list is loading and selects it once the list arrives (M2)', async () => {
        installUserSettings();
        const tests = [testRow(TEST_ID, 'Summit 2027 Hero CTA', 'Running'), testRow(OTHER_TEST_ID, 'Renewal Subject', 'Draft')];
        const provider = createProvider(tests);
        const { release } = gateTestList(provider);
        const fixture = RenderComponentFixture(SplitTestsResourceComponent, {
            imports: [WebStudioDashboardsModule],
            providers: [{ provide: NavigationService, useValue: createNavigationStub() }],
            inputs: { Provider: provider, ParentTabId: 'tab-1' },
            setup: (instance) => {
                instance.Data = new ResourceData({ Configuration: { queryParams: {} } });
            },
        });
        const component = fixture.componentInstance;
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ test: 'ST000000-0000-4000-8000-0000000000FF' }, 'deeplink'); // superseded request
        access.OnQueryParamsChanged({ test: OTHER_TEST_ID }, 'popstate'); // latest request wins
        expect(component.Tests).toHaveLength(0);
        release();
        await settle(fixture);
        expect(component.Tests.map((t) => t.ID)).toEqual([TEST_ID, OTHER_TEST_ID]);
        expect(component.SelectedTestID).toBe(OTHER_TEST_ID);
        expect(component.SelectedTest?.Name).toBe('Renewal Subject');
        expect(component.IsLoading).toBe(false);
    });
});

describe('SplitTestsResourceComponent — Drop / Restore arm (DOM)', () => {
    const C = 'SV000000-0000-4000-8000-0000000000C0';
    let notify: ReturnType<typeof vi.fn>;

    /** The mocked members are omitted from the entity shape before they are redefined (no incompatible intersection). */
    type VariantRow = Omit<Partial<MJSplitTestVariantEntity>, 'Save' | 'Revert' | 'LatestResult'> & {
        Save: Mock<() => Promise<boolean>>;
        Revert: Mock<() => boolean>;
        LatestResult: { CompleteMessage: string } | null;
    };

    /** The slice of a transaction group the component drives: enrolment happens via `Save()`, the commit via `Submit()`. */
    type FakeTransactionGroup = Pick<TransactionGroupBase, 'Submit'> & { Submit: Mock<() => Promise<boolean>> };

    /** A mutable variant row whose `Revert()` restores the weight / configuration it was created with. */
    function variantRow(base: Partial<MJSplitTestVariantEntity>, saveOk = true): VariantRow {
        const original = { TrafficWeight: base.TrafficWeight, Configuration: base.Configuration ?? null };
        const row: VariantRow = {
            ...base,
            Configuration: original.Configuration,
            Save: vi.fn(async () => saveOk),
            Revert: vi.fn(() => {
                row.TrafficWeight = original.TrafficWeight;
                row.Configuration = original.Configuration;
                return true;
            }),
            LatestResult: saveOk ? null : { CompleteMessage: 'weight out of range' },
        };
        return row;
    }

    function threeArms(failKey: string | null = null, eliminatedC = false, weightsAB: [number, number] = [50, 30]): VariantRow[] {
        return [
            variantRow({ ...VARIANTS[0], TrafficWeight: weightsAB[0] }, failKey !== 'A'),
            variantRow({ ...VARIANTS[1], TrafficWeight: weightsAB[1] }, failKey !== 'B'),
            variantRow({
                ID: C, SplitTestID: TEST_ID, VariantKey: 'C', Name: 'Third arm', IsControl: false, IsHoldout: false, TrafficWeight: eliminatedC ? 0 : 20, AlphaPrior: null, BetaPrior: null,
                Configuration: eliminatedC ? JSON.stringify({ Payload: { hero: 'v3' }, Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 20 }) : JSON.stringify({ Payload: { hero: 'v3' } }),
            }, failKey !== 'C'),
        ];
    }

    async function renderWith(variants: VariantRow[], status: MJSplitTestEntity['Status'] = 'Running', submitOk = true) {
        const world = buildWorld();
        const groups: FakeTransactionGroup[] = [];
        const nav = createNavigationStub();
        const runViews: RunViewParams[] = [];
        const provider = CreateFakeProvider<object>({
            runViewResults: (params: RunViewParams) => {
                runViews.push(params);
                const forTest = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(TEST_ID);
                switch (params.EntityName) {
                    case 'MJ: Split Tests': return [testRow(TEST_ID, 'Summit 2027 Hero CTA', status)];
                    case 'MJ: Split Test Variants': return forTest ? variants : [];
                    case 'MJ: Split Test Goals': return forTest ? GOALS : [];
                    case 'MJ: Split Test Assignments': return forTest ? world.Assignments : [];
                    case 'MJ: Engagement Events': return forTest ? world.Events : [];
                    default: return [];
                }
            },
        });
        provider.CreateTransactionGroup = async (): Promise<TransactionGroupBase> => {
            const group: FakeTransactionGroup = { Submit: vi.fn(async () => submitOk) };
            groups.push(group);
            return group as Partial<TransactionGroupBase> as TransactionGroupBase;
        };
        const fixture = RenderComponentFixture(SplitTestsResourceComponent, {
            imports: [WebStudioDashboardsModule],
            providers: [{ provide: NavigationService, useValue: nav }],
            inputs: { Provider: provider, ParentTabId: 'tab-1' },
            setup: (instance) => {
                instance.Data = new ResourceData({ Configuration: { queryParams: {} } });
            },
        });
        await settle(fixture);
        return { fixture, component: fixture.componentInstance, nav, runViews, groups };
    }

    /** Snapshot of every row's weight + configuration, to prove a failed drop/restore left nothing mutated. */
    const stateOf = (variants: VariantRow[]) => variants.map((v) => ({ TrafficWeight: v.TrafficWeight, Configuration: v.Configuration }));

    const variantLoads = (runViews: RunViewParams[]) => runViews.filter((p) => p.EntityName === 'MJ: Split Test Variants').length;

    beforeEach(() => {
        notify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('enables arm management only for Running / Paused tests and binds it into the widget', async () => {
        const { fixture, component } = await renderWith(threeArms());
        expect(component.CanManageVariants).toBe(true);
        expect(QueryAll(fixture, '[data-testid="st-drop-variant"]')).toHaveLength(3);
        TestBed.resetTestingModule();
        const draft = await renderWith(threeArms(), 'Draft');
        expect(draft.component.CanManageVariants).toBe(false);
        expect(Query(draft.fixture, '[data-testid="st-drop-variant"]')).toBeNull();
    });

    it('drops an arm after a confirm: saves the redistributed weights + elimination config, toasts and reloads', async () => {
        const confirm = vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms();
        const { component, runViews, groups } = await renderWith(variants);
        const loadsBefore = variantLoads(runViews);
        await component.OnDropVariant(C);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0][0]).toMatchObject({ title: expect.stringContaining('Drop C'), confirmText: 'Drop arm', message: expect.stringContaining('stops receiving new assignments') });
        // All three writes were enrolled in ONE transaction group and committed together.
        expect(groups).toHaveLength(1);
        expect(groups[0].Submit).toHaveBeenCalledTimes(1);
        const [a, b, c] = variants;
        expect(c.TrafficWeight).toBe(0);
        expect(JSON.parse(c.Configuration ?? '{}')).toMatchObject({ Payload: { hero: 'v3' }, Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 20 });
        expect(a.TrafficWeight).toBe(62.5);
        expect(b.TrafficWeight).toBe(37.5);
        expect([a.Save, b.Save, c.Save].every((s) => s.mock.calls.length === 1)).toBe(true);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('Dropped C'), 'success', 3000);
        expect(variantLoads(runViews)).toBeGreaterThan(loadsBefore + 1); // planning load + the analytics reload
        expect(component.IsSaving).toBe(false);
    });

    it('never saves when the confirm is declined', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(false);
        const variants = threeArms();
        const { component } = await renderWith(variants);
        await component.OnDropVariant(C);
        expect(variants.every((v) => v.Save.mock.calls.length === 0)).toBe(true);
        expect(variants[2].TrafficWeight).toBe(20);
    });

    it('rolls back the WHOLE drop when the transaction group fails to commit — every arm keeps its weight and Configuration', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms();
        const before = stateOf(variants);
        const { component, groups } = await renderWith(variants, 'Running', false);
        variants[0].LatestResult = { CompleteMessage: 'weight out of range' };
        await component.OnDropVariant(C);
        expect(groups).toHaveLength(1);
        expect(groups[0].Submit).toHaveBeenCalledTimes(1);
        expect(variants.every((v) => v.Revert.mock.calls.length === 1)).toBe(true);
        expect(stateOf(variants)).toEqual(before);
        expect(JSON.parse(variants[2].Configuration ?? '{}').Eliminated).not.toBe(true);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('weight out of range'), 'error', 5000);
        expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'success', expect.anything());
    });

    it('never submits and reverts every arm when one row is refused at enrolment', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms('A');
        const before = stateOf(variants);
        const { component, groups } = await renderWith(variants);
        await component.OnDropVariant(C);
        expect(groups[0].Submit).not.toHaveBeenCalled();
        expect(variants.every((v) => v.Revert.mock.calls.length === 1)).toBe(true);
        expect(stateOf(variants)).toEqual(before);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('weight out of range'), 'error', 5000);
    });

    it('rolls back the WHOLE restore when the commit fails', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms(null, true, [62.5, 37.5]);
        const before = stateOf(variants);
        const { component } = await renderWith(variants, 'Running', false);
        await component.OnRestoreVariant(C);
        expect(stateOf(variants)).toEqual(before);
        expect(JSON.parse(variants[2].Configuration ?? '{}').Eliminated).toBe(true);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('rolled back'), 'error', 5000);
    });

    it('restores an eliminated arm after a confirm: previous weight back, survivors scaled, elimination keys cleared', async () => {
        const confirm = vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms(null, true);
        variants[0].TrafficWeight = 62.5;
        variants[1].TrafficWeight = 37.5;
        const { fixture, component } = await renderWith(variants);
        expect(QueryAll(fixture, '[data-testid="st-restore-variant"]')).toHaveLength(1);
        await component.OnRestoreVariant(C);
        expect(confirm.mock.calls[0][0]).toMatchObject({ confirmText: 'Restore arm' });
        const [a, b, c] = variants;
        expect(c.TrafficWeight).toBe(20);
        expect(JSON.parse(c.Configuration ?? 'null')).toEqual({ Payload: { hero: 'v3' } });
        expect(a.TrafficWeight).toBe(50);
        expect(b.TrafficWeight).toBe(30);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('Restored C'), 'success', 3000);
    });

    it('reports a planning error (e.g. restoring an active arm) without saving anything', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const variants = threeArms();
        const { component } = await renderWith(variants);
        await component.OnRestoreVariant(C);
        expect(variants.every((v) => v.Save.mock.calls.length === 0)).toBe(true);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('not eliminated'), 'error', 5000);
    });

    it('publishes ExpectedLoss / Eliminated / ValueRemaining context and adds no mutating agent tools', async () => {
        const { nav } = await renderWith(threeArms(null, true));
        const context = nav.SetAgentContext.mock.calls.at(-1)?.[1] as { Variants: Array<{ Key: string; ExpectedLoss: number | null; Eliminated: boolean }>; ValueRemaining: number | null; ProbInROPE: number | null };
        expect(context.Variants.find((v) => v.Key === 'C')).toMatchObject({ Eliminated: true, ExpectedLoss: null });
        expect(context.Variants.find((v) => v.Key === 'B')?.ExpectedLoss).not.toBeNull();
        expect(context.ValueRemaining).not.toBeNull();
        expect(context.ProbInROPE).toBeNull();
        expect(tools(nav).map((t) => t.Name)).toEqual(['RefreshSplitTests', 'SelectSplitTest']);
    });
});
