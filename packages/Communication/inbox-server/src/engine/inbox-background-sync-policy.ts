import {
  DatabaseProviderBase,
  LogError,
  RunInEntityTransaction,
  RunView,
  WellKnownUserSource,
  type IEntityDataProvider,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  UserInfoEngine,
  type MJInboxAccountEntity,
  type MJUserNotificationEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { NotificationEngine } from '@memberjunction/notifications';
import {
  IsInboxAccountCoveredByBackgroundSync,
  IsInboxDriverCoveredByBackgroundSync,
  ResolveActiveInboxBackgroundSyncCoverage,
  SanitizeInboxBackgroundSyncError,
  type ActiveInboxBackgroundSyncCoverage,
} from '@memberjunction/scheduling-engine';
import {
  ExtractRetryAfterSecondsFromError,
  InboxChannelError,
} from '../registries/base-channel-provider.js';
import {
  AssertReauthNotificationClaimHeldInTransaction,
  MarkReauthNotificationDelivered,
} from './inbox-account-sync-lease.js';

/** `MJ: Application Settings.Name` for the org default background sync interval (minutes). */
export const INBOX_BG_SYNC_DEFAULT_INTERVAL_SETTING = 'Inbox.BackgroundSyncDefaultIntervalMinutes';

/** `MJ: Application Settings.Name` for the admin-enforced minimum background sync interval (minutes). */
export const INBOX_BG_SYNC_MIN_INTERVAL_SETTING = 'Inbox.BackgroundSyncMinIntervalMinutes';

/** `MJ: Application Settings.Name` toggling whether users may override per-account background sync intervals. */
export const INBOX_BG_SYNC_ALLOW_OVERRIDE_SETTING = 'Inbox.BackgroundSyncAllowUserOverride';

/** `MJ: User Notification Types.Name` used when an account requires owner re-authentication. */
export const INBOX_REAUTH_NOTIFICATION_TYPE = 'Inbox Reauth Required';

/** `MJ: Scheduled Job Types.DriverClass` for the Unified Inbox Background Sync scheduled job. */
export const INBOX_BACKGROUND_SYNC_DRIVER_CLASS = 'InboxBackgroundSyncScheduledJobDriver';

/** Proposed default background sync interval in minutes when unset in application settings. */
export const DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES = 5; // 5-minute org default cadence when application setting is absent

/** Default minimum allowed background sync interval in minutes. */
export const DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES = 1; // 1-minute floor protecting provider OAuth API quotas

/** Maximum allowed background sync interval in minutes (24 hours). */
export const MAX_BACKGROUND_SYNC_INTERVAL_MINUTES = 1440; // 24h upper bound on per-account sync cadence

/** Default initial exponential backoff step in seconds after the first transient failure. */
export const DEFAULT_BACKOFF_BASE_SECONDS = 60; // 60s base exponential backoff step

/** Default maximum exponential backoff ceiling in minutes for repeated transient errors. */
export const DEFAULT_BACKOFF_MAX_MINUTES = 60; // 60m ceiling on repeated transient sync failures

/** Default symmetric per-account schedule jitter percentage (`±15%`). */
export const DEFAULT_JITTER_MAX_PERCENT = 15; // +/-15% schedule jitter preventing synchronized bursts

/** Cap exponent when computing `2^(errors - 1)` backoff multiplier to prevent numeric overflow. */
const MAX_ERROR_BACKOFF_EXPONENT = 10; // caps multiplier at 1024x before clamping to MaxBackoffMinutes

/** Maximum characters retained in sanitized `LastSyncError` diagnostics. */
const MAX_SANITIZED_SYNC_ERROR_CHARS = 1000; // keeps persisted diagnostic error text compact and readable

/** Resolved organization-wide background sync governance settings. */
export interface OrgInboxBackgroundSyncPolicy {
  DefaultIntervalMinutes: number;
  MinIntervalMinutes: number;
  AllowUserOverride: boolean;
  BackgroundSyncJobEnabled: boolean;
  /** Authoritative active job coverage for per-account + driver evaluation (R2-H08). */
  Coverage?: ActiveInboxBackgroundSyncCoverage;
  /** `true` when `MJ: Application Settings` could not be queried (fail-closed governance, R2-M06). */
  PolicyLoadFailed?: boolean;
  /** `true` when `PolicyLoadFailed` fell back to a previously validated cached org policy (R2-M06). */
  FromLastKnownCache?: boolean;
}

/** Backoff and jitter tuning knobs supplied by job configuration or defaults. */
export interface InboxBackgroundSyncScheduleTuning {
  JitterMaxPercent?: number;
  BaseBackoffSeconds?: number;
  MaxBackoffMinutes?: number;
  /** Optional deterministic RNG `[0, 1)` for unit testing. */
  Random?: () => number;
}

/** Structured classification of a failed `SyncAccount` attempt. */
export interface InboxSyncFailureClassification {
  HealthStatus: MJInboxAccountEntity['HealthStatus'];
  IsReauthRequired: boolean;
  IsThrottled: boolean;
  RetryAfterSeconds?: number;
  SanitizedMessage: string;
}

/** Input to {@link ComputeNextBackgroundSyncAt}. */
export interface ComputeNextBackgroundSyncAtInput {
  Now: Date;
  Outcome: 'success' | 'transient_error' | 'throttled' | 'reauth_required';
  OrgPolicy: Pick<OrgInboxBackgroundSyncPolicy, 'DefaultIntervalMinutes' | 'MinIntervalMinutes' | 'AllowUserOverride'>;
  AccountOverrideMinutes?: number | null;
  ConsecutiveSyncErrors?: number;
  RetryAfterSeconds?: number;
  Tuning?: InboxBackgroundSyncScheduleTuning;
}

/** Parameters for {@link SendOnceOnlyReauthNotification}. */
export interface SendInboxReauthNotificationParams {
  Provider: IMetadataProvider;
  OwnerUser: UserInfo;
  AccountID: string;
  AccountDisplayLabel: string;
  AddressOrHandle?: string | null;
  ChannelDisplayName?: string | null;
  ErrorMessage?: string | null;
  /** Immutable episode UUID used as notification idempotency key across crashes/reconcilers (R3-H05). */
  ReauthEpisodeID?: string | null;
  /** Exact claim expiration timestamp acquired by this worker for transactional claim fencing (`R4-H05`). */
  ClaimExpiresAt?: Date | null;
  /** Authoritative connected account ID bound to the episode (`R4-H05`). */
  ExpectedConnectedAccountID?: string | null;
  /** When `true`, atomically asserts claim, inserts durable notification, and marks episode delivered inside one DB transaction (`R4-H05`). */
  MarkDeliveredAtomically?: boolean;
  /** Optional unit/integration test hook invoked immediately prior to the atomic claim-fenced delivery commit (`R4-H05`). */
  OnBeforeDeliveryCommitForTest?: () => Promise<void>;
}

type CachedOrgSettings = Pick<
  OrgInboxBackgroundSyncPolicy,
  'DefaultIntervalMinutes' | 'MinIntervalMinutes' | 'AllowUserOverride'
>;

/**
 * R2-M06: Cross-clone validated org policy cache keyed by stable DB identity for `DatabaseProviderBase`
 * clones (`CreateIndependentInstance()`), with WeakMap fallback for non-DB test mocks.
 */
const lastKnownOrgSettingsByDbKey = new Map<string, CachedOrgSettings>();
const lastKnownOrgSettingsByProvider = new WeakMap<IMetadataProvider, CachedOrgSettings>();

function resolveDatabasePolicyCacheKey(provider: IMetadataProvider): string | null {
  if (!(provider instanceof DatabaseProviderBase)) {
    return null;
  }
  const platform = (provider.PlatformKey ?? '').trim();
  const schema = (provider.MJCoreSchemaName ?? '__mj').trim();
  const cfg = (provider as { ConfigData?: { Host?: string; Database?: string; Port?: number } }).ConfigData;
  const host = typeof cfg?.Host === 'string' ? cfg.Host.trim() : '';
  const db = typeof cfg?.Database === 'string' ? cfg.Database.trim() : '';
  // R3-M06: Never build a shared DB cache key when host or database identity is empty/unpopulated;
  // fall back to the provider-scoped WeakMap so distinct pool-backed providers cannot alias.
  if (!platform || !host || !db) {
    return null;
  }
  const port = typeof cfg?.Port === 'number' && Number.isFinite(cfg.Port) ? String(cfg.Port) : '';
  // R4-M05: Lowercase only case-insensitive identity components (platform & host); preserve exact
  // case for database and schema identifiers so PostgreSQL case-distinct names never alias.
  return `${platform.toLowerCase()}:${host.toLowerCase()}:${port}:${db}:${schema}`;
}

function readCachedOrgSettings(provider: IMetadataProvider): CachedOrgSettings | undefined {
  const dbKey = resolveDatabasePolicyCacheKey(provider);
  if (dbKey) {
    return lastKnownOrgSettingsByDbKey.get(dbKey);
  }
  return lastKnownOrgSettingsByProvider.get(provider);
}

function writeCachedOrgSettings(provider: IMetadataProvider, settings: CachedOrgSettings): void {
  const dbKey = resolveDatabasePolicyCacheKey(provider);
  if (dbKey) {
    lastKnownOrgSettingsByDbKey.set(dbKey, settings);
    return;
  }
  lastKnownOrgSettingsByProvider.set(provider, settings);
}

function parsePositiveIntSetting(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, parsed);
}

