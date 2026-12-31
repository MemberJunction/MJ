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
/** Default maximum exponential backoff ceiling in minutes. */
const DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES = 60; // 60m upper cap on transient backoff
/** Maximum configurable backoff ceiling in minutes (24 hours). */
const MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES = 1440; // 24h ceiling on backoff configuration
/** Default maximum per-account start stagger in milliseconds to smooth provider bursts. */
const DEFAULT_INBOX_BG_SYNC_MAX_STAGGER_MS = 1500; // spreads concurrent worker starts across 1.5s
/** Maximum configurable per-account start stagger in milliseconds. */
const HARD_MAX_INBOX_BG_SYNC_STAGGER_MS = 30_000; // bounds pre-sync stagger delay
/** Oversampling multiplier when querying candidate rows so inactive owners/channels do not starve active accounts. */
const CANDIDATE_FETCH_OVERSAMPLE_MULTIPLIER = 3; // absorbs skipped inactive owners/channels before slicing to BatchSize
/** Maximum characters retained in the job-level ErrorMessage summary. */
const MAX_INBOX_BG_SYNC_ERROR_SUMMARY_CHARS = 500; // keeps ScheduledJobRun.ErrorMessage concise

/** Driver registration key for the `InboxService`-backed executor in `@memberjunction/inbox-server`. */
export const INBOX_SERVICE_BACKGROUND_SYNC_EXECUTOR_KEY = 'InboxServiceBackgroundSyncExecutor';
/** Driver class name of the authoritative Unified Inbox Background Sync scheduled job. */
export const INBOX_BACKGROUND_SYNC_JOB_DRIVER_CLASS = 'InboxBackgroundSyncScheduledJobDriver';
/** Max keyset scan pages per discovery slice eliminating candidate starvation (H12). */
const MAX_DISCOVERY_SCAN_PAGES = 10; // bounds per-tick DB pagination while skipping ineligible rows
/** Lowercased channel driver classes lacking live inbound SyncAccount (H10). */
export const INBOX_NON_INBOUND_DRIVER_CLASSES: ReadonlySet<string> = new Set([
    'slack', // SlackInboxProvider.SyncAccount is outbound-only until live inbound Slack sync ships
]);
const REDACT_JSON_SECRET_REGEX =
    /("(?:access_token|refresh_token|id_token|client_secret|password|secret|authorization|api_key|apikey|x-api-key)"\s*:\s*)"[^"]*"/gi;
