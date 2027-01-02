import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { of, Subject } from 'rxjs';
import { CompositeKey, EntityInfo, type RunViewParams } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    capture,
    CreateFakeProvider,
    query,
    queryAll,
    renderComponentFixture,
    StubLoadingComponent,
} from '@memberjunction/ng-test-utils';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJIconComponent,
    MJMetricComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { AIAgentActivityWidgetComponent } from './components/widgets/ai-agent-activity-widget.component';
import { AIOverviewHubComponent } from './components/overview/ai-overview-hub.component';

function createAgentRunEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'E-AI-AGENT-RUNS',
        Name: 'MJ: AI Agent Runs',
        BaseTable: 'AIAgentRun',
        BaseView: 'vwAIAgentRuns',
    });
}

function createWidgetHostProps(savedCalls: JsonObject[]): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'home',
        placementId: 'pl-ai-agent-activity',
        sizeClass: 'md',
        hostContext: { applicationName: 'AI', themeMode: 'light' },
        userSettings: {},
        onOpenRecord: vi.fn(async () => undefined),
        onInvokeAction: vi.fn(async () => ({ success: true })),
        onNotify: vi.fn(),
        onSaveUserSettings: vi.fn((settings: JsonObject) => {
            savedCalls.push(settings);
        }),
    };
}

function createNavServiceStub(): NavigationService {
    const stub: Partial<NavigationService> = {
        QueryParamChanged$: new Subject<never>(),
        ResourceReattached$: new Subject() as NavigationService['ResourceReattached$'],
        ObserveTabQueryParams: () => of({}),
        UpdateTabQueryParams: () => true,
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(() => 'tab-ai-run'),
        OpenNavItemByName: vi.fn(async () => 'tab-ai-nav'),
    };
    return stub as NavigationService;
}