function parseBooleanSetting(raw: string | null | undefined): boolean | null {
  if (!raw || typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes' || norm === 'on') return true;
  if (norm === 'false' || norm === '0' || norm === 'no' || norm === 'off') return false;
  return null;
}

/**
 * Returns `true` when an active valid `Unified Inbox Background Sync` job covers the given
 * `(accountId, driverClass)` under the resolved org policy (R2-H08, R2-M13).
 *
 * Accepts either `(driverClass, orgPolicy)` (unrestricted driver check) or
 * `(accountId, driverClass, orgPolicy)` (exact account + driver check).
 */
export function IsAccountCoveredByOrgBackgroundSync(
  accountId: string | null | undefined,
  driverClass: string | null | undefined,
  orgPolicy: Pick<OrgInboxBackgroundSyncPolicy, 'BackgroundSyncJobEnabled' | 'Coverage'>,
): boolean;
export function IsAccountCoveredByOrgBackgroundSync(
  driverClass: string | null | undefined,
  orgPolicy: Pick<OrgInboxBackgroundSyncPolicy, 'BackgroundSyncJobEnabled' | 'Coverage'>,
): boolean;
export function IsAccountCoveredByOrgBackgroundSync(
  accountIdOrDriverClass: string | null | undefined,
  driverClassOrPolicy:
    | string
    | null
    | undefined
    | Pick<OrgInboxBackgroundSyncPolicy, 'BackgroundSyncJobEnabled' | 'Coverage'>,
  maybeOrgPolicy?: Pick<OrgInboxBackgroundSyncPolicy, 'BackgroundSyncJobEnabled' | 'Coverage'>,
): boolean {
  if (maybeOrgPolicy !== undefined) {
    const accountId = accountIdOrDriverClass;
    const driverClass =
      typeof driverClassOrPolicy === 'string' ? driverClassOrPolicy : null;
    if (maybeOrgPolicy.Coverage) {
      return IsInboxAccountCoveredByBackgroundSync(accountId, driverClass, maybeOrgPolicy.Coverage);
    }
    return Boolean(maybeOrgPolicy.BackgroundSyncJobEnabled);
  }
  const driverClass = accountIdOrDriverClass;
  const orgPolicy = driverClassOrPolicy as Pick<OrgInboxBackgroundSyncPolicy, 'BackgroundSyncJobEnabled' | 'Coverage'>;
  if (orgPolicy.Coverage) {
    return IsInboxDriverCoveredByBackgroundSync(driverClass, orgPolicy.Coverage);
  }
  return Boolean(orgPolicy.BackgroundSyncJobEnabled);
}

/**
 * Resolves organization-wide background sync governance settings from `MJ: Application Settings`
 * and checks authoritative `Unified Inbox Background Sync` job coverage (R2-H08, R2-M06).
 *
 * Fail-closed governance (R2-M06): if `MJ: Application Settings` fails to load, reuses the
 * cross-clone validated policy cache (`FromLastKnownCache: true`) or returns conservative
 * fallback settings (`PolicyLoadFailed: true, FromLastKnownCache: false`) so callers defer
 * mutations and background intervals safely.
 */
export async function ResolveOrgBackgroundSyncPolicy(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<OrgInboxBackgroundSyncPolicy> {
  const rv = RunView.FromMetadataProvider(provider);
  const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
  const names = [
    INBOX_BG_SYNC_DEFAULT_INTERVAL_SETTING,
    INBOX_BG_SYNC_MIN_INTERVAL_SETTING,
    INBOX_BG_SYNC_ALLOW_OVERRIDE_SETTING,
  ]
    .map((n) => `'${EscapeSQLString(n)}'`)
    .join(',');

  const [settingsRes, coverage] = await Promise.all([
    rv
      .RunView<{ Name: string; Value: string | null }>(
        {
          EntityName: 'MJ: Application Settings',
          ExtraFilter: `ApplicationID IS NULL AND Name IN (${names})`,
          Fields: ['Name', 'Value'],
          ResultType: 'simple',
        },
        systemUser,
      )
      .catch(() => ({ Success: false, Results: [] as Array<{ Name: string; Value: string | null }> })),
    ResolveActiveInboxBackgroundSyncCoverage(provider, systemUser),
  ]);

  const jobEnabled = coverage.Status === 'active';

  if (!settingsRes.Success) {
    const cached = readCachedOrgSettings(provider);
    if (cached) {
      return {
        ...cached,
        BackgroundSyncJobEnabled: jobEnabled,
        Coverage: coverage,
        PolicyLoadFailed: true,
        FromLastKnownCache: true,
      };
    }
    return {
      DefaultIntervalMinutes: DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES,
      MinIntervalMinutes: DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES,
      AllowUserOverride: false,
      BackgroundSyncJobEnabled: jobEnabled,
      Coverage: coverage,
      PolicyLoadFailed: true,
      FromLastKnownCache: false,
    };
  }

  let minInterval = DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES;
  let defaultInterval: number | null = null;
  let allowUserOverride = true;

  for (const row of settingsRes.Results) {
    const key = row.Name?.trim().toLowerCase();
    if (key === INBOX_BG_SYNC_MIN_INTERVAL_SETTING.toLowerCase()) {
      const parsed = parsePositiveIntSetting(row.Value);
      if (parsed !== null) minInterval = Math.max(1, parsed);
    } else if (key === INBOX_BG_SYNC_DEFAULT_INTERVAL_SETTING.toLowerCase()) {
      const parsed = parsePositiveIntSetting(row.Value);
      if (parsed !== null) defaultInterval = parsed;
    } else if (key === INBOX_BG_SYNC_ALLOW_OVERRIDE_SETTING.toLowerCase()) {
      const parsed = parseBooleanSetting(row.Value);
      if (parsed !== null) allowUserOverride = parsed;
    }
  }

  const effectiveDefault = Math.max(
    minInterval,
    defaultInterval ?? DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES,
  );
  const resolved: CachedOrgSettings = {
    DefaultIntervalMinutes: effectiveDefault,
    MinIntervalMinutes: minInterval,
    AllowUserOverride: allowUserOverride,
  };
  writeCachedOrgSettings(provider, resolved);

  return {
    ...resolved,
    BackgroundSyncJobEnabled: jobEnabled,
    Coverage: coverage,
    PolicyLoadFailed: false,
    FromLastKnownCache: false,
  };
}

/**
 * Computes the effective per-account interval in minutes respecting org default, org minimum
 * floor, and optional per-account user override.
 */
export function ComputeEffectiveAccountSyncIntervalMinutes(
  accountOverrideMinutes: number | null | undefined,
  orgPolicy: Pick<OrgInboxBackgroundSyncPolicy, 'DefaultIntervalMinutes' | 'MinIntervalMinutes' | 'AllowUserOverride'>,
): number {
  const minMin = Math.max(1, Math.floor(orgPolicy.MinIntervalMinutes || DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES));
  const defMin = Math.max(minMin, Math.floor(orgPolicy.DefaultIntervalMinutes || DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES));
  if (
    orgPolicy.AllowUserOverride &&
    typeof accountOverrideMinutes === 'number' &&
    Number.isFinite(accountOverrideMinutes) &&
    accountOverrideMinutes >= 1
  ) {
    return Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, Math.max(minMin, Math.floor(accountOverrideMinutes)));
  }
  return Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, defMin);
}

