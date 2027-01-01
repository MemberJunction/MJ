import { randomUUID } from 'node:crypto';
import {
  LogError,
  Metadata,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJCalendarAvailabilityAccountEntity,
  MJSchedulingBookingEntity,
  MJSchedulingEventTypeEntity,
  MJSchedulingHostPoolEntity,
  MJSchedulingHostPoolMemberEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  AssessBookingRisk,
  BuildDstAnchor,
  BuildNeutralBookingIcs,
  ComputeEventSlots,
  FormatHostLocalDate,
  type RiskAssessmentResult,
  type SchedulingHostAvailabilityInput,
} from '@memberjunction/scheduling-core';
import { AvailabilityProjectionService } from './availability-projection.service.js';
import {
  DispatchSchedulingBookingCancelled,
  DispatchSchedulingBookingCreated,
  DispatchSchedulingBookingRescheduled,
  type SchedulingBookingAttendee,
} from './scheduling-booking-hooks.js';
import {
  FindActiveBookingCalendarEventLinkID,
  FindVerifiedLinkedCoreMeetingID,
  IsSyntheticPendingCalendarEventID,
  LinkCoreMeetingToBookingSource,
  ProvisionMJMeetRoomForBooking,
  ResolveActiveProviderOrganizerUser,
  SyncBookingCalendarEventLinkOnChange,
  SyncLinkedCoreMeetingOnBookingChange,
  UpsertBookingCalendarEventLink,
} from './scheduling-meeting-bridge.js';
import { RunWithSortedSchedulingLocks } from './scheduling-lock.js';
import {
  GenerateBookingOtpCode,
  HashBookingOtpCode,
  SignSchedulingCapabilityToken,
  IncrementOtpHashAttempts,
  VerifyBookingOtpCode,
  VerifySchedulingCapabilityToken,
} from './scheduling-token.js';

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end--;
  }
  return value.slice(0, end);
}

/**
 * Process-wide per-`BookingID` serial tail map ensuring post-commit lifecycle work coordinates across
 * independent request-scoped `IMetadataProvider` instances targeting the same booking UUID (R3-H1)
 * without emitting unhandled rejections when queued work throws (R3-M1).
 */
const bookingLifecycleTails = new Map<string, Promise<void>>();

function runSerializedForBooking<T>(
  bookingID: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = bookingID.trim().toLowerCase();
  const prev = bookingLifecycleTails.get(key) ?? Promise.resolve();
  const resultPromise = prev.then(work);
  const settledTail: Promise<void> = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  const cleanedTail = settledTail.finally(() => {
    if (bookingLifecycleTails.get(key) === cleanedTail) {
      bookingLifecycleTails.delete(key);
    }
  });
  bookingLifecycleTails.set(key, cleanedTail);
  return resultPromise;
}

type BookingRevisionState =
  | { State: 'Current' }
  | { State: 'SupersededConfirmed'; CurrentRevision: number }
  | { State: 'Cancelled'; CurrentRevision: number }
  | { State: 'Unavailable'; ErrorMessage: string };

const DEFAULT_HOLD_TTL_MINUTES = 5; // 5-minute reservation hold while invitee completes intake or OTP
const APPROVAL_HOLD_TTL_MINUTES = 48 * 60; // 48-hour hold window granted ONLY after email OTP verification for RequestOnly bookings (Opus 5.6 H9/N1)
const MAX_PENDING_APPROVALS_PER_EMAIL = 3; // Caps active unapproved RequestOnly holds per invitee email against calendar stuffing (Opus 5.6 N1)
const MAX_PENDING_APPROVALS_PER_HOST = 10; // Caps active pending RequestOnly holds per host against multi-email exhaustion (Opus 5.6 N1)
const MS_PER_MINUTE = 60_000; // Standard milliseconds per minute

export interface CalendarDispatchEventRequest {
  Account: MJCalendarAvailabilityAccountEntity | null;
  Title: string;
  StartAt: Date;
  EndAt: Date;
  TimeZone: string;
  OperationKey: string;
  LocationMode: MJSchedulingEventTypeEntity['LocationMode'];
  LocationDetails?: string | null;
  /** Empty during Phase 1 (host-only creation before DB commit!). */
  Attendees: Array<{ Email: string; Name?: string }>;
  ExcludeExternalEventID?: string | null;
  ExcludeICalUID?: string | null;
  /** Optional committed/held `MJ: Scheduling Bookings.ID` for provenance linking (e.g. MJ Meet room). */
  BookingID?: string | null;
  /** Optional organizer `MJ: Users.ID` used as the `HostUserID` when provisioning an MJ Meet room. */
  OrganizerUserID?: string | null;
  /** Optional booking origin (`PublicBooking` vs internal/direct) guiding MJ Meet access policy. */
  Origin?: MJSchedulingBookingEntity['Origin'];
  /** Optional per-request metadata provider (avoids global provider fallback). */
  Provider?: IMetadataProvider;
  /** Optional server principal for metadata lookups during provisioning. */
  ContextUser?: UserInfo;
}

export interface CalendarDispatchResult {
  ExternalEventID: string;
  /** `true` when an external calendar provider created a real event; `false` for synthetic/dev fallback IDs. */
  ExternalEventCreated?: boolean;
  ICalUID: string;
  ConferenceURL: string | null;
  ConferenceStatus: MJSchedulingBookingEntity['ConferenceStatus'];
  /** Provisioned Core `MJ: Meetings.ID` when `LocationMode === 'MJMeet'`. */
  CoreMeetingID?: string | null;
  /** Resolved `MJ: Communication Providers.Name` used to persist `MJ: Calendar Event Links`. */
  CommunicationProviderName?: string | null;
}

/**
 * Adapter seam for live provider re-verification and two-phase calendar event dispatch.
 * Allows deterministic unit/integration tests and live MSGraph / Google / LocalJson execution.
 */
export interface ICalendarDispatchAdapter {
  VerifyLiveFreeBusy(params: {
    HostUserIDs: readonly string[];
    StartAt: Date;
    EndAt: Date;
    ExcludeExternalEventID?: string | null;
    ExcludeICalUID?: string | null;
    Provider?: IMetadataProvider;
  }): Promise<{ Free: boolean; Reason?: string }>;

  CreateHostOnlyEvent(req: CalendarDispatchEventRequest): Promise<CalendarDispatchResult>;

  PatchEventAttendees(params: {
    Account: MJCalendarAvailabilityAccountEntity | null;
    ExternalEventID: string;
    Attendees: Array<{ Email: string; Name?: string }>;
    CommunicationProviderName?: string | null;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
  }): Promise<void>;

  UpdateOrCancelEvent(params: {
    Account: MJCalendarAvailabilityAccountEntity | null;
    ExternalEventID: string;
    Operation: 'Reschedule' | 'Cancel';
    NewStartAt?: Date;
    NewEndAt?: Date;
    TimeZone?: string;
    Reason?: string;
    CommunicationProviderName?: string | null;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
  }): Promise<void>;
}

/** Default deterministic local/provider-safe adapter that never leaks secrets and supports async conference fallback. */
export class DefaultCalendarDispatchAdapter implements ICalendarDispatchAdapter {
  public async VerifyLiveFreeBusy(): Promise<{ Free: boolean; Reason?: string }> {
    if (process.env.NODE_ENV === 'production') {
      return {
        Free: false,
        Reason: 'Calendar dispatch adapter is not configured in production.',
      };
    }
    return { Free: true };
  }

  public async CreateHostOnlyEvent(req: CalendarDispatchEventRequest): Promise<CalendarDispatchResult> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Calendar dispatch adapter is not configured in production.');
    }
    const extId = `mj-evt-${req.OperationKey.slice(0, 24)}`;
    const icalUid = `${extId}@memberjunction.org`;
    const isMJMeet = req.LocationMode === 'MJMeet';
    const needsConference =
      req.LocationMode === 'AutoConference' ||
      req.LocationMode === 'Teams' ||
      req.LocationMode === 'GoogleMeet' ||
      isMJMeet;

    if (isMJMeet && req.Provider) {
      const mjMeet = await ProvisionMJMeetRoomForBooking({
        BookingID: req.BookingID ?? null,
        OrganizerUserID: req.OrganizerUserID ?? null,
        Origin: req.Origin,
        Title: req.Title,
        StartsAt: req.StartAt,
        EndsAt: req.EndAt,
        TimeZone: req.TimeZone,
        Provider: req.Provider,
        ContextUser: req.ContextUser,
      });
      if (mjMeet.Success) {
        return {
          ExternalEventID: extId,
          ExternalEventCreated: false,
          ICalUID: icalUid,
          ConferenceURL: mjMeet.JoinUrl,
          ConferenceStatus: 'Provisioned',
          CoreMeetingID: mjMeet.CoreMeetingID,
        };
      }
    }

    // Opus 5.6 C1: Never fabricate unprovisioned Teams/Meet URLs; mark PendingRetry until a real conferencing provider provisions the link.
    return {
      ExternalEventID: extId,
      ExternalEventCreated: false,
      ICalUID: icalUid,
      ConferenceURL: null,
      ConferenceStatus: needsConference ? 'PendingRetry' : 'NotApplicable',
      CoreMeetingID: null,
    };
  }

  public async PatchEventAttendees(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Calendar dispatch adapter is not configured in production.');
    }
  }

  public async UpdateOrCancelEvent(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Calendar dispatch adapter is not configured in production.');
    }
  }
}


