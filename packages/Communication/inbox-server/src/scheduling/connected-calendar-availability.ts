import {
  RunView,
  UserInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import type { CalendarFreeBusyInterval } from '@memberjunction/calendar-core';
import { BaseCommunicationProvider } from '@memberjunction/communication-types';
import {
  BuildDelegatedProviderCredentials,
  DefaultUserDelegatedOAuthTokenResolver,
} from '@memberjunction/core-actions';
import type {
  MJCalendarAvailabilityAccountEntity,
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
  EscapeSQLString,
  IndexByUUID,
  MJGlobal,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
} from '@memberjunction/global';
import type { SchedulingAudience, SchedulingBusyStatus } from '@memberjunction/scheduling-core';
import {
  BuildCalendarSourceID,
  GetSharedInboxCalendarService,
  ParseCalendarSourceID,
} from '../engine/inbox-calendar-service.js';
import { ShouldSkipNonBlockingCalendarEvent } from './live-scheduling-adapters.js';

const LIVE_CONNECTED_FREEBUSY_MAX_EVENTS = 250; // Caps single-window live calendar GetEvents reads per connected account

/** Privacy-stripped free/busy block returned by live calendar fallback (never contains titles, subjects, or attendees). */
export interface LiveCalendarFreeBusyBlock {
  AccountID?: string;
  InboxAccountID?: string;
  StartAt: Date;
  EndAt: Date;
  Status: Exclude<SchedulingBusyStatus, 'Free'>;
  SourceKey: string;
}

/** Result of fetching live privacy-stripped free/busy blocks from connected user calendars. */
export interface LiveCalendarFreeBusyResult {
  Success: boolean;
  IsComplete: boolean;
  Blocks: LiveCalendarFreeBusyBlock[];
}

/** Injectable fetcher signature for live privacy-stripped free/busy fallback on connected calendars. */
export type LiveCalendarFreeBusyFetcher = (params: {
  Provider: IMetadataProvider;
  TargetUser: UserInfo;
  Accounts: readonly MJCalendarAvailabilityAccountEntity[];
  RangeStart: Date;
  RangeEnd: Date;
  TimeZone: string;
  Audience?: SchedulingAudience;
}) => Promise<LiveCalendarFreeBusyResult>;

/** Descriptor for an active connected calendar account discovered from MJ: User Connected Accounts / MJ: Inbox Accounts. */
export interface ConnectedCalendarCandidate {
  ProviderKey: MJCalendarAvailabilityAccountEntity['ProviderKey'];
  AccountIdentifier: string;
  DisplayName: string;
  UserConnectedAccountID: string | null;
  InboxAccountID: string | null;
}

/** Result of resolving explicit + auto-discovered active calendar availability accounts for a user. */
export interface ResolvedAvailabilityAccountsResult {
  ActiveAccounts: MJCalendarAvailabilityAccountEntity[];
  PersistedAccountIDs: UUIDSet;
}

interface RawEventShowAs {
  showAs?: string;
  transparency?: string;
  eventType?: string;
}

/** Maps a connected account type code, name, or inbox driver class to a scheduling ProviderKey (M365/Google/LocalJson). */
export function DetectSchedulingCalendarProviderKey(
  hint: string,
  allowLocalJson: boolean = false,
): MJCalendarAvailabilityAccountEntity['ProviderKey'] | null {
  const lower = hint.trim().toLowerCase();
  if (!lower) {
    return null;
  }
  if (
    lower === 'msgraph' ||
    lower === 'microsoft365' ||
    lower === 'outlookgraph' ||
    lower.includes('microsoft 365') ||
    lower.includes('microsoft graph') ||
    lower.includes('outlook') ||
    lower.includes('o365')
  ) {
    return 'MSGraph';
  }
  if (lower === 'google' || lower === 'gmail' || lower === 'gmailoauth' || lower.includes('google') || lower.includes('gmail')) {
    return 'Google';
  }
  if (allowLocalJson && (lower === 'localjson' || lower === 'localjsonmultisource')) {
    return 'LocalJson';
  }
  return null;
}

/**
 * Resolves all active calendar availability accounts for `targetUserID`, automatically including
 * connected M365/Google accounts from `MJ: User Connected Accounts` (`Status = 'Connected'`) and
 * active calendar `MJ: Inbox Accounts` that do not yet have an explicit `MJ: Calendar Availability Accounts` row.
 *
 * Explicitly configured rows (including `Paused`, `Disconnected`, or `IncludeInFreeBusy = false`)
 * are strictly respected and never overridden.
 */
export async function ResolveEffectiveCalendarAccountsForUser(params: {
  Provider: IMetadataProvider;
  TargetUserID: string;
  ReadUser: UserInfo;
  ExistingAccounts?: readonly MJCalendarAvailabilityAccountEntity[];
  PersistNewAccounts: boolean;
}): Promise<ResolvedAvailabilityAccountsResult> {
  const allExisting = await loadAllExistingAvailabilityAccounts(
    params.Provider,
    params.TargetUserID,
    params.ReadUser,
    params.ExistingAccounts,
  );
  const persistedIds = new UUIDSet(allExisting.map((a) => a.ID));
  const candidates = await discoverUncoveredConnectedCandidates(
    params.Provider,
    params.TargetUserID,
    params.ReadUser,
    allExisting,
  );

  const activeAccounts: MJCalendarAvailabilityAccountEntity[] = allExisting.filter(
    (a) => (a.Status ?? 'Active') === 'Active',
  );
  let hasWriteTarget = activeAccounts.some((a) => a.IsDefaultWriteTarget && !a.ConflictCheckOnly);

  for (const candidate of candidates) {
    const materialized = await materializeCandidateAccount({
      Provider: params.Provider,
      TargetUserID: params.TargetUserID,
      ReadUser: params.ReadUser,
      Candidate: candidate,
      IsDefaultWriteTarget: !hasWriteTarget,
      Persist: params.PersistNewAccounts,
    });
    if (materialized.Persisted) {
      persistedIds.Add(materialized.Account.ID);
    }
    if (materialized.Account.IsDefaultWriteTarget) {
      hasWriteTarget = true;
    }
    activeAccounts.push(materialized.Account);
  }

  activeAccounts.sort((a, b) => {
    if (a.IsDefaultWriteTarget !== b.IsDefaultWriteTarget) {
      return a.IsDefaultWriteTarget ? -1 : 1;
    }
    return (a.DisplayName ?? '').localeCompare(b.DisplayName ?? '');
  });

  return {
    ActiveAccounts: activeAccounts,
    PersistedAccountIDs: persistedIds,
  };
}

/**
 * Resolves a `UserInfo` instance for `targetUserID` so delegated OAuth calendar tokens can be
 * queried ONLY for the acting user or an already-consented colleague.
 */
export async function ResolveTargetUserInfoForFreeBusy(
  provider: IMetadataProvider,
  targetUserID: string,
  contextUser: UserInfo,
  readUser: UserInfo,
): Promise<UserInfo> {
  if (UUIDsEqual(targetUserID, contextUser.ID)) {
    return contextUser;
  }
  const cached = UserCache.Instance.Users.find((u: UserInfo) => UUIDsEqual(u.ID, targetUserID));
  if (cached) {
    return cached;
  }
  const rows = await safeRunView<{ ID: string; Name: string; Email: string }>(
    provider,
    {
      EntityName: 'MJ: Users',
      Fields: ['ID', 'Name', 'Email'],
      ExtraFilter: `ID = '${EscapeSQLString(targetUserID)}'`,
      MaxRows: 1,
      ResultType: 'simple',
    },
    readUser,
  );
  const u = new UserInfo();
  u.ID = targetUserID;
  u.Name = rows[0]?.Name ?? 'Participant';
  u.Email = rows[0]?.Email ?? '';
  return u;
}

/**
 * Fetches live privacy-stripped free/busy blocks from a user's connected calendars (the same
 * M365/Google/LocalJson calendars powering the Calendar tab), stripping ALL event titles,
 * subjects, attendees, and bodies before returning.
 */
function isCalendarAccountEligibleForLiveAudience(
  acct: Pick<MJCalendarAvailabilityAccountEntity, 'Status' | 'IncludeInFreeBusy' | 'AvailabilityScope'>,
  audience: SchedulingAudience,
): boolean {
  if ((acct.Status ?? 'Active') !== 'Active' || acct.IncludeInFreeBusy === false) {
    return false;
  }
  if (audience === 'Colleague') {
    return acct.AvailabilityScope === 'Both';
  }
  if (audience === 'Public') {
    return acct.AvailabilityScope !== 'OwnerOnly';
  }
  return true;
}

export async function FetchLivePrivacyStrippedFreeBusy(params: {
  Provider: IMetadataProvider;
  TargetUser: UserInfo;
  Accounts: readonly MJCalendarAvailabilityAccountEntity[];
  RangeStart: Date;
  RangeEnd: Date;
  TimeZone: string;
  Audience?: SchedulingAudience;
}): Promise<LiveCalendarFreeBusyResult> {
  // P2-10: Short-circuit OwnerOnly (and Colleague-excluded PublicOnly) / paused / excluded
  // calendars BEFORE any InboxCalendarService or delegated OAuth fetch occurs.
  const audience: SchedulingAudience = params.Audience ?? 'Owner';
  const eligibleAccounts = params.Accounts.filter((acct) =>
    isCalendarAccountEligibleForLiveAudience(acct, audience),
  );
  if (eligibleAccounts.length === 0) {
    return { Success: true, IsComplete: true, Blocks: [] };
  }
  const scopedParams = { ...params, Accounts: eligibleAccounts };

  const blocks: LiveCalendarFreeBusyBlock[] = [];
  const coveredAccountIds = new UUIDSet();
  let anySucceeded = false;
  let allComplete = true;

  const inboxResult = await fetchFreeBusyViaInboxCalendarService(scopedParams);
  if (inboxResult.Attempted) {
    if (inboxResult.Success) {
      anySucceeded = true;
      blocks.push(...inboxResult.Blocks);
      for (const id of inboxResult.CoveredAccountIds) {
        coveredAccountIds.Add(id);
      }
      if (!inboxResult.IsComplete) {
        allComplete = false;
      }
    } else {
      allComplete = false;
    }
  }

  for (const acct of eligibleAccounts) {
    if (coveredAccountIds.Has(acct.ID) || !acct.UserConnectedAccountID) {
      continue;
    }
    if (acct.ProviderKey !== 'MSGraph' && acct.ProviderKey !== 'Google') {
      continue;
    }
    const directRes = await fetchDirectDelegatedFreeBusyForAccount(
      params.Provider,
      params.TargetUser,
      acct,
      params.RangeStart,
      params.RangeEnd,
    );
    if (directRes.Success) {
      anySucceeded = true;
      blocks.push(...directRes.Blocks);
    } else {
      allComplete = false;
    }
  }

  return {
    Success: anySucceeded,
    IsComplete: anySucceeded && allComplete,
    Blocks: blocks,
  };
}

async function loadAllExistingAvailabilityAccounts(
  provider: IMetadataProvider,
  targetUserID: string,
  readUser: UserInfo,
  fallbackExisting?: readonly MJCalendarAvailabilityAccountEntity[],
): Promise<MJCalendarAvailabilityAccountEntity[]> {
  if (!hasRunView(provider)) {
    return fallbackExisting ? [...fallbackExisting] : [];
  }
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJCalendarAvailabilityAccountEntity>(
      {
        EntityName: 'MJ: Calendar Availability Accounts',
        ExtraFilter: `OwnerUserID='${EscapeSQLString(targetUserID)}'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      readUser,
    );
    if (res.Success) {
      return res.Results;
    }
  } catch {
    // Fall back to caller-supplied existing accounts in minimal test harnesses
  }
  return fallbackExisting ? [...fallbackExisting] : [];
}

async function discoverUncoveredConnectedCandidates(
  provider: IMetadataProvider,
  targetUserID: string,
  readUser: UserInfo,
  existingAccounts: readonly MJCalendarAvailabilityAccountEntity[],
): Promise<ConnectedCalendarCandidate[]> {
  if (!hasRunView(provider)) {
    return [];
  }
  const uid = EscapeSQLString(targetUserID);
  const [connectedAccounts, inboxAccounts, channelTypes] = await Promise.all([
    safeRunView<MJUserConnectedAccountEntity>(
      provider,
      {
        EntityName: 'MJ: User Connected Accounts',
        ExtraFilter: `UserID='${uid}' AND Status='Connected'`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      readUser,
    ),
    safeRunView<MJInboxAccountEntity>(
      provider,
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `OwnerUserID='${uid}' AND IsActive=1`,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      readUser,
    ),
    safeRunView<MJInboxChannelTypeEntity>(
      provider,
      {
        EntityName: 'MJ: Inbox Channel Types',
        ExtraFilter: 'IsActive=1',
        ResultType: 'entity_object',
      },
      readUser,
    ),
  ]);

  if (connectedAccounts.length === 0 && inboxAccounts.length === 0) {
    return [];
  }

  const ucaTypeHints = await loadConnectedAccountTypeHints(provider, readUser, connectedAccounts);
  const channelTypesById = IndexByUUID(channelTypes);
  const inboxByUcaId = buildCalendarInboxLookupByUcaId(inboxAccounts, channelTypesById);

  const existingUcaIds = new UUIDSet(
    existingAccounts.map((a) => a.UserConnectedAccountID).filter((id): id is string => Boolean(id)),
  );
  const existingInboxIds = new UUIDSet(
    existingAccounts.map((a) => a.InboxAccountID).filter((id): id is string => Boolean(id)),
  );
  const existingKeys = new Set<string>(
    existingAccounts.map((a) => `${a.ProviderKey}:${(a.AccountIdentifier ?? '').trim().toLowerCase()}`),
  );

  const candidates: ConnectedCalendarCandidate[] = [];
  const addedUcaIds = new UUIDSet();
  const addedInboxIds = new UUIDSet();

  for (const uca of connectedAccounts) {
    if (existingUcaIds.Has(uca.ID) || addedUcaIds.Has(uca.ID)) {
      continue;
    }
    const typeHint = [ucaTypeHints.Get(uca.TypeID) ?? '', uca.Type ?? '', uca.Label ?? '', uca.DisplayName ?? '']
      .filter(Boolean)
      .join(' ');
    const providerKey = DetectSchedulingCalendarProviderKey(typeHint, false);
    if (!providerKey) {
      continue;
    }
    const linkedInbox = inboxByUcaId.Get(uca.ID) ?? null;
    if (linkedInbox && existingInboxIds.Has(linkedInbox.ID)) {
      continue;
    }
    const identifier = (uca.ExternalEmail?.trim() || linkedInbox?.AddressOrHandle?.trim() || '').trim();
    if (!identifier) {
      continue;
    }
    const compositeKey = `${providerKey}:${identifier.toLowerCase()}`;
    if (existingKeys.has(compositeKey)) {
      continue;
    }
    existingKeys.add(compositeKey);
    addedUcaIds.Add(uca.ID);
    if (linkedInbox) {
      addedInboxIds.Add(linkedInbox.ID);
    }
    const fallbackLabel = providerKey === 'MSGraph' ? 'Microsoft 365 Calendar' : 'Google Calendar';
    candidates.push({
      ProviderKey: providerKey,
      AccountIdentifier: identifier,
      DisplayName: uca.Label?.trim() || uca.DisplayName?.trim() || linkedInbox?.DisplayLabel?.trim() || fallbackLabel,
      UserConnectedAccountID: uca.ID,
      InboxAccountID: linkedInbox?.ID ?? null,
    });
  }

  for (const acct of inboxAccounts) {
    if (existingInboxIds.Has(acct.ID) || addedInboxIds.Has(acct.ID)) {
      continue;
    }
    if (acct.UserConnectedAccountID && (existingUcaIds.Has(acct.UserConnectedAccountID) || addedUcaIds.Has(acct.UserConnectedAccountID))) {
      continue;
    }
    const ct = channelTypesById.Get(acct.ChannelTypeID);
    const driverHint = `${ct?.DriverClass ?? ''} ${ct?.Name ?? ''}`.trim();
    const providerKey = DetectSchedulingCalendarProviderKey(driverHint, true);
    if (!providerKey) {
      continue;
    }
    const identifier = (acct.AddressOrHandle?.trim() || '').trim();
    if (!identifier) {
      continue;
    }
    const compositeKey = `${providerKey}:${identifier.toLowerCase()}`;
    if (existingKeys.has(compositeKey)) {
      continue;
    }
    existingKeys.add(compositeKey);
    addedInboxIds.Add(acct.ID);
    candidates.push({
      ProviderKey: providerKey,
      AccountIdentifier: identifier,
      DisplayName: acct.DisplayLabel?.trim() || identifier,
      UserConnectedAccountID: acct.UserConnectedAccountID ?? null,
      InboxAccountID: acct.ID,
    });
  }

  return candidates;
}

async function loadConnectedAccountTypeHints(
  provider: IMetadataProvider,
  readUser: UserInfo,
  connectedAccounts: readonly MJUserConnectedAccountEntity[],
): Promise<UUIDMap<string>> {
  const hints = new UUIDMap<string>();
  const typeIds = [...new UUIDSet(connectedAccounts.map((u) => u.TypeID).filter(Boolean))];
  if (typeIds.length === 0) {
    return hints;
  }
  const inList = typeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const rows = await safeRunView<{ ID: string; Code: string; Name: string }>(
    provider,
    {
      EntityName: 'MJ: User Connected Account Types',
      Fields: ['ID', 'Code', 'Name'],
      ExtraFilter: `ID IN (${inList})`,
      ResultType: 'simple',
    },
    readUser,
  );
  for (const row of rows) {
    if (row.ID) {
      hints.Set(row.ID, `${row.Code ?? ''} ${row.Name ?? ''}`.trim());
    }
  }
  return hints;
}

function buildCalendarInboxLookupByUcaId(
  inboxAccounts: readonly MJInboxAccountEntity[],
  channelTypesById: UUIDMap<MJInboxChannelTypeEntity>,
): UUIDMap<MJInboxAccountEntity> {
  const lookup = new UUIDMap<MJInboxAccountEntity>();
  for (const acct of inboxAccounts) {
    if (!acct.UserConnectedAccountID) {
      continue;
    }
    const ct = channelTypesById.Get(acct.ChannelTypeID);
    const driver = (ct?.DriverClass ?? '').trim();
    const isCalendarDriver = DetectSchedulingCalendarProviderKey(driver, true) !== null;
    if (isCalendarDriver && !lookup.Has(acct.UserConnectedAccountID)) {
      lookup.Set(acct.UserConnectedAccountID, acct);
    }
  }
  return lookup;
}

async function materializeCandidateAccount(params: {
  Provider: IMetadataProvider;
  TargetUserID: string;
  ReadUser: UserInfo;
  Candidate: ConnectedCalendarCandidate;
  IsDefaultWriteTarget: boolean;
  Persist: boolean;
}): Promise<{ Account: MJCalendarAvailabilityAccountEntity; Persisted: boolean }> {
  const c = params.Candidate;
  if (params.Persist && typeof params.Provider.GetEntityObject === 'function') {
    try {
      const entity = await params.Provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
        'MJ: Calendar Availability Accounts',
        params.ReadUser,
      );
      entity.OwnerUserID = params.TargetUserID;
      entity.UserConnectedAccountID = c.UserConnectedAccountID;
      entity.InboxAccountID = c.InboxAccountID;
      entity.ProviderKey = c.ProviderKey;
      entity.AccountIdentifier = c.AccountIdentifier;
      entity.CalendarID = 'primary';
      entity.DisplayName = c.DisplayName;
      entity.IncludeInFreeBusy = true;
      entity.AvailabilityScope = 'Both';
      entity.ConflictCheckOnly = false;
      entity.IsDefaultWriteTarget = params.IsDefaultWriteTarget;
      entity.BlockTentative = true;
      entity.BlockWorkingElsewhere = false;
      entity.HealthStatus = 'Healthy';
      entity.Status = 'Active';
      const saved = await entity.Save();
      if (saved) {
        return { Account: entity, Persisted: true };
      }
    } catch {
      // Fall back to in-memory account representation when provider is read-only
    }
  }

  const syntheticId = c.UserConnectedAccountID ?? c.InboxAccountID ?? `connected-${c.ProviderKey.toLowerCase()}-${c.AccountIdentifier.toLowerCase()}`;
  const inMemory = {
    ID: syntheticId,
    OwnerUserID: params.TargetUserID,
    UserConnectedAccountID: c.UserConnectedAccountID,
    InboxAccountID: c.InboxAccountID,
    ProviderKey: c.ProviderKey,
    AccountIdentifier: c.AccountIdentifier,
    CalendarID: 'primary',
    DisplayName: c.DisplayName,
    IncludeInFreeBusy: true,
    AvailabilityScope: 'Both' as const,
    ConflictCheckOnly: false,
    IsDefaultWriteTarget: params.IsDefaultWriteTarget,
    BlockTentative: true,
    BlockWorkingElsewhere: false,
    ShadowSyncConfigJSON: null,
    HealthStatus: 'Healthy' as const,
    LastSyncedAt: null,
    Status: 'Active' as const,
  } as unknown as MJCalendarAvailabilityAccountEntity;
  return { Account: inMemory, Persisted: false };
}

async function fetchFreeBusyViaInboxCalendarService(params: {
  Provider: IMetadataProvider;
  TargetUser: UserInfo;
  Accounts: readonly MJCalendarAvailabilityAccountEntity[];
  RangeStart: Date;
  RangeEnd: Date;
  TimeZone: string;
}): Promise<{
  Attempted: boolean;
  Success: boolean;
  IsComplete: boolean;
  Blocks: LiveCalendarFreeBusyBlock[];
  CoveredAccountIds: string[];
}> {
  // Security (F-30): Only query active, included Inbox-linked calendars via explicit SourceIDs
  // so OwnerOnly, IncludeInFreeBusy=false, or Paused calendars are NEVER queried or attributed.
  const inboxLinkedAccounts = params.Accounts.filter(
    (a) => Boolean(a.InboxAccountID) && a.IncludeInFreeBusy !== false && (a.Status ?? 'Active') === 'Active',
  );
  if (inboxLinkedAccounts.length === 0) {
    return { Attempted: false, Success: false, IsComplete: false, Blocks: [], CoveredAccountIds: [] };
  }
  const accountByInboxId = new UUIDMap<MJCalendarAvailabilityAccountEntity[]>();
  const sourceIds: string[] = [];
  for (const acct of inboxLinkedAccounts) {
    if (acct.InboxAccountID) {
      const list = accountByInboxId.Get(acct.InboxAccountID) ?? [];
      list.push(acct);
      accountByInboxId.Set(acct.InboxAccountID, list);
      sourceIds.push(BuildCalendarSourceID(acct.InboxAccountID, (acct.CalendarID ?? '').trim() || 'primary'));
    }
  }
  try {
    const fb = await GetSharedInboxCalendarService().GetFreeBusy(params.Provider, params.TargetUser, {
      WindowStartIso: params.RangeStart.toISOString(),
      WindowEndIso: params.RangeEnd.toISOString(),
      TimeZone: params.TimeZone,
      SourceIDs: sourceIds,
    });
    if (!fb.Success) {
      return { Attempted: true, Success: false, IsComplete: false, Blocks: [], CoveredAccountIds: [] };
    }
    const blocks: LiveCalendarFreeBusyBlock[] = [];
    for (const interval of fb.Intervals) {
      const mapped = mapCalendarFreeBusyIntervalToStrippedBlock(interval, accountByInboxId);
      if (mapped) {
        blocks.push(mapped);
      }
    }
    return {
      Attempted: true,
      Success: true,
      IsComplete: fb.IsComplete,
      Blocks: blocks,
      CoveredAccountIds: inboxLinkedAccounts.map((a) => a.ID),
    };
  } catch {
    return { Attempted: true, Success: false, IsComplete: false, Blocks: [], CoveredAccountIds: [] };
  }
}

function mapCalendarFreeBusyIntervalToStrippedBlock(
  interval: CalendarFreeBusyInterval,
  accountByInboxId: UUIDMap<MJCalendarAvailabilityAccountEntity[]>,
): LiveCalendarFreeBusyBlock | null {
  const parsed = ParseCalendarSourceID(interval.SourceID);
  if (!parsed) {
    return null;
  }
  const candidates = accountByInboxId.Get(parsed.AccountID);
  if (!candidates || candidates.length === 0) {
    // Security (F-30): Fail closed for any interval whose source does not belong to an included account.
    return null;
  }
  const intervalCalLower = (parsed.CalendarID || 'primary').trim().toLowerCase();
  const matchedAcct = candidates.find(
    (acct) => ((acct.CalendarID ?? '').trim() || 'primary').toLowerCase() === intervalCalLower,
  );
  if (!matchedAcct) {
    return null;
  }
  const status = mapShowAsToSchedulingBusyStatus(interval.Status, matchedAcct);
  if (!status) {
    return null;
  }
  const startAt = new Date(interval.StartIso);
  const endAt = new Date(interval.EndIso);
  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt.getTime() <= startAt.getTime()) {
    return null;
  }
  // Privacy-stripped: Subject, SourceLabel, and attendee metadata are intentionally discarded here.
  return {
    AccountID: matchedAcct.ID,
    InboxAccountID: parsed.AccountID,
    StartAt: startAt,
    EndAt: endAt,
    Status: status,
    SourceKey: interval.EventID || `${interval.SourceID}|${interval.StartIso}|${interval.EndIso}`,
  };
}

function mapShowAsToSchedulingBusyStatus(
  rawShowAs: string | undefined,
  account?: Pick<MJCalendarAvailabilityAccountEntity, 'BlockTentative' | 'BlockWorkingElsewhere'>,
): Exclude<SchedulingBusyStatus, 'Free'> | null {
  const normalized = (rawShowAs ?? 'busy').trim().toLowerCase();
  if (normalized === 'free') {
    return null;
  }
  if (normalized === 'workingelsewhere') {
    return account?.BlockWorkingElsewhere ? 'Busy' : null;
  }
  if (normalized === 'tentative') {
    return account && !account.BlockTentative ? null : 'Tentative';
  }
  if (normalized === 'oof' || normalized === 'ooo') {
    return 'OOO';
  }
  return 'Busy';
}

async function fetchDirectDelegatedFreeBusyForAccount(
  provider: IMetadataProvider,
  targetUser: UserInfo,
  acct: MJCalendarAvailabilityAccountEntity,
  rangeStart: Date,
  rangeEnd: Date,
): Promise<{ Success: boolean; Blocks: LiveCalendarFreeBusyBlock[] }> {
  const commProviderName = acct.ProviderKey === 'MSGraph' ? 'Microsoft Graph' : 'Gmail';
  const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(
    BaseCommunicationProvider,
    commProviderName,
  );
  if (!driver || !driver.SupportsOperation('GetEvents') || !acct.UserConnectedAccountID) {
    return { Success: false, Blocks: [] };
  }
  try {
    const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
    const token = await tokenResolver.ResolveTokenForCommunicationProvider(
      commProviderName,
      targetUser,
      provider,
      { ConnectedAccountID: acct.UserConnectedAccountID },
    );
    if (!token || !UUIDsEqual(token.ConnectedAccountID, acct.UserConnectedAccountID)) {
      return { Success: false, Blocks: [] };
    }
    const creds = BuildDelegatedProviderCredentials(token, { AllowSend: false });
    const mailbox = token.ExternalEmail?.trim() || acct.AccountIdentifier;
    const evRes = await driver.GetEvents(
      {
        Identifier: mailbox,
        CalendarID: acct.CalendarID === 'primary' ? undefined : acct.CalendarID,
        NumEvents: LIVE_CONNECTED_FREEBUSY_MAX_EVENTS,
        StartDateTime: rangeStart,
        EndDateTime: rangeEnd,
        IncludeCancelled: false,
      },
      creds,
    );
    if (!evRes.Success) {
      return { Success: false, Blocks: [] };
    }
    const blocks: LiveCalendarFreeBusyBlock[] = [];
    for (let i = 0; i < evRes.Events.length; i++) {
      const ev = evRes.Events[i]!;
      if (ev.IsCancelled || !ev.StartTime || !ev.EndTime || ev.EndTime.getTime() <= ev.StartTime.getTime()) {
        continue;
      }
      const rawSource = evRes.SourceData?.[i] as RawEventShowAs | undefined;
      if (ShouldSkipNonBlockingCalendarEvent(rawSource, acct)) {
        continue;
      }
      const status = mapShowAsToSchedulingBusyStatus(rawSource?.showAs, acct);
      if (!status) {
        continue;
      }
      // Privacy-stripped: Subject, Body, Location, and Attendees are NEVER copied into the block.
      blocks.push({
        AccountID: acct.ID,
        StartAt: ev.StartTime,
        EndAt: ev.EndTime,
        Status: status,
        SourceKey: ev.ExternalSystemRecordID || `${acct.ID}|${ev.StartTime.toISOString()}|${ev.EndTime.toISOString()}`,
      });
    }
    return { Success: true, Blocks: blocks };
  } catch {
    return { Success: false, Blocks: [] };
  }
}

function hasRunView(provider: IMetadataProvider): boolean {
  return typeof (provider as { RunView?: unknown }).RunView === 'function';
}

async function safeRunView<T>(
  provider: IMetadataProvider,
  params: Parameters<RunView['RunView']>[0],
  user: UserInfo,
): Promise<T[]> {
  if (!hasRunView(provider)) {
    return [];
  }
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<T>(params, user);
    return res.Success ? res.Results : [];
  } catch {
    return [];
  }
}