/** Applies symmetric bounded jitter (`[-jitterPct%, +jitterPct%]`) to a positive delay in ms. */
export function ApplyScheduleJitterMs(
  baseMs: number,
  jitterMaxPercent: number = DEFAULT_JITTER_MAX_PERCENT,
  randomFn: () => number = Math.random,
): number {
  const safeBase = Math.max(1000, Math.floor(baseMs));
  const clampedPct = Math.max(0, Math.min(50, jitterMaxPercent));
  if (clampedPct === 0) return safeBase;
  const r = Math.max(0, Math.min(0.999999, randomFn()));
  const factor = 1 + (r * 2 - 1) * (clampedPct / 100);
  return Math.max(1000, Math.round(safeBase * factor));
}

/**
 * Computes the next `NextBackgroundSyncAt` timestamp for an account after a sync attempt.
 * Enforces the org minimum floor on retries, caps jittered exponential backoff at `MaxBackoffMinutes`,
 * and strictly honors longer provider `Retry-After` headers (M06).
 */
export function ComputeNextBackgroundSyncAt(input: ComputeNextBackgroundSyncAtInput): Date | null {
  if (input.Outcome === 'reauth_required') {
    return null;
  }
  const nowMs = input.Now.getTime();
  const jitterPct = input.Tuning?.JitterMaxPercent ?? DEFAULT_JITTER_MAX_PERCENT;
  const randomFn = input.Tuning?.Random ?? Math.random;
  const minFloorMs =
    Math.max(1, Math.floor(input.OrgPolicy.MinIntervalMinutes || DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES)) * 60_000;

  if (input.Outcome === 'success') {
    const intervalMin = ComputeEffectiveAccountSyncIntervalMinutes(input.AccountOverrideMinutes, input.OrgPolicy);
    const delayMs = Math.max(minFloorMs, ApplyScheduleJitterMs(intervalMin * 60_000, jitterPct, randomFn));
    return new Date(nowMs + delayMs);
  }

  const consecutiveErrors = Math.max(1, Math.floor(input.ConsecutiveSyncErrors ?? 1));
  const minSec = Math.floor(minFloorMs / 1000);
  const rawMaxBackoffSec = Math.max(60, Math.floor((input.Tuning?.MaxBackoffMinutes ?? DEFAULT_BACKOFF_MAX_MINUTES) * 60));
  const maxBackoffSec = Math.max(minSec, rawMaxBackoffSec);
  const rawBaseSec = Math.max(5, Math.floor(input.Tuning?.BaseBackoffSeconds ?? DEFAULT_BACKOFF_BASE_SECONDS));
  const baseBackoffSec = Math.min(maxBackoffSec, Math.max(minSec, rawBaseSec));
  const expSec = Math.min(
    maxBackoffSec,
    baseBackoffSec * Math.pow(2, Math.min(consecutiveErrors - 1, MAX_ERROR_BACKOFF_EXPONENT)),
  );
  const clampedJitterPct = Math.max(0, Math.min(25, jitterPct));
  const positiveJitter = clampedJitterPct > 0 ? 1 + (randomFn() * clampedJitterPct) / 100 : 1;
  // M06: Cap jittered exponential component at maxBackoffSec while strictly honoring longer Retry-After floors
  const jitteredExpMs = Math.min(maxBackoffSec * 1000, Math.max(minFloorMs, Math.round(expSec * 1000 * positiveJitter)));

  const retryAfterMs =
    typeof input.RetryAfterSeconds === 'number' && Number.isFinite(input.RetryAfterSeconds) && input.RetryAfterSeconds > 0
      ? Math.ceil(input.RetryAfterSeconds) * 1000
      : 0;
  const finalDelayMs = Math.max(jitteredExpMs, retryAfterMs);
  return new Date(nowMs + finalDelayMs);
}

