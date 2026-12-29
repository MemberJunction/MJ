import { describe, expect, it, vi } from 'vitest';
import type { EntityInfo, RunViewParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { createFakeProvider, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  ACTIONS_SUMMARY_WIDGET_CLASS,
  ActionsSummaryWidgetComponent,
  LoadActionsSummaryWidget,
} from './actions-summary-widget.component';

async function flushWidgetLoad(detect: () => void): Promise<void> {
  await Promise.resolve();
  for (let i = 0; i < 6; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  detect();
}

describe('ActionsSummaryWidgetComponent (DOM & RunView Integration)', () => {
  it('renders KPI stat tiles, action cards/rows, badges, and triggers navigation via ClassFactory registration', async () => {
    LoadActionsSummaryWidget();
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, ACTIONS_SUMMARY_WIDGET_CLASS);
    expect(reg?.SubClass).toBe(ActionsSummaryWidgetComponent);

    type ActionTestRow =
      | { ID: string; Name: string; Status: string; Type: string }
      | { ID: string; ActionID: string; ResultCode: string; StartedAt: string };

    const actionEntities: Array<Partial<EntityInfo>> = [
      { Name: 'MJ: Actions', Fields: [] },
      { Name: 'MJ: Action Execution Logs', Fields: [] },
    ];
    const provider = createFakeProvider<ActionTestRow>({
      entities: actionEntities,
      entityByName: (name: string) => actionEntities.find(e => e.Name === name) as EntityInfo | undefined,
      runViewResults: (params: RunViewParams): ActionTestRow[] => {
        if (params.EntityName === 'MJ: Actions') {
          return [
            { ID: 'act-1', Name: 'Send Invoice Email', Status: 'Active', Type: 'Generated' },
            { ID: 'act-2', Name: 'Sync CRM Contacts', Status: 'Active', Type: 'Custom' },
            { ID: 'act-3', Name: 'Archive Legacy Leads', Status: 'Pending', Type: 'Custom' },
          ];
        }
        if (params.EntityName === 'MJ: Action Execution Logs') {
          return [
            { ID: 'log-1', ActionID: 'act-1', ResultCode: 'SUCCESS', StartedAt: '2026-11-29T10:00:00Z' },
            { ID: 'log-2', ActionID: 'act-2', ResultCode: 'FAILED', StartedAt: '2026-11-29T09:00:00Z' },
          ];
        }
        return [];
      },
    });

    const navSpy = {
      OpenEntityRecord: vi.fn(),
      SwitchToApp: vi.fn().mockResolvedValue(undefined),
    };

    const fixture = renderComponentFixture(ActionsSummaryWidgetComponent, {
      imports: [ActionsSummaryWidgetComponent],
      providers: [{ provide: NavigationService, useValue: navSpy }],
      inputs: {
        Provider: provider,
        MaxItems: 2,
      },
    });

    await flushWidgetLoad(() => fixture.detectChanges(false));

    expect(queryAll(fixture, 'mj-surface.asw-kpi-strip')).toHaveLength(1);
    const tiles = queryAll(fixture, 'mj-stat-tile.asw-kpi-tile');
    expect(tiles).toHaveLength(2);
    expect(fixture.nativeElement.textContent).toContain('Total Actions');
    expect(fixture.nativeElement.textContent).toContain('3');
    expect(fixture.nativeElement.textContent).toContain('50%');

    const rows = queryAll(fixture, 'mj-row.asw-row');
    expect(rows).toHaveLength(2);
    expect(queryAll(fixture, 'mj-card.asw-list')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-badge').length).toBeGreaterThanOrEqual(2);
    expect(fixture.nativeElement.textContent).toContain('Send Invoice Email');

    const comp = fixture.componentInstance;
    comp.OnOpenAction(comp.RecentActions[0]);
    expect(navSpy.OpenEntityRecord).toHaveBeenCalledTimes(1);

    comp.OnOpenActionsOverview();
    expect(navSpy.SwitchToApp).toHaveBeenCalledWith('Actions');
  });
});
