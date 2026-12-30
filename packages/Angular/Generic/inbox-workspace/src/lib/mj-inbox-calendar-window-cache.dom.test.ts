import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import {
  ComputeAdjacentPrefetchWindows,
  ComputeCalendarVisibleWindow,
  type CalendarEventModel,
  type CalendarSourceSummary,
} from '@memberjunction/calendar-core';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function flushAsync(ticks = 8): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => new Promise<void>((r) => setTimeout(r, 0)));
  }
  return p;
}

function makeSource(): CalendarSourceSummary {
  return {
    SourceID: 'acct-1::primary',
    AccountID: 'acct-1',
    CalendarID: 'primary',
    DisplayName: 'Work Calendar',
    AccountEmail: 'user@example.com',
    ProviderDriver: 'OutlookGraph',
    ProviderName: 'Microsoft Graph',
    ColorSlot: 'brand',
    IsPrimary: true,
    CanEdit: true,
    Visible: true,
    BlocksAvailability: true,
    HealthStatus: 'Healthy',
    Capabilities: {
      SupportsCalendarRead: true,
      SupportsCalendarWrite: true,
      SupportsFreeBusy: true,
      SupportsFindMeetingTimes: true,
      SupportsRSVP: true,
      SupportsRecurrence: true,
      SupportsOnlineMeetingCreation: true,
      OnlineMeetingProvider: 'teams',
      SupportsMultipleCalendars: true,
      SupportsRoomResources: false,
      SupportsIncrementalSync: false,
    },
  };
}

function makeEvent(id: string, subject: string, startIso: string, endIso: string): CalendarEventModel {
  return {
    ID: `acct-1::primary::${id}`,
    SourceID: 'acct-1::primary',
    AccountID: 'acct-1',
    CalendarID: 'primary',
    ExternalEventID: id,
    Subject: subject,
    StartIso: startIso,
    EndIso: endIso,
    IsAllDay: false,
    IsOrganizer: false,
    Attendees: [],
    IsCancelled: false,
    ShowAs: 'busy',
    ResponseStatus: 'None',
    ColorSlot: 'brand',
    ProviderLabel: 'Outlook',
  };
}

