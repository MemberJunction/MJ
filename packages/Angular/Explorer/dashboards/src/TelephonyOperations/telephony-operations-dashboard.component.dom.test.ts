import { CommonModule } from '@angular/common';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MJPageSearchComponent,
  MJRefreshButtonComponent,
  MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import { TelephonyOperationsDashboardComponent } from './telephony-operations-dashboard.component';
import type {
  InteractionEventRecordLike,
  InteractionRecordLike,
  PhoneNumberRecordLike,
} from './telephony-operations-agent-context';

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

describe('TelephonyOperationsDashboardComponent DOM', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders KPI cards and excludes RoomObservation audit events from the Escalations metric in the DOM', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockReturnValue(undefined);

    const nowIso = new Date().toISOString();
    const interactions: InteractionRecordLike[] = [
      {
        ID: 'int-dom-1',
        Channel: 'Phone',
        Direction: 'Inbound',
        Status: 'Ended',
        AgentSessionID: null,
        RoomName: 'call-dom-1',
        PhoneNumberID: null,
        RemoteAddress: '+15551234567',
        StartedAt: nowIso,
        AnsweredAt: nowIso,
        EndedAt: nowIso,
        EndReason: 'Completed',
        RecordingEnabled: false,
        CostEstimate: 0.25,
      },
    ];

    const events: InteractionEventRecordLike[] = [
      {
        ID: 'evt-transfer-1',
        InteractionID: 'int-dom-1',
        EventType: 'Transferred',
        OccurredAt: nowIso,
        ActorUserID: null,
        ActorAgentID: null,
        Details: null,
      },
      {
        ID: 'evt-escalation-1',
        InteractionID: 'int-dom-1',
        EventType: 'Escalated',
        OccurredAt: nowIso,
        ActorUserID: null,
        ActorAgentID: null,
        Details: JSON.stringify({ Reason: 'Customer requested specialist' }),
      },
      {
        ID: 'evt-obs-start-audit',
        InteractionID: 'int-dom-1',
        EventType: 'Escalated',
        OccurredAt: nowIso,
        ActorUserID: 'user-obs-1',
        ActorAgentID: null,
        Details: JSON.stringify({
          AuditCategory: 'RoomObservation',
          Transition: 'ObservationStarted',
          RoomName: 'call-dom-1',
          ObserverIdentity: 'user-obs-1',
          Authorized: true,
        }),
      },
      {
        ID: 'evt-barge-start-audit',
        InteractionID: 'int-dom-1',
        EventType: 'Escalated',
        OccurredAt: nowIso,
        ActorUserID: 'user-obs-1',
        ActorAgentID: null,
        Details: JSON.stringify({
          AuditCategory: 'RoomObservation',
          Transition: 'BargeStarted',
          RoomName: 'call-dom-1',
          ObserverIdentity: 'user-obs-1',
          Authorized: true,
        }),
      },
    ];

    const phoneNumbers: PhoneNumberRecordLike[] = [];

    const fakeProvider = CreateFakeProvider<
      InteractionRecordLike | InteractionEventRecordLike | PhoneNumberRecordLike
    >({
      currentUser: { Type: 'Owner' },
      runViewResults: (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Interactions') {
          return interactions;
        }
        if (params.EntityName === 'MJ: Interaction Events') {
          return events;
        }
        if (params.EntityName === 'MJ: Phone Numbers') {
          return phoneNumbers;
        }
        return [];
      },
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map((params) => {
          if (params.EntityName === 'MJ: Interactions') {
            return { Success: true, Results: interactions, RowCount: interactions.length, TotalRowCount: interactions.length } as RunViewResult;
          }
          if (params.EntityName === 'MJ: Interaction Events') {
            return { Success: true, Results: events, RowCount: events.length, TotalRowCount: events.length } as RunViewResult;
          }
          return { Success: true, Results: phoneNumbers, RowCount: 0, TotalRowCount: 0 } as RunViewResult;
        }),
    } as RunView);

    const fixture = RenderComponentFixture(TelephonyOperationsDashboardComponent, {
      imports: [
        CommonModule,
        MJPageLayoutComponent,
        MJPageHeaderComponent,
        MJPageBodyComponent,
        MJPageSearchComponent,
        MJRefreshButtonComponent,
        MJStatBadgeComponent,
      ],
      declarations: [TelephonyOperationsDashboardComponent],
      providers: [{ provide: NavigationService, useValue: fakeNavigation() }],
      inputs: { Provider: fakeProvider },
    });

    await fixture.whenStable();
    fixture.detectChanges();

    const kpiCards = QueryAll(fixture, '.kpi-card');
    const transfersAndEscalationsCard = kpiCards.find((card) =>
      card.textContent?.includes('Transfers & Esc.'),
    );

    expect(transfersAndEscalationsCard).toBeDefined();
    expect(transfersAndEscalationsCard?.querySelector('.kpi-value')?.textContent?.trim()).toBe('1 / 1');
  });
});
