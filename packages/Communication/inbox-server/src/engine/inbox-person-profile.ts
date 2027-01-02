/**
 * Server-side provider-agnostic Person Profile & MemberJunction Linked Record resolver
 * for Unified Inbox Person Hover Cards.
 *
 * Security & FLS guarantees:
 * - Strictly principal-scoped: every entity lookup runs under caller `UserInfo`, honors `CanRead`,
 *   RLS, and `EffectiveReadFieldSecurityApplies` / `GetEffectiveDeniedReadFields(user)` +
 *   `ProjectEntityValueRowsForUser` at the output boundary.
 * - Strictly user-partitioned TTL caching keyed via `UserScopedCacheKey(user.ID, ...)`;
 *   never caches when key is `null` or when a transient provider error occurred; auto-invalidates
 *   on `HandleSpaceGrantRevoked` and on `BaseEntity` security-metadata mutations.
 * - Provider routing uses ONLY the verified account's `ChannelType.DriverClass` (never untrusted client hints).
 * - Zero hardcoded BizApps / OpenApp entity names: uses `DiscoverEmailTargetsFromMetadata` + `MJ: Users`
 *   in a single batched `RunViews` call.
 * - Best-effort, fail-soft provider enrichment for Microsoft Graph (Outlook/Teams), Google People API
 *   (Gmail/Google Chat), and Slack (`users.info` / `users.lookupByEmail`).
 */

import {
  EscapeSQLString,
  GetGlobalObjectStore,
  MJEventType,
  MJGlobal,
  MJLruCache,
  UserScopedCacheKey,
  UUIDsEqual,
} from '@memberjunction/global';
import {
  CompositeKey,
  ProjectEntityValueRowsForUser,
  RunView,
  type BaseEntityEvent,
  type EntityInfo,
  type IMetadataProvider,
  type RunViewParams,
  type UserInfo,
} from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  IsAddressExternal,
  ValidateSafeHttpsUrl,
  type InboxPersonLinkedRecord,
  type InboxPersonProfileModel,
} from '@memberjunction/inbox-core';
import { LoadAndResolveEffectiveInboxPolicy } from '../governance/governance-policy-engine.js';
import {
  DiscoverEmailTargetsFromMetadata,
  type DeterministicEntityTarget,
} from '../registries/base-entity-resolver.js';
import { GRAPH_V1_BASE_URL } from '../registries/base-channel-provider.js';
import { SLACK_WEB_API_BASE_URL } from '../registries/slack-api-client.js';

/** Per-user TTL for cached person profile responses (10 minutes). */
export const PERSON_PROFILE_CACHE_TTL_MS = 10 * 60 * 1000; // balances provider rate limits with org directory freshness

/** Maximum bounded entries retained per user in the person profile cache. */
const PERSON_PROFILE_CACHE_MAX_PER_USER = 100; // isolates each user's working set so one user never evicts another

/** HTTP timeout (ms) for each best-effort external provider profile request. */
const PROVIDER_PROFILE_FETCH_TIMEOUT_MS = 4_000; // keeps interactive hover-card enrichment responsive even on slow providers

/** Maximum MJ records fetched per discovered entity for one person email lookup. */
const MAX_LINKED_RECORDS_PER_ENTITY = 5; // prevents oversized responses when a shared email matches many rows

/** Maximum total MJ linked records returned in a single hover card response. */
const MAX_LINKED_RECORDS_TOTAL = 12; // keeps hover-card linked-records section crisp and scannable

/** Maximum accepted character length for Email input (RFC 5321 ceiling). */
const MAX_EMAIL_INPUT_LENGTH = 320; // RFC 5321 maximum email address length

/** Maximum accepted character length for DisplayName / ExternalUserID inputs. */
const MAX_IDENTITY_INPUT_LENGTH = 255; // matches NVARCHAR(255) identity columns and prevents oversized cache keys

/** Maximum accepted character length for AccountID input. */
const MAX_ACCOUNT_ID_INPUT_LENGTH = 64; // safely bounds UUID/account identifier strings

/** Google People API v1 base URL for directory and contacts enrichment. */
const GOOGLE_PEOPLE_API_BASE_URL = 'https://people.googleapis.com/v1';

/** Safe single-segment pattern preventing path traversal on Graph `/users/{idOrUpn}` requests. */
const SAFE_GRAPH_USER_SEGMENT_RE = /^[A-Za-z0-9._:@+-]+$/;

/** Safe Slack member ID pattern (`U...` or `W...`). */
const SLACK_USER_ID_RE = /^[UW][A-Z0-9]+$/i;

/** Safe SQL column identifier regex guarding dynamic field names in ExtraFilter. */
const SAFE_SQL_COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Entity names whose mutations alter authorization/RLS/FLS and must invalidate cached person profiles. */
const SECURITY_INVALIDATION_ENTITIES: ReadonlySet<string> = new Set([
  'mj: user roles',
  'mj: entity permissions',
  'mj: entity field permissions',
  'mj: row level security filters',
  'mj: resource permissions',
  'mj: users',
]);

/** Global store key guaranteeing the security-mutation invalidation listener registers once per process. */
const SECURITY_LISTENER_STORE_KEY = '___MJ_INBOX_PERSON_PROFILE_SECURITY_LISTENER___';

/** Request payload for resolving a person hover card profile. */
export interface InboxPersonProfileRequest {
  Email?: string | null;
  DisplayName?: string | null;
  ExternalUserID?: string | null;
  AccountID?: string | null;
  ProviderType?: string | null;
  BypassCache?: boolean;
}

/** Response envelope returned by {@link ResolveInboxPersonProfile}. */
export interface InboxPersonProfileResult {
  Success: boolean;
  Profile: InboxPersonProfileModel;
  Cached?: boolean;
  /** False when a transient provider failure occurred so callers avoid caching partial fallback data. */
  Cacheable?: boolean;
  ErrorMessage?: string;
}

/** Dependencies injected by `InboxService` so avatar caching and account lookup are shared. */
export interface InboxPersonProfileDependencies {
  LoadAccount: (
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
  ) => Promise<MJInboxAccountEntity | null>;
  LoadChannelType: (
    provider: IMetadataProvider,
    user: UserInfo,
    channelTypeId: string,
  ) => Promise<MJInboxChannelTypeEntity | null>;
  GetParticipantAvatar: (
    provider: IMetadataProvider,
    user: UserInfo,
    input: { AccountID: string; UserIdentifier: string },
  ) => Promise<{ Success: boolean; DataUrl: string | null }>;
}

