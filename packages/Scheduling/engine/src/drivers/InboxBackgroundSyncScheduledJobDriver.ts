import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    MJGlobal,
    RegisterClass,
    RequiresSubclass,
    UUIDMap,
    UUIDSet,
} from '@memberjunction/global';
import type {
    NotificationContent,
    ScheduledJobConfiguration,
    ScheduledJobResult,
} from '@memberjunction/scheduling-base-types';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';

/** Default bounded batch size of overdue Inbox accounts processed per scheduled sweep. */
export const DEFAULT_INBOX_BG_SYNC_BATCH_SIZE = 50; // bounds wall-clock and API volume per 1-minute sweep
/** Hard upper cap on accounts processed in a single scheduled sweep. */
const HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE = 500; // prevents runaway single-tick scans on large tenants
/** Default concurrent account sync workers per scheduled sweep. */
export const DEFAULT_INBOX_BG_SYNC_CONCURRENCY = 5; // balances throughput with provider rate-limit hygiene
/** Hard upper cap on concurrent account sync workers per scheduled sweep. */
const HARD_MAX_INBOX_BG_SYNC_CONCURRENCY = 20; // protects DB pool and external OAuth endpoints from bursts
/** Default per-account atomic sync lease duration in seconds (7 minutes). */
export const DEFAULT_INBOX_BG_SYNC_LEASE_SECONDS = 420; // matches spInboxAcquireAccountSyncLease default TTL
/** Minimum per-account atomic sync lease duration in seconds. */
const MIN_INBOX_BG_SYNC_LEASE_SECONDS = 30; // matches spInboxAcquireAccountSyncLease lower floor
/** Maximum per-account atomic sync lease duration in seconds. */
const MAX_INBOX_BG_SYNC_LEASE_SECONDS = 3600; // matches spInboxAcquireAccountSyncLease upper ceiling
/** Default symmetric schedule jitter percentage applied to next-sync timestamps. */
const DEFAULT_INBOX_BG_SYNC_JITTER_PERCENT = 15; // +/-15% schedule jitter preventing synchronized bursts
/** Maximum allowed jitter percentage. */
const MAX_INBOX_BG_SYNC_JITTER_PERCENT = 50; // prevents schedules from collapsing below half their interval
/** Default base exponential backoff in seconds after a transient sync failure. */
const DEFAULT_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS = 60; // 60s initial retry delay on transient failures
/** Maximum configurable base backoff in seconds (1 hour). */
const MAX_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS = 3600; // bounds initial backoff step
/** Default maximum exponential backoff ceiling in minutes for repeated transient errors. */
const DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES = 60; // 60m upper cap on transient backoff
/** Maximum configurable backoff ceiling in minutes (24 hours). */
const MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES = 1440; // 24h ceiling on backoff configuration
/** Default maximum per-account start stagger in milliseconds to smooth provider bursts. */
const DEFAULT_INBOX_BG_SYNC_MAX_STAGGER_MS = 1500; // spreads concurrent worker starts across 1.5s
/** Maximum configurable per-account start stagger in milliseconds. */
const HARD_MAX_INBOX_BG_SYNC_STAGGER_MS = 30_000; // bounds pre-sync stagger delay
/** Maximum characters retained in the job-level ErrorMessage summary. */
const MAX_INBOX_BG_SYNC_ERROR_SUMMARY_CHARS = 500; // keeps ScheduledJobRun.ErrorMessage concise
/** Maximum keyset pages scanned per sweep before saving continuation cursor for next tick (R2-H09). */
const MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP = 100; // scans up to 10,000 ineligible rows before yielding to next tick
/** Page size for active scheduled job and role-membership keyset pagination (R2-H01, R2-H08). */
const KEYSET_METADATA_PAGE_SIZE = 100; // avoids 20-row or 25-row truncation caps

/** Driver registration key for the `InboxService`-backed executor in `@memberjunction/inbox-server`. */
export const INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY = 'InboxServiceBackgroundSyncExecutor';
/** Driver class name of the authoritative Unified Inbox Background Sync scheduled job. */
export const INBOX_BACKGROUND_SYNC_JOB_DRIVER_CLASS = 'InboxBackgroundSyncScheduledJobDriver';
/** Lowercased channel driver classes lacking live inbound SyncAccount (H10). */
export const INBOX_NON_INBOUND_DRIVER_CLASSES: ReadonlySet<string> = new Set([
    // All active first-party drivers (including TeamsDelegatedChannels and Slack) now implement live inbound SyncAccount.
]);

const REDACT_JSON_SECRET_REGEX =
    /("(?:access_token|refresh_token|id_token|client_secret|password|secret|authorization|api_key|apikey|x-api-key)"\s*:\s*)"[^"]*"/gi;
