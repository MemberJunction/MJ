/**
 * Pure L0 In-Memory Calendar Window Cache & Smart Adjacent Prefetch Planner.
 *
 * Strictly instance-scoped (zero module-global state, zero browser storage, zero DOM/framework/MJ
 * runtime dependencies) so Angular, React, and Mobile hosts inherit identical window-merging,
 * deduplication, TTL, bounded LRU eviction, in-flight promise deduplication, and adjacent
 * prefetch planning while maintaining per-user/per-scope isolation.
 */

import type {
  CalendarEventModel,
  CalendarIncompleteSourceModel,
  CalendarMode,
  CalendarSourceSummary,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from './calendar-ids.js';
import {
  AddDays,
  CALENDAR_DAYS_IN_WEEK,
  CALENDAR_MS_PER_DAY,
  CalendarDayDelta,
  ShiftDatePreservingTime,
  StartOfDay,
} from './calendar-date.utils.js';
import {
  AddCalendarDays,
  ComputeWorkweekDateKeys,
  DEFAULT_AGENDA_DAYS,
  ExtractAllDayCivilDateKey,
  FormatCalendarDateKey,
  GetLocalDayBoundsMs,
  ParseCalendarDateKey,
} from './calendar-layout.engine.js';
import { CalendarPlacementEngine } from './calendar-placement.engine.js';

/** Default freshness TTL (5 minutes) fallback when `CalendarWindowCacheOptions.TtlMs` is omitted. */
export const DEFAULT_CALENDAR_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute default freshness window for client calendar reads
/** Default LRU window ceiling (24 windows ~= 6 months of weekly buckets) fallback when `MaxWindows` is omitted. */
export const DEFAULT_CALENDAR_CACHE_MAX_WINDOWS = 24; // configurable fallback ceiling bounding client in-memory session cache
const DEFAULT_WEEK_PREFETCH_BEFORE = 1; // prefetch 1 week prior so clicking Previous is instant
const DEFAULT_WEEK_PREFETCH_AFTER = 2; // prefetch 2 weeks ahead for multi-week forward paging
const DEFAULT_MONTH_PREFETCH_BEFORE = 1; // prefetch previous month grid
const DEFAULT_MONTH_PREFETCH_AFTER = 1; // prefetch next month grid
const DEFAULT_DAY_PREFETCH_BEFORE = 1; // prefetch previous whole-week bucket for Day mode
const DEFAULT_DAY_PREFETCH_AFTER = 1; // prefetch next whole-week bucket for Day mode
const DEFAULT_AGENDA_PREFETCH_BEFORE = 1; // prefetch previous rolling agenda window
const DEFAULT_AGENDA_PREFETCH_AFTER = 1; // prefetch next rolling agenda window
const DAY_BUCKET_EXPANSION_THRESHOLD_DAYS = 2; // requests <= 2 days in Day view expand to a containing 7-day Monday-based bucket

/** Normalized half-open calendar time window `[StartMs, EndMs)`. */
export interface CalendarTimeWindow {
  StartMs: number;
  EndMs: number;
  StartIso: string;
  EndIso: string;
}

/** Descriptor identifying the user/account/source scope for cache isolation. */
export interface CalendarScopeDescriptor {
  UserID?: string | null;
  AccountIDs?: ReadonlyArray<string>;
  CalendarSourceIDs?: ReadonlyArray<string>;
}

/** Bounded cached calendar window entry stored in memory. */
export interface CalendarWindowCacheEntry {
  ScopeKey: string;
  StartMs: number;
  EndMs: number;
  Events: CalendarEventModel[];
  IncompleteSources: CalendarIncompleteSourceModel[];
  FetchedAtMs: number;
  LastAccessedMs: number;
  /** Monotonic observation sequence captured when the fetch started (tie-breaks same-ms & out-of-order responses). */
  ObservationSeq: number;
}

/** Result returned by {@link CalendarWindowCache.GetCoveredEvents}. */
export interface CalendarWindowCacheHit {
  Hit: boolean;
  Events: CalendarEventModel[];
  IncompleteSources: CalendarIncompleteSourceModel[];
  IsStale: boolean;
}

/** Normalized response shape returned by calendar window fetchers. */
export interface CalendarWindowFetchResult {
  Success?: boolean;
  ErrorMessage?: string;
  Events: CalendarEventModel[];
  Sources?: CalendarSourceSummary[];
  IncompleteSources?: CalendarIncompleteSourceModel[];
}

/** Configuration options for {@link CalendarWindowCache}. */
export interface CalendarWindowCacheOptions {
  TtlMs?: number;
  MaxWindows?: number;
  Clock?: () => number;
}

/** Optional overrides for {@link CalendarWindowCache.GetOrFetchWindow} and {@link CalendarWindowCache.PrefetchWindow}. */
export interface CalendarWindowFetchOptions {
  BypassCache?: boolean;
  /** Optional predicate; when returning `false`, the fetched result is NOT stored in cache. */
  ShouldCacheResult?: (result: CalendarWindowFetchResult) => boolean;
}

/** Diagnostic snapshot returned by {@link CalendarWindowCache.GetStats}. */
export interface CalendarWindowCacheStats {
  WindowCount: number;
  InFlightCount: number;
  Generation: number;
}

/** Optional overrides for {@link ComputeAdjacentPrefetchWindows}. */
export interface CalendarPrefetchPlanOptions {
  WeekBeforeCount?: number;
  WeekAfterCount?: number;
  MonthBeforeCount?: number;
  MonthAfterCount?: number;
  DayBeforeCount?: number;
  DayAfterCount?: number;
  AgendaBeforeCount?: number;
  AgendaAfterCount?: number;
}

interface InFlightWindowRecord {
  ScopeKey: string;
  StartMs: number;
  EndMs: number;
  Generation: number;
  ScopeEpoch: number;
  Promise: Promise<CalendarWindowFetchResult>;
}

/**
 * Build a deterministic, case-insensitive cache scope key from user, active account, and
 * calendar source IDs so toggling accounts or switching users never serves mismatched events.
 */
export function BuildCalendarCacheScopeKey(descriptor: CalendarScopeDescriptor): string {
  const userPart = (descriptor.UserID ?? '').trim().toLowerCase();
  const accountsPart = normalizeSortedUniqueIds(descriptor.AccountIDs);
  const sourcesPart = normalizeSortedUniqueIds(descriptor.CalendarSourceIDs);
  return `u:${userPart}|a:${accountsPart}|s:${sourcesPart}`;
}

/**
 * Compute a stable case-insensitive deduplication key for a {@link CalendarEventModel}
 * based on `(AccountID, CalendarID, ExternalEventID)` with fallback to `ID`.
 */
export function CalendarEventStableKey(event: CalendarEventModel): string {
  const acct = event.AccountID?.trim().toLowerCase() ?? '';
  const cal = event.CalendarID?.trim().toLowerCase() ?? '';
  const ext = event.ExternalEventID?.trim().toLowerCase() ?? '';
  if (acct && ext) {
    return `${acct}::${cal}::${ext}`;
  }
  return event.ID.trim().toLowerCase();
}

/**
 * Return `true` when `event` overlaps the half-open window `[startMs, endMs)`, preserving
 * multi-day and all-day events that straddle either boundary.
 * All-day events use DST-safe civil calendar day bounds matching {@link DoesAllDayEventCoverDate}.
 */
export function DoesEventOverlapWindow(
  event: CalendarEventModel,
  startMs: number,
  endMs: number,
): boolean {
  const useUtcCivil = isUtcOnlyWindow(startMs, endMs);
  const bounds = resolveEventBoundsMs(event, useUtcCivil);
  if (!bounds) return false;
  if (bounds.EndMs <= bounds.StartMs) {
    return bounds.StartMs >= startMs && bounds.StartMs < endMs;
  }
  return bounds.StartMs < endMs && bounds.EndMs > startMs;
}

/**
 * Compute the canonical visible half-open window `[StartMs, EndMs)` for `mode` and `anchorDate`,
 * matching {@link MJUnifiedCalendarController} navigation boundaries across all 4 calendar modes.
 */
export function ComputeCalendarVisibleWindow(
  mode: CalendarMode,
  anchorDate: Date | string,
): CalendarTimeWindow {
  const anchor = typeof anchorDate === 'string'
    ? ParseCalendarDateKey(anchorDate)
    : StartOfDay(anchorDate);
  const anchorKey = FormatCalendarDateKey(anchor);

  if (mode === 'month') {
    const weeks = CalendarPlacementEngine.GetMonthWeeks(anchor);
    const firstDay = weeks[0]?.[0] ?? anchor;
    const lastWeek = weeks[weeks.length - 1];
    const lastDay = lastWeek?.[lastWeek.length - 1] ?? firstDay;
    return makeWindowFromDates(StartOfDay(firstDay), StartOfDay(AddDays(lastDay, 1)));
  }
  if (mode === 'week') {
    const workweek = ComputeWorkweekDateKeys(anchorKey);
    const monday = ParseCalendarDateKey(workweek[0] ?? anchorKey);
    return makeWindowFromDates(StartOfDay(monday), StartOfDay(AddDays(monday, CALENDAR_DAYS_IN_WEEK)));
  }
  if (mode === 'day') {
    return makeWindowFromDates(anchor, StartOfDay(AddDays(anchor, 1)));
  }
  return makeWindowFromDates(anchor, StartOfDay(AddDays(anchor, DEFAULT_AGENDA_DAYS)));
}

/**
 * Compute the optimal network fetch bucket for `mode`.
 * In `'day'` mode, narrow requests expand to the containing Monday-based 7-day week bucket
 * only when that bucket fully contains the requested range (never truncating cross-week ranges).
 */
export function ComputeFetchWindowForMode(
  mode: CalendarMode,
  anchorDate: Date | string,
  requestedStartMs?: number,
  requestedEndMs?: number,
): CalendarTimeWindow {
  const hasExplicitRange =
    typeof requestedStartMs === 'number' &&
    typeof requestedEndMs === 'number' &&
    Number.isFinite(requestedStartMs) &&
    Number.isFinite(requestedEndMs) &&
    requestedEndMs > requestedStartMs;

  if (mode === 'day') {
    if (!hasExplicitRange) {
      return ComputeCalendarVisibleWindow('week', anchorDate);
    }
    if ((requestedEndMs - requestedStartMs) <= DAY_BUCKET_EXPANSION_THRESHOLD_DAYS * CALENDAR_MS_PER_DAY) {
      const weekBucket = ComputeCalendarVisibleWindow('week', anchorDate);
      if (weekBucket.StartMs <= requestedStartMs && weekBucket.EndMs >= requestedEndMs) {
        return weekBucket;
      }
    }
  }
  if (hasExplicitRange) {
    return makeWindowFromMs(requestedStartMs, requestedEndMs);
  }
  return ComputeCalendarVisibleWindow(mode, anchorDate);
}

/**
 * Compute contiguous background adjacent prefetch windows for `viewMode` around
 * `[anchorStartMs, anchorEndMs)` using DST-safe calendar arithmetic.
 */
export function ComputeAdjacentPrefetchWindows(
  viewMode: CalendarMode,
  anchorStartMs: number,
  anchorEndMs: number,
  options?: CalendarPrefetchPlanOptions,
): CalendarTimeWindow[] {
  if (!Number.isFinite(anchorStartMs) || !Number.isFinite(anchorEndMs) || anchorEndMs <= anchorStartMs) {
    return [];
  }
  if (viewMode === 'month') {
    return computeAdjacentMonthWindows(
      anchorStartMs,
      anchorEndMs,
      options?.MonthBeforeCount ?? DEFAULT_MONTH_PREFETCH_BEFORE,
      options?.MonthAfterCount ?? DEFAULT_MONTH_PREFETCH_AFTER,
    );
  }
  if (viewMode === 'day') {
    const baseWeek = resolveContainingWeekWindow(anchorStartMs, anchorEndMs);
    return computeAdjacentStepWindows(
      baseWeek.StartMs,
      baseWeek.EndMs,
      CALENDAR_DAYS_IN_WEEK,
      options?.DayBeforeCount ?? DEFAULT_DAY_PREFETCH_BEFORE,
      options?.DayAfterCount ?? DEFAULT_DAY_PREFETCH_AFTER,
    );
  }
  if (viewMode === 'agenda') {
    const spanDays = Math.max(
      1,
      Math.round(CalendarDayDelta(new Date(anchorStartMs), new Date(anchorEndMs))) || DEFAULT_AGENDA_DAYS,
    );
    return computeAdjacentStepWindows(
      anchorStartMs,
      anchorEndMs,
      spanDays,
      options?.AgendaBeforeCount ?? DEFAULT_AGENDA_PREFETCH_BEFORE,
      options?.AgendaAfterCount ?? DEFAULT_AGENDA_PREFETCH_AFTER,
    );
  }
  return computeAdjacentStepWindows(
    anchorStartMs,
    anchorEndMs,
    CALENDAR_DAYS_IN_WEEK,
    options?.WeekBeforeCount ?? DEFAULT_WEEK_PREFETCH_BEFORE,
    options?.WeekAfterCount ?? DEFAULT_WEEK_PREFETCH_AFTER,
  );
}

/**
 * Instance-scoped in-memory calendar window cache supporting:
 * - Exact, sub-range, and freshness-reconciled overlapping/contiguous window coverage
 * - Stable event deduplication (`AccountID::CalendarID::ExternalEventID`) & authoritative absence pruning
 * - Configurable TTL expiration & bounded LRU eviction
 * - Strict `ScopeKey` isolation & exclusion of incomplete/partial provider failures
 * - In-flight promise deduplication across foreground and background prefetches
 * - Generation & per-scope mutation epoch fencing against stale responses
 */
export class CalendarWindowCache {
  private readonly ttlMs: number;
  private readonly maxWindows: number;
  private readonly clock: () => number;
  private readonly entries = new Map<string, CalendarWindowCacheEntry>();
  private readonly inFlight = new Set<InFlightWindowRecord>();
  private readonly scopeMutationEpoch = new Map<string, number>();
  private generation = 0;
  private observationSeq = 0;

  constructor(options?: CalendarWindowCacheOptions) {
    this.ttlMs =
      typeof options?.TtlMs === 'number' && Number.isFinite(options.TtlMs) && options.TtlMs > 0
        ? options.TtlMs
        : DEFAULT_CALENDAR_CACHE_TTL_MS;
    this.maxWindows =
      typeof options?.MaxWindows === 'number' && Number.isFinite(options.MaxWindows) && options.MaxWindows >= 1
        ? Math.floor(options.MaxWindows)
        : DEFAULT_CALENDAR_CACHE_MAX_WINDOWS;
    this.clock = options?.Clock ?? (() => Date.now());
  }

  public get TtlMs(): number {
    return this.ttlMs;
  }

  public get MaxWindows(): number {
    return this.maxWindows;
  }

  public get Generation(): number {
    return this.generation;
  }

  /**
   * Store a complete fetched window in memory, evicting LRU entries beyond `MaxWindows`.
   * Windows reporting non-empty `incompleteSources` (partial provider failures/truncation) are
   * never stored as authoritative coverage so foreground navigation retries cleanly.
   */
  public StoreWindow(
    scopeKey: string,
    startMs: number,
    endMs: number,
    events: ReadonlyArray<CalendarEventModel>,
    incompleteSources?: ReadonlyArray<CalendarIncompleteSourceModel>,
    nowMs?: number,
    observationSeq?: number,
  ): CalendarEventModel[] {
    if (!scopeKey || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return [...events];
    }
    if (incompleteSources && incompleteSources.length > 0) {
      return [...events];
    }
    const now = nowMs ?? this.clock();
    const seq = typeof observationSeq === 'number' && Number.isFinite(observationSeq)
      ? observationSeq
      : ++this.observationSeq;
    const key = this.buildEntryKey(scopeKey, startMs, endMs);
    const existingSameKey = this.entries.get(key);
    if (existingSameKey && existingSameKey.ObservationSeq > seq) {
      return this.reconcileAgainstStrictlyNewerEntries(scopeKey, startMs, endMs, events, seq);
    }
    this.entries.delete(key);
    this.pruneExpiredEntries(now);

    const reconciledIncoming = this.reconcileWithExistingEntries(scopeKey, startMs, endMs, events, seq);
    this.evictToCapacity(this.maxWindows - 1);

    this.entries.set(key, {
      ScopeKey: scopeKey,
      StartMs: startMs,
      EndMs: endMs,
      Events: reconciledIncoming,
      IncompleteSources: [],
      FetchedAtMs: now,
      LastAccessedMs: now,
      ObservationSeq: seq,
    });
    return [...reconciledIncoming];
  }

  /**
   * Look up `[startMs, endMs)` for `scopeKey`, reconciling all fresh overlapping cached windows
   * chronologically (`FetchedAtMs ASC`) so newer authoritative results override older copies and
   * never resurrect events deleted before a fresher overlapping fetch.
   */
  public GetCoveredEvents(
    scopeKey: string,
    startMs: number,
    endMs: number,
    nowMs?: number,
  ): CalendarWindowCacheHit {
    if (!scopeKey || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { Hit: false, Events: [], IncompleteSources: [], IsStale: false };
    }
    const now = nowMs ?? this.clock();
    const freshOverlapping: CalendarWindowCacheEntry[] = [];
    const allOverlapping: CalendarWindowCacheEntry[] = [];

    for (const entry of this.entries.values()) {
      if (entry.ScopeKey !== scopeKey) continue;
      if (entry.IncompleteSources.length > 0) continue;
      if (entry.StartMs >= endMs || entry.EndMs <= startMs) continue;
      allOverlapping.push(entry);
      if (now - entry.FetchedAtMs < this.ttlMs) {
        freshOverlapping.push(entry);
      }
    }

    if (!isRangeCoveredByIntervals(freshOverlapping, startMs, endMs)) {
      const staleCovered = isRangeCoveredByIntervals(allOverlapping, startMs, endMs);
      return { Hit: false, Events: [], IncompleteSources: [], IsStale: staleCovered };
    }

    for (const entry of freshOverlapping) {
      this.touchEntry(entry, now);
    }
    return {
      Hit: true,
      Events: reconcileOverlappingEventsByFreshness(freshOverlapping, startMs, endMs),
      IncompleteSources: [],
      IsStale: false,
    };
  }

  /**
   * Return cached events on hit, join an already-in-flight covering request when present,
   * or execute `fetcher` and store the resulting complete window when the generation/scope epoch
   * and optional `ShouldCacheResult` predicate hold.
   */
  public GetOrFetchWindow(
    scopeKey: string,
    startMs: number,
    endMs: number,
    fetcher: () => Promise<CalendarWindowFetchResult>,
    options?: CalendarWindowFetchOptions,
  ): Promise<CalendarWindowFetchResult> {
    const bypass = Boolean(options?.BypassCache);
    if (!bypass) {
      const cached = this.GetCoveredEvents(scopeKey, startMs, endMs);
      if (cached.Hit) {
        return Promise.resolve({
          Success: true,
          Events: cached.Events,
          IncompleteSources: cached.IncompleteSources,
        });
      }
      const existing = this.findCoveringInFlight(scopeKey, startMs, endMs);
      if (existing) {
        return existing.Promise.then((result) =>
          existing.StartMs === startMs && existing.EndMs === endMs
            ? result
            : {
                ...result,
                Events: result.Events.filter((evt) => DoesEventOverlapWindow(evt, startMs, endMs)),
              },
        );
      }
    }

    const capturedGen = this.generation;
    const capturedScopeEpoch = this.getScopeEpoch(scopeKey);
    const startedSeq = ++this.observationSeq;
    let rawPromise: Promise<CalendarWindowFetchResult>;
    try {
      rawPromise = fetcher();
    } catch (err) {
      rawPromise = Promise.reject(err);
    }

    // Wrap settlement so BOTH the primary caller AND any joined callers receive the exact
    // reconciled event list computed BEFORE LRU eviction could discard a newer overlapping entry.
    const record: InFlightWindowRecord = {
      ScopeKey: scopeKey,
      StartMs: startMs,
      EndMs: endMs,
      Generation: capturedGen,
      ScopeEpoch: capturedScopeEpoch,
      Promise: Promise.resolve({ Events: [] }),
    };
    const reconciledPromise = (async (): Promise<CalendarWindowFetchResult> => {
      try {
        const result = await rawPromise;
        const isComplete = !result.IncompleteSources || result.IncompleteSources.length === 0;
        const allowedByValidator = options?.ShouldCacheResult ? options.ShouldCacheResult(result) : true;
        if (
          result.Success !== false &&
          isComplete &&
          allowedByValidator &&
          this.generation === capturedGen &&
          this.getScopeEpoch(scopeKey) === capturedScopeEpoch
        ) {
          const reconciledEvents = this.StoreWindow(
            scopeKey,
            startMs,
            endMs,
            result.Events,
            result.IncompleteSources,
            undefined,
            startedSeq,
          );
          return { ...result, Events: reconciledEvents };
        }
        return result;
      } finally {
        this.inFlight.delete(record);
      }
    })();
    record.Promise = reconciledPromise;
    this.inFlight.add(record);
    return reconciledPromise;
  }

  /**
   * Silently warm `[startMs, endMs)` in the background if neither cached nor already in flight.
   * Swallows errors cleanly so background prefetch is always non-fatal.
   */
  public async PrefetchWindow(
    scopeKey: string,
    startMs: number,
    endMs: number,
    fetcher: () => Promise<CalendarWindowFetchResult>,
    options?: Pick<CalendarWindowFetchOptions, 'ShouldCacheResult'>,
  ): Promise<void> {
    if (!scopeKey || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return;
    }
    if (this.GetCoveredEvents(scopeKey, startMs, endMs).Hit) {
      return;
    }
    if (this.findCoveringInFlight(scopeKey, startMs, endMs)) {
      return;
    }
    try {
      await this.GetOrFetchWindow(scopeKey, startMs, endMs, fetcher, options);
    } catch {
      // Background prefetch failures are strictly non-fatal; foreground navigation retries cleanly.
    }
  }

  /** Find the freshest cached copy of an event by ID within `scopeKey` (useful before async updates). */
  public FindEventByID(scopeKey: string, eventId: string): CalendarEventModel | null {
    if (!scopeKey || !eventId) return null;
    let best: CalendarEventModel | null = null;
    let bestSeq = Number.NEGATIVE_INFINITY;
    for (const entry of this.entries.values()) {
      if (entry.ScopeKey !== scopeKey) continue;
      if (entry.ObservationSeq < bestSeq) continue;
      const match = entry.Events.find((e) => CalendarIdsEqual(e.ID, eventId));
      if (match) {
        best = match;
        bestSeq = entry.ObservationSeq;
      }
    }
    return best;
  }

  /**
   * Evict all cached and in-flight windows for `scopeKey` overlapping `[startMs, endMs)` and bump
   * the scope mutation epoch so older in-flight responses cannot repopulate stale data.
   */
  public InvalidateRange(scopeKey: string, startMs: number, endMs: number): void {
    if (!scopeKey) return;
    this.bumpScopeEpoch(scopeKey);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      this.InvalidateScope(scopeKey);
      return;
    }
    for (const [key, entry] of this.entries.entries()) {
      if (entry.ScopeKey === scopeKey && entry.StartMs < endMs && entry.EndMs > startMs) {
        this.entries.delete(key);
      }
    }
    for (const rec of this.inFlight) {
      if (rec.ScopeKey === scopeKey && rec.StartMs < endMs && rec.EndMs > startMs) {
        this.inFlight.delete(rec);
      }
    }
  }

  /**
   * Invalidate all windows overlapping `event` (and `previousEvent`, if an update moved dates).
   * Falls back to scope-wide invalidation if either event carries unparseable timestamps.
   */
  public InvalidateEvent(
    scopeKey: string,
    event: CalendarEventModel,
    previousEvent?: CalendarEventModel | null,
  ): void {
    if (!scopeKey) return;
    const targets = previousEvent ? [previousEvent, event] : [event];
    let invalidatedAny = false;
    for (const target of targets) {
      const bounds = resolveInvalidationBoundsMs(target);
      if (!bounds) {
        this.InvalidateScope(scopeKey);
        return;
      }
      const endMs = bounds.EndMs > bounds.StartMs ? bounds.EndMs : bounds.StartMs + 1;
      this.InvalidateRange(scopeKey, bounds.StartMs, endMs);
      invalidatedAny = true;
    }
    if (!invalidatedAny) {
      this.InvalidateScope(scopeKey);
    }
  }

  /** Evict all cached and in-flight windows for a single `scopeKey`. */
  public InvalidateScope(scopeKey: string): void {
    if (!scopeKey) return;
    this.bumpScopeEpoch(scopeKey);
    for (const [key, entry] of this.entries.entries()) {
      if (entry.ScopeKey === scopeKey) {
        this.entries.delete(key);
      }
    }
    for (const rec of this.inFlight) {
      if (rec.ScopeKey === scopeKey) {
        this.inFlight.delete(rec);
      }
    }
  }

  /** Clear all cached windows, drop in-flight tracking, and bump generation counter (e.g. on Destroy). */
  public Clear(): void {
    this.generation++;
    this.entries.clear();
    this.inFlight.clear();
    this.scopeMutationEpoch.clear();
  }

  /** Return diagnostic counts for monitoring and tests. */
  public GetStats(): CalendarWindowCacheStats {
    return {
      WindowCount: this.entries.size,
      InFlightCount: this.inFlight.size,
      Generation: this.generation,
    };
  }

  private buildEntryKey(scopeKey: string, startMs: number, endMs: number): string {
    return `${scopeKey}|${startMs}|${endMs}`;
  }

  private getScopeEpoch(scopeKey: string): number {
    return this.scopeMutationEpoch.get(scopeKey) ?? 0;
  }

  private bumpScopeEpoch(scopeKey: string): void {
    this.scopeMutationEpoch.set(scopeKey, this.getScopeEpoch(scopeKey) + 1);
  }

  private findCoveringInFlight(
    scopeKey: string,
    startMs: number,
    endMs: number,
  ): InFlightWindowRecord | null {
    const scopeEpoch = this.getScopeEpoch(scopeKey);
    for (const rec of this.inFlight) {
      if (
        rec.ScopeKey === scopeKey &&
        rec.Generation === this.generation &&
        rec.ScopeEpoch === scopeEpoch &&
        rec.StartMs <= startMs &&
        rec.EndMs >= endMs
      ) {
        return rec;
      }
    }
    return null;
  }

  private touchEntry(entry: CalendarWindowCacheEntry, nowMs: number): void {
    const key = this.buildEntryKey(entry.ScopeKey, entry.StartMs, entry.EndMs);
    if (!this.entries.has(key)) return;
    entry.LastAccessedMs = nowMs;
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private pruneExpiredEntries(nowMs: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (nowMs - entry.FetchedAtMs >= this.ttlMs) {
        this.entries.delete(key);
      }
    }
  }

  private evictToCapacity(targetSize: number): void {
    while (this.entries.size > targetSize) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  /**
   * Eagerly reconcile an incoming window with all overlapping cached windows in `scopeKey`
   * using deterministic `ObservationSeq` order:
   * - Older overlapping entries lose events absent from this newer observation (and update shared copies)
   *   so later LRU eviction or unrelated invalidation can never resurrect a deleted event.
   * - If an already-cached entry has a strictly newer `ObservationSeq` (e.g. an older prefetch finished
   *   after a newer foreground fetch), that newer observation prunes/overrides the incoming events.
   */
  private reconcileAgainstStrictlyNewerEntries(
    scopeKey: string,
    startMs: number,
    endMs: number,
    events: ReadonlyArray<CalendarEventModel>,
    observationSeq: number,
  ): CalendarEventModel[] {
    const strictlyNewer: CalendarWindowCacheEntry[] = [];
    for (const existing of this.entries.values()) {
      if (existing.ScopeKey !== scopeKey) continue;
      if (existing.ObservationSeq <= observationSeq) continue;
      if (existing.StartMs >= endMs || existing.EndMs <= startMs) continue;
      strictlyNewer.push(existing);
    }
    if (strictlyNewer.length === 0) return [...events];
    strictlyNewer.sort((a, b) => a.ObservationSeq - b.ObservationSeq);
    let reconciled = [...events];
    for (const newer of strictlyNewer) {
      const newerByKey = new Map<string, CalendarEventModel>();
      for (const evt of newer.Events) {
        newerByKey.set(CalendarEventStableKey(evt), evt);
      }
      reconciled = reconcileOlderEventsAgainstNewerWindow(
        reconciled,
        startMs,
        endMs,
        newer.StartMs,
        newer.EndMs,
        newerByKey,
      );
    }
    return reconciled;
  }

  private reconcileWithExistingEntries(
    scopeKey: string,
    startMs: number,
    endMs: number,
    incomingEvents: ReadonlyArray<CalendarEventModel>,
    incomingSeq: number,
  ): CalendarEventModel[] {
    // Step 1: Reconcile incoming against strictly newer observations FIRST so stale events
    // from an out-of-order response can never propagate into even older overlapping entries.
    const reconciledIncoming = this.reconcileAgainstStrictlyNewerEntries(
      scopeKey,
      startMs,
      endMs,
      incomingEvents,
      incomingSeq,
    );
    const incomingByKey = new Map<string, CalendarEventModel>();
    for (const evt of reconciledIncoming) {
      incomingByKey.set(CalendarEventStableKey(evt), evt);
    }

    // Step 2: Propagate this observation into strictly older overlapping entries (pruning deletions,
    // reschedules that moved out, and adding newly observed overlapping events).
    for (const existing of this.entries.values()) {
      if (existing.ScopeKey !== scopeKey) continue;
      if (existing.ObservationSeq >= incomingSeq) continue;
      if (existing.StartMs >= endMs || existing.EndMs <= startMs) {
        // Even non-overlapping older entries must drop events whose stable identity moved into this newer window.
        existing.Events = dropMovedEventsFromDisjointOlderEntry(
          existing.Events,
          existing.StartMs,
          existing.EndMs,
          incomingByKey,
        );
        continue;
      }
      existing.Events = reconcileOlderEventsAgainstNewerWindow(
        existing.Events,
        existing.StartMs,
        existing.EndMs,
        startMs,
        endMs,
        incomingByKey,
      );
    }

    return reconciledIncoming;
  }
}

// ---------------------------------------------------------------------------
// Private pure helpers
// ---------------------------------------------------------------------------

function normalizeSortedUniqueIds(ids?: ReadonlyArray<string>): string {
  if (!ids || ids.length === 0) return '';
  const unique = new Set<string>();
  for (const raw of ids) {
    const clean = raw.trim().toLowerCase();
    if (clean) unique.add(clean);
  }
  return Array.from(unique).sort().join(',');
}

function isLocalMidnight(d: Date): boolean {
  return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
}

function isUtcMidnight(d: Date): boolean {
  return (
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0
  );
}

function isUtcOnlyWindow(startMs: number, endMs: number): boolean {
  const s = new Date(startMs);
  const e = new Date(endMs);
  return !isLocalMidnight(s) && isUtcMidnight(s) && !isLocalMidnight(e) && isUtcMidnight(e);
}

function parseUtcDateKeyMs(dateKey: string): number {
  const parts = dateKey.split('-').map((n) => Number.parseInt(n, 10));
  return Date.UTC(parts[0] ?? 1970, (parts[1] ?? 1) - 1, parts[2] ?? 1);
}

function resolveAllDayCivilBoundsMs(
  event: CalendarEventModel,
  useUtcCivil: boolean,
): { StartMs: number; EndMs: number } | null {
  const startKey = ExtractAllDayCivilDateKey(event.StartIso);
  if (!startKey) return null;
  const rawEndKey = ExtractAllDayCivilDateKey(event.EndIso);
  const exclusiveEndKey = rawEndKey && rawEndKey > startKey ? rawEndKey : AddCalendarDays(startKey, 1);
  if (useUtcCivil) {
    return { StartMs: parseUtcDateKeyMs(startKey), EndMs: parseUtcDateKeyMs(exclusiveEndKey) };
  }
  return {
    StartMs: GetLocalDayBoundsMs(startKey).StartMs,
    EndMs: GetLocalDayBoundsMs(exclusiveEndKey).StartMs,
  };
}

function resolveEventBoundsMs(
  event: CalendarEventModel,
  useUtcCivil: boolean,
): { StartMs: number; EndMs: number } | null {
  if (event.IsAllDay) {
    const civil = resolveAllDayCivilBoundsMs(event, useUtcCivil);
    if (civil) return civil;
  }
  const startMs = new Date(event.StartIso).getTime();
  if (Number.isNaN(startMs)) return null;
  const parsedEndMs = new Date(event.EndIso).getTime();
  const endMs = !Number.isNaN(parsedEndMs) ? parsedEndMs : startMs;
  return { StartMs: startMs, EndMs: endMs };
}

function resolveInvalidationBoundsMs(event: CalendarEventModel): { StartMs: number; EndMs: number } | null {
  if (event.IsAllDay) {
    const localBounds = resolveAllDayCivilBoundsMs(event, false);
    const utcBounds = resolveAllDayCivilBoundsMs(event, true);
    if (localBounds && utcBounds) {
      return {
        StartMs: Math.min(localBounds.StartMs, utcBounds.StartMs),
        EndMs: Math.max(localBounds.EndMs, utcBounds.EndMs),
      };
    }
    return localBounds ?? utcBounds;
  }
  return resolveEventBoundsMs(event, false);
}

function makeWindowFromDates(start: Date, end: Date): CalendarTimeWindow {
  return makeWindowFromMs(start.getTime(), end.getTime());
}

function makeWindowFromMs(startMs: number, endMs: number): CalendarTimeWindow {
  return {
    StartMs: startMs,
    EndMs: endMs,
    StartIso: new Date(startMs).toISOString(),
    EndIso: new Date(endMs).toISOString(),
  };
}

function shiftWindowBoundary(date: Date, deltaDays: number): Date {
  if (isLocalMidnight(date)) {
    return AddDays(date, deltaDays);
  }
  if (isUtcMidnight(date)) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + deltaDays));
  }
  return ShiftDatePreservingTime(date, deltaDays, false);
}