const REDACT_KV_SECRET_REGEX =
    /\b(access_token|refresh_token|id_token|client_secret|password|secret|api_key|apikey|sig|code)\s*([=:])\s*([^\s&'",;}\]]+)/gi;
const REDACT_AUTH_HEADER_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const REDACT_JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

/** Authoritative coverage status of active Unified Inbox Background Sync jobs (H11, M15). */
export interface ActiveInboxBackgroundSyncCoverage {
    Status: 'active' | 'inactive' | 'unknown';
    /** `null` when at least one active job covers all inbound-capable drivers; otherwise lowercased allowlist. */
    AllowedDriverClasses: Set<string> | null;
    ErrorMessage?: string;
}

/** Normalizes canonical 'Org Shared' and alias 'Shared' account scope values (H02). */
export function IsSharedInboxAccountScope(scope: string | null | undefined): boolean {
    const normalized = (scope ?? '').trim().toLowerCase();
    return normalized === 'org shared' || normalized === 'shared';
}

/** Returns true when a channel driver supports live inbound background sync (H10). */
export function IsInboxDriverInboundCapable(driverClass: string | null | undefined): boolean {
    const lower = (driverClass ?? '').trim().toLowerCase();
    return lower.length > 0 && !INBOX_NON_INBOUND_DRIVER_CLASSES.has(lower);
}

/** Returns true when an active Unified Inbox Background Sync job covers the given channel driver class (H11). */
export function IsInboxDriverCoveredByBackgroundSync(
    driverClass: string | null | undefined,
    coverage: ActiveInboxBackgroundSyncCoverage
): boolean {
    if (coverage.Status !== 'active' || !IsInboxDriverInboundCapable(driverClass)) {
        return false;
    }
    if (coverage.AllowedDriverClasses === null) {
        return true;
    }
    return coverage.AllowedDriverClasses.has((driverClass ?? '').trim().toLowerCase());
}

/**
 * Single authoritative coverage resolver shared by the scheduler, Work Surface Poll,
 * and InboxListChannelsServerOperation (H11, M15).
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
                MaxRows: 5,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!jobTypeRes.Success) {
            return {
                Status: 'unknown',
                AllowedDriverClasses: null,
                ErrorMessage: jobTypeRes.ErrorMessage || 'Failed to query MJ: Scheduled Job Types',
            };
        }
        if (jobTypeRes.Results.length === 0) {
            return { Status: 'inactive', AllowedDriverClasses: null };
        }
        const jobTypeIn = jobTypeRes.Results.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');
        const activeJobsRes = await rv.RunView<{ ID: string; Configuration?: string | null }>(
            {
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `Status = 'Active' AND JobTypeID IN (${jobTypeIn})`,
                Fields: ['ID', 'Configuration'],
                MaxRows: 20,
                BypassCache: true,
                ResultType: 'simple',
            },
            systemUser
        );
        if (!activeJobsRes.Success) {
            return {
                Status: 'unknown',
                AllowedDriverClasses: null,
                ErrorMessage: activeJobsRes.ErrorMessage || 'Failed to query active Unified Inbox Background Sync jobs',
            };
        }
        if (activeJobsRes.Results.length === 0) {
            return { Status: 'inactive', AllowedDriverClasses: null };
        }
        const allowedDrivers = new Set<string>();
        let coversAll = false;
        for (const job of activeJobsRes.Results) {
            const rawCfg = job.Configuration;
            let drivers: string[] | undefined;
            if (typeof rawCfg === 'string' && rawCfg.trim()) {
                try {
                    const parsed = JSON.parse(rawCfg) as { ChannelDriverClasses?: unknown };
                    if (Array.isArray(parsed.ChannelDriverClasses)) {
                        drivers = parsed.ChannelDriverClasses.filter(
                            (d): d is string => typeof d === 'string' && d.trim().length > 0
                        );
                    }
                } catch {
                    // Malformed configuration falls back to unrestricted coverage check
                }
            }
            if (!drivers || drivers.length === 0) {
                coversAll = true;
                break;
            }
            for (const d of drivers) {
                const lower = d.trim().toLowerCase();
                if (!INBOX_NON_INBOUND_DRIVER_CLASSES.has(lower)) {
                    allowedDrivers.add(lower);
                }
            }
        }
        return {
            Status: 'active',
            AllowedDriverClasses: coversAll ? null : allowedDrivers,
        };
    } catch (error) {
        return {
            Status: 'unknown',
            AllowedDriverClasses: null,
            ErrorMessage: sanitizeDriverError(error instanceof Error ? error.message : String(error)),
        };
    }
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
    /** Optional explicit allowlist of MJ: Inbox Accounts.ID values for targeted runs. */
    AccountIDs?: string[];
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
    NextBackgroundSyncAt: string | Date | null;
}

/** Request passed to {@link BaseInboxBackgroundSyncExecutor.SyncAccount}. */
export interface InboxBackgroundAccountSyncRequest {
    Provider: IMetadataProvider;
    OwnerUser: UserInfo;
    AccountID: string;
    LeaseDurationSeconds: number;
    JitterMaxPercent: number;
    BaseBackoffSeconds: number;
    MaxBackoffMinutes: number;
    OnHeartbeat?: () => Promise<void>;
    /** Enforce atomic background due-eligibility inside spInboxAcquireAccountSyncLease (H06). */
    RequireBackgroundDue?: boolean;
}

/** Outcome returned by {@link BaseInboxBackgroundSyncExecutor.SyncAccount}. */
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
    NextBackgroundSyncAt?: string | null;
    ErrorMessage?: string;
}

/**
 * Abstract executor boundary implemented by `@memberjunction/inbox-server` (`InboxServiceBackgroundSyncExecutor`)
 * so `InboxBackgroundSyncScheduledJobDriver` invokes `InboxService.SyncAccount` directly without
 * introducing a circular package dependency between `scheduling-engine` and `inbox-server`.
 */
@RequiresSubclass()
export abstract class BaseInboxBackgroundSyncExecutor {
    public abstract SyncAccount(
        request: InboxBackgroundAccountSyncRequest
    ): Promise<InboxBackgroundAccountSyncOutcome>;
}

