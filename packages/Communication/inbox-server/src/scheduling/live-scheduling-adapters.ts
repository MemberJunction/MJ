import {
  LogError,
  Metadata,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import {
  Message,
  type BaseCommunicationProvider,
  type CalendarEventAttendeeInput,
} from '@memberjunction/communication-types';
import type { MJCalendarAvailabilityAccountEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import {
  BookingTransactionService,
  type CalendarDispatchEventRequest,
  type CalendarDispatchResult,
  type ICalendarDispatchAdapter,
  type ISchedulingNotificationSender,
} from './booking-transaction.service.js';
import {
  IsSyntheticPendingCalendarEventID,
  ProvisionMJMeetRoomForBooking,
  ResolveCommunicationProviderNameForKeyAsync,
  SyncLinkedCoreMeetingOnBookingChange,
} from './scheduling-meeting-bridge.js';

const LIVE_FREEBUSY_MAX_EVENTS = 250; // Bounds single-slot live GetEvents query window size

interface RawCalendarBusyPayload {
  iCalUId?: string;
  iCalUID?: string;
  showAs?: string;
  transparency?: string;
  eventType?: string;
}

/**
 * Lazily ensures {@link CommunicationEngine.Instance} is configured on first booking-path use
 * (matching `CommsWebhookRouterCore.ts` — Opus 5.6 H10), so restarts never leave the booking
 * adapters stranded waiting for an unrelated feature to load the engine.
 */
async function ensureCommunicationEngineLoaded(provider?: IMetadataProvider): Promise<boolean> {
  const engine = CommunicationEngine.Instance;
  if (engine.Loaded) {
    return true;
  }
  try {
    const mdProvider = provider ?? Metadata.Provider;
    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(mdProvider);
    await engine.Config(false, sysUser ?? undefined, mdProvider);
    return engine.Loaded;
  } catch (err) {
    LogError(`Failed lazily loading CommunicationEngine on booking path: ${err instanceof Error ? err.message : String(err)}`);
    return engine.Loaded;
  }
}

/**
 * Evaluates whether a raw provider event payload represents a free/non-blocking calendar entry
 * according to Microsoft Graph `showAs`, Google Calendar `transparency`/`eventType`, and the
 * host account's `BlockTentative` / `BlockWorkingElsewhere` preferences (Opus 5.6 R4-1).
 */
export function ShouldSkipNonBlockingCalendarEvent(
  rawSource: RawCalendarBusyPayload | undefined,
  account: Pick<MJCalendarAvailabilityAccountEntity, 'BlockTentative' | 'BlockWorkingElsewhere'>,
): boolean {
  if (!rawSource) {
    return false;
  }
  const transparency = typeof rawSource.transparency === 'string' ? rawSource.transparency.trim().toLowerCase() : '';
  if (transparency === 'transparent') {
    return true;
  }
  const showAs = typeof rawSource.showAs === 'string' ? rawSource.showAs.trim().toLowerCase() : '';
  if (showAs === 'free') {
    return true;
  }
  if (showAs === 'tentative' && !account.BlockTentative) {
    return true;
  }
  if ((showAs === 'workingelsewhere' || rawSource.eventType === 'workingLocation') && !account.BlockWorkingElsewhere) {
    return true;
  }
  return false;
}

async function resolveCalendarProviderAndName(
  providerKey: string | undefined,
  mdProvider: IMetadataProvider,
  contextUser?: UserInfo,
  explicitProviderName?: string | null,
): Promise<{ Provider: BaseCommunicationProvider; ProviderName: string } | null> {
  const engine = CommunicationEngine.Instance;
  if (!engine.Loaded) {
    return null;
  }
  // R4-H1: ALWAYS validate active provider membership on mdProvider even when explicitProviderName is supplied!
  const canonicalName = await ResolveCommunicationProviderNameForKeyAsync(
    providerKey,
    mdProvider,
    contextUser,
    explicitProviderName,
  );
  if (!canonicalName) {
    return null;
  }
  try {
    const driver = engine.GetProvider(canonicalName);
    if (driver) {
      return { Provider: driver, ProviderName: canonicalName };
    }
  } catch {
    // Provider class not registered in ClassFactory
  }
  return null;
}

function resolveEmailProviderAndMessageType(): { ProviderName: string; MessageTypeName: string } | null {
  const engine = CommunicationEngine.Instance;
  if (!engine.Loaded) {
    return null;
  }
  const preferredProvider = process.env.MJ_SCHEDULING_EMAIL_PROVIDER?.trim();
  const providers = preferredProvider
    ? engine.Providers.filter((p) => p.Name.trim().toLowerCase() === preferredProvider.toLowerCase())
    : engine.Providers;
  for (const prov of providers) {
    const emailType = prov.MessageTypes.find((mt) => mt.Name.trim().toLowerCase().includes('email'));
    if (emailType) {
      return { ProviderName: prov.Name, MessageTypeName: emailType.Name };
    }
  }
  return null;
}

/**
 * Production calendar dispatch adapter backed by MemberJunction's {@link CommunicationEngine}
 * calendar provider operations (`GetEvents`, `CreateEvent`, `UpdateEvent`, `CancelEvent`).
 *
 * Lazily configures {@link CommunicationEngine.Instance} when not yet loaded, honors Graph
 * `showAs` / Google `transparency` / `BlockTentative` / `BlockWorkingElsewhere`, fails closed
 * in production when no live provider is configured, and NEVER fabricates unprovisioned conference URLs.
 */
export class CommunicationEngineCalendarDispatchAdapter implements ICalendarDispatchAdapter {
  private readonly boundProvider?: IMetadataProvider;

  constructor(provider?: IMetadataProvider) {
    this.boundProvider = provider;
  }

  public async VerifyLiveFreeBusy(params: {
    HostUserIDs: readonly string[];
    StartAt: Date;
    EndAt: Date;
    ExcludeExternalEventID?: string | null;
    ExcludeICalUID?: string | null;
    Provider?: IMetadataProvider;
  }): Promise<{ Free: boolean; Reason?: string }> {
    const mdProvider = params.Provider ?? this.boundProvider ?? Metadata.Provider;
    const loaded = await ensureCommunicationEngineLoaded(mdProvider);
    if (!loaded) {
      if (process.env.NODE_ENV === 'production') {
        return { Free: false, Reason: 'CommunicationEngine could not be loaded for live calendar verification.' };
      }
      return { Free: true };
    }

    let sysUser: UserInfo | undefined;
    let accounts: MJCalendarAvailabilityAccountEntity[] = [];
    try {
      sysUser = (await WellKnownUserSource.Instance.GetSystemUser(mdProvider)) ?? undefined;
      if (sysUser && params.HostUserIDs.length > 0) {
        const rv = RunView.FromMetadataProvider(mdProvider);
        const idList = params.HostUserIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const res = await rv.RunView<MJCalendarAvailabilityAccountEntity>(
          {
            EntityName: 'MJ: Calendar Availability Accounts',
            ExtraFilter: `OwnerUserID IN (${idList}) AND Status='Active' AND IncludeInFreeBusy=1`,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            BypassCache: true,
          },
          sysUser,
        );
        if (!res.Success) {
          return {
            Free: false,
            Reason: `Live free/busy account query failed: ${res.ErrorMessage ?? 'unknown error'}`,
          };
        }
        accounts = res.Results;
      }
    } catch (err) {
      return {
        Free: false,
        Reason: `Live free/busy account lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    for (const acct of accounts) {
      const resolved = await resolveCalendarProviderAndName(acct.ProviderKey, mdProvider, sysUser);
      const commProvider = resolved?.Provider ?? null;
      if (!commProvider) {
        if (process.env.NODE_ENV === 'production' && acct.ProviderKey !== 'LocalJson') {
          return {
            Free: false,
            Reason: `Calendar provider '${acct.ProviderKey}' is not registered in CommunicationEngine.`,
          };
        }
        continue;
      }
      const supported = commProvider.getSupportedOperations();
      if (!supported.includes('GetEvents')) {
        continue;
      }
      const evRes = await commProvider.GetEvents({
        Identifier: acct.AccountIdentifier,
        NumEvents: LIVE_FREEBUSY_MAX_EVENTS,
        StartDateTime: params.StartAt,
        EndDateTime: params.EndAt,
        IncludeCancelled: false,
      });
      if (!evRes.Success) {
        return { Free: false, Reason: evRes.ErrorMessage ?? 'Live calendar free/busy verification failed.' };
      }
      const events = evRes.Events ?? [];
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        if (ev.IsCancelled) {
          continue;
        }
        if (params.ExcludeExternalEventID && ev.ExternalSystemRecordID === params.ExcludeExternalEventID) {
          continue;
        }
        const rawSource = evRes.SourceData?.[i] as RawCalendarBusyPayload | undefined;
        const rawICalUid = rawSource?.iCalUId ?? rawSource?.iCalUID ?? null;
        if (params.ExcludeICalUID && rawICalUid && rawICalUid === params.ExcludeICalUID) {
          continue;
        }
        if (ShouldSkipNonBlockingCalendarEvent(rawSource, acct)) {
          continue;
        }
        if (ev.StartTime && ev.EndTime && ev.StartTime.getTime() < params.EndAt.getTime() && ev.EndTime.getTime() > params.StartAt.getTime()) {
          return { Free: false, Reason: 'Live calendar conflict detected on connected account.' };
        }
      }
    }

    return { Free: true };
  }

  public async CreateHostOnlyEvent(req: CalendarDispatchEventRequest): Promise<CalendarDispatchResult> {
    const mdProvider = req.Provider ?? this.boundProvider ?? Metadata.Provider;
    await ensureCommunicationEngineLoaded(mdProvider);

    const isMJMeet = req.LocationMode === 'MJMeet';
    const needsExternalConference =
      req.LocationMode === 'AutoConference' ||
      req.LocationMode === 'Teams' ||
      req.LocationMode === 'GoogleMeet';

    // R2-H3: Resolve calendar provider & verify capability BEFORE allocating an MJ Meet room so provider discovery failures never orphan a room!
    const resolved = await resolveCalendarProviderAndName(req.Account?.ProviderKey, mdProvider, req.ContextUser);
    const commProvider = resolved?.Provider ?? null;
    const commProviderName = resolved?.ProviderName ?? null;
    const canDispatchExternal = Boolean(
      commProvider && req.Account?.AccountIdentifier && commProvider.getSupportedOperations().includes('CreateEvent'),
    );
    if (!canDispatchExternal && process.env.NODE_ENV === 'production') {
      throw new Error('No live calendar provider is configured in CommunicationEngine for event dispatch.');
    }

    let coreMeetingID: string | null = null;
    let mjMeetJoinUrl: string | null = null;
    if (isMJMeet) {
      const mjMeet = await ProvisionMJMeetRoomForBooking({
        BookingID: req.BookingID ?? null,
        OrganizerUserID: req.OrganizerUserID ?? null,
        Origin: req.Origin,
        Title: req.Title,
        StartsAt: req.StartAt,
        EndsAt: req.EndAt,
        TimeZone: req.TimeZone,
        Provider: mdProvider,
        ContextUser: req.ContextUser,
      });
      if (mjMeet.Success) {
        coreMeetingID = mjMeet.CoreMeetingID;
        mjMeetJoinUrl = mjMeet.JoinUrl;
      }
    }

    const compensateProvisionedRoom = async (): Promise<void> => {
      if (coreMeetingID && req.OrganizerUserID && req.ContextUser) {
        await SyncLinkedCoreMeetingOnBookingChange({
          CoreMeetingID: coreMeetingID,
          BookingID: req.BookingID ?? null,
          OrganizerUserID: req.OrganizerUserID,
          AllowUnlinkedProvisionedRoom: !req.BookingID?.trim(),
          Operation: 'Cancel',
          ContextUser: req.ContextUser,
          Provider: mdProvider,
        });
      }
    };

    try {
      if (canDispatchExternal && commProvider && req.Account?.AccountIdentifier) {
        const locationText = isMJMeet
          ? (mjMeetJoinUrl ?? req.LocationDetails ?? undefined)
          : (req.LocationDetails ?? undefined);
        const created = await commProvider.CreateEvent({
          Target: {
            Identifier: req.Account.AccountIdentifier,
            CalendarID: req.Account.CalendarID || undefined,
          },
          Event: {
            Subject: req.Title,
            Body: isMJMeet && mjMeetJoinUrl ? `Join MJ Meet: ${mjMeetJoinUrl}` : undefined,
            Start: req.StartAt,
            End: req.EndAt,
            TimeZone: req.TimeZone,
            IsAllDay: false,
            Location: locationText,
            Attendees: [], // Host-only event: ZERO external attendees until DB commit!
            IsOnlineMeeting: needsExternalConference,
          },
        });
        if (!created.Success || !created.Event) {
          throw new Error(created.ErrorMessage ?? 'Calendar provider failed creating host-only event.');
        }
        const conferenceUrl = isMJMeet ? mjMeetJoinUrl : (created.Event.OnlineMeetingUrl ?? null);
        const conferenceStatus: CalendarDispatchResult['ConferenceStatus'] = conferenceUrl
          ? 'Provisioned'
          : isMJMeet || needsExternalConference
            ? 'PendingRetry'
            : 'NotApplicable';
        return {
          ExternalEventID: created.Event.ExternalEventID,
          ExternalEventCreated: true,
          ICalUID: created.Event.ICalUID || `${created.Event.ExternalEventID}@memberjunction.org`,
          ConferenceURL: conferenceUrl,
          ConferenceStatus: conferenceStatus,
          CoreMeetingID: coreMeetingID,
          CommunicationProviderName: commProviderName,
        };
      }

      const extId = `mj-evt-${req.OperationKey.slice(0, 24)}`;
      return {
        ExternalEventID: extId,
        ExternalEventCreated: false,
        ICalUID: `${extId}@memberjunction.org`,
        ConferenceURL: isMJMeet ? mjMeetJoinUrl : null,
        ConferenceStatus: isMJMeet
          ? (mjMeetJoinUrl ? 'Provisioned' : 'PendingRetry')
          : needsExternalConference
            ? 'PendingRetry'
            : 'NotApplicable',
        CoreMeetingID: coreMeetingID,
        CommunicationProviderName: commProviderName,
      };
    } catch (postAllocErr) {
      await compensateProvisionedRoom();
      throw postAllocErr;
    }
  }

  public async PatchEventAttendees(params: {
    Account: MJCalendarAvailabilityAccountEntity | null;
    ExternalEventID: string;
    Attendees: Array<{ Email: string; Name?: string }>;
    CommunicationProviderName?: string | null;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
  }): Promise<void> {
    if (IsSyntheticPendingCalendarEventID(params.ExternalEventID)) {
      return;
    }
    const mdProvider = params.Provider ?? this.boundProvider ?? Metadata.Provider;
    await ensureCommunicationEngineLoaded(mdProvider);
    const resolved = await resolveCalendarProviderAndName(
      params.Account?.ProviderKey,
      mdProvider,
      params.ContextUser,
      params.CommunicationProviderName,
    );
    const commProvider = resolved?.Provider ?? null;
    if (commProvider && params.Account?.AccountIdentifier && commProvider.getSupportedOperations().includes('UpdateEvent')) {
      const mapped: CalendarEventAttendeeInput[] = params.Attendees.map((a) => ({
        Email: a.Email,
        Name: a.Name,
        Type: 'Required',
      }));
      const res = await commProvider.UpdateEvent({
        Target: {
          Identifier: params.Account.AccountIdentifier,
          CalendarID: params.Account.CalendarID || undefined,
        },
        ExternalEventID: params.ExternalEventID,
        Changes: { Attendees: mapped },
      });
      if (!res.Success) {
        throw new Error(res.ErrorMessage ?? 'Failed patching attendees on calendar event.');
      }
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      throw new Error('No live calendar provider is configured to patch event attendees.');
    }
  }

  public async UpdateOrCancelEvent(params: {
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
  }): Promise<void> {
    if (IsSyntheticPendingCalendarEventID(params.ExternalEventID)) {
      return;
    }
    const mdProvider = params.Provider ?? this.boundProvider ?? Metadata.Provider;
    await ensureCommunicationEngineLoaded(mdProvider);
    const resolved = await resolveCalendarProviderAndName(
      params.Account?.ProviderKey,
      mdProvider,
      params.ContextUser,
      params.CommunicationProviderName,
    );
    const commProvider = resolved?.Provider ?? null;
    if (commProvider && params.Account?.AccountIdentifier) {
      const target = {
        Identifier: params.Account.AccountIdentifier,
        CalendarID: params.Account.CalendarID || undefined,
      };
      if (params.Operation === 'Cancel' && commProvider.getSupportedOperations().includes('CancelEvent')) {
        const res = await commProvider.CancelEvent({
          Target: target,
          ExternalEventID: params.ExternalEventID,
          Comment: params.Reason,
        });
        if (!res.Success) {
          throw new Error(res.ErrorMessage ?? 'Failed cancelling calendar event.');
        }
        return;
      }
      if (params.Operation === 'Reschedule' && commProvider.getSupportedOperations().includes('UpdateEvent')) {
        const res = await commProvider.UpdateEvent({
          Target: target,
          ExternalEventID: params.ExternalEventID,
          Changes: {
            Start: params.NewStartAt,
            End: params.NewEndAt,
            IsAllDay: false,
            TimeZone: params.TimeZone ?? 'UTC',
          },
        });
        if (!res.Success) {
          throw new Error(res.ErrorMessage ?? 'Failed rescheduling calendar event.');
        }
        return;
      }
    }
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`No live calendar provider is configured for ${params.Operation}.`);
    }
  }
}

/**
 * Production notification sender backed by MemberJunction's {@link CommunicationEngine.SendSingleMessage}.
 * Lazily configures {@link CommunicationEngine.Instance}, marks OTP messages with `ContainsSecrets = true`
 * (and keeps the OTP out of the logged Subject!), and fails closed in production when no email provider exists.
 */
export class CommunicationEngineSchedulingNotifier implements ISchedulingNotificationSender {
  private readonly boundProvider?: IMetadataProvider;

  constructor(provider?: IMetadataProvider) {
    this.boundProvider = provider;
  }

  public async SendBookingOtp(input: {
    BookingID: string;
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    OtpCode: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }> {
    await ensureCommunicationEngineLoaded(this.boundProvider);
    const transport = resolveEmailProviderAndMessageType();
    if (!transport) {
      if (process.env.NODE_ENV === 'production') {
        return { Sent: false, ErrorMessage: 'No active email provider is configured in CommunicationEngine for OTP delivery.' };
      }
      return { Sent: true };
    }
    try {
      const msg = new Message();
      msg.From = process.env.MJ_SCHEDULING_FROM_EMAIL?.trim() || 'scheduling@memberjunction.org';
      msg.To = input.InviteeEmail;
      // Keep OTP out of Subject and mark ContainsSecrets=true so Communication Log never persists raw OTP codes!
      msg.Subject = `Your verification code for ${input.EventName}`;
      msg.Body = `Hello ${input.InviteeName},\n\nYour 6-digit verification code for ${input.EventName} is: ${input.OtpCode}\n\nThis code expires at ${input.ExpiresAtIso}.`;
      msg.ContainsSecrets = true;
      const result = await CommunicationEngine.Instance.SendSingleMessage(
        transport.ProviderName,
        transport.MessageTypeName,
        msg,
      );
      if (!result.Success) {
        return { Sent: false, ErrorMessage: result.Error ?? 'Email delivery failed.' };
      }
      return { Sent: true };
    } catch (err) {
      LogError(`SendBookingOtp failed for booking ${input.BookingID}: ${err instanceof Error ? err.message : String(err)}`);
      return { Sent: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async SendApprovalRequest(input: {
    BookingID: string;
    HostUserIDs: readonly string[];
    InviteeEmail: string;
    InviteeName: string;
    EventName: string;
    StartAtIso: string;
    ExpiresAtIso: string;
  }): Promise<{ Sent: boolean; ErrorMessage?: string }> {
    await ensureCommunicationEngineLoaded(this.boundProvider);
    const transport = resolveEmailProviderAndMessageType();
    if (!transport) {
      if (process.env.NODE_ENV === 'production') {
        return { Sent: false, ErrorMessage: 'No active email provider is configured in CommunicationEngine for approval alerts.' };
      }
      return { Sent: true };
    }
    const hostIdSet = new UUIDSet(input.HostUserIDs);
    const hostEmails = UserCache.Instance.Users
      .filter((u: UserInfo) => hostIdSet.Has(u.ID) && Boolean(u.Email))
      .map((u: UserInfo) => u.Email);
    if (hostEmails.length === 0) {
      return { Sent: false, ErrorMessage: 'No host email addresses found for approval notification.' };
    }
    try {
      let deliveredCount = 0;
      for (const toEmail of hostEmails) {
        const msg = new Message();
        msg.From = process.env.MJ_SCHEDULING_FROM_EMAIL?.trim() || 'scheduling@memberjunction.org';
        msg.To = toEmail;
        msg.Subject = `Booking approval requested: ${input.EventName} with ${input.InviteeName}`;
        msg.Body = `${input.InviteeName} (${input.InviteeEmail}) verified their email and requested ${input.EventName} at ${input.StartAtIso}.\n\nBooking ID: ${input.BookingID}\nRequest hold expires: ${input.ExpiresAtIso}.`;
        const res = await CommunicationEngine.Instance.SendSingleMessage(
          transport.ProviderName,
          transport.MessageTypeName,
          msg,
        );
        if (res.Success) {
          deliveredCount++;
        }
      }
      if (deliveredCount === 0) {
        return { Sent: false, ErrorMessage: 'Failed delivering host approval notification email.' };
      }
      return { Sent: true };
    } catch (err) {
      LogError(`SendApprovalRequest failed for booking ${input.BookingID}: ${err instanceof Error ? err.message : String(err)}`);
      return { Sent: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }
}

/**
 * Composition-root bootstrap helper called at MJAPI startup (`mountBookingPublic`) to
 * wire live {@link CommunicationEngine}-backed calendar dispatch and email OTP/approval delivery
 * onto {@link BookingTransactionService} (Opus 5.6 H10).
 */
export function RegisterLiveSchedulingAdapters(): {
  Adapter: CommunicationEngineCalendarDispatchAdapter;
  Notifier: CommunicationEngineSchedulingNotifier;
} {
  const adapter = new CommunicationEngineCalendarDispatchAdapter();
  const notifier = new CommunicationEngineSchedulingNotifier();
  BookingTransactionService.SetDefaultAdapter(adapter);
  BookingTransactionService.SetDefaultNotifier(notifier);
  return { Adapter: adapter, Notifier: notifier };
}