describe('MJInboxConnectedWorkspaceComponent smart calendar window cache', () => {
  it('prefetches adjacent weeks silently and serves Next -> Prev -> Prev -> Next with zero extra foreground fetches and zero loading skeleton', async () => {
    const now = new Date();
    const w0 = ComputeCalendarVisibleWindow('week', now);
    const adj = ComputeAdjacentPrefetchWindows('week', w0.StartMs, w0.EndMs);
    const wPrev = adj.find((w) => w.EndMs === w0.StartMs)!;
    const wNext1 = adj.find((w) => w.StartMs === w0.EndMs)!;
    const wNext2 = adj.find((w) => w.StartMs === wNext1.EndMs)!;

    const sources = [makeSource()];
    const eventsByStart = new Map<string, CalendarEventModel[]>([
      [wPrev.StartIso, [makeEvent('prev', 'Previous Week Sync', new Date(wPrev.StartMs + 10 * 3600_000).toISOString(), new Date(wPrev.StartMs + 11 * 3600_000).toISOString())]],
      [w0.StartIso, [makeEvent('curr', 'Current Week Sync', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString())]],
      [wNext1.StartIso, [makeEvent('next1', 'Next Week Sync', new Date(wNext1.StartMs + 10 * 3600_000).toISOString(), new Date(wNext1.StartMs + 11 * 3600_000).toISOString())]],
      [wNext2.StartIso, [makeEvent('next2', 'Next+1 Week Sync', new Date(wNext2.StartMs + 10 * 3600_000).toISOString(), new Date(wNext2.StartMs + 11 * 3600_000).toISOString())]],
    ]);

    const listEventCalls: Array<{ WindowStartIso: string; WindowEndIso: string }> = [];
    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'user-1', Name: 'Test User', Email: 'user@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: '[]',
              TotalCount: 0,
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  ChannelName: 'Outlook',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'user@example.com',
                  IsActive: true,
                  UnreadCount: 0,
                },
              ]),
              ChannelTypesJSON: '[]',
            },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } };
        }
        if (key === 'Calendar.ListEvents') {
          const startIso = String(input?.['WindowStartIso'] ?? '');
          const endIso = String(input?.['WindowEndIso'] ?? '');
          listEventCalls.push({ WindowStartIso: startIso, WindowEndIso: endIso });
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              Events: eventsByStart.get(startIso) ?? [],
              Sources: sources,
              IncompleteSources: [],
            },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }),
    } as unknown as IMetadataProvider;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    fixture.componentInstance.InitialView = 'calendar';
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(listEventCalls[0]?.WindowStartIso).toBe(w0.StartIso);
    expect(listEventCalls.some((c) => c.WindowStartIso === wPrev.StartIso)).toBe(true);
    expect(listEventCalls.some((c) => c.WindowStartIso === wNext1.StartIso)).toBe(true);
    expect(el.textContent).toContain('Current Week Sync');
    expect(el.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();

    // Next (>) -> instant hit
    const callsBeforeNext = listEventCalls.length;
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    expect(el.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(el.textContent).toContain('Next Week Sync');
    await flushAsync(4);
    expect(listEventCalls.slice(callsBeforeNext).every((c) => c.WindowStartIso !== wNext1.StartIso)).toBe(true);

    // Prev (<) -> back to current week, zero fetches
    const callsBeforePrev0 = listEventCalls.length;
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-prev"]')!.click();
    expect(el.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(el.textContent).toContain('Current Week Sync');
    await flushAsync(4);
    expect(listEventCalls.length).toBe(callsBeforePrev0);

    // Prev (<) -> previous week, instant hit
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-prev"]')!.click();
    expect(el.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(el.textContent).toContain('Previous Week Sync');
    await flushAsync(4);

    // Next (>) -> back to current week, zero fetches
    const callsBeforeBackCurr = listEventCalls.length;
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    expect(el.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(el.textContent).toContain('Current Week Sync');
    await flushAsync(4);
    expect(listEventCalls.length).toBe(callsBeforeBackCurr);

    // Manual Refresh bypasses cache and fetches current week again
    const w0CallsBeforeRefresh = listEventCalls.filter((c) => c.WindowStartIso === w0.StartIso).length;
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-refresh"]')!.click();
    await flushAsync(4);
    expect(listEventCalls.filter((c) => c.WindowStartIso === w0.StartIso).length).toBe(w0CallsBeforeRefresh + 1);

    // Destroy cleans up cleanly
    fixture.destroy();
  });

  it('deduplicates clicking Next while prefetch is in-flight and ignores late responses after ngOnDestroy', async () => {
    const now = new Date();
    const w0 = ComputeCalendarVisibleWindow('week', now);
    const adj = ComputeAdjacentPrefetchWindows('week', w0.StartMs, w0.EndMs);
    const wNext1 = adj.find((w) => w.StartMs === w0.EndMs)!;
    const sources = [makeSource()];

    const pendingByStart = new Map<string, (res: RemoteOpResult<unknown>) => void>();
    const listEventStarts: string[] = [];

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: 'user-2', Name: 'User Two', Email: 'u2@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn((key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListThreads') {
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ThreadsJSON: '[]', TotalCount: 0, AccountsJSON: '[]', ChannelTypesJSON: '[]' },
          });
        }
        if (key === 'Inbox.GetGovernance') {
          return Promise.resolve({ Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' } });
        }
        if (key === 'Calendar.ListEvents') {
          const startIso = String(input?.['WindowStartIso'] ?? '');
          listEventStarts.push(startIso);
          if (startIso === w0.StartIso) {
            return Promise.resolve({
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Success: true,
                Events: [makeEvent('c0', 'Week Zero', new Date(w0.StartMs + 9 * 3600_000).toISOString(), new Date(w0.StartMs + 10 * 3600_000).toISOString())],
                Sources: sources,
                IncompleteSources: [],
              },
            });
          }
          return new Promise<RemoteOpResult<unknown>>((resolve) => {
            pendingByStart.set(startIso, resolve);
          });
        }
        return Promise.resolve({ Success: true, ResultCode: 'SUCCESS', Output: { Success: true } });
      }),
    } as unknown as IMetadataProvider;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    fixture.componentInstance.InitialView = 'calendar';
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(listEventStarts.filter((s) => s === wNext1.StartIso)).toHaveLength(1);

    // Click Next while wNext1 prefetch is STILL pending -> deduplicated onto same Promise!
    el.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    expect(listEventStarts.filter((s) => s === wNext1.StartIso)).toHaveLength(1);

    // Destroy BEFORE pending prefetches settle -> resolving late must not throw or mutate DOM!
    fixture.destroy();
    for (const resolve of pendingByStart.values()) {
      resolve({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { Success: true, Events: [], Sources: sources, IncompleteSources: [] },
      });
    }
    await flushAsync(4);
    expect(listEventStarts.filter((s) => s === wNext1.StartIso)).toHaveLength(1);
  });
});