const REDACT_KV_SECRET_REGEX =
    /\b(access_token|refresh_token|id_token|client_secret|password|secret|api_key|apikey|sig|code|pwd)\s*([=:])\s*["']?([^\s&'",;}\]]+)["']?/gi;
const REDACT_AUTH_HEADER_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const REDACT_JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

/** Central diagnostic sanitizer for all Unified Inbox background sync error paths (R2-M02). */
export function SanitizeInboxBackgroundSyncError(raw: string): string {
    return raw
        .replace(REDACT_JSON_SECRET_REGEX, '$1"[REDACTED]"')
        .replace(REDACT_AUTH_HEADER_REGEX, '$1 [REDACTED]')
        .replace(REDACT_JWT_REGEX, '[REDACTED_JWT]')
        .replace(REDACT_KV_SECRET_REGEX, '$1$2[REDACTED]')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Returns `true` when `driverClass` supports live inbound background sync (H10). */
export function IsInboxDriverInboundCapable(driverClass: string | null | undefined): boolean {
    const norm = (driverClass ?? '').trim().toLowerCase();
    return norm.length > 0 && !INBOX_NON_INBOUND_DRIVER_CLASSES.has(norm);
}

/** Returns `true` for shared mailbox account scopes (`Org Shared` or legacy `'Shared'` alias, R2-H01). */
export function IsSharedInboxAccountScope(scope: string | null | undefined): boolean {
    const norm = (scope ?? '').trim().toLowerCase();
    return norm === 'org shared' || norm === 'shared';
}

/** Configuration JSON schema for `InboxBackgroundSyncScheduledJobDriver`. */
export interface InboxBackgroundSyncJobConfiguration extends ScheduledJobConfiguration {
    BatchSize?: number;
    MaxConcurrency?: number;
    LeaseDurationSeconds?: number;
    JitterMaxPercent?: number;
    BaseBackoffSeconds?: number;
    MaxBackoffMinutes?: number;
    MaxStaggerMs?: number;
    /** Optional allowlist of `InboxChannelType.DriverClass` values to restrict this job to. */
    ChannelDriverClasses?: string[];
    /** Optional explicit allowlist of `MJ: Inbox Accounts.ID` UUIDs for targeted runs. */
    AccountIDs?: string[];
}

/** Normalized & validated configuration returned by {@link ParseAndValidateInboxBackgroundSyncJobConfiguration}. */
export interface ValidatedInboxBackgroundSyncJobConfig {
    Valid: boolean;
    Errors: string[];
    /** `true` when an explicit empty allowlist (`AccountIDs: []` or `ChannelDriverClasses: []`) matches zero accounts (R2-M13). */
    MatchNone: boolean;
    Settings: NormalizedBackgroundSyncSettings;
}

/** Exact per-job coverage predicate preserved for account-level evaluation (R2-H08, R2-M13). */
export interface ActiveInboxBackgroundSyncJobPredicate {
    JobID: string;
    /** `null` = all inbound-capable drivers; otherwise lowercased allowlist. */
    DriverFilter: ReadonlySet<string> | null;
    /** `null` = all accounts; otherwise lowercased UUID allowlist. */
    AccountIdFilter: ReadonlySet<string> | null;
}

/** Authoritative coverage status of active `Unified Inbox Background Sync` scheduled job(s). */
export interface ActiveInboxBackgroundSyncCoverage {
    Status: 'active' | 'inactive' | 'unknown';
    /**
     * Summary of unrestricted-account jobs (`null` = unrestricted all inbound-capable drivers;
     * empty Set = only account-targeted jobs exist or no unrestricted drivers are covered).
     */
    AllowedDriverClasses: ReadonlySet<string> | null;
    /** Complete per-job predicates (driver + account filters) for exact account coverage checks (R2-H08). */
    JobPredicates?: ReadonlyArray<ActiveInboxBackgroundSyncJobPredicate>;
    ErrorMessage?: string;
}

/**
 * Shared strict configuration parser & validator used identically by BOTH job execution
 * and active coverage resolution so malformed or invalid job configs never widen or
 * falsely advertise coverage (R2-M13).
 */
export function ParseAndValidateInboxBackgroundSyncJobConfiguration(
    rawConfig: string | null | undefined
): ValidatedInboxBackgroundSyncJobConfig {
    const errors: string[] = [];
    let parsed: Record<string, unknown> = {};
    if (typeof rawConfig === 'string' && rawConfig.trim().length > 0) {
        try {
            const candidate: unknown = JSON.parse(rawConfig);
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
                errors.push('Configuration must be a JSON object.');
            } else {
                parsed = candidate as Record<string, unknown>;
            }
        } catch {
            errors.push('Configuration must be valid JSON.');
        }
    }

    const SUPPORTED_CONFIG_KEYS = new Set<string>([
        'BatchSize',
        'MaxConcurrency',
        'LeaseDurationSeconds',
        'JitterMaxPercent',
        'BaseBackoffSeconds',
        'MaxBackoffMinutes',
        'MaxStaggerMs',
        'ChannelDriverClasses',
        'AccountIDs',
    ]);
    for (const key of Object.keys(parsed)) {
        if (!SUPPORTED_CONFIG_KEYS.has(key)) {
            errors.push(`Unrecognized configuration property '${key}'.`);
        }
    }

    const cfg = parsed as InboxBackgroundSyncJobConfiguration;
    checkBoundedIntError(errors, 'BatchSize', cfg.BatchSize, 1, HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE);
    checkBoundedIntError(errors, 'MaxConcurrency', cfg.MaxConcurrency, 1, HARD_MAX_INBOX_BG_SYNC_CONCURRENCY);
    checkBoundedIntError(
        errors,
        'LeaseDurationSeconds',
        cfg.LeaseDurationSeconds,
        MIN_INBOX_BG_SYNC_LEASE_SECONDS,
        MAX_INBOX_BG_SYNC_LEASE_SECONDS
    );
    checkBoundedIntError(errors, 'JitterMaxPercent', cfg.JitterMaxPercent, 0, MAX_INBOX_BG_SYNC_JITTER_PERCENT);
    checkBoundedIntError(errors, 'BaseBackoffSeconds', cfg.BaseBackoffSeconds, 5, MAX_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS);
    checkBoundedIntError(errors, 'MaxBackoffMinutes', cfg.MaxBackoffMinutes, 1, MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES);
    checkBoundedIntError(errors, 'MaxStaggerMs', cfg.MaxStaggerMs, 0, HARD_MAX_INBOX_BG_SYNC_STAGGER_MS);

    const effBaseSec =
        typeof cfg.BaseBackoffSeconds === 'number' && Number.isFinite(cfg.BaseBackoffSeconds)
            ? cfg.BaseBackoffSeconds
            : DEFAULT_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS;
    const effMaxMin =
        typeof cfg.MaxBackoffMinutes === 'number' && Number.isFinite(cfg.MaxBackoffMinutes)
            ? cfg.MaxBackoffMinutes
            : DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES;
    if (effBaseSec > effMaxMin * 60) {
        errors.push('BaseBackoffSeconds must not exceed MaxBackoffMinutes * 60.');
    }

    let matchNone = false;
    let channelDriverClasses: string[] | undefined;
    if (cfg.ChannelDriverClasses !== undefined) {
        if (
            !Array.isArray(cfg.ChannelDriverClasses) ||
            cfg.ChannelDriverClasses.some((c) => typeof c !== 'string' || c.trim().length === 0)
        ) {
            errors.push('ChannelDriverClasses must be an array of non-empty strings when specified.');
        } else {
            const cleaned = cfg.ChannelDriverClasses.map((c) => c.trim()).filter((c) => IsInboxDriverInboundCapable(c));
            channelDriverClasses = cleaned;
            if (cfg.ChannelDriverClasses.length === 0 || cleaned.length === 0) {
                matchNone = true;
            }
        }
    }

    let accountIds: string[] | undefined;
    if (cfg.AccountIDs !== undefined) {
        if (
            !Array.isArray(cfg.AccountIDs) ||
            cfg.AccountIDs.some((id) => typeof id !== 'string' || !IsValidUUID(id.trim()))
        ) {
            errors.push('AccountIDs must be an array of valid UUID strings when specified.');
        } else {
            const cleaned = cfg.AccountIDs.map((id) => id.trim());
            accountIds = cleaned;
            if (cleaned.length === 0) {
                matchNone = true;
            }
        }
    }

    return {
        Valid: errors.length === 0,
        Errors: errors,
        MatchNone: matchNone,
        Settings: {
            BatchSize: clampInt(cfg.BatchSize, DEFAULT_INBOX_BG_SYNC_BATCH_SIZE, 1, HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE),
            MaxConcurrency: clampInt(
                cfg.MaxConcurrency,
                DEFAULT_INBOX_BG_SYNC_CONCURRENCY,
                1,
                HARD_MAX_INBOX_BG_SYNC_CONCURRENCY
            ),
            LeaseDurationSeconds: clampInt(
                cfg.LeaseDurationSeconds,
                DEFAULT_INBOX_BG_SYNC_LEASE_SECONDS,
                MIN_INBOX_BG_SYNC_LEASE_SECONDS,
                MAX_INBOX_BG_SYNC_LEASE_SECONDS
            ),
            JitterMaxPercent: clampInt(
                cfg.JitterMaxPercent,
                DEFAULT_INBOX_BG_SYNC_JITTER_PERCENT,
                0,
                MAX_INBOX_BG_SYNC_JITTER_PERCENT
            ),
            BaseBackoffSeconds: clampInt(
                cfg.BaseBackoffSeconds,
                DEFAULT_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS,
                5,
                MAX_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS
            ),
            MaxBackoffMinutes: clampInt(
                cfg.MaxBackoffMinutes,
                DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES,
                1,
                MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES
            ),
            MaxStaggerMs: clampInt(
                cfg.MaxStaggerMs,
                DEFAULT_INBOX_BG_SYNC_MAX_STAGGER_MS,
                0,
                HARD_MAX_INBOX_BG_SYNC_STAGGER_MS
            ),
            ChannelDriverClasses: channelDriverClasses,
            AccountIDs: accountIds,
        },
    };
}

/**
 * Returns `true` when an unrestricted active background sync job covers `driverClass` globally
 * (i.e., with no `AccountIDs` restriction). For per-account checks, prefer
 * {@link IsInboxAccountCoveredByBackgroundSync} (R2-H08).
 */
export function IsInboxDriverCoveredByBackgroundSync(
    driverClass: string | null | undefined,
    coverage: ActiveInboxBackgroundSyncCoverage
): boolean {
    if (coverage.Status !== 'active' || !IsInboxDriverInboundCapable(driverClass)) {
        return false;
    }
    const normDriver = (driverClass ?? '').trim().toLowerCase();
    if (coverage.JobPredicates) {
        return coverage.JobPredicates.some(
            (pred) => pred.AccountIdFilter === null && (pred.DriverFilter === null || pred.DriverFilter.has(normDriver))
        );
    }
    if (coverage.AllowedDriverClasses === null) {
        return true;
    }
    return coverage.AllowedDriverClasses.has(normDriver);
}

/**
 * Evaluates whether a specific Inbox account (`accountId`, `driverClass`) is covered by at least
 * one valid active `Unified Inbox Background Sync` job predicate (R2-H08, R2-M13).
 */
export function IsInboxAccountCoveredByBackgroundSync(
    accountId: string | null | undefined,
    driverClass: string | null | undefined,
    coverage: ActiveInboxBackgroundSyncCoverage
): boolean {
    if (coverage.Status !== 'active' || !IsInboxDriverInboundCapable(driverClass)) {
        return false;
    }
    const normDriver = (driverClass ?? '').trim().toLowerCase();
    const normAccountId = (accountId ?? '').trim().toLowerCase();
    if (coverage.JobPredicates) {
        return coverage.JobPredicates.some((pred) => {
            const driverMatch = pred.DriverFilter === null || pred.DriverFilter.has(normDriver);
            if (!driverMatch) return false;
            if (pred.AccountIdFilter === null) return true;
            return normAccountId.length > 0 && pred.AccountIdFilter.has(normAccountId);
        });
    }
    return IsInboxDriverCoveredByBackgroundSync(driverClass, coverage);
}

/**
 * Single authoritative coverage resolver shared by the scheduler, Work Surface Poll,
 * and `InboxListChannelsServerOperation`. Keyset-paginates ALL active jobs, validates every
 * job configuration with {@link ParseAndValidateInboxBackgroundSyncJobConfiguration}, and
 * preserves per-job driver + account predicates (R2-H08, R2-M13).
 */
export async function ResolveActiveInboxBackgroundSyncCoverage(
    provider: IMetadataProvider | undefined,
    systemUser: UserInfo
): Promise<ActiveInboxBackgroundSyncCoverage> {
    try {
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const jobTypeRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Scheduled Job Types',
                ExtraFilter: `DriverClass = '${INBOX_BACKGROUND_SYNC_JOB_DRIVER_CLASS}'`,
                Fields: ['ID'],
                MaxRows: 20,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!jobTypeRes.Success) {
            return {
                Status: 'unknown',
                AllowedDriverClasses: null,
                JobPredicates: [],
                ErrorMessage: jobTypeRes.ErrorMessage || 'Failed to query MJ: Scheduled Job Types',
            };
        }
        if (jobTypeRes.Results.length === 0) {
            return { Status: 'inactive', AllowedDriverClasses: null, JobPredicates: [] };
        }
        const jobTypeIn = jobTypeRes.Results.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');

        const allActiveJobs: Array<{ ID: string; Configuration?: string | null }> = [];
        let lastJobId: string | null = null;
        for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP; page++) {
            const keyset = lastJobId ? ` AND ID > '${EscapeSQLString(lastJobId)}'` : '';
            const activeJobsRes = await rv.RunView<{ ID: string; Configuration?: string | null }>(
                {
                    EntityName: 'MJ: Scheduled Jobs',
                    ExtraFilter: `Status = 'Active' AND JobTypeID IN (${jobTypeIn})${keyset}`,
                    Fields: ['ID', 'Configuration'],
                    OrderBy: 'ID ASC',
                    MaxRows: KEYSET_METADATA_PAGE_SIZE,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!activeJobsRes.Success) {
                return {
                    Status: 'unknown',
                    AllowedDriverClasses: null,
                    JobPredicates: [],
                    ErrorMessage:
                        activeJobsRes.ErrorMessage || 'Failed to query active Unified Inbox Background Sync jobs',
                };
            }
            if (activeJobsRes.Results.length === 0) break;
            allActiveJobs.push(...activeJobsRes.Results);
            lastJobId = activeJobsRes.Results[activeJobsRes.Results.length - 1].ID;
            if (activeJobsRes.Results.length < KEYSET_METADATA_PAGE_SIZE) break;
        }

        if (allActiveJobs.length === 0) {
            return { Status: 'inactive', AllowedDriverClasses: null, JobPredicates: [] };
        }

        const predicates: ActiveInboxBackgroundSyncJobPredicate[] = [];
        const unrestrictedDrivers = new Set<string>();
        let hasUnrestrictedAllDrivers = false;

        for (const job of allActiveJobs) {
            const parsed = ParseAndValidateInboxBackgroundSyncJobConfiguration(job.Configuration);
            if (!parsed.Valid || parsed.MatchNone) {
                // R2-M13: Malformed, invalid, or match-none configurations NEVER advertise affirmative coverage
                continue;
            }
            const driverFilter =
                parsed.Settings.ChannelDriverClasses !== undefined
                    ? new Set(parsed.Settings.ChannelDriverClasses.map((d) => d.trim().toLowerCase()))
                    : null;
            const accountIdFilter =
                parsed.Settings.AccountIDs !== undefined
                    ? new Set(parsed.Settings.AccountIDs.map((id) => id.trim().toLowerCase()))
                    : null;

            predicates.push({
                JobID: job.ID,
                DriverFilter: driverFilter,
                AccountIdFilter: accountIdFilter,
            });

            if (accountIdFilter === null) {
                if (driverFilter === null) {
                    hasUnrestrictedAllDrivers = true;
                } else {
                    for (const d of driverFilter) {
                        unrestrictedDrivers.add(d);
                    }
                }
            }
        }

        if (predicates.length === 0) {
            return { Status: 'inactive', AllowedDriverClasses: new Set<string>(), JobPredicates: [] };
        }

        return {
            Status: 'active',
            AllowedDriverClasses: hasUnrestrictedAllDrivers ? null : unrestrictedDrivers,
            JobPredicates: predicates,
        };
    } catch (error) {
        return {
            Status: 'unknown',
            AllowedDriverClasses: null,
            JobPredicates: [],
            ErrorMessage: SanitizeInboxBackgroundSyncError(error instanceof Error ? error.message : String(error)),
        };
    }
}

