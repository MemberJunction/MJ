import { describe, expect, it, vi } from 'vitest';
import type { EntityInfo, RunViewParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { createFakeProvider, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  LoadSchedulingHealthWidget,
  SCHEDULING_HEALTH_WIDGET_CLASS,
  SchedulingHealthWidgetComponent,
} from './scheduling-health-widget.component';

async function flushWidgetLoad(detect: () => void): Promise<void> {
  await Promise.resolve();
  for (let i = 0; i < 6; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  detect();
}

describe('SchedulingHealthWidgetComponent (DOM & RunView Integration)', () => {
  it('computes health score from RunView jobs and runs and renders UI primitive tiles, cards, rows, and badges', async () => {
    LoadSchedulingHealthWidget();
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, SCHEDULING_HEALTH_WIDGET_CLASS);
    expect(reg?.SubClass).toBe(SchedulingHealthWidgetComponent);

    type SchedTestRow =
      | { ID: string; Name: string; Status: string; LockToken: string | null }
      | { ID: string; ScheduledJobID: string; ScheduledJob: string; Status: string; Success: boolean };

    const schedEntities: Array<Partial<EntityInfo>> = [
      { Name: 'MJ: Scheduled Jobs', Fields: [] },
      { Name: 'MJ: Scheduled Job Runs', Fields: [] },
    ];
    const provider = createFakeProvider<SchedTestRow>({
      entities: schedEntities,
      entityByName: (name: string) => schedEntities.find(e => e.Name === name) as EntityInfo | undefined,
      runViewResults: (params: RunViewParams): SchedTestRow[] => {
        if (params.EntityName === 'MJ: Scheduled Jobs') {
          return [
            { ID: 'job-1', Name: 'Nightly Billing Sync', Status: 'Active', LockToken: null },
            { ID: 'job-2', Name: 'Hourly Vector Reindex', Status: 'Active', LockToken: 'lock-abc' },
            { ID: 'job-3', Name: 'Weekly Cleanup', Status: 'Paused', LockToken: null },
          ];
        }
        if (params.EntityName === 'MJ: Scheduled Job Runs') {
          return [
            { ID: 'run-1', ScheduledJobID: 'job-1', ScheduledJob: 'Nightly Billing Sync', Status: 'Completed', Success: true },
            { ID: 'run-2', ScheduledJobID: 'job-2', ScheduledJob: 'Hourly Vector Reindex', Status: 'Failed', Success: false },
          ];
        }
        return [];
      },
    });

    const navSpy = {
      OpenEntityRecord: vi.fn(),
    };

    const fixture = renderComponentFixture(SchedulingHealthWidgetComponent, {
      imports: [SchedulingHealthWidgetComponent],
      providers: [{ provide: NavigationService, useValue: navSpy }],
      inputs: {
        Provider: provider,
        MaxRuns: 4,
      },
    });

    await flushWidgetLoad(() => fixture.detectChanges(false));

    expect(queryAll(fixture, 'mj-surface.shw-kpi-strip')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-stat-tile.shw-kpi-tile')).toHaveLength(2);
    // HealthScore = 100 - (1 failure * 5) - (1 locked job * 10) = 85
    expect(fixture.componentInstance.HealthScore).toBe(85);
    expect(fixture.componentInstance.ActiveJobCount).toBe(2);
    expect(fixture.componentInstance.LockedJobCount).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('Health Score');
    expect(fixture.nativeElement.textContent).toContain('85');
    expect(fixture.nativeElement.textContent).toContain('1 locked');

    const rows = queryAll(fixture, 'mj-row.shw-row');
    expect(rows).toHaveLength(2);
    expect(queryAll(fixture, 'mj-card.shw-list')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-badge').length).toBeGreaterThanOrEqual(2);

    const comp = fixture.componentInstance;
    comp.OnOpenRun(comp.RecentRuns[0]);
    expect(navSpy.OpenEntityRecord).toHaveBeenCalledTimes(1);
  });
});