function resolveContainingWeekWindow(anchorStartMs: number, anchorEndMs: number): CalendarTimeWindow {
  const startDate = new Date(anchorStartMs);
  const spanDays = (anchorEndMs - anchorStartMs) / CALENDAR_MS_PER_DAY;
  if (spanDays >= CALENDAR_DAYS_IN_WEEK - 0.5) {
    return makeWindowFromMs(anchorStartMs, anchorEndMs);
  }
  if (isLocalMidnight(startDate)) {
    return ComputeCalendarVisibleWindow('week', startDate);
  }
  if (isUtcMidnight(startDate)) {
    const dow = startDate.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const mon = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate() + diffToMon));
    const nextMon = new Date(Date.UTC(mon.getUTCFullYear(), mon.getUTCMonth(), mon.getUTCDate() + CALENDAR_DAYS_IN_WEEK));
    return makeWindowFromDates(mon, nextMon);
  }
  return ComputeCalendarVisibleWindow('week', StartOfDay(startDate));
}

function computeAdjacentStepWindows(
  startMs: number,
  endMs: number,
  stepDays: number,
  beforeCount: number,
  afterCount: number,
): CalendarTimeWindow[] {
  const windows: CalendarTimeWindow[] = [];
  const startDate = new Date(startMs);
  const endDate = new Date(endMs);

  let nextCursor = endDate;
  for (let i = 0; i < Math.max(0, afterCount); i++) {
    const nextEnd = shiftWindowBoundary(nextCursor, stepDays);
    windows.push(makeWindowFromDates(nextCursor, nextEnd));
    nextCursor = nextEnd;
  }

  let prevCursor = startDate;
  for (let i = 0; i < Math.max(0, beforeCount); i++) {
    const prevStart = shiftWindowBoundary(prevCursor, -stepDays);
    windows.push(makeWindowFromDates(prevStart, prevCursor));
    prevCursor = prevStart;
  }

  return windows;
}