interface ProviderProfilePatch {
  DisplayName?: string | null;
  Email?: string | null;
  JobTitle?: string | null;
  Department?: string | null;
  CompanyName?: string | null;
  BusinessPhones: string[];
  MobilePhone?: string | null;
  OfficeLocation?: string | null;
  AvatarDataUrl?: string | null;
  IsExternal?: boolean | null;
  ProviderSource: string;
  ProviderEnriched: boolean;
}

interface ProviderEnrichmentOutcome {
  Patch: ProviderProfilePatch | null;
  HadTransientFailure: boolean;
}

interface GraphUserWire {
  displayName?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  companyName?: string | null;
  mail?: string | null;
  userPrincipalName?: string | null;
  businessPhones?: ReadonlyArray<string> | null;
  mobilePhone?: string | null;
  officeLocation?: string | null;
}

interface GraphContactWire {
  displayName?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  companyName?: string | null;
  emailAddresses?: ReadonlyArray<{ address?: string | null }> | null;
  businessPhones?: ReadonlyArray<string> | null;
  mobilePhone?: string | null;
  officeLocation?: string | null;
}

interface GooglePeoplePersonWire {
  names?: ReadonlyArray<{ displayName?: string | null }> | null;
  emailAddresses?: ReadonlyArray<{ value?: string | null }> | null;
  phoneNumbers?: ReadonlyArray<{ value?: string | null; type?: string | null }> | null;
  organizations?: ReadonlyArray<{
    name?: string | null;
    title?: string | null;
    department?: string | null;
    location?: string | null;
  }> | null;
  locations?: ReadonlyArray<{ value?: string | null }> | null;
  photos?: ReadonlyArray<{ url?: string | null; default?: boolean | null }> | null;
}

interface SlackUserWire {
  id?: string | null;
  real_name?: string | null;
  name?: string | null;
  tz_label?: string | null;
  is_stranger?: boolean | null;
  is_restricted?: boolean | null;
  is_ultra_restricted?: boolean | null;
  profile?: {
    display_name?: string | null;
    real_name?: string | null;
    email?: string | null;
    title?: string | null;
    phone?: string | null;
    image_192?: string | null;
    image_72?: string | null;
  } | null;
}

/** Per-user partitioned LRU caches so one user can never evict or read another user's entries. */
const personProfileCachesByUser = new Map<string, MJLruCache<string, InboxPersonProfileModel>>();
const personProfileInFlightByUser = new Map<string, Map<string, Promise<InboxPersonProfileResult>>>();
const personProfileGenerationByUser = new Map<string, number>();
let globalPersonProfileGeneration = 0;

/** Maximum length for inline base64 avatar data URIs; oversized payloads are dropped rather than truncated. */
const MAX_AVATAR_DATA_URL_LENGTH = 50_000; // prevents corrupt truncated data URIs and bounds response size

/** Maximum length for remote HTTPS avatar image URLs; oversized URLs are dropped rather than truncated. */
const MAX_AVATAR_HTTPS_URL_LENGTH = 2_048; // standard URL length cap preventing broken truncated image URLs

function getUserGeneration(userIdLower: string): number {
  return personProfileGenerationByUser.get(userIdLower) ?? 0;
}

function getOrCreateUserCache(userIdLower: string): MJLruCache<string, InboxPersonProfileModel> {
  let cache = personProfileCachesByUser.get(userIdLower);
  if (!cache) {
    cache = new MJLruCache<string, InboxPersonProfileModel>({
      maxSize: PERSON_PROFILE_CACHE_MAX_PER_USER,
      ttlMs: PERSON_PROFILE_CACHE_TTL_MS,
    });
    personProfileCachesByUser.set(userIdLower, cache);
  }
  return cache;
}

function getOrCreateUserInFlight(userIdLower: string): Map<string, Promise<InboxPersonProfileResult>> {
  let map = personProfileInFlightByUser.get(userIdLower);
  if (!map) {
    map = new Map<string, Promise<InboxPersonProfileResult>>();
    personProfileInFlightByUser.set(userIdLower, map);
  }
  return map;
}

function ensureSecurityInvalidationListener(): void {
  const store = GetGlobalObjectStore();
  if (store[SECURITY_LISTENER_STORE_KEY]) return;
  try {
    const listener = MJGlobal.Instance?.GetEventListener?.(false);
    if (!listener || typeof listener.subscribe !== 'function') return;
    store[SECURITY_LISTENER_STORE_KEY] = true;
    listener.subscribe((evt: { event?: unknown; args?: BaseEntityEvent }) => {
      if (evt?.event !== MJEventType.ComponentEvent) return;
      const args = evt?.args;
      if (!args) return;
      // Only invalidate on actual mutations or cross-node remote-invalidate notifications, never on reads/loads!
      if (args.type !== 'save' && args.type !== 'delete' && args.type !== 'remote-invalidate') {
        return;
      }
      const entityName = (args.baseEntity?.EntityInfo?.Name ?? args.entityName)?.trim().toLowerCase();
      if (entityName && SECURITY_INVALIDATION_ENTITIES.has(entityName)) {
        ClearInboxPersonProfileCache();
      }
    });
  } catch {
    // Non-fatal in minimal test environments without full MJGlobal event bus.
  }
}

/**
 * Clear cached person profiles and detach in-flight lookups for a specific user (when `userId` is
 * supplied) or for all users (when omitted, e.g. on role/permission/FLS/RLS changes or in tests).
 * Bumps generation tokens so any already-in-flight lookup started under stale permissions cannot
 * write back into the cache upon completion.
 */
export function ClearInboxPersonProfileCache(userId?: string | null): void {
  const trimmed = typeof userId === 'string' ? userId.trim().toLowerCase() : '';
  if (trimmed) {
    personProfileGenerationByUser.set(trimmed, getUserGeneration(trimmed) + 1);
    personProfileCachesByUser.get(trimmed)?.Clear();
    personProfileCachesByUser.delete(trimmed);
    personProfileInFlightByUser.get(trimmed)?.clear();
    personProfileInFlightByUser.delete(trimmed);
    return;
  }
  globalPersonProfileGeneration++;
  for (const cache of personProfileCachesByUser.values()) {
    cache.Clear();
  }
  personProfileCachesByUser.clear();
  for (const inFlight of personProfileInFlightByUser.values()) {
    inFlight.clear();
  }
  personProfileInFlightByUser.clear();
}