/** Injectable candidate discovery seam for deterministic unit testing. */
export type InboxBackgroundSyncDiscoverFn = (params: {
    SystemUser: UserInfo;
    Provider: IMetadataProvider;
    Now: Date;
    BatchSize: number;
    ChannelDriverClasses?: readonly string[];
    AccountIDs?: readonly string[];
}) => Promise<DueInboxAccountCandidate[]>;

/** Injectable owner-resolution seam for deterministic unit testing. */
export type InboxBackgroundSyncResolveOwnerFn = (params: {
    Account: DueInboxAccountCandidate;
    SystemUser: UserInfo;
    Provider: IMetadataProvider;
}) => Promise<UserInfo | null>;

/** Injectable per-account sync executor seam for deterministic unit testing. */
export type InboxBackgroundSyncExecuteFn = (
    request: InboxBackgroundAccountSyncRequest
) => Promise<InboxBackgroundAccountSyncOutcome>;

/** Optional dependency overrides for {@link InboxBackgroundSyncScheduledJobDriver}. */
export interface InboxBackgroundSyncDriverDeps {
    DiscoverDueAccounts?: InboxBackgroundSyncDiscoverFn;
    ResolveAccountOwner?: InboxBackgroundSyncResolveOwnerFn;
    SyncAccount?: InboxBackgroundSyncExecuteFn;
    Now?: () => Date;
    Random?: () => number;
    Sleep?: (ms: number) => Promise<void>;
}

interface GlobalUserCacheRef {
    Users?: readonly UserInfo[];
    FindUser?: (criteria: { ID?: string; Email?: string }) => Promise<UserInfo | undefined>;
    GetSystemUser?: () => UserInfo | undefined;
}

interface IndependentProviderCapable {
    CreateIndependentInstance?: () => IMetadataProvider | Promise<IMetadataProvider>;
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
    AccountsThrottled: number;
    AccountsFailed: number;
    SyncedThreads: number;
    SyncedMessages: number;
    ReauthNotificationsSent: number;
    Failures: string[];
}

interface NormalizedSyncRunSettings {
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

/**
 * Scheduled job driver (`InboxBackgroundSyncScheduledJobDriver`) that discovers overdue active
 * Unified Inbox accounts across all active channel types (Outlook, Shared Mailboxes, Teams,
 * Gmail, Slack, MJ Collaboration, and Agent Inboxes) using the system user ONLY for discovery,
 * then executes `InboxService.SyncAccount` strictly under each account owner's `UserInfo` with
 * bounded concurrency, jitter, exponential backoff, `Retry-After` throttling, atomic DB leases,
 * and once-only reauth notifications.
 */
@RegisterClass(BaseScheduledJob, 'InboxBackgroundSyncScheduledJobDriver')
export class InboxBackgroundSyncScheduledJobDriver extends BaseScheduledJob {
    private readonly discoverFn: InboxBackgroundSyncDiscoverFn;
    private readonly resolveOwnerFn: InboxBackgroundSyncResolveOwnerFn;
    private readonly syncAccountFn: InboxBackgroundSyncExecuteFn;
    private readonly nowFn: () => Date;
    private readonly randomFn: () => number;
    private readonly sleepFn: (ms: number) => Promise<void>;

    constructor(deps?: InboxBackgroundSyncDriverDeps) {
        super();
        this.discoverFn = deps?.DiscoverDueAccounts ?? defaultDiscoverDueInboxAccounts;
        this.resolveOwnerFn = deps?.ResolveAccountOwner ?? defaultResolveInboxAccountOwner;
        this.syncAccountFn = deps?.SyncAccount ?? defaultExecuteInboxAccountSync;
        this.nowFn = deps?.Now ?? (() => new Date());
        this.randomFn = deps?.Random ?? Math.random;
        this.sleepFn = deps?.Sleep ?? defaultSleepMs;
    }

