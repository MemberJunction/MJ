import { createHash } from 'node:crypto';
import {
  Metadata,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJAvailabilityScheduleEntity,
  MJCalendarAvailabilityAccountEntity,
  MJCalendarAvailabilityProjectionEntity,
  MJSchedulingBookingEntity,
  MJSchedulingEventTypeEntity,
  MJSchedulingHostPoolEntity,
  MJSchedulingHostPoolMemberEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  ComputeEventSlots,
  ComputeMutualMeetingSlots,
  ProjectBusyBlocksForAudience,
  type SchedulingAudience,
  type SchedulingAvailabilityScope,
  type SchedulingBusyStatus,
  type SchedulingHostAvailabilityInput,
  type SchedulingProjectedBlock,
  type SchedulingSlotCandidate,
  type SchedulingWeeklyWindow,
  type SchedulingWorkingSchedule,
} from '@memberjunction/scheduling-core';
import {
  FetchLivePrivacyStrippedFreeBusy,
  ResolveEffectiveCalendarAccountsForUser,
  ResolveTargetUserInfoForFreeBusy,
  type LiveCalendarFreeBusyBlock,
  type LiveCalendarFreeBusyFetcher,
} from './connected-calendar-availability.js';

const MAX_AVAILABILITY_RANGE_DAYS = 60; // Bounds date span for availability queries against event-loop abuse (Opus 5.6 C5/H5)
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Standard 24-hour day in milliseconds
const DEFAULT_WEEKLY_WINDOWS: SchedulingWeeklyWindow[] = [
  { DayOfWeek: 1, StartTime: '09:00', EndTime: '17:00' },
  { DayOfWeek: 2, StartTime: '09:00', EndTime: '17:00' },
  { DayOfWeek: 3, StartTime: '09:00', EndTime: '17:00' },
  { DayOfWeek: 4, StartTime: '09:00', EndTime: '17:00' },
  { DayOfWeek: 5, StartTime: '09:00', EndTime: '17:00' },
];

export interface RawProviderBusyEvent {
  SourceKey: string;
  StartAt: Date;
  EndAt: Date;
  Status: Exclude<SchedulingBusyStatus, 'Free'>;
}

export interface UpsertProjectionResult {
  AccountID: string;
  ProjectedCount: number;
  DeletedStaleCount: number;
}

export interface UnifiedAvailabilityQueryResult {
  Success: boolean;
  ErrorMessage?: string;
  Audience: SchedulingAudience;
  Blocks: Array<{
    UserID: string;
    StartIso: string;
    EndIso: string;
    Status: Exclude<SchedulingBusyStatus, 'Free'>;
    Scope: SchedulingAvailabilityScope;
  }>;
  AvailableSlots: SchedulingSlotCandidate[];
  HasUnverifiedSource: boolean;
}

function isAccountVisibleForAudience(
  acct: Pick<MJCalendarAvailabilityAccountEntity, 'AvailabilityScope'>,
  audience: SchedulingAudience,
): boolean {
  if (audience === 'Owner') {
    return true;
  }
  if (audience === 'Colleague') {
    return acct.AvailabilityScope === 'Both';
  }
  return acct.AvailabilityScope !== 'OwnerOnly';
}

function hashSourceOccurrence(accountID: string, sourceKey: string, startIso: string, endIso: string): string {
  return createHash('sha256')
    .update(`${accountID.toLowerCase()}|${sourceKey}|${startIso}|${endIso}`)
    .digest('hex');
}

function parseScheduleJson(schedule: MJAvailabilityScheduleEntity | null, fallbackTz: string): SchedulingWorkingSchedule {
  if (!schedule) {
    return {
      TimeZone: fallbackTz,
      WeeklyWindows: DEFAULT_WEEKLY_WINDOWS,
      DateOverrides: [],
      MaxBookingsPerDay: null,
      MaxBookingsPerWeek: null,
    };
  }
  let weekly: SchedulingWeeklyWindow[] = [];
  try {
    const parsed = JSON.parse(schedule.WeeklyWindowsJSON) as SchedulingWeeklyWindow[];
    if (Array.isArray(parsed)) {
      weekly = parsed.filter(
        (w) =>
          w &&
          typeof w.DayOfWeek === 'number' &&
          typeof w.StartTime === 'string' &&
          typeof w.EndTime === 'string',
      );
    }
  } catch {
    weekly = []; // Fail closed: malformed WeeklyWindowsJSON yields zero open hours (Opus 5.6 H6)
  }
  let overrides: SchedulingWorkingSchedule['DateOverrides'] = [];
  if (schedule.DateOverridesJSON) {
    try {
      const parsed = JSON.parse(schedule.DateOverridesJSON) as SchedulingWorkingSchedule['DateOverrides'];
      if (Array.isArray(parsed)) {
        overrides = parsed;
      } else {
        // Fail closed: non-array DateOverridesJSON yields zero open hours (Opus 5.6 H4)
        weekly = [];
        overrides = [];
      }
    } catch {
      // Fail closed: malformed DateOverridesJSON yields zero open hours (Opus 5.6 H4)
      weekly = [];
      overrides = [];
    }
  }
  return {
    TimeZone: schedule.TimeZone || fallbackTz,
    WeeklyWindows: weekly,
    DateOverrides: overrides,
    MaxBookingsPerDay: schedule.MaxBookingsPerDay,
    MaxBookingsPerWeek: schedule.MaxBookingsPerWeek,
  };
}