function computeAdjacentMonthWindows(
  anchorStartMs: number,
  anchorEndMs: number,
  beforeCount: number,
  afterCount: number,
): CalendarTimeWindow[] {
  const midDate = new Date(anchorStartMs + Math.floor((anchorEndMs - anchorStartMs) / 2));
  const useUtc = !isLocalMidnight(new Date(anchorStartMs)) && isUtcMidnight(new Date(anchorStartMs));
  const baseYear = useUtc ? midDate.getUTCFullYear() : midDate.getFullYear();
  const baseMonth = useUtc ? midDate.getUTCMonth() : midDate.getMonth();
  const windows: CalendarTimeWindow[] = [];

  for (let i = 1; i <= Math.max(0, afterCount); i++) {
    windows.push(computeMonthGridWindow(baseYear, baseMonth + i, useUtc));
  }
  for (let i = 1; i <= Math.max(0, beforeCount); i++) {
    windows.push(computeMonthGridWindow(baseYear, baseMonth - i, useUtc));
  }
  return windows;
}

function computeMonthGridWindow(year: number, monthZeroBased: number, useUtc: boolean): CalendarTimeWindow {
  if (!useUtc) {
    return ComputeCalendarVisibleWindow('month', new Date(year, monthZeroBased, 1));
  }
  const localRef = new Date(year, monthZeroBased, 1);
  const weeks = CalendarPlacementEngine.GetMonthWeeks(localRef);
  const firstDay = weeks[0]?.[0] ?? localRef;
  const lastWeek = weeks[weeks.length - 1];
  const lastDay = lastWeek?.[lastWeek.length - 1] ?? firstDay;
  const startUtc = new Date(Date.UTC(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate()));
  const endUtc = new Date(Date.UTC(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1));
  return makeWindowFromDates(startUtc, endUtc);
}