/**
 * Redacts secrets, Bearer/Basic tokens, JWTs, and quoted secret values before persisting
 * `LastSyncError` or rendering diagnostics (R2-M02). Delegates to the shared sanitizer.
 */
export function SanitizeInboxSyncErrorMessage(raw: string | null | undefined): string {
  if (!raw) return 'Account synchronization failed.';
  const cleaned = SanitizeInboxBackgroundSyncError(raw);
  if (!cleaned) return 'Account synchronization failed.';
  return cleaned.length > MAX_SANITIZED_SYNC_ERROR_CHARS
    ? `${cleaned.slice(0, MAX_SANITIZED_SYNC_ERROR_CHARS - 3)}...`
    : cleaned;
}

/**
 * Classifies a sync failure into its canonical `MJInboxAccountEntity['HealthStatus']` and retry
 * directive (R2-M08).
 *
 * Precedence:
 * 1. Explicit structured provider classification (`InboxChannelError.HealthStatus` or `explicitHealthStatus`)
 *    ALWAYS takes precedence — a structured `'Disconnected'` error is NEVER reclassified by text heuristics
 *    (except elevating to `'Throttled'` if an authoritative `RetryAfterSeconds` delay is attached).
 * 2. When no structured classification is present (plain `Error` or string), inspect throttle (`429`)
 *    before auth (`401`).
 */