/** Minimal discovered account record used by the scheduled background sync driver. */
export interface DueInboxAccountCandidate {
    ID: string;
    ChannelTypeID: string;
    ChannelDriverClass: string;
    AccountScope: 'Personal' | 'Org Shared' | 'Shared' | 'Native Virtual';
    OwnerUserID: string | null;
    UserConnectedAccountID: string | null;
    CredentialID: string | null;
    AgentID: string | null;
    SyncPolicyJSON: string | null;
    DisplayLabel: string;
    NextBackgroundSyncAt: string | null;
}

/** Request payload passed from the scheduled job driver to the registered Inbox sync executor. */
export interface InboxBackgroundAccountSyncRequest {
    Provider: IMetadataProvider;
    /** Strictly the account owner's `UserInfo` — NEVER System user for personal accounts. */
    OwnerUser: UserInfo;
    AccountID: string;
    LeaseDurationSeconds: number;
    JitterMaxPercent: number;
    BaseBackoffSeconds: number;
    MaxBackoffMinutes: number;
    /** Enforce atomic DB due check inside `spInboxAcquireAccountSyncLease` (H06). */
    RequireBackgroundDue?: boolean;
    /** Job driver restriction revalidated inside the lease after account/channel reload (R2-M01). */
    AllowedDriverClasses?: ReadonlySet<string>;
    /** Job account restriction revalidated inside the lease after reload (R2-M01). */
    AllowedAccountIDs?: ReadonlySet<string>;
    OnHeartbeat?: () => void;
}

/** Structured outcome returned by the registered Inbox sync executor. */
export interface InboxBackgroundAccountSyncOutcome {
    Success: boolean;
    SyncedThreads: number;
    SyncedMessages: number;
    AlreadyInProgress?: boolean;
    LeaseLost?: boolean;
    BookkeepingFailed?: boolean;
    HealthStatus?: 'Healthy' | 'Reauth Required' | 'Throttled' | 'Disconnected';
    RetryAfterSeconds?: number;
    ReauthNotified?: boolean;
    /** True when the provider lacks tenant-admin-consented OAuth scopes (non-fatal graceful degradation). */
    AdminConsentRequired?: boolean;
    /** Missing delegated OAuth scopes when {@link AdminConsentRequired} is true. */
    MissingScopes?: string[];
    NextBackgroundSyncAt?: string | null;
    ErrorMessage?: string;
}

/** Request payload for independent reauth lifecycle reconciliation (R2-H05, R2-H07). */
export interface InboxReauthReconcileRequest {
    Provider: IMetadataProvider;
    SystemUser: UserInfo;
    AccountIDs?: readonly string[];
    ChannelDriverClasses?: readonly string[];
}

/** Outcome of the independent reauth lifecycle reconciliation pass (R2-H05, R2-H07). */
export interface InboxReauthReconcileOutcome {
    AccountsResetAfterReconnect: number;
    PendingNotificationsDelivered: number;
    Errors: string[];
    /** `true` when Pass A or Pass B reached its bounded page cap and persisted a continuation cursor (`R4-M02`). */
    Truncated?: boolean;
}

/**
 * Decoupled bridge base class letting `@memberjunction/scheduling-engine` invoke
 * `InboxService.SyncAccount` in `@memberjunction/inbox-server` via ClassFactory without
 * introducing a circular package dependency.
 */
@RequiresSubclass()
export abstract class BaseInboxBackgroundSyncExecutor {
    public abstract SyncAccount(
        request: InboxBackgroundAccountSyncRequest
    ): Promise<InboxBackgroundAccountSyncOutcome>;

    public async ReconcileReauthAccounts(
        _request: InboxReauthReconcileRequest
    ): Promise<InboxReauthReconcileOutcome> {
        return { AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] };
    }
}

/** Injectable dependencies for deterministic unit testing without mocking globals. */
export interface InboxBackgroundSyncDriverDependencies {
    DiscoverAccounts?: (params: {
        SystemUser: UserInfo;
        Provider: IMetadataProvider;
        Now: Date;
        BatchSize: number;
        ChannelDriverClasses?: readonly string[];
        AccountIDs?: readonly string[];
    }) => Promise<DueInboxAccountCandidate[]>;
    ResolveAccountOwner?: (params: {
        Account: DueInboxAccountCandidate;
        Provider: IMetadataProvider;
        SystemUser: UserInfo;
    }) => Promise<UserInfo | null>;
    ExecuteAccountSync?: (
        request: InboxBackgroundAccountSyncRequest
    ) => Promise<InboxBackgroundAccountSyncOutcome>;
    ReconcileReauthAccounts?: (
        request: InboxReauthReconcileRequest
    ) => Promise<InboxReauthReconcileOutcome>;
    Now?: () => Date;
    Random?: () => number;
    Sleep?: (ms: number) => Promise<void>;
}

interface NormalizedBackgroundSyncSettings {
    BatchSize: number;
    MaxConcurrency: number;
    LeaseDurationSeconds: number;
    JitterMaxPercent: number;
    BaseBackoffSeconds: number;
    MaxBackoffMinutes: number;
    MaxStaggerMs: number;
    ChannelDriverClasses?: string[];
    AccountIDs?: string[];
}

interface BackgroundSyncBatchTotals {
    AccountsDiscovered: number;
    AccountsProcessed: number;
    AccountsSucceeded: number;
    AccountsSkippedLocked: number;
    AccountsSkippedInactive: number;
    AccountsSkippedNoEligiblePrincipal: number;
    AccountsLeaseLost: number;
    AccountsReauthRequired: number;
    AccountsAdminConsentRequired: number;
    AccountsThrottled: number;
    AccountsFailed: number;
    ReauthAccountsReset: number;
    SyncedThreads: number;
    SyncedMessages: number;
    ReauthNotificationsSent: number;
    ReauthReconciliationTruncated: boolean;
    Failures: string[];
}

interface GlobalUserCacheRef {
    FindUser?: (params: { ID: string }) => Promise<UserInfo | null>;
    GetSystemUser?: () => UserInfo | null;
}

interface IndependentProviderCapable {
    CreateIndependentInstance?: () => Promise<IMetadataProvider>;
}