function isRangeCoveredByIntervals(
  entries: ReadonlyArray<CalendarWindowCacheEntry>,
  startMs: number,
  endMs: number,
): boolean {
  if (entries.length === 0) return false;
  const sorted = [...entries].sort((a, b) => a.StartMs - b.StartMs || b.EndMs - a.EndMs);
  let coveredUntil = startMs;
  for (const entry of sorted) {
    if (entry.StartMs > coveredUntil) return false;
    if (entry.EndMs > coveredUntil) {
      coveredUntil = entry.EndMs;
      if (coveredUntil >= endMs) return true;
    }
  }
  return coveredUntil >= endMs;
}

function dropMovedEventsFromDisjointOlderEntry(
  olderEvents: ReadonlyArray<CalendarEventModel>,
  olderStartMs: number,
  olderEndMs: number,
  newerByKey: ReadonlyMap<string, CalendarEventModel>,
): CalendarEventModel[] {
  const result: CalendarEventModel[] = [];
  for (const evt of olderEvents) {
    const replacement = newerByKey.get(CalendarEventStableKey(evt));
    if (!replacement) {
      result.push(evt);
    } else if (DoesEventOverlapWindow(replacement, olderStartMs, olderEndMs)) {
      result.push(replacement);
    }
  }
  return result;
}