describe('AI Primitives & AIAgentActivityWidgetComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders RunView-backed AI agent run KPIs, strips Markdown, filters failed runs, and emits NavigationRequested', async () => {
        const provider = CreateFakeProvider({
            entities: [createAgentRunEntityInfo()],
            entityByName: (name: string) => (name === 'MJ: AI Agent Runs' ? createAgentRunEntityInfo() : undefined),
            runViewResults: (_params: RunViewParams) => [
                {
                    ID: 'RUN-1',
                    AgentID: 'AG-1',
                    Agent: '**Planner Agent**',
                    Status: 'Completed',
                    Success: true,
                    StartedAt: '2026-11-29T10:00:00Z',
                    CompletedAt: '2026-11-29T10:00:12Z',
                    TotalTokensUsed: 1500,
                },
                {
                    ID: 'RUN-2',
                    AgentID: 'AG-2',
                    Agent: '### Research Bot',
                    Status: 'Failed',
                    Success: false,
                    StartedAt: '2026-11-29T10:01:00Z',
                    CompletedAt: '2026-11-29T10:01:30Z',
                    TotalTokensUsed: 800,
                    ErrorMessage: 'Timeout in `SearchTool`: [View docs](https://example.com)',
                },
                {
                    ID: 'RUN-3',
                    AgentID: 'AG-3',
                    Agent: 'Triage Agent',
                    Status: 'Running',
                    Success: null,
                    StartedAt: '2026-11-29T10:02:00Z',
                    CompletedAt: null,
                    TotalTokensUsed: 400,
                },
            ],
        });

        const savedSettings: JsonObject[] = [];
        const hostProps = createWidgetHostProps(savedSettings);

        const fixture = renderComponentFixture(AIAgentActivityWidgetComponent, {
            imports: [AIAgentActivityWidgetComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
            ],
            inputs: {
                Provider: provider,
                WidgetHostProps: hostProps,
                Panel: {
                    id: 'pl-ai-agent-activity',
                    title: 'AI Agent Activity',
                    partTypeId: '',
                    config: { type: 'Component' },
                },
            },
        });

        await fixture.componentInstance.loadContent();
        fixture.detectChanges();

        expect(query(fixture, 'mj-surface.aa-widget')).not.toBeNull();
        expect(queryAll(fixture, 'mj-stat-tile.aa-stat-tile').length).toBe(2);
        expect(query(fixture, 'mj-card.aa-token-card mj-metric')).not.toBeNull();
        expect(query(fixture, 'mj-badge.aa-active-pill')?.textContent).toContain('1 running');
        expect(query(fixture, 'mj-badge.aa-failed-pill')?.textContent).toContain('1 failed');

        const rows = queryAll(fixture, 'mj-row.aa-run-row');
        expect(rows.length).toBe(3);
        const names = queryAll(fixture, '.aa-run-name').map(el => el.textContent?.trim());
        expect(names).toEqual(['Planner Agent', 'Research Bot', 'Triage Agent']);

        const previews = queryAll(fixture, '.aa-run-preview').map(el => el.textContent?.trim());
        expect(previews[1]).toBe('Timeout in SearchTool: View docs');

        const emittedSettings = capture(fixture.componentInstance.UserSettingsChanged);
        const failedTab = queryAll(fixture, 'button.aa-filter-btn')[1] as HTMLButtonElement;
        failedTab.click();
        fixture.detectChanges();

        expect(savedSettings).toEqual([{ failedOnly: true }]);
        expect(emittedSettings).toEqual([{ failedOnly: true }]);
        expect(queryAll(fixture, 'mj-row.aa-run-row').length).toBe(1);
        expect(query(fixture, '.aa-run-name')?.textContent?.trim()).toBe('Research Bot');

        const navEvents = capture(fixture.componentInstance.NavigationRequested);
        const failedRow = query(fixture, 'mj-row.aa-run-row') as HTMLElement;
        failedRow.click();
        fixture.detectChanges();

        expect(navEvents.length).toBe(1);
        expect(navEvents[0].request).toMatchObject({
            type: 'OpenEntityRecord',
            entityName: 'MJ: AI Agent Runs',
            recordId: 'RUN-2',
        });
        void CompositeKey;
    });

    it('renders AIOverviewHubComponent with mj-surface, 4 mj-stat-tile cards, 9 mj-card tiles, and mj-badge stat pills', async () => {
        const engine = AIEngineBase.Instance;
        vi.spyOn(engine, 'Agents', 'get').mockReturnValue([
            { ID: 'A1', Name: 'Skip', Status: 'Active' },
            { ID: 'A2', Name: 'Sage', Status: 'Disabled' },
        ] as typeof engine.Agents);
        vi.spyOn(engine, 'Models', 'get').mockReturnValue([
            { ID: 'M1', Name: 'Gemini 2.5 Pro' },
            { ID: 'M2', Name: 'Claude Sonnet' },
        ] as typeof engine.Models);
        vi.spyOn(engine, 'Prompts', 'get').mockReturnValue([
            { ID: 'P1', Name: 'Summarize' },
        ] as typeof engine.Prompts);
        vi.spyOn(engine, 'Vendors', 'get').mockReturnValue([
            { ID: 'V1', Name: 'Google' },
        ] as typeof engine.Vendors);
        vi.spyOn(engine, 'AgentTypes', 'get').mockReturnValue([] as typeof engine.AgentTypes);
        vi.spyOn(engine, 'PromptCategories', 'get').mockReturnValue([] as typeof engine.PromptCategories);
        vi.spyOn(engine, 'ModelTypes', 'get').mockReturnValue([] as typeof engine.ModelTypes);
        vi.spyOn(engine, 'ModelVendors', 'get').mockReturnValue([] as typeof engine.ModelVendors);
        vi.spyOn(engine, 'Configurations', 'get').mockReturnValue([] as typeof engine.Configurations);
        vi.spyOn(engine, 'ConfigurationParams', 'get').mockReturnValue([] as typeof engine.ConfigurationParams);
        vi.spyOn(engine, 'VendorAgreements', 'get').mockReturnValue([] as typeof engine.VendorAgreements);
        vi.spyOn(engine, 'VendorAgreementTerms', 'get').mockReturnValue([] as typeof engine.VendorAgreementTerms);
        vi.spyOn(engine, 'PrivacyRequirements', 'get').mockReturnValue([] as typeof engine.PrivacyRequirements);
        vi.spyOn(engine, 'VendorAgreementCredentials', 'get').mockReturnValue([] as typeof engine.VendorAgreementCredentials);

        const fixture = renderComponentFixture(AIOverviewHubComponent, {
            imports: [
                StubLoadingComponent,
                MJButtonDirective,
                MJSurfaceComponent,
                MJCardComponent,
                MJStatTileComponent,
                MJBadgeComponent,
                MJMetricComponent,
                MJRowComponent,
                MJRowLeadingDirective,
                MJRowContentDirective,
                MJRowTrailingDirective,
                MJIconComponent,
            ],
            declarations: [AIOverviewHubComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
            ],
        });

        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.ActiveAgentCount).toBe(1);
        expect(fixture.componentInstance.ModelCount).toBe(2);
        expect(query(fixture, 'mj-surface.stats-strip')).not.toBeNull();
        expect(queryAll(fixture, 'mj-surface.stats-strip mj-stat-tile').length).toBe(4);
        expect(queryAll(fixture, 'mj-card.nav-card').length).toBe(9);
        expect(queryAll(fixture, 'mj-card.nav-card mj-badge').length).toBeGreaterThanOrEqual(12);
        expect(query(fixture, '.gov-posture-bar')).not.toBeNull();

        const navSpy = vi.spyOn(fixture.componentInstance, 'NavigateToTab');
        const firstCard = query(fixture, 'mj-card.nav-card') as HTMLElement;
        firstCard.click();
        fixture.detectChanges();

        expect(navSpy).toHaveBeenCalledWith('Analytics');
        void ChangeDetectorRef;
    });
});