export interface ISchedulingNotificationSender {
  SendBookingOtp(input: {
    BookingID: string;
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    OtpCode: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }>;

  SendApprovalRequest?(input: {
    BookingID: string;
    HostUserIDs: readonly string[];
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    StartAtIso: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }>;
}

/**
 * Default notification sender: fails closed in production if no real email transport is configured,
 * while allowing non-production dev/test harnesses to operate cleanly.
 */
export class DefaultSchedulingNotificationSender implements ISchedulingNotificationSender {
  public async SendBookingOtp(_input: {
    BookingID: string;
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    OtpCode: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }> {
    if (process.env.NODE_ENV === 'production') {
      return {
        Sent: false,
        ErrorMessage: 'Email notification transport is not configured for OTP delivery.',
      };
    }
    return { Sent: true };
  }

  public async SendApprovalRequest(_input: {
    BookingID: string;
    HostUserIDs: readonly string[];
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    StartAtIso: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }> {
    if (process.env.NODE_ENV === 'production') {
      return {
        Sent: false,
        ErrorMessage: 'Email notification transport is not configured for host approval notifications.',
      };
    }
    return { Sent: true };
  }
}

export interface CreatePublicHoldInput {
  EventTypeID: string;
  StartAtIso: string;
  DurationMinutes: number;
  InviteeName: string;
  InviteeEmail: string;
  InviteeTimeZone: string;
  AdditionalGuests?: string[];
  IntakeAnswers?: Record<string, string>;
  TurnstileVerified: boolean;
  RecentRequestsFromIp: number;
  OperationKey?: string;
}

export interface CreatePublicHoldOutput {
  Success: boolean;
  ErrorCode?: 'NOT_FOUND' | 'SLOT_CONFLICT' | 'DAILY_CAP_REACHED' | 'CONSENT_REQUIRED' | 'INVALID_INPUT';
  ErrorMessage?: string;
  BookingID?: string;
  HoldExpiresAtIso?: string;
  Risk?: RiskAssessmentResult;
  /** Returned only for test/dev harnesses when OTP delivery is intercepted; production emails this code. */
  DevOtpCode?: string;
}

export interface ConfirmBookingOutput {
  Success: boolean;
  ErrorCode?: 'NOT_FOUND' | 'HOLD_EXPIRED' | 'VERIFICATION_REQUIRED' | 'SLOT_CONFLICT' | 'PROVIDER_FAILED';
  ErrorMessage?: string;
  BookingID?: string;
  Status?: MJSchedulingBookingEntity['Status'];
  Revision?: number;
  ExternalEventID?: string | null;
  ICalUID?: string | null;
  ConferenceURL?: string | null;
  ConferenceStatus?: MJSchedulingBookingEntity['ConferenceStatus'];
  CoreMeetingID?: string | null;
  CalendarEventLinkID?: string | null;
  RescheduleToken?: string;
  CancelToken?: string;
  NeutralIcs?: string;
  AssignedHostUserIDs?: string[];
}

export interface DispatchDirectBookingInput {
  Title: string;
  StartAtIso: string;
  DurationMinutes: number;
  InviteeName: string;
  InviteeEmail: string;
  InviteeTimeZone?: string;
  AnchorTimeZone?: string;
  AdditionalHostUserIDs?: string[];
  WriteAvailabilityAccountID?: string | null;
  LocationMode?: MJSchedulingEventTypeEntity['LocationMode'];
  Origin: MJSchedulingBookingEntity['Origin'];
  OperationKey?: string;
}

/**
 * Shared Concurrency-Safe Booking Transaction Engine.
 *
 * Enforces all Opus 5.6 converged safety guarantees:
 * 1. Transaction-scoped sorted locks (`sp_getapplock` / `pg_advisory_xact_lock`) on an independent provider.
 * 2. `BypassCache: true` overlap and `HostLocalDate` daily cap checks inside the lock.
 * 3. Hold-First → Risk-Based Verification → Live Re-Verify → Create Host-Only Event (NO attendees!) →
 *    Commit DB → Patch Attendees (or Neutral ICS email for Low-Risk instant bookings).
 * 4. Conferencing outages never fail booking capture (`ConferenceStatus = 'PendingRetry'`).
 * 5. Reschedule explicitly excludes the booking's own ID/ExternalEventID/ICalUID and increments Revision.
 */
export class BookingTransactionService {
  private static defaultAdapter: ICalendarDispatchAdapter | null = null;
  private static defaultNotifier: ISchedulingNotificationSender | null = null;

  /** Registers the process-wide calendar dispatch adapter at server startup (composition root, Opus 5.6 H10). */
  public static SetDefaultAdapter(adapter: ICalendarDispatchAdapter | null): void {
    BookingTransactionService.defaultAdapter = adapter;
  }

  /** Registers the process-wide scheduling notification sender at server startup (composition root, Opus 5.6 H10). */
  public static SetDefaultNotifier(notifier: ISchedulingNotificationSender | null): void {
    BookingTransactionService.defaultNotifier = notifier;
  }

  /** Returns the registered process-wide calendar dispatch adapter (null if using fallback). */
  public static GetDefaultAdapter(): ICalendarDispatchAdapter | null {
    return BookingTransactionService.defaultAdapter;
  }

  /** Returns the registered process-wide notification sender (null if using fallback). */
  public static GetDefaultNotifier(): ISchedulingNotificationSender | null {
    return BookingTransactionService.defaultNotifier;
  }

  private readonly provider: IMetadataProvider;
  private readonly adapter: ICalendarDispatchAdapter;
  private readonly notifier: ISchedulingNotificationSender;

  constructor(
    provider?: IMetadataProvider,
    adapter?: ICalendarDispatchAdapter,
    notifier?: ISchedulingNotificationSender,
  ) {
    this.provider = provider ?? Metadata.Provider;
    this.adapter = adapter ?? BookingTransactionService.defaultAdapter ?? new DefaultCalendarDispatchAdapter();
    this.notifier = notifier ?? BookingTransactionService.defaultNotifier ?? new DefaultSchedulingNotificationSender();
  }

  /**
   * Resolves the server write principal AFTER caller identity, ownership, and consent checks have
   * already succeeded. Raw UI-role callers deliberately lack direct GraphQL write access to
   * scheduling tables so they cannot forge another host's ConsentStatus or bypass DB locks.
   */
  private async resolveAuthorizedWritePrincipal(
    provider: IMetadataProvider,
    callerUser: UserInfo,
  ): Promise<UserInfo> {
    try {
      const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
      if (sys) {
        return sys;
      }
    } catch {
      // Fallback to callerUser in unit tests where WellKnownUserSource has no seeded system user
    }
    return callerUser;
  }

  /** Step 1 of Public Booking: acquires sorted host locks, validates slot + daily cap, creates 5m hold + risk decision. */
  public async CreatePublicHold(
    input: CreatePublicHoldInput,
    contextUser: UserInfo,
  ): Promise<CreatePublicHoldOutput> {
    const startMs = Date.parse(input.StartAtIso);
    if (!Number.isFinite(startMs) || !input.InviteeName.trim() || !input.InviteeEmail.includes('@')) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', ErrorMessage: 'Valid start time, name, and email are required.' };
    }

    const serverPrincipal = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const eventType = await this.provider.GetEntityObject<MJSchedulingEventTypeEntity>(
      'MJ: Scheduling Event Types',
      serverPrincipal,
    );
    if (!(await eventType.Load(input.EventTypeID)) || eventType.Status !== 'Published') {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Published booking event type not found.' };
    }

    const allowedDurations = this.parseAllowedDurations(eventType);
    if (!allowedDurations.includes(input.DurationMinutes)) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', ErrorMessage: `Duration ${input.DurationMinutes}m is not enabled for this event type.` };
    }

    const guests = (input.AdditionalGuests ?? []).filter((g) => g.trim().includes('@'));
    if (guests.length > 0 && (!eventType.AllowGuests || guests.length > eventType.MaxAdditionalGuests)) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', ErrorMessage: 'Additional guests exceed event type policy.' };
    }

    const endMs = startMs + input.DurationMinutes * MS_PER_MINUTE;
    const risk = AssessBookingRisk({
      VerificationPolicy: eventType.VerificationPolicy,
      InviteeEmail: input.InviteeEmail,
      AdditionalGuestCount: guests.length,
      RecentRequestsFromIp: input.RecentRequestsFromIp,
      TurnstileVerified: input.TurnstileVerified,
    });

    const poolMembers = await this.loadPoolMembers(eventType.HostPoolID, serverPrincipal);
    const pool = await this.loadPool(eventType.HostPoolID, serverPrincipal);
    if (!pool || poolMembers.length === 0) {
      return { Success: false, ErrorCode: 'CONSENT_REQUIRED', ErrorMessage: 'No active host pool found.' };
    }

    const consentedMembers = poolMembers.filter(
      (m) => m.ConsentStatus === 'Accepted' && m.ConsentedPolicyRevision === pool.PolicyRevision,
    );
    if (consentedMembers.length === 0 || (eventType.HostMode === 'Collective' && consentedMembers.length !== poolMembers.length)) {
      return { Success: false, ErrorCode: 'CONSENT_REQUIRED', ErrorMessage: 'One or more required hosts have not consented to the current policy revision.' };
    }

    const lockHostIDs = consentedMembers.map((m) => m.UserID);

    return RunWithSortedSchedulingLocks(
      {
        HostUserIDs: lockHostIDs,
        EventTypeID: eventType.ID,
        ContextUser: contextUser,
        Provider: this.provider,
      },
      async (txProvider) => {
        const txPrincipal = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
        const projSvc = new AvailabilityProjectionService(txProvider);
        const slotCheck = await projSvc.ComputePublicEventSlotsFromProjection({
          EventType: eventType,
          RangeStart: new Date(startMs - Math.max(1, eventType.BufferBeforeMinutes) * MS_PER_MINUTE),
          RangeEnd: new Date(endMs + Math.max(1, eventType.BufferAfterMinutes) * MS_PER_MINUTE),
          DurationMinutes: input.DurationMinutes,
          ContextUser: txPrincipal,
        });

        const matchingSlot = slotCheck.Slots.find((s) => s.StartMs === startMs && s.EndMs === endMs);
        if (!matchingSlot) {
          return {
            Success: false,
            ErrorCode: 'SLOT_CONFLICT' as const,
            ErrorMessage: 'The selected time slot is no longer available.',
          };
        }

        const assignedHostIDs =
          eventType.HostMode === 'Collective'
            ? consentedMembers.map((m) => m.UserID)
            : [matchingSlot.RecommendedHostUserID ?? matchingSlot.EligibleHostUserIDs[0]!];

        const primaryHostID = assignedHostIDs[0]!;
        const primaryMember = consentedMembers.find((m) => UUIDsEqual(m.UserID, primaryHostID)) ?? consentedMembers[0]!;

        // Re-check authoritative overlap + HostLocalDate cap directly inside the lock with BypassCache: true
        const anchorTz = await this.resolveHostTimeZone(primaryMember, eventType, txProvider, contextUser);
        const anchor = BuildDstAnchor(startMs, endMs, anchorTz);
        const protectedStart = new Date(startMs - eventType.BufferBeforeMinutes * MS_PER_MINUTE);
        const protectedEnd = new Date(endMs + eventType.BufferAfterMinutes * MS_PER_MINUTE);

        const conflict = await this.hasActiveBookingConflict(
          txProvider,
          assignedHostIDs,
          protectedStart,
          protectedEnd,
          undefined,
          txPrincipal,
        );
        if (conflict) {
          return {
            Success: false,
            ErrorCode: 'SLOT_CONFLICT' as const,
            ErrorMessage: 'Concurrent reservation conflict detected under host lock.',
          };
        }

        const capExceeded = await this.isDailyCapExceeded(
          txProvider,
          eventType.ID,
          anchor.HostLocalDate,
          eventType.MaxBookingsPerDay,
          undefined,
          txPrincipal,
        );
        if (capExceeded) {
          return {
            Success: false,
            ErrorCode: 'DAILY_CAP_REACHED' as const,
            ErrorMessage: 'Daily booking limit reached for this event type.',
          };
        }

        // Opus 5.6 N1: Cap pending RequestOnly holds per email & per host to block anonymous calendar exhaustion
        if (risk.RequiresApproval) {
          const rvPending = RunView.FromMetadataProvider(txProvider);
          const nowIso = EscapeSQLString(new Date().toISOString());
          const normEmail = EscapeSQLString(input.InviteeEmail.trim().toLowerCase().slice(0, 255));
          const hostFilter = assignedHostIDs
            .map((id) => `OrganizerUserID='${EscapeSQLString(id)}' OR AssignedHostUserIDsJSON LIKE '%${EscapeSQLString(id)}%'`)
            .join(' OR ');
          const [emailPendingRes, hostPendingRes] = await rvPending.RunViews([
            {
              EntityName: 'MJ: Scheduling Bookings',
              ExtraFilter: `Status='PendingVerification' AND InviteeEmail='${normEmail}' AND (HoldExpiresAt IS NULL OR HoldExpiresAt > '${nowIso}')`,
              Fields: ['ID'],
              ResultType: 'simple',
              IgnoreMaxRows: true,
              BypassCache: true,
            },
            {
              EntityName: 'MJ: Scheduling Bookings',
              ExtraFilter: `Status='PendingVerification' AND (${hostFilter}) AND (HoldExpiresAt IS NULL OR HoldExpiresAt > '${nowIso}')`,
              Fields: ['ID'],
              ResultType: 'simple',
              IgnoreMaxRows: true,
              BypassCache: true,
            },
          ], txPrincipal);
          const emailCount = emailPendingRes?.Success ? emailPendingRes.Results.length : MAX_PENDING_APPROVALS_PER_EMAIL;
          const hostCount = hostPendingRes?.Success ? hostPendingRes.Results.length : MAX_PENDING_APPROVALS_PER_HOST;
          if (emailCount >= MAX_PENDING_APPROVALS_PER_EMAIL || hostCount >= MAX_PENDING_APPROVALS_PER_HOST) {
            return {
              Success: false,
              ErrorCode: 'DAILY_CAP_REACHED' as const,
              ErrorMessage: 'Too many pending booking requests are currently open. Please wait for existing requests to resolve.',
            };
          }
        }

        const opKey = input.OperationKey?.trim() || `hold-${randomUUID()}`;
        // Opus 5.6 N1: RequestOnly holds ALWAYS start at 5 minutes until the invitee proves email ownership via OTP!
        const holdExpires = new Date(Date.now() + DEFAULT_HOLD_TTL_MINUTES * MS_PER_MINUTE);
        const booking = await txProvider.GetEntityObject<MJSchedulingBookingEntity>(
          'MJ: Scheduling Bookings',
          txPrincipal,
        );
        booking.EventTypeID = eventType.ID;
        booking.HostPoolID = eventType.HostPoolID;
        booking.OrganizerUserID = primaryHostID;
        booking.AssignedHostUserIDsJSON = JSON.stringify(assignedHostIDs);
        booking.WriteAvailabilityAccountID = primaryMember.WriteAvailabilityAccountID ?? null;
        booking.Title = `${eventType.Name} — ${input.InviteeName.trim()}`;
        booking.StartAt = new Date(startMs);
        booking.EndAt = new Date(endMs);
        booking.ProtectedStartAt = protectedStart;
        booking.ProtectedEndAt = protectedEnd;
        booking.AnchorTimeZone = anchor.AnchorTimeZone;
        booking.LocalStart = anchor.LocalStart;
        booking.BookingOffsetMinutes = anchor.BookingOffsetMinutes;
        booking.HostLocalDate = anchor.HostLocalDate;
        booking.InviteeName = input.InviteeName.trim();
        booking.InviteeEmail = input.InviteeEmail.trim().toLowerCase().slice(0, 255);
        booking.InviteeTimeZone = input.InviteeTimeZone || 'UTC';
        booking.AdditionalGuestsJSON = guests.length > 0 ? JSON.stringify(guests) : null;
        booking.IntakeAnswersJSON = input.IntakeAnswers ? JSON.stringify(input.IntakeAnswers) : null;
        booking.DurationMinutes = input.DurationMinutes;
        booking.Origin = 'PublicBooking';
        booking.OperationKey = opKey;
        booking.Status = risk.RequiresApproval || risk.RequiresOtp ? 'PendingVerification' : 'Held';
        booking.RiskLevel = risk.RiskLevel;
        booking.VerificationStatus = risk.RequiresApproval || risk.RequiresOtp ? 'Pending' : 'NotRequired';
        booking.HoldExpiresAt = holdExpires;
        booking.ConferenceStatus = 'NotApplicable';
        booking.Revision = 1;

        const saved = await booking.Save();
        if (!saved) {
          throw new Error(`Failed creating booking hold: ${booking.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        let devOtpCode: string | undefined;
        // Opus 5.6 N1: Require email OTP verification for BOTH OTP-gated AND RequestOnly holds before extending to 48h!
        const requiresEmailOtp = risk.RequiresOtp || risk.RequiresApproval;
        if (requiresEmailOtp) {
          const otp = GenerateBookingOtpCode(booking.ID);
          booking.VerificationCodeHash = otp.Hash;
          const otpSaved = await booking.Save();
          if (!otpSaved) {
            throw new Error(`Failed persisting OTP hash: ${booking.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
          devOtpCode = otp.Code;
        }

        if (requiresEmailOtp && devOtpCode) {
          const delivery = await this.notifier.SendBookingOtp({
            BookingID: booking.ID,
            InviteeEmail: booking.InviteeEmail,
            InviteeName: booking.InviteeName,
            EventName: eventType.Name,
            OtpCode: devOtpCode,
            ExpiresAtIso: holdExpires.toISOString(),
          });
          if (!delivery.Sent) {
            booking.Status = 'Cancelled';
            booking.VerificationCodeHash = null;
            booking.CancellationReason = 'OTP delivery failed';
            await booking.Save();
            return {
              Success: false,
              ErrorCode: 'INVALID_INPUT' as const,
              ErrorMessage: 'Unable to deliver verification code. Please try again later.',
            };
          }
        }
        return {
          Success: true,
          BookingID: booking.ID,
          HoldExpiresAtIso: holdExpires.toISOString(),
          Risk: risk,
          DevOtpCode: process.env.NODE_ENV === 'production' ? undefined : devOtpCode,
        };
      },
    );
  }

  /** Step 2 (Elevated/High Risk & RequestOnly): verifies 6-digit OTP under sorted host locks with persisted 5-attempt lockout (Opus 5.6 H1/N1). */
  public async VerifyHoldOtp(
    bookingID: string,
    code: string,
    contextUser: UserInfo,
  ): Promise<{ Success: boolean; ApprovalRequired?: boolean; HoldExpiresAtIso?: string; ErrorMessage?: string }> {
    const serverPrincipal = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const initial = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
      'MJ: Scheduling Bookings',
      serverPrincipal,
    );
    if (!(await initial.Load(bookingID))) {
      return { Success: false, ErrorMessage: 'Reservation hold not found.' };
    }
    const hostIDs = this.parseAssignedHosts(initial);
    return RunWithSortedSchedulingLocks(
      {
        HostUserIDs: hostIDs,
        EventTypeID: initial.EventTypeID,
        ContextUser: serverPrincipal,
        Provider: this.provider,
      },
      async (txProvider) => {
        const txPrincipal = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
        const booking = await txProvider.GetEntityObject<MJSchedulingBookingEntity>(
          'MJ: Scheduling Bookings',
          txPrincipal,
        );
        if (!(await booking.Load(bookingID))) {
          return { Success: false, ErrorMessage: 'Reservation hold not found.' };
        }
        if (booking.Status !== 'PendingVerification' || !booking.VerificationCodeHash) {
          return { Success: false, ErrorMessage: 'Reservation hold is not awaiting OTP verification.' };
        }
        if (booking.HoldExpiresAt && booking.HoldExpiresAt.getTime() <= Date.now()) {
          return { Success: false, ErrorMessage: 'Reservation hold has expired.' };
        }
        if (!VerifyBookingOtpCode(booking.ID, code, booking.VerificationCodeHash)) {
          const next = IncrementOtpHashAttempts(booking.VerificationCodeHash);
          booking.VerificationCodeHash = next.LockedOut ? null : next.NextHash;
          if (next.LockedOut) {
            booking.Status = 'Cancelled';
            booking.CancellationReason = 'OTP verification attempts exceeded';
          }
          await booking.Save();
          return {
            Success: false,
            ErrorMessage: next.LockedOut
              ? 'Too many invalid verification attempts; reservation hold cancelled.'
              : 'Invalid verification code.',
          };
        }
        const eventType = booking.EventTypeID
          ? await this.loadEventType(booking.EventTypeID, txPrincipal)
          : null;
        const requiresHostApproval = eventType?.VerificationPolicy === 'RequestOnly';

        booking.VerificationStatus = 'Verified';
        booking.VerificationCodeHash = null;
        if (requiresHostApproval) {
          // Opus 5.6 N1: Only AFTER email ownership is verified, extend the RequestOnly hold to 48h and notify the host!
          const extendedExpires = new Date(Date.now() + APPROVAL_HOLD_TTL_MINUTES * MS_PER_MINUTE);
          booking.Status = 'PendingVerification';
          booking.HoldExpiresAt = extendedExpires;
          const saved = await booking.Save();
          if (!saved) {
            return { Success: false, ErrorMessage: booking.LatestResult?.CompleteMessage ?? 'Failed saving verified approval request.' };
          }
          if (this.notifier.SendApprovalRequest) {
            const delivery = await this.notifier.SendApprovalRequest({
              BookingID: booking.ID,
              HostUserIDs: hostIDs,
              InviteeEmail: booking.InviteeEmail,
              InviteeName: booking.InviteeName,
              EventName: eventType?.Name ?? booking.Title,
              StartAtIso: booking.StartAt.toISOString(),
              ExpiresAtIso: extendedExpires.toISOString(),
            });
            if (!delivery.Sent) {
              // Opus 5.6 H10: Do not silently strand guest when host cannot be notified!
              booking.Status = 'Cancelled';
              booking.CancellationReason = 'Host approval notification delivery failed';
              await booking.Save();
              return {
                Success: false,
                ErrorMessage: delivery.ErrorMessage ?? 'Unable to notify the host for approval. Please try again later.',
              };
            }
          }
          return { Success: true, ApprovalRequired: true, HoldExpiresAtIso: extendedExpires.toISOString() };
        }

        booking.Status = 'Held';
        const saved = await booking.Save();
        if (!saved) {
          return { Success: false, ErrorMessage: booking.LatestResult?.CompleteMessage ?? 'Failed saving verification.' };
        }
        return { Success: true, ApprovalRequired: false };
      },
    );
  }

  /**
   * Step 3 of Public Booking: confirms an active hold using safe two-phase ordering:
   * Live provider free/busy check → create host-only event (NO attendees!) → commit DB →
   * patch attendees (if verified) OR return neutral ICS for low-risk email confirmation.
   */
  public async ConfirmPublicHold(
    bookingID: string,
    contextUser: UserInfo,
    manageBaseUrl?: string,
  ): Promise<ConfirmBookingOutput> {
    const readUser = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const initial = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
      'MJ: Scheduling Bookings',
      readUser,
    );
    if (!(await initial.Load(bookingID))) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Booking hold not found.' };
    }

    const hostIDs = this.parseAssignedHosts(initial);
    const eventType = initial.EventTypeID
      ? await this.loadEventType(initial.EventTypeID, readUser)
      : null;

    // Opus 5.6 H2 & C2: strict status transition guard — ONLY Held can confirm!
    if (initial.Status === 'PendingVerification' && !initial.VerificationCodeHash && initial.VerificationStatus === 'Pending') {
      return {
        Success: false,
        ErrorCode: 'VERIFICATION_REQUIRED',
        ErrorMessage: 'This booking request requires host approval before confirmation.',
      };
    }
    if (initial.Status === 'PendingVerification' && initial.VerificationStatus !== 'Verified') {
      return {
        Success: false,
        ErrorCode: 'VERIFICATION_REQUIRED',
        ErrorMessage: 'Email verification code must be verified before confirming this booking.',
      };
    }
    if (initial.Status !== 'Held') {
      return {
        Success: false,
        ErrorCode: 'VERIFICATION_REQUIRED',
        ErrorMessage: 'Booking hold is no longer active and cannot be confirmed.',
      };
    }
    if (initial.HoldExpiresAt && initial.HoldExpiresAt.getTime() <= Date.now()) {
      return {
        Success: false,
        ErrorCode: 'HOLD_EXPIRED',
        ErrorMessage: 'Reservation hold expired. Please select a time slot again.',
      };
    }

    const writeAccount = initial.WriteAvailabilityAccountID
      ? await this.loadAvailabilityAccount(initial.WriteAvailabilityAccountID, readUser)
      : null;

    // Opus 5.6 H8 + Astra H7: Track external side effects outside the transaction so thrown Save() or Commit() failures always compensate!
    let pendingDispatch: CalendarDispatchResult | null = null;
    let committed:
      | { Ok: true; Booking: MJSchedulingBookingEntity; Dispatch: CalendarDispatchResult }
      | { Ok: false; ErrorCode: 'NOT_FOUND' | 'VERIFICATION_REQUIRED' | 'HOLD_EXPIRED' | 'SLOT_CONFLICT'; ErrorMessage: string };
    try {
      committed = await RunWithSortedSchedulingLocks(
        {
          HostUserIDs: hostIDs,
          EventTypeID: initial.EventTypeID,
          ContextUser: readUser,
          Provider: this.provider,
        },
        async (txProvider) => {
          const txWriteUser = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
          const bk = await txProvider.GetEntityObject<MJSchedulingBookingEntity>(
            'MJ: Scheduling Bookings',
            txWriteUser,
          );
          if (!(await bk.Load(bookingID))) {
            return { Ok: false as const, ErrorCode: 'NOT_FOUND' as const, ErrorMessage: 'Booking hold not found.' };
          }
          // Re-verify strict Held status and expiry INSIDE the exclusive lock (Opus 5.6 H2)
          if (bk.Status !== 'Held') {
            return { Ok: false as const, ErrorCode: 'VERIFICATION_REQUIRED' as const, ErrorMessage: 'Booking hold has already been processed.' };
          }
          if (bk.HoldExpiresAt && bk.HoldExpiresAt.getTime() <= Date.now()) {
            return { Ok: false as const, ErrorCode: 'HOLD_EXPIRED' as const, ErrorMessage: 'Reservation hold expired.' };
          }

          const conflict = await this.hasActiveBookingConflict(
            txProvider,
            hostIDs,
            bk.ProtectedStartAt,
            bk.ProtectedEndAt,
            bk.ID,
            txWriteUser,
          );
          if (conflict) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'Slot conflict detected under lock.' };
          }

          const live = await this.adapter.VerifyLiveFreeBusy({
            HostUserIDs: hostIDs,
            StartAt: bk.StartAt,
            EndAt: bk.EndAt,
            Provider: txProvider,
          });
          if (!live.Free) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'Selected time is no longer available.' };
          }

