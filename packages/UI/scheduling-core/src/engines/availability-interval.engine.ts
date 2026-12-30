import type {
  SchedulingAudience,
  SchedulingDistributionPolicy,
  SchedulingHostAvailabilityInput,
  SchedulingHostMode,
  SchedulingProjectedBlock,
  SchedulingSlotCandidate,
  SchedulingTimeInterval,
  SchedulingWorkingSchedule,
} from '../types/scheduling-models.js';
import {
  FormatHostLocalDate,
  GetLocalWallParts,
  ResolveLocalWallTimeToUtcMs,
} from './timezone-dst.engine.js';

const MS_PER_MINUTE = 60_000; // Milliseconds per minute for interval arithmetic
const MS_PER_DAY = 86_400_000; // Milliseconds per UTC day for date iteration
const DEFAULT_MAX_SLOT_RESULTS = 2000; // Covers full 60-day rolling horizons without mid-month truncation (Opus 5.6 Medium)

/** Merges overlapping or adjacent time intervals in O(n log n). */
export function MergeIntervals(intervals: readonly SchedulingTimeInterval[]): SchedulingTimeInterval[] {
  const valid = intervals
    .filter((i) => Number.isFinite(i.StartMs) && Number.isFinite(i.EndMs) && i.EndMs > i.StartMs)
    .sort((a, b) => a.StartMs - b.StartMs || a.EndMs - b.EndMs);

  const merged: SchedulingTimeInterval[] = [];
  for (const current of valid) {
    const prev = merged[merged.length - 1];
    if (!prev || current.StartMs > prev.EndMs) {
      merged.push({ StartMs: current.StartMs, EndMs: current.EndMs });
    } else if (current.EndMs > prev.EndMs) {
      prev.EndMs = current.EndMs;
    }
  }
  return merged;
}