    /** Sweeps overdue accounts every minute with bounded batches — high-frequency by design. */
    public override get IsHighFrequencyByDesign(): boolean {
        return true;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const validation = this.ValidateConfiguration(context.Schedule);
        if (!validation.Success) {
            return {
                Success: false,
                ErrorMessage: truncateSummary(validation.Errors.map((e) => e.Message).join('; ')),
            };
        }

        const settings = this.normalizeSettings(this.readConfiguration(context.Schedule));
        const totals = createEmptyTotals();

        try {
            const systemUser = await resolveSystemUserForInboxDiscovery(context.ContextUser, context.Provider);
            const candidates = await this.discoverFn({
                SystemUser: systemUser,
                Provider: context.Provider,
                Now: this.nowFn(),
                BatchSize: settings.BatchSize,
                ChannelDriverClasses: settings.ChannelDriverClasses,
                AccountIDs: settings.AccountIDs,
            });
            totals.AccountsDiscovered = candidates.length;

            const eligibleWork = await this.resolveEligibleBatch(
                candidates,
                settings.BatchSize,
                systemUser,
                context.Provider,
                totals
            );
            if (eligibleWork.length === 0) {
                return { Success: true, Details: { ...totals } };
            }

            await this.runBoundedWorkerPool(eligibleWork, settings, context, totals);
            return buildBatchResult(totals);
        } catch (err) {
            const message = sanitizeDriverError(err instanceof Error ? err.message : String(err));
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
        const cfg = this.readConfiguration(schedule);
        validateBoundedInt(result, 'BatchSize', cfg.BatchSize, 1, HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE);
        validateBoundedInt(result, 'MaxConcurrency', cfg.MaxConcurrency, 1, HARD_MAX_INBOX_BG_SYNC_CONCURRENCY);
        validateBoundedInt(result, 'LeaseDurationSeconds', cfg.LeaseDurationSeconds, MIN_INBOX_BG_SYNC_LEASE_SECONDS, MAX_INBOX_BG_SYNC_LEASE_SECONDS);
        validateBoundedInt(result, 'JitterMaxPercent', cfg.JitterMaxPercent, 0, MAX_INBOX_BG_SYNC_JITTER_PERCENT);
        validateBoundedInt(result, 'BaseBackoffSeconds', cfg.BaseBackoffSeconds, 5, MAX_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS);
        validateBoundedInt(result, 'MaxBackoffMinutes', cfg.MaxBackoffMinutes, 1, MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES);
        validateBoundedInt(result, 'MaxStaggerMs', cfg.MaxStaggerMs, 0, HARD_MAX_INBOX_BG_SYNC_STAGGER_MS);
        const effBaseSec = cfg.BaseBackoffSeconds ?? DEFAULT_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS;
        const effMaxMin = cfg.MaxBackoffMinutes ?? DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES;
        if (Number.isFinite(effBaseSec) && Number.isFinite(effMaxMin) && effBaseSec > effMaxMin * 60) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'BaseBackoffSeconds must not exceed MaxBackoffMinutes * 60.',
                    cfg.BaseBackoffSeconds,
                    ValidationErrorType.Failure
                )
            );
        }

