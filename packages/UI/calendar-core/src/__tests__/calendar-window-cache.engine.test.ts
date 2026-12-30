import { describe, expect, it, vi } from 'vitest';
import {
  BuildCalendarCacheScopeKey,
  CalendarEventStableKey,
  CalendarWindowCache,
  ComputeAdjacentPrefetchWindows,
  ComputeCalendarVisibleWindow,
  ComputeFetchWindowForMode,
  DEFAULT_CALENDAR_CACHE_MAX_WINDOWS,
  DEFAULT_CALENDAR_CACHE_TTL_MS,
  DoesEventOverlapWindow,
  type CalendarEventModel,
  type CalendarIncompleteSourceModel,
  type CalendarWindowFetchResult,
} from '../index.js';

function makeEvent(overrides: Partial<CalendarEventModel> & { ID: string; StartIso: string; EndIso: string }): CalendarEventModel {
  return {
    SourceID: 'acct-1::primary',
    AccountID: 'acct-1',
    CalendarID: 'primary',
    ExternalEventID: overrides.ExternalEventID ?? overrides.ID,
    Subject: overrides.Subject ?? 'Test Event',
    IsAllDay: false,
    IsOrganizer: true,
    Attendees: [],
    IsCancelled: false,
    ShowAs: 'busy',
    ResponseStatus: 'Accepted',
    ColorSlot: 'brand',
    ProviderLabel: 'Outlook',
    ...overrides,
  };
}

function utcMs(iso: string): number {
  return new Date(iso).getTime();
}