function reconcileOlderEventsAgainstNewerWindow(
  olderEvents: ReadonlyArray<CalendarEventModel>,
  olderStartMs: number,
  olderEndMs: number,
  newerStartMs: number,
  newerEndMs: number,
  newerByKey: ReadonlyMap<string, CalendarEventModel>,
): CalendarEventModel[] {
  const result: CalendarEventModel[] = [];
  const seenKeys = new Set<string>();
  for (const evt of olderEvents) {
    const key = CalendarEventStableKey(evt);
    // Check stable identity FIRST so an external reschedule out of olderStartMs..olderEndMs
    // into newerStartMs..newerEndMs drops the phantom copy at the original time.
    const replacement = newerByKey.get(key);
    if (replacement) {
      if (DoesEventOverlapWindow(replacement, olderStartMs, olderEndMs)) {
        result.push(replacement);
        seenKeys.add(key);
      }
      continue;
    }
    if (!DoesEventOverlapWindow(evt, newerStartMs, newerEndMs)) {
      result.push(evt);
      seenKeys.add(key);
    }
  }
  for (const [key, evt] of newerByKey.entries()) {
    if (!seenKeys.has(key) && DoesEventOverlapWindow(evt, olderStartMs, olderEndMs)) {
      result.push(evt);
      seenKeys.add(key);
    }
  }
  return result;
}

function reconcileOverlappingEventsByFreshness(
  entries: ReadonlyArray<CalendarWindowCacheEntry>,
  startMs: number,
  endMs: number,
): CalendarEventModel[] {
  const ordered = [...entries].sort((a, b) => a.ObservationSeq - b.ObservationSeq);
  const resolved = new Map<string, { Event: CalendarEventModel; ObservationSeq: number }>();

  for (const entry of ordered) {
    // Authoritative absence pruning: any older event overlapping this strictly newer observation
    // is pruned unless re-emitted by this newer observation.
    for (const [key, existing] of resolved.entries()) {
      if (
        existing.ObservationSeq < entry.ObservationSeq &&
        DoesEventOverlapWindow(existing.Event, entry.StartMs, entry.EndMs)
      ) {
        resolved.delete(key);
      }
    }
    for (const evt of entry.Events) {
      if (DoesEventOverlapWindow(evt, startMs, endMs)) {
        resolved.set(CalendarEventStableKey(evt), { Event: evt, ObservationSeq: entry.ObservationSeq });
      }
    }
  }

  return Array.from(resolved.values())
    .map((item) => item.Event)
    .sort((a, b) => a.StartIso.localeCompare(b.StartIso) || a.ID.localeCompare(b.ID));
}
