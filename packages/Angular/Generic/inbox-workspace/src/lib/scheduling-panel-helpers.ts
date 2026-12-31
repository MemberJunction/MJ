import {
  EscapeSQLString,
  GroupByUUID,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
} from '@memberjunction/global';
import type {
  InboxGetUnifiedAvailabilityOutput,
  InboxListChannelsOutput,
  MJCalendarAvailabilityAccountEntity,
  MJSchedulingEventTypeEntity,
} from '@memberjunction/core-entities';
import {
  FormatHostLocalDate,
  IsValidIanaTimeZone,
  type BookingEventTypePublicView,
  type BookingWidgetModel,
  type SchedulingAccountModel,
  type SchedulingParticipantLane,
  type SchedulingSlotCandidate,
  type TeamSchedulerModel,
} from '@memberjunction/scheduling-core';

/** Fallback IANA timezone when browser/runtime timezone cannot be determined. */
export const DEFAULT_SCHEDULING_TIMEZONE = 'America/Chicago';

/** Default meeting duration in minutes for Team Scheduler availability queries. */
export const DEFAULT_MEETING_DURATION_MINUTES = 30; // Standard 30-minute default meeting duration

/** Default horizon in days when fetching real preview slots for a Booking Link. */
export const BOOKING_PREVIEW_HORIZON_DAYS = 14; // Two-week preview window balances UX and query cost

/** Allowed URL slug regex matching BookingEdgeRouter's strict public slug validation. */
export const BOOKING_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Lightweight projection of an active MJ User returned by FLS-respecting RunView search. */
export interface SchedulingColleagueSummary {
  ID: string;
  Name: string;
  Email: string;
}

/** A real connected Microsoft/Google account discovered from Inbox channels that can be enabled for unified availability. */
export interface DiscoverableCalendarAccount {
  ProviderKey: MJCalendarAvailabilityAccountEntity['ProviderKey'];
  AccountIdentifier: string;
  DisplayName: string;
  SourceLabel: string;
}

/** Form draft model for creating a new real MJ: Scheduling Event Types record. */
export interface NewBookingLinkDraft {
  Name: string;
  ProfileSlug: string;
  EventSlug: string;
  Description: string;
  DurationMinutes: number;
  HostMode: MJSchedulingEventTypeEntity['HostMode'];
  LocationMode: MJSchedulingEventTypeEntity['LocationMode'];
}

/** Safely resolves the browser's IANA timezone, falling back to America/Chicago. */
export function ResolveLocalTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && IsValidIanaTimeZone(tz)) {
      return tz;
    }
  } catch {
    // Non-browser test environments may omit resolvedOptions().timeZone
  }
  return DEFAULT_SCHEDULING_TIMEZONE;
}

/** Returns today's YYYY-MM-DD local date string in the given IANA timezone. */
export function FormatTodayIsoDate(timeZone: string, nowMs: number = Date.now()): string {
  const safeTz = IsValidIanaTimeZone(timeZone) ? timeZone : DEFAULT_SCHEDULING_TIMEZONE;
  return FormatHostLocalDate(nowMs, safeTz);
}

/** Shifts a YYYY-MM-DD calendar date by `deltaDays` (UTC-anchored arithmetic, DST-safe). */
export function ShiftIsoDate(dateIso: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!match) {
    return dateIso;
  }
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Computes 1-2 uppercase initials from a display name or email address. */
export function ComputeDisplayInitials(nameOrEmail: string): string {
  const trimmed = nameOrEmail.trim();
  if (!trimmed) {
    return 'U';
  }
  const base = trimmed.includes('@') ? trimmed.split('@')[0] ?? trimmed : trimmed;
  const parts = base.split(/[\s._-]+/).filter((p) => p.length > 0);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
  }
  return base.slice(0, 2).toUpperCase();
}

/** Sanitizes free text into a BookingEdgeRouter-compatible lowercase URL slug. */
export function SanitizeBookingSlug(raw: string): string {
  const collapsed = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed.charCodeAt(start) === 45) {
    start++;
  }
  while (end > start && collapsed.charCodeAt(end - 1) === 45) {
    end--;
  }
  return collapsed.slice(start, end).slice(0, 64);
}

