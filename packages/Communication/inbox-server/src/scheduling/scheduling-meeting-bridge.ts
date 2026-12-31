import {
  CompositeKey,
  LogError,
  Metadata,
  RunView,
  UserInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import { CalendarEventLinks, CommunicationEngine } from '@memberjunction/communication-engine';
import type {
  MJCalendarAvailabilityAccountEntity,
  MJCalendarEventLinkEntity,
  MJMeetingEntity,
  MJMeetingProviderEntity,
  MJSchedulingBookingEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  LoadMJMeetProvider,
  MJMeetProvider,
  ResolveMeetingProviderDriver,
} from '@memberjunction/meeting-providers';

const SCHEDULING_BOOKINGS_ENTITY_NAME = 'MJ: Scheduling Bookings' as const;
const CORE_MEETINGS_ENTITY_NAME = 'MJ: Meetings' as const;
const MEETING_PROVIDERS_ENTITY_NAME = 'MJ: Meeting Providers' as const;
const CALENDAR_EVENT_LINKS_ENTITY_NAME = 'MJ: Calendar Event Links' as const;
const COMMUNICATION_PROVIDERS_ENTITY_NAME = 'MJ: Communication Providers' as const;
const USERS_ENTITY_NAME = 'MJ: Users' as const;
const USER_ROLES_ENTITY_NAME = 'MJ: User Roles' as const;
const MJ_MEET_PROVIDER_CODE = 'MJMeet' as const;

const PROVIDER_KEY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  MSGraph: ['MS Graph', 'Microsoft Graph', 'MSGraph'],
  Google: ['Gmail', 'Google', 'Google Calendar'],
  LocalJson: ['Local JSON Mock', 'Local JSON', 'LocalJson'],
  CalDAV: ['CalDAV'],
};

/** Input for provisioning a native Core `MJ: Meetings` room for a `/book` scheduling booking. */
export interface ProvisionMJMeetBookingRoomParams {
  BookingID?: string | null;
  OrganizerUserID?: string | null;
  Origin?: MJSchedulingBookingEntity['Origin'];
  Title: string;
  StartsAt: Date;
  EndsAt: Date;
  TimeZone: string;
  Provider?: IMetadataProvider;
  ContextUser?: UserInfo;
}

/** Result of provisioning a Core `MJ: Meetings` LiveKit room via {@link MJMeetProvider}. */
export interface ProvisionMJMeetBookingRoomResult {
  Success: boolean;
  CoreMeetingID: string | null;
  JoinUrl: string | null;
  DialInDetails: string | null;
  ErrorMessage?: string;
}

/** Input for upserting a canonical `MJ: Calendar Event Links` row for a scheduling booking. */
export interface UpsertBookingCalendarEventLinkParams {
  BookingID: string;
  Account: MJCalendarAvailabilityAccountEntity | null;
  CommunicationProviderName?: string | null;
  ExternalEventID: string | null;
  ExternalEventCreated?: boolean;
  ICalUID: string | null;
  ContextUser: UserInfo;
  Provider: IMetadataProvider;
}

/**
 * Returns `true` when `externalEventID` is missing or a synthetic local fallback (`mj-pending-*` / `mj-evt-*`)
 * that does NOT correspond to a genuine remote calendar provider event.
 */
export function IsSyntheticPendingCalendarEventID(externalEventID: string | null | undefined): boolean {
  const trimmed = externalEventID?.trim();
  if (!trimmed) {
    return true;
  }
  return trimmed.startsWith('mj-pending-') || trimmed.startsWith('mj-evt-');
}

/**
 * Validates and normalizes a trusted public Explorer/Meet base URL from provider configuration or
 * server environment (`MJ_EXPLORER_PUBLIC_URL` / `MJ_EXPLORER_BASE_URL`). Never accepts untrusted
 * client URLs, non-loopback `http:` origins, or `/book` booking-management paths.
 */
export function ResolveTrustedMeetBaseUrl(explicitBaseUrl?: string | null): string | null {
  const candidates = [
    explicitBaseUrl,
    process.env['MJ_EXPLORER_PUBLIC_URL'],
    process.env['MJ_EXPLORER_BASE_URL'],
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      const isHttps = parsed.protocol === 'https:';
      const isLoopbackHttp =
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1');
      if (!isHttps && !isLoopbackHttp) {
        continue;
      }
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (
        cleanPath === '/book' ||
        cleanPath.startsWith('/book/') ||
        cleanPath.endsWith('/book') ||
        cleanPath.includes('/book/')
      ) {
        continue;
      }
      return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
    } catch {
      // Ignore malformed candidate URL
    }
  }
  return null;
}

function isJoinUrlUnderTrustedBase(joinUrl: string | null | undefined, trustedBaseUrl: string): boolean {
  const raw = joinUrl?.trim();
  if (!raw) {
    return false;
  }
  try {
    const parsedJoin = new URL(raw);
    const parsedBase = new URL(trustedBaseUrl);
    if (parsedJoin.origin !== parsedBase.origin) {
      return false;
    }
    const basePath = parsedBase.pathname.replace(/\/+$/, '');
    const expectedPrefix = basePath && basePath !== '/' ? `${basePath}/meet/` : '/meet/';
    const joinPath = parsedJoin.pathname;
    if (!joinPath.startsWith(expectedPrefix)) {
      return false;
    }
    const suffix = joinPath.slice(expectedPrefix.length).replace(/\/+$/, '');
    return /^[A-Za-z0-9_-]+$/.test(suffix);
  } catch {
    return false;
  }
}

/**
 * Extracts a canonical `/meet/<JoinCode>` code from a persisted `ConferenceURL` when present.
 */