describe('CalendarWindowCache & L0 window planning', () => {
  describe('BuildCalendarCacheScopeKey', () => {
    it('normalizes case, deduplicates, and sorts account and source IDs deterministically', () => {
      const k1 = BuildCalendarCacheScopeKey({
        UserID: 'USER-ABC',
        AccountIDs: ['Acct-2', 'acct-1', 'ACCT-2'],
        CalendarSourceIDs: ['acct-2::work', 'acct-1::primary'],
      });
      const k2 = BuildCalendarCacheScopeKey({
        UserID: '  user-abc  ',
        AccountIDs: ['acct-1', 'acct-2'],
        CalendarSourceIDs: ['ACCT-1::PRIMARY', 'ACCT-2::WORK'],
      });
      expect(k1).toBe(k2);
    });

    it('isolates different users, different active accounts, and different calendar sources', () => {
      const base = BuildCalendarCacheScopeKey({
        UserID: 'u-1',
        AccountIDs: ['a-1'],
        CalendarSourceIDs: ['a-1::primary'],
      });
      const otherUser = BuildCalendarCacheScopeKey({
        UserID: 'u-2',
        AccountIDs: ['a-1'],
        CalendarSourceIDs: ['a-1::primary'],
      });
      const otherAccount = BuildCalendarCacheScopeKey({
        UserID: 'u-1',
        AccountIDs: ['a-1', 'a-2'],
        CalendarSourceIDs: ['a-1::primary'],
      });
      const otherSource = BuildCalendarCacheScopeKey({
        UserID: 'u-1',
        AccountIDs: ['a-1'],
        CalendarSourceIDs: ['a-1::secondary'],
      });
      expect(base).not.toBe(otherUser);
      expect(base).not.toBe(otherAccount);
      expect(base).not.toBe(otherSource);
    });
  });

  describe('CalendarEventStableKey & DoesEventOverlapWindow', () => {
    it('derives stable case-insensitive key from (AccountID, CalendarID, ExternalEventID)', () => {
      const evtA = makeEvent({
        ID: 'ACCT-1::PRIMARY::EXT-99',
        AccountID: 'ACCT-1',
        CalendarID: 'PRIMARY',
        ExternalEventID: 'EXT-99',
        StartIso: '2026-10-12T14:00:00.000Z',
        EndIso: '2026-10-12T15:00:00.000Z',
      });
      const evtB = makeEvent({
        ID: 'different-client-id',
        AccountID: 'acct-1',
        CalendarID: 'primary',
        ExternalEventID: 'ext-99',
        StartIso: '2026-10-12T14:00:00.000Z',
        EndIso: '2026-10-12T15:00:00.000Z',
      });
      expect(CalendarEventStableKey(evtA)).toBe(CalendarEventStableKey(evtB));
    });

    it('matches overlapping timed, multi-day, and all-day events while excluding boundary-disjoint events', () => {
      const wStart = utcMs('2026-10-12T00:00:00.000Z');
      const wEnd = utcMs('2026-10-19T00:00:00.000Z');

      const inside = makeEvent({ ID: 'e1', StartIso: '2026-10-14T10:00:00.000Z', EndIso: '2026-10-14T11:00:00.000Z' });
      const straddleStart = makeEvent({ ID: 'e2', StartIso: '2026-10-11T22:00:00.000Z', EndIso: '2026-10-12T02:00:00.000Z' });
      const straddleEnd = makeEvent({ ID: 'e3', StartIso: '2026-10-18T23:00:00.000Z', EndIso: '2026-10-19T02:00:00.000Z' });
      const spansEntire = makeEvent({ ID: 'e4', StartIso: '2026-10-01T00:00:00.000Z', EndIso: '2026-10-31T00:00:00.000Z', IsAllDay: true });
      const endsAtStart = makeEvent({ ID: 'e5', StartIso: '2026-10-11T23:00:00.000Z', EndIso: '2026-10-12T00:00:00.000Z' });
      const startsAtEnd = makeEvent({ ID: 'e6', StartIso: '2026-10-19T00:00:00.000Z', EndIso: '2026-10-19T01:00:00.000Z' });
      const allDaySingle = makeEvent({ ID: 'e7', StartIso: '2026-10-15T00:00:00.000Z', EndIso: '2026-10-16T00:00:00.000Z', IsAllDay: true });

      expect(DoesEventOverlapWindow(inside, wStart, wEnd)).toBe(true);
      expect(DoesEventOverlapWindow(straddleStart, wStart, wEnd)).toBe(true);
      expect(DoesEventOverlapWindow(straddleEnd, wStart, wEnd)).toBe(true);
      expect(DoesEventOverlapWindow(spansEntire, wStart, wEnd)).toBe(true);
      expect(DoesEventOverlapWindow(allDaySingle, wStart, wEnd)).toBe(true);
      expect(DoesEventOverlapWindow(endsAtStart, wStart, wEnd)).toBe(false);
      expect(DoesEventOverlapWindow(startsAtEnd, wStart, wEnd)).toBe(false);
    });
  });

  describe('Range coverage, merging, deduplication, TTL, LRU, and scope isolation', () => {
    it('serves exact and sub-range hits with overlapping event filtering', () => {
      let now = 1_000_000;
      const cache = new CalendarWindowCache({ Clock: () => now });
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1', AccountIDs: ['a-1'] });

      const monEvt = makeEvent({ ID: 'mon', StartIso: '2026-10-12T15:00:00.000Z', EndIso: '2026-10-12T16:00:00.000Z' });
      const wedEvt = makeEvent({ ID: 'wed', StartIso: '2026-10-14T15:00:00.000Z', EndIso: '2026-10-14T16:00:00.000Z' });
      const multiDay = makeEvent({ ID: 'span', StartIso: '2026-10-13T00:00:00.000Z', EndIso: '2026-10-16T00:00:00.000Z', IsAllDay: true });

      cache.StoreWindow(scope, utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-19T00:00:00.000Z'), [monEvt, wedEvt, multiDay]);

      // Exact range hit
      const weekHit = cache.GetCoveredEvents(scope, utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-19T00:00:00.000Z'));
      expect(weekHit.Hit).toBe(true);
      expect(weekHit.IsStale).toBe(false);
      expect(weekHit.Events.map((e) => e.ID)).toEqual(['mon', 'span', 'wed']);

      // Sub-range (Wednesday only) includes wedEvt AND overlapping multiDay, excludes monEvt
      const wedHit = cache.GetCoveredEvents(scope, utcMs('2026-10-14T00:00:00.000Z'), utcMs('2026-10-15T00:00:00.000Z'));
      expect(wedHit.Hit).toBe(true);
      expect(wedHit.Events.map((e) => e.ID)).toEqual(['span', 'wed']);

      // Partially uncovered range misses
      const partialMiss = cache.GetCoveredEvents(scope, utcMs('2026-10-15T00:00:00.000Z'), utcMs('2026-10-22T00:00:00.000Z'));
      expect(partialMiss.Hit).toBe(false);
      expect(partialMiss.Events).toEqual([]);
    });

    it('merges contiguous/overlapping windows, deduplicates by stable key, and prefers newer fetched copy', () => {
      let now = 1_000_000;
      const cache = new CalendarWindowCache({ Clock: () => now });
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1', AccountIDs: ['a-1'] });

      const sharedOld = makeEvent({
        ID: 'a-1::primary::ext-shared',
        AccountID: 'a-1',
        CalendarID: 'primary',
        ExternalEventID: 'ext-shared',
        Subject: 'Old Title',
        StartIso: '2026-10-18T22:00:00.000Z',
        EndIso: '2026-10-19T02:00:00.000Z',
      });
      const sharedNew = makeEvent({
        ID: 'A-1::PRIMARY::EXT-SHARED',
        AccountID: 'A-1',
        CalendarID: 'PRIMARY',
        ExternalEventID: 'EXT-SHARED',
        Subject: 'Updated Title',
        StartIso: '2026-10-18T22:00:00.000Z',
        EndIso: '2026-10-19T02:00:00.000Z',
      });
      const w1Only = makeEvent({ ID: 'w1', StartIso: '2026-10-13T10:00:00.000Z', EndIso: '2026-10-13T11:00:00.000Z' });
      const w2Only = makeEvent({ ID: 'w2', StartIso: '2026-10-21T10:00:00.000Z', EndIso: '2026-10-21T11:00:00.000Z' });

      cache.StoreWindow(scope, utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-19T00:00:00.000Z'), [w1Only, sharedOld]);
      now += 5_000;
      cache.StoreWindow(scope, utcMs('2026-10-19T00:00:00.000Z'), utcMs('2026-10-26T00:00:00.000Z'), [sharedNew, w2Only]);

      const merged = cache.GetCoveredEvents(scope, utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-26T00:00:00.000Z'));
      expect(merged.Hit).toBe(true);
      expect(merged.Events).toHaveLength(3);
      const shared = merged.Events.find((e) => e.ExternalEventID.toLowerCase() === 'ext-shared');
      expect(shared?.Subject).toBe('Updated Title');
      expect(merged.IncompleteSources).toHaveLength(0);
    });

    it('reconciles overlapping windows by freshness and never resurrects events absent from a newer overlapping fetch (M6)', () => {
      let now = 1_000_000;
      const cache = new CalendarWindowCache({ Clock: () => now });
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });

      const deletedOct30 = makeEvent({
        ID: 'acct-1::primary::del-1',
        StartIso: '2026-10-30T14:00:00.000Z',
        EndIso: '2026-10-30T15:00:00.000Z',
        Subject: 'Deleted Meeting',
      });
      const novEvent = makeEvent({
        ID: 'acct-1::primary::nov-1',
        StartIso: '2026-11-10T14:00:00.000Z',
        EndIso: '2026-11-10T15:00:00.000Z',
        Subject: 'November Event',
      });

      // Older November grid overlaps Oct 26..Nov 2 and still contains deletedOct30
      cache.StoreWindow(scope, utcMs('2026-10-26T00:00:00.000Z'), utcMs('2026-12-07T00:00:00.000Z'), [deletedOct30, novEvent]);
      now += 10_000;
      // Newer October grid overlaps Sep 28..Nov 2 and no longer has deletedOct30
      cache.StoreWindow(scope, utcMs('2026-09-28T00:00:00.000Z'), utcMs('2026-11-02T00:00:00.000Z'), []);

      const oct30Hit = cache.GetCoveredEvents(scope, utcMs('2026-10-30T00:00:00.000Z'), utcMs('2026-10-31T00:00:00.000Z'));
      expect(oct30Hit.Hit).toBe(true);
      expect(oct30Hit.Events).toEqual([]);

      // Unrelated November event outside the newer October window is still preserved
      const novHit = cache.GetCoveredEvents(scope, utcMs('2026-11-09T00:00:00.000Z'), utcMs('2026-11-16T00:00:00.000Z'));
      expect(novHit.Hit).toBe(true);
      expect(novHit.Events.map((e) => e.ID)).toEqual(['acct-1::primary::nov-1']);
    });

    it('uses deterministic observation order for same-ms stores, out-of-order responses, eviction, and unrelated invalidations (R2-M3/M4)', async () => {
      const fixedClock = 2_000_000;
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const deletedOct30 = makeEvent({
        ID: 'acct-1::primary::del-r2',
        StartIso: '2026-10-30T14:00:00.000Z',
        EndIso: '2026-10-30T15:00:00.000Z',
        Subject: 'Deleted R2',
      });
      const novRange = [utcMs('2026-10-26T00:00:00.000Z'), utcMs('2026-12-07T00:00:00.000Z')] as const;
      const octRange = [utcMs('2026-09-28T00:00:00.000Z'), utcMs('2026-11-02T00:00:00.000Z')] as const;
      const oct30Day = [utcMs('2026-10-30T00:00:00.000Z'), utcMs('2026-10-31T00:00:00.000Z')] as const;

      // 1. Same-millisecond stores preserve chronological order
      const sameMsCache = new CalendarWindowCache({ Clock: () => fixedClock });
      sameMsCache.StoreWindow(scope, novRange[0], novRange[1], [deletedOct30]);
      sameMsCache.StoreWindow(scope, octRange[0], octRange[1], []);
      expect(sameMsCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 2. Unrelated Oct 5 invalidation removes octRange, yet novRange must NOT resurrect deletedOct30
      sameMsCache.InvalidateRange(scope, utcMs('2026-10-05T00:00:00.000Z'), utcMs('2026-10-06T00:00:00.000Z'));
      expect(sameMsCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 3. LRU eviction of octRange must NOT resurrect deletedOct30 from novRange
      const lruCache = new CalendarWindowCache({ MaxWindows: 2, Clock: () => fixedClock });
      lruCache.StoreWindow(scope, novRange[0], novRange[1], [deletedOct30]);
      lruCache.StoreWindow(scope, octRange[0], octRange[1], []);
      // Touch novRange so octRange becomes LRU, then evict octRange with an unrelated window
      expect(lruCache.GetCoveredEvents(scope, utcMs('2026-11-10T00:00:00.000Z'), utcMs('2026-11-11T00:00:00.000Z')).Hit).toBe(true);
      lruCache.StoreWindow(scope, utcMs('2026-12-14T00:00:00.000Z'), utcMs('2026-12-21T00:00:00.000Z'), []);
      expect(lruCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 4. Older overlapping prefetch finishing AFTER newer authoritative fetch must NOT resurrect deletion
      const raceCache = new CalendarWindowCache({ Clock: () => fixedClock });
      let resolveOlder!: (v: CalendarWindowFetchResult) => void;
      const olderFetch = raceCache.GetOrFetchWindow(
        scope,
        novRange[0],
        novRange[1],
        () =>
          new Promise<CalendarWindowFetchResult>((r) => {
            resolveOlder = r;
          }),
      );
      await raceCache.GetOrFetchWindow(scope, octRange[0], octRange[1], async () => ({ Success: true, Events: [] }));
      resolveOlder({ Success: true, Events: [deletedOct30] });
      await olderFetch;
      expect(raceCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 5. Joining an older in-flight prefetch returns reconciled events (not raw deleted event) (R3-M2)
      const joinCache = new CalendarWindowCache({ Clock: () => fixedClock });
      let resolvePending!: (v: CalendarWindowFetchResult) => void;
      const prefetchP = joinCache.GetOrFetchWindow(
        scope,
        novRange[0],
        novRange[1],
        () => new Promise<CalendarWindowFetchResult>((r) => { resolvePending = r; }),
      );
      await joinCache.GetOrFetchWindow(scope, octRange[0], octRange[1], async () => ({ Success: true, Events: [] }));
      const joinedP = joinCache.GetOrFetchWindow(scope, oct30Day[0], oct30Day[1], async () => ({ Success: true, Events: [deletedOct30] }));
      resolvePending({ Success: true, Events: [deletedOct30] });
      const [, joinedRes] = await Promise.all([prefetchP, joinedP]);
      expect(joinedRes.Events).toEqual([]);

      // 6. Older identical-window request finishing after a newer bypass fetch never overwrites newer entry (R3-M3)
      const sameWinCache = new CalendarWindowCache({ Clock: () => fixedClock });
      let resolveFirst!: (v: CalendarWindowFetchResult) => void;
      const firstP = sameWinCache.GetOrFetchWindow(
        scope,
        octRange[0],
        octRange[1],
        () => new Promise<CalendarWindowFetchResult>((r) => { resolveFirst = r; }),
      );
      await sameWinCache.GetOrFetchWindow(scope, octRange[0], octRange[1], async () => ({ Success: true, Events: [] }), { BypassCache: true });
      resolveFirst({ Success: true, Events: [deletedOct30] });
      await firstP;
      expect(sameWinCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 7. Newly observed events in newer window propagate into older overlapping entries so unrelated invalidation preserves them (R3-M4)
      const addCache = new CalendarWindowCache({ Clock: () => fixedClock });
      addCache.StoreWindow(scope, novRange[0], novRange[1], []);
      addCache.StoreWindow(scope, octRange[0], octRange[1], [deletedOct30]);
      addCache.InvalidateRange(scope, utcMs('2026-10-05T00:00:00.000Z'), utcMs('2026-10-06T00:00:00.000Z'));
      expect(addCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events.map((e) => e.ID)).toEqual([deletedOct30.ID]);

      // 8. External reschedule drops phantom appointment at original time (R4-M1)
      const moveCache = new CalendarWindowCache({ Clock: () => fixedClock });
      const monDay = [utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-13T00:00:00.000Z')] as const;
      const thuAgenda = [utcMs('2026-10-15T00:00:00.000Z'), utcMs('2026-10-22T00:00:00.000Z')] as const;
      const monCopy = makeEvent({ ID: 'acct-1::primary::resched-1', ExternalEventID: 'resched-1', StartIso: '2026-10-12T15:00:00.000Z', EndIso: '2026-10-12T16:00:00.000Z' });
      const thuCopy = makeEvent({ ID: 'acct-1::primary::resched-1', ExternalEventID: 'resched-1', StartIso: '2026-10-15T15:00:00.000Z', EndIso: '2026-10-15T16:00:00.000Z' });
      moveCache.StoreWindow(scope, monDay[0], monDay[1], [monCopy]);
      moveCache.StoreWindow(scope, thuAgenda[0], thuAgenda[1], [thuCopy]);
      expect(moveCache.GetCoveredEvents(scope, monDay[0], monDay[1]).Events).toEqual([]);

      // 9. 3 overlapping requests finishing 1, 3, 2 retain deletion after unrelated invalidation (R4-M2)
      const triCache = new CalendarWindowCache({ Clock: () => fixedClock });
      let resolveReq2!: (v: CalendarWindowFetchResult) => void;
      await triCache.GetOrFetchWindow(scope, novRange[0], novRange[1], async () => ({ Success: true, Events: [deletedOct30] }));
      const req2P = triCache.GetOrFetchWindow(
        scope,
        utcMs('2026-10-25T00:00:00.000Z'),
        utcMs('2026-11-05T00:00:00.000Z'),
        () => new Promise<CalendarWindowFetchResult>((r) => { resolveReq2 = r; }),
      );
      await triCache.GetOrFetchWindow(scope, octRange[0], octRange[1], async () => ({ Success: true, Events: [] }));
      resolveReq2({ Success: true, Events: [deletedOct30] });
      await req2P;
      triCache.InvalidateRange(scope, utcMs('2026-10-05T00:00:00.000Z'), utcMs('2026-10-26T00:00:00.000Z'));
      expect(triCache.GetCoveredEvents(scope, oct30Day[0], oct30Day[1]).Events).toEqual([]);

      // 10. LRU eviction at capacity still returns reconciled events to caller and joiner (R4-M3)
      const capCache = new CalendarWindowCache({ MaxWindows: 1, Clock: () => fixedClock });
      let resolveCapOld!: (v: CalendarWindowFetchResult) => void;
      const capOldP = capCache.GetOrFetchWindow(
        scope,
        novRange[0],
        novRange[1],
        () => new Promise<CalendarWindowFetchResult>((r) => { resolveCapOld = r; }),
      );
      const capJoinP = capCache.GetOrFetchWindow(scope, oct30Day[0], oct30Day[1], async () => ({ Success: true, Events: [deletedOct30] }));
      await capCache.GetOrFetchWindow(scope, octRange[0], octRange[1], async () => ({ Success: true, Events: [] }));
      resolveCapOld({ Success: true, Events: [deletedOct30] });
      const [capOldRes, capJoinRes] = await Promise.all([capOldP, capJoinP]);
      expect(capOldRes.Events).toEqual([]);
      expect(capJoinRes.Events).toEqual([]);
    });

    it('never caches partial-failure responses with non-empty IncompleteSources as authoritative hits (M2)', async () => {
      const cache = new CalendarWindowCache();
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const start = utcMs('2026-10-12T00:00:00.000Z');
      const end = utcMs('2026-10-19T00:00:00.000Z');
      const partialSource: CalendarIncompleteSourceModel = {
        SourceID: 'a-2::primary',
        DisplayName: 'Gmail',
        ErrorMessage: 'Timeout',
      };

      const fetcher = vi.fn(async (): Promise<CalendarWindowFetchResult> => ({
        Success: true,
        Events: [makeEvent({ ID: 'ok-1', StartIso: '2026-10-13T10:00:00.000Z', EndIso: '2026-10-13T11:00:00.000Z' })],
        IncompleteSources: [partialSource],
      }));

      await cache.PrefetchWindow(scope, start, end, fetcher);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(cache.GetCoveredEvents(scope, start, end).Hit).toBe(false);

      // Foreground access must retry instead of treating partial prefetch as complete
      await cache.GetOrFetchWindow(scope, start, end, fetcher);
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('expires entries after TTL and reports IsStale=true when only expired coverage remains', () => {
      let now = 500_000;
      const cache = new CalendarWindowCache({ TtlMs: 60_000, Clock: () => now });
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const start = utcMs('2026-10-12T00:00:00.000Z');
      const end = utcMs('2026-10-19T00:00:00.000Z');

      cache.StoreWindow(scope, start, end, [makeEvent({ ID: 'e1', StartIso: '2026-10-12T10:00:00.000Z', EndIso: '2026-10-12T11:00:00.000Z' })]);

      now += 59_999;
      expect(cache.GetCoveredEvents(scope, start, end).Hit).toBe(true);

      now += 1; // Exactly at TTL -> expired
      const expired = cache.GetCoveredEvents(scope, start, end);
      expect(expired.Hit).toBe(false);
      expect(expired.IsStale).toBe(true);
    });

    it('enforces bounded LRU eviction and promotes accessed windows to MRU', () => {
      let now = 100_000;
      const cache = new CalendarWindowCache({ MaxWindows: 3, Clock: () => now });
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });

      const w = (day: number): [number, number] => [
        utcMs(`2026-10-${String(day).padStart(2, '0')}T00:00:00.000Z`),
        utcMs(`2026-10-${String(day + 1).padStart(2, '0')}T00:00:00.000Z`),
      ];

      cache.StoreWindow(scope, ...w(1), []);
      now += 10;
      cache.StoreWindow(scope, ...w(2), []);
      now += 10;
      cache.StoreWindow(scope, ...w(3), []);

      // Access window 1 so window 2 becomes least recently used
      now += 10;
      expect(cache.GetCoveredEvents(scope, ...w(1)).Hit).toBe(true);

      // Insert window 4 -> should evict window 2, keeping 1, 3, 4
      now += 10;
      cache.StoreWindow(scope, ...w(4), []);
      expect(cache.GetStats().WindowCount).toBe(3);
      expect(cache.GetCoveredEvents(scope, ...w(1)).Hit).toBe(true);
      expect(cache.GetCoveredEvents(scope, ...w(2)).Hit).toBe(false);
      expect(cache.GetCoveredEvents(scope, ...w(3)).Hit).toBe(true);
      expect(cache.GetCoveredEvents(scope, ...w(4)).Hit).toBe(true);
    });

    it('strictly isolates cached windows across ScopeKey changes', () => {
      const cache = new CalendarWindowCache();
      const scopeA = BuildCalendarCacheScopeKey({ UserID: 'user-a', AccountIDs: ['acct-1'] });
      const scopeB = BuildCalendarCacheScopeKey({ UserID: 'user-b', AccountIDs: ['acct-1'] });
      const start = utcMs('2026-10-12T00:00:00.000Z');
      const end = utcMs('2026-10-19T00:00:00.000Z');

      cache.StoreWindow(scopeA, start, end, [makeEvent({ ID: 'secret-a', StartIso: '2026-10-13T10:00:00.000Z', EndIso: '2026-10-13T11:00:00.000Z' })]);
      expect(cache.GetCoveredEvents(scopeA, start, end).Hit).toBe(true);
      expect(cache.GetCoveredEvents(scopeB, start, end).Hit).toBe(false);
      expect(cache.GetCoveredEvents(scopeB, start, end).Events).toEqual([]);
    });

    it('exposes documented default TTL and max window capacity', () => {
      const cache = new CalendarWindowCache();
      expect(cache.TtlMs).toBe(DEFAULT_CALENDAR_CACHE_TTL_MS);
      expect(cache.MaxWindows).toBe(DEFAULT_CALENDAR_CACHE_MAX_WINDOWS);
    });
  });

  describe('In-flight request deduplication & prefetch safety', () => {
    it('deduplicates concurrent requests for the same or sub-covered window onto one Promise', async () => {
      const cache = new CalendarWindowCache();
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const wStart = utcMs('2026-10-19T00:00:00.000Z');
      const wEnd = utcMs('2026-10-26T00:00:00.000Z');
      const tuesStart = utcMs('2026-10-20T00:00:00.000Z');
      const tuesEnd = utcMs('2026-10-21T00:00:00.000Z');

      let resolveFetch!: (val: CalendarWindowFetchResult) => void;
      const fetcher = vi.fn(
        () =>
          new Promise<CalendarWindowFetchResult>((resolve) => {
            resolveFetch = resolve;
          }),
      );

      const pPrefetch = cache.GetOrFetchWindow(scope, wStart, wEnd, fetcher);
      const pForegroundSame = cache.GetOrFetchWindow(scope, wStart, wEnd, fetcher);
      const pForegroundDay = cache.GetOrFetchWindow(scope, tuesStart, tuesEnd, fetcher);

      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(cache.GetStats().InFlightCount).toBe(1);

      const monEvt = makeEvent({ ID: 'mon', StartIso: '2026-10-19T12:00:00.000Z', EndIso: '2026-10-19T13:00:00.000Z' });
      const tueEvt = makeEvent({ ID: 'tue', StartIso: '2026-10-20T12:00:00.000Z', EndIso: '2026-10-20T13:00:00.000Z' });
      resolveFetch({ Success: true, Events: [monEvt, tueEvt] });

      const [r1, r2, r3] = await Promise.all([pPrefetch, pForegroundSame, pForegroundDay]);
      expect(r1.Events).toHaveLength(2);
      expect(r2.Events).toHaveLength(2);
      expect(r3.Events.map((e) => e.ID)).toEqual(['tue']);
      expect(cache.GetStats().InFlightCount).toBe(0);
    });

    it('drops stale in-flight prefetch writes if Clear or InvalidateRange occurred while in flight', async () => {
      const cache = new CalendarWindowCache();
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const start = utcMs('2026-10-19T00:00:00.000Z');
      const end = utcMs('2026-10-26T00:00:00.000Z');

      let resolveStale!: (val: CalendarWindowFetchResult) => void;
      const stalePromise = cache.GetOrFetchWindow(
        scope,
        start,
        end,
        () =>
          new Promise<CalendarWindowFetchResult>((resolve) => {
            resolveStale = resolve;
          }),
      );

      cache.InvalidateRange(scope, utcMs('2026-10-20T10:00:00.000Z'), utcMs('2026-10-20T11:00:00.000Z'));

      resolveStale({
        Success: true,
        Events: [makeEvent({ ID: 'stale', StartIso: '2026-10-20T10:00:00.000Z', EndIso: '2026-10-20T11:00:00.000Z' })],
      });
      await stalePromise;

      // Must NOT have stored the stale pre-invalidation response!
      expect(cache.GetCoveredEvents(scope, start, end).Hit).toBe(false);
    });

    it('swallows errors during PrefetchWindow without polluting cache or throwing', async () => {
      const cache = new CalendarWindowCache();
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });
      const start = utcMs('2026-10-19T00:00:00.000Z');
      const end = utcMs('2026-10-26T00:00:00.000Z');

      await expect(
        cache.PrefetchWindow(scope, start, end, async () => {
          throw new Error('Transient 503');
        }),
      ).resolves.toBeUndefined();

      expect(cache.GetCoveredEvents(scope, start, end).Hit).toBe(false);
      expect(cache.GetStats().InFlightCount).toBe(0);
    });
  });

  describe('Mutation invalidation', () => {
    it('invalidates both old and new overlapping windows when an event moves across weeks', () => {
      const cache = new CalendarWindowCache();
      const scope = BuildCalendarCacheScopeKey({ UserID: 'u-1' });

      const w1 = [utcMs('2026-10-12T00:00:00.000Z'), utcMs('2026-10-19T00:00:00.000Z')] as const;
      const w2 = [utcMs('2026-10-19T00:00:00.000Z'), utcMs('2026-10-26T00:00:00.000Z')] as const;
      const w3 = [utcMs('2026-10-26T00:00:00.000Z'), utcMs('2026-11-02T00:00:00.000Z')] as const;

      cache.StoreWindow(scope, w1[0], w1[1], []);
      cache.StoreWindow(scope, w2[0], w2[1], []);
      cache.StoreWindow(scope, w3[0], w3[1], []);

      const prevEvt = makeEvent({ ID: 'm1', StartIso: '2026-10-13T10:00:00.000Z', EndIso: '2026-10-13T11:00:00.000Z' });
      const movedEvt = makeEvent({ ID: 'm1', StartIso: '2026-10-27T10:00:00.000Z', EndIso: '2026-10-27T11:00:00.000Z' });

      cache.InvalidateEvent(scope, movedEvt, prevEvt);

      expect(cache.GetCoveredEvents(scope, w1[0], w1[1]).Hit).toBe(false);
      expect(cache.GetCoveredEvents(scope, w2[0], w2[1]).Hit).toBe(true); // untouched middle week preserved!
      expect(cache.GetCoveredEvents(scope, w3[0], w3[1]).Hit).toBe(false);
    });
  });

  describe('Adjacent prefetch planning & mode window computation', () => {
    it('computes contiguous before + after windows for Week view (default 1 before, 2 after)', () => {
      const current = ComputeCalendarVisibleWindow('week', new Date(2026, 9, 15)); // Thu Oct 15 -> Mon Oct 12..Oct 19
      const adj = ComputeAdjacentPrefetchWindows('week', current.StartMs, current.EndMs);

      expect(adj).toHaveLength(3);
      const prev1 = adj.find((w) => w.EndMs === current.StartMs);
      const next1 = adj.find((w) => w.StartMs === current.EndMs);
      expect(prev1).toBeDefined();
      expect(next1).toBeDefined();
      const next2 = adj.find((w) => w.StartMs === next1!.EndMs);
      expect(next2).toBeDefined();
    });

    it('computes previous and next full month grid windows for Month view', () => {
      const oct = ComputeCalendarVisibleWindow('month', new Date(2026, 9, 15));
      const sep = ComputeCalendarVisibleWindow('month', new Date(2026, 8, 15));
      const nov = ComputeCalendarVisibleWindow('month', new Date(2026, 10, 15));

      const adj = ComputeAdjacentPrefetchWindows('month', oct.StartMs, oct.EndMs);
      expect(adj).toHaveLength(2);
      expect(adj.some((w) => w.StartMs === sep.StartMs && w.EndMs === sep.EndMs)).toBe(true);
      expect(adj.some((w) => w.StartMs === nov.StartMs && w.EndMs === nov.EndMs)).toBe(true);
    });

    it('fetches whole-week bucket for Day view and prefetches previous and next week', () => {
      const dayBucket = ComputeFetchWindowForMode('day', new Date(2026, 9, 15));
      const weekWin = ComputeCalendarVisibleWindow('week', new Date(2026, 9, 15));
      expect(dayBucket.StartMs).toBe(weekWin.StartMs);
      expect(dayBucket.EndMs).toBe(weekWin.EndMs);

      const adj = ComputeAdjacentPrefetchWindows('day', dayBucket.StartMs, dayBucket.EndMs);
      expect(adj).toHaveLength(2);
      expect(adj.some((w) => w.EndMs === weekWin.StartMs)).toBe(true);
      expect(adj.some((w) => w.StartMs === weekWin.EndMs)).toBe(true);
    });

    it('computes contiguous previous and next rolling windows for Agenda view', () => {
      const agenda = ComputeCalendarVisibleWindow('agenda', new Date(2026, 9, 15));
      const adj = ComputeAdjacentPrefetchWindows('agenda', agenda.StartMs, agenda.EndMs);
      expect(adj).toHaveLength(2);
      expect(adj.some((w) => w.EndMs === agenda.StartMs)).toBe(true);
      expect(adj.some((w) => w.StartMs === agenda.EndMs)).toBe(true);
    });

    it('handles DST spring-forward and fall-back week transitions with zero gap', () => {
      // Mar 8, 2026 (US spring forward) & Nov 1, 2026 (US fall back)
      for (const anchor of [new Date(2026, 2, 5), new Date(2026, 9, 29)]) {
        const current = ComputeCalendarVisibleWindow('week', anchor);
        const nextWeek = ComputeCalendarVisibleWindow('week', new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + 7));
        const prevWeek = ComputeCalendarVisibleWindow('week', new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 7));
        const adj = ComputeAdjacentPrefetchWindows('week', current.StartMs, current.EndMs);

        expect(adj.some((w) => w.StartMs === nextWeek.StartMs && w.EndMs === nextWeek.EndMs)).toBe(true);
        expect(adj.some((w) => w.StartMs === prevWeek.StartMs && w.EndMs === prevWeek.EndMs)).toBe(true);
      }
    });

    it('uses civil-day bounds for all-day overlap so local Oct 29 never matches Oct 30 all-day (L1)', () => {
      const oct29Local = ComputeCalendarVisibleWindow('day', new Date(2026, 9, 29));
      const oct30Local = ComputeCalendarVisibleWindow('day', new Date(2026, 9, 30));
      const oct30AllDay = makeEvent({
        ID: 'allday-oct30',
        StartIso: '2026-10-30T00:00:00.000Z',
        EndIso: '2026-10-31T00:00:00.000Z',
        IsAllDay: true,
      });

      expect(DoesEventOverlapWindow(oct30AllDay, oct29Local.StartMs, oct29Local.EndMs)).toBe(false);
      expect(DoesEventOverlapWindow(oct30AllDay, oct30Local.StartMs, oct30Local.EndMs)).toBe(true);
    });

    it('never truncates an explicit cross-week range during Day-mode bucket expansion (L2)', () => {
      const sunStart = new Date(2026, 2, 8, 0, 0, 0, 0).getTime(); // Sun Mar 8, 2026 (DST spring-forward)
      const tueEnd = new Date(2026, 2, 10, 0, 0, 0, 0).getTime(); // Tue Mar 10, 2026 (47h elapsed)
      const fetchWin = ComputeFetchWindowForMode('day', new Date(2026, 2, 8), sunStart, tueEnd);

      expect(fetchWin.StartMs).toBeLessThanOrEqual(sunStart);
      expect(fetchWin.EndMs).toBeGreaterThanOrEqual(tueEnd);
    });
  });
});