/** Derives a default profile slug preferring the user's display name, falling back to email local-part. */
export function DeriveDefaultProfileSlug(name?: string | null, email?: string | null): string {
  if (name) {
    const fromName = SanitizeBookingSlug(name);
    if (BOOKING_SLUG_REGEX.test(fromName)) {
      return fromName;
    }
  }
  if (email && email.includes('@')) {
    const localPart = SanitizeBookingSlug(email.split('@')[0] ?? '');
    if (BOOKING_SLUG_REGEX.test(localPart)) {
      return localPart;
    }
  }
  return 'me';
}

/** Escapes a SQL string literal for use inside a LIKE '...' ESCAPE '\\' predicate. */
export function EscapeSqlLikePattern(raw: string): string {
  const escapedWildcards = raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
  return EscapeSQLString(escapedWildcards);
}

/** Normalizes a raw provider key into the strongly typed MJCalendarAvailabilityAccountEntity['ProviderKey'] union. */
export function NormalizeAvailabilityProviderKey(
  raw: string,
): MJCalendarAvailabilityAccountEntity['ProviderKey'] {
  const lower = raw.trim().toLowerCase();
  if (lower === 'msgraph' || lower.includes('microsoft') || lower.includes('outlook') || lower.includes('graph')) {
    return 'MSGraph';
  }
  if (lower === 'google' || lower.includes('gmail')) {
    return 'Google';
  }
  if (lower === 'caldav') {
    return 'CalDAV';
  }
  return 'LocalJson';
}

/** Normalizes a raw health status string into MJCalendarAvailabilityAccountEntity['HealthStatus']. */
export function NormalizeAccountHealthStatus(
  raw: string,
): MJCalendarAvailabilityAccountEntity['HealthStatus'] {
  switch (raw) {
    case 'Healthy':
    case 'Stale':
    case 'TokenExpired':
    case 'Error':
      return raw;
    default:
      return 'Healthy';
  }
}

/** Normalizes a raw busy block status string into a valid SchedulingParticipantLane block status. */
export function NormalizeBusyBlockStatus(
  raw: string,
): 'Busy' | 'Tentative' | 'OOO' | 'Unverified' | 'External' {
  switch (raw) {
    case 'Tentative':
    case 'OOO':
    case 'Unverified':
    case 'External':
      return raw;
    default:
      return 'Busy';
  }
}

/** Normalizes a raw availability scope string into MJCalendarAvailabilityAccountEntity['AvailabilityScope']. */
export function NormalizeAvailabilityScope(
  raw: string,
): MJCalendarAvailabilityAccountEntity['AvailabilityScope'] {
  switch (raw) {
    case 'PublicOnly':
    case 'OwnerOnly':
    case 'Both':
      return raw;
    default:
      return 'Both';
  }
}

/** Maps a LocationMode value to a concise human-readable label for BookingWidgetController. */
export function FormatLocationModeLabel(
  mode: MJSchedulingEventTypeEntity['LocationMode'],
  details?: string | null,
): string {
  if (details && details.trim().length > 0) {
    return details.trim();
  }
  switch (mode) {
    case 'Teams':
      return 'Microsoft Teams';
    case 'GoogleMeet':
      return 'Google Meet';
    case 'MJMeet':
      return 'MJ Meet';
    case 'InPerson':
      return 'In-Person Meeting';
    case 'Phone':
      return 'Phone Call';
    case 'Custom':
      return 'Custom Location';
    case 'AutoConference':
    default:
      return 'Video Conference (Auto)';
  }
}

/** Parses AllowedDurationsJSON safely, falling back to [defaultDurationMinutes]. */
export function ParseAllowedDurations(
  json: string | null | undefined,
  defaultDurationMinutes: number,
): number[] {
  if (!json) {
    return [defaultDurationMinutes];
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      const nums = parsed
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n >= 5 && n <= 480);
      if (nums.length > 0) {
        return nums;
      }
    }
  } catch {
    // Fall back to default duration when JSON is malformed
  }
  return [defaultDurationMinutes];
}

