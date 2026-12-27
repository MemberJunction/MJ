import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SimpleChange } from '@angular/core';
import { RenderComponentFixture, Query, QueryAll, Click } from '@memberjunction/ng-test-utils';
import { EntityMapRow, IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';
import { SchemaDriftTabComponent } from './schema-drift-tab.component';

const CONN_ID = 'C1000000-0000-4000-8000-000000000001';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const SAMPLE_MAPS: EntityMapRow[] = [
  {
    ID: 'E1000000-0000-4000-8000-000000000001',
    CompanyIntegrationID: CONN_ID,
    ExternalObjectName: 'contacts',
    ExternalObjectLabel: 'Contacts',
    EntityID: 'D1000000-0000-4000-8000-000000000001',
    SyncDirection: 'Pull',
    SyncEnabled: true,
    MatchStrategy: null,
    ConflictResolution: 'SourceWins',
    Priority: 1,
    DeleteBehavior: 'SoftDelete',
    Status: 'Active',
    Entity: 'HubSpot Contacts',
  },
];

describe('SchemaDriftTabComponent (DOM)', () => {
  const createMockDataService = () => ({
    ListCustomColumnCandidates: vi.fn(async () => ({
      Success: true,
      Message: '',
      Candidates: [
        {
          EntityName: 'HubSpot Contacts',
          SourceKey: 'lifecyclestage',
          ColumnName: 'LifecycleStage',
          InferredType: 'NVARCHAR(100)',
          NeedsColumn: true,
        },
      ],
    })),
    PromoteCustomColumns: vi.fn(async () => ({
      Success: true,
      Message: 'Promoted 1 column',
      ColumnsAdded: ['LifecycleStage'],
      SchemaUpdatePending: false,
    })),
    StartSchemaRefresh: vi.fn(async () => ({
      Success: true,
      RunID: 'RUN-001',
      Message: 'Started',
      BlockedBy: null,
    })),
    RunSchemaEvolution: vi.fn(async () => ({
      Success: true,
      HasChanges: true,
      Message: 'Applied changes',
      Warnings: ['Column LegacyCode deferred for manual review'],
    })),
    GenerateIntegrationAction: vi.fn(async () => ({
      Success: true,
      Message: 'Generated 1 action',
      Results: [{ Success: true }],
    })),
  });

  let mockData: ReturnType<typeof createMockDataService>;
  let feedback: IntegrationFeedbackService;

  beforeEach(() => {
    mockData = createMockDataService();
    feedback = new IntegrationFeedbackService();
  });

  it('loads overflow candidates, promotes selected columns, runs evolution with warnings, and generates actions', async () => {
    const fixture = RenderComponentFixture(SchemaDriftTabComponent, {
      imports: [SchemaDriftTabComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.CompanyIntegrationID = CONN_ID;
        instance.IntegrationName = 'HubSpot';
        instance.EntityMaps = SAMPLE_MAPS;
        instance.ngOnChanges({ CompanyIntegrationID: new SimpleChange('', CONN_ID, true) });
      },
    });
    await settle();
    fixture.detectChanges();

    expect(mockData.ListCustomColumnCandidates).toHaveBeenCalledWith(CONN_ID);
    expect(fixture.nativeElement.textContent).toContain('lifecyclestage');
    expect(fixture.nativeElement.textContent).toContain('Promote Selected (1)');

    // Promote selected column
    Click(fixture, '.sd-head-actions .sd-btn--primary');
    await settle();
    fixture.detectChanges();
    expect(mockData.PromoteCustomColumns).toHaveBeenCalledWith(CONN_ID, ['HubSpot Contacts']);

    // Run Schema Evolution and verify warning panel renders
    Click(fixture, '.sd-btn-row .sd-btn--primary');
    await settle();
    fixture.detectChanges();
    expect(mockData.RunSchemaEvolution).toHaveBeenCalledWith(
      CONN_ID,
      expect.objectContaining({ acceptCustomColumns: ['LifecycleStage'] })
    );
    expect(Query(fixture, '.sd-alert--warn')?.textContent).toContain('Column LegacyCode deferred for manual review');

    // Click first verb button ("Get") in Actions table
    const verbButtons = QueryAll(fixture, '.sd-verb-row button');
    expect(verbButtons.length).toBeGreaterThan(0);
    (verbButtons[0] as HTMLButtonElement).click();
    await settle();
    expect(mockData.GenerateIntegrationAction).toHaveBeenCalledWith('HubSpot', 'contacts', 'Get');
  });
});
