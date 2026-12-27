import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of, Subject } from 'rxjs';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJButtonDirective,
  MJEmptyStateComponent,
  MJFilterPanelComponent,
  MJFilterPopoverComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJRefreshButtonComponent,
  MJSplitPaneComponent,
  MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import { ConnectorRunDetailComponent, ConnectorRunTableComponent, ConnectorSharePreviewComponent, type ConnectorRunRecord } from '@memberjunction/ng-integration-analytics';
import { RenderComponentFixture, CreateFakeProvider, Query, QueryAll, Click } from '@memberjunction/ng-test-utils';
import { IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationErrorBannerComponent } from '../shared/integration-error-banner.component';
import { HealthObservatoryService } from '../../../HealthObservatory/services/health-observatory.service';
import { ConnectorAnalyticsComponent } from './connector-analytics.component';

/**
 * DOM coverage for the Connector analytics page (<app-integration-connector-analytics>). The page
 * chrome and the analytics widgets are real; navigation, the integration data service and the
 * provider are doubles. The current user is an Owner, so the page has access.
 */

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class LoadingStub {
  @Input() text = '';
  @Input() size = '';
}

const HOUR = 3600_000;

function analyticsJSON(failureCause: string | null, calls: number): string {
  return JSON.stringify({
    Http: { Calls: calls, StatusCodes: { '200': calls }, Retries: 0, RateLimitHits: 0, RetryAfterSeen: 0, AuthFailures: 0, ResponseTimeP50Ms: 10, ResponseTimeP95Ms: 20 },
    Objects: [],
    FailureCause: failureCause,
    Drift: [],
    UndeclaredObjectNames: [],
    UndeclaredObjectCount: 0,
  });
}

function run(ID: string, hoursAgo: number, failureCause: string | null): ConnectorRunRecord {
  return {
    ID,
    CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
    Integration: 'Apollo',
    Status: failureCause ? 'Failed' : 'Success',
    StartedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
    AnalyticsJSON: analyticsJSON(failureCause, 5),
  };
}

/** One connector failure and one success in the last 30 days. */
const RUNS: ConnectorRunRecord[] = [
  run('R1000000-0000-4000-8000-000000000001', 1, null),
  run('R1000000-0000-4000-8000-000000000002', 2, 'connector'),
];

function fakeNavigation() {
  return {
    QueryParamChanged$: new Subject<never>(),
    ResourceReattached$: new Subject<never>(),
    ObserveTabQueryParams: () => of({}),
    UpdateTabQueryParams: vi.fn(),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
  };
}

function fakeDataService() {
  return {
    Provider: null,
    LoadIntegrationSummaries: vi.fn(async () => []),
    ComputeKPIs: vi.fn(() => ({ TotalIntegrations: 0, ActiveSyncs: 0, RecordsSyncedToday: 0, ErrorRate: 0 })),
    ComputeRelativeTime: vi.fn(() => ''),
  };
}

/** What the preview operation returns: one run in the connector section. */
const PREVIEW_JSON = JSON.stringify({
  ConsentTier: 'HealthAndAggregatedUsage',
  Sections: { ConnectorRuns: { SchemaVersion: 1, WindowEndIso: '2026-12-11T10:00:00.000Z', DroppedRowCount: 0, Tables: { Runs: [{ RunNumber: 1 }], Objects: [], MissingFields: [] } } },
});

const healthService = {
  PreviewSharePackage: vi.fn(async () => ({ payloadJson: PREVIEW_JSON, sectionRowCounts: {} })),
};

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function renderLoaded(runs: ConnectorRunRecord[] = RUNS) {
  const provider = CreateFakeProvider<ConnectorRunRecord>({ currentUser: { Type: 'Owner' }, runViewResults: runs });
  const fixture = RenderComponentFixture(ConnectorAnalyticsComponent, {
    imports: [
      CommonModule,
      FormsModule,
      MJButtonDirective,
      MJPageLayoutComponent,
      MJPageHeaderComponent,
      MJPageBodyComponent,
      MJStatBadgeComponent,
      MJRefreshButtonComponent,
      MJSplitPaneComponent,
      MJFilterPopoverComponent,
      MJFilterPanelComponent,
      MJEmptyStateComponent,
      ConnectorRunTableComponent,
      ConnectorRunDetailComponent,
      ConnectorSharePreviewComponent,
      IntegrationErrorBannerComponent,
      LoadingStub,
    ],
    declarations: [ConnectorAnalyticsComponent],
    providers: [
      { provide: NavigationService, useValue: fakeNavigation() },
      { provide: IntegrationDataService, useValue: fakeDataService() },
      { provide: HealthObservatoryService, useValue: healthService },
    ],
    setup: instance => {
      instance.Provider = provider;
      instance.Data = new ResourceData({
        Configuration: { tabId: 'connector-analytics-tab', resourceType: 'Custom', driverClass: 'IntegrationConnectorAnalytics', navItemName: 'Connector analytics' },
      });
      instance.LoadCompleteEvent = vi.fn();
    },
  });
  await settle();
  fixture.detectChanges();
  return fixture;
}

