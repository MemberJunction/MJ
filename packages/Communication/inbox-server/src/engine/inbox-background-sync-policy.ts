import {
  LogError,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJUserNotificationEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { NotificationEngine } from '@memberjunction/notifications';
import {
  ExtractRetryAfterSecondsFromError,
  InboxChannelError,
} from '../registries/base-channel-provider.js';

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
export const DEFAULT_JITTER_MAX_PERCENT = 15; // +/-15% schedule jitter preventing thundering-herd polling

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

/** Parameters for {@link ComputeNextBackgroundSyncAt}. */
export interface ComputeNextBackgroundSyncParams {
  Outcome: 'success' | 'reauth_required' | 'throttled' | 'transient_error';
  Now: Date;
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

async function isInboxBackgroundSyncJobActive(
  rv: RunView,
  systemUser: UserInfo,
): Promise<boolean> {
  try {
    const typeRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Scheduled Job Types',
        ExtraFilter: `DriverClass = '${EscapeSQLString(INBOX_BACKGROUND_SYNC_DRIVER_CLASS)}'`,
        Fields: ['ID'],
        MaxRows: 5,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!typeRes.Success || typeRes.Results.length === 0) {
      return false;
    }
    const typeIn = typeRes.Results.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');
    const jobRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Scheduled Jobs',
        ExtraFilter: `Status = 'Active' AND JobTypeID IN (${typeIn})`,
        Fields: ['ID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      systemUser,
    );
    return jobRes.Success && jobRes.Results.length > 0;
  } catch {
    return false;
  }
}

/**
 * Resolves organization-wide background sync governance settings from `MJ: Application Settings`
 * and checks whether the `Unified Inbox Background Sync` scheduled job is currently `Active`.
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

  const [settingsRes, jobEnabled] = await Promise.all([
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
    isInboxBackgroundSyncJobActive(rv, systemUser),
  ]);

  let minInterval = DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES;
  let defaultInterval: number | null = null;
  let allowUserOverride = true;

  if (settingsRes.Success) {
    for (const row of settingsRes.Results) {
      const key = row.Name?.trim().toLowerCase();
      if (key === INBOX_BG_SYNC_MIN_INTERVAL_SETTING.toLowerCase()) {
        const parsed = parsePositiveIntSetting(row.Value);
        if (parsed !== null) minInterval = Math.max(minInterval, parsed);
      } else if (key === INBOX_BG_SYNC_DEFAULT_INTERVAL_SETTING.toLowerCase()) {
        const parsed = parsePositiveIntSetting(row.Value);
        if (parsed !== null) {
          defaultInterval = defaultInterval === null ? parsed : Math.max(defaultInterval, parsed);
        }
      } else if (key === INBOX_BG_SYNC_ALLOW_OVERRIDE_SETTING.toLowerCase()) {
        const parsed = parseBooleanSetting(row.Value);
        if (parsed === false) allowUserOverride = false;
      }
    }
  }

  const effectiveDefault = Math.max(
    minInterval,
    Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, defaultInterval ?? DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES),
  );

  return {
    DefaultIntervalMinutes: effectiveDefault,
    MinIntervalMinutes: minInterval,
    AllowUserOverride: allowUserOverride,
    BackgroundSyncJobEnabled: jobEnabled,
  };
}

/**
 * Computes the effective per-account background sync interval in minutes, honoring
 * `AllowUserOverride` and strictly clamping to `[MinIntervalMinutes, 1440]`.
 */
export function ComputeEffectiveAccountSyncIntervalMinutes(
  accountOverrideMinutes: number | null | undefined,
  orgPolicy: Pick<OrgInboxBackgroundSyncPolicy, 'DefaultIntervalMinutes' | 'MinIntervalMinutes' | 'AllowUserOverride'>,
): number {
  const minMin = Math.max(1, Math.floor(orgPolicy.MinIntervalMinutes || DEFAULT_MIN_BACKGROUND_SYNC_INTERVAL_MINUTES));
  const fallback = Math.max(minMin, Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, Math.floor(orgPolicy.DefaultIntervalMinutes || DEFAULT_BACKGROUND_SYNC_INTERVAL_MINUTES)));
  if (!orgPolicy.AllowUserOverride) {
    return fallback;
  }
  if (typeof accountOverrideMinutes !== 'number' || !Number.isFinite(accountOverrideMinutes) || accountOverrideMinutes < 1) {
    return fallback;
  }
  return Math.max(minMin, Math.min(MAX_BACKGROUND_SYNC_INTERVAL_MINUTES, Math.floor(accountOverrideMinutes)));
}

