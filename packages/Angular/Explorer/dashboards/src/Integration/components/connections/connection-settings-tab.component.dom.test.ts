import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SimpleChange } from '@angular/core';
import { RenderComponentFixture, Query, QueryAll, Click } from '@memberjunction/ng-test-utils';
import { IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';
import { ConnectionSettingsTabComponent } from './connection-settings-tab.component';

const CONN_ID = 'B1000000-0000-4000-8000-000000000001';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('ConnectionSettingsTabComponent (DOM)', () => {
  const createMockDataService = () => ({
    GetSyncConfig: vi.fn(async () => ({
      Success: true,
      Message: '',
      SyncConcurrency: 4,
      MaxConcurrency: 8,
      RateLimitTokensPerSec: 10,
      RateLimitBurst: 20,
      CrossLayerPipeline: true,
      PartitionReconcile: false,
      DiscoveryTimeBudgetMs: 60000,
      FetchTimeoutMs: 30000,
      DiscoveryBatchSize: 500,
      DiscoveryMaxRecords: 500,
      DeactivateAbsent: true,
    })),
    GetConnectorSettingsSchema: vi.fn(async () => ({
      Success: true,
      Message: '',
      Settings: [
        { Key: 'syncConcurrency', Label: 'Concurrency', Description: 'Parallel maps', Tier: 'basic', Type: 'number' },
        { Key: 'rateLimit', Label: 'Rate Limit', Description: 'Tokens per sec', Tier: 'advanced', Type: 'number' },
      ],
    })),
    SetSyncConfig: vi.fn(async () => ({ Success: true, Message: 'Saved' })),
  });

  let mockData: ReturnType<typeof createMockDataService>;
  let feedback: IntegrationFeedbackService;

  beforeEach(() => {
    mockData = createMockDataService();
    feedback = new IntegrationFeedbackService();
  });

  it('loads sync config, filters settings schema by tier, and saves tuning settings', async () => {
    const fixture = RenderComponentFixture(ConnectionSettingsTabComponent, {
      imports: [ConnectionSettingsTabComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.CompanyIntegrationID = CONN_ID;
        instance.ngOnChanges({ CompanyIntegrationID: new SimpleChange('', CONN_ID, true) });
      },
    });
    await settle();
    fixture.detectChanges();

    expect(mockData.GetSyncConfig).toHaveBeenCalledWith(CONN_ID);
    expect(fixture.componentInstance.Config.SyncConcurrency).toBe(4);
    expect(QueryAll(fixture, '.set-schema-row').length).toBe(1);
    expect(Query(fixture, '.set-schema-row')?.textContent).toContain('syncConcurrency');

    // Switch to Advanced tier
    const tierButtons = QueryAll(fixture, '.set-tier-btn');
    (tierButtons[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.ActiveTier).toBe('advanced');
    expect(Query(fixture, '.set-schema-row')?.textContent).toContain('rateLimit');

    // Save tuning settings
    Click(fixture, '.set-btn--primary');
    await settle();
    fixture.detectChanges();
    expect(mockData.SetSyncConfig).toHaveBeenCalledWith(
      CONN_ID,
      expect.objectContaining({ SyncConcurrency: 4, MaxConcurrency: 8 })
    );
  });

  it('shows LoadError alert when GetSyncConfig returns failure', async () => {
    mockData.GetSyncConfig.mockResolvedValueOnce({
      Success: false,
      Message: 'Connection not found',
      SyncConcurrency: 1,
      MaxConcurrency: 1,
      RateLimitTokensPerSec: 1,
      RateLimitBurst: 1,
      CrossLayerPipeline: false,
      PartitionReconcile: false,
      DiscoveryTimeBudgetMs: 10000,
      FetchTimeoutMs: 10000,
      DiscoveryBatchSize: 100,
      DiscoveryMaxRecords: 100,
      DeactivateAbsent: false,
    });

    const fixture = RenderComponentFixture(ConnectionSettingsTabComponent, {
      imports: [ConnectionSettingsTabComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.CompanyIntegrationID = CONN_ID;
        instance.ngOnChanges({ CompanyIntegrationID: new SimpleChange('', CONN_ID, true) });
      },
    });
    await settle();
    fixture.detectChanges();

    expect(Query(fixture, '.set-error')?.textContent).toContain('Connection not found');
  });
});