export function ClassifyInboxSyncFailure(
  err: unknown,
  explicitHealthStatus?: MJInboxAccountEntity['HealthStatus'],
  explicitRetryAfterSeconds?: number,
): InboxSyncFailureClassification {
  const rawMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  const sanitized = SanitizeInboxSyncErrorMessage(rawMessage);
  const extractedRetryAfter = ExtractRetryAfterSecondsFromError(err);
  const retryAfterSeconds =
    explicitRetryAfterSeconds !== undefined && Number.isFinite(explicitRetryAfterSeconds) && explicitRetryAfterSeconds > 0
      ? Math.ceil(explicitRetryAfterSeconds)
      : extractedRetryAfter;

  const channelHealth = err instanceof InboxChannelError ? err.HealthStatus : explicitHealthStatus;

  if (channelHealth === 'Reauth Required') {
    return {
      HealthStatus: 'Reauth Required',
      IsReauthRequired: true,
      IsThrottled: false,
      // R3-M10: Preserve provider Retry-After cooldown independently of final Reauth Required health.
      ...(retryAfterSeconds !== undefined ? { RetryAfterSeconds: retryAfterSeconds } : {}),
      SanitizedMessage: sanitized,
    };
  }
  if (channelHealth === 'Throttled') {
    return {
      HealthStatus: 'Throttled',
      IsReauthRequired: false,
      IsThrottled: true,
      RetryAfterSeconds: retryAfterSeconds,
      SanitizedMessage: sanitized,
    };
  }
  // R2-M08: Honor explicit structured Disconnected / Healthy classification directly rather than
  // letting regex heuristics misclassify non-auth provider failures as Reauth Required!
  if (channelHealth === 'Disconnected' || channelHealth === 'Healthy') {
    if (retryAfterSeconds !== undefined) {
      return {
        HealthStatus: 'Throttled',
        IsReauthRequired: false,
        IsThrottled: true,
        RetryAfterSeconds: retryAfterSeconds,
        SanitizedMessage: sanitized,
      };
    }
    return {
      HealthStatus: channelHealth,
      IsReauthRequired: false,
      IsThrottled: false,
      SanitizedMessage: sanitized,
    };
  }

  // Unstructured error fallback: check throttle (429) BEFORE auth (401).
  // Normalize whitespace in one linear pass so classification regexes need zero unbounded
  // quantifiers (eliminating any polynomial ReDoS backtracking on repeated whitespace).
  const normalizedMessage = rawMessage.slice(0, 4096).replace(/\s+/g, ' ');
  const throttleRegex =
    /\bHTTP ?429\b|\bstatus(?: code)? ?[:=]? ?429\b|ratelimited|rateLimitExceeded|userRateLimitExceeded|rate[ _-]?limit|throttl|too many requests/i;
  if (retryAfterSeconds !== undefined || throttleRegex.test(normalizedMessage)) {
    return {
      HealthStatus: 'Throttled',
      IsReauthRequired: false,
      IsThrottled: true,
      RetryAfterSeconds: retryAfterSeconds,
      SanitizedMessage: sanitized,
    };
  }

  const reauthRegex =
    /\bHTTP ?401\b|\bstatus(?: code)? ?[:=]? ?401\b|invalid_auth|token_revoked|invalid_grant|expired token|token expired|requires re-?authentication|reauth required|unauthorized|interaction_required|invalidauthenticationtoken/i;
  if (reauthRegex.test(normalizedMessage)) {
    return {
      HealthStatus: 'Reauth Required',
      IsReauthRequired: true,
      IsThrottled: false,
      SanitizedMessage: sanitized,
    };
  }

  return {
    HealthStatus: 'Disconnected',
    IsReauthRequired: false,
    IsThrottled: false,
    SanitizedMessage: sanitized,
  };
}

