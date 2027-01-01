/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import {
  ComputeAdjacentPrefetchWindows,
  ComputeCalendarVisibleWindow,
  type CalendarEventModel,
  type CalendarSourceSummary,
} from '@memberjunction/calendar-core';
import { CreateFailClosedGovernancePolicy, type InboxWorkspaceData } from '../../index.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function flushMicrotasks(ticks = 6): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => Promise.resolve());
  }
  return p;
}

function makeSource(id = 'acct-1::primary'): CalendarSourceSummary {
  const [accountId, calId] = id.split('::');
  return {
    SourceID: id,
    AccountID: accountId ?? 'acct-1',
    CalendarID: calId ?? 'primary',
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

function makeBaseData(overrides?: Partial<InboxWorkspaceData>): InboxWorkspaceData {
  return {
    Threads: [],
    ChannelTypes: [],
    Accounts: [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-1',
        ChannelName: 'Outlook',
        DisplayLabel: 'Work',
        AddressOrHandle: 'user@example.com',
        IsActive: true,
        UnreadCount: 0,
      },
    ],
    Rules: [],
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
    ...overrides,
  };
}

describe('MJInboxWorkspaceController smart calendar window cache & prefetch', () => {
  const fixedNow = new Date(2026, 9, 15, 10, 0, 0, 0); // Thu Oct 15, 2026 (local)
  const w0 = ComputeCalendarVisibleWindow('week', fixedNow);
  const w0Adj = ComputeAdjacentPrefetchWindows('week', w0.StartMs, w0.EndMs);
  const wPrev = w0Adj.find((w) => w.EndMs === w0.StartMs)!;
  const wNext1 = w0Adj.find((w) => w.StartMs === w0.EndMs)!;
  const wNext2 = w0Adj.find((w) => w.StartMs === wNext1.EndMs)!;

  it('loads current week, silently prefetches adjacent weeks, and serves Next -> Prev -> Prev -> Next with zero loading skeleton and zero extra foreground fetches', async () => {
    const sources = [makeSource()];
    const eventsByStart = new Map<string, CalendarEventModel[]>([
      [wPrev.StartIso, [makeEvent('prev-1', 'Prev Week Review', new Date(wPrev.StartMs + 10 * 3600_000).toISOString(), new Date(wPrev.StartMs + 11 * 3600_000).toISOString())]],
      [w0.StartIso, [makeEvent('curr-1', 'Current Week Standup', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString())]],
      [wNext1.StartIso, [makeEvent('next-1', 'Next Week Demo', new Date(wNext1.StartMs + 10 * 3600_000).toISOString(), new Date(wNext1.StartMs + 11 * 3600_000).toISOString())]],
      [wNext2.StartIso, [makeEvent('next-2', 'Two Weeks Out', new Date(wNext2.StartMs + 10 * 3600_000).toISOString(), new Date(wNext2.StartMs + 11 * 3600_000).toISOString())]],
    ]);

    const calls: Array<{ StartIso: string; EndIso: string }> = [];
    const onLoad = vi.fn(async (startIso: string, endIso: string) => {
      calls.push({ StartIso: startIso, EndIso: endIso });
      return {
        Success: true,
        Events: eventsByStart.get(startIso) ?? [],
        Sources: sources,
        IncompleteSources: [],
      };
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CurrentUserAddress: 'user@example.com',
      CalendarNow: fixedNow,
      Callbacks: { OnLoadCalendarEvents: onLoad },
    });
    ws.Mount(host);
    await flushMicrotasks();

    // 1 initial foreground fetch (w0) + 3 silent background prefetches (next1, next2, prev1)
    expect(calls[0]).toEqual({ StartIso: w0.StartIso, EndIso: w0.EndIso });
    expect(calls.some((c) => c.StartIso === wPrev.StartIso && c.EndIso === wPrev.EndIso)).toBe(true);
    expect(calls.some((c) => c.StartIso === wNext1.StartIso && c.EndIso === wNext1.EndIso)).toBe(true);
    expect(calls.some((c) => c.StartIso === wNext2.StartIso && c.EndIso === wNext2.EndIso)).toBe(true);
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Current Week Standup');

    const countBeforePaging = calls.length;
    const clickNav = (testId: string): void => {
      const btn = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
      expect(btn).not.toBeNull();
      btn!.click();
    };

    // Next (>) -> wNext1: instant cache hit, zero loading overlay, renders Next Week Demo immediately!
    clickNav('cal-nav-next');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Next Week Demo');
    await flushMicrotasks();
    // Sliding prefetch may warm wNext3 (not wPrev/w0/wNext1/wNext2!)
    expect(calls.slice(countBeforePaging).every((c) => c.StartIso !== wNext1.StartIso)).toBe(true);

    // Prev (<) -> w0: instant cache hit, zero loading overlay, zero fetch for w0!
    const countBeforeBack0 = calls.length;
    clickNav('cal-nav-prev');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Current Week Standup');
    await flushMicrotasks();
    expect(calls.length).toBe(countBeforeBack0);

    // Prev (<) -> wPrev: instant cache hit, zero loading overlay!
    const countBeforePrev = calls.length;
    clickNav('cal-nav-prev');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Prev Week Review');
    await flushMicrotasks();
    expect(calls.slice(countBeforePrev).every((c) => c.StartIso !== wPrev.StartIso)).toBe(true);

    // Next (>) -> w0 again: instant cache hit, zero fetches!
    const countBeforeReturn0 = calls.length;
    clickNav('cal-nav-next');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Current Week Standup');
    await flushMicrotasks();
    expect(calls.length).toBe(countBeforeReturn0);

    ws.Destroy();
    host.remove();
  });

  it('deduplicates clicking Next while adjacent prefetch is still in flight onto a single request', async () => {
    const sources = [makeSource()];
    const deferredByStart = new Map<
      string,
      { Resolve: (v: { Success: boolean; Events: CalendarEventModel[]; Sources: CalendarSourceSummary[]; IncompleteSources: [] }) => void }
    >();
    const calls: string[] = [];

    const onLoad = vi.fn((startIso: string) => {
      calls.push(startIso);
      if (startIso === w0.StartIso) {
        return Promise.resolve({
          Success: true,
          Events: [makeEvent('curr-1', 'Current Event', new Date(w0.StartMs + 9 * 3600_000).toISOString(), new Date(w0.StartMs + 10 * 3600_000).toISOString())],
          Sources: sources,
          IncompleteSources: [],
        });
      }
      return new Promise<{ Success: boolean; Events: CalendarEventModel[]; Sources: CalendarSourceSummary[]; IncompleteSources: [] }>((resolve) => {
        deferredByStart.set(startIso, { Resolve: resolve });
      });
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: { OnLoadCalendarEvents: onLoad },
    });
    ws.Mount(host);
    await flushMicrotasks();

    // Prefetch for wNext1 is already in flight!
    expect(calls.filter((s) => s === wNext1.StartIso)).toHaveLength(1);
    expect(deferredByStart.has(wNext1.StartIso)).toBe(true);

    // User clicks Next (>) while wNext1 prefetch is STILL pending -> MUST NOT fire a 2nd request for wNext1!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    expect(calls.filter((s) => s === wNext1.StartIso)).toHaveLength(1);

    // Resolve the single in-flight promise -> foreground immediately renders Next Week event!
    deferredByStart.get(wNext1.StartIso)!.Resolve({
      Success: true,
      Events: [makeEvent('next-dedup', 'Deduped Next Meeting', new Date(wNext1.StartMs + 11 * 3600_000).toISOString(), new Date(wNext1.StartMs + 12 * 3600_000).toISOString())],
      Sources: sources,
      IncompleteSources: [],
    });
    await flushMicrotasks();

    expect(calls.filter((s) => s === wNext1.StartIso)).toHaveLength(1);
    expect(host.textContent).toContain('Deduped Next Meeting');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();

    ws.Destroy();
    host.remove();
  });

  it('invalidates overlapping cache on create/RSVP/cancel, bypasses cache on manual Refresh, and clears on Destroy', async () => {
    const sources = [makeSource()];
    let serverVersion = 1;
    const calls: string[] = [];

    const onLoad = vi.fn(async (startIso: string) => {
      calls.push(startIso);
      if (startIso === w0.StartIso) {
        return {
          Success: true,
          Events: [
            makeEvent(
              'e-1',
              `Version ${serverVersion} Meeting`,
              new Date(w0.StartMs + 10 * 3600_000).toISOString(),
              new Date(w0.StartMs + 11 * 3600_000).toISOString(),
            ),
          ],
          Sources: sources,
          IncompleteSources: [],
        };
      }
      return { Success: true, Events: [], Sources: sources, IncompleteSources: [] };
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: { OnLoadCalendarEvents: onLoad },
    });
    ws.Mount(host);
    await flushMicrotasks();

    expect(host.textContent).toContain('Version 1 Meeting');

    // Manual Refresh button clears cache and re-fetches current window fresh
    serverVersion = 2;
    const refreshBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-refresh"]');
    expect(refreshBtn).not.toBeNull();
    const w0CallsBeforeRefresh = calls.filter((s) => s === w0.StartIso).length;
    refreshBtn!.click();
    await flushMicrotasks();

    expect(calls.filter((s) => s === w0.StartIso).length).toBe(w0CallsBeforeRefresh + 1);
    expect(host.textContent).toContain('Version 2 Meeting');

    // Mutation on w0 invalidates w0 cache so navigating away and back re-fetches w0
    serverVersion = 3;
    const internals = ws as unknown as {
      reconcileCalendarMutation: (kind: 'create' | 'update' | 'cancel', evt: CalendarEventModel) => void;
    };
    internals.reconcileCalendarMutation(
      'update',
      makeEvent('e-1', 'Version 2 Meeting', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString()),
    );

    const w0CallsBeforeTrip = calls.filter((s) => s === w0.StartIso).length;
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks();
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-prev"]')!.click();
    await flushMicrotasks();

    expect(calls.filter((s) => s === w0.StartIso).length).toBe(w0CallsBeforeTrip + 1);
    expect(host.textContent).toContain('Version 3 Meeting');

    // Destroy clears cache cleanly
    ws.Destroy();
    const cacheInternals = ws as unknown as {
      calendarWindowCache: { GetStats: () => { WindowCount: number; InFlightCount: number } };
    };
    expect(cacheInternals.calendarWindowCache.GetStats().WindowCount).toBe(0);
    expect(cacheInternals.calendarWindowCache.GetStats().InFlightCount).toBe(0);
    host.remove();
  });

  it('swallows background prefetch failures silently without showing error toast or loading skeleton', async () => {
    const sources = [makeSource()];
    const onLoad = vi.fn(async (startIso: string) => {
      if (startIso === w0.StartIso) {
        return {
          Success: true,
          Events: [makeEvent('ok', 'Loaded OK', new Date(w0.StartMs + 9 * 3600_000).toISOString(), new Date(w0.StartMs + 10 * 3600_000).toISOString())],
          Sources: sources,
          IncompleteSources: [],
        };
      }
      throw new Error('Background prefetch network error');
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: { OnLoadCalendarEvents: onLoad },
    });
    ws.Mount(host);
    await flushMicrotasks();

    expect(host.textContent).toContain('Loaded OK');
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '').toBe('');

    ws.Destroy();
    host.remove();
  });

  it.each(['account', 'user'] as const)(
    'immediately scrubs prior calendar data and fences late responses on %s scope change (H1/H2)',
    async (kind) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const data = makeBaseData({ InitialView: 'calendar' });
      const privateEvent = makeEvent(
        'priv-a',
        'Private A',
        new Date(w0.StartMs + 10 * 3600_000).toISOString(),
        new Date(w0.StartMs + 11 * 3600_000).toISOString(),
      );
      let authorized = true;
      const ws = new MJInboxWorkspaceController({
        Data: data,
        CalendarNow: fixedNow,
        CurrentUserID: 'user-a',
        Callbacks: {
          OnLoadCalendarEvents: async (start) => ({
            Events: authorized && start === w0.StartIso ? [privateEvent] : [],
            Sources: [makeSource()],
            Success: true,
          }),
        },
      });

      try {
        ws.Mount(host);
        authorized = false;
        if (kind === 'account') {
          ws.UpdateData({ ...data, Accounts: [] });
        } else {
          await flushMicrotasks();
          expect(host.textContent).toContain('Private A');
          ws.UpdateCurrentUserID('user-b');
        }
        await flushMicrotasks();
        expect(host.textContent?.includes('Private A')).toBe(false);
      } finally {
        ws.Destroy();
        host.remove();
      }
    },
  );

  it('clears loading skeleton and reloads cleanly after InvalidateCalendarCache interrupts an in-flight load (M1)', async () => {
    const sources = [makeSource()];
    const resolvers: Array<() => void> = [];
    let callCount = 0;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: {
        OnLoadCalendarEvents: async (start) => {
          callCount++;
          if (callCount === 1) {
            await new Promise<void>((r) => resolvers.push(r));
          }
          return {
            Success: true,
            Events:
              start === w0.StartIso
                ? [makeEvent('fresh', 'Fresh After Invalidate', new Date(w0.StartMs + 9 * 3600_000).toISOString(), new Date(w0.StartMs + 10 * 3600_000).toISOString())]
                : [],
            Sources: sources,
            IncompleteSources: [],
          };
        },
      },
    });
    ws.Mount(host);
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).not.toBeNull();

    // Invalidate mid-flight -> loading clears immediately
    ws.InvalidateCalendarCache();
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();

    // Resolve stale in-flight request, switch to Inbox and back -> MUST fetch fresh & render without stuck skeleton
    resolvers.forEach((r) => r());
    await flushMicrotasks();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
    await flushMicrotasks();

    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.textContent).toContain('Fresh After Invalidate');

    ws.Destroy();
    host.remove();
  });

  it('rejects caching prefetch results that discover a new calendar source so foreground navigation reconciles sources cleanly (M3)', async () => {
    const src1 = makeSource('acct-1::primary');
    const src2 = makeSource('acct-1::team');
    let nextCalls = 0;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: {
        OnLoadCalendarEvents: async (start) => {
          if (start === w0.StartIso) {
            return { Success: true, Events: [], Sources: [src1], IncompleteSources: [] };
          }
          if (start === wNext1.StartIso) {
            nextCalls++;
            return {
              Success: true,
              Events: [
                {
                  ...makeEvent('team-1', 'Team Standup', new Date(wNext1.StartMs + 10 * 3600_000).toISOString(), new Date(wNext1.StartMs + 11 * 3600_000).toISOString()),
                  ID: 'acct-1::team::team-1',
                  SourceID: 'acct-1::team',
                  CalendarID: 'team',
                },
              ],
              Sources: [src1, src2],
              IncompleteSources: [],
            };
          }
          return { Success: true, Events: [], Sources: [src1], IncompleteSources: [] };
        },
      },
    });
    ws.Mount(host);
    await flushMicrotasks();
    expect(nextCalls).toBe(1);

    // Navigating to wNext1 must NOT serve hidden events from mismatched prefetch; it fetches & reconciles src2!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks();

    expect(nextCalls).toBe(2);
    expect(host.textContent).toContain('Team Standup');

    ws.Destroy();
    host.remove();
  });

  it('preserves full current-week events in My Day when switching to Day view on a cache hit (M4)', async () => {
    const sources = [makeSource()];
    const monEvt = makeEvent(
      'mon-1',
      'Monday Planning',
      new Date(w0.StartMs + 10 * 3600_000).toISOString(),
      new Date(w0.StartMs + 11 * 3600_000).toISOString(),
    );
    const thuEvt = makeEvent(
      'thu-1',
      'Thursday Checkin',
      new Date(w0.StartMs + (3 * 24 + 10) * 3600_000).toISOString(),
      new Date(w0.StartMs + (3 * 24 + 11) * 3600_000).toISOString(),
    );

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: {
        OnLoadCalendarEvents: async (start) => ({
          Success: true,
          Events: start === w0.StartIso ? [monEvt, thuEvt] : [],
          Sources: sources,
          IncompleteSources: [],
        }),
      },
    });
    ws.Mount(host);
    await flushMicrotasks();

    // Switch to Day view (Thursday, a sub-range cache hit of w0)
    host.querySelector<HTMLButtonElement>('[data-testid="cal-view-day-btn"]')!.click();
    await flushMicrotasks();

    const internals = ws as unknown as { myDayEvents: CalendarEventModel[] };
    expect(internals.myDayEvents.some((e) => e.ID === monEvt.ID)).toBe(true);
    expect(internals.myDayEvents.some((e) => e.ID === thuEvt.ID)).toBe(true);

    ws.Destroy();
    host.remove();
  });

  it('captures original event before awaiting cross-week update so navigating mid-save invalidates the source week too (M5)', async () => {
    const sources = [makeSource()];
    const originalEvt = makeEvent(
      'move-1',
      'Movable Review',
      new Date(w0.StartMs + 10 * 3600_000).toISOString(),
      new Date(w0.StartMs + 11 * 3600_000).toISOString(),
    );
    const movedEvt: CalendarEventModel = {
      ...originalEvt,
      StartIso: new Date(wNext1.StartMs + 10 * 3600_000).toISOString(),
      EndIso: new Date(wNext1.StartMs + 11 * 3600_000).toISOString(),
    };
    let moved = false;
    let resolveUpdate!: (res: { Success: boolean; Event: CalendarEventModel }) => void;
    let w0Calls = 0;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      Callbacks: {
        OnLoadCalendarEvents: async (start) => {
          if (start === w0.StartIso) {
            w0Calls++;
            return { Success: true, Events: moved ? [] : [originalEvt], Sources: sources, IncompleteSources: [] };
          }
          if (start === wNext1.StartIso) {
            return { Success: true, Events: moved ? [movedEvt] : [], Sources: sources, IncompleteSources: [] };
          }
          return { Success: true, Events: [], Sources: sources, IncompleteSources: [] };
        },
        OnUpdateCalendarEvent: () =>
          new Promise((resolve) => {
            resolveUpdate = resolve;
          }),
      },
    });
    ws.Mount(host);
    await flushMicrotasks();

    // Start cross-week update via calendar workspace controller's wired OnUpdateEvent callback
    const calCtrl = (
      ws as unknown as {
        calendarWorkspaceCtrl: {
          inner: { callbacks: { OnUpdateEvent?: (d: unknown) => Promise<unknown> } };
        };
      }
    ).calendarWorkspaceCtrl;
    const updatePromise = calCtrl.inner.callbacks.OnUpdateEvent!({
      ExistingEventID: originalEvt.ID,
      SourceID: originalEvt.SourceID,
      AccountID: originalEvt.AccountID,
      CalendarID: originalEvt.CalendarID,
      Subject: movedEvt.Subject,
      StartIso: movedEvt.StartIso,
      EndIso: movedEvt.EndIso,
      TimeZone: 'UTC',
      IsAllDay: false,
    });

    // Navigate away to wNext1 BEFORE the update settles!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks();

    moved = true;
    resolveUpdate({ Success: true, Event: movedEvt });
    await updatePromise;
    await flushMicrotasks();

    // Navigate back to w0 -> MUST refetch w0 (not serve stale cache with originalEvt)!
    const callsBeforeBack = w0Calls;
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-prev"]')!.click();
    await flushMicrotasks();

    expect(w0Calls).toBe(callsBeforeBack + 1);
    expect(host.textContent?.includes('Movable Review')).toBe(false);

    ws.Destroy();
    host.remove();
  });

  it.each(['switch', 'revoke'] as const)(
    'closes open event editor and wipes draft on %s (R2-H2)',
    async (kind) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const sources = [makeSource()];
      const privateEvt = makeEvent(
        'sec-1',
        'Confidential Board Review',
        new Date(w0.StartMs + 10 * 3600_000).toISOString(),
        new Date(w0.StartMs + 11 * 3600_000).toISOString(),
      );

      const ws = new MJInboxWorkspaceController({
        Data: makeBaseData({ InitialView: 'calendar' }),
        CurrentUserID: 'user-a',
        CalendarNow: fixedNow,
        Callbacks: {
          OnLoadCalendarEvents: async (start) => ({
            Success: true,
            Events: start === w0.StartIso ? [privateEvt] : [],
            Sources: sources,
            IncompleteSources: [],
          }),
          OnCreateCalendarEvent: async () => ({ Success: true }),
          OnUpdateCalendarEvent: async () => ({ Success: true }),
        },
      });
      ws.Mount(host);
      await flushMicrotasks();

      // Open create modal & type confidential subject
      host.querySelector<HTMLButtonElement>('[data-testid="cal-new-event-btn"]')!.click();
      const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]');
      expect(subjectInput).not.toBeNull();
      subjectInput!.value = 'Secret Merger Draft';
      subjectInput!.dispatchEvent(new Event('input', { bubbles: true }));

      if (kind === 'switch') {
        ws.UpdateCurrentUserID('user-b');
      } else {
        ws.InvalidatePreviewCache();
      }
      await flushMicrotasks();

      expect(host.querySelector('[data-testid="calendar-modal-subject-input"]')).toBeNull();
      expect(host.textContent?.includes('Secret Merger Draft')).toBe(false);

      ws.Destroy();
      host.remove();
    },
  );

  it('fences late create/update/RSVP mutations from before a user switch so they never populate the new user (R2-H3)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = [makeSource()];
    let resolveCreate!: (v: { Success: boolean; Event: CalendarEventModel }) => void;

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-a',
      CalendarNow: fixedNow,
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: sources, IncompleteSources: [] }),
        OnCreateCalendarEvent: () =>
          new Promise((resolve) => {
            resolveCreate = resolve;
          }),
      },
    });
    ws.Mount(host);
    await flushMicrotasks();

    const calCtrl = (
      ws as unknown as {
        calendarWorkspaceCtrl: { inner: { callbacks: { OnCreateEvent?: (d: unknown) => Promise<{ Success: boolean }> } } };
      }
    ).calendarWorkspaceCtrl;
    const pendingSave = calCtrl.inner.callbacks.OnCreateEvent!({
      SourceID: 'acct-1::primary',
      AccountID: 'acct-1',
      CalendarID: 'primary',
      Subject: 'User A Secret',
      StartIso: new Date(w0.StartMs + 10 * 3600_000).toISOString(),
      EndIso: new Date(w0.StartMs + 11 * 3600_000).toISOString(),
      TimeZone: 'UTC',
      IsAllDay: false,
    });

    // Switch to User B before User A's create resolves
    ws.UpdateCurrentUserID('user-b');
    await flushMicrotasks();

    resolveCreate({
      Success: true,
      Event: makeEvent('a-secret', 'User A Secret', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString()),
    });
    const result = await pendingSave;
    await flushMicrotasks();

    expect(result.Success).toBe(false);
    const internals = ws as unknown as { calendarEvents: CalendarEventModel[]; myDayEvents: CalendarEventModel[] };
    expect(internals.calendarEvents).toEqual([]);
    expect(internals.myDayEvents).toEqual([]);

    ws.Destroy();
    host.remove();
  });

  it('immediately prunes removed calendar sources from My Day and hydrates full week in My Day after Agenda prefetch or next-week refresh (R2-H4/M2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const src1 = makeSource('acct-1::primary');
    const src2 = makeSource('acct-1::private');
    let includeSrc2 = true;
    const monEvt = makeEvent('mon-1', 'Monday Sync', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString());
    const privEvt: CalendarEventModel = {
      ...makeEvent('priv-2', 'Private Source Event', new Date(w0.StartMs + (3 * 24 + 10) * 3600_000).toISOString(), new Date(w0.StartMs + (3 * 24 + 11) * 3600_000).toISOString()),
      ID: 'acct-1::private::priv-2',
      SourceID: 'acct-1::private',
      CalendarID: 'private',
    };

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      LayoutPrefs: { CalendarViewMode: 'agenda' },
      Callbacks: {
        OnLoadCalendarEvents: async (start, end) => {
          const sMs = new Date(start).getTime();
          const eMs = new Date(end).getTime();
          const pool = includeSrc2 ? [monEvt, privEvt] : [monEvt];
          const matching = pool.filter((evt) => {
            const es = new Date(evt.StartIso).getTime();
            const ee = new Date(evt.EndIso).getTime();
            return es < eMs && ee > sMs;
          });
          return {
            Success: true,
            Events: matching,
            Sources: includeSrc2 ? [src1, src2] : [src1],
            IncompleteSources: [],
          };
        },
      },
    });
    ws.Mount(host);
    await flushMicrotasks(12);

    // M2: Opening Agenda on Thursday prefetches prior window -> My Day MUST include Monday's event too!
    const internals = ws as unknown as { myDayEvents: CalendarEventModel[] };
    expect(internals.myDayEvents.some((e) => e.ID === monEvt.ID)).toBe(true);
    expect(internals.myDayEvents.some((e) => e.ID === privEvt.ID)).toBe(true);

    // H4: Source 2 disappears on an uncached forward navigation -> My Day immediately prunes privEvt!
    includeSrc2 = false;
    // First next hits prefetched nextWindow; second next hits server and receives updated Sources: [src1]
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks(12);
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks(12);
    expect(internals.myDayEvents.some((e) => e.ID === privEvt.ID)).toBe(false);

    // M2: Navigate back to next week (now uncached because scope changed) and Refresh -> repopulates My Day from prefetched current week!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-prev"]')!.click();
    await flushMicrotasks(12);
    await ws.RefreshCalendar();
    await flushMicrotasks(12);
    expect(internals.myDayEvents.some((e) => e.ID === monEvt.ID)).toBe(true);
    expect(internals.myDayEvents.some((e) => e.ID === privEvt.ID)).toBe(false);

    ws.Destroy();
    host.remove();
  });

  it('rejects caching prefetch when source capabilities become read-only and preserves initial load when email arrives after stable CurrentUserID (R2-L1/L2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const writableSrc = makeSource('acct-1::primary');
    const readOnlySrc: CalendarSourceSummary = {
      ...writableSrc,
      CanEdit: false,
      HealthStatus: 'ReadOnly',
      Capabilities: { ...writableSrc.Capabilities, SupportsCalendarWrite: false },
    };
    let resolveInitial!: (v: { Success: boolean; Events: CalendarEventModel[]; Sources: CalendarSourceSummary[]; IncompleteSources: [] }) => void;

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-stable',
      CurrentUserAddress: null,
      CalendarNow: fixedNow,
      Callbacks: {
        OnCreateCalendarEvent: async () => ({ Success: true }),
        OnLoadCalendarEvents: (start) => {
          if (start === w0.StartIso) {
            return new Promise((r) => {
              resolveInitial = r;
            });
          }
          if (start === wNext1.StartIso) {
            return Promise.resolve({ Success: true, Events: [], Sources: [readOnlySrc], IncompleteSources: [] });
          }
          return Promise.resolve({ Success: true, Events: [], Sources: [writableSrc], IncompleteSources: [] });
        },
      },
    });
    ws.Mount(host);

    // L2: Late email arrival while CurrentUserID is stable must NOT cancel pending initial load!
    ws.UpdateCurrentUserAddress('user@example.com');
    resolveInitial({
      Success: true,
      Events: [makeEvent('init-1', 'Initial Loaded Event', new Date(w0.StartMs + 10 * 3600_000).toISOString(), new Date(w0.StartMs + 11 * 3600_000).toISOString())],
      Sources: [writableSrc],
      IncompleteSources: [],
    });
    await flushMicrotasks(10);
    expect(host.textContent).toContain('Initial Loaded Event');

    // L1: Navigating to wNext1 where prefetch saw read-only capability must re-fetch & disable + New Event!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks(10);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="cal-new-event-btn"]')?.disabled).toBe(true);

    ws.Destroy();
    host.remove();
  });

  it('scrubs calendar & My Day state and settles loading when an account is deactivated via internal sync policy toggle (R2-M1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = [makeSource()];
    const privEvt = makeEvent(
      'toggle-1',
      'Deactivated Account Event',
      new Date(w0.StartMs + 10 * 3600_000).toISOString(),
      new Date(w0.StartMs + 11 * 3600_000).toISOString(),
    );
    let active = true;

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'inbox' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      LayoutPrefs: { ShowMyDayRail: true },
      Callbacks: {
        OnLoadCalendarEvents: async (start) => ({
          Success: true,
          Events: active && start === w0.StartIso ? [privEvt] : [],
          Sources: active ? sources : [],
          IncompleteSources: [],
        }),
        OnUpdateAccountSyncPolicy: async (req) => {
          active = Boolean(req.IsActive);
          return { Success: true, AccountID: req.AccountID, IsActive: active };
        },
      },
    });
    ws.Mount(host);
    await flushMicrotasks(10);

    const internals = ws as unknown as {
      myDayEvents: CalendarEventModel[];
      calendarIsLoading: boolean;
      handleUpdateAccountSyncPolicy: (req: { AccountID: string; IsActive: boolean }) => Promise<unknown>;
    };
    expect(internals.myDayEvents.some((e) => e.ID === privEvt.ID)).toBe(true);

    await internals.handleUpdateAccountSyncPolicy({ AccountID: 'acct-1', IsActive: false });
    await flushMicrotasks(10);

    expect(internals.myDayEvents.some((e) => e.ID === privEvt.ID)).toBe(false);
    expect(internals.calendarIsLoading).toBe(false);

    ws.Destroy();
    host.remove();
  });

  it('fences late create mutations when their source was removed by a refresh and reconciles today My Day from partial Agenda prefetch (R3-H2/M1/L1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const src1 = makeSource('acct-1::primary');
    const src2 = makeSource('acct-1::removable');
    let includeSrc2 = true;
    let thuTitle = 'Thursday V1';
    let supportsMeetingToggle = true;
    let resolveLateCreate!: (v: { Success: boolean; Event: CalendarEventModel }) => void;

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-1',
      CalendarNow: fixedNow,
      LayoutPrefs: { CalendarViewMode: 'agenda' },
      Callbacks: {
        OnCreateCalendarEvent: () =>
          new Promise((r) => {
            resolveLateCreate = r;
          }),
        OnLoadCalendarEvents: async (start, end) => {
          const sMs = new Date(start).getTime();
          const eMs = new Date(end).getTime();
          const thuEvt = makeEvent(
            'thu-v',
            thuTitle,
            new Date(w0.StartMs + (3 * 24 + 10) * 3600_000).toISOString(),
            new Date(w0.StartMs + (3 * 24 + 11) * 3600_000).toISOString(),
          );
          const evts = new Date(thuEvt.StartIso).getTime() < eMs && new Date(thuEvt.EndIso).getTime() > sMs ? [thuEvt] : [];
          const activeSrc1: CalendarSourceSummary = {
            ...src1,
            Capabilities: { ...src1.Capabilities, SupportsOnlineMeetingCreation: supportsMeetingToggle },
          };
          return {
            Success: true,
            Events: evts,
            Sources: includeSrc2 ? [activeSrc1, src2] : [activeSrc1],
            IncompleteSources: [],
          };
        },
      },
    });
    ws.Mount(host);
    await flushMicrotasks(10);

    // Start create on src2
    const calCtrl = (
      ws as unknown as {
        calendarWorkspaceCtrl: { inner: { callbacks: { OnCreateEvent?: (d: unknown) => Promise<{ Success: boolean }> } } };
      }
    ).calendarWorkspaceCtrl;
    const lateCreate = calCtrl.inner.callbacks.OnCreateEvent!({
      SourceID: 'acct-1::removable',
      AccountID: 'acct-1',
      CalendarID: 'removable',
      Subject: 'Removed Source Event',
      StartIso: new Date(w0.StartMs + (3 * 24 + 12) * 3600_000).toISOString(),
      EndIso: new Date(w0.StartMs + (3 * 24 + 13) * 3600_000).toISOString(),
      TimeZone: 'UTC',
      IsAllDay: false,
    });

    // Navigate to next Thursday's Agenda, remove src2, update Thursday title & online meeting capability, then Refresh
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks(10);
    includeSrc2 = false;
    thuTitle = 'Thursday V2';
    supportsMeetingToggle = false;
    await ws.RefreshCalendar();
    await flushMicrotasks(12);

    // R3-H2: Late create from removed source must be rejected and NOT appear in My Day
    resolveLateCreate({
      Success: true,
      Event: {
        ...makeEvent('rem-1', 'Removed Source Event', new Date(w0.StartMs + (3 * 24 + 12) * 3600_000).toISOString(), new Date(w0.StartMs + (3 * 24 + 13) * 3600_000).toISOString()),
        ID: 'acct-1::removable::rem-1',
        SourceID: 'acct-1::removable',
        CalendarID: 'removable',
      },
    });
    const lateRes = await lateCreate;
    await flushMicrotasks(6);
    expect(lateRes.Success).toBe(false);

    const internals = ws as unknown as { myDayEvents: CalendarEventModel[]; calendarSources: CalendarSourceSummary[] };
    expect(internals.myDayEvents.some((e) => e.SourceID === 'acct-1::removable')).toBe(false);
    // R3-M1: Today's updated event (Thursday V2) is hydrated in My Day even though Agenda prefetch started on Thursday
    expect(internals.myDayEvents.some((e) => e.Subject === 'Thursday V2')).toBe(true);
    // R3-L1: Updated SupportsOnlineMeetingCreation capability is reflected
    expect(internals.calendarSources[0]?.Capabilities.SupportsOnlineMeetingCreation).toBe(false);

    ws.Destroy();
    host.remove();
  });

  it('fences late creates after UpdateCalendarData([], []), preserves drafts when unrelated source drops, and warms My Day for new user after distant navigation (R4-H1/M4/M5/M6)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const src1 = makeSource('acct-1::primary');
    const src2 = makeSource('acct-1::secondary');
    let includeSrc2 = true;
    let activeUser = 'user-a';
    let resolveCreate!: (v: { Success: boolean; Event: CalendarEventModel }) => void;

    const userBTodayEvt = makeEvent(
      'ub-today',
      'User B Today Sync',
      new Date(w0.StartMs + (3 * 24 + 10) * 3600_000).toISOString(),
      new Date(w0.StartMs + (3 * 24 + 11) * 3600_000).toISOString(),
    );

    const ws = new MJInboxWorkspaceController({
      Data: makeBaseData({ InitialView: 'calendar' }),
      CurrentUserID: 'user-a',
      CalendarNow: fixedNow,
      Callbacks: {
        OnCreateCalendarEvent: () =>
          new Promise((r) => {
            resolveCreate = r;
          }),
        OnLoadCalendarEvents: async (start, end) => {
          const sMs = new Date(start).getTime();
          const eMs = new Date(end).getTime();
          const userEvts =
            activeUser === 'user-b' && new Date(userBTodayEvt.StartIso).getTime() >= sMs && new Date(userBTodayEvt.StartIso).getTime() < eMs
              ? [userBTodayEvt]
              : [];
          return {
            Success: true,
            Events: userEvts,
            Sources: includeSrc2 ? [src1, src2] : [src1],
            IncompleteSources: [],
          };
        },
      },
    });
    ws.Mount(host);
    await flushMicrotasks(10);

    // R4-M6: Open draft on unchanged primary calendar, remove secondary source on refresh -> draft stays open!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-new-event-btn"]')!.click();
    const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    subjectInput.value = 'Primary Draft';
    subjectInput.dispatchEvent(new Event('input', { bubbles: true }));
    includeSrc2 = false;
    await ws.RefreshCalendar();
    await flushMicrotasks(10);
    expect(host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')?.value).toBe('Primary Draft');

    // R4-M5: Navigate two weeks forward, switch to user-b -> My Day warms current week for user-b!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="cal-nav-next"]')!.click();
    await flushMicrotasks(10);
    activeUser = 'user-b';
    ws.UpdateCurrentUserID('user-b');
    await flushMicrotasks(12);
    const internals = ws as unknown as { myDayEvents: CalendarEventModel[] };
    expect(internals.myDayEvents.some((e) => e.Subject === 'User B Today Sync')).toBe(true);

    // R4-H1: Start create, then authoritative UpdateCalendarData([], []) removes all sources -> late create fenced!
    const calCtrl = (
      ws as unknown as {
        calendarWorkspaceCtrl: { inner: { callbacks: { OnCreateEvent?: (d: unknown) => Promise<{ Success: boolean }> } } };
      }
    ).calendarWorkspaceCtrl;
    const pendingCreate = calCtrl.inner.callbacks.OnCreateEvent!({
      SourceID: 'acct-1::primary',
      AccountID: 'acct-1',
      CalendarID: 'primary',
      Subject: 'Ghost Event',
      StartIso: new Date(w0.StartMs + (3 * 24 + 12) * 3600_000).toISOString(),
      EndIso: new Date(w0.StartMs + (3 * 24 + 13) * 3600_000).toISOString(),
      TimeZone: 'UTC',
      IsAllDay: false,
    });
    ws.UpdateCalendarData([], []);
    resolveCreate({
      Success: true,
      Event: makeEvent('ghost-1', 'Ghost Event', new Date(w0.StartMs + (3 * 24 + 12) * 3600_000).toISOString(), new Date(w0.StartMs + (3 * 24 + 13) * 3600_000).toISOString()),
    });
    const res = await pendingCreate;
    expect(res.Success).toBe(false);
    expect(internals.myDayEvents).toEqual([]);

    ws.Destroy();
    host.remove();
  });
});