interface DiscoveryContinuationCursor {
    Phase: 'unscheduled' | 'overdue';
    LastID: string | null;
    LastNextIso?: string;
    /** Exact raw timestamp string from the DB when available (prevents sub-ms Date truncation loops, R4-M03). */
    LastNextRaw?: string;
}

/** Scoped continuation cursors keyed by DB/provider identity + schedule ID + configuration fingerprint (R2-H09 / R4-M03). */
const discoveryContinuationByScopeKey = new Map<string, DiscoveryContinuationCursor>();
const discoveryContinuationByProvider = new WeakMap<IMetadataProvider, Map<string, DiscoveryContinuationCursor>>();

function resolveDriverContinuationScope(
    provider: IMetadataProvider,
    scheduleId: string,
    settings: NormalizedBackgroundSyncSettings
): { Store: Map<string, DiscoveryContinuationCursor>; Key: string } {
    const configKey = JSON.stringify({
        drivers: settings.ChannelDriverClasses ? [...settings.ChannelDriverClasses].sort() : null,
        accounts: settings.AccountIDs ? [...settings.AccountIDs].sort() : null,
    });
    const suffix = `${scheduleId}|${configKey}`;
    const cfg = (provider as { PlatformKey?: string; MJCoreSchemaName?: string; ConfigData?: { Host?: string; Database?: string; Port?: number } });
    const platform = typeof cfg.PlatformKey === 'string' ? cfg.PlatformKey.trim().toLowerCase() : '';
    const host = typeof cfg.ConfigData?.Host === 'string' ? cfg.ConfigData.Host.trim().toLowerCase() : '';
    const db = typeof cfg.ConfigData?.Database === 'string' ? cfg.ConfigData.Database.trim() : '';
    const schema = typeof cfg.MJCoreSchemaName === 'string' ? cfg.MJCoreSchemaName.trim() : '__mj';
    const port = typeof cfg.ConfigData?.Port === 'number' && Number.isFinite(cfg.ConfigData.Port) ? String(cfg.ConfigData.Port) : '';
    if (platform && host && db) {
        return {
            Store: discoveryContinuationByScopeKey,
            Key: `${platform}:${host}:${port}:${db}:${schema}|${suffix}`,
        };
    }
    let provMap = discoveryContinuationByProvider.get(provider);
    if (!provMap) {
        provMap = new Map<string, DiscoveryContinuationCursor>();
        discoveryContinuationByProvider.set(provider, provMap);
    }
    return { Store: provMap, Key: suffix };
}

/**
 * Scheduled job driver that sweeps active Unified Inbox accounts (most overdue first) and
 * delegates every account to the canonical `InboxService.SyncAccount` pipeline under that
 * account's owner `UserInfo`.
 */
@RegisterClass(BaseScheduledJob, INBOX_BACKGROUND_SYNC_JOB_DRIVER_CLASS)
export class InboxBackgroundSyncScheduledJobDriver extends BaseScheduledJob {
    private readonly customDiscoverFn?: NonNullable<InboxBackgroundSyncDriverDependencies['DiscoverAccounts']>;
    private readonly resolveOwnerFn: NonNullable<InboxBackgroundSyncDriverDependencies['ResolveAccountOwner']>;
    private readonly executeSyncFn: NonNullable<InboxBackgroundSyncDriverDependencies['ExecuteAccountSync']>;
    private readonly reconcileReauthFn: NonNullable<InboxBackgroundSyncDriverDependencies['ReconcileReauthAccounts']>;
    private readonly nowFn: () => Date;
    private readonly randomFn: () => number;
    private readonly sleepFn: (ms: number) => Promise<void>;

    constructor(deps?: InboxBackgroundSyncDriverDependencies) {
        super();
        this.customDiscoverFn = deps?.DiscoverAccounts;
        this.resolveOwnerFn = deps?.ResolveAccountOwner ?? defaultResolveInboxAccountOwner;
        this.executeSyncFn = deps?.ExecuteAccountSync ?? defaultExecuteInboxAccountSync;
        this.reconcileReauthFn = deps?.ReconcileReauthAccounts ?? defaultReconcileReauthAccounts;
        this.nowFn = deps?.Now ?? (() => new Date());
        this.randomFn = deps?.Random ?? Math.random;
        this.sleepFn = deps?.Sleep ?? defaultSleepMs;
    }

    /** Sweeps overdue accounts every minute with bounded batches — high-frequency by design. */
    public override get IsHighFrequencyByDesign(): boolean {
        return true;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const parsed = ParseAndValidateInboxBackgroundSyncJobConfiguration(context.Schedule?.Configuration);
        if (!parsed.Valid) {
            return {
                Success: false,
                ErrorMessage: truncateSummary(parsed.Errors.join('; ')),
            };
        }

        const settings = parsed.Settings;
        const totals = createEmptyTotals();

        if (parsed.MatchNone) {
            return buildBatchResult(totals);
        }

        try {
            const systemUser = await resolveSystemUserForInboxDiscovery(context.ContextUser, context.Provider);

            // R2-H05 & R2-H07: Reconcile missed reconnect resets and retry pending reauth notifications
            // independently of normal due-account discovery so paused accounts never stall indefinitely.
            try {
                const reconcileOutcome = await this.reconcileReauthFn({
                    Provider: context.Provider,
                    SystemUser: systemUser,
                    AccountIDs: settings.AccountIDs,
                    ChannelDriverClasses: settings.ChannelDriverClasses,
                });
                totals.ReauthAccountsReset += reconcileOutcome.AccountsResetAfterReconnect;
                totals.ReauthNotificationsSent += reconcileOutcome.PendingNotificationsDelivered;
                if (reconcileOutcome.Truncated) {
                    totals.ReauthReconciliationTruncated = true;
                }
                for (const errMsg of reconcileOutcome.Errors) {
                    totals.Failures.push(`ReauthReconcile: ${SanitizeInboxBackgroundSyncError(errMsg)}`);
                }
            } catch (recErr) {
                const safeRec = SanitizeInboxBackgroundSyncError(
                    recErr instanceof Error ? recErr.message : String(recErr)
                );
                LogError(`[InboxBackgroundSyncScheduledJobDriver] Reauth reconciliation error: ${safeRec}`);
                totals.Failures.push(`ReauthReconcile: ${safeRec}`);
            }

            const eligibleWork = this.customDiscoverFn
                ? await this.discoverViaCustomHook(systemUser, settings, context.Provider, totals)
                : await this.discoverEligibleBatchPaged(
                      context.Schedule?.ID ?? 'default',
                      systemUser,
                      settings,
                      context.Provider,
                      totals
                  );

            if (eligibleWork.length === 0) {
                return buildBatchResult(totals);
            }

            await this.runBoundedWorkerPool(eligibleWork, settings, context, totals);
            return buildBatchResult(totals);
        } catch (err) {
            const message = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
            LogError(`[InboxBackgroundSyncScheduledJobDriver] Sweep failed: ${message}`);
            return {
                Success: false,
                ErrorMessage: truncateSummary(message),
                Details: { ...totals },
            };
        }
    }

