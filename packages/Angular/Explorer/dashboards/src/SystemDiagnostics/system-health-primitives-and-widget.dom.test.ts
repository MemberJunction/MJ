import { afterEach, describe, expect, it, vi } from 'vitest';
import { of, Subject } from 'rxjs';
import { BaseEngineRegistry, EntityInfo, LocalCacheManager, type RunViewParams, TelemetryManager } from '@memberjunction/core';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJButtonDirective,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import {
    capture,
    CreateFakeProvider,
    query,
    queryAll,
    renderComponentFixture,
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
import { HealthObservatoryComponent } from '../HealthObservatory/health-observatory.component';
import { HealthObservatoryService } from '../HealthObservatory/services/health-observatory.service';
import { SystemHealthWidgetComponent } from './system-health-widget.component';

function createErrorLogsEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'E-ERR-LOGS',
        Name: 'MJ: Error Logs',
        BaseTable: 'ErrorLog',
        BaseView: 'vwErrorLogs',
    });
}

function createHostProps(savedCalls: JsonObject[]): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'tray',
        placementId: 'pl-system-health',
        sizeClass: 'md',
        hostContext: { applicationName: 'Admin', themeMode: 'light' },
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
        OpenNavItemByName: vi.fn(async () => 'nav-tab-diag'),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
    };
    return stub as NavigationService;
}