/** Parses InlineQuestionsJSON safely for BookingWidgetController. */
export function ParseInlineQuestions(
  json: string | null | undefined,
): BookingEventTypePublicView['InlineQuestions'] {
  if (!json) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const items: BookingEventTypePublicView['InlineQuestions'] = [];
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') {
        continue;
      }
      const rec = raw as Record<string, unknown>;
      const key = typeof rec['Key'] === 'string' ? rec['Key'].trim() : '';
      const label = typeof rec['Label'] === 'string' ? rec['Label'].trim() : '';
      if (!key || !label) {
        continue;
      }
      const kind = rec['Kind'] === 'select' ? 'select' : 'text';
      const options = Array.isArray(rec['Options'])
        ? rec['Options']
            .filter((o): o is { Value: string; Label: string } =>
              Boolean(o && typeof o === 'object' && typeof (o as Record<string, unknown>)['Value'] === 'string'),
            )
            .map((o) => ({ Value: String(o.Value), Label: String(o.Label ?? o.Value) }))
        : undefined;
      items.push({
        Key: key,
        Label: label,
        Kind: kind,
        Required: Boolean(rec['Required']),
        Options: options,
        DefaultValue: typeof rec['DefaultValue'] === 'string' ? rec['DefaultValue'] : undefined,
      });
    }
    return items;
  } catch {
    return [];
  }
}

/** Builds a pure TeamSchedulerModel strictly from live server InboxGetUnifiedAvailabilityOutput. */
export function BuildLiveTeamSchedulerModel(params: {
  Output: InboxGetUnifiedAvailabilityOutput;
  OwnerUserID: string;
  OwnerDisplayName: string;
  OwnerEmail: string;
  SelectedColleagues: readonly SchedulingColleagueSummary[];
  DurationMinutes: number;
  SelectedSlotIndex: number;
  StatusMessage: string | null;
  IsDispatching: boolean;
}): TeamSchedulerModel {
  const accentOrder: Array<'brand' | 'violet' | 'success' | 'warning'> = ['brand', 'violet', 'success', 'warning'];
  const accounts: SchedulingAccountModel[] = params.Output.Accounts.map((a, idx) => ({
    ID: a.ID,
    ProviderKey: NormalizeAvailabilityProviderKey(a.ProviderKey),
    AccountIdentifier: a.AccountIdentifier,
    CalendarID: a.CalendarID,
    DisplayName: a.DisplayName,
    IncludeInFreeBusy: a.IncludeInFreeBusy,
    AvailabilityScope: NormalizeAvailabilityScope(a.AvailabilityScope),
    ConflictCheckOnly: a.ConflictCheckOnly,
    IsDefaultWriteTarget: a.IsDefaultWriteTarget,
    BlockTentative: true,
    BlockWorkingElsewhere: false,
    HealthStatus: NormalizeAccountHealthStatus(a.HealthStatus),
    LastSyncedAtIso: a.LastSyncedAtIso,
    AccentToken: accentOrder[idx % accentOrder.length],
  }));

  const blocksByUser = GroupByUUID(params.Output.BusyBlocks, (b) => b.UserID);
  const ownerBlocks = (blocksByUser.Get(params.OwnerUserID) ?? []).map((b, idx) => ({
    StartIso: b.StartIso,
    EndIso: b.EndIso,
    Status: NormalizeBusyBlockStatus(b.Status),
    Scope: NormalizeAvailabilityScope(b.Scope),
    OwnerLabel: b.Status === 'OOO' ? 'Out of Office' : b.Status === 'Tentative' ? 'Tentative' : `Busy Window ${idx + 1}`,
    ColleagueLabel: 'Busy',
  }));

  const activeCount = accounts.filter((a) => a.IncludeInFreeBusy).length;
  const participants: SchedulingParticipantLane[] = [
    {
      ParticipantID: params.OwnerUserID,
      DisplayName: params.OwnerDisplayName,
      Initials: ComputeDisplayInitials(params.OwnerDisplayName || params.OwnerEmail),
      Subtitle: `${activeCount} opted-in ${activeCount === 1 ? 'calendar' : 'calendars'}`,
      IsOwner: true,
      IsExternal: false,
      AvatarTone: 'brand',
      Blocks: ownerBlocks,
    },
  ];

  const colleagueTones: Array<'violet' | 'success' | 'neutral'> = ['violet', 'success', 'neutral'];
  params.SelectedColleagues.forEach((colleague, idx) => {
    const blocks = (blocksByUser.Get(colleague.ID) ?? []).map((b) => ({
      StartIso: b.StartIso,
      EndIso: b.EndIso,
      Status: NormalizeBusyBlockStatus(b.Status),
      Scope: NormalizeAvailabilityScope(b.Scope),
      OwnerLabel: 'Busy',
      ColleagueLabel: 'Busy',
    }));
    participants.push({
      ParticipantID: colleague.ID,
      DisplayName: colleague.Name,
      Initials: ComputeDisplayInitials(colleague.Name || colleague.Email),
      Subtitle: colleague.Email || 'Consented Colleague',
      IsOwner: false,
      IsExternal: false,
      AvatarTone: colleagueTones[idx % colleagueTones.length] ?? 'violet',
      Blocks: blocks,
    });
  });

  const allHostIds = [params.OwnerUserID, ...params.SelectedColleagues.map((c) => c.ID)];
  const slots: SchedulingSlotCandidate[] = params.Output.RecommendedSlots.map((s) => ({
    StartIso: s.StartIso,
    EndIso: s.EndIso,
    StartMs: Date.parse(s.StartIso),
    EndMs: Date.parse(s.EndIso),
    DurationMinutes: s.DurationMinutes,
    Score: s.Score,
    Label: s.Label,
    Note: s.Note,
    EligibleHostUserIDs: allHostIds,
  }));

  const defaultWrite = accounts.find((a) => a.IsDefaultWriteTarget) ?? accounts.find((a) => !a.ConflictCheckOnly);
  const clampedIndex = slots.length > 0 ? Math.min(Math.max(0, params.SelectedSlotIndex), slots.length - 1) : 0;

  return {
    DateIso: params.Output.DateIso,
    TimeZone: params.Output.TimeZone,
    Perspective: params.Output.Perspective,
    DurationMinutes: params.DurationMinutes,
    Accounts: accounts,
    Participants: participants,
    RecommendedSlots: slots,
    SelectedSlotIndex: clampedIndex,
    WriteTargetLabel: defaultWrite
      ? `${defaultWrite.DisplayName} (${defaultWrite.AccountIdentifier})`
      : 'Default Connected Calendar',
    ShadowPreviewItems: [],
    StatusMessage: params.StatusMessage,
    IsDispatching: params.IsDispatching,
  };
}