    public ValidateConfiguration(schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        const parsed = ParseAndValidateInboxBackgroundSyncJobConfiguration(schedule?.Configuration);
        for (const msg of parsed.Errors) {
            result.Errors.push(
                new ValidationErrorInfo('Configuration', msg, schedule?.Configuration, ValidationErrorType.Failure)
            );
        }
        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(
        _context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const d = (result.Details ?? {}) as Partial<BackgroundSyncBatchTotals>;
        const status = result.Success ? 'Completed' : 'Completed with Errors';
        const body = [
            `Unified Inbox Background Sync ${status}`,
            `Accounts Discovered: ${d.AccountsDiscovered ?? 0}`,
            `Accounts Succeeded: ${d.AccountsSucceeded ?? 0}`,
            `Accounts Skipped (Locked): ${d.AccountsSkippedLocked ?? 0}`,
            `Accounts Skipped (No Eligible Principal): ${d.AccountsSkippedNoEligiblePrincipal ?? 0}`,
            `Accounts Lease Lost: ${d.AccountsLeaseLost ?? 0}`,
            `Accounts Reauth Required: ${d.AccountsReauthRequired ?? 0}`,
            `Accounts Admin Consent Required: ${d.AccountsAdminConsentRequired ?? 0}`,
            `Accounts Throttled: ${d.AccountsThrottled ?? 0}`,
            `Accounts Failed: ${d.AccountsFailed ?? 0}`,
            `Reauth Accounts Reset: ${d.ReauthAccountsReset ?? 0}`,
            `Threads Synced: ${d.SyncedThreads ?? 0}`,
            `Messages Synced: ${d.SyncedMessages ?? 0}`,
            `Reauth Notifications Sent: ${d.ReauthNotificationsSent ?? 0}`,
            result.ErrorMessage ? `Errors: ${result.ErrorMessage}` : '',
        ]
            .filter(Boolean)
            .join('\n');
        return {
            Subject: `Unified Inbox Background Sync — ${status}`,
            Body: body,
            Priority: result.Success ? 'Normal' : 'High',
        };
    }

    private async discoverViaCustomHook(
        systemUser: UserInfo,
        settings: NormalizedBackgroundSyncSettings,
        provider: IMetadataProvider,
        totals: BackgroundSyncBatchTotals
    ): Promise<Array<{ Account: DueInboxAccountCandidate; Owner: UserInfo }>> {
        const candidates = await this.customDiscoverFn!({
            SystemUser: systemUser,
            Provider: provider,
            Now: this.nowFn(),
            BatchSize: settings.BatchSize,
            ChannelDriverClasses: settings.ChannelDriverClasses,
            AccountIDs: settings.AccountIDs,
        });
        totals.AccountsDiscovered = candidates.length;
        const eligible: Array<{ Account: DueInboxAccountCandidate; Owner: UserInfo }> = [];
        await this.filterPageForEligiblePrincipals(candidates, eligible, settings.BatchSize, systemUser, provider, totals);
        return eligible;
    }

    /**
     * R2-H09: Streams keyset-paginated due accounts and resolves execution principals INLINE per page
     * until `settings.BatchSize` eligible accounts are collected or the due queue is exhausted.
     * Prevents inactive/ineligible leading accounts from starving later eligible accounts.
     */
    private async discoverEligibleBatchPaged(
        jobKey: string,
        systemUser: UserInfo,
        settings: NormalizedBackgroundSyncSettings,
        provider: IMetadataProvider,
        totals: BackgroundSyncBatchTotals
    ): Promise<Array<{ Account: DueInboxAccountCandidate; Owner: UserInfo }>> {
        const rv = RunView.FromMetadataProvider(provider);
        const contScope = resolveDriverContinuationScope(provider, jobKey, settings);
        const activeChannels = await loadActiveInboxChannelMap(rv, systemUser, settings.ChannelDriverClasses);
        if (activeChannels.Size === 0) {
            contScope.Store.delete(contScope.Key);
            return [];
        }

        const channelIdsIn = [...activeChannels.Keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const accountIdsClause =
            settings.AccountIDs && settings.AccountIDs.length > 0
                ? ` AND ID IN (${settings.AccountIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`
                : '';
        const nowIso = EscapeSQLString(this.nowFn().toISOString());
        const pageSize = Math.min(HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE, Math.max(settings.BatchSize * 2, 50));
        const leaseOpenFilter = `(SyncLeaseOwner IS NULL OR SyncLeaseExpiresAt IS NULL OR SyncLeaseExpiresAt <= '${nowIso}')`;
        const cooldownOpenFilter = `(ProviderRetryAfterUntil IS NULL OR ProviderRetryAfterUntil <= '${nowIso}')`;
        const baseFilter =
            `IsActive = 1 AND HealthStatus <> 'Reauth Required' AND ChannelTypeID IN (${channelIdsIn}) AND ${leaseOpenFilter} AND ${cooldownOpenFilter}${accountIdsClause}`;
        const fields = [
            'ID',
            'ChannelTypeID',
            'AccountScope',
            'OwnerUserID',
            'UserConnectedAccountID',
            'CredentialID',
            'AgentID',
            'SyncPolicyJSON',
            'DisplayLabel',
            'NextBackgroundSyncAt',
        ];

        const seen = new UUIDSet();
        const eligible: Array<{ Account: DueInboxAccountCandidate; Owner: UserInfo }> = [];
        const savedCursor = contScope.Store.get(contScope.Key);
        let pagesScanned = 0;

        // Phase 1: Unscheduled due accounts (NextBackgroundSyncAt IS NULL)
        if (!savedCursor || savedCursor.Phase === 'unscheduled') {
            let lastUnscheduledId: string | null = savedCursor?.Phase === 'unscheduled' ? savedCursor.LastID : null;
            while (pagesScanned < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && eligible.length < settings.BatchSize) {
                pagesScanned++;
                const keyset = lastUnscheduledId ? ` AND ID > '${EscapeSQLString(lastUnscheduledId)}'` : '';
                const res = await rv.RunView<RawDueAccountRow>(
                    {
                        EntityName: 'MJ: Inbox Accounts',
                        ExtraFilter: `${baseFilter} AND NextBackgroundSyncAt IS NULL${keyset}`,
                        OrderBy: 'ID ASC',
                        MaxRows: pageSize,
                        Fields: fields,
                        BypassCache: true,
                        ResultType: 'simple',
                    },
                    systemUser
                );
                if (!res.Success) {
                    throw new Error(
                        `Failed to discover unscheduled due Inbox accounts: ${res.ErrorMessage || 'unknown error'}`
                    );
                }
                if (res.Results.length === 0) break;
                lastUnscheduledId = res.Results[res.Results.length - 1].ID;
                const mapped = mapRawDueAccounts(res.Results, activeChannels, seen);
                totals.AccountsDiscovered += mapped.length;
                await this.filterPageForEligiblePrincipals(
                    mapped,
                    eligible,
                    settings.BatchSize,
                    systemUser,
                    provider,
                    totals
                );
                if (res.Results.length < pageSize) break;
                if (pagesScanned >= MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && eligible.length < settings.BatchSize) {
                    contScope.Store.set(contScope.Key, { Phase: 'unscheduled', LastID: lastUnscheduledId });
                    return eligible;
                }
            }
            // R3-M04: If Phase 1 finished on the exact final page of the scan budget (short or empty
            // final page), Phase 2 will execute 0 queries this sweep — persist the phase transition to
            // 'overdue' so the next sweep starts directly in Phase 2 instead of re-scanning Phase 1 forever!
            if (pagesScanned >= MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && eligible.length < settings.BatchSize) {
                contScope.Store.set(contScope.Key, { Phase: 'overdue', LastID: null });
                return eligible;
            }
        }

        // Phase 2: Overdue scheduled accounts (NextBackgroundSyncAt <= now, oldest first)
        let lastOverdueNextToken: string | null =
            savedCursor?.Phase === 'overdue' ? (savedCursor.LastNextRaw ?? savedCursor.LastNextIso ?? null) : null;
        let lastOverdueId: string | null = savedCursor?.Phase === 'overdue' ? savedCursor.LastID : null;
        let prevOverdueTailKey: string | null = null;
        while (pagesScanned < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && eligible.length < settings.BatchSize) {
            pagesScanned++;
            const keyset =
                lastOverdueNextToken && lastOverdueId
                    ? ` AND (NextBackgroundSyncAt > '${EscapeSQLString(lastOverdueNextToken)}' OR (NextBackgroundSyncAt = '${EscapeSQLString(lastOverdueNextToken)}' AND ID > '${EscapeSQLString(lastOverdueId)}'))`
                    : lastOverdueNextToken
                      ? ` AND NextBackgroundSyncAt >= '${EscapeSQLString(lastOverdueNextToken)}'`
                      : '';
            const res = await rv.RunView<RawDueAccountRow>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `${baseFilter} AND NextBackgroundSyncAt IS NOT NULL AND NextBackgroundSyncAt <= '${nowIso}'${keyset}`,
                    OrderBy: 'NextBackgroundSyncAt ASC, ID ASC',
                    MaxRows: pageSize,
                    Fields: fields,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!res.Success) {
                throw new Error(
                    `Failed to discover overdue due Inbox accounts: ${res.ErrorMessage || 'unknown error'}`
                );
            }
            if (res.Results.length === 0) break;
            const tail = res.Results[res.Results.length - 1];
            const rawTailTs =
                typeof tail.NextBackgroundSyncAt === 'string' && tail.NextBackgroundSyncAt.trim().length > 0
                    ? tail.NextBackgroundSyncAt.trim()
                    : normalizeIsoTimestamp(tail.NextBackgroundSyncAt);
            const curTailKey = `${rawTailTs ?? ''}|${tail.ID}`;
            const mapped = mapRawDueAccounts(res.Results, activeChannels, seen);
            totals.AccountsDiscovered += mapped.length;
            await this.filterPageForEligiblePrincipals(
                mapped,
                eligible,
                settings.BatchSize,
                systemUser,
                provider,
                totals
            );
            // R4-M03: Explicit non-progress guard — if sub-ms DB timestamp rounding ever causes an
            // identical tail key or zero newly-seen rows on a full page, advance strictly by +1ms!
            if (curTailKey === prevOverdueTailKey || mapped.length === 0) {
                const parsedMs = rawTailTs ? Date.parse(rawTailTs) : Number.NaN;
                if (Number.isFinite(parsedMs)) {
                    lastOverdueNextToken = new Date(parsedMs + 1).toISOString();
                    lastOverdueId = null;
                    prevOverdueTailKey = null;
                    continue;
                }
                break;
            }
            prevOverdueTailKey = curTailKey;
            lastOverdueId = tail.ID;
            lastOverdueNextToken = rawTailTs;
            if (res.Results.length < pageSize) break;
            if (pagesScanned >= MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && eligible.length < settings.BatchSize) {
                contScope.Store.set(contScope.Key, {
                    Phase: 'overdue',
                    LastID: lastOverdueId,
                    LastNextIso: normalizeIsoTimestamp(tail.NextBackgroundSyncAt) ?? undefined,
                    LastNextRaw: lastOverdueNextToken ?? undefined,
                });
                return eligible;
            }
        }

        // Completed a full scan cleanly — reset continuation cursor to head for next sweep
        contScope.Store.delete(contScope.Key);
        return eligible;
    }

    private async filterPageForEligiblePrincipals(
        candidates: ReadonlyArray<DueInboxAccountCandidate>,
        eligible: Array<{ Account: DueInboxAccountCandidate; Owner: UserInfo }>,
        batchSize: number,
        systemUser: UserInfo,
        provider: IMetadataProvider,
        totals: BackgroundSyncBatchTotals
    ): Promise<void> {
        if (this.resolveOwnerFn === defaultResolveInboxAccountOwner && !isGlobalUserCacheAvailable()) {
            throw new Error(
                'UserCache is unavailable during Inbox background sync principal resolution; failing sweep instead of skipping accounts.'
            );
        }
        for (const account of candidates) {
            if (eligible.length >= batchSize) break;
            let owner: UserInfo | null = null;
            try {
                owner = await this.resolveOwnerFn({ Account: account, Provider: provider, SystemUser: systemUser });
            } catch (err) {
                const safeErr = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
                totals.AccountsFailed++;
                totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'} (principal): ${safeErr}`);
                continue;
            }
            if (!owner || owner.IsActive === false) {
                totals.AccountsSkippedInactive++;
                totals.AccountsSkippedNoEligiblePrincipal++;
                continue;
            }
            eligible.push({ Account: account, Owner: owner });
        }
    }

    private async runBoundedWorkerPool(
        work: ReadonlyArray<{ Account: DueInboxAccountCandidate; Owner: UserInfo }>,
        settings: NormalizedBackgroundSyncSettings,
        context: ScheduledJobExecutionContext,
        totals: BackgroundSyncBatchTotals
    ): Promise<void> {
        let nextIndex = 0;
        const providerCapable = context.Provider as IMetadataProvider & IndependentProviderCapable;
        const desiredWorkers = Math.min(settings.MaxConcurrency, work.length);
        let workerProviders: IMetadataProvider[] = [context.Provider];

        // R2-H10 / R3-M05: Allocate and verify the COMPLETE worker-provider set upfront so every
        // concurrent worker owns a distinct provider instance (different from context.Provider AND
        // from every sibling worker). Serialize to concurrency = 1 if any clone aliases or fails.
        if (desiredWorkers > 1 && typeof providerCapable.CreateIndependentInstance === 'function') {
            try {
                const allocated: IMetadataProvider[] = [];
                const seenProviders = new Set<IMetadataProvider>([context.Provider]);
                let allDistinct = true;
                for (let i = 0; i < desiredWorkers; i++) {
                    const clone = await providerCapable.CreateIndependentInstance();
                    if (!clone || seenProviders.has(clone)) {
                        allDistinct = false;
                        break;
                    }
                    seenProviders.add(clone);
                    allocated.push(clone);
                }
                if (allDistinct && allocated.length === desiredWorkers) {
                    workerProviders = allocated;
                }
            } catch {
                workerProviders = [context.Provider];
            }
        }

        const workerCount = workerProviders.length;
        const canRunParallel = workerCount > 1;
        const allowedDrivers = settings.ChannelDriverClasses
            ? new Set(settings.ChannelDriverClasses.map((d) => d.trim().toLowerCase()))
            : undefined;
        const allowedAccounts = settings.AccountIDs
            ? new Set(settings.AccountIDs.map((id) => id.trim().toLowerCase()))
            : undefined;

        const runWorker = async (workerProvider: IMetadataProvider): Promise<void> => {
            while (true) {
                const idx = nextIndex++;
                if (idx >= work.length) return;
                const item = work[idx];
                await this.syncSingleAccountIsolated(
                    item.Account,
                    item.Owner,
                    idx,
                    settings,
                    context,
                    totals,
                    canRunParallel,
                    workerProvider,
                    allowedDrivers,
                    allowedAccounts
                );
            }
        };

        const workers: Array<Promise<void>> = [];
        for (let i = 0; i < workerCount; i++) {
            workers.push(runWorker(workerProviders[i]));
        }
        await Promise.all(workers);
    }

    private async syncSingleAccountIsolated(
        account: DueInboxAccountCandidate,
        owner: UserInfo,
        itemIndex: number,
        settings: NormalizedBackgroundSyncSettings,
        context: ScheduledJobExecutionContext,
        totals: BackgroundSyncBatchTotals,
        canCloneProvider: boolean,
        preClonedProvider: IMetadataProvider | undefined,
        allowedDrivers: ReadonlySet<string> | undefined,
        allowedAccounts: ReadonlySet<string> | undefined
    ): Promise<void> {
        try {
            if (itemIndex > 0 && settings.MaxStaggerMs > 0) {
                const staggerMs = Math.floor(this.randomFn() * settings.MaxStaggerMs);
                if (staggerMs > 0) {
                    await this.sleepFn(staggerMs);
                }
            }
            if (context.heartbeat) {
                await Promise.resolve(context.heartbeat()).catch((hbErr: unknown) => {
                    const safeHb = SanitizeInboxBackgroundSyncError(hbErr instanceof Error ? hbErr.message : String(hbErr));
                    LogError(`[InboxBackgroundSyncScheduledJobDriver] Scheduler heartbeat warning: ${safeHb}`);
                });
            }

            const accountProvider =
                preClonedProvider ??
                (canCloneProvider ? await resolveIsolatedAccountProvider(context.Provider) : context.Provider);
            const outcome = await this.executeSyncFn({
                Provider: accountProvider,
                OwnerUser: owner,
                AccountID: account.ID,
                LeaseDurationSeconds: settings.LeaseDurationSeconds,
                JitterMaxPercent: settings.JitterMaxPercent,
                BaseBackoffSeconds: settings.BaseBackoffSeconds,
                MaxBackoffMinutes: settings.MaxBackoffMinutes,
                RequireBackgroundDue: true,
                AllowedDriverClasses: allowedDrivers,
                AllowedAccountIDs: allowedAccounts,
                OnHeartbeat: () => {
                    if (context.heartbeat) {
                        void Promise.resolve(context.heartbeat()).catch((hbErr: unknown) => {
                            const safeHb = SanitizeInboxBackgroundSyncError(
                                hbErr instanceof Error ? hbErr.message : String(hbErr)
                            );
                            LogError(`[InboxBackgroundSyncScheduledJobDriver] Scheduler lease heartbeat warning: ${safeHb}`);
                        });
                    }
                },
            });

            totals.AccountsProcessed++;
            recordAccountOutcome(account, outcome, totals);
        } catch (err) {
            totals.AccountsProcessed++;
            totals.AccountsFailed++;
            const safeMsg = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
            LogError(
                `[InboxBackgroundSyncScheduledJobDriver] Isolated failure for account '${account.ID}' (${account.ChannelDriverClass}): ${safeMsg}`
            );
            totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'}: ${safeMsg}`);
        }
    }
}

function createEmptyTotals(): BackgroundSyncBatchTotals {
    return {
        AccountsDiscovered: 0,
        AccountsProcessed: 0,
        AccountsSucceeded: 0,
        AccountsSkippedLocked: 0,
        AccountsSkippedInactive: 0,
        AccountsSkippedNoEligiblePrincipal: 0,
        AccountsLeaseLost: 0,
        AccountsReauthRequired: 0,
        AccountsAdminConsentRequired: 0,
        AccountsThrottled: 0,
        AccountsFailed: 0,
        ReauthAccountsReset: 0,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ReauthNotificationsSent: 0,
        ReauthReconciliationTruncated: false,
        Failures: [],
    };
}

function recordAccountOutcome(
    account: DueInboxAccountCandidate,
    outcome: InboxBackgroundAccountSyncOutcome,
    totals: BackgroundSyncBatchTotals
): void {
    if (outcome.AlreadyInProgress) {
        totals.AccountsSkippedLocked++;
        return;
    }
    if (outcome.LeaseLost) {
        totals.AccountsLeaseLost++;
        const safeErr = SanitizeInboxBackgroundSyncError(
            outcome.ErrorMessage || 'Account sync lease lost before completion.'
        );
        totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'} (lease lost): ${safeErr}`);
        return;
    }
    totals.SyncedThreads += outcome.SyncedThreads ?? 0;
    totals.SyncedMessages += outcome.SyncedMessages ?? 0;
    if (outcome.ReauthNotified) {
        totals.ReauthNotificationsSent++;
    }
    if (outcome.AdminConsentRequired) {
        totals.AccountsAdminConsentRequired++;
        return;
    }
    if (outcome.Success) {
        totals.AccountsSucceeded++;
        return;
    }
    if (outcome.HealthStatus === 'Reauth Required' && !outcome.BookkeepingFailed) {
        totals.AccountsReauthRequired++;
        return;
    }
    if (outcome.HealthStatus === 'Throttled') {
        totals.AccountsThrottled++;
        if (!outcome.BookkeepingFailed) {
            return;
        }
    }
    totals.AccountsFailed++;
    const safeErr = SanitizeInboxBackgroundSyncError(outcome.ErrorMessage || 'Account sync failed.');
    totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'}: ${safeErr}`);
}

/** R2-M05: Single authoritative batch-result builder used by every exit path. */
function buildBatchResult(totals: BackgroundSyncBatchTotals): ScheduledJobResult {
    const errorSummary =
        totals.Failures.length > 0 ? truncateSummary(totals.Failures.join('; ')) : undefined;
    return {
        Success: totals.AccountsFailed === 0 && totals.AccountsLeaseLost === 0 && totals.Failures.length === 0,
        ErrorMessage: errorSummary,
        Details: { ...totals },
    };
}

function checkBoundedIntError(
    errors: string[],
    fieldName: string,
    raw: unknown,
    min: number,
    max: number
): void {
    if (raw === undefined) return;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
        errors.push(`${fieldName} must be an integer between ${min} and ${max} when specified.`);
    }
}

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(raw)));
}