        if (
            cfg.ChannelDriverClasses !== undefined &&
            (!Array.isArray(cfg.ChannelDriverClasses) ||
                cfg.ChannelDriverClasses.some((c) => typeof c !== 'string' || c.trim().length === 0))
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'ChannelDriverClasses must be an array of non-empty strings when specified.',
                    cfg.ChannelDriverClasses,
                    ValidationErrorType.Failure
                )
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
        const processed = d.AccountsProcessed ?? 0;
        const succeeded = d.AccountsSucceeded ?? 0;
        const failed = d.AccountsFailed ?? 0;
        const reauth = d.AccountsReauthRequired ?? 0;
        const msgs = d.SyncedMessages ?? 0;
        return {
            Subject: `Unified Inbox Background Sync: ${succeeded}/${processed} account(s) synced (${msgs} new message(s))`,
            Body:
                failed > 0
                    ? `Processed ${processed} account(s): ${succeeded} succeeded, ${failed} failed, ${reauth} require re-auth, ${d.AccountsSkippedLocked ?? 0} locked. Errors: ${(d.Failures ?? []).join('; ')}`
                    : `Processed ${processed} account(s): ${succeeded} succeeded, ${msgs} message(s) synced, ${reauth} require re-auth, ${d.AccountsSkippedLocked ?? 0} locked.`,
            Priority: failed > 0 ? 'High' : 'Low',
        };
    }

    private async resolveEligibleBatch(
        candidates: ReadonlyArray<DueInboxAccountCandidate>,
        batchSize: number,
        systemUser: UserInfo,
        provider: IMetadataProvider,
        totals: BackgroundSyncBatchTotals
    ): Promise<Array<{ Account: DueInboxAccountCandidate; OwnerUser: UserInfo }>> {
        if (this.resolveOwnerFn === defaultResolveInboxAccountOwner && candidates.length > 0 && !isGlobalUserCacheAvailable()) {
            throw new Error(
                'Global UserCache is unavailable; refusing to skip accounts silently or fall back to System.'
            );
        }
        const eligible: Array<{ Account: DueInboxAccountCandidate; OwnerUser: UserInfo }> = [];
        for (const account of candidates) {
            if (eligible.length >= batchSize) break;
            try {
                const ownerUser = await this.resolveOwnerFn({ Account: account, SystemUser: systemUser, Provider: provider });
                if (!ownerUser || ownerUser.IsActive === false) {
                    if (account.OwnerUserID?.trim()) {
                        totals.AccountsSkippedInactive++;
                    } else {
                        totals.AccountsSkippedNoEligiblePrincipal++;
                    }
                    continue;
                }
                eligible.push({ Account: account, OwnerUser: ownerUser });
            } catch (err) {
                totals.AccountsFailed++;
                const safeErr = sanitizeDriverError(err instanceof Error ? err.message : String(err));
                LogError(`[InboxBackgroundSyncScheduledJobDriver] Owner resolution failed for account '${account.ID}': ${safeErr}`);
                totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'}(owner): ${safeErr}`);
            }
        }
        return eligible;
    }

    private async runBoundedWorkerPool(
        workItems: ReadonlyArray<{ Account: DueInboxAccountCandidate; OwnerUser: UserInfo }>,
        settings: NormalizedSyncRunSettings,
        context: ScheduledJobExecutionContext,
        totals: BackgroundSyncBatchTotals
    ): Promise<void> {
        const supportsClone = typeof (context.Provider as IMetadataProvider & IndependentProviderCapable).CreateIndependentInstance === 'function';
        const effectiveMaxConcurrency = supportsClone ? settings.MaxConcurrency : 1;
        const workerCount = Math.min(effectiveMaxConcurrency, workItems.length);
        let nextIndex = 0;

        const runWorker = async (workerIndex: number): Promise<void> => {
            while (true) {
                const idx = nextIndex++;
                if (idx >= workItems.length) return;
                const item = workItems[idx]!;
                if (settings.MaxStaggerMs > 0 && (workerIndex > 0 || idx > 0)) {
                    const staggerMs = Math.floor(this.randomFn() * settings.MaxStaggerMs);
                    if (staggerMs > 0) {
                        await this.sleepFn(staggerMs);
                    }
                }
                await this.syncSingleAccountIsolated(item.Account, item.OwnerUser, settings, context, totals);
                if (context.heartbeat) {
                    void context.heartbeat().catch(() => undefined);
                }
            }
        };

        const workers: Array<Promise<void>> = [];
        for (let i = 0; i < workerCount; i++) {
            workers.push(runWorker(i));
        }
        await Promise.all(workers);
    }

    private async syncSingleAccountIsolated(
        account: DueInboxAccountCandidate,
        ownerUser: UserInfo,
        settings: NormalizedSyncRunSettings,
        context: ScheduledJobExecutionContext,
        totals: BackgroundSyncBatchTotals
    ): Promise<void> {
        totals.AccountsProcessed++;
        try {
            const accountProvider = await resolveIsolatedAccountProvider(context.Provider);
            const outcome = await this.syncAccountFn({
                Provider: accountProvider,
                OwnerUser: ownerUser,
                AccountID: account.ID,
                LeaseDurationSeconds: settings.LeaseDurationSeconds,
                JitterMaxPercent: settings.JitterMaxPercent,
                BaseBackoffSeconds: settings.BaseBackoffSeconds,
                MaxBackoffMinutes: settings.MaxBackoffMinutes,
                OnHeartbeat: context.heartbeat,
                RequireBackgroundDue: true,
            });
            recordAccountOutcome(account, outcome, totals);
        } catch (err) {
            totals.AccountsFailed++;
            const msg = sanitizeDriverError(err instanceof Error ? err.message : String(err));
            totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'}: ${msg}`);
            LogError(
                `[InboxBackgroundSyncScheduledJobDriver] Isolated failure for account '${account.ID}': ${msg}`
            );
        }
    }

    private readConfiguration(schedule: MJScheduledJobEntity): InboxBackgroundSyncJobConfiguration {
        const raw = schedule?.Configuration;
        if (!raw || typeof raw !== 'string') return {};
        try {
            const parsed: unknown = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? (parsed as InboxBackgroundSyncJobConfiguration)
                : {};
        } catch {
            return {};
        }
    }

    private normalizeSettings(cfg: InboxBackgroundSyncJobConfiguration): NormalizedSyncRunSettings {
        const cleanedDrivers = Array.isArray(cfg.ChannelDriverClasses)
            ? cfg.ChannelDriverClasses.map((s) => s.trim()).filter(Boolean)
            : [];
        return {
            BatchSize: clampInt(cfg.BatchSize, DEFAULT_INBOX_BG_SYNC_BATCH_SIZE, 1, HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE),
            MaxConcurrency: clampInt(cfg.MaxConcurrency, DEFAULT_INBOX_BG_SYNC_CONCURRENCY, 1, HARD_MAX_INBOX_BG_SYNC_CONCURRENCY),
            LeaseDurationSeconds: clampInt(cfg.LeaseDurationSeconds, DEFAULT_INBOX_BG_SYNC_LEASE_SECONDS, MIN_INBOX_BG_SYNC_LEASE_SECONDS, MAX_INBOX_BG_SYNC_LEASE_SECONDS),
            JitterMaxPercent: clampInt(cfg.JitterMaxPercent, DEFAULT_INBOX_BG_SYNC_JITTER_PERCENT, 0, MAX_INBOX_BG_SYNC_JITTER_PERCENT),
            BaseBackoffSeconds: clampInt(cfg.BaseBackoffSeconds, DEFAULT_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS, 5, MAX_INBOX_BG_SYNC_BASE_BACKOFF_SECONDS),
            MaxBackoffMinutes: clampInt(cfg.MaxBackoffMinutes, DEFAULT_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES, 1, MAX_INBOX_BG_SYNC_MAX_BACKOFF_MINUTES),
            MaxStaggerMs: clampInt(cfg.MaxStaggerMs, DEFAULT_INBOX_BG_SYNC_MAX_STAGGER_MS, 0, HARD_MAX_INBOX_BG_SYNC_STAGGER_MS),
            ChannelDriverClasses: cleanedDrivers.length > 0 ? cleanedDrivers : undefined,
            AccountIDs: Array.isArray(cfg.AccountIDs)
                ? cfg.AccountIDs.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim())
                : undefined,
        };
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
        AccountsThrottled: 0,
        AccountsFailed: 0,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ReauthNotificationsSent: 0,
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
        return;
    }
    totals.SyncedThreads += outcome.SyncedThreads ?? 0;
    totals.SyncedMessages += outcome.SyncedMessages ?? 0;
    if (outcome.ReauthNotified) {
        totals.ReauthNotificationsSent++;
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
    const safeErr = sanitizeDriverError(outcome.ErrorMessage || 'Account sync failed.');
    totals.Failures.push(`${account.ChannelDriverClass || 'Inbox'}: ${safeErr}`);
}