function cleanBoundedString(value: string | null | undefined, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

/** Clean a URL or data URI strictly: drop oversized values instead of truncating into a broken image. */
function cleanStrictMaxLengthString(value: string | null | undefined, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  return trimmed;
}

function sanitizeRequest(req: InboxPersonProfileRequest): InboxPersonProfileRequest {
  return {
    Email: cleanBoundedString(req.Email, MAX_EMAIL_INPUT_LENGTH),
    DisplayName: cleanBoundedString(req.DisplayName, MAX_IDENTITY_INPUT_LENGTH),
    ExternalUserID: cleanBoundedString(req.ExternalUserID, MAX_IDENTITY_INPUT_LENGTH),
    AccountID: cleanBoundedString(req.AccountID, MAX_ACCOUNT_ID_INPUT_LENGTH),
    BypassCache: Boolean(req.BypassCache),
  };
}

function escapeODataStringLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function cloneProfile(profile: InboxPersonProfileModel): InboxPersonProfileModel {
  return {
    ...profile,
    BusinessPhones: [...profile.BusinessPhones],
    LinkedRecords: profile.LinkedRecords.map((r) => ({ ...r })),
  };
}

function buildEmptyProfile(req: InboxPersonProfileRequest): InboxPersonProfileModel {
  const email = req.Email ?? null;
  const displayName = req.DisplayName ?? email ?? 'Unknown Person';
  return {
    DisplayName: displayName,
    Email: email,
    JobTitle: null,
    Department: null,
    CompanyName: null,
    BusinessPhones: [],
    MobilePhone: null,
    OfficeLocation: null,
    AvatarDataUrl: null,
    IsExternal: null,
    ProviderSource: null,
    ProviderEnriched: false,
    LinkedRecords: [],
  };
}

function buildPersonProfileCacheKey(user: UserInfo, req: InboxPersonProfileRequest): string | null {
  const email = (req.Email ?? '').toLowerCase();
  const externalId = (req.ExternalUserID ?? '').toLowerCase();
  const displayName = (req.DisplayName ?? '').toLowerCase();
  const accountId = (req.AccountID ?? '').toLowerCase();
  return UserScopedCacheKey(
    user.ID,
    'inbox-person-profile',
    accountId,
    email,
    externalId,
    email || externalId ? '' : displayName,
  );
}

/**
 * Resolve a provider-enriched person profile plus caller-visible MemberJunction linked records,
 * with per-user partitioned TTL caching, revocation invalidation, and in-flight deduplication.
 */
export async function ResolveInboxPersonProfile(
  provider: IMetadataProvider,
  user: UserInfo,
  rawReq: InboxPersonProfileRequest,
  deps: InboxPersonProfileDependencies,
): Promise<InboxPersonProfileResult> {
  ensureSecurityInvalidationListener();
  const req = sanitizeRequest(rawReq);

  if (!user || !user.ID?.trim()) {
    return {
      Success: false,
      Profile: buildEmptyProfile(req),
      Cacheable: false,
      ErrorMessage: 'Authenticated user context is required.',
    };
  }

  if (!req.Email && !req.ExternalUserID && !req.DisplayName) {
    return { Success: true, Profile: buildEmptyProfile(req), Cached: false, Cacheable: false };
  }

  const userIdLower = user.ID.trim().toLowerCase();
  const cacheKey = buildPersonProfileCacheKey(user, req);
  if (cacheKey && !req.BypassCache) {
    const cached = personProfileCachesByUser.get(userIdLower)?.Get(cacheKey);
    if (cached) {
      return { Success: true, Profile: cloneProfile(cached), Cached: true, Cacheable: true };
    }
    const existing = personProfileInFlightByUser.get(userIdLower)?.get(cacheKey);
    if (existing) {
      const res = await existing;
      return { ...res, Profile: cloneProfile(res.Profile) };
    }
  }

  const capturedGlobalGen = globalPersonProfileGeneration;
  const capturedUserGen = getUserGeneration(userIdLower);
  const workPromise = executePersonProfileResolution(
    provider,
    user,
    userIdLower,
    req,
    deps,
    cacheKey,
    capturedGlobalGen,
    capturedUserGen,
  );
  const userInFlight = cacheKey && !req.BypassCache ? getOrCreateUserInFlight(userIdLower) : null;
  if (cacheKey && userInFlight) {
    userInFlight.set(cacheKey, workPromise);
  }
  try {
    return await workPromise;
  } finally {
    if (cacheKey && userInFlight && userInFlight.get(cacheKey) === workPromise) {
      userInFlight.delete(cacheKey);
    }
  }
}

async function executePersonProfileResolution(
  provider: IMetadataProvider,
  user: UserInfo,
  userIdLower: string,
  req: InboxPersonProfileRequest,
  deps: InboxPersonProfileDependencies,
  cacheKey: string | null,
  capturedGlobalGen: number,
  capturedUserGen: number,
): Promise<InboxPersonProfileResult> {
  const account = req.AccountID ? await deps.LoadAccount(provider, user, req.AccountID) : null;
  const activeAccount = account && account.IsActive ? account : null;
  const channelType =
    activeAccount?.ChannelTypeID
      ? await deps.LoadChannelType(provider, user, activeAccount.ChannelTypeID)
      : null;

  // Run provider enrichment, internal domains, and initial MJ linked records IN PARALLEL!
  const [providerOutcome, internalDomains, initialLinkedRecords] = await Promise.all([
    resolveProviderEnrichment(provider, user, req, activeAccount, channelType, deps),
    resolveInternalDomainsSafe(provider, user),
    req.Email ? resolveMemberJunctionLinkedRecords(provider, user, req.Email) : Promise.resolve([]),
  ]);

  const discoveredEmail = cleanBoundedString(providerOutcome.Patch?.Email, MAX_EMAIL_INPUT_LENGTH);
  const needsEmailLookup =
    Boolean(discoveredEmail) &&
    (!req.Email || discoveredEmail!.toLowerCase() !== req.Email.toLowerCase());
  const linkedRecords = needsEmailLookup
    ? await resolveMemberJunctionLinkedRecords(provider, user, discoveredEmail!)
    : initialLinkedRecords;

  const profile = assemblePersonProfile(
    req,
    providerOutcome.Patch,
    linkedRecords,
    internalDomains,
    activeAccount?.AddressOrHandle ?? user.Email ?? null,
  );

  const generationStillCurrent =
    capturedGlobalGen === globalPersonProfileGeneration &&
    capturedUserGen === getUserGeneration(userIdLower);
  const cacheable = !providerOutcome.HadTransientFailure && generationStillCurrent;
  if (cacheKey && cacheable) {
    getOrCreateUserCache(userIdLower).Set(cacheKey, cloneProfile(profile));
  }

  return { Success: true, Profile: profile, Cached: false, Cacheable: cacheable };
}

async function resolveInternalDomainsSafe(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<ReadonlyArray<string>> {
  try {
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    return resolved.EffectivePolicy.InternalDomains ?? [];
  } catch {
    return [];
  }
}

function assemblePersonProfile(
  req: InboxPersonProfileRequest,
  patch: ProviderProfilePatch | null,
  linkedRecords: InboxPersonLinkedRecord[],
  internalDomains: ReadonlyArray<string>,
  accountAddress: string | null,
): InboxPersonProfileModel {
  const email = cleanBoundedString(patch?.Email, MAX_EMAIL_INPUT_LENGTH) ?? req.Email ?? null;
  const displayName =
    cleanBoundedString(patch?.DisplayName, MAX_IDENTITY_INPUT_LENGTH) ??
    req.DisplayName ??
    linkedRecords[0]?.DisplayName ??
    email ??
    'Unknown Person';

  let isExternal: boolean | null = patch?.IsExternal ?? null;
  if (isExternal === null && email && email.includes('@')) {
    isExternal = IsAddressExternal(email, internalDomains, accountAddress);
  }

  return {
    DisplayName: displayName,
    Email: email,
    JobTitle: cleanBoundedString(patch?.JobTitle, MAX_IDENTITY_INPUT_LENGTH),
    Department: cleanBoundedString(patch?.Department, MAX_IDENTITY_INPUT_LENGTH),
    CompanyName: cleanBoundedString(patch?.CompanyName, MAX_IDENTITY_INPUT_LENGTH),
    BusinessPhones: patch?.BusinessPhones ?? [],
    MobilePhone: cleanBoundedString(patch?.MobilePhone, MAX_IDENTITY_INPUT_LENGTH),
    OfficeLocation: cleanBoundedString(patch?.OfficeLocation, MAX_IDENTITY_INPUT_LENGTH),
    AvatarDataUrl: cleanBoundedString(patch?.AvatarDataUrl, 50_000),
    IsExternal: isExternal,
    ProviderSource: patch?.ProviderSource ?? null,
    ProviderEnriched: Boolean(patch?.ProviderEnriched),
    LinkedRecords: linkedRecords,
  };
}

type ProviderFamily = 'microsoft' | 'google' | 'slack' | null;

/** Derive provider family strictly from the verified account's `ChannelType.DriverClass` (never client hints). */
function classifyProviderFamily(driverClass: string | null | undefined): ProviderFamily {
  const lower = (driverClass ?? '').trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('outlook') || lower.includes('teams') || lower.includes('microsoft') || lower.includes('graph')) {
    return 'microsoft';
  }
  if (lower.includes('gmail') || lower.includes('google')) {
    return 'google';
  }
  if (lower.includes('slack')) {
    return 'slack';
  }
  return null;
}

function isTransientHttpStatus(status: number): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

async function resolveProviderEnrichment(
  provider: IMetadataProvider,
  user: UserInfo,
  req: InboxPersonProfileRequest,
  account: MJInboxAccountEntity | null,
  channelType: MJInboxChannelTypeEntity | null,
  deps: InboxPersonProfileDependencies,
): Promise<ProviderEnrichmentOutcome> {
  if (!account || !account.UserConnectedAccountID || !channelType?.IsActive) {
    return { Patch: null, HadTransientFailure: false };
  }
  const family = classifyProviderFamily(channelType.DriverClass);
  if (!family) {
    return { Patch: null, HadTransientFailure: false };
  }
  try {
    if (family === 'microsoft') {
      return await fetchMicrosoftGraphPersonProfile(provider, user, req, account, channelType, deps);
    }
    if (family === 'google') {
      return await fetchGooglePeoplePersonProfile(provider, user, req, account);
    }
    return await fetchSlackPersonProfile(provider, user, req, account);
  } catch {
    return { Patch: null, HadTransientFailure: true };
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  accessToken: string,
): Promise<{ Status: number; Data: T | null; Transient: boolean }> {
  try {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(PROVIDER_PROFILE_FETCH_TIMEOUT_MS)
        : undefined;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { Status: res.status, Data: null, Transient: isTransientHttpStatus(res.status) };
    }
    const data = (await res.json()) as T;
    return { Status: res.status, Data: data, Transient: false };
  } catch {
    return { Status: 0, Data: null, Transient: true };
  }
}

async function fetchMicrosoftGraphPersonProfile(
  provider: IMetadataProvider,
  user: UserInfo,
  req: InboxPersonProfileRequest,
  account: MJInboxAccountEntity,
  channelType: MJInboxChannelTypeEntity,
  deps: InboxPersonProfileDependencies,
): Promise<ProviderEnrichmentOutcome> {
  const isTeams =
    channelType.DriverClass === 'TeamsDelegatedChat' ||
    channelType.DriverClass === 'TeamsDelegatedChannels';
  const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
  const token = await tokenResolver.ResolveTokenForCommunicationProvider(
    'Microsoft Graph',
    user,
    provider,
    {
      ConnectedAccountID: account.UserConnectedAccountID!,
      SkipMailboxScopeCheck: isTeams,
    },
  );
  if (!token || !UUIDsEqual(token.ConnectedAccountID, account.UserConnectedAccountID!)) {
    return { Patch: null, HadTransientFailure: true };
  }
  const accessToken = cleanBoundedString(token.AccessToken, 8_192);
  if (!accessToken) {
    return { Patch: null, HadTransientFailure: true };
  }

  const email = req.Email ?? null;
  const externalId = req.ExternalUserID ?? null;
  const avatarLookupId = (email && email.includes('@') ? email : null) ?? externalId;

  const [graphOutcome, avatarRes] = await Promise.all([
    lookupMicrosoftGraphUserOrContact(accessToken, email, externalId),
    avatarLookupId
      ? deps
          .GetParticipantAvatar(provider, user, { AccountID: account.ID, UserIdentifier: avatarLookupId })
          .catch(() => ({ Success: false, DataUrl: null }))
      : Promise.resolve({ Success: false, DataUrl: null }),
  ]);

  const avatarDataUrl = cleanStrictMaxLengthString(avatarRes.DataUrl, MAX_AVATAR_DATA_URL_LENGTH);
  if (!graphOutcome.Profile && !avatarDataUrl) {
    return { Patch: null, HadTransientFailure: graphOutcome.Transient };
  }

  return {
    HadTransientFailure: graphOutcome.Transient,
    Patch: {
      DisplayName: graphOutcome.Profile?.DisplayName ?? null,
      Email: graphOutcome.Profile?.Email ?? email,
      JobTitle: graphOutcome.Profile?.JobTitle ?? null,
      Department: graphOutcome.Profile?.Department ?? null,
      CompanyName: graphOutcome.Profile?.CompanyName ?? null,
      BusinessPhones: graphOutcome.Profile?.BusinessPhones ?? [],
      MobilePhone: graphOutcome.Profile?.MobilePhone ?? null,
      OfficeLocation: graphOutcome.Profile?.OfficeLocation ?? null,
      AvatarDataUrl: avatarDataUrl,
      ProviderSource: 'MicrosoftGraph',
      ProviderEnriched: Boolean(graphOutcome.Profile),
    },
  };
}

interface NormalizedGraphProfile {
  DisplayName: string | null;
  Email: string | null;
  JobTitle: string | null;
  Department: string | null;
  CompanyName: string | null;
  BusinessPhones: string[];
  MobilePhone: string | null;
  OfficeLocation: string | null;
}

const GRAPH_USER_SELECT =
  'displayName,jobTitle,department,companyName,mail,userPrincipalName,businessPhones,mobilePhone,officeLocation';
const GRAPH_CONTACT_SELECT =
  'displayName,jobTitle,department,companyName,emailAddresses,businessPhones,mobilePhone,officeLocation';

function mapGraphUser(wire: GraphUserWire | null | undefined): NormalizedGraphProfile | null {
  if (!wire) return null;
  const phones = Array.isArray(wire.businessPhones)
    ? wire.businessPhones
        .map((p) => cleanBoundedString(p, MAX_IDENTITY_INPUT_LENGTH))
        .filter((p): p is string => p !== null)
    : [];
  const email =
    cleanBoundedString(wire.mail, MAX_EMAIL_INPUT_LENGTH) ??
    cleanBoundedString(wire.userPrincipalName, MAX_EMAIL_INPUT_LENGTH);
  const profile: NormalizedGraphProfile = {
    DisplayName: cleanBoundedString(wire.displayName, MAX_IDENTITY_INPUT_LENGTH),
    Email: email,
    JobTitle: cleanBoundedString(wire.jobTitle, MAX_IDENTITY_INPUT_LENGTH),
    Department: cleanBoundedString(wire.department, MAX_IDENTITY_INPUT_LENGTH),
    CompanyName: cleanBoundedString(wire.companyName, MAX_IDENTITY_INPUT_LENGTH),
    BusinessPhones: phones,
    MobilePhone: cleanBoundedString(wire.mobilePhone, MAX_IDENTITY_INPUT_LENGTH),
    OfficeLocation: cleanBoundedString(wire.officeLocation, MAX_IDENTITY_INPUT_LENGTH),
  };
  return hasAnyProfileDetail(profile) ? profile : null;
}

function mapGraphContact(wire: GraphContactWire | null | undefined): NormalizedGraphProfile | null {
  if (!wire) return null;
  const phones = Array.isArray(wire.businessPhones)
    ? wire.businessPhones
        .map((p) => cleanBoundedString(p, MAX_IDENTITY_INPUT_LENGTH))
        .filter((p): p is string => p !== null)
    : [];
  const email =
    wire.emailAddresses
      ?.map((e) => cleanBoundedString(e?.address, MAX_EMAIL_INPUT_LENGTH))
      .find((e): e is string => e !== null) ?? null;
  const profile: NormalizedGraphProfile = {
    DisplayName: cleanBoundedString(wire.displayName, MAX_IDENTITY_INPUT_LENGTH),
    Email: email,
    JobTitle: cleanBoundedString(wire.jobTitle, MAX_IDENTITY_INPUT_LENGTH),
    Department: cleanBoundedString(wire.department, MAX_IDENTITY_INPUT_LENGTH),
    CompanyName: cleanBoundedString(wire.companyName, MAX_IDENTITY_INPUT_LENGTH),
    BusinessPhones: phones,
    MobilePhone: cleanBoundedString(wire.mobilePhone, MAX_IDENTITY_INPUT_LENGTH),
    OfficeLocation: cleanBoundedString(wire.officeLocation, MAX_IDENTITY_INPUT_LENGTH),
  };
  return hasAnyProfileDetail(profile) ? profile : null;
}

function hasAnyProfileDetail(p: NormalizedGraphProfile): boolean {
  return Boolean(
    p.DisplayName ||
      p.JobTitle ||
      p.Department ||
      p.CompanyName ||
      p.BusinessPhones.length > 0 ||
      p.MobilePhone ||
      p.OfficeLocation,
  );
}

async function lookupMicrosoftGraphUserOrContact(
  accessToken: string,
  email: string | null,
  externalId: string | null,
): Promise<{ Profile: NormalizedGraphProfile | null; Transient: boolean }> {
  let sawTransient = false;
  const directKey =
    (externalId && SAFE_GRAPH_USER_SEGMENT_RE.test(externalId) ? externalId : null) ??
    (email && SAFE_GRAPH_USER_SEGMENT_RE.test(email) ? email : null);

  if (directKey) {
    const directRes = await fetchJsonWithTimeout<GraphUserWire>(
      `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(directKey)}?$select=${GRAPH_USER_SELECT}`,
      accessToken,
    );
    const mapped = mapGraphUser(directRes.Data);
    if (mapped) return { Profile: mapped, Transient: false };
    if (directRes.Transient) {
      sawTransient = true;
      if (directRes.Status === 401 || directRes.Status === 0) {
        return { Profile: null, Transient: true };
      }
    }
  }

  if (email) {
    const odataEmail = escapeODataStringLiteral(email);
    const filterUrl = `${GRAPH_V1_BASE_URL}/users?$filter=${encodeURIComponent(`mail eq '${odataEmail}'`)}&$select=${GRAPH_USER_SELECT}&$top=1`;
    const contactFilter = `emailAddresses/any(a:a/address eq '${odataEmail}')`;
    const contactUrl = `${GRAPH_V1_BASE_URL}/me/contacts?$filter=${encodeURIComponent(contactFilter)}&$select=${GRAPH_CONTACT_SELECT}&$top=1`;

    // Run both Graph fallbacks in parallel so worst-case latency stays strictly bounded!
    const [filterRes, contactRes] = await Promise.all([
      fetchJsonWithTimeout<{ value?: GraphUserWire[] }>(filterUrl, accessToken),
      fetchJsonWithTimeout<{ value?: GraphContactWire[] }>(contactUrl, accessToken),
    ]);
    const mappedUser = mapGraphUser(filterRes.Data?.value?.[0]);
    if (mappedUser) return { Profile: mappedUser, Transient: false };
    const mappedContact = mapGraphContact(contactRes.Data?.value?.[0]);
    if (mappedContact) return { Profile: mappedContact, Transient: false };
    if (filterRes.Transient || contactRes.Transient) {
      sawTransient = true;
    }
  }

  return { Profile: null, Transient: sawTransient };
}

async function fetchGooglePeoplePersonProfile(
  provider: IMetadataProvider,
  user: UserInfo,
  req: InboxPersonProfileRequest,
  account: MJInboxAccountEntity,
): Promise<ProviderEnrichmentOutcome> {
  const email = req.Email ?? null;
  const displayName = req.DisplayName ?? null;
  const query = email ?? displayName;
  if (!query) return { Patch: null, HadTransientFailure: false };

  const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
  const token = await tokenResolver.ResolveTokenForCommunicationProvider('Gmail', user, provider, {
    ConnectedAccountID: account.UserConnectedAccountID!,
  });
  if (!token || !UUIDsEqual(token.ConnectedAccountID, account.UserConnectedAccountID!)) {
    return { Patch: null, HadTransientFailure: true };
  }
  const accessToken = cleanBoundedString(token.AccessToken, 8_192);
  if (!accessToken) return { Patch: null, HadTransientFailure: true };

  const readMask = 'names,emailAddresses,phoneNumbers,organizations,locations,photos';
  const dirUrl =
    `${GOOGLE_PEOPLE_API_BASE_URL}/people:searchDirectoryPeople` +
    `?query=${encodeURIComponent(query)}&readMask=${readMask}` +
    `&sources=DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE&pageSize=5`;
  const contactsUrl =
    `${GOOGLE_PEOPLE_API_BASE_URL}/people:searchContacts` +
    `?query=${encodeURIComponent(query)}&readMask=${readMask}&pageSize=5`;

  const [dirRes, contactsRes] = await Promise.all([
    fetchJsonWithTimeout<{ people?: GooglePeoplePersonWire[] }>(dirUrl, accessToken),
    fetchJsonWithTimeout<{ results?: ReadonlyArray<{ person?: GooglePeoplePersonWire }> }>(
      contactsUrl,
      accessToken,
    ),
  ]);

  const matchedDir = selectMatchingGooglePerson(dirRes.Data?.people, email, displayName);
  if (matchedDir) {
    return { Patch: mapGooglePersonPatch(matchedDir, email), HadTransientFailure: false };
  }

  const contactPeople = (contactsRes.Data?.results ?? [])
    .map((r) => r.person)
    .filter((p): p is GooglePeoplePersonWire => Boolean(p));
  const matchedContact = selectMatchingGooglePerson(contactPeople, email, displayName);
  if (matchedContact) {
    return { Patch: mapGooglePersonPatch(matchedContact, email), HadTransientFailure: false };
  }

  return {
    Patch: null,
    HadTransientFailure: dirRes.Transient || contactsRes.Transient,
  };
}

/**
 * Select a strictly matching Google People record.
 * When `email` is present, requires exact case-insensitive email equality.
 * When matching by `displayName` alone, requires a UNIQUE exact match (`matches.length === 1`)
 * so two colleagues sharing a name never bleed each other's phone/title/records.
 */
function selectMatchingGooglePerson(
  people: ReadonlyArray<GooglePeoplePersonWire> | null | undefined,
  email: string | null,
  displayName: string | null,
): GooglePeoplePersonWire | null {
  if (!Array.isArray(people) || people.length === 0) return null;
  if (email) {
    const emailLower = email.toLowerCase();
    return (
      people.find((p) =>
        (p.emailAddresses ?? []).some(
          (e) => cleanBoundedString(e?.value, MAX_EMAIL_INPUT_LENGTH)?.toLowerCase() === emailLower,
        ),
      ) ?? null
    );
  }
  if (displayName) {
    const nameLower = displayName.toLowerCase();
    const matches = people.filter((p) =>
      (p.names ?? []).some(
        (n) => cleanBoundedString(n?.displayName, MAX_IDENTITY_INPUT_LENGTH)?.toLowerCase() === nameLower,
      ),
    );
    return matches.length === 1 ? matches[0]! : null;
  }
  return null;
}

function mapGooglePersonPatch(
  person: GooglePeoplePersonWire,
  fallbackEmail: string | null,
): ProviderProfilePatch {
  const org = person.organizations?.[0];
  const businessPhones: string[] = [];
  let mobilePhone: string | null = null;
  for (const phone of person.phoneNumbers ?? []) {
    const val = cleanBoundedString(phone?.value, MAX_IDENTITY_INPUT_LENGTH);
    if (!val) continue;
    const typeLower = (phone?.type ?? '').trim().toLowerCase();
    if (!mobilePhone && typeLower.includes('mobile')) {
      mobilePhone = val;
    } else {
      businessPhones.push(val);
    }
  }
  const photoCandidate = (person.photos ?? []).find(
    (ph) => !ph?.default && cleanStrictMaxLengthString(ph?.url, MAX_AVATAR_HTTPS_URL_LENGTH),
  );
  const safePhoto = photoCandidate?.url ? ValidateSafeHttpsUrl(photoCandidate.url) ?? null : null;
  const email =
    (person.emailAddresses ?? [])
      .map((e) => cleanBoundedString(e?.value, MAX_EMAIL_INPUT_LENGTH))
      .find((e): e is string => e !== null) ?? fallbackEmail;

  return {
    DisplayName: cleanBoundedString(person.names?.[0]?.displayName, MAX_IDENTITY_INPUT_LENGTH),
    Email: email,
    JobTitle: cleanBoundedString(org?.title, MAX_IDENTITY_INPUT_LENGTH),
    Department: cleanBoundedString(org?.department, MAX_IDENTITY_INPUT_LENGTH),
    CompanyName: cleanBoundedString(org?.name, MAX_IDENTITY_INPUT_LENGTH),
    BusinessPhones: businessPhones,
    MobilePhone: mobilePhone,
    OfficeLocation:
      cleanBoundedString(person.locations?.[0]?.value, MAX_IDENTITY_INPUT_LENGTH) ??
      cleanBoundedString(org?.location, MAX_IDENTITY_INPUT_LENGTH),
    AvatarDataUrl: safePhoto,
    ProviderSource: 'GooglePeople',
    ProviderEnriched: true,
  };
}

async function fetchSlackPersonProfile(
  provider: IMetadataProvider,
  user: UserInfo,
  req: InboxPersonProfileRequest,
  account: MJInboxAccountEntity,
): Promise<ProviderEnrichmentOutcome> {
  const externalId = req.ExternalUserID ?? null;
  const email = req.Email ?? null;
  if (!externalId && !email) return { Patch: null, HadTransientFailure: false };

  const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
  const token = await tokenResolver.ResolveTokenForCommunicationProvider('Slack', user, provider, {
    ConnectedAccountID: account.UserConnectedAccountID!,
  });
  if (!token || !UUIDsEqual(token.ConnectedAccountID, account.UserConnectedAccountID!)) {
    return { Patch: null, HadTransientFailure: true };
  }
  const accessToken = cleanBoundedString(token.AccessToken, 8_192);
  if (!accessToken) return { Patch: null, HadTransientFailure: true };

  let slackUser: SlackUserWire | null = null;
  let sawTransient = false;
  if (externalId && SLACK_USER_ID_RE.test(externalId)) {
    const res = await fetchJsonWithTimeout<{ ok?: boolean; user?: SlackUserWire }>(
      `${SLACK_WEB_API_BASE_URL}/users.info?user=${encodeURIComponent(externalId)}`,
      accessToken,
    );
    if (res.Transient) sawTransient = true;
    if (res.Data?.ok && res.Data.user) {
      slackUser = res.Data.user;
    }
  }
  if (!slackUser && email) {
    const res = await fetchJsonWithTimeout<{ ok?: boolean; user?: SlackUserWire }>(
      `${SLACK_WEB_API_BASE_URL}/users.lookupByEmail?email=${encodeURIComponent(email)}`,
      accessToken,
    );
    if (res.Transient) sawTransient = true;
    if (res.Data?.ok && res.Data.user) {
      slackUser = res.Data.user;
    }
  }
  if (!slackUser) return { Patch: null, HadTransientFailure: sawTransient };

  const prof = slackUser.profile;
  const rawAvatar =
    cleanStrictMaxLengthString(prof?.image_192, MAX_AVATAR_HTTPS_URL_LENGTH) ??
    cleanStrictMaxLengthString(prof?.image_72, MAX_AVATAR_HTTPS_URL_LENGTH);
  const safeAvatar = rawAvatar ? ValidateSafeHttpsUrl(rawAvatar) ?? null : null;
  const phone = cleanBoundedString(prof?.phone, MAX_IDENTITY_INPUT_LENGTH);
  const isGuestOrExternal = Boolean(
    slackUser.is_stranger || slackUser.is_restricted || slackUser.is_ultra_restricted,
  );

  return {
    HadTransientFailure: false,
    Patch: {
      DisplayName:
        cleanBoundedString(prof?.real_name, MAX_IDENTITY_INPUT_LENGTH) ??
        cleanBoundedString(slackUser.real_name, MAX_IDENTITY_INPUT_LENGTH) ??
        cleanBoundedString(prof?.display_name, MAX_IDENTITY_INPUT_LENGTH) ??
        cleanBoundedString(slackUser.name, MAX_IDENTITY_INPUT_LENGTH),
      Email: cleanBoundedString(prof?.email, MAX_EMAIL_INPUT_LENGTH) ?? email,
      JobTitle: cleanBoundedString(prof?.title, MAX_IDENTITY_INPUT_LENGTH),
      Department: null,
      CompanyName: null,
      BusinessPhones: phone ? [phone] : [],
      MobilePhone: null,
      OfficeLocation: cleanBoundedString(slackUser.tz_label, MAX_IDENTITY_INPUT_LENGTH),
      AvatarDataUrl: safeAvatar,
      IsExternal: isGuestOrExternal ? true : null,
      ProviderSource: 'Slack',
      ProviderEnriched: true,
    },
  };
}

interface PreparedLinkedRecordQuery {
  EntityInfo: EntityInfo;
  Params: RunViewParams;
  DisplayField: string;
  ExtraFields: string[];
  Priority: number;
  IsUsers: boolean;
}

/**
 * Resolve clickable MemberJunction linked records matching `email` across `MJ: Users` and all
 * dynamically discovered readable active entities with `ExtendedType === 'Email'` via a single
 * batched `RunViews` call. Strictly enforces caller `CanRead`, RLS, and FLS.
 */
async function resolveMemberJunctionLinkedRecords(
  provider: IMetadataProvider,
  user: UserInfo,
  email: string,
): Promise<InboxPersonLinkedRecord[]> {
  const emailLower = email.trim().toLowerCase();
  if (!emailLower || !emailLower.includes('@')) {
    return [];
  }

  const principal = { ContextUser: user, UserID: user.ID, IsSystem: false as const };
  const discovered = DiscoverEmailTargetsFromMetadata(provider, principal, []);
  const targets = ensureUsersTargetIncluded(provider, user, discovered);
  const prepared = targets
    .map((t) => prepareLinkedRecordQuery(provider, user, t, emailLower))
    .filter((q): q is PreparedLinkedRecordQuery => q !== null);

  if (prepared.length === 0) {
    return [];
  }

  const rv = RunView.FromMetadataProvider(provider);
  const rawResults = await executeBatchedLinkedRecordQueries(provider, rv, prepared, user);

  const collected: Array<{ Record: InboxPersonLinkedRecord; Priority: number; IsUsers: boolean }> = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < prepared.length; i++) {
    const query = prepared[i]!;
    const rows = rawResults[i] ?? [];
    if (rows.length === 0) continue;
    const projectedRows =
      ProjectEntityValueRowsForUser(provider, query.EntityInfo, rows, user) ?? rows;
    const mapped = mapProjectedLinkedRecords(
      query.EntityInfo,
      projectedRows,
      query.DisplayField,
      query.ExtraFields,
      emailLower,
      query.IsUsers,
    );
    for (const rec of mapped) {
      const dedupKey = `${rec.EntityName.toLowerCase()}::${rec.RecordID.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      collected.push({ Record: rec, Priority: query.Priority, IsUsers: query.IsUsers });
    }
  }

  collected.sort((a, b) => {
    if (a.IsUsers !== b.IsUsers) return a.IsUsers ? 1 : -1;
    if (a.Priority !== b.Priority) return a.Priority - b.Priority;
    return a.Record.EntityName.localeCompare(b.Record.EntityName);
  });

  return collected.slice(0, MAX_LINKED_RECORDS_TOTAL).map((entry) => entry.Record);
}

async function executeBatchedLinkedRecordQueries(
  provider: IMetadataProvider,
  rv: RunView,
  prepared: ReadonlyArray<PreparedLinkedRecordQuery>,
  user: UserInfo,
): Promise<Array<Array<Record<string, unknown>>>> {
  try {
    const providerWithBatch = provider as Partial<{ RunViews: unknown }>;
    if (typeof providerWithBatch.RunViews === 'function') {
      const results = await rv.RunViews<Record<string, unknown>>(
        prepared.map((q) => q.Params),
        user,
      );
      return prepared.map((_, idx) => {
        const r = results[idx];
        return r && r.Success && Array.isArray(r.Results) ? r.Results : [];
      });
    }
  } catch {
    // Fall through to individual RunView calls on error.
  }

  const fallback = await Promise.all(
    prepared.map(async (q) => {
      try {
        const r = await rv.RunView<Record<string, unknown>>(q.Params, user);
        return r.Success && Array.isArray(r.Results) ? r.Results : [];
      } catch {
        return [];
      }
    }),
  );
  return fallback;
}

function ensureUsersTargetIncluded(
  provider: IMetadataProvider,
  user: UserInfo,
  discovered: DeterministicEntityTarget[],
): DeterministicEntityTarget[] {
  const hasUsers = discovered.some((t) => t.EntityName.trim().toLowerCase() === 'mj: users');
  if (hasUsers) return discovered;
  const usersEntity = provider.EntityByName('MJ: Users');
  if (!usersEntity || !usersEntity.GetUserPermisions(user)?.CanRead) {
    return discovered;
  }
  const denied = usersEntity.EffectiveReadFieldSecurityApplies
    ? usersEntity.GetEffectiveDeniedReadFields(user)
    : new Set<string>();
  const emailField = usersEntity.Fields.find((f) => f.Name.toLowerCase() === 'email');
  if (!emailField || denied.has(emailField.Name.toLowerCase())) {
    return discovered;
  }
  const nameField =
    usersEntity.Fields.find((f) => f.Name.toLowerCase() === 'name' && !denied.has(f.Name.toLowerCase())) ??
    emailField;
  const extras = ['Title', 'Type'].filter(
    (n) => usersEntity.Fields.some((f) => f.Name === n) && !denied.has(n.toLowerCase()),
  );
  return [
    ...discovered,
    {
      EntityName: usersEntity.Name,
      DisplayField: nameField.Name,
      EmailField: emailField.Name,
      EmailFields: [emailField.Name],
      ExtraFields: extras,
      Priority: 100,
    },
  ];
}

function prepareLinkedRecordQuery(
  provider: IMetadataProvider,
  user: UserInfo,
  target: DeterministicEntityTarget,
  emailLower: string,
): PreparedLinkedRecordQuery | null {
  const priority = target.Priority ?? 50;
  const isUsers = target.EntityName.trim().toLowerCase() === 'mj: users';
  const entityInfo = provider.EntityByName(target.EntityName);
  if (!entityInfo || !entityInfo.GetUserPermisions(user)?.CanRead) {
    return null;
  }
  const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name).filter((n) => SAFE_SQL_COLUMN_RE.test(n));
  if (pkNames.length === 0) {
    return null;
  }

  const denied = entityInfo.EffectiveReadFieldSecurityApplies
    ? entityInfo.GetEffectiveDeniedReadFields(user)
    : new Set<string>();

  const emailFields = collectReadableEmailFields(target, entityInfo, denied);
  if (emailFields.length === 0) {
    return null;
  }

  const displayField = resolveReadableDisplayField(target.DisplayField, entityInfo, denied, emailFields[0]!);
  if (!displayField) {
    return null;
  }

  const extraFields = (target.ExtraFields ?? []).filter(
    (f) =>
      SAFE_SQL_COLUMN_RE.test(f) &&
      !denied.has(f.toLowerCase()) &&
      f !== displayField &&
      !pkNames.includes(f) &&
      !emailFields.includes(f) &&
      entityInfo.Fields.some((ef) => ef.Name === f),
  );

  const fieldsToSelect = Array.from(new Set([...pkNames, displayField, ...extraFields]));
  const escapedEmail = EscapeSQLString(emailLower);
  const filter = emailFields.map((col) => `LOWER(${col}) = '${escapedEmail}'`).join(' OR ');

  return {
    EntityInfo: entityInfo,
    DisplayField: displayField,
    ExtraFields: extraFields,
    Priority: priority,
    IsUsers: isUsers,
    Params: {
      EntityName: entityInfo.Name,
      Fields: fieldsToSelect,
      ExtraFilter: filter,
      MaxRows: MAX_LINKED_RECORDS_PER_ENTITY,
      ResultType: 'simple',
    },
  };
}

function collectReadableEmailFields(
  target: DeterministicEntityTarget,
  entityInfo: EntityInfo,
  denied: ReadonlySet<string>,
): string[] {
  const candidates = new Set<string>([
    ...(target.EmailField ? [target.EmailField] : []),
    ...(target.EmailFields ?? []),
  ]);
  const out: string[] = [];
  for (const name of candidates) {
    if (!SAFE_SQL_COLUMN_RE.test(name)) continue;
    if (denied.has(name.toLowerCase())) continue;
    if (entityInfo.Fields.some((f) => f.Name === name)) {
      out.push(name);
    }
  }
  return out;
}

function resolveReadableDisplayField(
  preferred: string,
  entityInfo: EntityInfo,
  denied: ReadonlySet<string>,
  fallbackEmailField: string,
): string | null {
  if (
    SAFE_SQL_COLUMN_RE.test(preferred) &&
    !denied.has(preferred.toLowerCase()) &&
    entityInfo.Fields.some((f) => f.Name === preferred)
  ) {
    return preferred;
  }
  const nameField = entityInfo.Fields.find(
    (f) => f.IsNameField && SAFE_SQL_COLUMN_RE.test(f.Name) && !denied.has(f.Name.toLowerCase()),
  );
  if (nameField) return nameField.Name;
  return !denied.has(fallbackEmailField.toLowerCase()) ? fallbackEmailField : null;
}

function mapProjectedLinkedRecords(
  entityInfo: EntityInfo,
  rows: ReadonlyArray<Record<string, unknown>>,
  displayField: string,
  extraFields: ReadonlyArray<string>,
  emailLower: string,
  isUsers: boolean,
): InboxPersonLinkedRecord[] {
  const icon =
    cleanBoundedString(entityInfo.Icon, MAX_IDENTITY_INPUT_LENGTH) ??
    (isUsers ? 'fa-solid fa-user' : 'fa-solid fa-address-card');
  const out: InboxPersonLinkedRecord[] = [];
  for (const row of rows) {
    const recordId = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment().trim();
    const displayName = cleanBoundedString(String(row[displayField] ?? ''), MAX_IDENTITY_INPUT_LENGTH);
    if (!recordId || !displayName) continue;
    const subtitleParts: string[] = [];
    for (const fieldName of extraFields) {
      const raw = row[fieldName];
      if (raw === null || raw === undefined) continue;
      const text = cleanBoundedString(String(raw), MAX_IDENTITY_INPUT_LENGTH);
      if (!text) continue;
      const lower = text.toLowerCase();
      if (lower === displayName.toLowerCase() || lower === emailLower) continue;
      subtitleParts.push(text);
      if (subtitleParts.length >= 2) break;
    }
    out.push({
      EntityName: entityInfo.Name,
      RecordID: recordId,
      DisplayName: displayName,
      Subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : null,
      Icon: icon,
    });
  }
  return out;
}