function truncateSummary(text: string): string {
    return text.length > MAX_INBOX_BG_SYNC_ERROR_SUMMARY_CHARS
        ? `${text.slice(0, MAX_INBOX_BG_SYNC_ERROR_SUMMARY_CHARS - 3)}...`
        : text;
}

async function defaultSleepMs(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
        const handle = setTimeout(resolve, ms);
        if (typeof handle.unref === 'function') {
            handle.unref();
        }
    });
}

async function resolveIsolatedAccountProvider(provider: IMetadataProvider): Promise<IMetadataProvider> {
    const capable = provider as IMetadataProvider & IndependentProviderCapable;
    if (typeof capable.CreateIndependentInstance === 'function') {
        return await capable.CreateIndependentInstance();
    }
    return provider;
}

async function resolveSystemUserForInboxDiscovery(
    fallbackContextUser: UserInfo,
    provider: IMetadataProvider
): Promise<UserInfo> {
    const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheRef }).___SINGLETON__UserCache;
    return (
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        userCache?.GetSystemUser?.() ??
        fallbackContextUser
    );
}

/**
 * Discovers due active `MJ: Inbox Accounts` belonging to active inbound-capable
 * `MJ: Inbox Channel Types` (excluding any drivers listed in `INBOX_NON_INBOUND_DRIVER_CLASSES`), strictly ordered
 * most-overdue first (`NextBackgroundSyncAt ASC NULLS FIRST`, tie-broken by `ID ASC`).
 */