/** Each header badge as "<count> <label>". */
const badgeTexts = (fixture: Awaited<ReturnType<typeof renderLoaded>>): string[] =>
  QueryAll(fixture, '.mj-page-header-meta mj-stat-badge').map(el => {
    const count = el.querySelector('strong')?.textContent?.trim() ?? '';
    const label = el.querySelector('.mj-stat-badge-label')?.textContent?.trim() ?? '';
    return `${count} ${label}`;
  });

describe('ConnectorAnalyticsComponent (DOM)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the Refresh button in the header actions and the Filter button in the header toolbar', async () => {
    const fixture = await renderLoaded();
    expect(Query(fixture, '.mj-page-header-actions mj-refresh-button')).not.toBeNull();
    expect(Query(fixture, '.mj-page-header-row--toolbar mj-filter-popover')).not.toBeNull();
  });

  it('says "1 connector failure" when one run failed because of the connector', async () => {
    const fixture = await renderLoaded();
    expect(badgeTexts(fixture)).toContain('1 connector failure');
  });

  it('shows the "Preview what sharing sends" button in the header actions', async () => {
    const fixture = await renderLoaded();
    expect(Query(fixture, '.mj-page-header-actions [data-action="share-preview"]')?.textContent?.trim()).toBe('Preview what sharing sends');
  });

  it('shows the share preview with the returned JSON when the button is clicked', async () => {
    const fixture = await renderLoaded();
    Click(fixture, '[data-action="share-preview"]');
    await settle();
    fixture.detectChanges();
    expect(healthService.PreviewSharePackage).toHaveBeenCalledWith('HealthAndAggregatedUsage', fixture.componentInstance.ProviderToUse);
    expect(Query(fixture, 'mj-connector-share-preview [data-table="Runs"]')?.textContent).toContain('1');
    expect(Query(fixture, 'mj-connector-share-preview pre')?.textContent).toContain('WindowEndIso');
  });

  it('shows the error when the preview fails', async () => {
    healthService.PreviewSharePackage.mockRejectedValueOnce(new Error('Not allowed'));
    const fixture = await renderLoaded();
    Click(fixture, '[data-action="share-preview"]');
    await settle();
    fixture.detectChanges();
    expect(Query(fixture, '.share-preview-error')?.textContent).toContain('Not allowed');
    expect(fixture.nativeElement.textContent).not.toContain('No connector runs would be sent');
    expect(Query(fixture, '.share-preview-error [data-action="close-share-preview"]')).not.toBeNull();
  });

  it('computes TotalDriftCount from canonical top-level Drift and UndeclaredObjectCount', async () => {
    const driftRun: ConnectorRunRecord = {
      ID: 'R1000000-0000-4000-8000-000000000009',
      CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
      Integration: 'Apollo',
      Status: 'Success',
      StartedAt: new Date(Date.now() - HOUR).toISOString(),
      AnalyticsJSON: JSON.stringify({
        Http: { Calls: 9, StatusCodes: { '200': 9 }, Retries: 0, RateLimitHits: 0, RetryAfterSeen: 0, AuthFailures: 0, ResponseTimeP50Ms: 50, ResponseTimeP95Ms: 250 },
        Objects: [],
        FailureCause: null,
        Drift: [
          {
            ObjectID: 'obj-contacts',
            UndeclaredFieldNames: ['f1', 'f2'],
            UndeclaredFieldCount: 2,
            MissingDeclaredFieldIDs: ['missing-1'],
          },
        ],
        UndeclaredObjectNames: ['extra_table'],
        UndeclaredObjectCount: 1,
      }),
    };
    const fixture = await renderLoaded([driftRun]);
    expect(fixture.componentInstance.TotalDriftCount).toBe(4);
    expect(fixture.componentInstance.MaxP95Ms).toBe(250);
  });
});