/** Extracts real Microsoft/Google connected accounts from Inbox.ListChannels that are not yet in CalendarAvailabilityAccounts. */
export function ExtractDiscoverableCalendarAccounts(
  channelsOutput: InboxListChannelsOutput,
  existingAccounts: readonly SchedulingAccountModel[],
): DiscoverableCalendarAccount[] {
  const existingIdentifiers = new Set(existingAccounts.map((a) => a.AccountIdentifier.trim().toLowerCase()));
  const discovered: DiscoverableCalendarAccount[] = [];
  const seen = new Set<string>();

  const channelTypes = safeParseRecordArray(channelsOutput.ChannelTypesJSON);
  const channelTypeDriverById = new UUIDMap<string>();
  for (const ct of channelTypes) {
    const id = typeof ct['ID'] === 'string' ? ct['ID'] : '';
    const driver = typeof ct['DriverClass'] === 'string' ? ct['DriverClass'] : '';
    const name = typeof ct['Name'] === 'string' ? ct['Name'] : '';
    if (id) {
      channelTypeDriverById.Set(id, `${driver} ${name}`.trim());
    }
  }

  const inboxAccounts = safeParseRecordArray(channelsOutput.AccountsJSON);
  const seenUcaIds = new UUIDSet();
  for (const acc of inboxAccounts) {
    if (acc['IsActive'] === false) {
      continue;
    }
    const rawAddr =
      typeof acc['AddressOrHandle'] === 'string' && acc['AddressOrHandle'].trim()
        ? acc['AddressOrHandle'].trim()
        : typeof acc['AccountIdentifier'] === 'string'
          ? acc['AccountIdentifier'].trim()
          : '';
    if (!rawAddr || !rawAddr.includes('@')) {
      continue;
    }
    const ctId = typeof acc['ChannelTypeID'] === 'string' ? acc['ChannelTypeID'] : '';
    const driverHint = (ctId ? channelTypeDriverById.Get(ctId) : undefined) ?? '';
    const providerKey = detectCalendarProviderKey(driverHint);
    if (!providerKey) {
      continue;
    }
    const key = `${providerKey}:${rawAddr.toLowerCase()}`;
    if (existingIdentifiers.has(rawAddr.toLowerCase()) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (typeof acc['UserConnectedAccountID'] === 'string' && acc['UserConnectedAccountID']) {
      seenUcaIds.Add(acc['UserConnectedAccountID']);
    }
    const displayLabel =
      typeof acc['DisplayLabel'] === 'string' && acc['DisplayLabel'].trim()
        ? acc['DisplayLabel'].trim()
        : rawAddr;
    discovered.push({
      ProviderKey: providerKey,
      AccountIdentifier: rawAddr,
      DisplayName: displayLabel,
      SourceLabel: providerKey === 'MSGraph' ? 'Microsoft 365' : 'Google Calendar',
    });
  }

  const connectedAccounts = safeParseRecordArray(channelsOutput.ConnectedAccountsJSON);
  for (const uca of connectedAccounts) {
    const ucaId = typeof uca['ID'] === 'string' ? uca['ID'] : '';
    if (ucaId && seenUcaIds.Has(ucaId)) {
      continue;
    }
    const status = typeof uca['Status'] === 'string' ? uca['Status'] : 'Connected';
    if (status !== 'Connected' && status !== 'Active') {
      continue;
    }
    const email =
      typeof uca['ExternalEmail'] === 'string' && uca['ExternalEmail'].trim()
        ? uca['ExternalEmail'].trim()
        : typeof uca['ExternalUserEmail'] === 'string'
          ? uca['ExternalUserEmail'].trim()
          : '';
    if (!email || !email.includes('@')) {
      continue;
    }
    const hint = `${String(uca['Type'] ?? '')} ${String(uca['ProviderName'] ?? '')} ${String(uca['ProviderKey'] ?? '')} ${String(uca['Label'] ?? '')} ${String(uca['DisplayName'] ?? '')}`;
    const providerKey = detectCalendarProviderKey(hint);
    if (!providerKey) {
      continue;
    }
    const key = `${providerKey}:${email.toLowerCase()}`;
    if (existingIdentifiers.has(email.toLowerCase()) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const displayName =
      typeof uca['Label'] === 'string' && uca['Label'].trim()
        ? uca['Label'].trim()
        : typeof uca['DisplayName'] === 'string' && uca['DisplayName'].trim()
          ? uca['DisplayName'].trim()
          : email;
    discovered.push({
      ProviderKey: providerKey,
      AccountIdentifier: email,
      DisplayName: displayName,
      SourceLabel: providerKey === 'MSGraph' ? 'Microsoft 365' : 'Google Calendar',
    });
  }

  return discovered;
}

/** Builds a real BookingWidgetModel from a persisted MJSchedulingEventTypeEntity and live slot start ISOs. */
export function BuildLiveBookingWidgetModel(params: {
  EventType: MJSchedulingEventTypeEntity;
  HostDisplayName: string;
  HostEmail: string;
  InviteeTimeZone: string;
  SelectedDurationMinutes: number;
  SlotStartIsos: readonly string[];
  PreviousModel?: BookingWidgetModel | null;
}): BookingWidgetModel {
  const et = params.EventType;
  const tz = IsValidIanaTimeZone(params.InviteeTimeZone) ? params.InviteeTimeZone : DEFAULT_SCHEDULING_TIMEZONE;
  const slotsByDate: Record<string, string[]> = {};
  for (const iso of params.SlotStartIsos) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) {
      continue;
    }
    const localDate = FormatHostLocalDate(ms, tz);
    if (!slotsByDate[localDate]) {
      slotsByDate[localDate] = [];
    }
    slotsByDate[localDate]!.push(iso);
  }
  const availableDates = Object.keys(slotsByDate).sort();
  const prevDate = params.PreviousModel?.SelectedDate ?? '';
  const selectedDate =
    prevDate && slotsByDate[prevDate] && slotsByDate[prevDate]!.length > 0
      ? prevDate
      : (availableDates[0] ?? FormatTodayIsoDate(tz));
  const dateSlots = slotsByDate[selectedDate] ?? [];
  const prevSlot = params.PreviousModel?.SelectedSlotIso ?? null;
  const selectedSlotIso = prevSlot && dateSlots.includes(prevSlot) ? prevSlot : (dateSlots[0] ?? null);

  const allowedDurations = ParseAllowedDurations(et.AllowedDurationsJSON, et.DefaultDurationMinutes);
  const poolLabel =
    et.HostMode === 'Collective'
      ? 'Collective Host Pool (all required hosts verified free)'
      : et.HostMode === 'RoundRobin'
        ? 'Round-Robin Host Pool (balanced availability)'
        : `One-on-One · ${params.HostDisplayName}`;

  const eventView: BookingEventTypePublicView = {
    ProfileSlug: et.ProfileSlug,
    EventSlug: et.EventSlug,
    Name: et.Name,
    Description: et.Description ?? '',
    OrganizationLabel: 'MemberJunction Booking',
    HostMode: et.HostMode,
    HostDisplayName: params.HostDisplayName,
    HostInitials: ComputeDisplayInitials(params.HostDisplayName || params.HostEmail),
    HostRoleLabel: params.HostEmail || 'Host',
    AllowedDurations: allowedDurations,
    DefaultDurationMinutes: et.DefaultDurationMinutes,
    BufferBeforeMinutes: et.BufferBeforeMinutes,
    BufferAfterMinutes: et.BufferAfterMinutes,
    MinimumNoticeMinutes: et.MinimumNoticeMinutes,
    RollingHorizonDays: et.RollingHorizonDays,
    MaxBookingsPerDay: et.MaxBookingsPerDay,
    LocationLabel: FormatLocationModeLabel(et.LocationMode, et.LocationDetails),
    PoolSummaryLabel: poolLabel,
    VerificationPolicy: et.VerificationPolicy,
    AllowGuests: et.AllowGuests,
    MaxAdditionalGuests: et.MaxAdditionalGuests,
    LinkedFormID: et.LinkedFormID,
    InlineQuestions: ParseInlineQuestions(et.InlineQuestionsJSON),
    AvailableSlotsByDate: slotsByDate,
  };

  return {
    EventType: eventView,
    SelectedDurationMinutes: params.SelectedDurationMinutes,
    SelectedDate: selectedDate,
    InviteeTimeZone: tz,
    SelectedSlotIso: selectedSlotIso,
    EmbedMode: 'standalone',
    RiskPreviewMode: et.VerificationPolicy === 'AlwaysVerify' ? 'elevated' : 'low',
    InviteeName: params.PreviousModel?.InviteeName ?? '',
    InviteeEmail: params.PreviousModel?.InviteeEmail ?? '',
    IntakeAnswers: params.PreviousModel?.IntakeAnswers ?? {},
    OtpCode: params.PreviousModel?.OtpCode ?? '',
    HoldSecondsRemaining: null,
    ConfirmedReceipt: null,
    ErrorMessage: null,
    IsSubmitting: false,
  };
}

/** Checks whether a user ID already exists in a list of selected colleagues using UUID-safe comparison. */
export function HasColleagueWithId(
  colleagues: readonly SchedulingColleagueSummary[],
  userID: string,
): boolean {
  return colleagues.some((c) => UUIDsEqual(c.ID, userID));
}

function safeParseRecordArray(json: string | null | undefined): Record<string, unknown>[] {
  if (!json) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  } catch {
    return [];
  }
}

function detectCalendarProviderKey(hint: string): 'MSGraph' | 'Google' | null {
  const lower = hint.toLowerCase();
  if (lower.includes('outlook') || lower.includes('microsoft') || lower.includes('msgraph') || lower.includes('graph') || lower.includes('o365')) {
    return 'MSGraph';
  }
  if (lower.includes('google') || lower.includes('gmail')) {
    return 'Google';
  }
  return null;
}