export async function DiscoverDueInboxAccounts(params: {
    SystemUser: UserInfo;
    Provider: IMetadataProvider;
    Now: Date;
    BatchSize: number;
    ChannelDriverClasses?: readonly string[];
    AccountIDs?: readonly string[];
}): Promise<DueInboxAccountCandidate[]> {
    const rv = RunView.FromMetadataProvider(params.Provider);
    const activeChannels = await loadActiveInboxChannelMap(rv, params.SystemUser, params.ChannelDriverClasses);
    if (activeChannels.Size === 0) {
        return [];
    }

    const channelIdsIn = [...activeChannels.Keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const accountIdsClause =
        params.AccountIDs && params.AccountIDs.length > 0
            ? ` AND ID IN (${params.AccountIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`
            : '';
    const nowIso = EscapeSQLString(params.Now.toISOString());
    const pageSize = Math.min(HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE, Math.max(params.BatchSize * 2, 50));
    const leaseOpenFilter = `(SyncLeaseOwner IS NULL OR SyncLeaseExpiresAt IS NULL OR SyncLeaseExpiresAt <= '${nowIso}')`;
    const cooldownOpenFilter = `(ProviderRetryAfterUntil IS NULL OR ProviderRetryAfterUntil <= '${nowIso}')`;
    const baseFilter =
        `IsActive = 1 AND HealthStatus <> 'Reauth Required' AND ChannelTypeID IN (${channelIdsIn}) AND ${leaseOpenFilter} AND ${cooldownOpenFilter}${accountIdsClause}`;
    const fields = [
        'ID',
        'ChannelTypeID',
        'AccountScope',
        'OwnerUserID',
        'UserConnectedAccountID',
        'CredentialID',
        'AgentID',
        'SyncPolicyJSON',
        'DisplayLabel',
        'NextBackgroundSyncAt',
    ];

    const seen = new UUIDSet();
    const out: DueInboxAccountCandidate[] = [];

    let lastUnscheduledId: string | null = null;
    for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && out.length < params.BatchSize; page++) {
        const keyset = lastUnscheduledId ? ` AND ID > '${EscapeSQLString(lastUnscheduledId)}'` : '';
        const res = await rv.RunView<RawDueAccountRow>(
            {
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: `${baseFilter} AND NextBackgroundSyncAt IS NULL${keyset}`,
                OrderBy: 'ID ASC',
                MaxRows: pageSize,
                Fields: fields,
                BypassCache: true,
                ResultType: 'simple',
            },
            params.SystemUser
        );
        if (!res.Success) {
            throw new Error(`Failed to discover unscheduled due Inbox accounts: ${res.ErrorMessage || 'unknown error'}`);
        }
        if (res.Results.length === 0) break;
        lastUnscheduledId = res.Results[res.Results.length - 1].ID;
        const mapped = mapRawDueAccounts(res.Results, activeChannels, seen);
        for (const item of mapped) {
            if (out.length >= params.BatchSize) break;
            out.push(item);
        }
        if (res.Results.length < pageSize) break;
    }

    let lastOverdueNextIso: string | null = null;
    let lastOverdueId: string | null = null;
    for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP && out.length < params.BatchSize; page++) {
        const keyset =
            lastOverdueNextIso && lastOverdueId
                ? ` AND (NextBackgroundSyncAt > '${EscapeSQLString(lastOverdueNextIso)}' OR (NextBackgroundSyncAt = '${EscapeSQLString(lastOverdueNextIso)}' AND ID > '${EscapeSQLString(lastOverdueId)}'))`
                : '';
        const res = await rv.RunView<RawDueAccountRow>(
            {
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: `${baseFilter} AND NextBackgroundSyncAt IS NOT NULL AND NextBackgroundSyncAt <= '${nowIso}'${keyset}`,
                OrderBy: 'NextBackgroundSyncAt ASC, ID ASC',
                MaxRows: pageSize,
                Fields: fields,
                BypassCache: true,
                ResultType: 'simple',
            },
            params.SystemUser
        );
        if (!res.Success) {
            throw new Error(`Failed to discover overdue due Inbox accounts: ${res.ErrorMessage || 'unknown error'}`);
        }
        if (res.Results.length === 0) break;
        const tail = res.Results[res.Results.length - 1];
        lastOverdueId = tail.ID;
        lastOverdueNextIso = normalizeIsoTimestamp(tail.NextBackgroundSyncAt);
        const mapped = mapRawDueAccounts(res.Results, activeChannels, seen);
        for (const item of mapped) {
            if (out.length >= params.BatchSize) break;
            out.push(item);
        }
        if (res.Results.length < pageSize) break;
    }

    return out;
}

interface RawDueAccountRow {
    ID: string;
    ChannelTypeID: string;
    AccountScope: string;
    OwnerUserID?: string | null;
    UserConnectedAccountID?: string | null;
    CredentialID?: string | null;
    AgentID?: string | null;
    SyncPolicyJSON?: string | null;
    DisplayLabel?: string | null;
    NextBackgroundSyncAt?: string | Date | null;
}

function normalizeIsoTimestamp(raw: string | Date | null | undefined): string | null {
    if (raw instanceof Date) return raw.toISOString();
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
    return null;
}

function mapRawDueAccounts(
    rows: ReadonlyArray<RawDueAccountRow>,
    activeChannels: UUIDMap<string>,
    seen: UUIDSet
): DueInboxAccountCandidate[] {
    const mapped: DueInboxAccountCandidate[] = [];
    for (const row of rows) {
        if (!row.ID || seen.Has(row.ID)) continue;
        const driverClass = activeChannels.Get(row.ChannelTypeID);
        if (!driverClass) continue;
        seen.Add(row.ID);
        const scope: DueInboxAccountCandidate['AccountScope'] = IsSharedInboxAccountScope(row.AccountScope)
            ? 'Org Shared'
            : row.AccountScope === 'Native Virtual'
              ? 'Native Virtual'
              : 'Personal';
        mapped.push({
            ID: row.ID,
            ChannelTypeID: row.ChannelTypeID,
            ChannelDriverClass: driverClass,
            AccountScope: scope,
            OwnerUserID: row.OwnerUserID ?? null,
            UserConnectedAccountID: row.UserConnectedAccountID ?? null,
            CredentialID: row.CredentialID ?? null,
            AgentID: row.AgentID ?? null,
            SyncPolicyJSON: row.SyncPolicyJSON ?? null,
            DisplayLabel: row.DisplayLabel ?? '',
            NextBackgroundSyncAt: normalizeIsoTimestamp(row.NextBackgroundSyncAt),
        });
    }
    return mapped;
}

async function loadActiveInboxChannelMap(
    rv: RunView,
    systemUser: UserInfo,
    allowedDriverClasses?: readonly string[]
): Promise<UUIDMap<string>> {
    const res = await rv.RunView<{ ID: string; DriverClass: string }>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: 'IsActive = 1',
            Fields: ['ID', 'DriverClass'],
            BypassCache: true,
            ResultType: 'simple',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(`Failed to load active MJ: Inbox Channel Types: ${res.ErrorMessage || 'unknown error'}`);
    }
    const allowSet =
        allowedDriverClasses && allowedDriverClasses.length > 0
            ? new Set(allowedDriverClasses.map((c) => c.trim().toLowerCase()))
            : null;
    const map = new UUIDMap<string>();
    for (const ch of res.Results) {
        if (!ch.ID || !ch.DriverClass) continue;
        const normDriver = ch.DriverClass.trim().toLowerCase();
        if (!IsInboxDriverInboundCapable(normDriver)) continue;
        if (allowSet && !allowSet.has(normDriver)) continue;
        map.Set(ch.ID, ch.DriverClass);
    }
    return map;
}