function buildBatchResult(totals: BackgroundSyncBatchTotals): ScheduledJobResult {
    const errorSummary =
        totals.Failures.length > 0 ? truncateSummary(totals.Failures.join('; ')) : undefined;
    return {
        Success: totals.AccountsFailed === 0,
        ErrorMessage: errorSummary,
        Details: { ...totals },
    };
}

function validateBoundedInt(
    result: ValidationResult,
    fieldName: string,
    raw: number | undefined,
    min: number,
    max: number
): void {
    if (raw === undefined) return;
    if (!Number.isInteger(raw) || raw < min || raw > max) {
        result.Errors.push(
            new ValidationErrorInfo(
                'Configuration',
                `${fieldName} must be an integer between ${min} and ${max} when specified.`,
                raw,
                ValidationErrorType.Failure
            )
        );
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

function sanitizeDriverError(raw: string): string {
    return raw
        .replace(REDACT_JSON_SECRET_REGEX, '$1"[REDACTED]"')
        .replace(REDACT_AUTH_HEADER_REGEX, '$1 [REDACTED]')
        .replace(REDACT_JWT_REGEX, '[REDACTED_JWT]')
        .replace(REDACT_KV_SECRET_REGEX, '$1$2[REDACTED]')
        .replace(/\s+/g, ' ')
        .trim();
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
 * `MJ: Inbox Channel Types` (excluding outbound-only drivers like Slack), strictly ordered
 * most-overdue first (`NextBackgroundSyncAt ASC NULLS FIRST`, tie-broken by `ID ASC`) with
 * DB-level `ChannelTypeID IN (...)` filtering and keyset pagination to prevent starvation (H10, H12).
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
    const targetCandidateLimit = Math.min(
        HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE * CANDIDATE_FETCH_OVERSAMPLE_MULTIPLIER,
        Math.max(params.BatchSize * CANDIDATE_FETCH_OVERSAMPLE_MULTIPLIER, params.BatchSize)
    );
    const pageSize = Math.min(HARD_MAX_INBOX_BG_SYNC_BATCH_SIZE, Math.max(params.BatchSize * 2, 50));
    const leaseOpenFilter = `(SyncLeaseOwner IS NULL OR SyncLeaseExpiresAt IS NULL OR SyncLeaseExpiresAt <= '${nowIso}')`;
    const baseFilter =
        `IsActive = 1 AND HealthStatus <> 'Reauth Required' AND ChannelTypeID IN (${channelIdsIn}) AND ${leaseOpenFilter}${accountIdsClause}`;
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
    for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES && out.length < targetCandidateLimit; page++) {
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
        appendMappedDueAccounts(res.Results, activeChannels, seen, out, targetCandidateLimit);
        if (res.Results.length < pageSize) break;
    }

    let lastOverdueNextIso: string | null = null;
    let lastOverdueId: string | null = null;
    for (let page = 0; page < MAX_DISCOVERY_SCAN_PAGES && out.length < targetCandidateLimit; page++) {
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
            throw new Error(`Failed to discover overdue Inbox accounts: ${res.ErrorMessage || 'unknown error'}`);
        }
        if (res.Results.length === 0) break;
        const tailRow = res.Results[res.Results.length - 1];
        lastOverdueId = tailRow.ID;
        lastOverdueNextIso = normalizeIsoTimestamp(tailRow.NextBackgroundSyncAt);
        appendMappedDueAccounts(res.Results, activeChannels, seen, out, targetCandidateLimit);
        if (res.Results.length < pageSize || !lastOverdueNextIso) break;
    }

    return out;
}