/**
 * Computes the next `NextBackgroundSyncAt` timestamp for an account after a sync attempt.
 * - `'success'`: effective interval ± jitter, never below `MinIntervalMinutes`.
 * - `'reauth_required'`: `null` (pauses automatic retries until re-authenticated).
 * - `'throttled'` / `'transient_error'`: exponential backoff floored by `RetryAfterSeconds` + jitter.
 */
export function ComputeNextBackgroundSyncAt(params: ComputeNextBackgroundSyncParams): Date | null {
  if (params.Outcome === 'reauth_required') {
    return null;
  }
  const rng = params.Tuning?.Random ?? Math.random;
  const nowMs = params.Now.getTime();
  const minMs = Math.max(1, params.OrgPolicy.MinIntervalMinutes) * 60_000;

  if (params.Outcome === 'success') {
    const intervalMin = ComputeEffectiveAccountSyncIntervalMinutes(params.AccountOverrideMinutes, params.OrgPolicy);
    const baseMs = intervalMin * 60_000;
    const jitterPct = Math.max(0, Math.min(50, params.Tuning?.JitterMaxPercent ?? DEFAULT_JITTER_MAX_PERCENT));
    const jitterFactor = jitterPct > 0 ? 1 + ((rng() * 2 - 1) * jitterPct) / 100 : 1;
    const delayMs = Math.max(minMs, Math.round(baseMs * jitterFactor));
    return new Date(nowMs + delayMs);
  }

  const errors = Math.max(1, Math.floor(params.ConsecutiveSyncErrors ?? 1));
  const baseBackoffSec = Math.max(5, Math.floor(params.Tuning?.BaseBackoffSeconds ?? DEFAULT_BACKOFF_BASE_SECONDS));
  const maxBackoffSec = Math.max(baseBackoffSec, Math.floor((params.Tuning?.MaxBackoffMinutes ?? DEFAULT_BACKOFF_MAX_MINUTES) * 60));
  const expSec = Math.min(maxBackoffSec, baseBackoffSec * Math.pow(2, Math.min(errors - 1, MAX_ERROR_BACKOFF_EXPONENT)));
  const retryFloorSec =
    typeof params.RetryAfterSeconds === 'number' && Number.isFinite(params.RetryAfterSeconds) && params.RetryAfterSeconds > 0
      ? Math.ceil(params.RetryAfterSeconds)
      : 0;
  const effectiveSec = Math.max(expSec, retryFloorSec);
  const jitterPct = Math.max(0, Math.min(25, params.Tuning?.JitterMaxPercent ?? DEFAULT_JITTER_MAX_PERCENT));
  const positiveJitter = jitterPct > 0 ? 1 + (rng() * jitterPct) / 100 : 1;
  return new Date(nowMs + Math.round(effectiveSec * 1000 * positiveJitter));
}

/** Strips bearer tokens, refresh tokens, and excess whitespace from diagnostic error strings. */
export function SanitizeInboxSyncErrorMessage(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return 'Unknown inbox sync error.';
  const redacted = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(access_token|refresh_token|client_secret|authorization)\s*[:=]\s*["']?[^\s"',}]+["']?/gi, (_m, key: string) => `${key}=[REDACTED]`)
    .replace(/\s+/g, ' ')
    .trim();
  if (!redacted) return 'Unknown inbox sync error.';
  return redacted.length > MAX_SANITIZED_SYNC_ERROR_CHARS
    ? `${redacted.slice(0, MAX_SANITIZED_SYNC_ERROR_CHARS - 3)}...`
    : redacted;
}

/**
 * Classifies a sync error or partial-failure message into canonical `HealthStatus`,
 * reauth-required detection, throttling detection, and optional `Retry-After` seconds.
 */