/**
 * Dispatches a single re-authentication alert to the owning/responsible user via `NotificationEngine`
 * (type `Inbox Reauth Required`), falling back to a direct in-app `MJ: User Notifications`
 * row when the notification type has not yet been seeded in the instance.
 */
async function checkExistingReauthEpisodeNotification(
  provider: IMetadataProvider,
  systemUser: UserInfo,
  ownerUserId: string,
  accountId: string,
  episodeId: string,
  failClosed: boolean,
): Promise<'exists' | 'absent' | 'error'> {
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: User Notifications',
        Fields: ['ID'],
        ExtraFilter:
          `UserID = '${EscapeSQLString(ownerUserId)}' AND ` +
          `ResourceRecordID = '${EscapeSQLString(accountId)}' AND ` +
          `ResourceConfiguration LIKE '%${EscapeSQLString(episodeId)}%'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!existingRes.Success) {
      return failClosed ? 'error' : 'absent';
    }
    return existingRes.Results.length > 0 ? 'exists' : 'absent';
  } catch {
    return failClosed ? 'error' : 'absent';
  }
}

export async function SendOnceOnlyReauthNotification(
  params: SendInboxReauthNotificationParams,
): Promise<boolean> {
  const episodeId = params.ReauthEpisodeID?.trim() || null;
  const accountLabel = params.AccountDisplayLabel?.trim() || params.AddressOrHandle?.trim() || 'Connected Inbox Account';
  const channelNote = params.ChannelDisplayName?.trim() ? ` (${params.ChannelDisplayName.trim()})` : '';
  const title = `Reconnect ${accountLabel}${channelNote}`;
  const detail = params.ErrorMessage?.trim()
    ? ` Background sync paused: ${SanitizeInboxSyncErrorMessage(params.ErrorMessage)}`
    : ' Background sync has been paused until you reconnect this account.';
  const message = `Your Unified Inbox account "${accountLabel}" requires re-authentication.${detail}`;
  const resourceConfigObj: Record<string, string> = {
    AccountID: params.AccountID,
    Action: 'ReconnectInboxAccount',
    ...(episodeId ? { ReauthEpisodeID: episodeId } : {}),
  };

  // Pre-warm NotificationEngine metadata OUTSIDE any short-lived DB claim transaction so
  // optional NotificationTypeID lookup and post-commit external channel fan-out never hold row locks.
  let notificationTypeId: string | null = null;
  let engineReady = false;
  try {
    await NotificationEngine.Instance.Config(false, params.OwnerUser, params.Provider);
    engineReady = true;
    const matchedType = UserInfoEngine.Instance.NotificationTypes?.find(
      (t) => t.Name?.toLowerCase() === INBOX_REAUTH_NOTIFICATION_TYPE.toLowerCase(),
    );
    if (matchedType?.ID) {
      notificationTypeId = matchedType.ID;
    }
  } catch {
    engineReady = false;
  }

  // R4-H05: Durable ACID claim-fenced delivery path. Asserts exact claim ownership under a DB row
  // lock, performs fail-closed episode deduplication, writes the durable in-app notification row,
  // and marks the episode delivered inside ONE atomic transaction so expired-claim suspensions can
  // NEVER produce duplicate notifications or duplicate external channel sends.
  if (params.MarkDeliveredAtomically && episodeId && params.ClaimExpiresAt) {
    if (params.OnBeforeDeliveryCommitForTest) {
      await params.OnBeforeDeliveryCommitForTest();
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(params.Provider, params.OwnerUser);
    const isLiveDb = params.Provider instanceof DatabaseProviderBase;

    const executeAtomicDelivery = async (): Promise<'delivered_new' | 'already_delivered' | 'claim_lost'> => {
      const held = await AssertReauthNotificationClaimHeldInTransaction(
        params.Provider,
        systemUser,
        params.AccountID,
        episodeId,
        params.ClaimExpiresAt!,
      );
      if (!held) {
        return 'claim_lost';
      }
      const dedup = await checkExistingReauthEpisodeNotification(
        params.Provider,
        systemUser,
        params.OwnerUser.ID,
        params.AccountID,
        episodeId,
        isLiveDb,
      );
      if (dedup === 'error') {
        throw new Error(`Fail-closed reauth notification deduplication query failed for account '${params.AccountID}'.`);
      }
      if (dedup === 'exists') {
        await MarkReauthNotificationDelivered(
          params.Provider,
          systemUser,
          params.AccountID,
          episodeId,
          params.ExpectedConnectedAccountID ?? null,
        );
        return 'already_delivered';
      }
      const saved = await writeDirectInAppReauthNotification(
        params,
        systemUser,
        title,
        message,
        resourceConfigObj,
        notificationTypeId,
      );
      if (!saved) {
        throw new Error(`Failed to persist durable reauth notification row for account '${params.AccountID}'.`);
      }
      const marked = await MarkReauthNotificationDelivered(
        params.Provider,
        systemUser,
        params.AccountID,
        episodeId,
        params.ExpectedConnectedAccountID ?? null,
      );
      if (!marked) {
        throw new Error(`Failed to mark reauth notification episode '${episodeId}' delivered for account '${params.AccountID}'.`);
      }
      return 'delivered_new';
    };

    try {
      const outcome = isLiveDb
        ? await RunInEntityTransaction(
            params.Provider as unknown as IEntityDataProvider,
            executeAtomicDelivery,
          )
        : await executeAtomicDelivery();

      if (outcome === 'claim_lost') {
        return false;
      }
      if (outcome === 'delivered_new' && engineReady) {
        // Fan out strictly to optional non-in-app channels (email/SMS/push/messaging) AFTER the
        // atomic DB transaction has committed for the sole winning worker; `allowedDeliveryChannels: { inApp: false }`
        // guarantees zero duplicate in-app notification rows.
        try {
          await NotificationEngine.Instance.SendNotification(
            {
              userId: params.OwnerUser.ID,
              typeNameOrId: INBOX_REAUTH_NOTIFICATION_TYPE,
              title,
              message,
              resourceEntityName: 'MJ: Inbox Accounts',
              resourceRecordId: params.AccountID,
              resourceConfiguration: resourceConfigObj,
              allowedDeliveryChannels: { inApp: false },
              templateData: {
                accountLabel,
                accountId: params.AccountID,
                addressOrHandle: params.AddressOrHandle ?? '',
                channelName: params.ChannelDisplayName ?? '',
              },
            },
            params.OwnerUser,
          );
        } catch (extErr) {
          LogError(
            `Inbox reauth optional external channel fan-out failed after durable in-app commit for account '${params.AccountID}': ${SanitizeInboxSyncErrorMessage(extErr instanceof Error ? extErr.message : String(extErr))}`,
          );
        }
      }
      return true;
    } catch (err) {
      LogError(
        `Inbox reauth atomic notification delivery aborted for account '${params.AccountID}': ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
      );
      return false;
    }
  }

  // Legacy non-transactional call path (unit tests without ClaimExpiresAt): still enforce fail-closed dedup on live DB.
  const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(params.Provider, params.OwnerUser);
  if (episodeId) {
    const dedup = await checkExistingReauthEpisodeNotification(
      params.Provider,
      systemUser,
      params.OwnerUser.ID,
      params.AccountID,
      episodeId,
      params.Provider instanceof DatabaseProviderBase,
    );
    if (dedup === 'error') {
      return false;
    }
    if (dedup === 'exists') {
      return true;
    }
  }

  if (engineReady) {
    try {
      const result = await NotificationEngine.Instance.SendNotification(
        {
          userId: params.OwnerUser.ID,
          typeNameOrId: INBOX_REAUTH_NOTIFICATION_TYPE,
          title,
          message,
          resourceEntityName: 'MJ: Inbox Accounts',
          resourceRecordId: params.AccountID,
          resourceConfiguration: resourceConfigObj,
          templateData: {
            accountLabel,
            accountId: params.AccountID,
            addressOrHandle: params.AddressOrHandle ?? '',
            channelName: params.ChannelDisplayName ?? '',
          },
        },
        params.OwnerUser,
      );
      if (result.success) {
        return true;
      }
    } catch (err) {
      LogError(
        `Inbox reauth NotificationEngine delivery fell back to direct in-app notification for account '${params.AccountID}': ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  return writeDirectInAppReauthNotification(params, systemUser, title, message, resourceConfigObj, notificationTypeId);
}

async function writeDirectInAppReauthNotification(
  params: SendInboxReauthNotificationParams,
  systemUser: UserInfo,
  title: string,
  message: string,
  resourceConfigObj: Record<string, string>,
  notificationTypeId?: string | null,
): Promise<boolean> {
  try {
    const notif = await params.Provider.GetEntityObject<MJUserNotificationEntity>(
      'MJ: User Notifications',
      systemUser,
    );
    notif.UserID = params.OwnerUser.ID;
    if (notificationTypeId) {
      notif.NotificationTypeID = notificationTypeId;
    }
    notif.Title = title;
    notif.Message = message;
    notif.Unread = true;
    notif.ResourceRecordID = params.AccountID;
    notif.ResourceConfiguration = JSON.stringify(resourceConfigObj);
    const saved = await notif.Save();
    if (!saved) {
      LogError(
        `Inbox reauth fallback notification save failed for account '${params.AccountID}': ${SanitizeInboxSyncErrorMessage(notif.LatestResult?.CompleteMessage ?? 'unknown error')}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    LogError(
      `Inbox reauth fallback notification threw for account '${params.AccountID}': ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
    );
    return false;
  }
}