function appendMappedDueAccounts(
    rows: readonly RawDueAccountRow[],
    activeChannels: UUIDMap<string>,
    seen: UUIDSet,
    out: DueInboxAccountCandidate[],
    limit: number
): void {
    for (const row of rows) {
        if (out.length >= limit) break;
        if (!row.ID || seen.Has(row.ID)) continue;
        const driverClass = row.ChannelTypeID ? activeChannels.Get(row.ChannelTypeID) : undefined;
        if (!driverClass) continue;
        seen.Add(row.ID);
        out.push({
            ID: row.ID,
            ChannelTypeID: row.ChannelTypeID,
            ChannelDriverClass: driverClass,
            AccountScope: IsSharedInboxAccountScope(row.AccountScope) ? 'Org Shared' : row.AccountScope,
            OwnerUserID: row.OwnerUserID ?? null,
            UserConnectedAccountID: row.UserConnectedAccountID ?? null,
            CredentialID: row.CredentialID ?? null,
            AgentID: row.AgentID ?? null,
            SyncPolicyJSON: row.SyncPolicyJSON ?? null,
            DisplayLabel: row.DisplayLabel ?? '',
            NextBackgroundSyncAt: row.NextBackgroundSyncAt ?? null,
        });
    }
}

function normalizeIsoTimestamp(raw: string | Date | null | undefined): string | null {
    if (!raw) return null;
    if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString() : null;
    const ms = Date.parse(String(raw));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

interface RawDueAccountRow {
    ID: string;
    ChannelTypeID: string;
    AccountScope: 'Personal' | 'Org Shared' | 'Shared' | 'Native Virtual';
    OwnerUserID?: string | null;
    UserConnectedAccountID?: string | null;
    CredentialID?: string | null;
    AgentID?: string | null;
    SyncPolicyJSON?: string | null;
    DisplayLabel?: string | null;
    NextBackgroundSyncAt?: string | Date | null;
}

async function loadActiveInboxChannelMap(
    rv: RunView,
    systemUser: UserInfo,
    allowedDrivers?: readonly string[]
): Promise<UUIDMap<string>> {
    const channelRes = await rv.RunView<{ ID: string; DriverClass: string }>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: 'IsActive = 1',
            Fields: ['ID', 'DriverClass'],
            ResultType: 'simple',
        },
        systemUser
    );
    if (!channelRes.Success) {
        throw new Error(`Failed to load active Inbox channel types: ${channelRes.ErrorMessage}`);
    }
    const filterSet =
        allowedDrivers && allowedDrivers.length > 0
            ? new Set(allowedDrivers.map((d) => d.trim().toLowerCase()).filter(Boolean))
            : null;
    const map = new UUIDMap<string>();
    for (const ch of channelRes.Results) {
        const driver = (ch.DriverClass ?? '').trim();
        if (!ch.ID || !driver) continue;
        if (!IsInboxDriverInboundCapable(driver)) continue;
        if (filterSet && !filterSet.has(driver.toLowerCase())) continue;
        map.Set(ch.ID, driver);
    }
    return map;
}