/** Intersects two sorted/unsorted interval sets. */
export function IntersectIntervals(
  a: readonly SchedulingTimeInterval[],
  b: readonly SchedulingTimeInterval[],
): SchedulingTimeInterval[] {
  const left = MergeIntervals(a);
  const right = MergeIntervals(b);
  const out: SchedulingTimeInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const l = left[i]!;
    const r = right[j]!;
    const start = Math.max(l.StartMs, r.StartMs);
    const end = Math.min(l.EndMs, r.EndMs);
    if (end > start) {
      out.push({ StartMs: start, EndMs: end });
    }
    if (l.EndMs < r.EndMs) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

/** Subtracts busy intervals from available intervals. */
export function SubtractIntervals(
  available: readonly SchedulingTimeInterval[],
  busy: readonly SchedulingTimeInterval[],
): SchedulingTimeInterval[] {
  const free = MergeIntervals(available);
  const blockers = MergeIntervals(busy);
  if (blockers.length === 0) {
    return free;
  }

  const out: SchedulingTimeInterval[] = [];
  for (const window of free) {
    let cursor = window.StartMs;
    for (const block of blockers) {
      if (block.EndMs <= cursor) {
        continue;
      }
      if (block.StartMs >= window.EndMs) {
        break;
      }
      if (block.StartMs > cursor) {
        out.push({ StartMs: cursor, EndMs: Math.min(block.StartMs, window.EndMs) });
      }
      cursor = Math.max(cursor, block.EndMs);
      if (cursor >= window.EndMs) {
        break;
      }
    }
    if (cursor < window.EndMs) {
      out.push({ StartMs: cursor, EndMs: window.EndMs });
    }
  }
  return out;
}

/**
 * Privacy-stripped audience projection:
 * - Owner: sees all scopes and raw owner labels/statuses (including Unverified).
 * - Colleague: sees ONLY AvailabilityScope === 'Both'; strips titles & AccountID; collapses Unverified -> Busy!
 * - Public: sees AvailabilityScope in ('Both', 'PublicOnly'); strips titles, AccountID, and collapses everything to Busy!
 */
export function ProjectBusyBlocksForAudience(
  blocks: readonly SchedulingProjectedBlock[],
  audience: SchedulingAudience,
): SchedulingProjectedBlock[] {
  const projected: SchedulingProjectedBlock[] = [];
  for (const block of blocks) {
    if (block.EndMs <= block.StartMs) {
      continue;
    }
    if (audience === 'Owner') {
      projected.push({ ...block });
      continue;
    }
    if (audience === 'Colleague') {
      if (block.Scope !== 'Both') {
        continue;
      }
      projected.push({
        StartMs: block.StartMs,
        EndMs: block.EndMs,
        Status: block.Status === 'Unverified' ? 'Busy' : block.Status,
        Scope: 'Both',
      });
      continue;
    }
    // Public audience: Both + PublicOnly contribute, strictly stripped to Busy
    if (block.Scope === 'OwnerOnly') {
      continue;
    }
    projected.push({
      StartMs: block.StartMs,
      EndMs: block.EndMs,
      Status: 'Busy',
      Scope: block.Scope,
    });
  }
  return projected;
}

/** Checks explicit per-host consent + policy revision lock (Opus 5.6 Critical Fix #1). */
export function IsHostConsentValid(host: SchedulingHostAvailabilityInput): boolean {
  return (
    host.ConsentStatus === 'Accepted' &&
    host.ConsentedPolicyRevision !== null &&
    host.ConsentedPolicyRevision === host.RequiredPolicyRevision
  );
}

/** Expands a host's working schedule (weekly windows + date overrides) into UTC intervals across [rangeStartMs, rangeEndMs]. */
export function ExpandWorkingScheduleToUtcIntervals(
  schedule: SchedulingWorkingSchedule,
  rangeStartMs: number,
  rangeEndMs: number,
): SchedulingTimeInterval[] {
  const overrideMap = new Map<string, { Mode: 'Closed' | 'Replace'; Windows?: Array<{ StartTime: string; EndTime: string }> }>();
  for (const ov of schedule.DateOverrides ?? []) {
    overrideMap.set(ov.LocalDate, { Mode: ov.Mode, Windows: ov.Windows });
  }

  const intervals: SchedulingTimeInterval[] = [];
  const seenDates = new Set<string>();
  const scanStart = rangeStartMs - MS_PER_DAY;
  const scanEnd = rangeEndMs + MS_PER_DAY;

  for (let cursor = scanStart; cursor <= scanEnd; cursor += MS_PER_DAY / 2) {
    const localDate = FormatHostLocalDate(cursor, schedule.TimeZone);
    if (seenDates.has(localDate)) {
      continue;
    }
    seenDates.add(localDate);
    const parts = GetLocalWallParts(
      ResolveLocalWallTimeToUtcMs(localDate, '12:00', schedule.TimeZone, 'earlier'),
      schedule.TimeZone,
    );

    const override = overrideMap.get(localDate);
    if (override?.Mode === 'Closed') {
      continue;
    }

    const dayWindows =
      override?.Mode === 'Replace'
        ? (override.Windows ?? [])
        : schedule.WeeklyWindows
            .filter((w) => w.DayOfWeek === parts.Weekday)
            .map((w) => ({ StartTime: w.StartTime, EndTime: w.EndTime }));

    for (const w of dayWindows) {
      const startMs = ResolveLocalWallTimeToUtcMs(localDate, w.StartTime, schedule.TimeZone, 'earlier');
      const endMs = ResolveLocalWallTimeToUtcMs(localDate, w.EndTime, schedule.TimeZone, 'later');
      const clippedStart = Math.max(startMs, rangeStartMs);
      const clippedEnd = Math.min(endMs, rangeEndMs);
      if (clippedEnd > clippedStart) {
        intervals.push({ StartMs: clippedStart, EndMs: clippedEnd });
      }
    }
  }
  return MergeIntervals(intervals);
}

export interface ComputeHostFreeWindowsOptions {
  RangeStartMs: number;
  RangeEndMs: number;
  Audience: SchedulingAudience;
  BufferBeforeMinutes: number;
  BufferAfterMinutes: number;
  ExcludeBookingID?: string;
  ExcludeExternalEventID?: string;
  ExcludeICalUID?: string;
}

/**
 * Computes a single host's free UTC intervals.
 * - Buffers expand around ADJACENT BUSY EVENTS AND BOOKINGS ONLY (never clipping working-hours start/end!).
 * - Reschedule self-conflict exclusion removes the booking's own BookingID/ExternalEventID/ICalUID cleanly.
 */
export function ComputeHostFreeWindows(
  host: SchedulingHostAvailabilityInput,
  options: ComputeHostFreeWindowsOptions,
): SchedulingTimeInterval[] {
  if (host.HasUnverifiedSource) {
    // Fail-closed: an unverified/expired source cannot advertise false free slots
    return [];
  }

  const workingWindows = ExpandWorkingScheduleToUtcIntervals(
    host.Schedule,
    options.RangeStartMs,
    options.RangeEndMs,
  );
  if (workingWindows.length === 0) {
    return [];
  }

  const projectedBusy = ProjectBusyBlocksForAudience(host.BusyBlocks, options.Audience);
  const preMs = Math.max(0, options.BufferBeforeMinutes) * MS_PER_MINUTE;
  const postMs = Math.max(0, options.BufferAfterMinutes) * MS_PER_MINUTE;

  const blockers: SchedulingTimeInterval[] = [];
  for (const b of projectedBusy) {
    // A meeting of duration D needs BufferAfter before a busy block, and BufferBefore after a busy block
    blockers.push({
      StartMs: b.StartMs - postMs,
      EndMs: b.EndMs + preMs,
    });
  }

  for (const bk of host.ExistingBookings) {
    if (options.ExcludeBookingID && bk.BookingID.toLowerCase() === options.ExcludeBookingID.toLowerCase()) {
      continue;
    }
    if (options.ExcludeExternalEventID && bk.ExternalEventID && bk.ExternalEventID === options.ExcludeExternalEventID) {
      continue;
    }
    if (options.ExcludeICalUID && bk.ICalUID && bk.ICalUID === options.ExcludeICalUID) {
      continue;
    }
    blockers.push({
      StartMs: Math.min(bk.ProtectedStartMs, bk.StartMs - postMs),
      EndMs: Math.max(bk.ProtectedEndMs, bk.EndMs + preMs),
    });
  }

  return SubtractIntervals(workingWindows, blockers);
}

/** Checks whether a host is still under their daily booking cap for the slot's host-local calendar day. */
export function IsHostUnderDailyCap(
  host: SchedulingHostAvailabilityInput,
  slotStartMs: number,
  eventMaxPerDay: number | null | undefined,
  excludeBookingID?: string,
): boolean {
  const effectiveCap =
    host.Schedule.MaxBookingsPerDay && eventMaxPerDay
      ? Math.min(host.Schedule.MaxBookingsPerDay, eventMaxPerDay)
      : (host.Schedule.MaxBookingsPerDay ?? eventMaxPerDay ?? null);

  if (!effectiveCap || effectiveCap <= 0) {
    return true;
  }

  const hostDate = FormatHostLocalDate(slotStartMs, host.Schedule.TimeZone);
  const countOnDate = host.ExistingBookings.filter(
    (b) =>
      b.HostLocalDate === hostDate &&
      (!excludeBookingID || b.BookingID.toLowerCase() !== excludeBookingID.toLowerCase()),
  ).length;
  return countOnDate < effectiveCap;
}

/** Returns YYYY-MM-DD of the Sunday starting the host-local calendar week containing `localDate`. */
function startOfLocalWeekKey(localDate: string): string {
  const segs = localDate.split('-');
  const dt = new Date(Date.UTC(Number(segs[0] ?? 1970), Number(segs[1] ?? 1) - 1, Number(segs[2] ?? 1)));
  const dow = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() - dow);
  return dt.toISOString().slice(0, 10);
}

