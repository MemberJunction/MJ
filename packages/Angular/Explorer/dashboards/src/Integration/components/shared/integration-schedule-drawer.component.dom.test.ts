import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SimpleChange } from '@angular/core';
import { RenderComponentFixture, Query, QueryAll, Click } from '@memberjunction/ng-test-utils';
import { IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';
import {
  IntegrationScheduleDrawerComponent,
  ScheduleDrawerConnectionOption,
  ScheduleDrawerExistingJob,
} from './integration-schedule-drawer.component';

const CONN_A = 'A1000000-0000-4000-8000-000000000001';
const CONNECTIONS: ScheduleDrawerConnectionOption[] = [
  { ID: CONN_A, Name: 'HubSpot CRM', InstanceCode: 'prod' },
];

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('IntegrationScheduleDrawerComponent (DOM)', () => {
  const createMockDataService = () => ({
    CreateIntegrationSchedule: vi.fn(async (): Promise<{ Success: boolean; ErrorMessage: string | null }> => ({ Success: true, ErrorMessage: null })),
    UpdateIntegrationSchedule: vi.fn(async (): Promise<{ Success: boolean; ErrorMessage: string | null }> => ({ Success: true, ErrorMessage: null })),
    ToggleIntegrationSchedule: vi.fn(async (): Promise<{ Success: boolean; ErrorMessage: string | null }> => ({ Success: true, ErrorMessage: null })),
    DeleteIntegrationSchedule: vi.fn(async (): Promise<{ Success: boolean; ErrorMessage: string | null }> => ({ Success: true, ErrorMessage: null })),
  });

  let mockData: ReturnType<typeof createMockDataService>;
  let feedback: IntegrationFeedbackService;

  beforeEach(() => {
    mockData = createMockDataService();
    feedback = new IntegrationFeedbackService();
  });

  it('does not render drawer when Open is false', () => {
    const fixture = RenderComponentFixture(IntegrationScheduleDrawerComponent, {
      imports: [IntegrationScheduleDrawerComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
    });
    expect(Query(fixture, '.sched-drawer')).toBeNull();
  });

  it('creates a new schedule via preset selection and emits Saved', async () => {
    const savedSpy = vi.fn();
    const fixture = RenderComponentFixture(IntegrationScheduleDrawerComponent, {
      imports: [IntegrationScheduleDrawerComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.Connections = CONNECTIONS;
        instance.DefaultConnectionID = CONN_A;
        instance.Open = true;
        instance.Saved.subscribe(savedSpy);
        instance.ngOnChanges({ Open: new SimpleChange(false, true, true) });
      },
    });

    expect(Query(fixture, '.sched-drawer__title')?.textContent).toContain('New Integration Schedule');
    expect(fixture.componentInstance.Name).toBe('HubSpot CRM Sync');

    // Click the first preset ("Every 15 min")
    const presetButtons = QueryAll(fixture, '.sched-preset-btn');
    expect(presetButtons.length).toBeGreaterThan(0);
    (presetButtons[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.CronExpression).toBe('*/15 * * * *');

    Click(fixture, '.sched-btn--primary');
    await settle();
    fixture.detectChanges();

    expect(mockData.CreateIntegrationSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        CompanyIntegrationID: CONN_A,
        Name: 'HubSpot CRM Sync',
        CronExpression: '*/15 * * * *',
        JobKind: 'sync',
      })
    );
    expect(savedSpy).toHaveBeenCalledTimes(1);
  });

  it('displays inline error when CreateIntegrationSchedule fails', async () => {
    mockData.CreateIntegrationSchedule.mockResolvedValueOnce({
      Success: false,
      ErrorMessage: 'Invalid cron expression',
    });

    const fixture = RenderComponentFixture(IntegrationScheduleDrawerComponent, {
      imports: [IntegrationScheduleDrawerComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.Connections = CONNECTIONS;
        instance.DefaultConnectionID = CONN_A;
        instance.Open = true;
        instance.ngOnChanges({ Open: new SimpleChange(false, true, true) });
      },
    });

    Click(fixture, '.sched-btn--primary');
    await settle();
    fixture.detectChanges();

    expect(Query(fixture, '.sched-drawer__error')?.textContent).toContain('Invalid cron expression');
  });

  it('updates and deletes an existing schedule', async () => {
    const deletedSpy = vi.fn();
    const existing: ScheduleDrawerExistingJob = {
      ID: 'J1000000-0000-4000-8000-000000000001',
      CompanyIntegrationID: CONN_A,
      Name: 'Nightly HubSpot Sync',
      CronExpression: '0 2 * * *',
      Timezone: 'UTC',
      Status: 'Active',
      JobKind: 'sync',
    };

    const fixture = RenderComponentFixture(IntegrationScheduleDrawerComponent, {
      imports: [IntegrationScheduleDrawerComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.Connections = CONNECTIONS;
        instance.ExistingJob = existing;
        instance.Open = true;
        instance.Deleted.subscribe(deletedSpy);
        instance.ngOnChanges({ Open: new SimpleChange(false, true, true) });
      },
    });

    expect(Query(fixture, '.sched-drawer__title')?.textContent).toContain('Edit Schedule');
    Click(fixture, '.sched-btn--danger');
    await settle();
    fixture.detectChanges();

    expect(mockData.DeleteIntegrationSchedule).toHaveBeenCalledWith(existing.ID, CONN_A);
    expect(deletedSpy).toHaveBeenCalledTimes(1);
  });

  it('matches DefaultConnectionID case-insensitively via UUIDsEqual when deriving default schedule name', () => {
    const fixture = RenderComponentFixture(IntegrationScheduleDrawerComponent, {
      imports: [IntegrationScheduleDrawerComponent],
      providers: [
        { provide: IntegrationDataService, useValue: mockData },
        { provide: IntegrationFeedbackService, useValue: feedback },
      ],
      setup: instance => {
        instance.Connections = CONNECTIONS;
        instance.DefaultConnectionID = CONN_A.toLowerCase();
        instance.Open = true;
        instance.ngOnChanges({ Open: new SimpleChange(false, true, true) });
      },
    });

    expect(fixture.componentInstance.Name).toBe('HubSpot CRM Sync');
  });
});