/**
 * Resolves the exact active `UserInfo` execution principal for an Inbox account with
 * end-to-end credential and account-scope verification (R2-H01):
 * - If `UserConnectedAccountID` is set: ONLY the active owner of that `MJ: User Connected Accounts`
 *   record is eligible (delegated OAuth tokens belong strictly to that user).
 * - Personal accounts without `UserConnectedAccountID`: active `OwnerUserID` (or ownerless Agent
 *   Inbox with `CredentialID` / `MJCollaboration` via `BackgroundSyncPrincipalUserID` -> `Agent.OwnerUserID`
 *   -> `AuthorizedUserIDs` -> paginated `AuthorizedRoleIDs`).
 * - Org Shared accounts: active `OwnerUserID` -> `BackgroundSyncPrincipalUserID` ->
 *   `AuthorizedUserIDs` -> fully keyset-paginated `AuthorizedRoleIDs` members.
 * - NEVER falls back to `SystemUser`.
 */
export async function ResolveInboxAccountOwner(params: {
    Account: DueInboxAccountCandidate;
    Provider: IMetadataProvider;
    SystemUser: UserInfo;
}): Promise<UserInfo | null> {
    const { Account } = params;

    // 1. Delegated OAuth credential binding: execution principal MUST match UserConnectedAccount.UserID
    if (Account.UserConnectedAccountID) {
        const ucaOwnerId = await lookupConnectedAccountUserId(
            params.Provider,
            params.SystemUser,
            Account.UserConnectedAccountID
        );
        if (!ucaOwnerId) {
            return null;
        }
        // For personal accounts with OwnerUserID, enforce strict owner match with connected account
        if (Account.OwnerUserID && Account.OwnerUserID.trim().toLowerCase() !== ucaOwnerId.trim().toLowerCase()) {
            return null;
        }
        return lookupActiveUserById(ucaOwnerId);
    }

    // 2. Direct account owner
    if (Account.OwnerUserID) {
        return lookupActiveUserById(Account.OwnerUserID);
    }

    // 3. Ownerless accounts (Org Shared mailbox or ownerless Agent Inbox)
    const isShared = IsSharedInboxAccountScope(Account.AccountScope);
    const isOwnerlessAgent = Boolean(Account.AgentID);
    if (!isShared && !isOwnerlessAgent) {
        return null;
    }

    const policy = parseSyncPolicyPrincipals(Account.SyncPolicyJSON);

    if (policy.BackgroundSyncPrincipalUserID) {
        const user = await lookupActiveUserById(policy.BackgroundSyncPrincipalUserID);
        if (user) return user;
    }

    if (Account.AgentID) {
        const agentOwnerId = await lookupAgentOwnerUserId(params.Provider, params.SystemUser, Account.AgentID);
        if (agentOwnerId) {
            const user = await lookupActiveUserById(agentOwnerId);
            if (user) return user;
        }
    }

    for (const uid of policy.AuthorizedUserIDs) {
        const user = await lookupActiveUserById(uid);
        if (user) return user;
    }

    if (policy.AuthorizedRoleIDs.length > 0) {
        const roleUser = await lookupActiveUserForRoles(params.Provider, params.SystemUser, policy.AuthorizedRoleIDs);
        if (roleUser) return roleUser;
    }

    return null;
}

function parseSyncPolicyPrincipals(syncPolicyJson: string | null): {
    BackgroundSyncPrincipalUserID: string | null;
    AuthorizedUserIDs: string[];
    AuthorizedRoleIDs: string[];
} {
    if (!syncPolicyJson || !syncPolicyJson.trim()) {
        return { BackgroundSyncPrincipalUserID: null, AuthorizedUserIDs: [], AuthorizedRoleIDs: [] };
    }
    try {
        const parsed = JSON.parse(syncPolicyJson) as {
            BackgroundSyncPrincipalUserID?: unknown;
            AuthorizedUserIDs?: unknown;
            AuthorizedRoleIDs?: unknown;
        };
        const principal =
            typeof parsed?.BackgroundSyncPrincipalUserID === 'string' && parsed.BackgroundSyncPrincipalUserID.trim()
                ? parsed.BackgroundSyncPrincipalUserID.trim()
                : null;
        const users = Array.isArray(parsed?.AuthorizedUserIDs)
            ? parsed.AuthorizedUserIDs.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            : [];
        const roles = Array.isArray(parsed?.AuthorizedRoleIDs)
            ? parsed.AuthorizedRoleIDs.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            : [];
        return { BackgroundSyncPrincipalUserID: principal, AuthorizedUserIDs: users, AuthorizedRoleIDs: roles };
    } catch {
        return { BackgroundSyncPrincipalUserID: null, AuthorizedUserIDs: [], AuthorizedRoleIDs: [] };
    }
}

async function lookupConnectedAccountUserId(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    connectedAccountId: string
): Promise<string | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ UserID?: string | null }>(
        {
            EntityName: 'MJ: User Connected Accounts',
            ExtraFilter: `ID = '${EscapeSQLString(connectedAccountId)}'`,
            Fields: ['UserID'],
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'simple',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(
            `Failed to load connected account '${connectedAccountId}': ${res.ErrorMessage || 'unknown error'}`
        );
    }
    if (res.Results.length === 0) return null;
    return res.Results[0].UserID?.trim() || null;
}

async function lookupAgentOwnerUserId(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    agentId: string
): Promise<string | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ OwnerUserID?: string | null }>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `ID = '${EscapeSQLString(agentId)}'`,
            Fields: ['OwnerUserID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(`Failed to load agent '${agentId}': ${res.ErrorMessage || 'unknown error'}`);
    }
    if (res.Results.length === 0) return null;
    return res.Results[0].OwnerUserID?.trim() || null;
}

/** R2-H01: Keyset-paginates `MJ: User Roles` so inactive role members past row 25 never hide active members. */
async function lookupActiveUserForRoles(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    roleIds: readonly string[]
): Promise<UserInfo | null> {
    if (roleIds.length === 0) return null;
    const rv = RunView.FromMetadataProvider(provider);
    const roleIn = roleIds.map((r) => `'${EscapeSQLString(r)}'`).join(',');
    let lastId: string | null = null;
    for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES_PER_SWEEP; page++) {
        const keyset = lastId ? ` AND ID > '${EscapeSQLString(lastId)}'` : '';
        const res = await rv.RunView<{ ID?: string; UserID?: string | null }>(
            {
                EntityName: 'MJ: User Roles',
                ExtraFilter: `RoleID IN (${roleIn})${keyset}`,
                Fields: ['ID', 'UserID'],
                OrderBy: 'ID ASC',
                MaxRows: KEYSET_METADATA_PAGE_SIZE,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!res.Success) {
            throw new Error(`Failed to load MJ: User Roles for shared account principal resolution: ${res.ErrorMessage || 'unknown error'}`);
        }
        if (res.Results.length === 0) return null;
        for (const row of res.Results) {
            const uid = row.UserID?.trim();
            if (!uid) continue;
            const user = await lookupActiveUserById(uid);
            if (user) return user;
        }
        const tailId = res.Results[res.Results.length - 1].ID?.trim() || null;
        if (!tailId || res.Results.length < KEYSET_METADATA_PAGE_SIZE) break;
        lastId = tailId;
    }
    return null;
}

function isGlobalUserCacheAvailable(): boolean {
    const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheRef }).___SINGLETON__UserCache;
    return Boolean(userCache && typeof userCache.FindUser === 'function');
}

async function lookupActiveUserById(userId: string): Promise<UserInfo | null> {
    const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheRef }).___SINGLETON__UserCache;
    if (!userCache || typeof userCache.FindUser !== 'function') {
        return null;
    }
    const user = await userCache.FindUser({ ID: userId });
    if (!user || user.IsActive === false) {
        return null;
    }
    return user;
}

async function defaultExecuteInboxAccountSync(
    request: InboxBackgroundAccountSyncRequest
): Promise<InboxBackgroundAccountSyncOutcome> {
    const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseInboxBackgroundSyncExecutor>(
        BaseInboxBackgroundSyncExecutor,
        INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY
    );
    if (!resolution.Resolved || !resolution.Instance) {
        throw new Error(
            `No registered BaseInboxBackgroundSyncExecutor found for '${INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY}'. Ensure @memberjunction/inbox-server is loaded in server bootstrap.`
        );
    }
    return resolution.Instance.SyncAccount(request);
}

async function defaultReconcileReauthAccounts(
    request: InboxReauthReconcileRequest
): Promise<InboxReauthReconcileOutcome> {
    const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseInboxBackgroundSyncExecutor>(
        BaseInboxBackgroundSyncExecutor,
        INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY
    );
    if (!resolution.Resolved || !resolution.Instance) {
        return { AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] };
    }
    return resolution.Instance.ReconcileReauthAccounts(request);
}

const defaultResolveInboxAccountOwner = ResolveInboxAccountOwner;