/**
 * Privacy-stripped Stored Busy Projection & Unified Availability Service.
 *
 * Security invariants enforced unconditionally:
 * 1. Provider titles, attendees, bodies, and raw IDs are NEVER persisted in `CalendarAvailabilityProjection`.
 * 2. Public `/book/` slot queries read ONLY from `CalendarAvailabilityProjection` + `SchedulingBooking`
 *    (ZERO live Graph/Google API calls!).
 * 3. Cross-user queries require explicit `ConsentStatus = 'Accepted'` with `ConsentedPolicyRevision = Pool.PolicyRevision`
 *    and strictly respect `AvailabilityScope` (`Both` | `PublicOnly` | `OwnerOnly`).
 */
export class AvailabilityProjectionService {
  private readonly provider: IMetadataProvider;
  private readonly liveFreeBusyFetcher: LiveCalendarFreeBusyFetcher;

  constructor(provider?: IMetadataProvider, liveFreeBusyFetcher?: LiveCalendarFreeBusyFetcher) {
    this.provider = provider ?? Metadata.Provider;
    this.liveFreeBusyFetcher = liveFreeBusyFetcher ?? FetchLivePrivacyStrippedFreeBusy;
  }

  /**
   * Ensures any active connected M365/Google/LocalJson calendars already present in
   * `MJ: User Connected Accounts` / `MJ: Inbox Accounts` are included in the user's
   * unified availability accounts (respecting any explicitly paused/excluded rows).
   */
  public async EnsureConnectedCalendarAccountsForUser(
    targetUserID: string,
    contextUser: UserInfo,
    options?: { PersistNewAccounts?: boolean },
  ): Promise<MJCalendarAvailabilityAccountEntity[]> {
    const readUser = await this.resolveAuthorizedReadPrincipal(contextUser);
    const resolved = await ResolveEffectiveCalendarAccountsForUser({
      Provider: this.provider,
      TargetUserID: targetUserID,
      ReadUser: readUser,
      PersistNewAccounts: options?.PersistNewAccounts ?? true,
    });
    return resolved.ActiveAccounts;
  }

  /**
   * Resolves the server read principal AFTER explicit caller identity & consent checks.
   * Raw UI-role users have CanRead=false on scheduling tables (Opus 5.6 C4) so cross-user
   * reads cannot bypass consent or AvailabilityScope via GraphQL.
   */
  private async resolveAuthorizedReadPrincipal(callerUser: UserInfo): Promise<UserInfo> {
    try {
      const sys = await WellKnownUserSource.Instance.GetSystemUser(this.provider);
      if (sys) {
        return sys;
      }
    } catch {
      // Unit test harnesses without seeded system user fall back cleanly to callerUser
    }
    return callerUser;
  }

  /**
   * Refreshes an account's privacy-stripped Stored Busy Projection inside a window.
   * Strips all event titles/metadata and stores ONLY `{ StartAt, EndAt, BusyStatus, AvailabilityScope, SourceHash }`.
   */
  public async RefreshAccountProjection(
    accountID: string,
    windowStart: Date,
    windowEnd: Date,
    rawBusyEvents: readonly RawProviderBusyEvent[],
    contextUser: UserInfo,
  ): Promise<UpsertProjectionResult> {
    const sysUser = await this.resolveAuthorizedReadPrincipal(contextUser);
    const account = await this.provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
      'MJ: Calendar Availability Accounts',
      sysUser,
    );
    const loaded = await account.Load(accountID);
    if (!loaded) {
      throw new Error(`Calendar availability account '${accountID}' not found.`);
    }
    if (!UUIDsEqual(account.OwnerUserID, contextUser.ID) && contextUser.Type !== 'Owner' && contextUser.Type !== 'System') {
      throw new Error('Only the calendar owner may refresh availability projections for this account.');
    }