/**
 * Resolves the strict per-account execution `UserInfo` principal (H01, H02).
 * **NEVER falls back to `SystemUser`** — System is discovery-only.
 */
export async function ResolveInboxAccountOwner(params: {
    Account: DueInboxAccountCandidate;
    SystemUser: UserInfo;
    Provider: IMetadataProvider;
}): Promise<UserInfo | null> {
    const ownerId = params.Account.OwnerUserID?.trim();
    if (ownerId) {
        return lookupActiveUserById(ownerId);
    }

    const policy = parseSyncPolicyPrincipals(params.Account.SyncPolicyJSON);
    const isShared = IsSharedInboxAccountScope(params.Account.AccountScope);
    const isAgentOwned = Boolean(params.Account.AgentID?.trim());
    if (!isShared && !isAgentOwned) {
        return null;
    }

    if (policy.BackgroundSyncPrincipalUserID) {
        const explicitPrincipal = await lookupActiveUserById(policy.BackgroundSyncPrincipalUserID);
        if (explicitPrincipal) return explicitPrincipal;
    }

    if (isAgentOwned && params.Account.AgentID) {
        const agentOwnerId = await lookupAgentOwnerUserId(params.Provider, params.SystemUser, params.Account.AgentID);
        if (agentOwnerId) {
            const agentOwner = await lookupActiveUserById(agentOwnerId);
            if (agentOwner) return agentOwner;
        }
    }

    for (const uid of policy.AuthorizedUserIDs) {
        const user = await lookupActiveUserById(uid);
        if (user) return user;
    }

    if (isShared && policy.AuthorizedRoleIDs.length > 0) {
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
    if (!res.Success || res.Results.length === 0) return null;
    return res.Results[0].OwnerUserID?.trim() || null;
}

async function lookupActiveUserForRoles(
    provider: IMetadataProvider,
    systemUser: UserInfo,
    roleIds: readonly string[]
): Promise<UserInfo | null> {
    if (roleIds.length === 0) return null;
    const rv = RunView.FromMetadataProvider(provider);
    const roleIn = roleIds.map((r) => `'${EscapeSQLString(r)}'`).join(',');
    const res = await rv.RunView<{ UserID?: string | null }>(
        {
            EntityName: 'MJ: User Roles',
            ExtraFilter: `RoleID IN (${roleIn})`,
            Fields: ['UserID'],
            OrderBy: 'UserID ASC',
            MaxRows: 25,
            ResultType: 'simple',
        },
        systemUser
    );
    if (!res.Success || res.Results.length === 0) return null;
    for (const row of res.Results) {
        const uid = row.UserID?.trim();
        if (!uid) continue;
        const user = await lookupActiveUserById(uid);
        if (user) return user;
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

const defaultDiscoverDueInboxAccounts = DiscoverDueInboxAccounts;
const defaultResolveInboxAccountOwner = ResolveInboxAccountOwner;