/** Checks whether a host is still under their weekly booking cap for the slot's host-local week. */
export function IsHostUnderWeeklyCap(
  host: SchedulingHostAvailabilityInput,
  slotStartMs: number,
  eventMaxPerWeek: number | null | undefined,
  excludeBookingID?: string,
): boolean {
  const effectiveCap =
    host.Schedule.MaxBookingsPerWeek && eventMaxPerWeek
      ? Math.min(host.Schedule.MaxBookingsPerWeek, eventMaxPerWeek)
      : (host.Schedule.MaxBookingsPerWeek ?? eventMaxPerWeek ?? null);

  if (!effectiveCap || effectiveCap <= 0) {
    return true;
  }

  const targetWeek = startOfLocalWeekKey(FormatHostLocalDate(slotStartMs, host.Schedule.TimeZone));
  const countInWeek = host.ExistingBookings.filter(
    (b) =>
      startOfLocalWeekKey(b.HostLocalDate) === targetWeek &&
      (!excludeBookingID || b.BookingID.toLowerCase() !== excludeBookingID.toLowerCase()),
  ).length;
  return countInWeek < effectiveCap;
}


/**
 * Selects the fairest eligible host for Round-Robin using:
 *   EffectiveLoad = (RecentConfirmedCount + ColdStartBaselineCount) / Weight
 * Tie-breaks by Priority ASC, then deterministic UserID ASC.
 */