    const rv = RunView.FromMetadataProvider(this.provider);
    const existingRes = await rv.RunView<MJCalendarAvailabilityProjectionEntity>(
      {
        EntityName: 'MJ: Calendar Availability Projections',
        ExtraFilter: `AvailabilityAccountID='${EscapeSQLString(account.ID)}' AND EndAt >= '${EscapeSQLString(windowStart.toISOString())}' AND StartAt <= '${EscapeSQLString(windowEnd.toISOString())}'`,
        ResultType: 'entity_object',
        IgnoreMaxRows: true,
        BypassCache: true,
      },
      sysUser,
    );
    if (!existingRes.Success) {
      throw new Error(`Failed loading existing availability projections: ${existingRes.ErrorMessage}`);
    }

    const existingByHash = new Map<string, MJCalendarAvailabilityProjectionEntity>();
    for (const row of existingRes.Results) {
      existingByHash.set(row.SourceHash, row);
    }

    const activeHashes = new Set<string>();
    let projectedCount = 0;

    for (const ev of rawBusyEvents) {
      if (ev.EndAt.getTime() <= ev.StartAt.getTime()) {
        continue;
      }
      if (ev.Status === 'Tentative' && !account.BlockTentative) {
        continue;
      }
      const sourceHash = hashSourceOccurrence(
        account.ID,
        ev.SourceKey,
        ev.StartAt.toISOString(),
        ev.EndAt.toISOString(),
      );
      activeHashes.add(sourceHash);

      const existing = existingByHash.get(sourceHash);
      if (existing) {
        if (existing.BusyStatus !== ev.Status || existing.AvailabilityScope !== account.AvailabilityScope) {
          existing.BusyStatus = ev.Status;
          existing.AvailabilityScope = account.AvailabilityScope;
          existing.ProjectedAt = new Date();
          const saved = await existing.Save();
          if (!saved) {
            throw new Error(`Failed updating projection row: ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
        }
        projectedCount++;
        continue;
      }

      const row = await this.provider.GetEntityObject<MJCalendarAvailabilityProjectionEntity>(
        'MJ: Calendar Availability Projections',
        sysUser,
      );
      row.OwnerUserID = account.OwnerUserID;
      row.AvailabilityAccountID = account.ID;
      row.StartAt = ev.StartAt;
      row.EndAt = ev.EndAt;
      row.BusyStatus = ev.Status;
      row.AvailabilityScope = account.AvailabilityScope;
      row.SourceHash = sourceHash;
      row.ProjectedAt = new Date();
      const saved = await row.Save();
      if (!saved) {
        throw new Error(`Failed saving projection row: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
      projectedCount++;
    }

    let deletedStaleCount = 0;
    for (const [hash, row] of existingByHash.entries()) {
      if (!activeHashes.has(hash)) {
        const deleted = await row.Delete();
        if (deleted) {
          deletedStaleCount++;
        }
      }
    }

    account.LastSyncedAt = new Date();
    account.HealthStatus = 'Healthy';
    const acctSaved = await account.Save();
    if (!acctSaved) {
      throw new Error(`Failed updating account LastSyncedAt: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }

    return { AccountID: account.ID, ProjectedCount: projectedCount, DeletedStaleCount: deletedStaleCount };
  }

  /**
   * Verifies that `targetUserID` has explicitly consented (`ConsentStatus='Accepted'` and current `PolicyRevision`)
   * in at least one active `SchedulingHostPool` accessible to `callerUser`, OR is the caller themselves.
   */
  public async HasActiveColleagueAvailabilityConsent(
    targetUserID: string,
    callerUser: UserInfo,
  ): Promise<boolean> {
    if (UUIDsEqual(targetUserID, callerUser.ID)) {
      return true;
    }
    const readUser = await this.resolveAuthorizedReadPrincipal(callerUser);
    const rv = RunView.FromMetadataProvider(this.provider);
    const [targetMembersRes, callerMembersRes, poolsRes] = await rv.RunViews([
      {
        EntityName: 'MJ: Scheduling Host Pool Members',
        ExtraFilter: `UserID='${EscapeSQLString(targetUserID)}' AND Status='Active' AND ConsentStatus='Accepted'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Scheduling Host Pool Members',
        ExtraFilter: `UserID='${EscapeSQLString(callerUser.ID)}' AND Status='Active'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Scheduling Host Pools',
        ExtraFilter: `Status='Active'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
    ], readUser);

    if (!targetMembersRes?.Success || !callerMembersRes?.Success || !poolsRes?.Success) {
      return false;
    }
    const targetMembers = targetMembersRes.Results as MJSchedulingHostPoolMemberEntity[];
    const callerMembers = callerMembersRes.Results as MJSchedulingHostPoolMemberEntity[];
    const pools = poolsRes.Results as MJSchedulingHostPoolEntity[];

    const poolById = IndexByUUID(pools);
    const callerPoolIds = new UUIDSet(callerMembers.map((m) => m.HostPoolID));
    for (const member of targetMembers) {
      const pool = poolById.Get(member.HostPoolID);
      if (!pool || member.ConsentedPolicyRevision === null || member.ConsentedPolicyRevision !== pool.PolicyRevision) {
        continue;
      }
      // Opus 5.6 H4: caller MUST own or co-member THIS exact pool (or be System/Owner admin)
      const callerHasPoolAccess =
        UUIDsEqual(pool.OwnerUserID, callerUser.ID) ||
        callerPoolIds.Has(pool.ID) ||
        callerUser.Type === 'System';
      if (callerHasPoolAccess) {
        return true;
      }
    }
    return false;
  }

  /**
   * Builds a `SchedulingHostAvailabilityInput` from the Stored Busy Projection + active Bookings.
   * When `AllowLiveFreeBusyFallback` is false (default — always used by public `/book/` queries),
   * ZERO live external Graph/Google calls are made. When true (authenticated `QueryUnifiedAvailability`
   * after owner/consent verification), connected M365/Google calendars without projection rows fall
   * back to live privacy-stripped free/busy (and best-effort auto-project busy-only blocks).
   */
  public async BuildHostAvailabilityFromProjection(options: {
    UserID: string;
    DisplayName: string;
    RangeStart: Date;
    RangeEnd: Date;
    Audience: SchedulingAudience;
    Schedule?: MJAvailabilityScheduleEntity | null;
    FallbackTimeZone?: string;
    ConsentStatus?: 'Pending' | 'Accepted' | 'Revoked';
    ConsentedPolicyRevision?: number | null;
    RequiredPolicyRevision?: number;
    Weight?: number;
    Priority?: number;
    ColdStartBaselineCount?: number;
    FairnessWindowDays?: number;
    AllowLiveFreeBusyFallback?: boolean;
    ContextUser: UserInfo;
  }): Promise<SchedulingHostAvailabilityInput> {
    const readUser = await this.resolveAuthorizedReadPrincipal(options.ContextUser);
    const rv = RunView.FromMetadataProvider(this.provider);
    const uid = EscapeSQLString(options.UserID);
    const fairnessDays = Math.max(7, options.FairnessWindowDays ?? 30); // Minimum 7 days for weekly caps, default 30d Round-Robin fairness
    const msPerDay = 24 * 60 * 60 * 1000;
    const startIso = EscapeSQLString(new Date(options.RangeStart.getTime() - msPerDay).toISOString());
    const endIso = EscapeSQLString(new Date(options.RangeEnd.getTime() + msPerDay).toISOString());
    const bookingStartIso = EscapeSQLString(new Date(Math.min(options.RangeStart.getTime() - 7 * msPerDay, Date.now() - fairnessDays * msPerDay)).toISOString());
    const bookingEndIso = EscapeSQLString(new Date(options.RangeEnd.getTime() + 7 * msPerDay).toISOString());

    const [accountsRes, projRes, bookingsRes, schedRes] = await rv.RunViews([
      {
        EntityName: 'MJ: Calendar Availability Accounts',
        ExtraFilter: `OwnerUserID='${uid}' AND Status='Active' AND IncludeInFreeBusy=1`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Calendar Availability Projections',
        ExtraFilter: `OwnerUserID='${uid}' AND EndAt > '${startIso}' AND StartAt < '${endIso}'`,
        ResultType: 'entity_object',
        IgnoreMaxRows: true,
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Scheduling Bookings',
        ExtraFilter: `(OrganizerUserID='${uid}' OR AssignedHostUserIDsJSON LIKE '%${uid}%') AND Status IN ('Held','PendingVerification','Confirming','Confirmed') AND ProtectedEndAt > '${bookingStartIso}' AND ProtectedStartAt < '${bookingEndIso}'`,
        ResultType: 'entity_object',
        IgnoreMaxRows: true,
        BypassCache: true,
      },
      ...(options.Schedule
        ? []
        : [
            {
              EntityName: 'MJ: Availability Schedules',
              ExtraFilter: `OwnerUserID='${uid}' AND Status='Active'`,
              OrderBy: 'IsDefault DESC, Name ASC',
              MaxRows: 1,
              ResultType: 'entity_object' as const,
            },
          ]),
    ], readUser);

    // Opus 5.6 H4/H6: Fail closed on ANY availability or schedule query error (never treat DB failure as free time!)
    if (!accountsRes?.Success || !projRes?.Success || !bookingsRes?.Success || (!options.Schedule && !schedRes?.Success)) {
      throw new Error('Availability projection or schedule query failed; failing closed to prevent double-booking.');
    }
    let accounts = accountsRes.Results as MJCalendarAvailabilityAccountEntity[];
    const projections = (projRes?.Success ? projRes.Results : []) as MJCalendarAvailabilityProjectionEntity[];
    const allBookings = (bookingsRes?.Success ? bookingsRes.Results : []) as MJSchedulingBookingEntity[];
    const defaultSchedule = options.Schedule ?? ((schedRes?.Success ? (schedRes.Results as MJAvailabilityScheduleEntity[])[0] : null) ?? null);

    let persistedAccountIds = new UUIDSet(accounts.map((a) => a.ID));
    if (options.AllowLiveFreeBusyFallback) {
      const resolvedAccounts = await ResolveEffectiveCalendarAccountsForUser({
        Provider: this.provider,
        TargetUserID: options.UserID,
        ReadUser: readUser,
        ExistingAccounts: accounts,
        PersistNewAccounts: UUIDsEqual(options.UserID, options.ContextUser.ID),
      });
      accounts = resolvedAccounts.ActiveAccounts.filter((a) => a.IncludeInFreeBusy !== false);
      persistedAccountIds = resolvedAccounts.PersistedAccountIDs;
    }

    const activeAccountMap = IndexByUUID(accounts);
    const rawBlocks: SchedulingProjectedBlock[] = [];
    const projectedAccountIds = new UUIDSet();
    for (const p of projections) {
      const acct = activeAccountMap.Get(p.AvailabilityAccountID);
      if (!acct) {
        continue;
      }
      projectedAccountIds.Add(acct.ID);
      rawBlocks.push({
        StartMs: p.StartAt.getTime(),
        EndMs: p.EndAt.getTime(),
        Status: p.BusyStatus,
        Scope: acct.AvailabilityScope,
        AccountID: options.Audience === 'Owner' ? acct.ID : undefined,
      });
    }

    const liveVerifiedIds = new UUIDSet();
    if (options.AllowLiveFreeBusyFallback) {
      // P2-10: Short-circuit OwnerOnly (and Colleague-excluded PublicOnly) calendars BEFORE
      // triggering live OAuth free/busy fetches on non-owner requests.
      const unprojectedAccounts = accounts.filter(
        (acct) =>
          !projectedAccountIds.Has(acct.ID) &&
          !acct.LastSyncedAt &&
          isAccountVisibleForAudience(acct, options.Audience),
      );
      if (unprojectedAccounts.length > 0) {
        await this.hydrateLiveFreeBusyForUnprojectedAccounts({
          UserID: options.UserID,
          Audience: options.Audience,
          RangeStart: options.RangeStart,
          RangeEnd: options.RangeEnd,
          TimeZone: options.FallbackTimeZone ?? 'America/Chicago',
          ContextUser: options.ContextUser,
          ReadUser: readUser,
          UnprojectedAccounts: unprojectedAccounts,
          PersistedAccountIds: persistedAccountIds,
          RawBlocks: rawBlocks,
          LiveVerifiedIds: liveVerifiedIds,
        });
      }
    }

    let hasUnverifiedSource = false;
    for (const acct of accounts) {
      const scopeApplies = isAccountVisibleForAudience(acct, options.Audience);
      const isNeverSyncedExternal = acct.ProviderKey !== 'LocalJson' && !acct.LastSyncedAt && !liveVerifiedIds.Has(acct.ID);
      if (
        scopeApplies &&
        (acct.HealthStatus === 'TokenExpired' ||
          acct.HealthStatus === 'Error' ||
          acct.HealthStatus === 'Stale' ||
          isNeverSyncedExternal)
      ) {
        hasUnverifiedSource = true;
      }
    }

    const nowMs = Date.now();
    const hostBookings = allBookings.filter((bk) => {
      if ((bk.Status === 'Held' || bk.Status === 'PendingVerification') && bk.HoldExpiresAt && bk.HoldExpiresAt.getTime() <= nowMs) {
        return false;
      }
      if (UUIDsEqual(bk.OrganizerUserID, options.UserID)) {
        return true;
      }
      try {
        const assigned = JSON.parse(bk.AssignedHostUserIDsJSON) as string[];
        return Array.isArray(assigned) && new UUIDSet(assigned).Has(options.UserID);
      } catch {
        return false;
      }
    });

    const fairnessCutoffMs = Date.now() - fairnessDays * msPerDay;
    const recentConfirmedCount = hostBookings.filter(
      (b) => b.Status === 'Confirmed' && b.StartAt.getTime() >= fairnessCutoffMs,
    ).length;

    return {
      UserID: options.UserID,
      DisplayName: options.DisplayName,
      ConsentStatus: options.ConsentStatus ?? 'Accepted',
      ConsentedPolicyRevision:
        options.ConsentedPolicyRevision !== undefined
          ? options.ConsentedPolicyRevision
          : options.RequiredPolicyRevision === undefined && options.ConsentStatus === undefined
            ? 1
            : null,
      RequiredPolicyRevision: options.RequiredPolicyRevision ?? 1,
      Weight: options.Weight ?? 1,
      Priority: options.Priority ?? 100,
      RecentConfirmedCount: recentConfirmedCount,
      ColdStartBaselineCount: options.ColdStartBaselineCount ?? 0,
      Schedule: parseScheduleJson(defaultSchedule, options.FallbackTimeZone ?? 'America/Chicago'),
      BusyBlocks: ProjectBusyBlocksForAudience(rawBlocks, options.Audience),
      ExistingBookings: hostBookings.map((b) => ({
        BookingID: b.ID,
        StartMs: b.StartAt.getTime(),
        EndMs: b.EndAt.getTime(),
        ProtectedStartMs: b.ProtectedStartAt.getTime(),
        ProtectedEndMs: b.ProtectedEndAt.getTime(),
        HostLocalDate: b.HostLocalDate,
        ExternalEventID: b.ExternalEventID,
        ICalUID: b.ICalUID,
      })),
      HasUnverifiedSource: hasUnverifiedSource,
    };
  }

  /**
   * Computes privacy-stripped unified availability for the acting user OR explicitly consented target users.
   * Refuses unconsented target users with `CONSENT_REQUIRED`.
   */
  public async QueryUnifiedAvailability(options: {
    TargetUserIDs: readonly string[];
    RangeStart: Date;
    RangeEnd: Date;
    DurationMinutes: number;
    TimeZone?: string;
    ForceColleagueProjection?: boolean;
    ContextUser: UserInfo;
  }): Promise<UnifiedAvailabilityQueryResult> {
    const targets = options.TargetUserIDs.length > 0 ? options.TargetUserIDs : [options.ContextUser.ID];
    const isSelfOnly = targets.length === 1 && UUIDsEqual(targets[0]!, options.ContextUser.ID) && !options.ForceColleagueProjection;
    const audience: SchedulingAudience = isSelfOnly ? 'Owner' : 'Colleague';

    const startMs = options.RangeStart.getTime();
    const endMs = options.RangeEnd.getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > MAX_AVAILABILITY_RANGE_DAYS * MS_PER_DAY) {
      return {
        Success: false,
        ErrorMessage: `Date range must be valid and at most ${MAX_AVAILABILITY_RANGE_DAYS} days.`,
        Audience: audience,
        Blocks: [],
        AvailableSlots: [],
        HasUnverifiedSource: false,
      };
    }

    for (const targetID of targets) {
      if (!UUIDsEqual(targetID, options.ContextUser.ID)) {
        const consented = await this.HasActiveColleagueAvailabilityConsent(targetID, options.ContextUser);
        if (!consented) {
          return {
            Success: false,
            ErrorMessage: `CONSENT_REQUIRED: Target user '${targetID}' has not consented to share unified availability.`,
            Audience: audience,
            Blocks: [],
            AvailableSlots: [],
            HasUnverifiedSource: false,
          };
        }
      }
    }

    const hostInputs: SchedulingHostAvailabilityInput[] = [];
    for (const targetID of targets) {
      const host = await this.BuildHostAvailabilityFromProjection({
        UserID: targetID,
        DisplayName: UUIDsEqual(targetID, options.ContextUser.ID) ? options.ContextUser.Name : 'Participant',
        RangeStart: options.RangeStart,
        RangeEnd: options.RangeEnd,
        Audience: audience,
        ConsentStatus: 'Accepted',
        ConsentedPolicyRevision: 1,
        RequiredPolicyRevision: 1,
        FallbackTimeZone: options.TimeZone ?? 'America/Chicago',
        AllowLiveFreeBusyFallback: true,
        ContextUser: options.ContextUser,
      });
      hostInputs.push(host);
    }

    const blocks = hostInputs.flatMap((h) =>
      h.BusyBlocks.map((b) => ({
        UserID: h.UserID,
        StartIso: new Date(b.StartMs).toISOString(),
        EndIso: new Date(b.EndMs).toISOString(),
        Status: b.Status,
        Scope: b.Scope,
      })),
    );

    const slots = ComputeMutualMeetingSlots({
      Hosts: hostInputs,
      RangeStartMs: options.RangeStart.getTime(),
      RangeEndMs: options.RangeEnd.getTime(),
      DurationMinutes: options.DurationMinutes,
      StartIncrementMinutes: 15,
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
      NowMs: Date.now(),
      MaxSlots: 24,
    });

    const hasUnverifiedForOwner = audience === 'Owner' && hostInputs.some((h) => Boolean(h.HasUnverifiedSource));
    return {
      Success: true,
      Audience: audience,
      Blocks: blocks,
      AvailableSlots: slots,
      HasUnverifiedSource: hasUnverifiedForOwner,
    };
  }

  /**
   * Computes public slot-only availability for `/book/{profile}/{event}` strictly from the Stored Busy Projection.
   * ZERO live external Graph/Google calls are made! Enforces per-host ConsentStatus + ConsentedPolicyRevision.
   */
  public async ComputePublicEventSlotsFromProjection(options: {
    EventType: MJSchedulingEventTypeEntity;
    RangeStart: Date;
    RangeEnd: Date;
    DurationMinutes?: number;
    ExcludeBookingID?: string;
    ContextUser: UserInfo;
  }): Promise<{
    Slots: SchedulingSlotCandidate[];
    Pool: MJSchedulingHostPoolEntity | null;
    ConsentedHostCount: number;
  }> {
    const spanMs = options.RangeEnd.getTime() - options.RangeStart.getTime();
    if (!Number.isFinite(spanMs) || spanMs <= 0 || spanMs > MAX_AVAILABILITY_RANGE_DAYS * MS_PER_DAY) {
      throw new Error(`Public availability query window must be valid and at most ${MAX_AVAILABILITY_RANGE_DAYS} days.`);
    }
    const readUser = await this.resolveAuthorizedReadPrincipal(options.ContextUser);
    const rv = RunView.FromMetadataProvider(this.provider);
    const poolID = EscapeSQLString(options.EventType.HostPoolID);
    const [poolRes, membersRes, schedRes] = await rv.RunViews([
      {
        EntityName: 'MJ: Scheduling Host Pools',
        ExtraFilter: `ID='${poolID}' AND Status='Active'`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      {
        EntityName: 'MJ: Scheduling Host Pool Members',
        ExtraFilter: `HostPoolID='${poolID}' AND Status='Active'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      ...(options.EventType.DefaultScheduleID
        ? [
            {
              EntityName: 'MJ: Availability Schedules',
              ExtraFilter: `ID='${EscapeSQLString(options.EventType.DefaultScheduleID)}'`,
              MaxRows: 1,
              ResultType: 'entity_object' as const,
            },
          ]
        : []),
    ], readUser);
    if (!poolRes?.Success || !membersRes?.Success) {
      throw new Error('Failed loading scheduling host pool for public slot computation.');
    }

    const pool = ((poolRes?.Success ? poolRes.Results : []) as MJSchedulingHostPoolEntity[])[0] ?? null;
    if (!pool) {
      return { Slots: [], Pool: null, ConsentedHostCount: 0 };
    }
    const members = (membersRes?.Success ? membersRes.Results : []) as MJSchedulingHostPoolMemberEntity[];
    const eventDefaultSchedule = ((schedRes?.Success ? schedRes.Results : []) as MJAvailabilityScheduleEntity[])[0] ?? null;

    const hostInputs: SchedulingHostAvailabilityInput[] = [];
    for (const m of members) {
      let memberSched: MJAvailabilityScheduleEntity | null = eventDefaultSchedule;
      if (m.AvailabilityScheduleID) {
        const s = await this.provider.GetEntityObject<MJAvailabilityScheduleEntity>(
          'MJ: Availability Schedules',
          readUser,
        );
        if (await s.Load(m.AvailabilityScheduleID)) {
          memberSched = s;
        }
      }
      const input = await this.BuildHostAvailabilityFromProjection({
        UserID: m.UserID,
        DisplayName: 'Host',
        RangeStart: options.RangeStart,
        RangeEnd: options.RangeEnd,
        Audience: 'Public',
        Schedule: memberSched,
        ConsentStatus: m.ConsentStatus,
        ConsentedPolicyRevision: m.ConsentedPolicyRevision,
        RequiredPolicyRevision: pool.PolicyRevision,
        Weight: m.Weight,
        Priority: m.Priority,
        ColdStartBaselineCount: m.ColdStartBaselineCount,
        FairnessWindowDays: pool.FairnessWindowDays,
        ContextUser: options.ContextUser,
      });
      hostInputs.push(input);
    }

    const duration = options.DurationMinutes ?? options.EventType.DefaultDurationMinutes;
    const slots = ComputeEventSlots({
      HostMode: options.EventType.HostMode,
      DistributionPolicy: pool.DistributionPolicy,
      Hosts: hostInputs,
      RangeStartMs: options.RangeStart.getTime(),
      RangeEndMs: options.RangeEnd.getTime(),
      DurationMinutes: duration,
      StartIncrementMinutes: options.EventType.StartIncrementMinutes,
      BufferBeforeMinutes: options.EventType.BufferBeforeMinutes,
      BufferAfterMinutes: options.EventType.BufferAfterMinutes,
      MinimumNoticeMinutes: options.EventType.MinimumNoticeMinutes,
      NowMs: Date.now(),
      MaxBookingsPerDay: options.EventType.MaxBookingsPerDay,
      MaxBookingsPerWeek: options.EventType.MaxBookingsPerWeek,
      RollingHorizonDays: options.EventType.RollingHorizonDays,
      Audience: 'Public',
      ExcludeBookingID: options.ExcludeBookingID,
    });

    const consentedCount = hostInputs.filter(
      (h) => h.ConsentStatus === 'Accepted' && h.ConsentedPolicyRevision === pool.PolicyRevision,
    ).length;

    return { Slots: slots, Pool: pool, ConsentedHostCount: consentedCount };
  }

  private async hydrateLiveFreeBusyForUnprojectedAccounts(params: {
    UserID: string;
    Audience: SchedulingAudience;
    RangeStart: Date;
    RangeEnd: Date;
    TimeZone: string;
    ContextUser: UserInfo;
    ReadUser: UserInfo;
    UnprojectedAccounts: readonly MJCalendarAvailabilityAccountEntity[];
    PersistedAccountIds: UUIDSet;
    RawBlocks: SchedulingProjectedBlock[];
    LiveVerifiedIds: UUIDSet;
  }): Promise<void> {
    const targetUser = await ResolveTargetUserInfoForFreeBusy(
      this.provider,
      params.UserID,
      params.ContextUser,
      params.ReadUser,
    );
    const liveRes = await this.liveFreeBusyFetcher({
      Provider: this.provider,
      TargetUser: targetUser,
      Accounts: params.UnprojectedAccounts,
      RangeStart: params.RangeStart,
      RangeEnd: params.RangeEnd,
      TimeZone: params.TimeZone,
      Audience: params.Audience,
    });
    if (!liveRes.Success) {
      return;
    }

    const accountById = IndexByUUID(params.UnprojectedAccounts);
    const accountByInboxId = new UUIDMap<MJCalendarAvailabilityAccountEntity>();
    for (const acct of params.UnprojectedAccounts) {
      if (acct.InboxAccountID) {
        accountByInboxId.Set(acct.InboxAccountID, acct);
      }
    }

    const perAccountRawEvents = new UUIDMap<RawProviderBusyEvent[]>();
    for (const block of liveRes.Blocks) {
      const acct = this.matchLiveBlockToAccount(block, accountById, accountByInboxId);
      if (!acct) {
        continue;
      }
      if (block.Status === 'Tentative' && !acct.BlockTentative) {
        continue;
      }
      params.RawBlocks.push({
        StartMs: block.StartAt.getTime(),
        EndMs: block.EndAt.getTime(),
        Status: block.Status,
        Scope: acct.AvailabilityScope,
        AccountID: params.Audience === 'Owner' ? acct.ID : undefined,
      });
      const list = perAccountRawEvents.Get(acct.ID) ?? [];
      list.push({
        SourceKey: block.SourceKey,
        StartAt: block.StartAt,
        EndAt: block.EndAt,
        Status: block.Status,
      });
      perAccountRawEvents.Set(acct.ID, list);
    }

    for (const acct of params.UnprojectedAccounts) {
      if (liveRes.IsComplete) {
        params.LiveVerifiedIds.Add(acct.ID);
      }
      if (!params.PersistedAccountIds.Has(acct.ID)) {
        continue;
      }
      try {
        await this.RefreshAccountProjection(
          acct.ID,
          params.RangeStart,
          params.RangeEnd,
          perAccountRawEvents.Get(acct.ID) ?? [],
          targetUser,
        );
      } catch {
        // Best-effort projection persistence; live stripped blocks are already included in memory.
      }
    }
  }

  private matchLiveBlockToAccount(
    block: LiveCalendarFreeBusyBlock,
    accountById: UUIDMap<MJCalendarAvailabilityAccountEntity>,
    accountByInboxId: UUIDMap<MJCalendarAvailabilityAccountEntity>,
  ): MJCalendarAvailabilityAccountEntity | null {
    if (block.AccountID) {
      const byId = accountById.Get(block.AccountID);
      if (byId) {
        return byId;
      }
    }
    if (block.InboxAccountID) {
      const byInbox = accountByInboxId.Get(block.InboxAccountID);
      if (byInbox) {
        return byInbox;
      }
    }
    // Security (F-30): Fail closed for unattributed live blocks — never fall back to an arbitrary account.
    return null;
  }
}
