import { afterEach, describe, expect, it, vi } from 'vitest';
import { of, Subject } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { KnowledgeHubMetadataEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    MJButtonDirective,
    MJEmptyStateComponent,
    MJLeftNavComponent,
    MJLeftNavContentComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import {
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
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { ComponentBrowserComponent } from './components/browser/component-browser.component';
import { ComponentStudioStateService, type DbComponentSummary } from './services/component-studio-state.service';
import { AnalyticsResourceComponent } from '../KnowledgeHub/components/analytics/analytics-resource.component';

describe('ComponentStudio & KnowledgeHub Primitives (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders ComponentBrowserComponent cards and status badges using <mj-card> and <mj-badge>', () => {
        const state = new ComponentStudioStateService();
        const sampleComponent: DbComponentSummary = {
            ID: 'comp-1',
            Name: 'RevenueSummaryWidget',
            Namespace: 'Analytics',
            Version: '1.2.0',
            Type: 'Widget',
            Status: 'Published',
            Description: 'Executive revenue breakdown card',
            HasRequiredCustomProps: false,
            __mj_UpdatedAt: new Date('2026-11-29T10:00:00Z'),
        };
        vi.spyOn(state, 'AllComponents', 'get').mockReturnValue([sampleComponent]);
        vi.spyOn(state, 'FilteredComponents', 'get').mockReturnValue([sampleComponent]);
        vi.spyOn(state, 'IsLoading', 'get').mockReturnValue(false);

        const fixture = renderComponentFixture(ComponentBrowserComponent, {
            imports: [
                FormsModule,
                StubLoadingComponent,
                MJEmptyStateComponent,
                MJButtonDirective,
                MJSurfaceComponent,
                MJCardComponent,
                MJBadgeComponent,
                MJRowComponent,
                MJIconComponent,
            ],
            declarations: [ComponentBrowserComponent],
            providers: [
                { provide: ComponentStudioStateService, useValue: state },
            ],
        });

        fixture.detectChanges();

        expect(query(fixture, 'mj-card.component-card')).not.toBeNull();
        expect(queryAll(fixture, 'mj-badge').length).toBeGreaterThanOrEqual(3);
    });

    it('renders KnowledgeHub AnalyticsResourceComponent KPI strip with <mj-surface>, <mj-card>, and <mj-badge>', async () => {
        vi.spyOn(UserInfoEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const provider = CreateFakeProvider({
            runViewResults: () => [],
        });
        const navStub: Partial<NavigationService> = {
            QueryParamChanged$: new Subject<never>(),
            ResourceReattached$: new Subject() as NavigationService['ResourceReattached$'],
            ObserveTabQueryParams: () => of({}),
            UpdateTabQueryParams: () => true,
            SetAgentContext: vi.fn(),
            SetAgentClientTools: vi.fn(),
            OpenEntityRecord: vi.fn(),
        };
        const notifStub: Partial<MJNotificationService> = {
            CreateSimpleNotification: vi.fn(),
        };

        const fixture = renderComponentFixture(AnalyticsResourceComponent, {
            imports: [
                FormsModule,
                StubLoadingComponent,
                MJPageLayoutComponent,
                MJPageHeaderComponent,
                MJPageBodyComponent,
                MJLeftNavComponent,
                MJLeftNavContentComponent,
                MJStatBadgeComponent,
                MJEmptyStateComponent,
                MJButtonDirective,
                MJSurfaceComponent,
                MJCardComponent,
                MJBadgeComponent,
                MJRowComponent,
                MJRowLeadingDirective,
                MJRowContentDirective,
                MJRowTrailingDirective,
                MJIconComponent,
            ],
            declarations: [AnalyticsResourceComponent],
            providers: [
                { provide: NavigationService, useValue: navStub as NavigationService },
                { provide: MJNotificationService, useValue: notifStub as MJNotificationService },
            ],
            inputs: {
                Provider: provider,
            },
            autoDetect: true,
            setup: (instance) => {
                instance.IsLoading = false;
                instance.ActiveTab = 'overview';
                instance.KPIs = [
                    {
                        Label: 'Vectorized Records',
                        Value: '14,200',
                        Delta: '+12%',
                        DeltaDirection: 'up',
                        SparklinePoints: '0,10 10,8 20,4',
                        SparklineColor: 'var(--mj-brand-primary)',
                        SparklineGradId: 'grad-1',
                        DrillDownKey: 'vectors',
                    },
                    {
                        Label: 'Tagged Content',
                        Value: '9,840',
                        Delta: '+8%',
                        DeltaDirection: 'up',
                        SparklinePoints: '0,12 10,7 20,3',
                        SparklineColor: 'var(--mj-status-success)',
                        SparklineGradId: 'grad-2',
                        DrillDownKey: 'tags',
                    },
                ];
            },
        });

        await fixture.whenStable();
        fixture.componentInstance.IsLoading = false;
        fixture.componentInstance.ActiveTab = 'overview';
        fixture.componentInstance.KPIs = [
            {
                Label: 'Vectorized Records',
                Value: '14,200',
                Delta: '+12%',
                DeltaDirection: 'up',
                SparklinePoints: '0,10 10,8 20,4',
                SparklineColor: 'var(--mj-brand-primary)',
                SparklineGradId: 'grad-1',
                DrillDownKey: 'vectors',
            },
            {
                Label: 'Tagged Content',
                Value: '9,840',
                Delta: '+8%',
                DeltaDirection: 'up',
                SparklinePoints: '0,12 10,7 20,3',
                SparklineColor: 'var(--mj-status-success)',
                SparklineGradId: 'grad-2',
                DrillDownKey: 'tags',
            },
        ];
        fixture.detectChanges();

        expect(query(fixture, 'mj-surface.kpi-strip')).not.toBeNull();
        expect(queryAll(fixture, 'mj-card.kpi-card').length).toBe(2);
        expect(queryAll(fixture, 'mj-badge.kpi-delta').length).toBe(2);
    });
});