export function SelectRoundRobinHost(
  eligibleHosts: readonly SchedulingHostAvailabilityInput[],
  policy: SchedulingDistributionPolicy,
): SchedulingHostAvailabilityInput | null {
  if (eligibleHosts.length === 0) {
    return null;
  }
  const sorted = [...eligibleHosts].sort((a, b) => {
    if (policy === 'Priority') {
      if (a.Priority !== b.Priority) {
        return a.Priority - b.Priority;
      }
    }
    const weightA = policy === 'Weighted' ? Math.max(1, a.Weight) : 1;
    const weightB = policy === 'Weighted' ? Math.max(1, b.Weight) : 1;
    const loadA = (a.RecentConfirmedCount + a.ColdStartBaselineCount) / weightA;
    const loadB = (b.RecentConfirmedCount + b.ColdStartBaselineCount) / weightB;
    if (Math.abs(loadA - loadB) > 1e-9) {
      return loadA - loadB;
    }
    if (a.Priority !== b.Priority) {
      return a.Priority - b.Priority;
    }
    return a.UserID.localeCompare(b.UserID);
  });
  return sorted[0] ?? null;
}

/** Computes pool-average cold-start baseline count when onboarding a new Round-Robin member. */
export function ComputeColdStartBaselineCount(existingMemberCounts: readonly number[]): number {
  if (existingMemberCounts.length === 0) {
    return 0;
  }
  const sum = existingMemberCounts.reduce((acc, n) => acc + Math.max(0, n), 0);
  return Math.round(sum / existingMemberCounts.length);
}

export interface ComputeEventSlotsInput {
  HostMode: SchedulingHostMode;
  DistributionPolicy: SchedulingDistributionPolicy;
  Hosts: readonly SchedulingHostAvailabilityInput[];
  RangeStartMs: number;
  RangeEndMs: number;
  DurationMinutes: number;
  StartIncrementMinutes: number;
  BufferBeforeMinutes: number;
  BufferAfterMinutes: number;
  MinimumNoticeMinutes: number;
  NowMs: number;
  MaxBookingsPerDay?: number | null;
  MaxBookingsPerWeek?: number | null;
  RollingHorizonDays?: number | null;
  Audience: SchedulingAudience;
  ExcludeBookingID?: string;
  ExcludeExternalEventID?: string;
  ExcludeICalUID?: string;
  MaxSlots?: number;
}

/**
 * Generates available candidate slots for OneOnOne, Collective (all hosts free), or RoundRobin (union).
 * Enforces explicit per-host consent + policy revision lock on every host.
 */
