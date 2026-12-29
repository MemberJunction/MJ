import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { GridDetailDashboardPanelConfig } from '@memberjunction/display-core';
import {
  MJ_GRID_DASHBOARD_DETAIL_RENDERER,
  type GridDashboardDetailMountRequest,
  type GridDashboardDetailRenderer,
} from '../contracts/grid-dashboard-detail.contracts';
import {
  DashboardDetailHostComponent,
  type DashboardDetailOpenDashboardEvent,
  type DashboardDetailOpenEntityRecordEvent,
} from './dashboard-detail-host.component';

function makePanelConfig(overrides: Partial<GridDetailDashboardPanelConfig> = {}): GridDetailDashboardPanelConfig {
  return {
    id: 'dash-panel-1',
    type: 'dashboard',
    title: 'AI Agent 360',
    dashboardId: '11111111-1111-4111-8111-111111111111',
    dashboardName: 'AI Agent 360 — Record Dashboard',
    boundEntityName: 'MJ: AI Agents',
    ...overrides,
  };
}

function makeProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Test User' } as UserInfo,
  } as unknown as IMetadataProvider;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('DashboardDetailHostComponent (DOM)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('renders an informative warning state when no dashboard detail renderer is registered', async () => {
    TestBed.configureTestingModule({ imports: [DashboardDetailHostComponent] });
    const fixture = TestBed.createComponent(DashboardDetailHostComponent);
    fixture.detectChanges();
    fixture.componentRef.setInput('Provider', makeProvider());
    fixture.componentRef.setInput('PanelConfig', makePanelConfig());
    fixture.componentRef.setInput('BoundRecordKey', 'ID|rec-1');
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const host = fixture.nativeElement.querySelector('.mj-dashboard-detail-host');
    expect(host?.getAttribute('data-dashboard-id')).toBe('11111111-1111-4111-8111-111111111111');
    const errorEl = fixture.nativeElement.querySelector('[data-testid="dashboard-detail-error"]');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain('not registered');
  });

  it('mounts via MJ_GRID_DASHBOARD_DETAIL_RENDERER, updates bound record in place, forwards events, and destroys cleanly', async () => {
    const updateSpy = vi.fn();
    const destroySpy = vi.fn();
    const mountCalls: GridDashboardDetailMountRequest[] = [];
    const renderer: GridDashboardDetailRenderer = {
      MountDashboard: vi.fn(async (_vcr, opts) => {
        mountCalls.push(opts);
        return {
          UpdateBoundRecord: updateSpy,
          Destroy: destroySpy,
        };
      }),
    };

    TestBed.configureTestingModule({
      imports: [DashboardDetailHostComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    });

    const fixture = TestBed.createComponent(DashboardDetailHostComponent);
    const openEntityEvents: DashboardDetailOpenEntityRecordEvent[] = [];
    const openDashboardEvents: DashboardDetailOpenDashboardEvent[] = [];
    fixture.componentInstance.OpenEntityRecordRequested.subscribe((ev) => openEntityEvents.push(ev));
    fixture.componentInstance.OpenDashboardRequested.subscribe((ev) => openDashboardEvents.push(ev));

    fixture.componentInstance.Provider = makeProvider();
    fixture.componentInstance.PanelConfig = makePanelConfig();
    fixture.componentInstance.BoundRecordKey = 'ID|rec-1';
    fixture.componentInstance.BoundRecord = { ID: 'rec-1', Name: 'Skip' };
    fixture.componentInstance.VisitedDashboardIds = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'];
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(renderer.MountDashboard).toHaveBeenCalledTimes(1);
    const capturedOpts = mountCalls[0];
    expect(capturedOpts).toBeDefined();
    expect(capturedOpts?.DashboardID).toBe('11111111-1111-4111-8111-111111111111');
    expect(capturedOpts?.BoundEntityName).toBe('MJ: AI Agents');
    expect(capturedOpts?.BoundRecordKey).toBe('ID|rec-1');
    expect(fixture.nativeElement.querySelector('[data-testid="dashboard-detail-error"]')).toBeNull();

    // Forward embedded navigation callbacks
    capturedOpts?.OnOpenEntityRecord?.('MJ: AI Prompts', 'ID|prompt-1');
    capturedOpts?.OnOpenDashboard?.('22222222-2222-4222-8222-222222222222', 'MJ: AI Prompts', 'ID|prompt-1');
    expect(openEntityEvents).toEqual([{ EntityName: 'MJ: AI Prompts', RecordKey: 'ID|prompt-1' }]);
    expect(openDashboardEvents).toEqual([
      {
        DashboardID: '22222222-2222-4222-8222-222222222222',
        BoundEntityName: 'MJ: AI Prompts',
        RecordKey: 'ID|prompt-1',
      },
    ]);

    // Updating bound record key for the same dashboard calls UpdateBoundRecord in place instead of remounting
    fixture.componentInstance.BoundRecordKey = 'ID|rec-2';
    fixture.componentInstance.BoundRecord = { ID: 'rec-2', Name: 'Sage' };
    fixture.detectChanges();
    await flushMicrotasks();
    expect(renderer.MountDashboard).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith('ID|rec-2', { ID: 'rec-2', Name: 'Sage' }, undefined);

    fixture.destroy();
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('displays an error state cleanly if renderer MountDashboard rejects', async () => {
    const renderer: GridDashboardDetailRenderer = {
      MountDashboard: vi.fn().mockRejectedValue(new Error('Dashboard access denied')),
    };
    TestBed.configureTestingModule({
      imports: [DashboardDetailHostComponent],
      providers: [{ provide: MJ_GRID_DASHBOARD_DETAIL_RENDERER, useValue: renderer }],
    });

    const fixture = TestBed.createComponent(DashboardDetailHostComponent);
    fixture.componentInstance.Provider = makeProvider();
    fixture.componentInstance.PanelConfig = makePanelConfig();
    fixture.componentInstance.BoundRecordKey = 'ID|rec-1';
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const errorEl = fixture.nativeElement.querySelector('[data-testid="dashboard-detail-error"]');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain('Dashboard access denied');
  });
});
