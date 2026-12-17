import { CommonModule } from '@angular/common';
import { describe, expect, it } from 'vitest';
import { queryAll, renderComponentFixture, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJStatTileComponent,
  MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import type { WorkQueueOverviewRow } from '../work-queue-types';
import { WorkQueueOverviewComponent } from './work-queue-overview.component';

const SAMPLE_ROWS: WorkQueueOverviewRow[] = [
  {
    TransportID: 'tr-1',
    Transport: 'Azure Service Bus',
    DriverClass: 'ServiceBusTransport',
    TopicID: 'top-1',
    Topic: 'orders.events',
    IsFifo: true,
    SubscriptionID: 'sub-1',
    Subscription: 'billing-worker',
    PartitionMode: 'Ordered',
    Status: 'Active',
    HostType: 'NodeWorker',
    HandlerKey: 'orders.billing',
    Stats: {
      SubscriptionName: 'billing-worker',
      Pending: 12,
      InFlight: 3,
      DeadLettered: 2,
      BlockedKeys: 1,
      OldestPendingAgeSeconds: 42,
      CompletedLastHour: 120,
      AsOf: '2026-11-29T12:00:00Z',
    },
    Error: null,
  },
];

describe('WorkQueueOverviewComponent (DOM)', () => {
  it('renders <mj-surface>, 4 KPI <mj-stat-tile> elements, <mj-card> transport groups, and <mj-badge> chips', () => {
    const fixture = renderComponentFixture(WorkQueueOverviewComponent, {
      imports: [
        CommonModule,
        MJSurfaceComponent,
        MJCardComponent,
        MJStatTileComponent,
        MJBadgeComponent,
        StubEmptyStateComponent,
        StubLoadingComponent,
      ],
      declarations: [WorkQueueOverviewComponent],
      inputs: {
        Rows: SAMPLE_ROWS,
        IsLoading: false,
      },
    });

    expect(queryAll(fixture, 'mj-surface.wq-kpi-strip')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-stat-tile')).toHaveLength(4);
    expect(queryAll(fixture, 'mj-card.wq-group')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-badge').length).toBeGreaterThanOrEqual(3);

    expect(fixture.componentInstance.TotalPending).toBe(12);
    expect(fixture.componentInstance.TotalInFlight).toBe(3);
    expect(fixture.componentInstance.TotalDeadLettered).toBe(2);
    expect(fixture.componentInstance.TotalBlockedKeys).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('Azure Service Bus');
    expect(fixture.nativeElement.textContent).toContain('FIFO');
  });
});