export function ComputeEventSlots(input: ComputeEventSlotsInput): SchedulingSlotCandidate[] {
  const consentedHosts = input.Hosts.filter(IsHostConsentValid);
  if (consentedHosts.length === 0) {
    return [];
  }
  // Collective requires EVERY non-external host in the pool to have accepted the current policy revision
  if (input.HostMode === 'Collective' && consentedHosts.length !== input.Hosts.length) {
    return [];
  }

  const durationMs = Math.max(5, input.DurationMinutes) * MS_PER_MINUTE;
  const stepMs = Math.max(5, input.StartIncrementMinutes) * MS_PER_MINUTE;
  const earliestMs = Math.max(input.RangeStartMs, input.NowMs + Math.max(0, input.MinimumNoticeMinutes) * MS_PER_MINUTE);
  const horizonEndMs =
    input.RollingHorizonDays != null && input.RollingHorizonDays > 0
      ? input.NowMs + input.RollingHorizonDays * MS_PER_DAY
      : Number.POSITIVE_INFINITY;
  const effectiveRangeEndMs = Math.min(input.RangeEndMs, horizonEndMs);
  const maxSlots = input.MaxSlots ?? DEFAULT_MAX_SLOT_RESULTS;

  const freeMap = new Map<string, SchedulingTimeInterval[]>();
  for (const host of consentedHosts) {
    freeMap.set(
      host.UserID,
      ComputeHostFreeWindows(host, {
        RangeStartMs: input.RangeStartMs,
        RangeEndMs: effectiveRangeEndMs,
        Audience: input.Audience,
        BufferBeforeMinutes: input.BufferBeforeMinutes,
        BufferAfterMinutes: input.BufferAfterMinutes,
        ExcludeBookingID: input.ExcludeBookingID,
        ExcludeExternalEventID: input.ExcludeExternalEventID,
        ExcludeICalUID: input.ExcludeICalUID,
      }),
    );
  }

  let candidateWindows: SchedulingTimeInterval[];
  if (input.HostMode === 'Collective') {
    candidateWindows = consentedHosts.reduce<SchedulingTimeInterval[]>((acc, host, idx) => {
      const w = freeMap.get(host.UserID) ?? [];
      return idx === 0 ? w : IntersectIntervals(acc, w);
    }, []);
  } else {
    const union: SchedulingTimeInterval[] = [];
    for (const host of consentedHosts) {
      union.push(...(freeMap.get(host.UserID) ?? []));
    }
    candidateWindows = MergeIntervals(union);
  }

  const results: SchedulingSlotCandidate[] = [];
  for (const win of candidateWindows) {
    const alignedStart = Math.ceil(Math.max(win.StartMs, earliestMs) / stepMs) * stepMs;
    for (let start = alignedStart; start + durationMs <= win.EndMs; start += stepMs) {
      const end = start + durationMs;
      const eligible = consentedHosts.filter((host) => {
        const windows = freeMap.get(host.UserID) ?? [];
        const fits = windows.some((w) => w.StartMs <= start && w.EndMs >= end);
        return fits && IsHostUnderDailyCap(host, start, input.MaxBookingsPerDay, input.ExcludeBookingID) && IsHostUnderWeeklyCap(host, start, input.MaxBookingsPerWeek, input.ExcludeBookingID);
      });

      const isSlotValid =
        input.HostMode === 'Collective'
          ? eligible.length === consentedHosts.length
          : eligible.length > 0;

      if (!isSlotValid) {
        continue;
      }

      const recommended =
        input.HostMode === 'RoundRobin'
          ? SelectRoundRobinHost(eligible, input.DistributionPolicy)
          : eligible[0];

      results.push({
        StartIso: new Date(start).toISOString(),
        EndIso: new Date(end).toISOString(),
        StartMs: start,
        EndMs: end,
        DurationMinutes: input.DurationMinutes,
        Score: 100 - results.length,
        Label: `${eligible.length} host${eligible.length === 1 ? '' : 's'} free`,
        Note: input.HostMode === 'Collective' ? 'All required hosts verified free' : 'Verified via stored busy projection',
        EligibleHostUserIDs: eligible.map((h) => h.UserID),
        RecommendedHostUserID: recommended?.UserID,
      });

      if (results.length >= maxSlots) {
        return results;
      }
    }
  }
  return results;
}

/** Computes ranked mutual meeting windows across 1+ internal hosts (and notes any external attendees). */
export function ComputeMutualMeetingSlots(input: {
  Hosts: readonly SchedulingHostAvailabilityInput[];
  RangeStartMs: number;
  RangeEndMs: number;
  DurationMinutes: number;
  StartIncrementMinutes: number;
  BufferBeforeMinutes: number;
  BufferAfterMinutes: number;
  NowMs: number;
  MaxSlots?: number;
}): SchedulingSlotCandidate[] {
  const internalHosts = input.Hosts.filter((h) => !h.IsExternal);
  if (internalHosts.length === 0) {
    return [];
  }
  const hasExternal = input.Hosts.some((h) => h.IsExternal);
  const slots = ComputeEventSlots({
    HostMode: 'Collective',
    DistributionPolicy: 'Balanced',
    Hosts: internalHosts,
    RangeStartMs: input.RangeStartMs,
    RangeEndMs: input.RangeEndMs,
    DurationMinutes: input.DurationMinutes,
    StartIncrementMinutes: input.StartIncrementMinutes,
    BufferBeforeMinutes: input.BufferBeforeMinutes,
    BufferAfterMinutes: input.BufferAfterMinutes,
    MinimumNoticeMinutes: 0,
    NowMs: input.NowMs,
    Audience: 'Colleague',
    MaxSlots: input.MaxSlots ?? 12,
  });

  return slots.map((slot, idx) => ({
    ...slot,
    Score: Math.max(10, 100 - idx * 6),
    Label: idx === 0 ? 'Best Fit · 100% Free' : idx === 1 ? 'Strong Fit · 100% Free' : 'Mutual Window',
    Note: hasExternal
      ? `All ${internalHosts.length} internal hosts free · External attendee unverified`
      : `All ${internalHosts.length} internal hosts verified free`,
  }));
}