          // Phase 2A: Create HOST-ONLY event (zero external attendees!) inside verified exclusive window
          const dispatchResult = await this.adapter.CreateHostOnlyEvent({
            Account: writeAccount,
            Title: bk.Title,
            StartAt: bk.StartAt,
            EndAt: bk.EndAt,
            TimeZone: bk.AnchorTimeZone,
            LocationMode: eventType?.LocationMode ?? 'AutoConference',
            LocationDetails: eventType?.LocationDetails ?? null,
            OperationKey: bk.OperationKey,
            Attendees: [], // Host-only event: ZERO external attendees until DB commits!
            BookingID: bk.ID,
            OrganizerUserID: bk.OrganizerUserID,
            Origin: bk.Origin,
            Provider: txProvider,
            ContextUser: txWriteUser,
          });
          pendingDispatch = dispatchResult;

          bk.Status = 'Confirmed';
          bk.HoldExpiresAt = null;
          bk.VerificationCodeHash = null;
          bk.ExternalEventID = dispatchResult.ExternalEventID;
          bk.ICalUID = dispatchResult.ICalUID;
          bk.ConferenceURL = dispatchResult.ConferenceURL;
          bk.ConferenceStatus = dispatchResult.ConferenceStatus;
          bk.Revision = bk.Revision + 1;

          const saved = await bk.Save();
          if (!saved) {
            throw new Error('Failed committing booking confirmation.');
          }