export function ExtractMJMeetJoinCodeFromUrl(conferenceUrl: string | null | undefined): string | null {
  const raw = conferenceUrl?.trim();
  if (!raw) {
    return null;
  }
  const pathPart = raw.startsWith('/')
    ? (raw.split(/[?#]/)[0] ?? '')
    : (() => {
        try {
          return new URL(raw).pathname;
        } catch {
          return '';
        }
      })();
  const match = /\/meet\/([A-Za-z0-9_-]+)\/?$/i.exec(pathPart);
  return match?.[1] ? match[1] : null;
}

/**
 * Builds candidate `MJ: Communication Providers.Name` values for an availability account `ProviderKey`.
 */
export function GetCommunicationProviderCandidatesForKey(providerKey: string | undefined): string[] {
  const envOverride = process.env['MJ_SCHEDULING_CALENDAR_PROVIDER']?.trim();
  return [
    ...(envOverride ? [envOverride] : []),
    ...(providerKey && PROVIDER_KEY_CANDIDATES[providerKey] ? PROVIDER_KEY_CANDIDATES[providerKey] : []),
    ...(providerKey ? [providerKey] : []),
  ];
}

/**
 * Resolves the active `MJ: Communication Providers` row name matching `providerKey` (or verifies
 * `explicitProviderName` is active on `provider`). When `provider` is supplied, queries
 * `MJ: Communication Providers` STRICTLY on that metadata provider without falling back to global
 * `CommunicationEngine.Instance` so multi-database connections never bleed (R4-H1).
 */
export async function ResolveCommunicationProviderNameForKeyAsync(
  providerKey: string | undefined,
  provider?: IMetadataProvider,
  contextUser?: UserInfo,
  explicitProviderName?: string | null,
): Promise<string | null> {
  const explicitTrimmed = explicitProviderName?.trim();
  const candidates = explicitTrimmed ? [explicitTrimmed] : GetCommunicationProviderCandidatesForKey(providerKey);
  if (candidates.length === 0) {
    return null;
  }
  if (provider && typeof RunView.FromMetadataProvider === 'function') {
    const escapedList = candidates.map((c) => `'${EscapeSQLString(c)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Name: string; Status: string }>(
      {
        EntityName: COMMUNICATION_PROVIDERS_ENTITY_NAME,
        ExtraFilter: `Name IN (${escapedList}) AND Status='Active'`,
        Fields: ['ID', 'Name', 'Status'],
        ResultType: 'simple',
        BypassCache: true,
      },
      contextUser,
    );
    if (!res.Success || res.Results.length === 0) {
      return null;
    }
    for (const candidate of candidates) {
      const hit = res.Results.find((r) => r.Name.trim().toLowerCase() === candidate.trim().toLowerCase());
      if (hit) {
        return hit.Name;
      }
    }
    return null;
  }
  if (explicitTrimmed) {
    const engine = CommunicationEngine.Instance;
    if (!engine.Loaded) {
      return null;
    }
    const match = engine.Providers.find(
      (p) => p.Name.trim().toLowerCase() === explicitTrimmed.toLowerCase() && p.Status === 'Active',
    );
    return match ? match.Name : null;
  }
  return ResolveCommunicationProviderNameForKey(providerKey);
}

/**
 * Synchronous `CommunicationEngine`-backed lookup of the `MJ: Communication Providers` row name
 * matching `providerKey`.
 */
export function ResolveCommunicationProviderNameForKey(providerKey: string | undefined): string | null {
  const engine = CommunicationEngine.Instance;
  if (!engine.Loaded) {
    return null;
  }
  const candidates = GetCommunicationProviderCandidatesForKey(providerKey);
  for (const name of candidates) {
    const match = engine.Providers.find(
      (p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase() && p.Status === 'Active',
    );
    if (match) {
      return match.Name;
    }
  }
  return null;
}

/**
 * Resolves an explicitly active, fully hydrated, provider-scoped `UserInfo` for `organizerUserID`.
 * Always verifies membership and `IsActive === true` against `md`, requires role retrieval to succeed,
 * and fails closed (`null`) on any missing, inactive, or unreadable organizer — NEVER substitutes the
 * elevated scheduling write principal or trusts an unverified caller hint from another provider.
 */
export async function ResolveActiveProviderOrganizerUser(
  organizerUserID: string | null | undefined,
  _callerHint: UserInfo | undefined,
  contextUser: UserInfo | undefined,
  md: IMetadataProvider,
): Promise<UserInfo | null> {
  const targetID = organizerUserID?.trim();
  if (!targetID) {
    return null;
  }
  const queryPrincipal = contextUser ?? _callerHint;
  try {
    const rv = RunView.FromMetadataProvider(md);
    const userRes = await rv.RunView<{
      ID: string;
      Name: string;
      Email: string;
      Type: string;
      IsActive: boolean;
      FirstName?: string | null;
      LastName?: string | null;
    }>(
      {
        EntityName: USERS_ENTITY_NAME,
        ExtraFilter: `ID='${EscapeSQLString(targetID)}'`,
        Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive', 'FirstName', 'LastName'],
        MaxRows: 1,
        ResultType: 'simple',
        BypassCache: true,
      },
      queryPrincipal,
    );
    if (!userRes.Success || userRes.Results.length === 0) {
      return null;
    }
    const row = userRes.Results[0]!;
    if (row.IsActive !== true) {
      return null;
    }
    const rolesRes = await rv.RunView<{ RoleID: string; Role: string }>(
      {
        EntityName: USER_ROLES_ENTITY_NAME,
        ExtraFilter: `UserID='${EscapeSQLString(row.ID)}'`,
        Fields: ['RoleID', 'Role'],
        ResultType: 'simple',
        BypassCache: true,
      },
      queryPrincipal,
    );
    if (!rolesRes.Success) {
      return null;
    }
    const userRoles = rolesRes.Results.map((r) => ({ UserID: row.ID, RoleID: r.RoleID, Role: r.Role }));
    return new UserInfo(md, {
      ...row,
      UserRoles: userRoles,
    });
  } catch (err) {
    LogError(`ResolveActiveProviderOrganizerUser failed for '${targetID}': ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Provisions a real Core `MJ: Meetings` LiveKit room via {@link MJMeetProvider} when a scheduling
 * booking uses `LocationMode === 'MJMeet'`.
 *
 * Security & multi-provider guarantees:
 * - Resolves the active `MJ: Meeting Providers` row directly on `params.Provider` (zero cross-DB singleton bleed).
 * - Resolves the active organizer `UserInfo` strictly on `params.Provider` (never substitutes System user).
 * - Uses `'Open'` + `WaitingRoomEnabled: true` ONLY for `'PublicBooking'`; internal/direct bookings honor
 *   the provider's configured `defaultAccessPolicy` (defaulting to `'AuthenticatedOnly'`).
 * - Resolves the join URL base strictly from provider config or trusted server env (never `/book` or client input).
 */
export async function ProvisionMJMeetRoomForBooking(
  params: ProvisionMJMeetBookingRoomParams,
): Promise<ProvisionMJMeetBookingRoomResult> {
  const md = params.Provider ?? Metadata.Provider;
  try {
    LoadMJMeetProvider();
    const hostUser = await ResolveActiveProviderOrganizerUser(
      params.OrganizerUserID,
      undefined,
      params.ContextUser,
      md,
    );
    if (!hostUser) {
      return {
        Success: false,
        CoreMeetingID: null,
        JoinUrl: null,
        DialInDetails: null,
        ErrorMessage: 'Unable to resolve active organizer UserInfo on target provider for MJ Meet room provisioning.',
      };
    }

    const providerEntity = await loadActiveMJMeetProviderForConnection(md, params.ContextUser ?? hostUser);
    if (!providerEntity || !providerEntity.IsActive) {
      return {
        Success: false,
        CoreMeetingID: null,
        JoinUrl: null,
        DialInDetails: null,
        ErrorMessage: `Meeting provider '${MJ_MEET_PROVIDER_CODE}' is not configured or inactive in MJ: Meeting Providers.`,
      };
    }

    const driver = ResolveMeetingProviderDriver(providerEntity.MeetingDriverClass) ?? new MJMeetProvider();
    const bookingEntity = md.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
    const hasBookingSource = Boolean(bookingEntity?.ID && params.BookingID?.trim());
    const isPublicBooking = params.Origin === 'PublicBooking';

    // Validate provider config AND env fallback through the same trusted-base policy; refuse relative/untrusted URLs.
    const providerConfiguredBase = parseProviderPublicBaseUrl(providerEntity.DefaultConfiguration);
    const trustedBaseUrl = ResolveTrustedMeetBaseUrl(providerConfiguredBase);
    if (!trustedBaseUrl) {
      return {
        Success: false,
        CoreMeetingID: null,
        JoinUrl: null,
        DialInDetails: null,
        ErrorMessage:
          'No trusted absolute public Meet base URL is configured (set MJMeet DefaultConfiguration.publicBaseUrl or MJ_EXPLORER_PUBLIC_URL to an https:// or loopback origin).',
      };
    }

    // R5-H1 & R6-M2: MJ FLS create-suppression silently drops create-denied fields (defaulting WaitingRoomEnabled to 0,
    // or dropping JoinCode/SourceEntityID/SourceRecordID to null). Verify required create permissions up front.
    const meetingsEntity = md.EntityByName(CORE_MEETINGS_ENTITY_NAME);
    if (meetingsEntity && typeof meetingsEntity.IsFieldCreatableByUser === 'function') {
      const requiredFields: string[] = ['JoinCode'];
      if (isPublicBooking) {
        requiredFields.push('AccessPolicy', 'WaitingRoomEnabled');
      }
      if (hasBookingSource) {
        requiredFields.push('SourceEntityID', 'SourceRecordID');
      }
      const deniedFields = requiredFields.filter((f) => !meetingsEntity.IsFieldCreatableByUser(f, hostUser));
      if (deniedFields.length > 0) {
        return {
          Success: false,
          CoreMeetingID: null,
          JoinUrl: null,
          DialInDetails: null,
          ErrorMessage: `Organizer lacks Create permission on required MJ: Meetings field(s): ${deniedFields.join(', ')}.`,
        };
      }
    }

    const created = await driver.CreateMeeting(
      providerEntity,
      {
        Title: params.Title,
        StartsAt: params.StartsAt,
        EndsAt: params.EndsAt,
        TimeZone: params.TimeZone,
        SourceEntityID: hasBookingSource ? bookingEntity!.ID : null,
        SourceRecordID: hasBookingSource ? params.BookingID!.trim() : null,
        AccessPolicy: isPublicBooking ? 'Open' : null,
        WaitingRoomEnabled: isPublicBooking ? true : null,
        BaseUrl: trustedBaseUrl,
      },
      hostUser,
      { MetadataProvider: md },
    );

    if (!isJoinUrlUnderTrustedBase(created.JoinURL, trustedBaseUrl)) {
      let cancelNote = 'no room ID to cancel.';
      if (created.ProviderMeetingID) {
        // R8-M1: Allow partial-provenance compensation and check cancellation return value accurately.
        const cancelled = await SyncLinkedCoreMeetingOnBookingChange({
          CoreMeetingID: created.ProviderMeetingID,
          BookingID: params.BookingID ?? null,
          OrganizerUserID: hostUser.ID,
          AllowUnlinkedProvisionedRoom: true,
          Operation: 'Cancel',
          ContextUser: params.ContextUser ?? hostUser,
          Provider: md,
        });
        cancelNote = cancelled
          ? 'room cancelled.'
          : 'room cancellation FAILED — manual cleanup required.';
      }
      return {
        Success: false,
        CoreMeetingID: null,
        JoinUrl: null,
        DialInDetails: null,
        ErrorMessage: `Provisioned MJ Meet join URL '${created.JoinURL ?? 'null'}' failed trusted base URL validation against '${trustedBaseUrl}' (${cancelNote})`,
      };
    }

    // R5-H1 & R6-M2: Verify persisted admission controls, JoinCode, and booking provenance before publishing the JoinUrl.
    if (created.ProviderMeetingID) {
      const persistedCheck = await verifyPersistedProvisionedMeetingControls({
        Provider: md,
        CoreMeetingID: created.ProviderMeetingID,
        JoinUrl: created.JoinURL,
        IsPublicBooking: isPublicBooking,
        ExpectedSourceEntityID: hasBookingSource ? bookingEntity!.ID : null,
        ExpectedSourceRecordID: hasBookingSource ? params.BookingID!.trim() : null,
        ContextUser: params.ContextUser ?? hostUser,
      });
      if ('ErrorMessage' in persistedCheck) {
        const cancelled = await SyncLinkedCoreMeetingOnBookingChange({
          CoreMeetingID: created.ProviderMeetingID,
          BookingID: params.BookingID ?? null,
          OrganizerUserID: hostUser.ID,
          AllowUnlinkedProvisionedRoom: true,
          Operation: 'Cancel',
          ContextUser: params.ContextUser ?? hostUser,
          Provider: md,
        });
        const cancelNote = cancelled
          ? 'room cancelled.'
          : 'room cancellation FAILED — manual cleanup required.';
        return {
          Success: false,
          CoreMeetingID: null,
          JoinUrl: null,
          DialInDetails: null,
          ErrorMessage: `${persistedCheck.ErrorMessage} (${cancelNote})`,
        };
      }
    }

    return {
      Success: true,
      CoreMeetingID: created.ProviderMeetingID,
      JoinUrl: created.JoinURL,
      DialInDetails: created.DialInDetails,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    LogError(`ProvisionMJMeetRoomForBooking failed: ${message}`);
    return {
      Success: false,
      CoreMeetingID: null,
      JoinUrl: null,
      DialInDetails: null,
      ErrorMessage: message,
    };
  }
}

async function verifyPersistedProvisionedMeetingControls(params: {
  Provider: IMetadataProvider;
  CoreMeetingID: string;
  JoinUrl: string | null;
  IsPublicBooking: boolean;
  ExpectedSourceEntityID: string | null;
  ExpectedSourceRecordID: string | null;
  ContextUser: UserInfo;
}): Promise<{ Verified: true } | { Verified: false; ErrorMessage: string }> {
  try {
    const rv = RunView.FromMetadataProvider(params.Provider);
    const res = await rv.RunView<{
      AccessPolicy?: string | null;
      WaitingRoomEnabled?: boolean | number | null;
      JoinCode?: string | null;
      SourceEntityID?: string | null;
      SourceRecordID?: string | null;
    }>(
      {
        EntityName: CORE_MEETINGS_ENTITY_NAME,
        ExtraFilter: `ID='${EscapeSQLString(params.CoreMeetingID)}'`,
        Fields: ['AccessPolicy', 'WaitingRoomEnabled', 'JoinCode', 'SourceEntityID', 'SourceRecordID'],
        MaxRows: 1,
        ResultType: 'simple',
        BypassCache: true,
      },
      params.ContextUser,
    );
    if (!res.Success || res.Results.length === 0) {
      return {
        Verified: false,
        ErrorMessage: `Failed verifying persisted controls on provisioned room '${params.CoreMeetingID}': ${
          res.ErrorMessage ?? 'meeting row not readable'
        }.`,
      };
    }
    const row = res.Results[0]!;
    // R6-M2: Verify persisted JoinCode matches the published JoinUrl so create-suppressed JoinCode never yields a dead link.
    const persistedJoinCode = row.JoinCode?.trim() ?? '';
    const urlJoinCode = ExtractMJMeetJoinCodeFromUrl(params.JoinUrl);
    if (!persistedJoinCode || !urlJoinCode || persistedJoinCode.toLowerCase() !== urlJoinCode.toLowerCase()) {
      return {
        Verified: false,
        ErrorMessage: `Provisioned room '${params.CoreMeetingID}' persisted without a matching JoinCode for '${params.JoinUrl ?? 'null'}'`,
      };
    }
    // R6-M2: When BookingID was known at creation time, verify SourceEntityID/SourceRecordID persisted so cancel/reschedule can locate the room.
    if (params.ExpectedSourceEntityID && params.ExpectedSourceRecordID) {
      if (
        !row.SourceEntityID ||
        !row.SourceRecordID ||
        !UUIDsEqual(row.SourceEntityID, params.ExpectedSourceEntityID) ||
        !UUIDsEqual(row.SourceRecordID, params.ExpectedSourceRecordID)
      ) {
        return {
          Verified: false,
          ErrorMessage: `Provisioned room '${params.CoreMeetingID}' persisted without expected booking provenance (SourceEntityID/SourceRecordID)`,
        };
      }
    }
    // R5-H1: Public booking rooms MUST persist AccessPolicy='Open' AND WaitingRoomEnabled=true.
    if (params.IsPublicBooking) {
      const waitingRoomOn = row.WaitingRoomEnabled === true || row.WaitingRoomEnabled === 1;
      if (row.AccessPolicy !== 'Open' || !waitingRoomOn) {
        return {
          Verified: false,
          ErrorMessage: `Public booking room '${params.CoreMeetingID}' persisted without required admission controls (AccessPolicy='${String(
            row.AccessPolicy ?? '',
          )}', WaitingRoomEnabled=${String(row.WaitingRoomEnabled ?? false)})`,
        };
      }
    }
    return { Verified: true };
  } catch (err) {
    return {
      Verified: false,
      ErrorMessage: `Failed verifying persisted controls on provisioned room '${params.CoreMeetingID}': ${
        err instanceof Error ? err.message : String(err)
      }.`,
    };
  }
}

/**
 * Stamps `SourceEntityID` / `SourceRecordID` on a Core `MJ: Meetings` row after a direct booking
 * commits its new primary key. Verifies organizer ownership before mutating.
 */
export async function LinkCoreMeetingToBookingSource(
  coreMeetingID: string,
  bookingID: string,
  organizerUserID: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  try {
    const bookingEntity = provider.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
    if (!bookingEntity?.ID) {
      return;
    }
    const meeting = await provider.GetEntityObject<MJMeetingEntity>(CORE_MEETINGS_ENTITY_NAME, contextUser);
    if (!(await meeting.Load(coreMeetingID))) {
      return;
    }
    if (!UUIDsEqual(meeting.HostUserID, organizerUserID)) {
      LogError(`LinkCoreMeetingToBookingSource: refusing to link meeting '${coreMeetingID}' whose HostUserID does not match organizer '${organizerUserID}'.`);
      return;
    }
    if (meeting.SourceEntityID || meeting.SourceRecordID) {
      if (
        !meeting.SourceEntityID ||
        !meeting.SourceRecordID ||
        !UUIDsEqual(meeting.SourceEntityID, bookingEntity.ID) ||
        !UUIDsEqual(meeting.SourceRecordID, bookingID)
      ) {
        LogError(
          `LinkCoreMeetingToBookingSource: refusing to overwrite partial/foreign provenance on meeting '${coreMeetingID}'.`,
        );
      }
      return;
    }
    meeting.SourceEntityID = bookingEntity.ID;
    meeting.SourceRecordID = bookingID;
    if (!(await meeting.Save())) {
      LogError(`LinkCoreMeetingToBookingSource: failed saving link on MJ: Meetings '${coreMeetingID}': ${meeting.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  } catch (err) {
    LogError(`LinkCoreMeetingToBookingSource failed for meeting '${coreMeetingID}': ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Synchronizes a verified Core `MJ: Meetings` room when a scheduling booking rolls back, cancels,
 * or reschedules. Validates organizer ownership, complete source provenance (or unlinked freshly
 * allocated room during rollback compensation), authoritative join-code binding when available,
 * and fails closed on ambiguous provenance matches.
 */
export async function SyncLinkedCoreMeetingOnBookingChange(params: {
  CoreMeetingID?: string | null;
  BookingID?: string | null;
  OrganizerUserID: string;
  ExpectedConferenceURL?: string | null;
  AllowUnlinkedProvisionedRoom?: boolean;
  Operation: 'Cancel' | 'Reschedule';
  NewStartAt?: Date;
  NewEndAt?: Date;
  ContextUser: UserInfo;
  Provider: IMetadataProvider;
}): Promise<boolean> {
  try {
    const meeting = await findVerifiedLinkedCoreMeeting(params);
    if (!meeting) {
      return false;
    }
    if (params.Operation === 'Cancel') {
      if (meeting.Status === 'Cancelled') {
        return true;
      }
      meeting.Status = 'Cancelled';
    } else if (params.NewStartAt && params.NewEndAt) {
      meeting.ScheduledStartAt = params.NewStartAt;
      meeting.ScheduledEndAt = params.NewEndAt;
    } else {
      return false;
    }
    if (!(await meeting.Save())) {
      LogError(`SyncLinkedCoreMeetingOnBookingChange (${params.Operation}) failed for meeting '${meeting.ID}': ${meeting.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      return false;
    }
    return true;
  } catch (err) {
    LogError(`SyncLinkedCoreMeetingOnBookingChange (${params.Operation}) threw: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * Idempotently writes or updates an `MJ: Calendar Event Links` row pointing from the committed
 * `MJ: Scheduling Bookings` record to the external calendar event with its canonical `ICalUID`.
 * Refuses synthetic fallback IDs (`mj-pending-*` or `ExternalEventCreated === false`).
 */
/**
 * Read-only verified lookup of the Core `MJ: Meetings.ID` linked to a booking (used for idempotent replay).
 */
export async function FindVerifiedLinkedCoreMeetingID(params: {
  BookingID: string;
  OrganizerUserID: string;
  ExpectedConferenceURL?: string | null;
  ContextUser: UserInfo;
  Provider: IMetadataProvider;
}): Promise<string | null> {
  try {
    const meeting = await findVerifiedLinkedCoreMeeting({
      BookingID: params.BookingID,
      OrganizerUserID: params.OrganizerUserID,
      ExpectedConferenceURL: params.ExpectedConferenceURL,
      ContextUser: params.ContextUser,
      Provider: params.Provider,
    });
    return meeting?.ID ?? null;
  } catch {
    return null;
  }
}

/**
 * Upserts a canonical `MJ: Calendar Event Links` row for a scheduling booking with its RFC 5545
 * `ICalUID`, enabling Inbox Calendar and downstream `ICalUID`-deduped syncs to correlate seamlessly.
 * Refuses to attach synthetic/pending (`mj-pending-*` / `mj-evt-*`) identifiers or uncreated external events.
 */
export async function UpsertBookingCalendarEventLink(
  params: UpsertBookingCalendarEventLinkParams,
): Promise<string | null> {
  const externalEventID = params.ExternalEventID?.trim();
  const accountIdentifier = params.Account?.AccountIdentifier?.trim();
  if (!externalEventID || !accountIdentifier) {
    return null;
  }
  if (params.ExternalEventCreated === false || IsSyntheticPendingCalendarEventID(externalEventID)) {
    return null;
  }

  try {
    const providerInfo = await resolveActiveCommunicationProviderRow(
      params.CommunicationProviderName?.trim() || null,
      params.Account?.ProviderKey,
      params.Provider,
      params.ContextUser,
    );
    if (!providerInfo) {
      return null;
    }

    // R3-H3: Only delegate to CalendarEventLinks.AttachExistingEvent when global CommunicationEngine's
    // cached provider row matches this connection's exact CommunicationProviderID; otherwise persist
    // directly on params.Provider so cross-database CommunicationProviderID bleed is impossible.
    const engineRow = CommunicationEngine.Instance.Loaded
      ? CommunicationEngine.Instance.Providers.find(
          (p) => p.Name.trim().toLowerCase() === providerInfo.Name.trim().toLowerCase(),
        )
      : undefined;
    const globalMatchesProviderRow =
      !providerInfo.ID || (engineRow && UUIDsEqual(engineRow.ID, providerInfo.ID));

    if (globalMatchesProviderRow) {
      const links = new CalendarEventLinks(params.Provider);
      const attached = await links.AttachExistingEvent(
        {
          ProviderName: providerInfo.Name,
          Target: {
            Identifier: accountIdentifier,
            CalendarID: params.Account?.CalendarID?.trim() || undefined,
          },
          ExternalEventID: externalEventID,
          ICalUID: params.ICalUID ?? null,
          EntityName: SCHEDULING_BOOKINGS_ENTITY_NAME,
          RecordKey: CompositeKey.FromID(params.BookingID), // first-pk-ok: literal MJ core entity 'MJ: Scheduling Bookings'
          VerifyWithProvider: false,
        },
        params.ContextUser,
      );
      if (!attached.Success || !attached.Link) {
        LogError(`UpsertBookingCalendarEventLink failed for booking '${params.BookingID}': ${attached.ErrorMessage ?? 'unknown error'}`);
        return null;
      }

      const link = attached.Link;
      if (params.ICalUID && link.ICalUID !== params.ICalUID) {
        link.ICalUID = params.ICalUID;
        link.LastSyncedAt = new Date();
        if (!(await link.Save())) {
          LogError(`UpsertBookingCalendarEventLink: updating ICalUID on link '${link.ID}' failed: ${link.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          return null;
        }
      }
      return link.ID;
    }

    return await upsertBookingCalendarEventLinkDirectOnProvider({
      Provider: params.Provider,
      ContextUser: params.ContextUser,
      CommunicationProviderID: providerInfo.ID,
      AccountIdentifier: accountIdentifier,
      CalendarID: params.Account?.CalendarID?.trim() || null,
      ExternalEventID: externalEventID,
      ICalUID: params.ICalUID ?? null,
      BookingID: params.BookingID,
    });
  } catch (err) {
    LogError(`UpsertBookingCalendarEventLink threw for booking '${params.BookingID}': ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function resolveActiveCommunicationProviderRow(
  explicitName: string | null,
  providerKey: string | undefined,
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<{ ID: string | null; Name: string } | null> {
  const candidates = explicitName ? [explicitName] : GetCommunicationProviderCandidatesForKey(providerKey);
  if (candidates.length === 0) {
    return null;
  }
  if (typeof RunView.FromMetadataProvider === 'function') {
    const escapedList = candidates.map((c) => `'${EscapeSQLString(c)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Name: string; Status: string }>(
      {
        EntityName: COMMUNICATION_PROVIDERS_ENTITY_NAME,
        ExtraFilter: `Name IN (${escapedList}) AND Status='Active'`,
        Fields: ['ID', 'Name', 'Status'],
        ResultType: 'simple',
        BypassCache: true,
      },
      contextUser,
    );
    if (res.Success && res.Results.length > 0) {
      for (const candidate of candidates) {
        const hit = res.Results.find((r) => r.Name.trim().toLowerCase() === candidate.trim().toLowerCase());
        if (hit) {
          return { ID: hit.ID, Name: hit.Name };
        }
      }
      return null;
    }
    // Only allow explicitName pass-through in isolated unit-test doubles where no DB rows are stubbed
    if (explicitName && res.Success && res.Results.length === 0 && !provider.EntityByName?.(COMMUNICATION_PROVIDERS_ENTITY_NAME)) {
      return { ID: null, Name: explicitName };
    }
    return null;
  }
  return explicitName ? { ID: null, Name: explicitName } : null;
}

async function upsertBookingCalendarEventLinkDirectOnProvider(params: {
  Provider: IMetadataProvider;
  ContextUser: UserInfo;
  CommunicationProviderID: string | null;
  AccountIdentifier: string;
  CalendarID: string | null;
  ExternalEventID: string;
  ICalUID: string | null;
  BookingID: string;
}): Promise<string | null> {
  const bookingEntity = params.Provider.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
  if (!bookingEntity?.ID || !params.CommunicationProviderID) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(params.Provider);
  const existing = await rv.RunView<MJCalendarEventLinkEntity>(
    {
      EntityName: CALENDAR_EVENT_LINKS_ENTITY_NAME,
      ExtraFilter: `EntityID='${EscapeSQLString(bookingEntity.ID)}' AND RecordID='${EscapeSQLString(params.BookingID)}' AND ExternalEventID='${EscapeSQLString(params.ExternalEventID)}' AND Status='Active'`,
      MaxRows: 1,
      ResultType: 'entity_object',
      BypassCache: true,
    },
    params.ContextUser,
  );
  let link: MJCalendarEventLinkEntity;
  if (existing.Success && existing.Results.length > 0) {
    link = existing.Results[0]!;
  } else {
    link = await params.Provider.GetEntityObject<MJCalendarEventLinkEntity>(
      CALENDAR_EVENT_LINKS_ENTITY_NAME,
      params.ContextUser,
    );
    link.NewRecord();
    link.EntityID = bookingEntity.ID;
    link.RecordID = params.BookingID;
    link.CommunicationProviderID = params.CommunicationProviderID;
    link.AccountIdentifier = params.AccountIdentifier;
    link.CalendarID = params.CalendarID;
    link.ExternalEventID = params.ExternalEventID;
    link.Status = 'Active';
  }
  if (params.ICalUID) {
    link.ICalUID = params.ICalUID;
  }
  link.LastSyncedAt = new Date();
  if (!(await link.Save())) {
    LogError(
      `UpsertBookingCalendarEventLink (direct) failed for booking '${params.BookingID}': ${link.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    return null;
  }
  return link.ID;
}

/**
 * Finds the unique active `MJ: Calendar Event Links.ID` for a booking (fails closed on ambiguity).
 */
export async function FindActiveBookingCalendarEventLinkID(
  bookingID: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  externalEventID?: string | null,
): Promise<string | null> {
  try {
    const bookingEntity = provider.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
    if (!bookingEntity?.ID) {
      return null;
    }
    const predicates = [
      `EntityID='${EscapeSQLString(bookingEntity.ID)}'`,
      `RecordID='${EscapeSQLString(bookingID)}'`,
      `Status='Active'`,
    ];
    if (externalEventID && !IsSyntheticPendingCalendarEventID(externalEventID)) {
      predicates.push(`ExternalEventID='${EscapeSQLString(externalEventID.trim())}'`);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: CALENDAR_EVENT_LINKS_ENTITY_NAME,
        ExtraFilter: predicates.join(' AND '),
        Fields: ['ID'],
        MaxRows: 2,
        ResultType: 'simple',
        BypassCache: true,
      },
      contextUser,
    );
    if (!res.Success || res.Results.length !== 1) {
      return null;
    }
    return res.Results[0]?.ID ?? null;
  } catch {
    return null;
  }
}

/**
 * Updates the unique matching active `MJ: Calendar Event Links` row for a rescheduled or cancelled booking.
 * Filters by `ExternalEventID` when available and fails closed on ambiguity (> 1 matching active link).
 * Returns the saved link ID ONLY when persistence succeeded; returns `null` if no unique link exists or save failed.
 */
export async function SyncBookingCalendarEventLinkOnChange(params: {
  BookingID: string;
  ExternalEventID?: string | null;
  Operation: 'Cancel' | 'Reschedule';
  ContextUser: UserInfo;
  Provider: IMetadataProvider;
}): Promise<string | null> {
  try {
    const bookingEntity = params.Provider.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
    if (!bookingEntity?.ID) {
      return null;
    }
    const predicates = [
      `EntityID='${EscapeSQLString(bookingEntity.ID)}'`,
      `RecordID='${EscapeSQLString(params.BookingID)}'`,
      `Status='Active'`,
    ];
    if (params.ExternalEventID && !IsSyntheticPendingCalendarEventID(params.ExternalEventID)) {
      predicates.push(`ExternalEventID='${EscapeSQLString(params.ExternalEventID.trim())}'`);
    }
    const rv = RunView.FromMetadataProvider(params.Provider);
    const res = await rv.RunView<MJCalendarEventLinkEntity>(
      {
        EntityName: CALENDAR_EVENT_LINKS_ENTITY_NAME,
        ExtraFilter: predicates.join(' AND '),
        MaxRows: 2,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      params.ContextUser,
    );
    if (!res.Success || res.Results.length === 0) {
      return null;
    }
    if (res.Results.length > 1) {
      LogError(
        `SyncBookingCalendarEventLinkOnChange (${params.Operation}): ambiguous active calendar links (${res.Results.length} rows) for booking '${params.BookingID}'; failing closed.`,
      );
      return null;
    }
    const link = res.Results[0]!;
    if (params.Operation === 'Cancel') {
      link.Status = 'Cancelled';
    }
    link.LastSyncedAt = new Date();
    if (await link.Save()) {
      return link.ID;
    }
    LogError(
      `SyncBookingCalendarEventLinkOnChange (${params.Operation}) failed for link '${link.ID}': ${link.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    return null;
  } catch (err) {
    LogError(`SyncBookingCalendarEventLinkOnChange (${params.Operation}) threw: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Loads the active `MJMeet` row directly from `md` (provider-scoped, zero cross-database singleton bleed).
 */
async function loadActiveMJMeetProviderForConnection(
  md: IMetadataProvider,
  contextUser: UserInfo,
): Promise<MJMeetingProviderEntity | null> {
  const rv = RunView.FromMetadataProvider(md);
  const res = await rv.RunView<MJMeetingProviderEntity>(
    {
      EntityName: MEETING_PROVIDERS_ENTITY_NAME,
      ExtraFilter: `Code = '${MJ_MEET_PROVIDER_CODE}' AND IsActive = 1`,
      MaxRows: 1,
      ResultType: 'entity_object',
      BypassCache: true,
    },
    contextUser,
  );
  if (!res.Success || res.Results.length === 0) {
    return null;
  }
  return res.Results[0]!;
}

function parseProviderPublicBaseUrl(defaultConfiguration: string | null | undefined): string | null {
  if (!defaultConfiguration?.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(defaultConfiguration) as { publicBaseUrl?: unknown };
    return typeof parsed?.publicBaseUrl === 'string' && parsed.publicBaseUrl.trim().length > 0
      ? parsed.publicBaseUrl.trim()
      : null;
  } catch {
    return null;
  }
}

async function findVerifiedLinkedCoreMeeting(params: {
  CoreMeetingID?: string | null;
  BookingID?: string | null;
  OrganizerUserID: string;
  ExpectedConferenceURL?: string | null;
  AllowUnlinkedProvisionedRoom?: boolean;
  ContextUser: UserInfo;
  Provider: IMetadataProvider;
}): Promise<MJMeetingEntity | null> {
  const bookingEntity = params.Provider.EntityByName(SCHEDULING_BOOKINGS_ENTITY_NAME);
  const expectedJoinCode = ExtractMJMeetJoinCodeFromUrl(params.ExpectedConferenceURL);

  if (params.CoreMeetingID?.trim()) {
    const direct = await params.Provider.GetEntityObject<MJMeetingEntity>(CORE_MEETINGS_ENTITY_NAME, params.ContextUser);
    if (!(await direct.Load(params.CoreMeetingID.trim()))) {
      return null;
    }
    if (!UUIDsEqual(direct.HostUserID, params.OrganizerUserID)) {
      LogError(`findVerifiedLinkedCoreMeeting: refusing mutation on meeting '${direct.ID}' (HostUserID mismatch).`);
      return null;
    }
    // R7-M2: During freshly-provisioned room compensation (AllowUnlinkedProvisionedRoom=true), allow cancellation
    // when provenance is absent OR partially/fully matches this booking (still refusing any foreign entity/record!).
    if (params.AllowUnlinkedProvisionedRoom) {
      const entityCompatible =
        !direct.SourceEntityID || Boolean(bookingEntity?.ID && UUIDsEqual(direct.SourceEntityID, bookingEntity.ID));
      const recordCompatible =
        !direct.SourceRecordID || Boolean(params.BookingID?.trim() && UUIDsEqual(direct.SourceRecordID, params.BookingID.trim()));
      if (entityCompatible && recordCompatible) {
        return direct;
      }
      LogError(
        `findVerifiedLinkedCoreMeeting: refusing compensation mutation on meeting '${direct.ID}' (foreign booking provenance).`,
      );
      return null;
    }
    if (!bookingEntity?.ID || !params.BookingID?.trim()) {
      LogError(`findVerifiedLinkedCoreMeeting: refusing direct mutation on meeting '${direct.ID}' without verified booking provenance.`);
      return null;
    }
    if (
      !direct.SourceEntityID ||
      !direct.SourceRecordID ||
      !UUIDsEqual(direct.SourceEntityID, bookingEntity.ID) ||
      !UUIDsEqual(direct.SourceRecordID, params.BookingID.trim())
    ) {
      LogError(
        `findVerifiedLinkedCoreMeeting: refusing mutation on meeting '${direct.ID}' (complete SourceEntityID/SourceRecordID provenance mismatch).`,
      );
      return null;
    }
    return direct;
  }

  if (!params.BookingID?.trim() || !bookingEntity?.ID) {
    return null;
  }

  const predicates = [
    `SourceEntityID='${EscapeSQLString(bookingEntity.ID)}'`,
    `SourceRecordID='${EscapeSQLString(params.BookingID.trim())}'`,
    `HostUserID='${EscapeSQLString(params.OrganizerUserID)}'`,
  ];
  if (expectedJoinCode) {
    predicates.push(`JoinCode='${EscapeSQLString(expectedJoinCode)}'`);
  }

  const rv = RunView.FromMetadataProvider(params.Provider);
  const res = await rv.RunView<MJMeetingEntity>(
    {
      EntityName: CORE_MEETINGS_ENTITY_NAME,
      ExtraFilter: predicates.join(' AND '),
      MaxRows: 2,
      ResultType: 'entity_object',
      BypassCache: true,
    },
    params.ContextUser,
  );
  if (!res.Success || res.Results.length === 0) {
    return null;
  }
  if (res.Results.length > 1) {
    LogError(`findVerifiedLinkedCoreMeeting: ambiguous room match (${res.Results.length} rows) for booking '${params.BookingID}'; failing closed.`);
    return null;
  }
  const match = res.Results[0]!;
  if (!UUIDsEqual(match.HostUserID, params.OrganizerUserID)) {
    LogError(`findVerifiedLinkedCoreMeeting: refusing mutation on meeting '${match.ID}' (HostUserID verification failed).`);
    return null;
  }
  if (expectedJoinCode && match.JoinCode?.trim().toLowerCase() !== expectedJoinCode.toLowerCase()) {
    LogError(`findVerifiedLinkedCoreMeeting: refusing mutation on meeting '${match.ID}' (JoinCode mismatch).`);
    return null;
  }
  return match;
}