describe('SystemHealthWidgetComponent & HealthObservatory Primitives (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders SystemHealthWidgetComponent primitives, toggles cache stats via WidgetHostProps, and emits NavigationRequested', async () => {
        vi.spyOn(BaseEngineRegistry.Instance, 'GetMemoryStats').mockReturnValue({
            totalEngines: 14,
            loadedEngines: 12,
            totalEstimatedMemoryBytes: 2_621_440,
            engineStats: [],
        });

        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        vi.spyOn(LocalCacheManager.Instance, 'GetStats').mockReturnValue({
            totalEntries: 120,
            totalSizeBytes: 65536,
            byType: {
                dataset: { count: 0, sizeBytes: 0 },
                runview: { count: 120, sizeBytes: 65536 },
                runquery: { count: 0, sizeBytes: 0 },
            },
            oldestEntry: 1,
            newestEntry: 2,
            hits: 92,
            misses: 8,
        });

        const telemetry = TelemetryManager.Instance;
        vi.spyOn(telemetry, 'GetStats').mockReturnValue({
            totalEvents: 418,
            totalPatterns: 2,
            totalInsights: 1,
            activeEvents: 0,
            byCategory: {
                RunView: { events: 200, avgMs: 12 },
                RunQuery: { events: 18, avgMs: 8 },
                Engine: { events: 100, avgMs: 4 },
                Network: { events: 50, avgMs: 25 },
                AI: { events: 20, avgMs: 110 },
                Cache: { events: 20, avgMs: 1 },
                Coalesce: { events: 5, avgMs: 2 },
                Custom: { events: 5, avgMs: 3 },
                Integration: { events: 0, avgMs: 0 },
            },
        });
        vi.spyOn(telemetry, 'GetInsights').mockReturnValue([
            {
                id: 'INS-1',
                severity: 'warning',
                analyzerName: 'DuplicateRunAnalyzer',
                category: 'RunView',
                title: 'Repeated RunView query detected',
                message: 'Repeated RunView query detected 3 times',
                suggestion: 'Coalesce or cache view query',
                relatedEventIds: ['EV-1'],
                timestamp: Date.now(),
            },
        ]);

        const provider = CreateFakeProvider({
            currentUser: { Type: 'Owner', IsOwner: true },
            entities: [createErrorLogsEntityInfo()],
            entityByName: (name: string) => (name === 'MJ: Error Logs' ? createErrorLogsEntityInfo() : undefined),
            runViewResults: (_params: RunViewParams) => [
                {
                    ID: 'ERR-101',
                    Code: 'TIMEOUT',
                    Category: 'GraphQL',
                    Message: 'Upstream query timed out after 30s',
                },
            ],
        });

        const savedSettings: JsonObject[] = [];
        const hostProps = createHostProps(savedSettings);

        const fixture = renderComponentFixture(SystemHealthWidgetComponent, {
            imports: [SystemHealthWidgetComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: {
                Provider: provider,
                WidgetHostProps: hostProps,
                Panel: {
                    id: 'pl-system-health',
                    title: 'System Health & Diagnostics',
                    partTypeId: '',
                    config: { type: 'Component' },
                },
            },
        });

        await fixture.componentInstance.loadContent();
        fixture.detectChanges();

        expect(fixture.componentInstance.LoadedEngines).toBe(12);
        expect(fixture.componentInstance.TotalEngines).toBe(14);
        expect(fixture.componentInstance.CacheHitRateDisplay).toBe('92%');
        expect(fixture.componentInstance.OverallStatusLabel).toBe('Attention');

        expect(query(fixture, 'mj-surface.sh-widget')).not.toBeNull();
        expect(query(fixture, 'mj-badge.sh-overall-pill')?.textContent).toContain('Attention');
        expect(query(fixture, 'mj-badge.sh-memory-pill')?.textContent).toContain('2.5 MB');
        expect(queryAll(fixture, 'mj-stat-tile.sh-stat-tile').length).toBe(2);
        expect(query(fixture, 'mj-card.sh-telemetry-card mj-metric')).not.toBeNull();
        expect(queryAll(fixture, 'mj-row.sh-signal-row').length).toBe(3);

        const settingsEmissions = capture(fixture.componentInstance.UserSettingsChanged);
        const toggleBtn = query(fixture, 'button.sh-toggle-btn') as HTMLButtonElement;
        toggleBtn.click();
        fixture.detectChanges();

        expect(savedSettings).toEqual([{ showCacheStats: false }]);
        expect(settingsEmissions).toEqual([{ showCacheStats: false }]);
        expect(queryAll(fixture, 'mj-stat-tile.sh-stat-tile').length).toBe(1);

        const navEvents = capture(fixture.componentInstance.NavigationRequested);
        const firstSignal = query(fixture, 'mj-row.sh-signal-row') as HTMLElement;
        firstSignal.click();
        fixture.detectChanges();

        expect(navEvents.length).toBe(1);
        expect(navEvents[0].request).toMatchObject({
            type: 'OpenNavItem',
            navItemName: 'System & Dev',
            appName: 'Admin',
        });
    });

    it('blocks SystemHealthWidgetComponent rendering and hides telemetry signals when the user lacks authorization', async () => {
        const provider = CreateFakeProvider({
            currentUser: { Type: 'User', IsOwner: false },
            entities: [createErrorLogsEntityInfo()],
        });

        const fixture = renderComponentFixture(SystemHealthWidgetComponent, {
            imports: [SystemHealthWidgetComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: {
                Provider: provider,
            },
        });

        await fixture.componentInstance.loadContent();
        fixture.detectChanges();

        expect(fixture.componentInstance.IsAuthorized).toBe(false);
        expect(fixture.componentInstance.ErrorMessage).toContain('permission');
        expect(fixture.componentInstance.Signals).toEqual([]);
        expect(queryAll(fixture, 'mj-stat-tile.sh-stat-tile').length).toBe(0);
        expect(queryAll(fixture, 'mj-row.sh-signal-row').length).toBe(0);
        expect(query(fixture, '.sh-error')?.textContent).toContain('permission');
    });

    it('renders HealthObservatoryComponent with <mj-badge>, <mj-surface>, and <mj-card> probes using UPPERCASE status union', async () => {
        const mockObservatoryService: Partial<HealthObservatoryService> = {
            RunHealthCheck: vi.fn(async () => ({
                overallStatus: 'GREEN' as const,
                mjVersion: '6.3.0',
                databasePlatform: 'sqlserver' as const,
                evaluatedAt: '2026-11-29T12:00:00Z',
                totalDurationMs: 14.2,
                mode: 'passive' as const,
                summaryCounts: { green: 2, yellow: 0, red: 0 },
                signals: [
                    {
                        code: 'SchemaParity',
                        title: 'Schema Migration Parity',
                        layer: 'Database' as const,
                        ownerApp: 'Core',
                        mode: 'passive' as const,
                        status: 'GREEN' as const,
                        summary: 'SQL Server & PostgreSQL parity clean',
                        observedMetricsJson: '{}',
                        evaluatedAt: '2026-11-29T12:00:00Z',
                        durationMs: 4.1,
                        historyPoints: [],
                    },
                    {
                        code: 'CacheHit',
                        title: 'Local Cache Health',
                        layer: 'Runtime' as const,
                        ownerApp: 'Core',
                        mode: 'passive' as const,
                        status: 'GREEN' as const,
                        summary: 'Cache hit ratio nominal at 94%',
                        observedMetricsJson: '{}',
                        evaluatedAt: '2026-11-29T12:00:00Z',
                        durationMs: 2.3,
                        historyPoints: [],
                    },
                ],
            })),
        };

        const fixture = renderComponentFixture(HealthObservatoryComponent, {
            imports: [
                MJPageLayoutComponent,
                MJPageHeaderComponent,
                MJPageBodyComponent,
                MJStatBadgeComponent,
                MJRefreshButtonComponent,
                MJButtonDirective,
                MJSurfaceComponent,
                MJCardComponent,
                MJBadgeComponent,
                MJIconComponent,
            ],
            declarations: [HealthObservatoryComponent],
            providers: [
                { provide: HealthObservatoryService, useValue: mockObservatoryService as HealthObservatoryService },
                { provide: NavigationService, useValue: createNavServiceStub() },
            ],
        });

        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-badge.status-hero-pill.status-green')?.textContent?.trim()).toBe('GREEN');
        expect(query(fixture, 'mj-surface.observatory-section')).not.toBeNull();
        expect(queryAll(fixture, 'mj-card.probe-card.probe-green').length).toBe(2);
    });
});