export function ClassifyInboxSyncFailure(
  errOrMessage: unknown,
  explicitHealthStatus?: MJInboxAccountEntity['HealthStatus'],
  explicitRetryAfterSeconds?: number,
): InboxSyncFailureClassification {
  const rawMessage =
    errOrMessage instanceof Error
      ? errOrMessage.message
      : typeof errOrMessage === 'string'
        ? errOrMessage
        : String(errOrMessage ?? 'Unknown sync error');
  const sanitized = SanitizeInboxSyncErrorMessage(rawMessage);
  const retryAfterSeconds =
    (typeof explicitRetryAfterSeconds === 'number' && explicitRetryAfterSeconds > 0
      ? Math.ceil(explicitRetryAfterSeconds)
      : undefined) ?? ExtractRetryAfterSecondsFromError(errOrMessage);

  const channelHealth = errOrMessage instanceof InboxChannelError ? errOrMessage.HealthStatus : explicitHealthStatus;
  const reauthRegex = /\b401\b|invalid_auth|token_revoked|invalid_grant|expired\s+token|token\s+expired|requires\s+re-?authentication|reauth\s+required|unauthorized|interaction_required|invalidauthenticationtoken/i;
  const throttleRegex = /\b429\b|ratelimited|rate[\s_-]?limit|throttl|too\s+many\s+requests/i;

  if (channelHealth === 'Reauth Required' || reauthRegex.test(rawMessage)) {
    return {
      HealthStatus: 'Reauth Required',
      IsReauthRequired: true,
      IsThrottled: false,
      SanitizedMessage: sanitized,
    };
  }
  if (channelHealth === 'Throttled' || retryAfterSeconds !== undefined || throttleRegex.test(rawMessage)) {
    return {
      HealthStatus: 'Throttled',
      IsReauthRequired: false,
      IsThrottled: true,
      RetryAfterSeconds: retryAfterSeconds,
      SanitizedMessage: sanitized,
    };
  }
  return {
    HealthStatus: channelHealth ?? 'Disconnected',
    IsReauthRequired: false,
    IsThrottled: false,
    SanitizedMessage: sanitized,
  };
}

/**
 * Dispatches a single re-authentication alert to the owning user via `NotificationEngine`
 * (type `Inbox Reauth Required`), falling back to a direct in-app `MJ: User Notifications`
 * row when the notification type has not yet been seeded in the instance.
 */
export async function SendOnceOnlyReauthNotification(
  params: SendInboxReauthNotificationParams,
): Promise<boolean> {
  const accountLabel = params.AccountDisplayLabel?.trim() || params.AddressOrHandle?.trim() || 'Connected Inbox Account';
  const channelNote = params.ChannelDisplayName?.trim() ? ` (${params.ChannelDisplayName.trim()})` : '';
  const title = `Reconnect ${accountLabel}${channelNote}`;
  const detail = params.ErrorMessage?.trim()
    ? ` Background sync paused: ${SanitizeInboxSyncErrorMessage(params.ErrorMessage)}`
    : ' Background sync has been paused until you reconnect this account.';
  const message = `Your Unified Inbox account "${accountLabel}" requires re-authentication.${detail}`;

  try {
    await NotificationEngine.Instance.Config(false, params.OwnerUser, params.Provider);
    const result = await NotificationEngine.Instance.SendNotification(
      {
        userId: params.OwnerUser.ID,
        typeNameOrId: INBOX_REAUTH_NOTIFICATION_TYPE,
        title,
        message,
        resourceEntityName: 'MJ: Inbox Accounts',
        resourceRecordId: params.AccountID,
        resourceConfiguration: {
          AccountID: params.AccountID,
          Action: 'ReconnectInboxAccount',
        },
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
      `Inbox reauth NotificationEngine delivery fell back to direct in-app notification for account '${params.AccountID}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return writeDirectInAppReauthNotification(params, title, message);
}

async function writeDirectInAppReauthNotification(
  params: SendInboxReauthNotificationParams,
  title: string,
  message: string,
): Promise<boolean> {
  try {
    const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(params.Provider, params.OwnerUser);
    const notif = await params.Provider.GetEntityObject<MJUserNotificationEntity>(
      'MJ: User Notifications',
      systemUser,
    );
    notif.UserID = params.OwnerUser.ID;
    notif.Title = title;
    notif.Message = message;
    notif.Unread = true;
    notif.ResourceRecordID = params.AccountID;
    const saved = await notif.Save();
    if (!saved) {
      LogError(
        `Inbox reauth fallback notification save failed for account '${params.AccountID}': ${notif.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    LogError(
      `Inbox reauth fallback notification threw for account '${params.AccountID}': ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}