          return { Ok: true as const, Booking: bk, Dispatch: dispatchResult };
        },
      );
    } catch (txErr) {
      if (pendingDispatch) {
        await this.compensateFailedBookingCommit(
          pendingDispatch,
          writeAccount,
          initial.OrganizerUserID,
          readUser,
          this.provider,
          bookingID,
        );
      }
      throw txErr;
    }

    if ('ErrorMessage' in committed) {
      return { Success: false, ErrorCode: committed.ErrorCode, ErrorMessage: committed.ErrorMessage };
    }

    const bk = committed.Booking;
    const attendees = this.collectBookingAttendees(bk);

    // Phase 2B (non-fatal post-commit): patch verified attendees without throwing 500 on confirmed booking (Opus 5.6 H8)
    const shouldPatchAttendees = bk.VerificationStatus === 'Verified' && bk.RiskLevel !== 'Low';
    if (
      shouldPatchAttendees &&
      bk.ExternalEventID &&
      committed.Dispatch?.ExternalEventCreated !== false &&
      !IsSyntheticPendingCalendarEventID(bk.ExternalEventID) &&
      writeAccount
    ) {
      try {
        await this.adapter.PatchEventAttendees({
          Account: writeAccount,
          ExternalEventID: bk.ExternalEventID,
          Attendees: attendees.map((a) => ({ Email: a.Email, Name: a.Name ?? undefined })),
          CommunicationProviderName: committed.Dispatch?.CommunicationProviderName ?? null,
          ContextUser: readUser,
          Provider: this.provider,
        });
      } catch {
        // DB booking is already durably committed; attendee sync retries asynchronously without returning 500
      }
    }

    const bridge = await this.finalizeCommittedBooking({
      Booking: bk,
      Dispatch: committed.Dispatch,
      Account: writeAccount,
      AssignedHostUserIDs: hostIDs,
      LocationMode: eventType?.LocationMode ?? 'AutoConference',
      Attendees: attendees,
      ContextUser: readUser,
      CallerHint: contextUser,
    });

    const rescheduleToken = SignSchedulingCapabilityToken({
      Purpose: 'manage',
      BookingID: bk.ID,
      Revision: bk.Revision,
    });
    const cancelToken = SignSchedulingCapabilityToken({
      Purpose: 'manage',
      BookingID: bk.ID,
      Revision: bk.Revision,
    });
    const base = trimTrailingSlashes(manageBaseUrl ?? '/book');
    const neutralIcs = BuildNeutralBookingIcs({
      ICalUID: bk.ICalUID || `${bk.ID}@memberjunction.org`,
      StartAtIso: bk.StartAt.toISOString(),
      EndAtIso: bk.EndAt.toISOString(),
      EventTypeName: eventType?.Name ?? bk.Title,
      HostDisplayName: 'MemberJunction Host',
      LocationOrConferenceUrl: bk.ConferenceURL || eventType?.LocationDetails || 'Video link to follow',
      ManageUrl: `${base}/manage/${encodeURIComponent(rescheduleToken)}`,
    });

    return {
      Success: true,
      BookingID: bk.ID,
      Status: bk.Status,
      Revision: bk.Revision,
      ExternalEventID: bk.ExternalEventID,
      ICalUID: bk.ICalUID,
      ConferenceURL: bk.ConferenceURL,
      ConferenceStatus: bk.ConferenceStatus,
      CoreMeetingID: bridge.CoreMeetingID,
      CalendarEventLinkID: bridge.CalendarEventLinkID,
      RescheduleToken: rescheduleToken,
      CancelToken: cancelToken,
      NeutralIcs: neutralIcs,
      AssignedHostUserIDs: hostIDs,
    };
  }

  /**
   * Host-only atomic approval for verified RequestOnly booking requests (Opus 5.6 C2/N2).
   * Executes load, status/expiry/start-time validation, live free/busy check, host-only calendar dispatch,
   * and transition directly to Confirmed inside a SINGLE sorted-host lock transaction so concurrent approvals
   * or an approval racing a cancellation can NEVER double-dispatch or revive a cancelled booking!
   */
  public async ApprovePendingBooking(
    bookingID: string,
    contextUser: UserInfo,
    manageBaseUrl?: string,
  ): Promise<ConfirmBookingOutput> {
    const readUser = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const initial = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
      'MJ: Scheduling Bookings',
      readUser,
    );
    if (!(await initial.Load(bookingID))) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Booking request not found.' };
    }
    const hostIDs = this.parseAssignedHosts(initial);
    const isHost =
      UUIDsEqual(initial.OrganizerUserID, contextUser.ID) ||
      new UUIDSet(hostIDs).Has(contextUser.ID) ||
      contextUser.Type === 'Owner' ||
      contextUser.Type === 'System';
    if (!isHost) {
      return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Only an assigned host may approve this booking request.' };
    }
    const eventType = initial.EventTypeID
      ? await this.loadEventType(initial.EventTypeID, readUser)
      : null;
    const writeAccount = initial.WriteAvailabilityAccountID
      ? await this.loadAvailabilityAccount(initial.WriteAvailabilityAccountID, readUser)
      : null;

    let pendingDispatch: CalendarDispatchResult | null = null;
    let committed:
      | { Ok: true; Booking: MJSchedulingBookingEntity; Dispatch: CalendarDispatchResult }
      | { Ok: false; ErrorCode: 'NOT_FOUND' | 'VERIFICATION_REQUIRED' | 'HOLD_EXPIRED' | 'SLOT_CONFLICT'; ErrorMessage: string };
    try {
      committed = await RunWithSortedSchedulingLocks(
        {
          HostUserIDs: hostIDs,
          EventTypeID: initial.EventTypeID,
          ContextUser: readUser,
          Provider: this.provider,
        },
        async (txProvider) => {
          const txWriteUser = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
          const bk = await txProvider.GetEntityObject<MJSchedulingBookingEntity>(
            'MJ: Scheduling Bookings',
            txWriteUser,
          );
          if (!(await bk.Load(bookingID))) {
            return { Ok: false as const, ErrorCode: 'NOT_FOUND' as const, ErrorMessage: 'Booking request not found.' };
          }
          // Atomic inside-lock guards (Opus 5.6 N2): must be OTP-verified PendingVerification, unexpired, and in the future!
          if (bk.Status !== 'PendingVerification' || bk.VerificationCodeHash !== null || bk.VerificationStatus !== 'Verified') {
            return { Ok: false as const, ErrorCode: 'VERIFICATION_REQUIRED' as const, ErrorMessage: 'Booking is not awaiting host approval.' };
          }
          if (bk.HoldExpiresAt && bk.HoldExpiresAt.getTime() <= Date.now()) {
            return { Ok: false as const, ErrorCode: 'HOLD_EXPIRED' as const, ErrorMessage: 'Approval hold has expired.' };
          }
          if (bk.StartAt.getTime() <= Date.now()) {
            return { Ok: false as const, ErrorCode: 'HOLD_EXPIRED' as const, ErrorMessage: 'Requested meeting start time has already passed.' };
          }

          const conflict = await this.hasActiveBookingConflict(
            txProvider,
            hostIDs,
            bk.ProtectedStartAt,
            bk.ProtectedEndAt,
            bk.ID,
            txWriteUser,
          );
          if (conflict) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'Slot conflict detected under lock.' };
          }

          const live = await this.adapter.VerifyLiveFreeBusy({
            HostUserIDs: hostIDs,
            StartAt: bk.StartAt,
            EndAt: bk.EndAt,
            Provider: txProvider,
          });
          if (!live.Free) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: live.Reason ?? 'Selected time is no longer available.' };
          }

          const dispatchResult = await this.adapter.CreateHostOnlyEvent({
            Account: writeAccount,
            Title: bk.Title,
            StartAt: bk.StartAt,
            EndAt: bk.EndAt,
            TimeZone: bk.AnchorTimeZone,
            LocationMode: eventType?.LocationMode ?? 'AutoConference',
            LocationDetails: eventType?.LocationDetails ?? null,
            OperationKey: bk.OperationKey,
            Attendees: [],
            BookingID: bk.ID,
            OrganizerUserID: bk.OrganizerUserID,
            Origin: bk.Origin,
            Provider: txProvider,
            ContextUser: txWriteUser,
          });
          pendingDispatch = dispatchResult;

          bk.Status = 'Confirmed';
          bk.HoldExpiresAt = null;
          bk.ExternalEventID = dispatchResult.ExternalEventID;
          bk.ICalUID = dispatchResult.ICalUID;
          bk.ConferenceURL = dispatchResult.ConferenceURL;
          bk.ConferenceStatus = dispatchResult.ConferenceStatus;
          bk.Revision = bk.Revision + 1;

          const saved = await bk.Save();
          if (!saved) {
            throw new Error('Failed committing approved booking.');
          }
          return { Ok: true as const, Booking: bk, Dispatch: dispatchResult };
        },
      );
    } catch (txErr) {
      if (pendingDispatch) {
        await this.compensateFailedBookingCommit(
          pendingDispatch,
          writeAccount,
          initial.OrganizerUserID,
          readUser,
          this.provider,
          bookingID,
        );
      }
      throw txErr;
    }

    if ('ErrorMessage' in committed) {
      return { Success: false, ErrorCode: committed.ErrorCode, ErrorMessage: committed.ErrorMessage };
    }

    const bk = committed.Booking;
    const attendees = this.collectBookingAttendees(bk);
    if (
      bk.ExternalEventID &&
      committed.Dispatch?.ExternalEventCreated !== false &&
      !IsSyntheticPendingCalendarEventID(bk.ExternalEventID) &&
      writeAccount
    ) {
      try {
        await this.adapter.PatchEventAttendees({
          Account: writeAccount,
          ExternalEventID: bk.ExternalEventID,
          Attendees: attendees.map((a) => ({ Email: a.Email, Name: a.Name ?? undefined })),
          CommunicationProviderName: committed.Dispatch?.CommunicationProviderName ?? null,
          ContextUser: readUser,
          Provider: this.provider,
        });
      } catch {
        // Non-fatal post-commit attendee sync
      }
    }

    const bridge = await this.finalizeCommittedBooking({
      Booking: bk,
      Dispatch: committed.Dispatch,
      Account: writeAccount,
      AssignedHostUserIDs: hostIDs,
      LocationMode: eventType?.LocationMode ?? 'AutoConference',
      Attendees: attendees,
      ContextUser: readUser,
      CallerHint: contextUser,
    });

    const manageToken = SignSchedulingCapabilityToken({
      Purpose: 'manage',
      BookingID: bk.ID,
      Revision: bk.Revision,
    });
    const base = trimTrailingSlashes(manageBaseUrl ?? '/book');
    const neutralIcs = BuildNeutralBookingIcs({
      ICalUID: bk.ICalUID || `${bk.ID}@memberjunction.org`,
      StartAtIso: bk.StartAt.toISOString(),
      EndAtIso: bk.EndAt.toISOString(),
      EventTypeName: eventType?.Name ?? bk.Title,
      HostDisplayName: 'MemberJunction Host',
      LocationOrConferenceUrl: bk.ConferenceURL || eventType?.LocationDetails || 'Video link to follow',
      ManageUrl: `${base}/manage/${encodeURIComponent(manageToken)}`,
    });

    return {
      Success: true,
      BookingID: bk.ID,
      Status: bk.Status,
      Revision: bk.Revision,
      ExternalEventID: bk.ExternalEventID,
      ICalUID: bk.ICalUID,
      ConferenceURL: bk.ConferenceURL,
      ConferenceStatus: bk.ConferenceStatus,
      CoreMeetingID: bridge.CoreMeetingID,
      CalendarEventLinkID: bridge.CalendarEventLinkID,
      RescheduleToken: manageToken,
      CancelToken: manageToken,
      NeutralIcs: neutralIcs,
      AssignedHostUserIDs: hostIDs,
    };
  }
  public async DispatchDirectBooking(
    input: DispatchDirectBookingInput,
    contextUser: UserInfo,
  ): Promise<ConfirmBookingOutput> {
    const startMs = Date.parse(input.StartAtIso);
    if (!Number.isFinite(startMs) || input.DurationMinutes < 5 || input.DurationMinutes > 480) {
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: 'Invalid start time or duration.' };
    }
    const endMs = startMs + input.DurationMinutes * MS_PER_MINUTE;
    const hostIDs = Array.from(new Set([contextUser.ID, ...(input.AdditionalHostUserIDs ?? [])]));

    // Enforce consent for every additional internal host
    const projSvc = new AvailabilityProjectionService(this.provider);
    for (const hostID of hostIDs) {
      if (!UUIDsEqual(hostID, contextUser.ID)) {
        const consented = await projSvc.HasActiveColleagueAvailabilityConsent(hostID, contextUser);
        if (!consented) {
          return {
            Success: false,
            ErrorCode: 'VERIFICATION_REQUIRED',
            ErrorMessage: `CONSENT_REQUIRED: Host '${hostID}' has not consented to be scheduled.`,
          };
        }
      }
    }

    const serverPrincipal = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const writeAccount = await this.resolveDefaultWriteAccount(
      contextUser.ID,
      input.WriteAvailabilityAccountID ?? null,
      serverPrincipal,
    );
    const opKey = input.OperationKey?.trim() || `direct-${randomUUID()}`;
    const anchorTz = input.AnchorTimeZone || 'America/Chicago';
    const anchor = BuildDstAnchor(startMs, endMs, anchorTz);

    // M5/R2-M6: Check idempotent replay BEFORE live free/busy verification so retries never conflict with their own committed event.
    if (input.OperationKey?.trim()) {
      const replayed = await this.tryResolveDirectBookingReplay(opKey, contextUser.ID, serverPrincipal);
      if (replayed) {
        return replayed;
      }
    }

    // Live provider verify before locking/creating
    const live = await this.adapter.VerifyLiveFreeBusy({
      HostUserIDs: hostIDs,
      StartAt: new Date(startMs),
      EndAt: new Date(endMs),
      Provider: this.provider,
    });
    if (!live.Free) {
      // R2-M6: Re-check OperationKey before reporting conflict in case a concurrent retry just committed this same operation.
      if (input.OperationKey?.trim()) {
        const racedReplay = await this.tryResolveDirectBookingReplay(opKey, contextUser.ID, serverPrincipal);
        if (racedReplay) {
          return racedReplay;
        }
      }
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: live.Reason ?? 'Slot unavailable on live provider.' };
    }

    let pendingDispatch: CalendarDispatchResult | null = null;
    let txResult:
      | { Ok: true; Booking: MJSchedulingBookingEntity; Dispatch: CalendarDispatchResult | null; Replayed: boolean }
      | { Ok: false; ErrorMessage: string };
    try {
      txResult = await RunWithSortedSchedulingLocks(
        {
          HostUserIDs: hostIDs,
          ContextUser: contextUser,
          Provider: this.provider,
        },
        async (txProvider) => {
          // Idempotency replay check by OperationKey
          const txPrincipal = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
          const rv = RunView.FromMetadataProvider(txProvider);
          const existingOp = await rv.RunView<MJSchedulingBookingEntity>(
            {
              EntityName: 'MJ: Scheduling Bookings',
              ExtraFilter: `OperationKey='${EscapeSQLString(opKey)}' AND OrganizerUserID='${EscapeSQLString(contextUser.ID)}'`,
              MaxRows: 1,
              ResultType: 'entity_object',
              BypassCache: true,
            },
            txPrincipal,
          );
          if (existingOp.Success && existingOp.Results.length > 0) {
            return { Ok: true as const, Booking: existingOp.Results[0]!, Dispatch: null, Replayed: true };
          }

          const conflict = await this.hasActiveBookingConflict(
            txProvider,
            hostIDs,
            new Date(startMs),
            new Date(endMs),
            undefined,
            txPrincipal,
          );
          if (conflict) {
            return { Ok: false as const, ErrorMessage: 'Slot conflict detected under sorted host lock.' };
          }

          let dispatchResult: CalendarDispatchResult;
          try {
            dispatchResult = await this.adapter.CreateHostOnlyEvent({
              Account: writeAccount,
              Title: input.Title.slice(0, 255),
              StartAt: new Date(startMs),
              EndAt: new Date(endMs),
              TimeZone: anchorTz,
              LocationMode: input.LocationMode ?? 'AutoConference',
              LocationDetails: null,
              OperationKey: opKey,
              Attendees: [], // Host-only event: ZERO external attendees until DB commits!
              OrganizerUserID: contextUser.ID,
              Origin: input.Origin,
              Provider: txProvider,
              ContextUser: txPrincipal,
            });
          } catch {
            // Async conferencing fallback: Teams/Meet outages never block booking capture
            dispatchResult = {
              ExternalEventID: `mj-pending-${opKey.slice(0, 12)}`,
              ExternalEventCreated: false,
              ICalUID: `${opKey}@memberjunction.org`,
              ConferenceURL: null,
              ConferenceStatus: 'PendingRetry',
              CoreMeetingID: null,
            };
          }
          pendingDispatch = dispatchResult;

          const writeUser = await this.resolveAuthorizedWritePrincipal(txProvider, contextUser);
          const booking = await txProvider.GetEntityObject<MJSchedulingBookingEntity>(
            'MJ: Scheduling Bookings',
            writeUser,
          );
          booking.OrganizerUserID = contextUser.ID;
          booking.AssignedHostUserIDsJSON = JSON.stringify(hostIDs);
          booking.WriteAvailabilityAccountID = writeAccount?.ID ?? null;
          booking.Title = input.Title.slice(0, 255);
          booking.StartAt = new Date(startMs);
          booking.EndAt = new Date(endMs);
          booking.ProtectedStartAt = new Date(startMs);
          booking.ProtectedEndAt = new Date(endMs);
          booking.AnchorTimeZone = anchor.AnchorTimeZone;
          booking.LocalStart = anchor.LocalStart;
          booking.BookingOffsetMinutes = anchor.BookingOffsetMinutes;
          booking.HostLocalDate = anchor.HostLocalDate;
          booking.InviteeName = input.InviteeName;
          booking.InviteeEmail = input.InviteeEmail.trim().toLowerCase().slice(0, 255);
          booking.InviteeTimeZone = input.InviteeTimeZone || anchor.AnchorTimeZone;
          booking.DurationMinutes = input.DurationMinutes;
          booking.Origin = input.Origin;
          booking.OperationKey = opKey;
          booking.Status = 'Confirmed';
          booking.RiskLevel = 'Low';
          booking.VerificationStatus = 'Verified';
          booking.ExternalEventID = dispatchResult.ExternalEventID;
          booking.ICalUID = dispatchResult.ICalUID;
          booking.ConferenceURL = dispatchResult.ConferenceURL;
          booking.ConferenceStatus = dispatchResult.ConferenceStatus;
          booking.Revision = 1;

          const saved = await booking.Save();
          if (!saved) {
            throw new Error(`Failed saving booking: ${booking.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
          return { Ok: true as const, Booking: booking, Dispatch: dispatchResult, Replayed: false };
        },
      );
    } catch (txErr) {
      if (pendingDispatch) {
        await this.compensateFailedBookingCommit(
          pendingDispatch,
          writeAccount,
          contextUser.ID,
          serverPrincipal,
          this.provider,
          null,
        );
      }
      throw txErr;
    }

    if ('ErrorMessage' in txResult) {
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: txResult.ErrorMessage };
    }

    const bk = txResult.Booking;
    const attendees = this.collectBookingAttendees(bk);

    // R3-H5: Link freshly allocated MJMeet room provenance BEFORE attendee patching so a concurrent
    // reschedule can immediately discover and synchronize the room.
    if (!txResult.Replayed && txResult.Dispatch?.CoreMeetingID) {
      await LinkCoreMeetingToBookingSource(
        txResult.Dispatch.CoreMeetingID,
        bk.ID,
        bk.OrganizerUserID,
        serverPrincipal,
        this.provider,
      );
    }

    if (
      !txResult.Replayed &&
      bk.ExternalEventID &&
      txResult.Dispatch?.ExternalEventCreated !== false &&
      !IsSyntheticPendingCalendarEventID(bk.ExternalEventID) &&
      attendees.length > 0
    ) {
      try {
        await this.adapter.PatchEventAttendees({
          Account: writeAccount,
          ExternalEventID: bk.ExternalEventID,
          Attendees: attendees.map((a) => ({ Email: a.Email, Name: a.Name ?? undefined })),
          CommunicationProviderName: txResult.Dispatch?.CommunicationProviderName ?? null,
          ContextUser: serverPrincipal,
          Provider: this.provider,
        });
      } catch {
        // Non-fatal post-commit: DB booking is durably committed; attendee patch retries asynchronously (Opus 5.6 H8)
      }
    }

    const bridge = txResult.Replayed
      ? {
          CoreMeetingID: await FindVerifiedLinkedCoreMeetingID({
            BookingID: bk.ID,
            OrganizerUserID: bk.OrganizerUserID,
            ExpectedConferenceURL: bk.ConferenceURL ?? null,
            ContextUser: serverPrincipal,
            Provider: this.provider,
          }),
          CalendarEventLinkID: await FindActiveBookingCalendarEventLinkID(
            bk.ID,
            serverPrincipal,
            this.provider,
            bk.ExternalEventID,
          ),
        }
      : await this.finalizeCommittedBooking({
          Booking: bk,
          Dispatch: txResult.Dispatch,
          Account: writeAccount,
          AssignedHostUserIDs: hostIDs,
          LocationMode: input.LocationMode ?? 'AutoConference',
          Attendees: attendees,
          ContextUser: serverPrincipal,
          CallerHint: contextUser,
          NeedsCoreMeetingSourceLink: false,
        });

    return {
      Success: true,
      BookingID: bk.ID,
      Status: bk.Status,
      Revision: bk.Revision,
      ExternalEventID: bk.ExternalEventID,
      ICalUID: bk.ICalUID,
      ConferenceURL: bk.ConferenceURL,
      ConferenceStatus: bk.ConferenceStatus,
      CoreMeetingID: bridge.CoreMeetingID,
      CalendarEventLinkID: bridge.CalendarEventLinkID,
      AssignedHostUserIDs: hostIDs,
    };
  }

  /**
   * Reschedules or cancels a booking (authenticated organizer/host OR opaque HMAC-signed public token).
   * Reschedule explicitly excludes the booking's own ID/ExternalEventID/ICalUID from conflict checks
   * and increments `Revision` so all previous signed capability links immediately expire.
   */
  public async RescheduleOrCancelBooking(options: {
    BookingID?: string;
    SignedToken?: string;
    Operation: 'Reschedule' | 'Cancel';
    NewStartAtIso?: string;
    NewDurationMinutes?: number;
    Reason?: string;
    ContextUser: UserInfo;
  }): Promise<ConfirmBookingOutput> {
    let targetBookingID = options.BookingID ?? '';
    let tokenExpectedRevision: number | undefined;

    if (options.SignedToken) {
      const verified = VerifySchedulingCapabilityToken(options.SignedToken, {
        ExpectedPurpose: options.Operation === 'Reschedule' ? 'reschedule' : 'cancel',
      });
      if ('Reason' in verified) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: verified.Reason };
      }
      targetBookingID = verified.Claims.BookingID;
      tokenExpectedRevision = verified.Claims.Revision;
    }

    if (!targetBookingID) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'BookingID or SignedToken is required.' };
    }

    const writeUser = await this.resolveAuthorizedWritePrincipal(this.provider, options.ContextUser);
    const existing = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
      'MJ: Scheduling Bookings',
      writeUser,
    );
    if (!(await existing.Load(targetBookingID))) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Booking not found.' };
    }

    // Authorization check when invoked without a signed public token
    const hostIDs = this.parseAssignedHosts(existing);
    if (!options.SignedToken) {
      const isAuthorized =
        UUIDsEqual(existing.OrganizerUserID, options.ContextUser.ID) ||
        hostIDs.some((id) => UUIDsEqual(id, options.ContextUser.ID)) ||
        options.ContextUser.Type === 'Owner' ||
        options.ContextUser.Type === 'System';
      if (!isAuthorized) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Caller is not authorized to modify this booking.' };
      }
    } else if (tokenExpectedRevision !== undefined && existing.Revision !== tokenExpectedRevision) {
      return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Signed link was invalidated by a newer booking revision.' };
    }

    const writeAccount = existing.WriteAvailabilityAccountID
      ? await this.loadAvailabilityAccount(existing.WriteAvailabilityAccountID, writeUser)
      : null;

    const policyEventType = existing.EventTypeID
      ? await this.loadEventType(existing.EventTypeID, writeUser)
      : null;
    if (policyEventType && options.SignedToken) {
      if (options.Operation === 'Cancel' && !policyEventType.AllowCancel) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Cancellation is disabled for this event type.' };
      }
      if (options.Operation === 'Reschedule' && !policyEventType.AllowReschedule) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Rescheduling is disabled for this event type.' };
      }
      const minChangeMs = Math.max(0, policyEventType.ChangeNoticeMinutes) * MS_PER_MINUTE;
      if (minChangeMs > 0 && existing.StartAt.getTime() - Date.now() < minChangeMs) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Change notice window for this booking has passed.' };
      }
    }

    if (options.Operation === 'Cancel') {
      const result = await RunWithSortedSchedulingLocks(
        { HostUserIDs: hostIDs, EventTypeID: existing.EventTypeID, ContextUser: options.ContextUser, Provider: this.provider },
        async (txProvider) => {
          const bk = await txProvider.GetEntityObject<MJSchedulingBookingEntity>('MJ: Scheduling Bookings', await this.resolveAuthorizedWritePrincipal(txProvider, options.ContextUser));
          if (!(await bk.Load(targetBookingID))) {
            return null;
          }
          if (tokenExpectedRevision !== undefined && bk.Revision !== tokenExpectedRevision) {
            return null;
          }
          if (bk.Status === 'Cancelled') {
            return null;
          }
          bk.Status = 'Cancelled';
          bk.CancellationReason = options.Reason ? options.Reason.slice(0, 500) : null;
          bk.Revision = bk.Revision + 1;
          const saved = await bk.Save();
          if (!saved) {
            throw new Error(`Failed cancelling booking: ${bk.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
          return bk;
        },
      );
      if (!result) {
        return { Success: false, ErrorCode: 'VERIFICATION_REQUIRED', ErrorMessage: 'Booking could not be cancelled (revision mismatch or missing).' };
      }
      const cancelledLinkID = await runSerializedForBooking(result.ID, async () => {
        let calendarCancelSynced = true;
        if (result.ExternalEventID && !IsSyntheticPendingCalendarEventID(result.ExternalEventID)) {
          try {
            await this.adapter.UpdateOrCancelEvent({
              Account: writeAccount,
              ExternalEventID: result.ExternalEventID,
              Operation: 'Cancel',
              Reason: options.Reason,
              ContextUser: writeUser,
              Provider: this.provider,
            });
          } catch (providerErr) {
            calendarCancelSynced = false;
            LogError(`Post-commit calendar cancel sync failed for booking ${result.ID}: ${providerErr instanceof Error ? providerErr.message : String(providerErr)}`);
            await this.markBookingPendingRetry(result, 'post-commit calendar cancel sync failure');
          }
        }
        const syncedLinkID =
          calendarCancelSynced && !IsSyntheticPendingCalendarEventID(result.ExternalEventID)
            ? await SyncBookingCalendarEventLinkOnChange({
                BookingID: result.ID,
                ExternalEventID: result.ExternalEventID ?? null,
                Operation: 'Cancel',
                ContextUser: writeUser,
                Provider: this.provider,
              })
            : null;
        await SyncLinkedCoreMeetingOnBookingChange({
          BookingID: result.ID,
          OrganizerUserID: result.OrganizerUserID,
          ExpectedConferenceURL: result.ConferenceURL ?? null,
          Operation: 'Cancel',
          ContextUser: writeUser,
          Provider: this.provider,
        });
        const hookPrincipal = await ResolveActiveProviderOrganizerUser(
          result.OrganizerUserID,
          options.ContextUser,
          writeUser,
          this.provider,
        );
        if (hookPrincipal) {
          try {
            const snapshot = await this.loadOrganizerScopedBookingSnapshot(result.ID, hookPrincipal, writeUser);
            const organizerView = snapshot?.Booking ?? null;
            // R3-H2, R3-H4 & R5-H3: Fail closed if organizer cannot load booking OR snapshot no longer matches committed Cancel revision;
            // derive Reason strictly from the organizer-scoped snapshot so FLS-denied CancellationReason never leaks into hooks.
            if (
              snapshot &&
              organizerView &&
              organizerView.Status === 'Cancelled' &&
              organizerView.Revision === result.Revision
            ) {
              const scopedReason = this.readOptionalFieldForOrganizer(
                organizerView,
                snapshot.RedactFieldForOrganizer,
                'CancellationReason',
                () => organizerView.CancellationReason ?? null,
              );
              const scopedICalUID = this.readOptionalFieldForOrganizer(
                organizerView,
                snapshot.RedactFieldForOrganizer,
                'ICalUID',
                () => organizerView.ICalUID ?? null,
              );
              const scopedExternalEventID = this.readOptionalFieldForOrganizer(
                organizerView,
                snapshot.RedactFieldForOrganizer,
                'ExternalEventID',
                () => organizerView.ExternalEventID ?? null,
              );
              await DispatchSchedulingBookingCancelled(
                {
                  BookingID: organizerView.ID,
                  ICalUID: scopedICalUID,
                  ExternalEventID: scopedExternalEventID,
                  CalendarEventLinkID: syncedLinkID,
                  OrganizerUserID: organizerView.OrganizerUserID,
                  Revision: organizerView.Revision,
                  Reason: scopedReason,
                },
                hookPrincipal,
                this.provider,
              );
            } else {
              LogError(
                `Skipping OnBookingCancelled hooks for booking '${result.ID}': organizer snapshot unavailable or revision mismatch.`,
              );
            }
          } catch (hookErr) {
            LogError(
              `Post-commit OnBookingCancelled dispatch skipped for booking '${result.ID}': ${hookErr instanceof Error ? hookErr.message : String(hookErr)}`,
            );
          }
        } else {
          LogError(
            `Skipping OnBookingCancelled hooks for booking '${result.ID}': active organizer '${result.OrganizerUserID}' could not be resolved on provider.`,
          );
        }
        return syncedLinkID;
      });
      return {
        Success: true,
        BookingID: result.ID,
        Status: result.Status,
        Revision: result.Revision,
        ExternalEventID: result.ExternalEventID,
        CalendarEventLinkID: cancelledLinkID,
        AssignedHostUserIDs: hostIDs,
      };
    }

    // Reschedule path: exclude own booking ID + ExternalEventID + ICalUID cleanly!
    const newStartMs = options.NewStartAtIso ? Date.parse(options.NewStartAtIso) : NaN;
    if (!Number.isFinite(newStartMs) || newStartMs <= Date.now()) {
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: 'Reschedule time must be a valid future timestamp.' };
    }
    const durationMin = options.NewDurationMinutes ?? existing.DurationMinutes;
    if (durationMin < 5 || durationMin > 480) {
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: 'Requested duration is outside allowed bounds.' };
    }
    if (policyEventType) {
      const allowedDurations = this.parseAllowedDurations(policyEventType);
      if (!allowedDurations.includes(durationMin)) {
        return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: 'Requested duration is not permitted for this event type.' };
      }
    }
    const newEndMs = newStartMs + durationMin * MS_PER_MINUTE;

    const live = await this.adapter.VerifyLiveFreeBusy({
      HostUserIDs: hostIDs,
      StartAt: new Date(newStartMs),
      EndAt: new Date(newEndMs),
      ExcludeExternalEventID: existing.ExternalEventID,
      ExcludeICalUID: existing.ICalUID,
      Provider: this.provider,
    });
    if (!live.Free) {
      return { Success: false, ErrorCode: 'SLOT_CONFLICT', ErrorMessage: live.Reason ?? 'Requested reschedule slot conflicts on live calendar.' };
    }

    const eventType = existing.EventTypeID
      ? await this.loadEventType(existing.EventTypeID, writeUser)
      : null;
    const bufBeforeMs = (eventType?.BufferBeforeMinutes ?? 0) * MS_PER_MINUTE;
    const bufAfterMs = (eventType?.BufferAfterMinutes ?? 0) * MS_PER_MINUTE;
    const anchor = BuildDstAnchor(newStartMs, newEndMs, existing.AnchorTimeZone);

    const updated = await RunWithSortedSchedulingLocks(
      { HostUserIDs: hostIDs, EventTypeID: existing.EventTypeID, ContextUser: options.ContextUser, Provider: this.provider },
      async (txProvider) => {
        const bk = await txProvider.GetEntityObject<MJSchedulingBookingEntity>('MJ: Scheduling Bookings', await this.resolveAuthorizedWritePrincipal(txProvider, options.ContextUser));
        if (!(await bk.Load(targetBookingID))) {
          return { Ok: false as const, ErrorCode: 'NOT_FOUND' as const, ErrorMessage: 'Booking not found.' };
        }
        if (tokenExpectedRevision !== undefined && bk.Revision !== tokenExpectedRevision) {
          return { Ok: false as const, ErrorCode: 'VERIFICATION_REQUIRED' as const, ErrorMessage: 'Signed link superseded by newer revision.' };
        }
        if (bk.Status !== 'Confirmed') {
          return { Ok: false as const, ErrorCode: 'VERIFICATION_REQUIRED' as const, ErrorMessage: 'Only confirmed bookings may be rescheduled.' };
        }
        // Opus 5.6 H1/H6: Validate working hours, busy projections, buffers, caps, horizon, host consent & assigned hosts inside lock!
        if (eventType) {
          const projSvc = new AvailabilityProjectionService(txProvider);
          const slotCheck = await projSvc.ComputePublicEventSlotsFromProjection({
            EventType: eventType,
            RangeStart: new Date(newStartMs - Math.max(1, eventType.BufferBeforeMinutes) * MS_PER_MINUTE),
            RangeEnd: new Date(newEndMs + Math.max(1, eventType.BufferAfterMinutes) * MS_PER_MINUTE),
            DurationMinutes: durationMin,
            ExcludeBookingID: bk.ID,
            ContextUser: await this.resolveAuthorizedWritePrincipal(txProvider, options.ContextUser),
          });
          const validSlot = slotCheck.Slots.find((s) => s.StartMs === newStartMs && s.EndMs === newEndMs);
          if (!validSlot) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'Requested reschedule time is outside host availability or policy rules.' };
          }
          const eligibleHosts = new UUIDSet(validSlot.EligibleHostUserIDs);
          if (!hostIDs.every((id) => eligibleHosts.Has(id))) {
            return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'One or more assigned hosts are unavailable at the requested reschedule time.' };
          }
        }
        const conflict = await this.hasActiveBookingConflict(
          txProvider,
          hostIDs,
          new Date(newStartMs - bufBeforeMs),
          new Date(newEndMs + bufAfterMs),
          bk.ID, // Exclude self so 10:00-10:30 -> 10:15-10:45 succeeds!
          await this.resolveAuthorizedWritePrincipal(txProvider, options.ContextUser),
        );
        if (conflict) {
          return { Ok: false as const, ErrorCode: 'SLOT_CONFLICT' as const, ErrorMessage: 'Requested reschedule window conflicts with another booking.' };
        }

        bk.StartAt = new Date(newStartMs);
        bk.EndAt = new Date(newEndMs);
        bk.ProtectedStartAt = new Date(newStartMs - bufBeforeMs);
        bk.ProtectedEndAt = new Date(newEndMs + bufAfterMs);
        bk.DurationMinutes = durationMin;
        bk.LocalStart = anchor.LocalStart;
        bk.BookingOffsetMinutes = anchor.BookingOffsetMinutes;
        bk.HostLocalDate = anchor.HostLocalDate;
        bk.Status = 'Confirmed';
        bk.Revision = bk.Revision + 1;

        const saved = await bk.Save();
        if (!saved) {
          throw new Error(`Failed saving rescheduled booking: ${bk.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return { Ok: true as const, Booking: bk };
      },
    );

    if (!updated.Ok) {
      return { Success: false, ErrorCode: updated.ErrorCode, ErrorMessage: updated.ErrorMessage };
    }

    const rescheduledLinkID = await runSerializedForBooking(updated.Booking.ID, async () => {
      // R2-H2, R3-H1 & R5-H2: Re-verify revision inside the process-wide per-booking serial queue before mutating
      // the external calendar. Fail closed on SupersededConfirmed, Cancelled, OR Unavailable (marking PendingRetry
      // when revision state cannot be confirmed) so blind out-of-order external calendar writes never run.
      const revState = await this.checkBookingRevisionState(
        updated.Booking.ID,
        updated.Booking.Revision,
        writeUser,
      );
      if (revState.State === 'SupersededConfirmed' || revState.State === 'Cancelled') {
        return null;
      }
      if (revState.State === 'Unavailable') {
        LogError(
          `Post-commit calendar reschedule deferred for booking '${updated.Booking.ID}' (revision check unavailable): ${revState.ErrorMessage}`,
        );
        await this.markBookingPendingRetry(updated.Booking, 'pre-write revision check unavailable');
        return null;
      }

      let calendarRescheduleSynced = true;
      if (updated.Booking.ExternalEventID && !IsSyntheticPendingCalendarEventID(updated.Booking.ExternalEventID)) {
        try {
          await this.adapter.UpdateOrCancelEvent({
            Account: writeAccount,
            ExternalEventID: updated.Booking.ExternalEventID,
            Operation: 'Reschedule',
            NewStartAt: updated.Booking.StartAt,
            NewEndAt: updated.Booking.EndAt,
            TimeZone: updated.Booking.AnchorTimeZone,
            Reason: options.Reason,
            ContextUser: writeUser,
            Provider: this.provider,
          });
        } catch (providerErr) {
          calendarRescheduleSynced = false;
          LogError(`Post-commit calendar reschedule sync failed for booking ${updated.Booking.ID}: ${providerErr instanceof Error ? providerErr.message : String(providerErr)}`);
          await this.markBookingPendingRetry(updated.Booking, 'post-commit calendar reschedule sync failure');
        }
      }

      const postCalRev = await this.checkBookingRevisionState(
        updated.Booking.ID,
        updated.Booking.Revision,
        writeUser,
      );
      if (postCalRev.State === 'SupersededConfirmed' || postCalRev.State === 'Cancelled') {
        // R5-H2: Cross-replica race — another replica committed a newer revision while our external calendar write
        // was in flight, so our write may have overwritten the external calendar with older times. Immediately
        // reconcile the external calendar to the latest committed DB booking state (bounded single repair pass).
        if (calendarRescheduleSynced && updated.Booking.ExternalEventID && !IsSyntheticPendingCalendarEventID(updated.Booking.ExternalEventID)) {
          await this.reconcileExternalCalendarToLatestBooking(
            updated.Booking.ID,
            updated.Booking.Revision,
            writeAccount,
            writeUser,
          );
        }
        return null;
      }
      if (postCalRev.State === 'Unavailable') {
        LogError(
          `Post-commit reschedule finalization deferred for booking '${updated.Booking.ID}' (post-calendar revision unavailable): ${postCalRev.ErrorMessage}`,
        );
        // R6-M1 & R7-M1: Persist PendingRetry and verify Save() succeeded so reconciliation replays room/link/hook sync.
        await this.markBookingPendingRetry(updated.Booking, 'post-write revision check unavailable');
        return null;
      }

      const syncedLinkID =
        calendarRescheduleSynced && !IsSyntheticPendingCalendarEventID(updated.Booking.ExternalEventID)
          ? await SyncBookingCalendarEventLinkOnChange({
              BookingID: updated.Booking.ID,
              ExternalEventID: updated.Booking.ExternalEventID ?? null,
              Operation: 'Reschedule',
              ContextUser: writeUser,
              Provider: this.provider,
            })
          : null;
      await SyncLinkedCoreMeetingOnBookingChange({
        BookingID: updated.Booking.ID,
        OrganizerUserID: updated.Booking.OrganizerUserID,
        ExpectedConferenceURL: updated.Booking.ConferenceURL ?? null,
        Operation: 'Reschedule',
        NewStartAt: updated.Booking.StartAt,
        NewEndAt: updated.Booking.EndAt,
        ContextUser: writeUser,
        Provider: this.provider,
      });
      const reschedHookPrincipal = await ResolveActiveProviderOrganizerUser(
        updated.Booking.OrganizerUserID,
        options.ContextUser,
        writeUser,
        this.provider,
      );
      if (reschedHookPrincipal) {
        try {
          const snapshot = await this.loadOrganizerScopedBookingSnapshot(updated.Booking.ID, reschedHookPrincipal, writeUser);
          const organizerView = snapshot?.Booking ?? null;
          // R3-H2 & R3-H4: Validate loaded snapshot's Status & Revision IMMEDIATELY before dispatch so an interleaved
          // reschedule/cancel during organizer resolution never emits duplicate or misclassified revision hooks!
          const requiredReadable =
            snapshot !== null &&
            !snapshot.RedactFieldForOrganizer('StartAt') &&
            !snapshot.RedactFieldForOrganizer('EndAt') &&
            !snapshot.RedactFieldForOrganizer('AnchorTimeZone');
          if (
            snapshot &&
            organizerView &&
            requiredReadable &&
            organizerView.Status === 'Confirmed' &&
            organizerView.Revision === updated.Booking.Revision
          ) {
            await DispatchSchedulingBookingRescheduled(
              {
                BookingID: organizerView.ID,
                ICalUID: this.readOptionalFieldForOrganizer(
                  organizerView,
                  snapshot.RedactFieldForOrganizer,
                  'ICalUID',
                  () => organizerView.ICalUID ?? null,
                ),
                ExternalEventID: this.readOptionalFieldForOrganizer(
                  organizerView,
                  snapshot.RedactFieldForOrganizer,
                  'ExternalEventID',
                  () => organizerView.ExternalEventID ?? null,
                ),
                CalendarEventLinkID: syncedLinkID,
                OrganizerUserID: organizerView.OrganizerUserID,
                StartsAt: organizerView.StartAt,
                EndsAt: organizerView.EndAt,
                TimeZone: organizerView.AnchorTimeZone,
                Revision: organizerView.Revision,
                Reason: options.Reason ?? null,
              },
              reschedHookPrincipal,
              this.provider,
            );
          } else {
            LogError(
              `Skipping OnBookingRescheduled hooks for booking '${updated.Booking.ID}': organizer snapshot unavailable or superseded.`,
            );
          }
        } catch (hookErr) {
          LogError(
            `Post-commit OnBookingRescheduled dispatch skipped for booking '${updated.Booking.ID}': ${hookErr instanceof Error ? hookErr.message : String(hookErr)}`,
          );
        }
      } else {
        LogError(
          `Skipping OnBookingRescheduled hooks for booking '${updated.Booking.ID}': active organizer '${updated.Booking.OrganizerUserID}' could not be resolved on provider.`,
        );
      }
      return syncedLinkID;
    });

    return {
      Success: true,
      BookingID: updated.Booking.ID,
      Status: updated.Booking.Status,
      Revision: updated.Booking.Revision,
      ExternalEventID: updated.Booking.ExternalEventID,
      ICalUID: updated.Booking.ICalUID,
      ConferenceURL: updated.Booking.ConferenceURL,
      ConferenceStatus: updated.Booking.ConferenceStatus,
      CalendarEventLinkID: rescheduledLinkID,
      RescheduleToken: SignSchedulingCapabilityToken({
        Purpose: 'manage',
        BookingID: updated.Booking.ID,
        Revision: updated.Booking.Revision,
      }),
      CancelToken: SignSchedulingCapabilityToken({
        Purpose: 'manage',
        BookingID: updated.Booking.ID,
        Revision: updated.Booking.Revision,
      }),
      AssignedHostUserIDs: hostIDs,
    };
  }

  /** Records explicit per-host consent (`Accepted` / `Revoked`) against the HostPool's current `PolicyRevision`. */
  public async RespondHostPoolConsent(
    hostPoolID: string,
    decision: 'Accepted' | 'Revoked',
    contextUser: UserInfo,
  ): Promise<{ Success: boolean; ErrorMessage?: string; ConsentStatus?: 'Accepted' | 'Revoked'; ConsentedPolicyRevision?: number | null }> {
    const readUser = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const pool = await this.loadPool(hostPoolID, readUser);
    if (!pool) {
      return { Success: false, ErrorMessage: 'Scheduling host pool not found.' };
    }
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJSchedulingHostPoolMemberEntity>(
      {
        EntityName: 'MJ: Scheduling Host Pool Members',
        ExtraFilter: `HostPoolID='${EscapeSQLString(pool.ID)}' AND UserID='${EscapeSQLString(contextUser.ID)}' AND Status='Active'`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      readUser,
    );
    const member = res.Success ? res.Results[0] : undefined;
    if (!member) {
      return { Success: false, ErrorMessage: 'No active host pool membership found for acting user.' };
    }
    const writeUser = await this.resolveAuthorizedWritePrincipal(this.provider, contextUser);
    const writableMember = await this.provider.GetEntityObject<MJSchedulingHostPoolMemberEntity>(
      'MJ: Scheduling Host Pool Members',
      writeUser,
    );
    if (!(await writableMember.Load(member.ID))) {
      return { Success: false, ErrorMessage: 'Failed to reload host pool membership for consent update.' };
    }
    writableMember.ConsentStatus = decision;
    writableMember.ConsentedPolicyRevision = decision === 'Accepted' ? pool.PolicyRevision : null;
    writableMember.ConsentedAt = decision === 'Accepted' ? new Date() : null;
    const saved = await writableMember.Save();
    if (!saved) {
      return { Success: false, ErrorMessage: writableMember.LatestResult?.CompleteMessage ?? 'Failed updating consent.' };
    }
    return {
      Success: true,
      ConsentStatus: decision,
      ConsentedPolicyRevision: writableMember.ConsentedPolicyRevision,
    };
  }

  private collectBookingAttendees(booking: MJSchedulingBookingEntity): SchedulingBookingAttendee[] {
    const attendees: SchedulingBookingAttendee[] = [];
    // R4-M1: Guard post-commit field reads so FLS-restricted attendee columns never throw out of a committed booking.
    try {
      const email = booking.InviteeEmail;
      let name: string | undefined;
      try {
        name = booking.InviteeName ?? undefined;
      } catch {
        name = undefined;
      }
      if (typeof email === 'string' && email.trim().length > 0) {
        attendees.push({ Email: email, Name: name });
      }
    } catch {
      // InviteeEmail unreadable under actor FLS; skip safely
    }
    try {
      const extraRaw = booking.AdditionalGuestsJSON;
      if (extraRaw) {
        const parsed = JSON.parse(extraRaw) as unknown;
        if (Array.isArray(parsed)) {
          for (const g of parsed) {
            if (typeof g === 'string' && g.includes('@')) {
              attendees.push({ Email: g });
            }
          }
        }
      }
    } catch {
      // Ignore malformed guest JSON or FLS-restricted AdditionalGuestsJSON
    }
    return attendees;
  }

  /**
   * Persists `ConferenceStatus = 'PendingRetry'` on a committed booking and verifies `Save()` succeeded (R7-M1).
   * Restores the prior in-memory status and logs a structured error when persistence fails so callers never observe
   * a falsely mutated in-memory `PendingRetry` state when the DB retained the prior value.
   */
  private async markBookingPendingRetry(booking: MJSchedulingBookingEntity, reason: string): Promise<boolean> {
    const previousStatus = booking.ConferenceStatus;
    try {
      booking.ConferenceStatus = 'PendingRetry';
      const saved = await booking.Save();
      if (!saved) {
        booking.ConferenceStatus = previousStatus;
        LogError(
          `Failed persisting PendingRetry marker for booking '${booking.ID}' (${reason}): ${
            booking.LatestResult?.CompleteMessage ?? 'Save() returned false'
          }`,
        );
        return false;
      }
      return true;
    } catch (err) {
      booking.ConferenceStatus = previousStatus;
      LogError(
        `Failed persisting PendingRetry marker for booking '${booking.ID}' (${reason}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * Bounded single-pass external calendar repair invoked when a post-write DB revision check discovers that
   * another replica committed a newer revision (Reschedule or Cancel) while our external calendar update was in flight (R5-H2).
   */
  private async reconcileExternalCalendarToLatestBooking(
    bookingID: string,
    staleRevision: number,
    writeAccount: MJCalendarAvailabilityAccountEntity | null,
    writeUser: UserInfo,
  ): Promise<void> {
    try {
      const latest = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
        'MJ: Scheduling Bookings',
        writeUser,
      );
      if (!latest || typeof latest.Load !== 'function' || !(await latest.Load(bookingID))) {
        return;
      }
      if (!latest.ExternalEventID || IsSyntheticPendingCalendarEventID(latest.ExternalEventID)) {
        return;
      }
      if (latest.Status === 'Cancelled') {
        await this.adapter.UpdateOrCancelEvent({
          Account: writeAccount,
          ExternalEventID: latest.ExternalEventID,
          Operation: 'Cancel',
          ContextUser: writeUser,
          Provider: this.provider,
        });
      } else if (latest.Status === 'Confirmed' && latest.Revision > staleRevision) {
        await this.adapter.UpdateOrCancelEvent({
          Account: writeAccount,
          ExternalEventID: latest.ExternalEventID,
          Operation: 'Reschedule',
          NewStartAt: latest.StartAt,
          NewEndAt: latest.EndAt,
          TimeZone: latest.AnchorTimeZone,
          ContextUser: writeUser,
          Provider: this.provider,
        });
      }
    } catch (repairErr) {
      LogError(
        `Cross-replica calendar reconciliation failed for booking '${bookingID}': ${
          repairErr instanceof Error ? repairErr.message : String(repairErr)
        }`,
      );
    }
  }

  private async tryResolveDirectBookingReplay(
    opKey: string,
    organizerUserID: string,
    serverPrincipal: UserInfo,
  ): Promise<ConfirmBookingOutput | null> {
    const preRv = RunView.FromMetadataProvider(this.provider);
    const preExisting = await preRv.RunView<MJSchedulingBookingEntity>(
      {
        EntityName: 'MJ: Scheduling Bookings',
        ExtraFilter: `OperationKey='${EscapeSQLString(opKey)}' AND OrganizerUserID='${EscapeSQLString(organizerUserID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      serverPrincipal,
    );
    if (!preExisting.Success || preExisting.Results.length === 0) {
      return null;
    }
    const existingBk = preExisting.Results[0]!;
    const [existingLinkID, existingCoreMeetingID] = await Promise.all([
      FindActiveBookingCalendarEventLinkID(existingBk.ID, serverPrincipal, this.provider, existingBk.ExternalEventID),
      FindVerifiedLinkedCoreMeetingID({
        BookingID: existingBk.ID,
        OrganizerUserID: existingBk.OrganizerUserID,
        ExpectedConferenceURL: existingBk.ConferenceURL ?? null,
        ContextUser: serverPrincipal,
        Provider: this.provider,
      }),
    ]);
    return {
      Success: true,
      BookingID: existingBk.ID,
      Status: existingBk.Status,
      Revision: existingBk.Revision,
      ExternalEventID: existingBk.ExternalEventID,
      ICalUID: existingBk.ICalUID,
      ConferenceURL: existingBk.ConferenceURL,
      ConferenceStatus: existingBk.ConferenceStatus,
      CoreMeetingID: existingCoreMeetingID,
      CalendarEventLinkID: existingLinkID,
      AssignedHostUserIDs: this.parseAssignedHosts(existingBk),
    };
  }

  /**
   * Loads the authoritative booking snapshot for organizer hook dispatch:
   * - When `organizerPrincipal` has direct `CanRead` permission on `MJ: Scheduling Bookings`, loads directly
   *   as `organizerPrincipal` so entity RLS/FLS width is enforced natively (failing closed on `Load() === false` or throw).
   * - When `MJ: Scheduling Bookings` intentionally denies direct entity-level `CanRead` to standard `UI` roles
   *   (the shipped `.unified-scheduling-entities.json` server-mediated policy preventing direct table browsing),
   *   reloads the committed row via `serverPrincipal`, verifies strict host ownership (`OrganizerUserID === organizerPrincipal.ID`),
   *   and enforces per-field FLS for `organizerPrincipal` via `EntityInfo.IsFieldReadableByUser`.
   */
  private async loadOrganizerScopedBookingSnapshot(
    bookingID: string,
    organizerPrincipal: UserInfo,
    serverPrincipal: UserInfo,
  ): Promise<{ Booking: MJSchedulingBookingEntity; RedactFieldForOrganizer: (fieldName: string) => boolean } | null> {
    try {
      const bookingEntity = this.provider.EntityByName('MJ: Scheduling Bookings');
      let hasDirectEntityRead = true;
      if (bookingEntity && typeof bookingEntity.GetUserPermisions === 'function') {
        const perms = bookingEntity.GetUserPermisions(organizerPrincipal);
        if (!perms) {
          // Fail closed when permission evaluation fails (null) — reserve server-mediated read strictly for explicit CanRead===false.
          return null;
        }
        hasDirectEntityRead = perms.CanRead === true;
      }

      if (hasDirectEntityRead) {
        const scoped = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
          'MJ: Scheduling Bookings',
          organizerPrincipal,
        );
        if (!scoped || typeof scoped.Load !== 'function') {
          return null;
        }
        const loaded = await scoped.Load(bookingID);
        if (!loaded || !UUIDsEqual(scoped.OrganizerUserID, organizerPrincipal.ID)) {
          return null;
        }
        return { Booking: scoped, RedactFieldForOrganizer: () => false };
      }

      // Server-mediated host path: MJ: Scheduling Bookings intentionally withholds direct UI-role CanRead,
      // so reload under the authorized server principal, verify OrganizerUserID ownership, and project organizer FLS.
      const fresh = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
        'MJ: Scheduling Bookings',
        serverPrincipal,
      );
      if (!fresh || typeof fresh.Load !== 'function') {
        return null;
      }
      const loaded = await fresh.Load(bookingID);
      if (!loaded || !UUIDsEqual(fresh.OrganizerUserID, organizerPrincipal.ID)) {
        return null;
      }
      const redactField = (fieldName: string): boolean =>
        Boolean(
          bookingEntity?.FieldLevelSecurityApplies &&
            typeof bookingEntity.IsFieldReadableByUser === 'function' &&
            !bookingEntity.IsFieldReadableByUser(fieldName, organizerPrincipal),
        );
      if (redactField('ID') || redactField('OrganizerUserID') || redactField('Status') || redactField('Revision')) {
        return null;
      }
      return { Booking: fresh, RedactFieldForOrganizer: redactField };
    } catch (err) {
      LogError(
        `loadOrganizerScopedBookingSnapshot failed for booking '${bookingID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private readOptionalFieldForOrganizer<T>(
    _booking: MJSchedulingBookingEntity,
    redactField: (fieldName: string) => boolean,
    fieldName: string,
    getter: () => T | null,
  ): T | null {
    if (redactField(fieldName)) {
      return null;
    }
    try {
      return getter();
    } catch {
      return null;
    }
  }

  private collectBookingAttendeesForOrganizer(
    booking: MJSchedulingBookingEntity,
    redactField: (fieldName: string) => boolean,
  ): SchedulingBookingAttendee[] {
    const attendees: SchedulingBookingAttendee[] = [];
    if (!redactField('InviteeEmail')) {
      try {
        const email = booking.InviteeEmail;
        const name = this.readOptionalFieldForOrganizer(booking, redactField, 'InviteeName', () => booking.InviteeName ?? null);
        if (typeof email === 'string' && email.trim().length > 0) {
          attendees.push({ Email: email, Name: name ?? undefined });
        }
      } catch {
        // InviteeEmail unreadable under actor FLS; skip safely
      }
    }
    if (!redactField('AdditionalGuestsJSON')) {
      try {
        const extraRaw = booking.AdditionalGuestsJSON;
        if (extraRaw) {
          const parsed = JSON.parse(extraRaw) as unknown;
          if (Array.isArray(parsed)) {
            for (const g of parsed) {
              if (typeof g === 'string' && g.includes('@')) {
                attendees.push({ Email: g });
              }
            }
          }
        }
      } catch {
        // Ignore malformed guest JSON or FLS-restricted AdditionalGuestsJSON
      }
    }
    return attendees;
  }

  private async compensateFailedBookingCommit(
    dispatchResult: CalendarDispatchResult,
    writeAccount: MJCalendarAvailabilityAccountEntity | null,
    organizerUserID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    bookingID: string | null,
  ): Promise<void> {
    if (
      dispatchResult.ExternalEventID &&
      dispatchResult.ExternalEventCreated !== false &&
      !IsSyntheticPendingCalendarEventID(dispatchResult.ExternalEventID)
    ) {
      try {
        await this.adapter.UpdateOrCancelEvent({
          Account: writeAccount,
          ExternalEventID: dispatchResult.ExternalEventID,
          Operation: 'Cancel',
          Reason: 'Database commit rollback compensation',
          CommunicationProviderName: dispatchResult.CommunicationProviderName ?? null,
          ContextUser: contextUser,
          Provider: provider,
        });
      } catch (compErr) {
        LogError(
          `Booking rollback compensation failed cancelling external event '${dispatchResult.ExternalEventID}': ${
            compErr instanceof Error ? compErr.message : String(compErr)
          }`,
        );
      }
    }
    if (dispatchResult.CoreMeetingID) {
      await SyncLinkedCoreMeetingOnBookingChange({
        CoreMeetingID: dispatchResult.CoreMeetingID,
        BookingID: bookingID,
        OrganizerUserID: organizerUserID,
        AllowUnlinkedProvisionedRoom: !bookingID?.trim(),
        Operation: 'Cancel',
        ContextUser: contextUser,
        Provider: provider,
      });
    }
  }

  private async checkBookingRevisionState(
    bookingID: string,
    expectedRevision: number,
    contextUser: UserInfo,
  ): Promise<BookingRevisionState> {
    try {
      const rv = RunView.FromMetadataProvider(this.provider);
      const res = await rv.RunView<{ Status: string; Revision: number }>(
        {
          EntityName: 'MJ: Scheduling Bookings',
          ExtraFilter: `ID='${EscapeSQLString(bookingID)}'`,
          Fields: ['Status', 'Revision'],
          MaxRows: 1,
          ResultType: 'simple',
          BypassCache: true,
        },
        contextUser,
      );
      if (!res.Success) {
        return { State: 'Unavailable', ErrorMessage: res.ErrorMessage ?? 'Revision lookup failed.' };
      }
      if (res.Results.length === 0) {
        return { State: 'Unavailable', ErrorMessage: `Booking '${bookingID}' not found during revision verification.` };
      }
      const row = res.Results[0]!;
      if (row.Status === 'Cancelled') {
        return { State: 'Cancelled', CurrentRevision: row.Revision };
      }
      if (row.Status === 'Confirmed' && row.Revision === expectedRevision) {
        return { State: 'Current' };
      }
      if (row.Status === 'Confirmed' && row.Revision > expectedRevision) {
        return { State: 'SupersededConfirmed', CurrentRevision: row.Revision };
      }
      return {
        State: 'Unavailable',
        ErrorMessage: `Unexpected booking state '${row.Status}' at revision ${row.Revision} (expected Confirmed @ ${expectedRevision}).`,
      };
    } catch (err) {
      return { State: 'Unavailable', ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  private async finalizeCommittedBooking(params: {
    Booking: MJSchedulingBookingEntity;
    Dispatch: CalendarDispatchResult | null;
    Account: MJCalendarAvailabilityAccountEntity | null;
    AssignedHostUserIDs: readonly string[];
    LocationMode: MJSchedulingEventTypeEntity['LocationMode'] | null;
    Attendees: readonly SchedulingBookingAttendee[];
    ContextUser: UserInfo;
    CallerHint?: UserInfo;
    NeedsCoreMeetingSourceLink?: boolean;
  }): Promise<{ CoreMeetingID: string | null; CalendarEventLinkID: string | null }> {
    return runSerializedForBooking(params.Booking.ID, async () => {
      const coreMeetingID = params.Dispatch?.CoreMeetingID ?? null;
      if (coreMeetingID && params.NeedsCoreMeetingSourceLink) {
        await LinkCoreMeetingToBookingSource(
          coreMeetingID,
          params.Booking.ID,
          params.Booking.OrganizerUserID,
          params.ContextUser,
          this.provider,
        );
      }

      // R2-H1 & R3-H5: Distinguish Current vs SupersededConfirmed vs Cancelled vs Unavailable — ONLY cancel room on positively verified Cancelled!
      const revState = await this.checkBookingRevisionState(
        params.Booking.ID,
        params.Booking.Revision,
        params.ContextUser,
      );
      if (revState.State === 'Cancelled') {
        if (coreMeetingID) {
          await SyncLinkedCoreMeetingOnBookingChange({
            CoreMeetingID: coreMeetingID,
            BookingID: params.Booking.ID,
            OrganizerUserID: params.Booking.OrganizerUserID,
            AllowUnlinkedProvisionedRoom: true,
            Operation: 'Cancel',
            ContextUser: params.ContextUser,
            Provider: this.provider,
          });
        }
        return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: null };
      }
      if (revState.State === 'SupersededConfirmed') {
        // R3-H5 & R4-M1: Reconcile linked room times + missing calendar link against the latest confirmed revision inside try/catch so post-commit errors never fail a committed booking response!
        let reconciledLinkID: string | null = null;
        try {
          const latestBooking = await this.provider.GetEntityObject<MJSchedulingBookingEntity>(
            'MJ: Scheduling Bookings',
            params.ContextUser,
          );
          if (latestBooking && typeof latestBooking.Load === 'function' && (await latestBooking.Load(params.Booking.ID))) {
            if (coreMeetingID && latestBooking.Status === 'Confirmed') {
              await SyncLinkedCoreMeetingOnBookingChange({
                CoreMeetingID: coreMeetingID,
                BookingID: latestBooking.ID,
                OrganizerUserID: latestBooking.OrganizerUserID,
                ExpectedConferenceURL: latestBooking.ConferenceURL ?? null,
                Operation: 'Reschedule',
                NewStartAt: latestBooking.StartAt,
                NewEndAt: latestBooking.EndAt,
                ContextUser: params.ContextUser,
                Provider: this.provider,
              });
            }
            if (latestBooking.Status === 'Confirmed') {
              reconciledLinkID = await UpsertBookingCalendarEventLink({
                BookingID: latestBooking.ID,
                Account: params.Account,
                CommunicationProviderName: params.Dispatch?.CommunicationProviderName ?? null,
                ExternalEventID: latestBooking.ExternalEventID ?? null,
                ExternalEventCreated: params.Dispatch?.ExternalEventCreated,
                ICalUID: latestBooking.ICalUID ?? null,
                ContextUser: params.ContextUser,
                Provider: this.provider,
              });
            }
          }
        } catch (reconcileErr) {
          LogError(
            `finalizeCommittedBooking: SupersededConfirmed reconciliation failed for booking '${params.Booking.ID}': ${reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr)}`,
          );
        }
        return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: reconciledLinkID };
      }
      if (revState.State === 'Unavailable') {
        LogError(
          `finalizeCommittedBooking: skipping link/hook for booking '${params.Booking.ID}' (room preserved for reconciliation): ${revState.ErrorMessage}`,
        );
        return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: null };
      }

      const calendarEventLinkID = await UpsertBookingCalendarEventLink({
        BookingID: params.Booking.ID,
        Account: params.Account,
        CommunicationProviderName: params.Dispatch?.CommunicationProviderName ?? null,
        ExternalEventID: params.Booking.ExternalEventID ?? null,
        ExternalEventCreated: params.Dispatch?.ExternalEventCreated,
        ICalUID: params.Booking.ICalUID ?? null,
        ContextUser: params.ContextUser,
        Provider: this.provider,
      });

      const hookPrincipal = await ResolveActiveProviderOrganizerUser(
        params.Booking.OrganizerUserID,
        params.CallerHint,
        params.ContextUser,
        this.provider,
      );
      if (!hookPrincipal) {
        LogError(
          `Skipping OnBookingCreated hooks for booking '${params.Booking.ID}': active organizer '${params.Booking.OrganizerUserID}' could not be resolved on provider.`,
        );
        return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: calendarEventLinkID };
      }

      // R3-H2, R3-H4, R4-M1: Build ALL handler DTO fields strictly from the organizer-scoped snapshot inside try/catch,
      // failing closed on load/FLS errors or superseded revision without failing the committed booking response!
      try {
        const snapshot = await this.loadOrganizerScopedBookingSnapshot(params.Booking.ID, hookPrincipal, params.ContextUser);
        const organizerBooking = snapshot?.Booking ?? null;
        const requiredReadable =
          snapshot !== null &&
          !snapshot.RedactFieldForOrganizer('Title') &&
          !snapshot.RedactFieldForOrganizer('StartAt') &&
          !snapshot.RedactFieldForOrganizer('EndAt') &&
          !snapshot.RedactFieldForOrganizer('AnchorTimeZone') &&
          !snapshot.RedactFieldForOrganizer('Origin');
        if (
          !snapshot ||
          !organizerBooking ||
          !requiredReadable ||
          organizerBooking.Status !== 'Confirmed' ||
          organizerBooking.Revision !== params.Booking.Revision
        ) {
          LogError(
            `Skipping OnBookingCreated hooks for booking '${params.Booking.ID}': organizer-scoped snapshot unavailable or revision superseded.`,
          );
          return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: calendarEventLinkID };
        }

        const organizerAttendees = this.collectBookingAttendeesForOrganizer(organizerBooking, snapshot.RedactFieldForOrganizer);
        const organizerAssignedHosts = snapshot.RedactFieldForOrganizer('AssignedHostUserIDsJSON')
          ? [organizerBooking.OrganizerUserID]
          : this.parseAssignedHosts(organizerBooking);

        await DispatchSchedulingBookingCreated(
          {
            BookingID: organizerBooking.ID,
            EventTypeID: this.readOptionalFieldForOrganizer(
              organizerBooking,
              snapshot.RedactFieldForOrganizer,
              'EventTypeID',
              () => organizerBooking.EventTypeID ?? null,
            ),
            ICalUID: this.readOptionalFieldForOrganizer(
              organizerBooking,
              snapshot.RedactFieldForOrganizer,
              'ICalUID',
              () => organizerBooking.ICalUID ?? null,
            ),
            ExternalEventID: this.readOptionalFieldForOrganizer(
              organizerBooking,
              snapshot.RedactFieldForOrganizer,
              'ExternalEventID',
              () => organizerBooking.ExternalEventID ?? null,
            ),
            CoreMeetingID: coreMeetingID,
            CalendarEventLinkID: calendarEventLinkID,
            OrganizerUserID: organizerBooking.OrganizerUserID,
            AssignedHostUserIDs: organizerAssignedHosts,
            Title: organizerBooking.Title,
            StartsAt: organizerBooking.StartAt,
            EndsAt: organizerBooking.EndAt,
            TimeZone: organizerBooking.AnchorTimeZone,
            LocationMode: params.LocationMode,
            Attendees: organizerAttendees,
            JoinUrl: this.readOptionalFieldForOrganizer(
              organizerBooking,
              snapshot.RedactFieldForOrganizer,
              'ConferenceURL',
              () => organizerBooking.ConferenceURL ?? null,
            ),
            Origin: organizerBooking.Origin,
            Revision: organizerBooking.Revision,
          },
          hookPrincipal,
          this.provider,
        );
      } catch (hookErr) {
        LogError(
          `Post-commit OnBookingCreated dispatch skipped for booking '${params.Booking.ID}': ${hookErr instanceof Error ? hookErr.message : String(hookErr)}`,
        );
      }

      return { CoreMeetingID: coreMeetingID, CalendarEventLinkID: calendarEventLinkID };
    });
  }

  private parseAllowedDurations(eventType: MJSchedulingEventTypeEntity): number[] {
    try {
      const parsed = JSON.parse(eventType.AllowedDurationsJSON) as number[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter((n) => typeof n === 'number' && Number.isFinite(n));
      }
    } catch {
      // fall through
    }
    return [eventType.DefaultDurationMinutes];
  }

  private parseAssignedHosts(booking: MJSchedulingBookingEntity): string[] {
    try {
      const parsed = JSON.parse(booking.AssignedHostUserIDsJSON) as string[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    } catch {
      // fall through
    }
    return [booking.OrganizerUserID];
  }

  private async loadPool(poolID: string, contextUser: UserInfo): Promise<MJSchedulingHostPoolEntity | null> {
    const p = await this.provider.GetEntityObject<MJSchedulingHostPoolEntity>('MJ: Scheduling Host Pools', contextUser);
    return (await p.Load(poolID)) ? p : null;
  }

  private async loadPoolMembers(poolID: string, contextUser: UserInfo): Promise<MJSchedulingHostPoolMemberEntity[]> {
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJSchedulingHostPoolMemberEntity>(
      {
        EntityName: 'MJ: Scheduling Host Pool Members',
        ExtraFilter: `HostPoolID='${EscapeSQLString(poolID)}' AND Status='Active'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    return res.Success ? res.Results : [];
  }

  private async loadEventType(id: string, contextUser: UserInfo): Promise<MJSchedulingEventTypeEntity | null> {
    const e = await this.provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', contextUser);
    return (await e.Load(id)) ? e : null;
  }

  private async loadAvailabilityAccount(
    id: string,
    contextUser: UserInfo,
  ): Promise<MJCalendarAvailabilityAccountEntity | null> {
    const a = await this.provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
      'MJ: Calendar Availability Accounts',
      contextUser,
    );
    return (await a.Load(id)) ? a : null;
  }

  private async resolveDefaultWriteAccount(
    userID: string,
    explicitAccountID: string | null,
    contextUser: UserInfo,
  ): Promise<MJCalendarAvailabilityAccountEntity | null> {
    if (explicitAccountID) {
      const explicit = await this.loadAvailabilityAccount(explicitAccountID, contextUser);
      if (explicit && UUIDsEqual(explicit.OwnerUserID, userID) && !explicit.ConflictCheckOnly) {
        return explicit;
      }
      return null;
    }
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJCalendarAvailabilityAccountEntity>(
      {
        EntityName: 'MJ: Calendar Availability Accounts',
        ExtraFilter: `OwnerUserID='${EscapeSQLString(userID)}' AND Status='Active' AND ConflictCheckOnly=0`,
        OrderBy: 'IsDefaultWriteTarget DESC, DisplayName ASC',
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    return res.Success ? (res.Results[0] ?? null) : null;
  }

  private async resolveHostTimeZone(
    member: MJSchedulingHostPoolMemberEntity,
    eventType: MJSchedulingEventTypeEntity,
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<string> {
    const schedID = member.AvailabilityScheduleID ?? eventType.DefaultScheduleID;
    if (!schedID) {
      return 'America/Chicago';
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ TimeZone: string }>(
      {
        EntityName: 'MJ: Availability Schedules',
        Fields: ['TimeZone'],
        ExtraFilter: `ID='${EscapeSQLString(schedID)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    return (res.Success && res.Results[0]?.TimeZone) || 'America/Chicago';
  }

  private async hasActiveBookingConflict(
    provider: IMetadataProvider,
    hostUserIDs: readonly string[],
    protectedStart: Date,
    protectedEnd: Date,
    excludeBookingID: string | undefined,
    contextUser: UserInfo,
  ): Promise<boolean> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJSchedulingBookingEntity>(
      {
        EntityName: 'MJ: Scheduling Bookings',
        ExtraFilter: `Status IN ('Held','PendingVerification','Confirming','Confirmed') AND ProtectedEndAt > '${EscapeSQLString(protectedStart.toISOString())}' AND ProtectedStartAt < '${EscapeSQLString(protectedEnd.toISOString())}'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Conflict verification query failed: ${res.ErrorMessage}`);
    }
    const targetHostSet = new UUIDSet(hostUserIDs);
    const nowMs = Date.now();
    for (const bk of res.Results) {
      if (excludeBookingID && UUIDsEqual(bk.ID, excludeBookingID)) {
        continue;
      }
      if ((bk.Status === 'Held' || bk.Status === 'PendingVerification') && bk.HoldExpiresAt && bk.HoldExpiresAt.getTime() <= nowMs) {
        continue;
      }
      const bkHosts = this.parseAssignedHosts(bk);
      if (bkHosts.some((h) => targetHostSet.Has(h))) {
        return true;
      }
    }
    return false;
  }

  private async isDailyCapExceeded(
    provider: IMetadataProvider,
    eventTypeID: string,
    hostLocalDate: string,
    maxPerDay: number | null,
    excludeBookingID: string | undefined,
    contextUser: UserInfo,
  ): Promise<boolean> {
    if (!maxPerDay || maxPerDay <= 0) {
      return false;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Status: string; HoldExpiresAt: string | null }>(
      {
        EntityName: 'MJ: Scheduling Bookings',
        Fields: ['ID', 'Status', 'HoldExpiresAt'],
        ExtraFilter: `EventTypeID='${EscapeSQLString(eventTypeID)}' AND HostLocalDate='${EscapeSQLString(hostLocalDate)}' AND Status IN ('Held','PendingVerification','Confirming','Confirmed')`,
        ResultType: 'simple',
        BypassCache: true,
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Daily booking cap check failed: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const nowMs = Date.now();
    const activeCount = res.Results.filter((r) => {
      if (excludeBookingID && UUIDsEqual(r.ID, excludeBookingID)) {
        return false;
      }
      if ((r.Status === 'Held' || r.Status === 'PendingVerification') && r.HoldExpiresAt && Date.parse(r.HoldExpiresAt) <= nowMs) {
        return false;
      }
      return true;
    }).length;
    return activeCount >= maxPerDay;
  }
}

export { ComputeEventSlots, FormatHostLocalDate, type SchedulingHostAvailabilityInput };
