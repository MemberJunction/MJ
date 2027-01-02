/**
 * @fileoverview Engine for managing and executing scheduled jobs
 * @module @memberjunction/scheduling-engine
 */

import os from 'os';
import { v4 as uuidv4 } from 'uuid';
import { Subscription } from 'rxjs';
import {
    UserInfo,
    WellKnownUserSource,
    IMetadataProvider,
    LogError,
    LogStatusEx,
    LogWarning,
    IsVerboseLoggingEnabled,
    LocalCacheManager,
    RLSSessionContext,
    RunView,
    ServerOperationScopeManager,
    type DatabaseProviderBase
} from '@memberjunction/core';
import { MJScheduledJobEntity, MJScheduledJobRunEntity, MJScheduledJobTypeEntity } from '@memberjunction/core-entities';
import { BaseSingleton, IsValidUUID, MJGlobal, ToEpochMs, UUIDMap, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { ScheduledJobResult, NotificationChannel, NotificationContent } from '@memberjunction/scheduling-base-types';
import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';
import { BaseScheduledJob, ScheduledJobExecutionContext } from './BaseScheduledJob';
import { DecideMissedRun } from './MissedRunPolicy';
import { CronExpressionHelper } from './CronExpressionHelper';
import { NotificationManager } from './NotificationManager';
import {
    SCHEDULED_JOBS_CHANGED_CHANNEL,
    ParseScheduledJobChangeMessage,
} from './ScheduledJobChangeChannel';

/**
 * Bookkeeping for one execution started by {@link SchedulingEngine.DispatchScheduledJobs}, shared
 * by the execution's own completion path and the lease sweep, so that exactly one of them records
 * the run's outcome.
 */
interface DispatchedExecution {
    /** Set by whichever of the two records the outcome first; the other leaves the statistics alone. */
    OutcomeRecorded: boolean;
}

/** The columns that decide when a job runs next. */
type JobSchedule = Pick<MJScheduledJobEntity, 'CronExpression' | 'Timezone' | 'NextRunAt' | 'MissedRunPolicy'>;

/**
 * Engine for managing scheduled job execution
 *
 * This engine uses composition to delegate metadata operations to SchedulingEngineBase
 * while adding execution capabilities:
 * - Evaluates cron expressions to determine which jobs are due
 * - Instantiates the appropriate plugin for each job type
 * - Executes jobs and tracks results in ScheduledJobRun
 * - Sends notifications based on job configuration
 * - Updates job statistics (RunCount, SuccessCount, FailureCount)
 * - Manages distributed locking for multi-server environments
 *
 * @description ONLY USE ON SERVER-SIDE. For metadata only, use SchedulingEngineBase which can be used anywhere.
 *
 * @example
 * ```typescript
 * const engine = SchedulingEngine.Instance;
 * await engine.Config(false, contextUser);
 * const runs = await engine.ExecuteScheduledJobs(contextUser);
 * console.log(`Executed ${runs.length} scheduled jobs`);
 * ```
 */
export class SchedulingEngine extends BaseSingleton<SchedulingEngine> {
    /**
     * Get singleton instance
     */
    public static get Instance(): SchedulingEngine {
        return super.getInstance<SchedulingEngine>();
    }

    /**
     * Access the contained SchedulingEngineBase instance for metadata operations.
     */
    protected get Base(): SchedulingEngineBase {
        return SchedulingEngineBase.Instance;
    }

    private pollingTimer?: NodeJS.Timeout;
    private isPolling: boolean = false;
    private isStartingPolling: boolean = false;
    private startPollingPromise: Promise<void> | null = null;
    private startPollingGeneration: number = 0;
    private pollInFlight: boolean = false;
    private pollPending: boolean = false;

    /** The running poll callback, kept so a due-time change can re-arm the timer for it (#6217). */
    private pollTick?: () => Promise<void>;

    /**
     * One driver instance per DriverClass, used only to ask work-gated drivers when their work is
     * due ({@link BaseScheduledJob.NextWorkDueAt}). Runs still get a fresh instance each.
     * `null` records a registered driver that could not be constructed. A DriverClass with no
     * registration is never recorded: its driver can still be registered later.
     */
    private readonly gateDrivers = new Map<string, BaseScheduledJob | null>();

    /** Drivers whose {@link BaseScheduledJob.WorkGateChanged$} this engine already listens to. */
    private readonly gateSubscriptions = new Map<BaseScheduledJob, Subscription>();

    /**
     * Longest the poll timer sleeps, and how stale a work gate's state may get before it is
     * re-read (#6217). Without Redis, a change another server makes reaches this one only through
     * that re-read, so this bounds how late such a change applies. Default 60 minutes
     * (`scheduledJobs.routineIndexRefreshMinutes` in MJServer).
     */
    public get WorkGateRefreshMs(): number {
        return this.Base.MaxPollingIntervalMs;
    }
    public set WorkGateRefreshMs(value: number) {
        if (!Number.isFinite(value) || value < 60_000) {
            throw new Error(`WorkGateRefreshMs must be at least 60000 ms; got ${value}`);
        }
        this.Base.MaxPollingIntervalMs = value;
    }

    /**
     * How often a polling tick checks the `MJ: Scheduled Jobs` table for rows written behind the engine's back (#4822):
     * by a script, raw SQL, or a process that publishes no cache event. One cheap query (row count and newest
     * `__mj_UpdatedAt`); a difference reloads the job list. The baseline is taken when polling starts, and each tick
     * checks before it dispatches. The check rides existing ticks and adds no wake-ups, so when the tick interval is
     * longer than this it runs on every tick. Since the timer sleeps until the next due time (#6217), up to
     * {@link WorkGateRefreshMs}, a job added or moved earlier without a cache event can be noticed that late; a job
     * with `MissedRunPolicy = Skip` whose next occurrence passes in that time skips it. 0 turns it off.
     */
    public JobReconcileIntervalMs: number = 5 * 60_000;

    /**
     * How long a due job whose driver this process does not have is left alone before that is recorded
     * as a failed run (#7922). An upgrade or an Open App install writes job rows before the code with
     * their drivers is live, so a missing driver is first assumed to be on its way. Default 6 hours: the
     * deployment that reported this took 4, with one failed code deploy in between. The check runs on
     * polling ticks, so the record can come up to {@link WorkGateRefreshMs} later than this.
     */
    public MissingDriverGraceMs: number = 6 * 60 * 60_000;

    /** IDs of the jobs already logged as having no driver here, so each is logged once, not per tick. */
    private readonly missingDriverLogged = new UUIDSet();

    /**
     * For each job, the occurrence (its NextRunAt, in ms) whose missing driver is already settled, so
     * later ticks do not ask the database again. Only an optimization: the run row is the real record.
     */
    private readonly missingDriverSettled = new UUIDMap<number>();

    /** When the last reconcile check ran, and what it saw. */
    private _lastReconcileAt = 0;
    private _jobTableSnapshot?: { Count: number; MaxUpdatedAt: string | null };
    private hasInitialized: boolean = false;

    /**
     * Subscription to the base engine's {@link SchedulingEngineBase.JobsChanged$}. Created
     * once (lifetime of the engine) so an activation that arrives after boot — when polling
     * was suspended because there were zero active jobs — can wake the poll timer. Torn down
     * only on full service shutdown; the internal "all jobs removed" stop keeps it alive.
     */
    private _jobsChangedSubscription?: Subscription;

    /** Cross-process pub/sub subscription state for {@link SCHEDULED_JOBS_CHANGED_CHANNEL}. */
    private _crossProcessSubscribed: boolean = false;
    private _crossProcessSubGeneration: number = 0;
    private _unsubscribeCrossProcessChanges?: () => void;
    private _crossProcessReloadInFlight: boolean = false;
    private _crossProcessReloadPending: boolean = false;
    private _crossProcessRetryTimer?: ReturnType<typeof setTimeout>;
    private _crossProcessRetryCount: number = 0;

    /** First wait before a failed subscribe or peer reload is tried again; doubles on each failure. */
    private static readonly CROSS_PROCESS_RETRY_BASE_MS = 5_000;

    /** Longest wait between those retries. */
    private static readonly CROSS_PROCESS_RETRY_MAX_MS = 5 * 60_000;

    /** Job IDs whose NextRunAt seed sproc is currently in flight, preventing concurrent duplicate seeds. */
    private readonly seedingJobIds = new UUIDSet();

    /**
     * The user context polling was started with. Retained so the {@link JobsChanged$} handler
     * can restart polling with the same (system) user after a boot-time suspension.
     */
    private _pollingContextUser?: UserInfo;

    /**
     * The user this engine runs jobs as (the configured scheduler system user), once polling has
     * started; undefined before that or when scheduled jobs are off in this process. Lets a request
     * handler that runs a routine out of schedule do the same bookkeeping the sweep does.
     */
    public get PollingContextUser(): UserInfo | undefined {
        return this._pollingContextUser;
    }

    /** Job IDs we have already warned about for sub-threshold run frequency. */
    private highFrequencyWarnedJobIds: Set<string> = new Set();

    /** Threshold (ms) below which a job's run frequency triggers a console warning. */
    private static readonly HIGH_FREQUENCY_WARNING_THRESHOLD_MS = 5 * 60 * 1000;

    // ========================================================================
    // HEARTBEAT LEASE RENEWAL (added in v5.39 — see
    // plans/scheduled-job-engine-heartbeat-lease.md, GH #2749)
    // ========================================================================

    /**
     * Heartbeat throttle window. A `context.heartbeat()` call is a no-op until
     * this much wall-clock has elapsed since the last EFFECTIVE beat, so a
     * driver can call it on every loop iteration without hammering the DB.
     */
    private static readonly HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

    /**
     * Lease length applied on each effective beat (`now + this`). One minute
     * larger than HEARTBEAT_INTERVAL_MS so a healthy on-schedule job never lets
     * its lease lapse, while a job that STOPS beating is reclaimable ~1 min
     * after the window it missed.
     *
     * Deliberately INDEPENDENT of `_leaseTimeoutMs`: heartbeating intentionally
     * SHORTENS the effective reclaim window (6 min vs. the default 10 min
     * acquire-time lease). That trade — a tighter reclaim window in exchange for
     * plugin-driven liveness — is the entire point of #2749. Coverage is
     * continuous: the 10-min initial lease comfortably outlasts the 5-min wait
     * to the first effective beat, which extends the lease to ~11 min, etc.
     */
    private static readonly HEARTBEAT_LEASE_MS = 6 * 60 * 1000;

    /**
     * How far ahead of NextRunAt a job already counts as due (isJobDue), so a poll that lands a
     * moment early still starts it. A run therefore starts no earlier than this before its occurrence,
     * which closeRunsOfDeadHolder relies on to tell the current occurrence's run from an older one.
     */
    private static readonly DUE_TOLERANCE_MS = 1000; // one second: poll-timer jitter, not a schedule unit

    // ========================================================================
    // DECOUPLING STATE (added in v5.39 — see plans/scheduled-job-engine-decoupling.md)
    // ========================================================================

    /**
     * Maximum concurrent scheduled jobs on this engine instance. Default 5.
     * Configurable via MJServer's `scheduledJobs.maxConcurrentJobs` config.
     *
     * SOFT CAP: under overlapping poll bodies the cap may be transiently
     * exceeded by a small amount bounded by overlap count. See README
     * "Cap and lease semantics" for tuning guidance.
     */
    private _maxConcurrentJobs: number = 5;

    /**
     * Lock lease duration. Default 10 minutes. Configurable via
     * mj.config.cjs `scheduling.leaseTimeoutMinutes`.
     *
     * Public API uses minutes (operational readability); internal computations
     * use _leaseTimeoutMs for precision and testability. Tests inject sub-second
     * leases via `_setLeaseTimeoutMsForTest`.
     *
     * Constraint: must be > maximum expected runtime of any job. Setting too
     * low causes healthy long jobs to be reclaimed and re-dispatched.
     */
    private _leaseTimeoutMs: number = 10 * 60 * 1000;

    /**
     * Promises for jobs currently dispatched but not yet settled. Keyed by job ID.
     *
     * Four purposes:
     *   1. Bounded concurrency — DispatchScheduledJobs checks size vs MaxConcurrentJobs.
     *   2. Sweep untracking — sweepStaleInflightJobs deletes by ID for jobs whose
     *      lease has expired, freeing the cap slot even though the JS promise leaks
     *      (see README "Leaked promise behavior").
     *   3. Graceful shutdown — StopPolling can await all in-flight via .values().
     *   4. Same-process re-dispatch guard — DispatchScheduledJobs never dispatches a
     *      job whose ID is here. Across processes, the atomic lock sproc does that job.
     *
     * Self-cleans via identity-checked .finally() on each dispatched promise
     * (no-op if a sweep + re-dispatch already replaced the entry).
     */
    private inflightJobPromises: Map<string, Promise<MJScheduledJobRunEntity | null>> = new Map();

    /**
     * The {@link DispatchedExecution} for each promise in {@link inflightJobPromises}. Keyed by the
     * promise, not the job ID, so a later dispatch of the same job gets its own record and a swept
     * execution keeps its record after the sweep has untracked it.
     */
    private dispatchedExecutions = new WeakMap<Promise<MJScheduledJobRunEntity | null>, DispatchedExecution>();

    /**
     * Jobs whose swept run the sweep is still closing (its fire-and-forget abandonOrphanedRunRecords).
     * The dispatch loop leaves them alone until that settles: the sweep has already counted the run
     * as failed, and recoverRunOfDeadHolder would read the same Running run and count it again.
     */
    private sweptRunsClosing = new UUIDSet();

    /**
     * When false, DispatchScheduledJobs becomes a no-op. Set false in StopPolling
     * BEFORE draining active dispatches and snapshotting inflightJobPromises for shutdown drain.
     */
    private acceptingDispatches: boolean = true;

    /** In-progress DispatchScheduledJobs passes, awaited by shutdown drain before snapshotting in-flight jobs. */
    private activeDispatchPromises: Set<Promise<unknown>> = new Set();

    // ========================================================================
    // DELEGATED METADATA PROPERTIES AND METHODS
    // ========================================================================

    /** Gets all scheduled job types. */
    public get ScheduledJobTypes(): MJScheduledJobTypeEntity[] {
        return this.Base.ScheduledJobTypes;
    }

    /** Gets scheduled jobs (active only by default). */
    public get ScheduledJobs(): MJScheduledJobEntity[] {
        return this.Base.ScheduledJobs;
    }

    /** Gets recent scheduled job runs. */
    public get ScheduledJobRuns(): MJScheduledJobRunEntity[] {
        return this.Base.ScheduledJobRuns;
    }

    /** Gets the current active polling interval in milliseconds. */
    public get ActivePollingInterval(): number | null {
        return this.Base.ActivePollingInterval;
    }

    /**
     * Maximum concurrent scheduled jobs on this engine instance. Default 5.
     * Configurable via MJServer's `scheduledJobs.maxConcurrentJobs` config.
     */
    public get MaxConcurrentJobs(): number {
        return this._maxConcurrentJobs;
    }
    public set MaxConcurrentJobs(value: number) {
        if (!Number.isInteger(value) || value < 1) {
            throw new Error(`MaxConcurrentJobs must be a positive integer, got ${value}`);
        }
        const old = this._maxConcurrentJobs;
        this._maxConcurrentJobs = value;
        // Only log a genuine change — a no-op set (old === new, e.g. applying the
        // schema default at startup) logs nothing.
        if (old !== value) {
            this.log(`MaxConcurrentJobs changed from ${old} to ${value}`);
        }
    }

    /**
     * Lock lease duration in milliseconds. Default 600000 (10 minutes).
     * Production callers should use this setter — matches the ms unit of
     * MJServer's `scheduledJobs.defaultLockTimeout` config.
     */
    public get LeaseTimeoutMs(): number {
        return this._leaseTimeoutMs;
    }
    public set LeaseTimeoutMs(value: number) {
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error(`LeaseTimeoutMs must be a positive number, got ${value}`);
        }
        const old = this._leaseTimeoutMs;
        this._leaseTimeoutMs = value;
        // Only log a genuine change — a no-op set (old === new) logs nothing.
        if (old !== value) {
            this.log(`LeaseTimeoutMs changed from ${old} to ${value}`);
        }
    }

    /**
     * Convenience accessor — lease duration as integer minutes. Production
     * code may use either this or `LeaseTimeoutMs`. The setter validates
     * positive integer minutes (no fractional minutes via this path; use
     * `LeaseTimeoutMs` for sub-minute precision, including tests).
     */
    public get LeaseTimeoutMinutes(): number {
        return Math.round(this._leaseTimeoutMs / 60_000);
    }
    public set LeaseTimeoutMinutes(value: number) {
        if (!Number.isInteger(value) || value < 1) {
            throw new Error(`LeaseTimeoutMinutes must be a positive integer, got ${value}`);
        }
        this.LeaseTimeoutMs = value * 60 * 1000;
    }

    /** Find a job type by name. */
    public GetJobTypeByName(name: string): MJScheduledJobTypeEntity | undefined {
        return this.Base.GetJobTypeByName(name);
    }

    /** Find a job type by driver class. */
    public GetJobTypeByDriverClass(driverClass: string): MJScheduledJobTypeEntity | undefined {
        return this.Base.GetJobTypeByDriverClass(driverClass);
    }

    /** Get all jobs of a specific type. */
    public GetJobsByType(jobTypeId: string): MJScheduledJobEntity[] {
        return this.Base.GetJobsByType(jobTypeId);
    }

    /** Get runs for a specific job. */
    public GetRunsForJob(jobId: string): MJScheduledJobRunEntity[] {
        return this.Base.GetRunsForJob(jobId);
    }

    /** Calculate and update the active polling interval, counting work-gated jobs at their work-due time. */
    public UpdatePollingInterval(): void {
        this.Base.UpdatePollingInterval((job, now) => this.workDueAt(job, now));
    }

    // ========================================================================
    // CONFIG
    // ========================================================================

    /**
     * Configures the engine by loading scheduling metadata from the database.
     * Delegates to SchedulingEngineBase.
     */
    public async Config(
        forceRefresh?: boolean,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        includeRuns: boolean = false,
        includeAllJobs: boolean = false
    ): Promise<boolean> {
        return this.Base.Config(forceRefresh, contextUser, provider, includeRuns, includeAllJobs);
    }

    // ========================================================================
    // EXECUTION METHODS
    // ========================================================================

    /**
     * Start continuous polling for scheduled jobs.
     *
     * Async (changed in v5.39) because upfront work — Config, initial-NextRunAt
     * seeding, stale-lock cleanup, permission probe — runs ONCE before the
     * first poll fires. Subsequent polls assume that work is complete.
     *
     * The poll callback re-arms its timer FIRST, before any awaited work, so
     * that any hang downstream (Config, DispatchScheduledJobs, etc.) cannot
     * prevent the next poll from firing on schedule. This is the load-bearing
     * invariant of the decoupling fix (see plans/scheduled-job-engine-decoupling.md).
     *
     * @param contextUser - User context for execution
     */
    public StartPolling(contextUser: UserInfo): Promise<void> {
        if (this.isPolling) {
            this.log('Polling already started');
            return Promise.resolve();
        }
        if (this.startPollingPromise) {
            this.log('Polling startup already in progress');
            return this.startPollingPromise;
        }
        if (this.isStartingPolling) {
            return Promise.resolve();
        }

        const generation = ++this.startPollingGeneration;
        this.isStartingPolling = true;
        const startPromise = (async () => {
            try {
                await RLSSessionContext.Instance.RunWithUser(contextUser, () =>
                    this.startPollingInScope(contextUser, generation)
                );
            } finally {
                // A startup that StopPolling cancelled must not clear the state of a newer one.
                if (generation === this.startPollingGeneration) {
                    this.clearStartingState();
                }
            }
        })();
        this.startPollingPromise = startPromise;
        return startPromise;
    }

    /** Marks no startup as running, so the next StartPolling begins a new one. */
    private clearStartingState(): void {
        this.isStartingPolling = false;
        this.startPollingPromise = null;
    }

    private async backfillJobOwners(contextUser: UserInfo, generation: number): Promise<void> {
        const candidates = this.ScheduledJobs.filter(job => job.Status === 'Active' && job.OwnerUserID === null);
        if (!candidates.length) return;

        let ownerUser: UserInfo | null = null;
        if (contextUser.IsActive && WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
            ownerUser = contextUser;
        } else {
            try {
                const resolved = await WellKnownUserSource.Instance.GetSystemUser(this.Base.ProviderToUse);
                if (resolved?.IsActive) {
                    ownerUser = resolved;
                }
            } catch (error) {
                this.logError('Cannot resolve System user for scheduled job owner backfill', error);
            }
        }

        if (!ownerUser) {
            const ids = candidates.map(j => j.ID).join(', ');
            this.logError(
                `Scheduled jobs backfill skipped: ${candidates.length} active job(s) have no OwnerUserID and the System user could not be resolved (${ids}).`
            );
            return;
        }

        let saved = 0;
        const failedIds: string[] = [];
        for (const cached of candidates) {
            if (generation !== this.startPollingGeneration) break;
            try {
                // Reload as the system user. Never mutate the cached row before persistence succeeds.
                const job = await this.Base.ProviderToUse.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', ownerUser);
                if (!await job.Load(cached.ID) || job.Status !== 'Active' || job.OwnerUserID !== null ||
                    generation !== this.startPollingGeneration) continue;
                job.OwnerUserID = ownerUser.ID;
                if (await job.Save({ ConcurrencyCheck: 'enforce', ConcurrencyBaseline: { OwnerUserID: null } })) {
                    saved++;
                } else {
                    failedIds.push(cached.ID);
                    this.logError('Cannot assign scheduled job owner: ' + cached.ID, job.LatestResult);
                }
            } catch (error) {
                failedIds.push(cached.ID);
                this.logError('Cannot assign scheduled job owner: ' + cached.ID, error);
            }
        }
        console.log('Scheduled jobs backfilled with system ownership: ' + saved);
        if (generation === this.startPollingGeneration) {
            await this.Config(true, contextUser);
            const stillOwnerless = this.ScheduledJobs.filter(job => job.Status === 'Active' && job.OwnerUserID === null);
            if (stillOwnerless.length > 0) {
                this.logError(
                    `Scheduled jobs backfill incomplete: ${stillOwnerless.length} active job(s) still have no OwnerUserID ` +
                    `(${stillOwnerless.map(j => j.ID).join(', ')})${failedIds.length > 0 ? `; failed saves: ${failedIds.join(', ')}` : ''}.`
                );
            }
        }
    }

    private async startPollingInScope(contextUser: UserInfo, generation: number): Promise<void> {
        if (this.isPolling) {
            this.log('Polling already started');
            return;
        }

        // Upfront work — done ONCE before any poll fires.
        // Order: Config first (so this.ScheduledJobs is populated), then
        // initializeNextRunTimes / cleanupStaleLocks / permission probe.
        await this.Config(false, contextUser);
        if (generation !== this.startPollingGeneration) {
            return; // Stopped while loading: do not subscribe or write anything after shutdown.
        }

        // Retain the context user and subscribe to job-change notifications BEFORE the
        // zero-jobs early-return below, so that if polling is suspended at boot (no active
        // jobs), a later activation still fires JobsChanged$ and wakes the timer.
        this._pollingContextUser = contextUser;
        this.ensureJobChangeSubscription();
        await this.ensureCrossProcessJobChangeSubscription();
        if (generation !== this.startPollingGeneration) {
            return; // Stopped while subscribing: write nothing after shutdown.
        }

        await this.backfillJobOwners(contextUser, generation);
        if (generation !== this.startPollingGeneration) return;
        await this.initializeNextRunTimes(contextUser);
        await this.cleanupStaleLocks(contextUser);
        await this.probeLockSprocPermissions();

        if (this.ScheduledJobs.length === 0) {
            console.log(`📅 Scheduled Jobs: No active jobs found, polling not started (will auto-start when a job is activated)`);
            return;
        }

        this.warnAboutHighFrequencyJobs();
        await this.prepareWorkGates(contextUser);
        if (generation !== this.startPollingGeneration) {
            return;
        }
        // Jobs activated after initializeNextRunTimes ran have no due time yet.
        await this.seedNextRunAtForActivatedJobs();
        this.UpdatePollingInterval();

        if (generation !== this.startPollingGeneration) {
            return;
        }

        this.isPolling = true;
        this.acceptingDispatches = true;
        this.hasInitialized = true;
        this.pollInFlight = false;
        this.pollPending = false;

        const pollBody = async () => {
            // Re-arm IMMEDIATELY — load-bearing invariant. The next poll fires
            // on schedule regardless of any await downstream.
            if (this.isPolling) {
                const interval = this.ActivePollingInterval;
                if (interval === null) {
                    console.log(`📅 Scheduled Jobs: All jobs removed, stopping polling`);
                    // Schedule the cleanup via the same async path so we still
                    // return cleanly from this poll body.
                    this.StopPolling().catch(err => this.logError('Error during StopPolling', err));
                    return;
                }
                if (this.pollingTimer) {
                    clearTimeout(this.pollingTimer);
                }
                this.pollingTimer = setTimeout(poll, interval);
            }

            // Coalesce overlapping timer callbacks so two poll bodies never interleave
            // ReconcileJobsIfDue or DispatchScheduledJobs.
            if (this.pollInFlight) {
                this.pollPending = true;
                return;
            }

            this.pollInFlight = true;
            try {
                do {
                    this.pollPending = false;
                    // Bind the scheduler's explicit system user into RLSSessionContext for the full
                    // tick (reconcile, work gates, lease SQL, and job driver execution) so every
                    // database statement inside scheduled jobs carries an explicit RLS stamp.
                    await RLSSessionContext.Instance.RunWithUser(contextUser, async () => {
                        // Reconcile before dispatching (#4822): the timer wakes exactly at a job's due time, so a job
                        // paused, removed or moved without a cache event must be reloaded before the due check reads it.
                        try {
                            await this.ReconcileJobsIfDue(contextUser);
                        } catch (error) {
                            this.logError('Error during scheduled job reconcile', error);
                        }

                        // Re-read gate state that has gone stale (cheap when it has not), before due checks use it.
                        await this.prepareWorkGates(contextUser);

                        try {
                            const result = await this.DispatchScheduledJobs(contextUser);
                            if (result.swept > 0 || result.dispatched > 0 || result.lockedOut > 0 || result.skippedAtCapacity > 0) {
                                // Per-tick dispatch bookkeeping — verbose-only. The actual job runs are shown by the
                                // always-on ▶️ Starting / ✅ Completed lines; this batch summary is just internal detail.
                                LogStatusEx({
                                    message:
                                        `📅 Scheduled Jobs: swept=${result.swept}, dispatched=${result.dispatched}, ` +
                                        `lockedOut=${result.lockedOut}, skippedAtCapacity=${result.skippedAtCapacity}, ` +
                                        `inflight=${this.inflightJobPromises.size}/${this.MaxConcurrentJobs}`,
                                    verboseOnly: true,
                                });
                            }
                        } catch (error) {
                            this.logError('Error during DispatchScheduledJobs', error);
                            // No fallback timer needed — re-arm at top of function already
                            // scheduled the next poll before any await could fire.
                        }

                        // The timer armed at the top used the interval from before this tick's dispatch. Now that
                        // the tick has moved NextRunAt values on (or a cross-process reload updated jobs mid-tick),
                        // recompute and arm it for the next due time instead (#6217).
                        this.UpdatePollingInterval();
                        this.rearmPollingTimer();
                    });
                } while (this.pollPending && this.isPolling);
            } finally {
                this.pollInFlight = false;
            }
        };
        const poll = async (): Promise<void> => {
            let runAsServerWork: (<T>(fn: () => T) => T) | undefined;
            try {
                const scopeMgr = ServerOperationScopeManager?.Instance;
                if (scopeMgr && typeof scopeMgr.RunAsServerWork === 'function') {
                    runAsServerWork = (fn) => scopeMgr.RunAsServerWork(fn);
                }
            } catch {
                // Partial unit-test mocks of @memberjunction/core may omit ServerOperationScopeManager.
            }
            if (runAsServerWork) {
                await runAsServerWork(pollBody);
            } else {
                await pollBody();
            }
        };
        this.pollTick = poll;

        // First poll fires on the timer (not immediate) so observers can stop
        // us between StartPolling returning and the first poll firing.
        if (this.pollingTimer) {
            clearTimeout(this.pollingTimer);
        }
        this.pollingTimer = setTimeout(poll, this.ActivePollingInterval ?? 60_000);
        this.log('Started scheduled job polling');

        // Take the reconcile baseline now (#4822), so a job row written without a cache event before the
        // first tick shows up as a change at that tick. After isPolling is set, so a change found here
        // cannot re-enter StartPolling through onBaseJobsChanged.
        try {
            await this.ReconcileJobsIfDue(contextUser);
        } catch (error) {
            this.logError('Error during scheduled job reconcile', error);
        }
    }

    /**
     * #4822 — reloads the job list when the `MJ: Scheduled Jobs` table changed without a cache event. Runs at most once
     * per {@link JobReconcileIntervalMs}; the first call only records what it saw. Public so a host (or a test) can force
     * a check; the polling tick calls it.
     *
     * @returns true when a change was found and the jobs were reloaded
     */
    public async ReconcileJobsIfDue(contextUser: UserInfo, now: number = Date.now()): Promise<boolean> {
        if (this.JobReconcileIntervalMs <= 0 || now - this._lastReconcileAt < this.JobReconcileIntervalMs) {
            return false;
        }
        this._lastReconcileAt = now;
        if (!this._crossProcessSubscribed && this._jobTableSnapshot) {
            void this.ensureCrossProcessJobChangeSubscription();
        }

        const rv = new RunView(this.Base.RunViewProviderToUse);
        const result = await rv.RunView<{ ID: string; __mj_UpdatedAt: Date | string | null }>({
            EntityName: 'MJ: Scheduled Jobs',
            Fields: ['ID', '__mj_UpdatedAt'],
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: 1,
            ResultType: 'simple',
            // The question is whether the database changed without telling the cache, so the cache cannot answer it.
            BypassCache: true,
            Telemetry: { Exempt: true, Reason: 'Reconcile probe for job rows written without a cache event' },
        }, contextUser);
        if (!result.Success) {
            this.logError('Scheduled job reconcile probe failed', result.ErrorMessage);
            return false;
        }

        const newest = result.Results[0]?.__mj_UpdatedAt ?? null;
        const snapshot = {
            Count: result.TotalRowCount ?? result.Results.length,
            MaxUpdatedAt: newest === null ? null : new Date(newest).toISOString(),
        };
        const previous = this._jobTableSnapshot;
        this._jobTableSnapshot = snapshot;
        if (!previous || (previous.Count === snapshot.Count && previous.MaxUpdatedAt === snapshot.MaxUpdatedAt)) {
            return false;
        }

        this.log(`[reconcile] Scheduled Jobs changed outside this process (rows ${previous.Count} → ${snapshot.Count}); reloading`);
        await this.Config(true, contextUser);
        await this.onBaseJobsChanged();
        return true;
    }

    /**
     * Stop continuous polling.
     *
     * Async (changed in v5.39). With opts.waitForInflight=true, awaits all
     * currently-dispatched jobs to settle before returning. With opts.maxWaitMs,
     * bounds that wait so a zombie can't make shutdown hang indefinitely.
     *
     * Order matters: sets acceptingDispatches=false FIRST so no new entries
     * can be added to inflightJobPromises during the snapshot for allSettled.
     *
     * @param opts.waitForInflight - Await dispatched jobs before returning
     * @param opts.maxWaitMs - Bound the wait (only meaningful with waitForInflight)
     */
    public async StopPolling(opts?: { waitForInflight?: boolean; maxWaitMs?: number }): Promise<void> {
        // Cancel a startup in progress; a later StartPolling begins a fresh one.
        this.startPollingGeneration++;
        this.clearStartingState();

        // Full service shutdown (ScheduledJobsService.Stop passes waitForInflight) releases the
        // job-change listener. The internal "all jobs removed" stop passes NO opts and
        // deliberately keeps the subscription alive so a later activation re-wakes polling.
        if (opts?.waitForInflight) {
            this.releaseJobChangeSubscription();
        }

        const wasPolling = this.isPolling;
        if (wasPolling || opts?.waitForInflight) {
            // Order matters: block new dispatches BEFORE draining active dispatches and inflight jobs.
            this.acceptingDispatches = false;
            this.isPolling = false;
            this.pollPending = false;

            if (this.pollingTimer) {
                clearTimeout(this.pollingTimer);
                this.pollingTimer = undefined;
            }
            if (wasPolling) {
                this.log('Stopped scheduled job polling');
            }
        }

        if (!opts?.waitForInflight) {
            return;
        }

        const deadlineMs = opts.maxWaitMs ? Date.now() + opts.maxWaitMs : undefined;

        // Wait for any in-progress dispatch pass to observe acceptingDispatches=false and finish
        // releasing locks before snapshotting inflightJobPromises.
        if (this.activeDispatchPromises.size > 0) {
            const dispatches = [...this.activeDispatchPromises.values()];
            this.log(`Waiting for ${dispatches.length} active dispatch pass(es) to finish...`);
            await this.awaitAllSettledWithDeadline(dispatches, deadlineMs);
        }

        if (this.inflightJobPromises.size > 0) {
            const promises = [...this.inflightJobPromises.values()];
            this.log(`Waiting for ${promises.length} in-flight job(s) to settle...`);
            await this.awaitAllSettledWithDeadline(promises, deadlineMs);
            this.log(`Shutdown wait complete`);
        }
    }

    /**
     * Await all promises to settle, optionally bounded by a wall-clock deadline.
     * @private
     */
    private async awaitAllSettledWithDeadline(promises: Promise<unknown>[], deadlineMs?: number): Promise<void> {
        if (promises.length === 0) {
            return;
        }
        if (deadlineMs === undefined) {
            await Promise.allSettled(promises);
            return;
        }
        const remaining = deadlineMs - Date.now();
        if (remaining <= 0) {
            return;
        }
        let timer: NodeJS.Timeout | undefined;
        try {
            await Promise.race([
                Promise.allSettled(promises),
                new Promise<void>(resolve => {
                    timer = setTimeout(resolve, remaining);
                }),
            ]);
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
        }
    }

    /**
     * Check if polling is currently active
     */
    public get IsPolling(): boolean {
        return this.isPolling;
    }

    /**
     * IDs of the scheduled jobs this process is executing right now (a copy). Read by MJAPI's
     * event-loop stall monitor to name what was running during a stall.
     */
    public get InflightJobIDs(): string[] {
        return Array.from(this.inflightJobPromises.keys());
    }

    /** Alias for {@link InflightJobIDs}. */
    public get ExecutingJobIDs(): string[] {
        return this.InflightJobIDs;
    }

    /**
     * Handle job changes (create, update, delete)
     * Reloads job metadata and restarts polling if needed
     *
     * This method is called automatically by MJScheduledJobEntityExtended.Save() and Delete()
     *
     * @param contextUser - User context for reloading metadata
     */
    public async OnJobChanged(contextUser: UserInfo): Promise<void> {
        // Reload jobs from database
        await this.Config(true, contextUser);

        // Recalculate polling interval
        this.UpdatePollingInterval();

        // Re-evaluate frequency warnings against the freshly loaded jobs.
        // Drop entries for jobs that no longer exist so deleted/disabled jobs
        // can re-warn if they come back, and so a slowed-down job re-warns
        // if its cron is later tightened again.
        const liveIds = new Set(this.ScheduledJobs.map(j => j.ID));
        for (const id of this.highFrequencyWarnedJobIds) {
            if (!liveIds.has(id)) {
                this.highFrequencyWarnedJobIds.delete(id);
            }
        }
        this.warnAboutHighFrequencyJobs();

        // If polling is stopped and not starting, and we now have jobs, restart it; otherwise seed newly
        // activated jobs and re-arm the sleep timer so earlier schedules wake promptly.
        if (!this.isPolling && !this.isStartingPolling && this.ScheduledJobs.length > 0) {
            console.log(`📅 Scheduled Jobs: Jobs detected, starting polling`);
            await this.StartPolling(contextUser);
        } else if (this.isPolling) {
            await this.seedNextRunAtForActivatedJobs();
            this.UpdatePollingInterval();
            this.rearmPollingTimer();
        }
    }

    /**
     * Subscribe once (engine lifetime) to the base engine's job-change notifications.
     * Idempotent — repeated calls (e.g. a restart via {@link OnJobChanged}/{@link onBaseJobsChanged})
     * are no-ops while the subscription is live.
     */
    private ensureJobChangeSubscription(): void {
        if (this._jobsChangedSubscription) {
            return;
        }
        this._jobsChangedSubscription = this.Base.JobsChanged$.subscribe(() => {
            // Fire-and-forget; onBaseJobsChanged owns its error handling.
            void this.onBaseJobsChanged();
        });
    }

    /**
     * Subscribes once (engine lifetime) to {@link SCHEDULED_JOBS_CHANGED_CHANNEL} on the shared
     * storage provider so saves and deletes from other processes trigger an immediate reload and
     * timer re-arm regardless of whether any cached RunView slot exists in Redis.
     */
    private async ensureCrossProcessJobChangeSubscription(): Promise<void> {
        if (this._crossProcessSubscribed) {
            return;
        }
        const storage = this.Base.ProviderToUse?.LocalStorageProvider;
        if (
            !storage?.SharedAcrossProcesses ||
            storage.IsPubSubEnabled !== true ||
            typeof storage.SubscribeToChannel !== 'function'
        ) {
            return;
        }

        this._crossProcessSubscribed = true;
        const generation = this._crossProcessSubGeneration;
        try {
            const unsubscribe = await storage.SubscribeToChannel(
                SCHEDULED_JOBS_CHANGED_CHANNEL,
                (message: string) => this.onCrossProcessJobChangeMessage(message)
            );
            if (generation !== this._crossProcessSubGeneration) {
                unsubscribe();
                return;
            }
            this._unsubscribeCrossProcessChanges = unsubscribe;
            this._crossProcessRetryCount = 0;
            this.log('Subscribed to cross-process scheduled job change channel');
        } catch (error) {
            LogWarning(
                `[ScheduledJobEngine] Could not subscribe to cross-process job change channel ` +
                `(${error instanceof Error ? error.message : String(error)}); will retry`,
                'Cache'
            );
            if (generation === this._crossProcessSubGeneration) {
                this._crossProcessSubscribed = false;
                this.scheduleCrossProcessRetry();
            }
        }
    }

    /**
     * Tries again, after a growing delay, to subscribe (when not subscribed) and to reload the
     * jobs, which picks up changes announced in the meantime. Has its own timer because polling
     * ticks stop when there are no active jobs. At most one retry waits at a time.
     */
    private scheduleCrossProcessRetry(): void {
        clearTimeout(this._crossProcessRetryTimer);
        const delay = Math.min(
            SchedulingEngine.CROSS_PROCESS_RETRY_BASE_MS * 2 ** this._crossProcessRetryCount,
            SchedulingEngine.CROSS_PROCESS_RETRY_MAX_MS
        );
        this._crossProcessRetryCount++;
        this._crossProcessRetryTimer = setTimeout(() => void this.retryCrossProcessSync(), delay);
    }

    private async retryCrossProcessSync(): Promise<void> {
        await this.ensureCrossProcessJobChangeSubscription();
        if (this._crossProcessSubscribed) {
            await this.handleCrossProcessJobChange();
        }
    }

    /**
     * Handles an inbound message from {@link SCHEDULED_JOBS_CHANGED_CHANNEL}. Ignores self-echo
     * from this process and coalesces peer changes into a serialized database reload + timer re-arm.
     */
    private async onCrossProcessJobChangeMessage(raw: string): Promise<void> {
        const parsed = ParseScheduledJobChangeMessage(raw, MJGlobal.Instance.ProcessUUID);
        if (parsed === 'own') {
            return;
        }
        this.log(`Received cross-process scheduled job ${parsed.Action}${parsed.JobID ? ` (${parsed.JobID})` : ''}; reloading`);
        await this.handleCrossProcessJobChange();
    }

    /**
     * Coalesces concurrent cross-process job change notifications into serialized full reloads so
     * every committed peer change is observed without overlapping Config(true) passes.
     */
    private async handleCrossProcessJobChange(): Promise<void> {
        if (this._crossProcessReloadInFlight) {
            this._crossProcessReloadPending = true;
            return;
        }
        this._crossProcessReloadInFlight = true;
        try {
            do {
                this._crossProcessReloadPending = false;
                const contextUser = this._pollingContextUser;
                if (!contextUser) {
                    return;
                }
                const generation = this._crossProcessSubGeneration;
                let reloaded = false;
                try {
                    await RLSSessionContext.Instance.RunWithUser(contextUser, async () => {
                        await this.Config(true, contextUser);
                        reloaded = this.Base.LastJobLoadSucceeded;
                        await this.onBaseJobsChanged();
                    });
                } catch (error) {
                    this.logError('Error reloading scheduled jobs after cross-process change notification', error);
                }
                if (generation !== this._crossProcessSubGeneration) {
                    return;
                }
                if (reloaded) {
                    this._crossProcessRetryCount = 0;
                } else {
                    this.scheduleCrossProcessRetry();
                }
            } while (this._crossProcessReloadPending && this._pollingContextUser);
        } finally {
            this._crossProcessReloadInFlight = false;
        }
    }

    /**
     * Tear down the job-change subscription. Called only on full service shutdown.
     */
    private releaseJobChangeSubscription(): void {
        if (this._jobsChangedSubscription) {
            this._jobsChangedSubscription.unsubscribe();
            this._jobsChangedSubscription = undefined;
        }
        this._crossProcessSubGeneration++;
        this._crossProcessSubscribed = false;
        this._crossProcessReloadPending = false;
        clearTimeout(this._crossProcessRetryTimer);
        this._crossProcessRetryTimer = undefined;
        this._crossProcessRetryCount = 0;
        if (this._unsubscribeCrossProcessChanges) {
            this._unsubscribeCrossProcessChanges();
            this._unsubscribeCrossProcessChanges = undefined;
        }
        for (const subscription of this.gateSubscriptions.values()) {
            subscription.unsubscribe();
        }
        this.gateSubscriptions.clear();
    }

    /**
     * React to a change in the active scheduled-job set (surfaced by the base engine after
     * it has reconciled and Active-filtered {@link ScheduledJobs}). Recomputes the polling
     * cadence and — if polling is currently suspended but active jobs now exist — restarts it.
     *
     * Cannot recurse: {@link StartPolling} calls `Config(false)`, a no-op once metadata is
     * loaded, so it emits no further change events; and it short-circuits when already polling.
     */
    private async onBaseJobsChanged(): Promise<void> {
        try {
            if (this._pollingContextUser) {
                await this.prepareWorkGates(this._pollingContextUser);
            }
            this.UpdatePollingInterval();

            // A job activated while polling is live arrives with a null NextRunAt, which
            // isJobDue treats as "never due". StartPolling seeds NextRunAt only at startup,
            // so seed it here too. Polling may hold live locks, so this is a targeted
            // update of the one column, never a full Save().
            if (this.isPolling) {
                await this.seedNextRunAtForActivatedJobs();
            }

            // Without the subscription the engine has been shut down, and must stay stopped.
            const canRestart = !this.isPolling && !this.isStartingPolling && !!this._jobsChangedSubscription;
            if (canRestart && this.ScheduledJobs.length > 0 && this._pollingContextUser) {
                console.log(`📅 Scheduled Jobs: Job activated, starting polling`);
                await this.StartPolling(this._pollingContextUser);
            } else {
                // A job that changed may now be due sooner than the armed timer (#6217).
                this.UpdatePollingInterval();
                this.rearmPollingTimer();
            }
        } catch (error) {
            this.logError('Error handling scheduled job change notification', error);
        }
    }

    /**
     * Re-arm the poll timer for the current {@link ActivePollingInterval} (#6217). The timer now
     * sleeps until the next due time, up to an hour, so anything that moves a due time earlier
     * (a job saved, a gated driver's work changing, a tick advancing NextRunAt) re-arms it.
     * No-op when not polling; a null interval is left for the next tick to stop polling on.
     */
    private rearmPollingTimer(): void {
        if (!this.isPolling || !this.pollTick) {
            return;
        }
        const interval = this.ActivePollingInterval;
        if (interval === null) {
            return;
        }
        if (this.pollingTimer) {
            clearTimeout(this.pollingTimer);
        }
        this.pollingTimer = setTimeout(this.pollTick, interval);
    }

    /** The DriverClass of a job's type, or an empty string when the type is not loaded or names none. */
    private driverClassOf(job: Pick<MJScheduledJobEntity, 'JobTypeID'>): string {
        return this.ScheduledJobTypes.find(t => UUIDsEqual(t.ID, job.JobTypeID))?.DriverClass?.trim() ?? '';
    }

    /**
     * Why this process cannot run a job, or `null` when it can: the job's type is loaded here and a
     * class is registered for its DriverClass.
     *
     * Every path that could start a job asks this before it takes the job's lock (#7922). A job it
     * names a reason for belongs to another server, or to this one after its next deploy, so nothing
     * about it may change here: no lock, no run row, no move of NextRunAt.
     */
    public MissingDriverReason(job: Pick<MJScheduledJobEntity, 'JobTypeID'>): string | null {
        const driverClass = this.driverClassOf(job);
        if (!driverClass) {
            // Answered here and not by the factory, which reads an absent key as "any driver will do".
            return `Job type ${job.JobTypeID} is not loaded on this server, or has no DriverClass.`;
        }
        return MJGlobal.Instance.ClassFactory.GetRegistration(BaseScheduledJob, driverClass)
            ? null
            : `Driver '${driverClass}' is not registered on this server.`;
    }

    /**
     * A new driver instance for a job.
     * @throws when the driver is missing ({@link MissingDriverReason}) or its constructor throws.
     */
    private createDriver(job: MJScheduledJobEntity): BaseScheduledJob {
        const missing = this.MissingDriverReason(job);
        if (missing) {
            throw new Error(missing);
        }
        const result = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseScheduledJob>(BaseScheduledJob, this.driverClassOf(job));
        if (!result.Resolved || !result.Instance) {
            throw new Error(result.Reason);
        }
        return result.Instance;
    }

    /**
     * The driver instance for a job's type, used only for questions about the driver, never to run the
     * job; null when the driver is missing or could not be constructed.
     */
    private getGateDriver(job: MJScheduledJobEntity): BaseScheduledJob | null {
        if (this.MissingDriverReason(job)) {
            return null;
        }
        const driverClass = this.driverClassOf(job);
        let driver = this.gateDrivers.get(driverClass);
        if (driver === undefined) {
            try {
                driver = this.createDriver(job);
            } catch (error) {
                // The job stays on its cron, so its run fails with this same error in the run history.
                this.logError(`Driver '${driverClass}' could not be constructed`, error);
                driver = null;
            }
            this.gateDrivers.set(driverClass, driver);
        }
        return driver;
    }

    /**
     * When this process has work due for a job (#6217): `undefined` = the job is not gated and runs on
     * its cron, `null` = nothing for this process to do, a date = work is due then. A job whose driver is
     * missing here is `null`: it is never due in this process, and the poll timer does not wait for it
     * (#7922). Fails open: a driver that throws is treated as not gated, so the job keeps its cron.
     */
    private workDueAt(job: MJScheduledJobEntity, now: Date): Date | null | undefined {
        if (this.MissingDriverReason(job)) {
            return null;
        }
        const driver = this.getGateDriver(job);
        if (!driver) {
            return undefined;
        }
        try {
            return driver.NextWorkDueAt(job, now);
        } catch (error) {
            this.logError(`Work gate for job ${job.Name} threw; running it on its cron`, error);
            return undefined;
        }
    }

    /**
     * Let each active job's driver load or refresh its work-gate state, and listen once to each
     * gated driver's changes so the timer re-arms when its work moves (#6217). Best-effort: a
     * failure is logged and the driver keeps answering from what it has (or `undefined`).
     */
    private async prepareWorkGates(contextUser: UserInfo): Promise<void> {
        this.logMissingDrivers();
        const seen = new Set<BaseScheduledJob>();
        for (const job of this.ScheduledJobs) {
            const driver = this.getGateDriver(job);
            if (!driver || seen.has(driver)) {
                continue;
            }
            seen.add(driver);
            try {
                await driver.PrepareWorkGate(contextUser, this.Base.ProviderToUse, this.WorkGateRefreshMs, this.ScheduledJobs);
            } catch (error) {
                this.logError(`Preparing the work gate for job ${job.Name} failed`, error);
            }
            const changed$ = driver.WorkGateChanged$;
            if (changed$ && !this.gateSubscriptions.has(driver)) {
                this.gateSubscriptions.set(driver, changed$.subscribe(() => {
                    this.UpdatePollingInterval();
                    this.rearmPollingTimer();
                }));
            }
        }
    }

    /**
     * Log each active job whose driver this process does not have, once, and again only if the driver
     * was there in between. The one sign of it until {@link MissingDriverGraceMs} has passed.
     */
    private logMissingDrivers(): void {
        for (const job of this.ScheduledJobs) {
            const reason = this.MissingDriverReason(job);
            if (!reason) {
                this.missingDriverLogged.Delete(job.ID);
            } else if (!this.missingDriverLogged.Has(job.ID)) {
                this.missingDriverLogged.Add(job.ID);
                this.logError(
                    `Job "${job.Name}" does not run on this server: ${reason} It is left for a server that ` +
                    `has the driver, or for this one after its next deploy. ` +
                    MJGlobal.Instance.ClassFactory.DescribeMissingRegistration(BaseScheduledJob, this.driverClassOf(job))
                );
            }
        }
    }

    /**
     * Inspect every active job's cron expression and emit a hard-to-miss
     * banner warning for any whose minimum run interval is below the
     * configured threshold (5 minutes). Each offending job is warned about
     * once per process lifetime; the warned-set is cleared on `OnJobChanged`
     * for jobs whose cron has effectively changed (covered by the caller).
     * @private
     */
    private warnAboutHighFrequencyJobs(): void {
        const threshold = SchedulingEngine.HIGH_FREQUENCY_WARNING_THRESHOLD_MS;
        const offenders: Array<{ job: MJScheduledJobEntity; intervalMs: number }> = [];

        for (const job of this.ScheduledJobs) {
            if (this.highFrequencyWarnedJobIds.has(job.ID) || !job.CronExpression) {
                continue;
            }
            // A job with no driver here does not run here, and its driver may yet say the pace is by design.
            if (this.MissingDriverReason(job) || this.getGateDriver(job)?.IsHighFrequencyByDesign) {
                continue;
            }
            const intervalMs = CronExpressionHelper.GetMinIntervalMs(
                job.CronExpression,
                job.Timezone || 'UTC'
            );
            if (intervalMs < threshold) {
                offenders.push({ job, intervalMs });
                this.highFrequencyWarnedJobIds.add(job.ID);
            }
        }

        if (offenders.length === 0) {
            return;
        }

        const bar = '═'.repeat(79);
        const lines: string[] = [
            '',
            bar,
            '⚠️   HIGH-FREQUENCY SCHEDULED JOB WARNING',
            bar,
            '',
            `  ${offenders.length === 1 ? 'A scheduled job is' : `${offenders.length} scheduled jobs are`} configured to run more often than every 5 minutes.`,
            '  Please reconsider — this is rarely the right tool for that frequency:',
            ''
        ];
        for (const { job, intervalMs } of offenders) {
            lines.push(`    • ${job.Name}`);
            lines.push(`        cron:     ${job.CronExpression}  (${job.Timezone || 'UTC'})`);
            lines.push(`        interval: ~${this.formatInterval(intervalMs)} between runs`);
        }
        lines.push('');
        lines.push('  Why this is a concern:');
        lines.push('    - Each run writes a run record, takes a DB lock, and pays polling overhead');
        lines.push('    - Short intervals create lock contention and large run-history tables');
        lines.push('    - Tight cron schedules usually point to a different mechanism being a');
        lines.push('      better fit than the Scheduled Jobs system');
        lines.push('');
        lines.push('  Better-fitting alternatives to consider:');
        lines.push('    - Event-driven: have the producer notify you (queue, webhook, entity event)');
        lines.push('    - Long-running worker: a single process that loops with backoff');
        lines.push('    - Coalesced batch: run every 5+ minutes and process all pending work in one pass');
        lines.push('');
        lines.push('  The job will still run as configured — this is a recommendation, not a block.');
        lines.push('');
        lines.push(bar);
        lines.push('');

        for (const line of lines) {
            console.warn(line);
        }
    }

    /**
     * Format a millisecond duration into a short, human-readable string
     * (e.g. "30 seconds", "2 minutes", "1 minute 30 seconds").
     * @private
     */
    private formatInterval(ms: number): string {
        if (ms < 1000) {
            return `${ms} ms`;
        }
        const totalSeconds = Math.round(ms / 1000);
        if (totalSeconds < 60) {
            return totalSeconds === 1 ? '1 second' : `${totalSeconds} seconds`;
        }
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        const minPart = minutes === 1 ? '1 minute' : `${minutes} minutes`;
        if (seconds === 0) {
            return minPart;
        }
        const secPart = seconds === 1 ? '1 second' : `${seconds} seconds`;
        return `${minPart} ${secPart}`;
    }

    /**
     * Execute all scheduled jobs that are currently due
     *
     * Evaluates each active job's cron expression against the current time.
     * Jobs that are due are executed via their plugin's Execute method.
     *
     * @param contextUser - User context for execution
     * @param evalTime - Optional time to evaluate against (defaults to now)
     * @returns Array of scheduled job run records
     */
    public async ExecuteScheduledJobs(
        contextUser: UserInfo,
        evalTime: Date = new Date()
    ): Promise<MJScheduledJobRunEntity[]> {
        return RLSSessionContext.Instance.RunWithUser(contextUser, () =>
            this.executeScheduledJobsInScope(contextUser, evalTime)
        );
    }

    private async executeScheduledJobsInScope(
        contextUser: UserInfo,
        evalTime: Date
    ): Promise<MJScheduledJobRunEntity[]> {
        await this.Config(false, contextUser);

        console.log(`📅 Polling: Checking ${this.ScheduledJobs.length} job(s) at ${evalTime.toISOString()}`);

        const runs: MJScheduledJobRunEntity[] = [];

        for (const job of this.ScheduledJobs) {
            console.log(`  - ${job.Name}: NextRunAt=${job.NextRunAt ? new Date(ToEpochMs(job.NextRunAt)).toISOString() : 'NULL'}, Status=${job.Status}`);

            if (this.isJobDue(job, evalTime)) {
                if (this.appliesMissedRunPolicy(job, evalTime)) {
                    console.log(`    ⏭ Missed run skipped per MissedRunPolicy`);
                    await this.skipMissedRuns(job, evalTime, contextUser);
                    continue;
                }
                console.log(`    ✓ Job is due, attempting to acquire lock...`);
                try {
                    const dueBefore = new Date(evalTime.getTime() + SchedulingEngine.DUE_TOLERANCE_MS);
                    const lockResult = await this.tryAcquireLock(job.ID, job.MaxRuntimeMinutes, dueBefore);
                    if (!lockResult.acquired) {
                        if (job.ConcurrencyMode === 'Queue') {
                            this.log(`Job ${job.Name} is locked, queueing (ConcurrencyMode=Queue)`);
                            const queuedRun = await this.createQueuedJobRun(job, contextUser);
                            runs.push(queuedRun);
                        } else if (job.ConcurrencyMode === 'Skip') {
                            console.log(`    ⊘ Job is locked, skipping (ConcurrencyMode=Skip)`);
                        } else {
                            // Concurrent mode: proceed without lock
                            console.log(`    ↪ Concurrent mode, proceeding without lock`);
                            const run = await this.executeJobWithLock(job, null, contextUser, true);
                            if (run) runs.push(run);
                        }
                    } else if (await this.recoverRunOfDeadHolder(job, lockResult.token!, contextUser)) {
                        console.log(`    ⊘ Last run died with its process; counted as failed, not re-run`);
                    } else {
                        const run = await this.executeJobWithLock(job, lockResult.token!, contextUser, true);
                        if (run) runs.push(run);
                    }
                } catch (error) {
                    this.logError(`Failed to execute job ${job.Name}`, error);
                }
            } else {
                console.log(`    ⊗ ${this.MissingDriverReason(job) ?? 'Job is not due yet'}`);
            }
        }

        // Recalculate polling interval after each poll cycle
        // This ensures we adapt to the narrowest active job schedule
        this.UpdatePollingInterval();

        return runs;
    }

    /**
     * Execute a specific scheduled job by ID
     *
     * @param jobId - ID of the job to execute
     * @param contextUser - User context for execution
     * @returns The scheduled job run record
     */
    public async ExecuteScheduledJob(
        jobId: string,
        contextUser: UserInfo
    ): Promise<MJScheduledJobRunEntity> {
        return RLSSessionContext.Instance.RunWithUser(contextUser, () =>
            this.executeScheduledJobInScope(jobId, contextUser)
        );
    }

    private async executeScheduledJobInScope(
        jobId: string,
        contextUser: UserInfo
    ): Promise<MJScheduledJobRunEntity> {
        await this.Config(false, contextUser);

        const job = this.ScheduledJobs.find(j => UUIDsEqual(j.ID, jobId));
        if (!job) {
            throw new Error(`Scheduled job ${jobId} not found or not active`);
        }
        const missingDriver = this.MissingDriverReason(job);
        if (missingDriver) {
            throw new Error(`Cannot run scheduled job "${job.Name}" here: ${missingDriver}`);
        }

        const lockResult = await this.tryAcquireLock(job.ID, job.MaxRuntimeMinutes, null);
        if (!lockResult.acquired) {
            throw new Error(`Could not acquire lock for job ${jobId} — held by another holder`);
        }
        // An operator asked for this run, so it runs even when the last holder died mid-run. Its
        // dead run is still closed and counted first; left Running, the next scheduled tick would
        // find it and skip a healthy occurrence in its place.
        if (job.ConcurrencyMode !== 'Concurrent') {
            await this.closeRunsOfDeadHolder(job, contextUser);
        }
        const run = await this.executeJobWithLock(job, lockResult.token!, contextUser, false);
        if (!run) {
            throw new Error(`Job execution returned null for ${jobId}`);
        }
        return run;
    }

    /**
     * Dispatch all currently-due scheduled jobs WITHOUT awaiting their completion.
     *
     * This is the polling-path entry point introduced in v5.39 as part of the
     * scheduler decoupling fix (GH #2736). The poll loop calls this and re-arms
     * its timer based on the synchronous-portion return; jobs run in the background.
     *
     * Two phases:
     *
     *   PHASE 1 — Stale-inflight sweep (decoupled from isJobDue AND from the cap):
     *     Walks inflightJobPromises looking for jobs whose DB lease has expired.
     *     Untracks each, frees its cap slot, and fire-and-forget marks any
     *     orphaned `Status='Running'` run records as abandoned. Runs first so
     *     it can free slots BEFORE the cap check throttles dispatch.
     *
     *   PHASE 2 — Cap-bounded dispatch loop:
     *     For each due job, atomically acquire its lock via spAcquireScheduledJobLock.
     *     Only jobs whose lock was acquired count against MaxConcurrentJobs.
     *     Lock-failed jobs are reported via `lockedOut` counter.
     *     If at-cap, remaining due jobs counted via `skippedAtCapacity` and
     *     picked up by subsequent polls as slots free (no in-memory queueing).
     *
     * Double-dispatch is prevented at two levels. Across processes, the atomic
     * lock sproc's WHERE clause filters held-and-not-stale locks, so a second
     * attempt against the same job ID returns Acquired=0. Within this process, a
     * job whose promise is still in `inflightJobPromises` is skipped before any
     * of that: its entry can read as due mid-run (see the loop), and contending
     * for its own lock is not harmless.
     *
     * In-flight dispatched promises are tracked in `inflightJobPromises` so
     * `StopPolling({ waitForInflight: true })` can perform graceful shutdown.
     *
     * @returns Counters for observability.
     */
    public async DispatchScheduledJobs(
        contextUser: UserInfo,
        evalTime: Date = new Date()
    ): Promise<{ swept: number; dispatched: number; lockedOut: number; skippedAtCapacity: number }> {
        if (!this.acceptingDispatches) {
            return { swept: 0, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 };
        }

        const dispatchPromise = this.dispatchScheduledJobsCore(contextUser, evalTime);
        this.activeDispatchPromises.add(dispatchPromise);
        try {
            return await dispatchPromise;
        } finally {
            this.activeDispatchPromises.delete(dispatchPromise);
        }
    }

    private async dispatchScheduledJobsCore(
        contextUser: UserInfo,
        evalTime: Date
    ): Promise<{ swept: number; dispatched: number; lockedOut: number; skippedAtCapacity: number }> {
        // PHASE 1: stale-inflight sweep. Decoupled from isJobDue and cap.
        const swept = await this.sweepStaleInflightJobs(contextUser);
        if (!this.acceptingDispatches) {
            return { swept, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 };
        }

        // PHASE 2: cap-bounded dispatch.
        let dispatched = 0;
        let lockedOut = 0;
        let skippedAtCapacity = 0;

        for (const job of this.ScheduledJobs) {
            if (!this.acceptingDispatches) break;
            if (!this.isJobDue(job, evalTime)) continue;

            // A job this process is still running is not dispatched again by it, whatever its entry
            // says. The entry reads as due mid-run: the object captured at dispatch keeps its pre-run
            // NextRunAt until the run finishes, and a mid-run reload (any ScheduledJob save fires
            // OnJobChanged → Config(true)) brings the pre-run NextRunAt back from the database. Left to
            // the lock sproc, every tick would contend for the job's own lock (a lockedOut count), write
            // a Queue-mode job a Cancelled "queued" run behind itself, and, once a Skip-policy run
            // outlasts its next occurrence, advance its row as missed. A hung run is still reclaimed:
            // the sweep above untracks it first.
            if (this.inflightJobPromises.has(job.ID)) continue;

            // A RunAll job the sweep just reclaimed can still be due (its backlog), but its swept run
            // is counted already and still being closed; wait for that rather than count it again.
            if (this.sweptRunsClosing.Has(job.ID)) continue;

            // A job whose fire time passed while nothing was running asks a question the schedule
            // alone cannot answer — should the missed occurrences happen now? Its policy decides,
            // and 'Skip' answers by advancing past them without running.
            if (this.appliesMissedRunPolicy(job, evalTime)) {
                await this.skipMissedRuns(job, evalTime, contextUser);
                continue;
            }

            if (this.inflightJobPromises.size >= this.MaxConcurrentJobs) {
                skippedAtCapacity++;
                continue;
            }

            const dueBefore = new Date(evalTime.getTime() + SchedulingEngine.DUE_TOLERANCE_MS);
            const lockResult = await this.tryAcquireLock(job.ID, job.MaxRuntimeMinutes, dueBefore);
            if (!this.acceptingDispatches) {
                await this.releaseUndispatchedLock(job, lockResult.token);
                break;
            }
            if (!lockResult.acquired) {
                if (job.ConcurrencyMode === 'Queue') {
                    await this.createQueuedJobRun(job, contextUser);
                }
                lockedOut++;
                continue;
            }
            if (await this.recoverRunOfDeadHolder(job, lockResult.token!, contextUser)) {
                continue;
            }
            if (!this.acceptingDispatches) {
                await this.releaseUndispatchedLock(job, lockResult.token);
                break;
            }

            // Set the Map entry synchronously, before attaching catch/finally, so the
            // cleanup below always finds the entry it has to delete.
            const execution: DispatchedExecution = { OutcomeRecorded: false };
            const promise = this.executeJobWithLock(job, lockResult.token!, contextUser, true, execution);
            this.inflightJobPromises.set(job.ID, promise);
            this.dispatchedExecutions.set(promise, execution);

            promise
                .catch(error => {
                    this.logError(
                        `Unexpected throw escaping executeJobWithLock for job ${job.Name} ` +
                        `(indicates a bug in the engine itself, not a plugin)`,
                        error
                    );
                    return null;
                })
                .finally(() => {
                    // Identity check: only delete if the entry still refers to
                    // OUR promise. If a sweep + re-dispatch already replaced it,
                    // leave the new entry alone.
                    if (this.inflightJobPromises.get(job.ID) === promise) {
                        this.inflightJobPromises.delete(job.ID);
                    }
                });

            dispatched++;
        }

        this.UpdatePollingInterval();
        // Before retirement: a job whose window closed without its driver ever arriving must leave a
        // failed run behind, not just turn Expired.
        await this.recordMissingDrivers(contextUser, evalTime);
        // PHASE 3: retire jobs whose window has closed. Deliberately AFTER dispatch rather than
        // before it: `isJobDue` already refuses a job past its EndAt, so retirement changes nothing
        // about what runs this tick — it is bookkeeping. Putting it in front of the loop added an
        // await that let the sweep's fire-and-forget orphan cleanup interleave differently, which is
        // a real hazard for anything that shares ordering with dispatch, not just for tests.
        if (this.acceptingDispatches) {
            await this.expireFinishedJobs(contextUser, evalTime);
        }

        return { swept, dispatched, lockedOut, skippedAtCapacity };
    }

    /** Release a lock taken for a job that shutdown kept from starting. No token means no lock. Never throws. */
    private async releaseUndispatchedLock(job: MJScheduledJobEntity, token: string | undefined): Promise<void> {
        if (!token) {
            return;
        }
        try {
            await this.releaseLockIfTokenMatches(job.ID, token);
        } catch (error) {
            this.logError(`Could not release lock for "${job.Name}" after shutdown stopped dispatch`, error);
        }
    }

    /**
     * Determine if a job is currently due for execution
     *
     * @param job - The scheduled job
     * @param evalTime - Time to evaluate against
     * @returns True if the job should execute now
     * @private
     */
    private isJobDue(job: MJScheduledJobEntity, evalTime: Date): boolean {
        // Defense in depth: dispatch must not rely on ScheduledJobs staying pre-filtered to
        // Active — a cross-server cache event or an includeAllJobs Config can leave non-Active
        // rows in the array, and lock acquisition does not check Status either.
        if (job.Status !== 'Active') {
            return false;
        }

        // Every date here goes through ToEpochMs rather than being used as a Date directly.
        // These fields are declared Date but can hold an ISO string at runtime, and the two
        // failure modes differ in how loudly they break: `.getTime()` throws, while a relational
        // compare against a string silently coerces to NaN — making EVERY comparison false, so
        // the activation window stops being enforced and a job can fire outside it.
        const evalMs = evalTime.getTime();

        // Check date range
        if (job.StartAt && evalMs < ToEpochMs(job.StartAt)) {
            return false;
        }
        if (job.EndAt && evalMs > ToEpochMs(job.EndAt)) {
            return false;
        }

        // Check if NextRunAt is set and has passed
        if (!job.NextRunAt) {
            return false;
        }

        // Job is due if NextRunAt is in the past or very close to now (within 1 second tolerance)
        if (ToEpochMs(job.NextRunAt) > evalMs + SchedulingEngine.DUE_TOLERANCE_MS) {
            return false;
        }

        // A work-gated job (#6217) is due only when its driver also has work due: an idle one sends
        // nothing at all (no lock, no run row, no statistics write).
        const workDue = this.workDueAt(job, evalTime);
        if (workDue === null) {
            return false;
        }
        return workDue === undefined || ToEpochMs(workDue) <= evalMs + SchedulingEngine.DUE_TOLERANCE_MS;
    }

    /**
     * Whether the missed-run policy applies to a job. A work-gated job (#6217) does not take it:
     * its NextRunAt passes long before it next has work, by design, so every run would look missed.
     */
    private appliesMissedRunPolicy(job: MJScheduledJobEntity, evalTime: Date): boolean {
        return this.workDueAt(job, evalTime) === undefined && this.shouldSkipMissedRun(job, evalTime);
    }

    /**
     * Execute a single scheduled job
     *
     * Execute a single scheduled job WITH a pre-acquired lock token.
     *
     * Caller (DispatchScheduledJobs / ExecuteScheduledJob / ExecuteScheduledJobs)
     * is responsible for acquiring the lock atomically via tryAcquireLock and
     * passing the resulting token. This method owns the lock's lifecycle from
     * this point forward: every exit path (success, failure, exception)
     * releases the lock via releaseLockIfTokenMatches.
     *
     * If lockToken is null, the job is running in `ConcurrencyMode='Concurrent'`
     * (no lock acquired) — finally simply skips the release.
     *
     * @param job - The job entity. READ-ONLY from this method's perspective —
     *              do not mutate or call Save on it. The shared entity in
     *              this.ScheduledJobs must not be touched here.
     * @param lockToken - The token returned by tryAcquireLock, or null for
     *                    Concurrent mode where no lock was acquired.
     * @param contextUser - User context for execution.
     * @param isScheduledRun - True for scheduled dispatches (`DispatchScheduledJobs`,
     *                         `ExecuteScheduledJobs`); false for manual on-demand runs
     *                         (`ExecuteScheduledJob`).
     * @param execution - Present when DispatchScheduledJobs started this run; shared
     *                    with the lease sweep so the run's outcome is recorded once.
     * @returns The created run record (Completed or Failed), or null if a
     *          synchronous setup error prevented run creation.
     * @private
     */
    private async executeJobWithLock(
        job: MJScheduledJobEntity,
        lockToken: string | null,
        contextUser: UserInfo,
        isScheduledRun: boolean,
        execution?: DispatchedExecution
    ): Promise<MJScheduledJobRunEntity | null> {
        let run: MJScheduledJobRunEntity | null = null;

        try {
            run = await this.createJobRun(job, contextUser);

            // Record owner resolution failures in the run history before releasing the lease.
            if (!IsValidUUID(job.OwnerUserID)) {
                throw new Error('A valid scheduled job owner is required.');
            }
            const owner = await BaseScheduledJob.ResolveScheduleOwnerUser(job, contextUser);
            const plugin = this.createDriver(job);

            // Console log job start
            console.log(`  ▶️  Starting: ${job.Name}`);

            // Build the opt-in, self-throttling heartbeat closure (GH #2749).
            // Captures lockToken and a per-execution lastHeartbeatMs. A plugin
            // that makes forward progress calls context.heartbeat() to push its
            // lease forward; a hung plugin stops beating and the existing sweep
            // reclaims its slot. See plans/scheduled-job-engine-heartbeat-lease.md.
            const heartbeat = this.createHeartbeat(job.ID, lockToken);

            // Build execution context
            const context: ScheduledJobExecutionContext = {
                Schedule: job,
                Run: run,
                ContextUser: owner,
                Provider: this.Base.ProviderToUse,
                heartbeat
            };

            // Execute the job via plugin
            const result = await RLSSessionContext.Instance.RunWithUser(owner, () => plugin.Execute(context));

            // Update run record with result
            run.CompletedAt = new Date();
            run.Status = result.Success ? 'Completed' : 'Failed';
            run.Success = result.Success;
            run.ErrorMessage = result.ErrorMessage || null;
            run.Details = result.Details ? JSON.stringify(result.Details) : null;
            const runSaved = await run.Save();
            if (!runSaved) {
                this.logError(
                    `Failed to save run record for job ${job.Name} (run ${run.ID}): ` +
                    `${run.LatestResult?.CompleteMessage ?? 'unknown'}`,
                    null
                );
                // Continue — stats update + release are still important even if
                // the run record save failed (best-effort persistence).
            }

            // Update job statistics and re-arm the poll timer for the advanced NextRunAt
            await this.recordRunOutcome(job, result.Success, run.ID, execution, isScheduledRun);
            if (result.Success && plugin.RefreshWorkGateAfterRun) {
                try {
                    const gate = this.gateDrivers.get(this.driverClassOf(job));
                    await gate?.RefreshWorkGateAfterRun?.(job, contextUser, this.Base.ProviderToUse);
                } catch (error) {
                    this.logError(`Refreshing the work gate after job ${job.Name} failed`, error);
                }
            }
            this.UpdatePollingInterval();
            this.rearmPollingTimer();

            // Send notifications if configured
            await this.sendNotificationsIfNeeded(job, context.Run, contextUser, result, () =>
                RLSSessionContext.Instance.RunWithUser(owner, () => plugin.FormatNotification(context, result))
            );

            // Console log job completion
            const duration = run.CompletedAt.getTime() - run.StartedAt.getTime();
            const status = result.Success ? '✅' : '❌';
            console.log(`  ${status} Completed: ${job.Name} (${duration}ms)`);

            return run;

        } catch (error) {
            if (run) {
                run.CompletedAt = new Date();
                run.Status = 'Failed';
                run.Success = false;
                run.ErrorMessage = error instanceof Error ? error.message : 'Unknown error';
                const runSaved = await run.Save();
                if (!runSaved) {
                    this.logError(
                        `Failed to save failed-run record for job ${job.Name} (run ${run.ID}): ` +
                        `${run.LatestResult?.CompleteMessage ?? 'unknown'}`,
                        null
                    );
                    // Continue — stats update + release still need to happen.
                }
                await this.recordRunOutcome(job, false, run.ID, execution, isScheduledRun);
                this.UpdatePollingInterval();
                this.rearmPollingTimer();
            }
            this.logError(`Job failed: ${job.Name}`, error);
            return run;

        } finally {
            // Token-checked release — safe under lease-expiry races.
            // Sproc no-ops if our token no longer matches (another holder reclaimed).
            // Skip entirely for Concurrent mode (no lock to release).
            if (lockToken) {
                await this.releaseLockIfTokenMatches(job.ID, lockToken);
            }
        }
    }

    /**
     * Create a new ScheduledJobRun record
     * @private
     */
    private async createJobRun(
        job: MJScheduledJobEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJScheduledJobRunEntity> {
        const md = provider ?? this.Base.ProviderToUse;
        const run = await md.GetEntityObject<MJScheduledJobRunEntity>(
            'MJ: Scheduled Job Runs',
            contextUser
        );

        run.ScheduledJobID = job.ID;
        run.ExecutedByUserID = contextUser.ID;
        run.Status = 'Running';
        run.StartedAt = new Date();

        await run.Save();
        return run;
    }

    /**
     * Record a run's outcome in the job statistics, once per execution.
     *
     * A run started by DispatchScheduledJobs carries a {@link DispatchedExecution} that the lease
     * sweep also sees. If the sweep presumed the run hung, it has already counted it as failed and
     * moved the job to its next occurrence; the execution settling afterwards must not count again
     * or move NextRunAt again (for a 'RunAll' job that would step past an occurrence). The same flag
     * stops the failure path re-counting a run whose success was recorded before a later step threw.
     * Runs started any other way (ExecuteScheduledJob(s)) pass no record and always count.
     * @private
     */
    private async recordRunOutcome(
        job: MJScheduledJobEntity,
        success: boolean,
        runId: string,
        execution?: DispatchedExecution,
        isScheduledRun: boolean = true
    ): Promise<void> {
        if (execution) {
            if (execution.OutcomeRecorded) {
                this.log(`Outcome of run ${runId} for "${job.Name}" is already recorded; not counting it again.`);
                return;
            }
            execution.OutcomeRecorded = true;
        }
        await this.updateJobStatistics(job, success, runId, isScheduledRun);
    }

    /**
     * Update job statistics after execution: in memory on `job` and on the live
     * `ScheduledJobs` entry for the same ID, and in the database via the stats sproc.
     * @private
     */
    private async updateJobStatistics(
        job: MJScheduledJobEntity,
        success: boolean,
        _runId: string,
        isScheduledRun: boolean = true
    ): Promise<void> {
        const now = new Date();
        const nextRun = await this.computeNextRunAfterRun(job, now, isScheduledRun);

        // Persist first, then mirror in memory: if the sproc throws, memory must still match the
        // row. An entry advanced in memory only would hide a still-due job from this process —
        // crash recovery (closeRunsOfDeadHolder) relies on the next tick finding it due again.
        //
        // Persist via the targeted sproc — touches ONLY the 5 stats columns.
        // We deliberately do NOT call job.Save() here: a full-entity Save would
        // overwrite the DB's lock columns with the entity's stale in-memory
        // values (the entity was loaded BEFORE the atomic lock sproc set
        // LockToken), blowing away the live lock. That manifested as a
        // false-positive token mismatch on every successful job completion.
        // See plans/scheduled-job-engine-decoupling.md and the migration
        // V202606022027__v5.39.x__Scheduling_Engine_Atomic_Stats_Update.sql.
        // MJ pattern: positional placeholders; see tryAcquireLock for rationale.
        // Dialect-aware call (EXEC on SQL Server, SELECT * FROM fn() on PostgreSQL)
        // — see buildLockSprocCall.
        const provider = this.Base.ProviderToUse as DatabaseProviderBase;
        await provider.ExecuteSQL(
            this.buildLockSprocCall(provider, 'spUpdateScheduledJobStatistics',
                ['JobID', 'Success', 'LastRunAt', 'NextRunAt']),
            [job.ID, success ? 1 : 0, now, nextRun],
            { isMutation: true, description: 'spUpdateScheduledJobStatistics' },
            this.Base.ContextUser
        );

        // Update in-memory entity so callers reading job.RunCount/job.NextRunAt
        // immediately after see the new values without a Load round-trip.
        this.applyRunStatistics(job, success, now, nextRun);

        // Look up the live entry again after the DB write: a concurrent reload may have replaced
        // ScheduledJobs while the sproc was in flight, leaving the pre-write reference orphaned.
        const postWriteLiveEntry = this.findLiveJob(job.ID);
        if (postWriteLiveEntry && postWriteLiveEntry !== job) {
            this.applyRunStatistics(postWriteLiveEntry, success, now, nextRun);
        }
        if (this._crossProcessReloadInFlight) {
            // That reload may have read the row before the write above, so read it once more.
            this._crossProcessReloadPending = true;
        }

        // Direct SQL bypasses BaseEntity.Save(), so it skips the save event that
        // would normally drive LocalCacheManager invalidation. Without this call,
        // any cached RunView for 'MJ: Scheduled Jobs' (e.g., the Scheduling
        // Dashboard's filtered views) would keep showing stale RunCount /
        // SuccessCount / NextRunAt until the cache TTL expired.
        //
        // We use full invalidation rather than in-place upsert (UpsertSingleEntity)
        // because the dashboard reads through filtered/sorted views — MJ can't
        // safely patch those in JS (it would need to evaluate the SQL filter to
        // know whether the updated row still belongs in each cached result).
        //
        // See guides/CACHING_AND_PUBSUB_GUIDE.md and CLAUDE.md §"Server-Side
        // Caching" — `BypassCache: true` is the documented opposite escape hatch
        // for readers; this is the producer-side counterpart.
        //
        // Best-effort (see invalidateScheduledJobsCache): the stats UPDATE has already
        // persisted, so the worst case is one cached dashboard view stays stale until its TTL.
        await this.invalidateScheduledJobsCache('stats update');
    }

    private findLiveJob(jobId: string): MJScheduledJobEntity | undefined {
        return this.ScheduledJobs.find(j => UUIDsEqual(j.ID, jobId));
    }

    /**
     * The NextRunAt to store when a run of `job` ends.
     *
     * When the cron or time zone was edited during the run, a future NextRunAt saved with that edit
     * is kept; otherwise the next occurrence of the new schedule is used. An edited schedule that
     * is not valid falls back to the one the run started with.
     * @private
     */
    private async computeNextRunAfterRun(job: MJScheduledJobEntity, now: Date, isScheduledRun: boolean): Promise<Date> {
        const current = await this.loadCurrentSchedule(job);
        if (current && (current.CronExpression !== job.CronExpression || current.Timezone !== job.Timezone)) {
            const savedNextRunMs = current.NextRunAt ? ToEpochMs(current.NextRunAt) : 0;
            const savedWithEdit = !job.NextRunAt || savedNextRunMs !== ToEpochMs(job.NextRunAt);
            if (savedWithEdit && savedNextRunMs > now.getTime()) {
                return new Date(savedNextRunMs);
            }
            try {
                return CronExpressionHelper.GetNextRunTime(current.CronExpression, current.Timezone, now);
            } catch (error) {
                this.logError(`Job "${job.Name}" was given an invalid schedule during its run; using its earlier one`, error);
            }
        }

        // Where the NEXT occurrence is measured from depends on the job's missed-run policy.
        // 'RunAll' measures from the occurrence just consumed, so a backlog is walked one step per
        // tick; scheduled runs for other policies advance from max(now, job.NextRunAt) so early
        // dispatch within DUE_TOLERANCE_MS advances past the slot just consumed; manual runs
        // (ExecuteScheduledJob) measure from now.
        const missedRunPolicy = current?.MissedRunPolicy ?? job.MissedRunPolicy;
        const advanceFrom = missedRunPolicy === 'RunAll' && job.NextRunAt
            ? job.NextRunAt
            : isScheduledRun && job.NextRunAt
                ? new Date(Math.max(now.getTime(), ToEpochMs(job.NextRunAt)))
                : undefined;
        return CronExpressionHelper.GetNextRunTime(job.CronExpression, job.Timezone, advanceFrom);
    }

    /**
     * The job's schedule as it is now: from the live entry, or from the database when the job is no
     * longer in the Active-only list (paused or disabled during its run). Undefined when the job was
     * deleted or could not be read.
     * @private
     */
    private async loadCurrentSchedule(job: MJScheduledJobEntity): Promise<JobSchedule | undefined> {
        const liveEntry = this.findLiveJob(job.ID);
        if (liveEntry) {
            return liveEntry;
        }
        const rv = new RunView(this.Base.RunViewProviderToUse);
        const result = await rv.RunView<JobSchedule>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter: `ID='${job.ID}'`,
            Fields: ['CronExpression', 'Timezone', 'NextRunAt', 'MissedRunPolicy'],
            ResultType: 'simple',
            BypassCache: true,
        }, this.Base.ContextUser);
        if (!result.Success) {
            this.logError(`Could not read the current schedule of job "${job.Name}"`, result.ErrorMessage);
            return undefined;
        }
        return result.Results[0];
    }

    /**
     * Apply one run to a job entity in memory, the same change spUpdateScheduledJobStatistics
     * makes to its row.
     * @private
     */
    private applyRunStatistics(entry: MJScheduledJobEntity, success: boolean, ranAt: Date, nextRun: Date): void {
        entry.RunCount++;
        if (success) {
            entry.SuccessCount++;
        } else {
            entry.FailureCount++;
        }
        entry.LastRunAt = ranAt;
        entry.NextRunAt = nextRun;
    }

    /**
     * Apply the job's missed-run policy, advancing past the missed occurrences when it says Skip.
     *
     * Only reached for a job that is already due, so the "merely due" case costs one cron
     * computation and always runs. Whether anything was actually *missed* is decided
     * cron-relatively — a later occurrence has also come due — rather than against a grace window,
     * which would misjudge a per-minute job after a short pause and a monthly job that is a week
     * late in opposite directions.
     *
     * **Synchronous on purpose.** It runs inside the dispatch loop, immediately before lock
     * acquisition; making it async would insert a microtask exactly where ordering against the
     * sweep's fire-and-forget cleanup matters. The decision needs no I/O — only the skip branch
     * writes, and that is awaited separately once the answer is known.
     *
     * @returns true when the job should NOT run this tick.
     */
    private shouldSkipMissedRun(job: MJScheduledJobEntity, evalTime: Date): boolean {
        if (!job.NextRunAt) {
            return false;
        }

        // Fails OPEN throughout: this check can only ever *withhold* a run the schedule already
        // said was due, so anything it cannot evaluate must let the job through. An unparseable
        // cron is a configuration problem the execution path reports far better than a silent skip,
        // and a helper that returns something other than a date is a bug that must not become a job
        // that quietly stops running.
        let followingOccurrence: Date | undefined;
        try {
            followingOccurrence = CronExpressionHelper.GetNextRunTime(job.CronExpression, job.Timezone, job.NextRunAt);
        } catch (error) {
            this.logError(`Could not evaluate the missed-run policy for "${job.Name}"; running it`, error);
            return false;
        }
        if (!(followingOccurrence instanceof Date) || Number.isNaN(followingOccurrence.getTime())) {
            return false;
        }

        return DecideMissedRun(job.MissedRunPolicy, job.NextRunAt, followingOccurrence, evalTime).Action === 'SkipAndAdvance';
    }

    /**
     * Skip the occurrences a job missed, so it rejoins its schedule instead of being re-evaluated
     * as missed on every subsequent poll. Never throws.
     */
    private async skipMissedRuns(job: MJScheduledJobEntity, evalTime: Date, contextUser: UserInfo): Promise<void> {
        if (job.ConcurrencyMode === 'Concurrent') {
            await this.advancePastMissedRuns(job, evalTime);
            return;
        }

        let lock: { acquired: boolean; token?: string };
        try {
            lock = await this.tryAcquireLock(job.ID, job.MaxRuntimeMinutes);
        } catch (error) {
            this.logError(`Could not acquire lock for "${job.Name}" before skipping its missed runs`, error);
            return;
        }

        if (!lock.acquired) {
            // A live holder owns this job and will advance NextRunAt when it finishes.
            return;
        }

        let lockReleased = false;
        try {
            if (await this.recoverRunOfDeadHolder(job, lock.token!, contextUser)) {
                lockReleased = true;
                return; // NextRunAt moved past the missed occurrences with the failure count.
            }
            await this.advancePastMissedRuns(job, evalTime);
        } catch (error) {
            this.logError(`Could not skip missed runs for "${job.Name}"`, error);
        } finally {
            if (!lockReleased) {
                try {
                    await this.releaseLockIfTokenMatches(job.ID, lock.token!);
                } catch (error) {
                    this.logError(`Could not release lock for "${job.Name}" after skipping missed runs`, error);
                }
            }
        }
    }

    /**
     * Move a skipped job's NextRunAt past the occurrences it missed via spSetScheduledJobNextRunAt
     * so lock columns are never overwritten. Best-effort: failures are logged and never propagated.
     */
    private async advancePastMissedRuns(job: MJScheduledJobEntity, evalTime: Date): Promise<void> {
        try {
            const resumeAt = CronExpressionHelper.GetNextRunTime(job.CronExpression, job.Timezone, evalTime);
            await this.setScheduledJobNextRunAt(job, resumeAt, 'missed run skip');
            this.log(`Job "${job.Name}" skipped its missed run(s) per MissedRunPolicy=Skip; next run ${resumeAt.toISOString()}.`);
        } catch (error) {
            this.logError(`Advancing "${job.Name}" past its missed runs threw (non-fatal)`, error);
        }
    }

    /**
     * Move jobs past their `EndAt` to `Status='Expired'`.
     *
     * **`Expired` has always been a declared status that nothing ever set.** `isJobDue` already
     * refuses a job whose `EndAt` has passed, so such a job stops running on its own — but it stays
     * `Active` forever, permanently inert, and keeps counting toward `UpdatePollingInterval`. A
     * one-shot expressed as "cron at T plus `EndAt` just after T" therefore left the whole scheduler
     * polling at that job's cadence for a job that will never run again.
     *
     * That makes this the one-shot story rather than a new schedule shape: "run once at T" is
     * already expressible with the columns that exist, and what was missing was the retirement.
     *
     * Deliberately narrow. It only transitions `Active`/`Pending` — a `Paused` or `Disabled` job was
     * put there by a person, and quietly rewriting their decision to `Expired` would lose it. And it
     * only fires on `EndAt`, never on "the cron has no future occurrence": a cron always has one, so
     * inferring exhaustion would be guessing.
     *
     * Best-effort: a failed transition is logged and retried on the next poll, never propagated —
     * retiring a finished job must not be able to stop live ones from dispatching.
     */
    private async expireFinishedJobs(contextUser: UserInfo, evalTime: Date): Promise<void> {
        for (const job of this.ScheduledJobs) {
            if (!job.EndAt || evalTime <= job.EndAt) {
                continue;
            }
            if (job.Status !== 'Active' && job.Status !== 'Pending') {
                continue;
            }

            try {
                job.Status = 'Expired';
                if (await job.Save()) {
                    this.log(`Job "${job.Name}" passed its EndAt (${new Date(ToEpochMs(job.EndAt)).toISOString()}) — marked Expired.`);
                } else {
                    this.logError(`Could not mark job "${job.Name}" Expired: ${job.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            } catch (error) {
                this.logError(`Expiring job "${job.Name}" threw (non-fatal)`, error);
            }
        }

        // The active set may have shrunk, and the polling cadence is derived from it — an expired
        // job must stop driving how often every other job is checked.
        this.UpdatePollingInterval();
    }

    /**
     * Send notifications if configured.
     *
     * Runs at the tail of job completion, after the run record is written — so a delivery problem
     * is contained here rather than faulting the bookkeeping of a job that actually succeeded.
     * `NotificationManager` already swallows its own errors; the guard covers `formatContent`, which
     * calls into plugin code that does not carry that contract.
     *
     * @private
     */
    private async sendNotificationsIfNeeded(
        job: MJScheduledJobEntity,
        run: MJScheduledJobRunEntity,
        contextUser: UserInfo,
        result: ScheduledJobResult,
        formatContent: () => NotificationContent
    ): Promise<void> {
        const shouldNotify = (result.Success && job.NotifyOnSuccess) ||
            (!result.Success && job.NotifyOnFailure);

        const recipientUserId = job.NotifyUserID || job.OwnerUserID;
        const channels: NotificationChannel[] = [];
        if (shouldNotify) {
            if (job.NotifyViaEmail) channels.push('Email');
            if (job.NotifyViaInApp) channels.push('InApp');
        }

        // Even when personal notification toggles are off, invoke NotificationManager on failure
        // (or whenever NotifyOnSuccess/NotifyOnFailure is set) so matching ScopedNotificationTargets fire.
        if (!shouldNotify && result.Success) {
            return;
        }

        try {
            const content = formatContent();

            await NotificationManager.SendScheduledJobNotification({
                RecipientUserID: shouldNotify ? recipientUserId : undefined,
                Content: content,
                Channels: channels,
                ContextUser: contextUser,
                ScheduledJobID: job.ID,
                ScheduledJobRunID: run.ID,
                RunStatus: result.Success ? 'Completed' : 'Failed',
                // The provider this job ran under, not the process default — a server hosting more
                // than one connection must notify through the same one it read the job from.
                Provider: this.Base.ProviderToUse,
            });
        } catch (error) {
            this.logError(`Notification for job "${job.Name}" failed (non-fatal)`, error);
        }
    }

    /**
     * Build a dialect-appropriate call to one of the scheduling lock sprocs,
     * preserving the MJ positional-parameter-array convention.
     *
     * SQL Server: `EXEC [schema].[name] @JobID=@p0, @Token=@p1, …` — the sproc's
     *   own parameters are bound by name to the positional `@pN` placeholders the
     *   provider substitutes by index.
     * PostgreSQL: `SELECT * FROM schema."name"($1, $2, …)` — the lock sprocs are
     *   ported to plpgsql functions (see the v5.40.x scheduling-engine PG
     *   migration) and `pg` binds `$N` placeholders positionally.
     *
     * In BOTH cases the SAME positional value array is handed to ExecuteSQL;
     * only the call wrapper and placeholder syntax differ. The EXEC-vs-SELECT
     * wrapper lives in `provider.Dialect.ProcedureCallSyntax`, so it is never
     * duplicated here — this helper only supplies the per-dialect placeholders.
     *
     * @param sprocParamNames the sproc's parameter names IN DECLARED ORDER; their
     *   positions must line up with the value array passed to ExecuteSQL.
     * @private
     */
    private buildLockSprocCall(
        provider: DatabaseProviderBase,
        sprocName: string,
        sprocParamNames: string[]
    ): string {
        const placeholders = provider.PlatformKey === 'postgresql'
            ? sprocParamNames.map((_name, i) => `$${i + 1}`)
            : sprocParamNames.map((name, i) => `@${name}=@p${i}`);
        return provider.Dialect.ProcedureCallSyntax(provider.MJCoreSchemaName, sprocName, placeholders);
    }

    /**
     * Atomically acquire a lock on a job via spAcquireScheduledJobLock.
     * The sproc's WHERE clause handles free/stale lock checks and the optional
     * due-time compare-and-swap guard in a single atomic statement.
     *
     * Operates only on lock columns; never mutates the shared entity in
     * this.ScheduledJobs. Caller passes jobId (string), not the entity object.
     *
     * @param maxRuntimeMinutes - Optional per-job lease override (GH #2749). When
     *        set and positive, the initial lease is max(default, override) — so
     *        it only ever EXTENDS the acquire-time lease, never shrinks it.
     * @param dueBefore - Optional upper bound on DB NextRunAt; scheduled dispatches pass
     *        evalTime + DUE_TOLERANCE_MS, while manual runs and lock cleanup pass null.
     * @returns { acquired: true, token } on success; { acquired: false } otherwise.
     * @private
     */
    private async tryAcquireLock(
        jobId: string,
        maxRuntimeMinutes?: number | null,
        dueBefore: Date | null = null
    ): Promise<{ acquired: boolean; token?: string }> {
        // uuidv4 (cryptographic) — Math.random()-based GUIDs would risk collision
        // between concurrent engine instances and break the lost-mutex protection
        // that releaseLockIfTokenMatches relies on (token identity = execution identity).
        const token = uuidv4();
        const instance = this.getInstanceIdentifier();
        // MaxRuntimeMinutes only EXTENDS the default lease, never shrinks it —
        // a per-job override below the default would just weaken protection.
        const overrideMs = maxRuntimeMinutes != null && maxRuntimeMinutes > 0
            ? maxRuntimeMinutes * 60_000
            : 0;
        const leaseMs = Math.max(this._leaseTimeoutMs, overrideMs);
        const expectedCompletion = new Date(Date.now() + leaseMs);

        const provider = this.Base.ProviderToUse as DatabaseProviderBase;
        // MJ pattern: positional parameter array. The placeholder + call-wrapper
        // syntax differs per platform — SQL Server binds the sproc's params by
        // name to positional @p0/@p1 placeholders (request.input('p0', val)) via
        // `EXEC`; PostgreSQL binds $1/$2 positionally via `SELECT * FROM fn(...)`.
        // buildLockSprocCall picks the right form; the SAME value array below
        // serves both. See packages/SchemaEngine/src/RuntimeSchemaManager.ts for
        // the canonical SQL Server example.
        const rows = await provider.ExecuteSQL<{ Acquired: number }>(
            this.buildLockSprocCall(provider, 'spAcquireScheduledJobLock',
                ['JobID', 'Token', 'Instance', 'ExpectedCompletionAt', 'DueBefore']),
            [jobId, token, instance, expectedCompletion, dueBefore],
            { isMutation: true, description: 'spAcquireScheduledJobLock' },
            this.Base.ContextUser
        );

        const acquired = rows?.[0]?.Acquired === 1;
        return acquired ? { acquired: true, token } : { acquired: false };
    }

    /**
     * Atomically release a lock IF AND ONLY IF the current DB token matches
     * expectedToken. Prevents the lost-mutex hazard under lease-expiry races:
     * if a stale holder's execution eventually settles after the lease was
     * reclaimed by a fresh holder, this no-ops (token mismatch).
     *
     * Idempotent — safe to call on an already-released lock (returns false).
     *
     * @returns true if released, false if token mismatch / already released
     * @private
     */
    private async releaseLockIfTokenMatches(jobId: string, expectedToken: string): Promise<boolean> {
        const provider = this.Base.ProviderToUse as DatabaseProviderBase;
        // MJ pattern: positional placeholders; see tryAcquireLock for rationale.
        // Dialect-aware call — see buildLockSprocCall.
        const rows = await provider.ExecuteSQL<{ Released: number }>(
            this.buildLockSprocCall(provider, 'spReleaseScheduledJobLockIfTokenMatches',
                ['JobID', 'ExpectedToken']),
            [jobId, expectedToken],
            { isMutation: true, description: 'spReleaseScheduledJobLockIfTokenMatches' },
            this.Base.ContextUser
        );

        const released = rows?.[0]?.Released === 1;
        if (!released) {
            this.log(
                `Lock for job ${jobId.substring(0, 8)} was not released ` +
                `(token mismatch — reclaimed by another holder, or already released)`
            );
        }
        return released;
    }

    /**
     * Atomically extend (renew) a lock's lease via spExtendScheduledJobLease,
     * IF AND ONLY IF the current DB token still matches expectedToken. This is
     * the heartbeat primitive (GH #2749): a healthy job pushes its
     * ExpectedCompletionAt forward so the sweep doesn't reclaim its slot.
     *
     * Token-checked like releaseLockIfTokenMatches — a stale holder whose lease
     * was already reclaimed by a fresh holder must NOT be able to renew the
     * fresh holder's lock (lost-mutex protection).
     *
     * @returns true if the lease was extended, false on token mismatch /
     *          already released.
     * @private
     */
    private async extendLeaseIfTokenMatches(
        jobId: string,
        expectedToken: string,
        newExpectedCompletionAt: Date
    ): Promise<boolean> {
        const provider = this.Base.ProviderToUse as DatabaseProviderBase;
        // MJ pattern: positional parameter array. buildLockSprocCall picks the
        // dialect-correct call wrapper (EXEC on SQL Server, SELECT * FROM fn() on
        // PostgreSQL) — the previous hardcoded `EXEC [schema].[…]` form crashed on
        // PG. The SAME value array serves both. See tryAcquireLock for rationale.
        const rows = await provider.ExecuteSQL<{ Extended: number }>(
            this.buildLockSprocCall(provider, 'spExtendScheduledJobLease',
                ['JobID', 'ExpectedToken', 'NewExpectedCompletionAt']),
            [jobId, expectedToken, newExpectedCompletionAt],
            { isMutation: true, description: 'spExtendScheduledJobLease' },
            this.Base.ContextUser
        );

        return rows?.[0]?.Extended === 1;
    }

    /**
     * Build the per-execution heartbeat closure handed to a plugin via
     * `context.heartbeat` (GH #2749). See the TSDoc on
     * `ScheduledJobExecutionContext.heartbeat` for the plugin-facing contract.
     *
     * The returned function is:
     *   - **No-op in Concurrent mode** — when lockToken is null there's no lock
     *     to extend.
     *   - **Self-throttling** — an effective beat (DB write) happens at most once
     *     per HEARTBEAT_INTERVAL_MS regardless of call frequency. lastHeartbeatMs
     *     is closed over and seeded to "now" so the first effective beat waits a
     *     full interval (the initial acquire-time lease already covers that gap).
     *   - **Best-effort, never-throws** — any error (token mismatch logged as a
     *     handoff; a thrown ExecuteSQL) is swallowed + logged. A renewal failure
     *     must never fault the actual job.
     *
     * @private
     */
    private createHeartbeat(jobId: string, lockToken: string | null): () => Promise<void> {
        // Concurrent mode (no lock): hand back a cheap no-op so plugins can call
        // context.heartbeat() unconditionally without special-casing.
        if (!lockToken) {
            return async () => { /* no lock to extend */ };
        }

        let lastHeartbeatMs = Date.now();

        return async () => {
            try {
                const now = Date.now();
                if (now - lastHeartbeatMs < SchedulingEngine.HEARTBEAT_INTERVAL_MS) {
                    return; // throttled — not yet time for an effective beat
                }
                lastHeartbeatMs = now;

                const newExpected = new Date(now + SchedulingEngine.HEARTBEAT_LEASE_MS);
                const extended = await this.extendLeaseIfTokenMatches(jobId, lockToken, newExpected);
                if (!extended) {
                    // Token mismatch — our lease was reclaimed and the slot handed
                    // off. The plugin keeps running (we can't abort it here), but
                    // its concurrency slot now belongs to another holder; the
                    // end-of-run release will likewise no-op. Don't throw.
                    this.log(
                        `[heartbeat] Lease for job ${jobId.substring(0, 8)} was NOT extended ` +
                        `(token mismatch — slot reclaimed by another holder). Plugin continues ` +
                        `but its slot has been handed off.`
                    );
                }
            } catch (error) {
                // Best-effort renewal must never fault the job.
                this.logError(`[heartbeat] Lease renewal failed for job ${jobId.substring(0, 8)} (non-fatal)`, error);
            }
        };
    }

    /**
     * Pre-flight: verify EXECUTE permission on lock sprocs. Fails LOUDLY at boot
     * if the engine's DB principal lacks grants — much better than a silent
     * runtime failure the next time a job tries to dispatch.
     *
     * Wrapped in try/catch: probe failure (e.g., non-SQL-Server provider where
     * `sys.fn_my_permissions` doesn't exist) must NOT crash boot. We log and
     * continue; any actual permission issue will surface at first sproc call.
     *
     * @private
     */
    private async probeLockSprocPermissions(): Promise<void> {
        try {
            const provider = this.Base.ProviderToUse as DatabaseProviderBase;
            // sys.fn_my_permissions is SQL Server-only. On other platforms
            // (e.g. PostgreSQL) skip the probe rather than relying on the catch
            // below — avoids an error-shaped log line at boot. Any real grant
            // issue still surfaces at the first sproc call.
            if (provider.PlatformKey !== 'sqlserver') {
                this.log(`Lock sproc permission probe skipped (platform: ${provider.PlatformKey})`);
                return;
            }
            const schema = provider.MJCoreSchemaName;
            const sql = `SELECT permission_name FROM sys.fn_my_permissions(` +
                `'${schema}.spAcquireScheduledJobLock', 'OBJECT') WHERE permission_name = 'EXECUTE'`;

            const rows = await provider.ExecuteSQL<{ permission_name: string }>(
                sql,
                [],
                { isMutation: false, description: 'Scheduling engine permission probe' },
                this.Base.ContextUser
            );

            if (!rows || rows.length === 0) {
                this.logError(
                    `⚠️  Scheduling engine DB principal lacks EXECUTE on ` +
                    `${schema}.spAcquireScheduledJobLock. Job dispatch WILL fail. ` +
                    `Grant cdp_Developer or cdp_Integration role to the principal and restart.`,
                    null
                );
            } else {
                this.log(`Lock sproc permission check OK`);
            }
        } catch (probeError) {
            // Probe itself failed (non-SQL-Server provider, or unexpected error).
            // Don't crash boot. Log and continue.
            this.log(
                `Permission probe skipped (provider may not support sys.fn_my_permissions): ${probeError}`
            );
        }
    }

    /**
     * Sweep stale inflight jobs. Runs unconditionally at top of every poll.
     *
     * SINGLE BATCH QUERY (not N round-trips). Returns only jobs whose lease has
     * expired OR whose lock has already been cleared. In steady-state (no zombies)
     * the query matches zero rows and the sweep is essentially free.
     *
     * For each stale entry:
     *   - Untrack the leaked promise from inflightJobPromises (frees cap slot).
     *   - Count the abandoned run as failed and move the job to its next occurrence
     *     (see recordSweptRunAsFailed), unless the execution already recorded its own outcome.
     *   - FIRE-AND-FORGET abandon any orphaned `Status='Running'` run records.
     *     NOT awaited because cleanup must not delay dispatch under a fleet-wide
     *     hang event where the sweep finds many zombies at once.
     *
     * Decoupled from:
     *   - isJobDue — irrelevant; we care about lease state, not cron.
     *   - MaxConcurrentJobs — the sweep IS what frees the cap when saturated by hangs.
     *
     * See plans/scheduled-job-engine-decoupling.md for the full rationale.
     *
     * @returns count of inflight entries swept
     * @private
     */
    private async sweepStaleInflightJobs(contextUser: UserInfo): Promise<number> {
        if (this.inflightJobPromises.size === 0) return 0;

        const trackedIds = [...this.inflightJobPromises.keys()];
        // ID values interpolated below are engine-generated GUIDs from
        // this.inflightJobPromises keys (originally from this.ScheduledJobs[].ID),
        // never user input. No SQL-injection vector. RunViewParams.ExtraFilter
        // does not support parameterized binding in current MJCore.
        const idList = trackedIds.map(id => `'${id}'`).join(',');
        const nowIso = new Date().toISOString();

        const rv = new RunView(this.Base.RunViewProviderToUse);
        const result = await rv.RunView<{ ID: string; Name: string; ExpectedCompletionAt: Date | null }>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter: `ID IN (${idList}) AND (LockToken IS NULL OR ExpectedCompletionAt IS NULL OR ExpectedCompletionAt < '${nowIso}')`,
            Fields: ['ID', 'Name', 'ExpectedCompletionAt'],
            ResultType: 'simple',
            // Live lock/lease state must come from the database. Without this the server cache
            // would answer (a server trusts its cache hits), and the per-poll timestamp in the
            // filter would also mint a new, never-read cache key on every poll.
            BypassCache: true,
            // Deliberately a fresh, narrowly-filtered read of LIVE lock/lease state — the cached
            // SchedulingEngineBase copy would be stale (and possibly cross-process stale). Exempt it
            // from the "Entity Already in Engine" optimization analyzer rather than have it flagged.
            Telemetry: { Exempt: true, Reason: 'Live lock-state read for hung-job sweep; engine cache would be stale' },
        }, contextUser);

        if (!result.Success || result.Results.length === 0) return 0;

        let swept = 0;
        for (const row of result.Results) {
            const jobName = row.Name ?? row.ID;
            this.log(
                `[sweep] Untracking inflight job ${jobName}: ` +
                `lease=${row.ExpectedCompletionAt?.toISOString() ?? 'NULL'}, now=${nowIso}. ` +
                `Original execution presumed hung. See README "Leaked promise behavior".`
            );
            const sweptPromise = this.inflightJobPromises.get(row.ID);
            this.inflightJobPromises.delete(row.ID);
            swept++;

            // Awaited, unlike the cleanup below: the job's NextRunAt must have moved before this
            // tick's dispatch loop looks at it.
            await this.recordSweptRunAsFailed(row.ID, jobName, sweptPromise);

            // FIRE-AND-FORGET: cleanup must not block dispatch. The job is not dispatched again
            // until it settles (see sweptRunsClosing).
            this.sweptRunsClosing.Add(row.ID);
            this.abandonOrphanedRunRecords(row.ID, contextUser)
                .catch(err => this.logError(`Background abandon-orphaned-runs failed for ${row.ID}`, err))
                .finally(() => this.sweptRunsClosing.Delete(row.ID));
        }

        return swept;
    }

    /**
     * Account for a run the sweep has given up on: count it as failed and move the job to its next
     * occurrence, on the live `ScheduledJobs` entry and in the database.
     *
     * Without this the job's NextRunAt stays in the past, its lease is reclaimable, and the dispatch
     * loop of the very tick that swept it starts it again, then again every lease interval while the
     * original execution may still be running in this process. A hung job is still retried, at its
     * next scheduled time.
     *
     * Skipped when the execution already recorded its own outcome. The sweep's query also matches a
     * run that finished and released its lock while the query was in flight (see
     * abandonOrphanedRunRecords), and a run whose lease ran out while it was writing its statistics;
     * neither is a failure. The swept execution's record is marked, so if it does settle later it is
     * not counted a second time (see recordRunOutcome).
     *
     * Best-effort: a failure is logged, never thrown; the sweep must keep going.
     * @private
     */
    private async recordSweptRunAsFailed(
        jobId: string,
        jobName: string,
        sweptPromise: Promise<MJScheduledJobRunEntity | null> | undefined
    ): Promise<void> {
        const execution = sweptPromise ? this.dispatchedExecutions.get(sweptPromise) : undefined;
        if (!execution || execution.OutcomeRecorded) {
            return;
        }
        // A job no longer in the active set (disabled or deleted mid-run) is not dispatched, so there
        // is nothing to advance; if its execution ever settles, that records the outcome.
        const liveJob = this.ScheduledJobs.find(j => UUIDsEqual(j.ID, jobId));
        if (!liveJob) {
            return;
        }
        execution.OutcomeRecorded = true;
        try {
            // The abandoned run's record is found by abandonOrphanedRunRecords; the stats need only the job.
            await this.updateJobStatistics(liveJob, false, '');
        } catch (error) {
            this.logError(`[sweep] Could not count the abandoned run of ${jobName} or advance its NextRunAt (non-fatal)`, error);
        }
    }

    /**
     * Mark any Running run records for the given job as Failed/abandoned.
     *
     * IMPORTANT: the `Status='Running'` filter is LOAD-BEARING — not just for
     * finding zombies. It also protects against a sweep/release race:
     *
     *   - Job completes normally.
     *   - executeJobWithLock's finally calls releaseLockIfTokenMatches (clears LockToken).
     *   - BEFORE that completes, a poll's sweep query sees LockToken IS NULL
     *     and classifies the just-completed job as a zombie.
     *   - But its run record is already Status='Completed' (set inside the try block,
     *     before the finally), so THIS FILTER excludes it from abandonment.
     *
     * Removing or relaxing this filter would corrupt completed run records.
     * If "optimizing" this method, preserve the Status='Running' filter.
     *
     * @private
     */
    private async abandonOrphanedRunRecords(jobId: string, contextUser: UserInfo): Promise<void> {
        const runs = await this.loadRunningRunRecords(jobId, contextUser);
        if (!runs) return;
        await this.failRunRecords(runs, jobId, run =>
            `Execution abandoned by scheduling engine sweep: lease (started ` +
            `${this.describeStartedAt(run)}) expired and the original execution ` +
            `never settled. The hung promise was untracked so its concurrency slot ` +
            `could be reused. See packages/Scheduling/engine/README.md ` +
            `"Leaked promise behavior" for details.`
        );
    }

    /**
     * Called right after this process wins a job's lock. If the job still has a run marked Running,
     * the holder before us died mid-run (a process crash or kill): a holder that ends normally closes
     * its run before it releases the lock, and the lock was free or its lease had run out, or we would
     * not hold it now. That run is closed as Failed, counted as a failed run, the job moves to its
     * next occurrence, and the lock is released. The caller must not start the job.
     *
     * Without this, a run that kills its process is started again as soon as its lease runs out, with
     * no limit, because nothing else ever moves NextRunAt: the in-process sweep only knows runs this
     * process dispatched, and cleanupStaleLocks only frees the lock (#7316).
     *
     * Concurrent-mode jobs are skipped: they may run without the lock, so another holder's Running
     * run is no sign of a crash there. A failed read of the runs is logged and the job runs as before.
     *
     * Never throws, and releases the lock whenever it returns true, so a dispatch tick neither
     * leaks the lock nor stops before its other due jobs.
     *
     * @returns true when a dead holder's run was found and the job must not start now.
     * @private
     */
    private async recoverRunOfDeadHolder(
        job: MJScheduledJobEntity,
        lockToken: string,
        contextUser: UserInfo
    ): Promise<boolean> {
        if (job.ConcurrencyMode === 'Concurrent') {
            return false;
        }
        if (!await this.closeRunsOfDeadHolder(job, contextUser)) {
            return false;
        }
        try {
            await this.releaseLockIfTokenMatches(job.ID, lockToken);
        } catch (error) {
            this.logError(`Could not release the lock of "${job.Name}" after recovering its dead run; it frees when its lease runs out`, error);
        }
        return true;
    }

    /**
     * Count a dead holder's Running runs as one failed run, move the job to its next occurrence, then
     * close the runs as Failed. The caller holds the job's lock.
     *
     * The order matters. Counting moves NextRunAt; closing removes the only sign of the crash. If the
     * count fails the runs stay Running, so the next tick finds them and tries again, without starting
     * the job. Closed first, a failed count would leave NextRunAt in the past and nothing to find, and
     * the next tick would start the crashing job again.
     *
     * Only a run of the CURRENT occurrence is a crash to recover. A run started for occurrence X
     * starts at or after X (less DUE_TOLERANCE_MS), and NextRunAt stays at X until a run of X ends,
     * so a Running run that started before NextRunAt belongs to an earlier occurrence the job has
     * already moved past: a record left by a crash before #7316, or by a final run-record save that
     * failed. Such a stale record is closed without counting a failure, and the job runs.
     *
     * Known edges:
     * - A current run whose close fails after the count (logged) reads as Running again later, but by
     *   then NextRunAt has moved past it, so it is closed as stale and nothing is skipped.
     * - A run that is still alive on another server but outlived its lease (a plugin that sends no
     *   heartbeat) is taken for dead here and counted once. That server's own sweep then sees the
     *   released lock (`LockToken IS NULL`) and counts the same run again. Before #7316 this case
     *   started a second, concurrent run, which was worse; a heartbeat avoids it entirely.
     *
     * Never throws.
     * @returns true when a run of the current occurrence was found; the job must not start now.
     * @private
     */
    private async closeRunsOfDeadHolder(job: MJScheduledJobEntity, contextUser: UserInfo): Promise<boolean> {
        const runs = await this.loadRunningRunRecords(job.ID, contextUser);
        if (!runs || runs.length === 0) {
            return false;
        }
        const { current, stale } = this.splitRunsByOccurrence(job, runs);
        if (stale.length > 0) {
            this.log(`Job "${job.Name}": closing ${stale.length} stale Running record(s) from earlier occurrences`);
            await this.failRunRecords(stale, job.ID, run =>
                `Closed as stale: this run (started ${this.describeStartedAt(run)}) was still marked Running ` +
                `after its job had moved on to later occurrences; the process running it stopped. Not ` +
                `counted as a failed run.`
            );
        }
        if (current.length === 0) {
            return false;
        }
        // No instance name: the cached entry's lock columns can be any age (the lock sprocs never
        // refresh ScheduledJobs), and this process has just overwritten the row's.
        this.logError(
            `Job "${job.Name}" has ${current.length} run(s) of its current occurrence still marked Running, ` +
            `but its lock was free or its lease had run out: the process running it stopped. Counting ` +
            `the run as failed and moving to the next occurrence.`,
            null
        );
        try {
            await this.updateJobStatistics(job, false, '');
        } catch (error) {
            this.logError(`Could not count the abandoned run of "${job.Name}" or advance its NextRunAt; left Running for the next tick to retry`, error);
            return true;
        }
        await this.failRunRecords(current, job.ID, run =>
            `Execution abandoned: the process running it stopped before it finished (started ` +
            `${this.describeStartedAt(run)}), and its lease ran out. Counted as a failed run; the job ` +
            `runs again at its next scheduled time.`
        );
        return true;
    }

    /**
     * Split a job's Running runs into those started for its current occurrence (NextRunAt) and those
     * left from earlier ones. With no NextRunAt there is no occurrence to compare with, so every run
     * counts as current: skipping once is safer than starting a job whose run may still be live.
     * A run with no readable StartedAt cannot be placed after the occurrence, so it is stale.
     * @private
     */
    private splitRunsByOccurrence(
        job: MJScheduledJobEntity,
        runs: MJScheduledJobRunEntity[]
    ): { current: MJScheduledJobRunEntity[]; stale: MJScheduledJobRunEntity[] } {
        if (!job.NextRunAt) {
            return { current: runs, stale: [] };
        }
        const earliestStart = ToEpochMs(job.NextRunAt) - SchedulingEngine.DUE_TOLERANCE_MS;
        const current: MJScheduledJobRunEntity[] = [];
        const stale: MJScheduledJobRunEntity[] = [];
        for (const run of runs) {
            const started = ToEpochMs(run.StartedAt);
            (started > 0 && started >= earliestStart ? current : stale).push(run);
        }
        return { current, stale };
    }

    /** A run's StartedAt for a message. The field is typed Date but can hold an ISO string at runtime. */
    private describeStartedAt(run: MJScheduledJobRunEntity): string {
        const ms = ToEpochMs(run.StartedAt);
        return ms > 0 ? new Date(ms).toISOString() : 'unknown';
    }

    /**
     * Load a job's run records still marked Running. Keep the `Status='Running'` filter: see
     * abandonOrphanedRunRecords for the race it guards.
     * @returns the runs, or null when the read failed or threw (logged with the job ID).
     * @private
     */
    private async loadRunningRunRecords(jobId: string, contextUser: UserInfo): Promise<MJScheduledJobRunEntity[] | null> {
        try {
            return await this.queryRunningRunRecords(jobId, contextUser);
        } catch (error) {
            this.logError(`Reading the Running runs of job ${jobId} threw`, error);
            return null;
        }
    }

    private async queryRunningRunRecords(jobId: string, contextUser: UserInfo): Promise<MJScheduledJobRunEntity[] | null> {
        // jobId is an engine-supplied GUID (a ScheduledJobs entry or the sweep's result row),
        // not user input. No SQL-injection vector.
        const rv = new RunView(this.Base.RunViewProviderToUse);
        const result = await rv.RunView<MJScheduledJobRunEntity>({
            EntityName: 'MJ: Scheduled Job Runs',
            ExtraFilter: `ScheduledJobID='${jobId}' AND Status='Running'`,
            ResultType: 'entity_object',
            // Run state written by another process (or by this one before a crash) must come from
            // the database; a cached "no Running runs" answer would start a dead holder's job again.
            BypassCache: true,
            Telemetry: { Exempt: true, Reason: 'Live run-state read for crash recovery; engine cache would be stale' },
        }, contextUser);
        if (!result.Success) {
            this.logError(`Could not read the Running runs of job ${jobId}: ${result.ErrorMessage}`, null);
            return null;
        }
        return result.Results;
    }

    /**
     * Close run records as Failed, each with the message `describe` gives it. A run whose save
     * fails is logged and the rest are still closed.
     * @private
     */
    private async failRunRecords(
        runs: MJScheduledJobRunEntity[],
        jobId: string,
        describe: (run: MJScheduledJobRunEntity) => string
    ): Promise<void> {
        const now = new Date();
        for (const run of runs) {
            run.CompletedAt = now;
            run.Status = 'Failed';
            run.Success = false;
            run.ErrorMessage = describe(run);
            let saved: boolean;
            try {
                saved = await run.Save();
            } catch (error) {
                this.logError(`Failed to abandon orphaned run ${run.ID}: the save threw`, error);
                continue;
            }
            if (!saved) {
                this.logError(
                    `Failed to abandon orphaned run ${run.ID}: ` +
                    `${run.LatestResult?.CompleteMessage ?? 'unknown'}`,
                    null
                );
            } else {
                this.log(`Abandoned orphaned run ${run.ID} for job ${jobId}`);
            }
        }
    }

    /**
     * Turn a missing driver into one failed run per missed occurrence, and one notification, once it can
     * no longer be explained by a deploy in progress ({@link MissingDriverGraceMs}), or at once when the
     * job's window has closed, because then nothing can run it any more.
     *
     * The job itself is left as it was: not paused, not counted as run, NextRunAt not moved. It is still
     * due, so it runs when a server with the driver takes it, and its MissedRunPolicy decides about the
     * time in between. Never throws.
     * @private
     */
    private async recordMissingDrivers(contextUser: UserInfo, evalTime: Date): Promise<void> {
        // A copy: awaiting below lets a reload replace the list.
        for (const job of [...this.ScheduledJobs]) {
            if (!this.acceptingDispatches) {
                return; // Shutting down: the next process records it.
            }
            const reason = this.MissingDriverReason(job);
            if (!reason || !this.isMissedBeyondGrace(job, evalTime)) {
                continue;
            }
            try {
                await this.recordMissingDriver(job, reason, contextUser, evalTime);
            } catch (error) {
                this.logError(`Could not record that the driver of "${job.Name}" is missing; the next tick tries again`, error);
            }
        }
    }

    /** Whether an occurrence came due inside the job's window, and has waited past the grace period or past that window. */
    private isMissedBeyondGrace(job: MJScheduledJobEntity, evalTime: Date): boolean {
        if (job.Status !== 'Active' || !job.NextRunAt) {
            return false;
        }
        const evalMs = evalTime.getTime();
        const dueMs = ToEpochMs(job.NextRunAt);
        const opensMs = job.StartAt ? ToEpochMs(job.StartAt) : dueMs;
        const closesMs = job.EndAt ? ToEpochMs(job.EndAt) : Number.POSITIVE_INFINITY;
        if (dueMs > closesMs) {
            return false;
        }
        // A NextRunAt before StartAt is not runnable until the window opens, so it waits from there.
        const waitingSinceMs = Math.max(dueMs, opensMs);
        return evalMs >= waitingSinceMs + this.MissingDriverGraceMs || evalMs > closesMs;
    }

    /**
     * Record one job's missing driver, unless some server already handled the occurrence. Done under the
     * job's lock, so of several servers without the driver only one writes, and none does while a server
     * that has it is running the job. The notification goes out after the lock is released: the saved run
     * already stops a second record, and a slow mail server must not keep the job from a server that can
     * run it.
     * @private
     */
    private async recordMissingDriver(
        job: MJScheduledJobEntity,
        reason: string,
        contextUser: UserInfo,
        evalTime: Date
    ): Promise<void> {
        const occurrence = ToEpochMs(job.NextRunAt);
        if (this.missingDriverSettled.Get(job.ID) === occurrence) {
            return;
        }
        // Refused when the database's NextRunAt has moved past the occurrence this process has in memory,
        // so a stale server does not lock a job that another one runs.
        const dueBefore = new Date(occurrence + SchedulingEngine.DUE_TOLERANCE_MS);
        const lock = await this.tryAcquireLock(job.ID, null, dueBefore);
        if (!lock.acquired) {
            return;
        }
        let run: MJScheduledJobRunEntity | null = null;
        try {
            if (await this.isOccurrenceUnhandled(job, contextUser)) {
                run = await this.createMissingDriverRun(job, reason, contextUser, evalTime);
            }
            this.missingDriverSettled.Set(job.ID, occurrence);
        } finally {
            await this.releaseLockIfTokenMatches(job.ID, lock.token!);
        }
        if (run) {
            await this.notifyMissingDriver(job, run, contextUser);
        }
    }

    /**
     * Whether a job's row still waits for the occurrence this process has in memory, and no run of any
     * kind was started since it came due. Both come from the database: another server's run moves
     * NextRunAt there without an event, and the record an earlier process wrote exists only there.
     * @throws when a read fails, so that a failed read is never taken for "unhandled".
     * @private
     */
    private async isOccurrenceUnhandled(job: MJScheduledJobEntity, contextUser: UserInfo): Promise<boolean> {
        const dueMs = ToEpochMs(job.NextRunAt);
        const rv = new RunView(this.Base.RunViewProviderToUse);
        // IDs are engine-supplied GUIDs, never user input.
        const jobs = await rv.RunView<{ NextRunAt: Date | string | null }>({
            EntityName: 'MJ: Scheduled Jobs',
            ExtraFilter: `ID='${job.ID}' AND Status='Active'`,
            Fields: ['ID', 'NextRunAt'],
            ResultType: 'simple',
            BypassCache: true,
            Telemetry: { Exempt: true, Reason: 'Live schedule state; another server moves NextRunAt without an event' },
        }, contextUser);
        if (!jobs.Success) {
            throw new Error(`Reading job ${job.ID} failed: ${jobs.ErrorMessage}`);
        }
        if (jobs.Results.length === 0 || ToEpochMs(jobs.Results[0].NextRunAt) !== dueMs) {
            return false;
        }
        const since = new Date(dueMs - SchedulingEngine.DUE_TOLERANCE_MS).toISOString();
        const runs = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Scheduled Job Runs',
            ExtraFilter: `ScheduledJobID='${job.ID}' AND StartedAt >= '${since}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
            Telemetry: { Exempt: true, Reason: 'Live run state written by other servers' },
        }, contextUser);
        if (!runs.Success) {
            throw new Error(`Reading the runs of job ${job.ID} failed: ${runs.ErrorMessage}`);
        }
        return runs.Results.length === 0;
    }

    /**
     * Write the failed run that shows a missing driver in the job's history. Not counted in the job's
     * statistics, like a queue record: nothing was executed.
     * @private
     */
    private async createMissingDriverRun(
        job: MJScheduledJobEntity,
        reason: string,
        contextUser: UserInfo,
        evalTime: Date
    ): Promise<MJScheduledJobRunEntity> {
        const windowClosed = job.EndAt !== null && evalTime.getTime() > ToEpochMs(job.EndAt);
        const outlook = windowClosed
            ? `The job's EndAt has passed, so it will not run.`
            : `The job stays due and runs once a server that has the driver is up.`;
        const message = `Not run: no server has run this job since it came due at ` +
            `${new Date(ToEpochMs(job.NextRunAt)).toISOString()}. ${reason} ${outlook}`;
        const run = await this.newTerminalRun(job, contextUser, 'Failed', message);
        if (!await run.Save()) {
            throw new Error(`Saving the failed run failed: ${run.LatestResult?.CompleteMessage ?? 'unknown'}`);
        }
        this.logError(`Job "${job.Name}": ${message}`);
        return run;
    }

    /** Send the job's failure notification for a run that {@link createMissingDriverRun} wrote. */
    private async notifyMissingDriver(job: MJScheduledJobEntity, run: MJScheduledJobRunEntity, contextUser: UserInfo): Promise<void> {
        const message = run.ErrorMessage ?? '';
        await this.sendNotificationsIfNeeded(job, run, contextUser, { Success: false, ErrorMessage: message }, () => ({
            Subject: `Scheduled Job Not Run: ${job.Name}`,
            Body: `The scheduled job "${job.Name}" could not run.\n\nError: ${message}`,
            Priority: 'High',
            Metadata: { ScheduleID: job.ID },
        }));
    }

    /**
     * Record a queue event for a job whose lock is held (`ConcurrencyMode='Queue'`).
     *
     * IMPORTANT — terminal-on-creation semantics (bug-register B8 fix):
     * This engine has NO drainer: nothing ever picks a queued run back up and executes
     * it when the lock frees. The original implementation wrote `Status='Running'`,
     * which produced runs that stayed 'Running' FOREVER (they looked like live
     * executions to monitoring, stats, and the orphan sweep — the sweep couldn't even
     * reach them because they were never in `inflightJobPromises`). Until real queue
     * draining is designed and built, the queue event is recorded as an immediately
     * TERMINAL run: `Status='Cancelled'`, `Success=false`, `CompletedAt` set, with an
     * `ErrorMessage` explaining why. `QueuedAt` still records when the queue event
     * happened, so the observability intent of Queue mode is preserved — no run is
     * silently lost, and no run is ever orphaned in 'Running'.
     *
     * When a drainer is implemented, revisit: the run should then be created in a
     * pending state the drainer owns, and this comment + the scheduling-concurrency
     * integration check (SC2) that pins this contract must be updated together.
     * @private
     */
    private async createQueuedJobRun(
        job: MJScheduledJobEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJScheduledJobRunEntity> {
        // Terminal on creation — see the method doc above (B8). A 'Running' status here
        // would orphan the row forever because no drainer exists to complete it.
        const run = await this.newTerminalRun(job, contextUser, 'Cancelled',
            `Job was due while its lock was held by another execution (ConcurrencyMode=Queue). ` +
            `Deferred execution is not yet implemented, so this queue event is recorded as a ` +
            `terminal Cancelled run instead of being left orphaned in 'Running'. The job will ` +
            `run again at its next scheduled time.`, provider);
        run.QueuedAt = run.StartedAt;

        const saved = await run.Save();
        if (!saved) {
            this.logError(
                `Failed to persist queued-run record for job ${job.Name}: ` +
                `${run.LatestResult?.CompleteMessage ?? 'unknown'}`,
                null
            );
        } else {
            this.log(`Recorded queue event for job ${job.Name} (Run ID: ${run.ID}, terminal Cancelled — no drainer yet)`);
        }
        return run;
    }

    /** An unsaved run record for something that did not execute: started and completed now, unsuccessful. */
    private async newTerminalRun(
        job: MJScheduledJobEntity,
        contextUser: UserInfo,
        status: MJScheduledJobRunEntity['Status'],
        message: string,
        provider?: IMetadataProvider
    ): Promise<MJScheduledJobRunEntity> {
        const md = provider ?? this.Base.ProviderToUse;
        const run = await md.GetEntityObject<MJScheduledJobRunEntity>(
            'MJ: Scheduled Job Runs',
            contextUser
        );
        const now = new Date();
        run.ScheduledJobID = job.ID;
        run.ExecutedByUserID = contextUser.ID;
        run.StartedAt = now;
        run.CompletedAt = now;
        run.Status = status;
        run.Success = false;
        run.ErrorMessage = message;
        return run;
    }

    /**
     * Get unique identifier for this server instance
     * @private
     */
    private getInstanceIdentifier(): string {
        return `${os.hostname()}-${process.pid}`;
    }

    /**
     * Initialize NextRunAt for jobs that don't have it set.
     *
     * If a job has `RunImmediatelyIfNeverRun = true` AND has never run
     * (`LastRunAt IS NULL`), `NextRunAt` is set to `now()` so the job
     * executes on the next polling cycle instead of waiting for the next
     * cron tick. Useful for freshly-seeded jobs that should not wait up
     * to a full cron interval (e.g. 24h for a daily job) for their first run.
     *
     * @private
     */
    private async initializeNextRunTimes(contextUser: UserInfo): Promise<void> {
        for (const job of this.ScheduledJobs) {
            if (!job.NextRunAt) {
                job.NextRunAt = this.computeInitialNextRunAt(job);
                try {
                    // SAFE: this Save runs in StartPolling's upfront block, BEFORE
                    // isPolling=true is set. No locks can have been acquired yet,
                    // so the full-entity Save cannot clobber any live lock state.
                    // If you ever move this call site outside the upfront block,
                    // refactor to a targeted UPDATE sproc — see
                    // updateJobStatistics for the pattern.
                    await job.Save();
                    console.log(`  ⚙️  Initialized NextRunAt for ${job.Name} -> ${new Date(ToEpochMs(job.NextRunAt)).toISOString()}`);
                } catch (error) {
                    this.logError(`Failed to initialize NextRunAt for job ${job.Name}`, error);
                }
            }
        }
    }

    /**
     * The first NextRunAt for a job that has none: now, when RunImmediatelyIfNeverRun is set
     * and the job has never run; otherwise the next cron tick.
     * @private
     */
    private computeInitialNextRunAt(job: MJScheduledJobEntity): Date {
        if (job.RunImmediatelyIfNeverRun && !job.LastRunAt) {
            console.log(`  ⏱️  Job ${job.Name} flagged RunImmediatelyIfNeverRun — scheduling for immediate execution`);
            return new Date();
        }
        return CronExpressionHelper.GetNextRunTime(job.CronExpression, job.Timezone);
    }

    /**
     * Seeds NextRunAt for every active job that arrived without one while polling is live
     * (a job switched from Disabled to Active at runtime). Persists through
     * spSetScheduledJobNextRunAt, which touches only that column: a full-entity Save() here
     * would write the entity's stale lock columns over a live lock, exactly what
     * updateJobStatistics avoids. Each job is independent; one failure is logged and the
     * rest are still seeded.
     * @private
     */
    private async seedNextRunAtForActivatedJobs(): Promise<void> {
        for (const job of this.ScheduledJobs) {
            if (job.NextRunAt || job.Status !== 'Active' || this.seedingJobIds.Has(job.ID)) {
                continue;
            }
            const nextRun = this.computeInitialNextRunAt(job);
            this.seedingJobIds.Add(job.ID);
            try {
                await this.setScheduledJobNextRunAt(job, nextRun, 'NextRunAt seed');
                console.log(`  ⚙️  Seeded NextRunAt for activated job ${job.Name} -> ${nextRun.toISOString()}`);
            } catch (error) {
                this.logError(`Failed to seed NextRunAt for activated job ${job.Name}`, error);
            } finally {
                this.seedingJobIds.Delete(job.ID);
            }
        }
    }

    /**
     * Persist NextRunAt via spSetScheduledJobNextRunAt without touching lock columns,
     * update the in-memory job entry (and the live ScheduledJobs entry if reloaded),
     * and invalidate cached job views.
     * @private
     */
    private async setScheduledJobNextRunAt(
        job: MJScheduledJobEntity,
        nextRun: Date,
        cacheReason: string
    ): Promise<void> {
        const provider = this.Base.ProviderToUse as DatabaseProviderBase;
        await provider.ExecuteSQL(
            this.buildLockSprocCall(provider, 'spSetScheduledJobNextRunAt', ['JobID', 'NextRunAt']),
            [job.ID, nextRun],
            { isMutation: true, description: 'spSetScheduledJobNextRunAt' },
            this.Base.ContextUser
        );
        job.NextRunAt = nextRun;
        const liveEntry = this.ScheduledJobs.find(j => UUIDsEqual(j.ID, job.ID));
        if (liveEntry && liveEntry !== job) {
            liveEntry.NextRunAt = nextRun;
        }
        await this.invalidateScheduledJobsCache(cacheReason);
    }

    /**
     * Direct SQL bypasses BaseEntity.Save(), so it skips the save event that drives
     * LocalCacheManager invalidation; call this after any targeted sproc update (named by
     * `after`, for the log line) so cached 'MJ: Scheduled Jobs' views do not keep stale values
     * until their TTL. Best-effort:
     * the update has already persisted, so a cache failure is logged, never thrown.
     * @private
     */
    private async invalidateScheduledJobsCache(after: string): Promise<void> {
        try {
            if (LocalCacheManager.Instance.IsInitialized) {
                await LocalCacheManager.Instance.InvalidateEntityCaches('MJ: Scheduled Jobs', this.Base.ProviderToUse);
            }
        } catch (cacheError) {
            this.logError(`Cache invalidation after ${after} failed (non-fatal)`, cacheError);
        }
    }

    /**
     * Clean up stale locks on startup using atomic sprocs.
     *
     * For each job whose DB shows a stale lock (ExpectedCompletionAt < now OR
     * ExpectedCompletionAt IS NULL while LockToken IS NOT NULL):
     *   1. Atomically acquire the stale lock with a fresh token (sproc's WHERE
     *      handles the stale-detection in a single statement).
     *   2. Immediately release it with that same token.
     *
     * Net effect: stale lock cleared atomically with zero TOCTOU window. Uses
     * the new sproc-backed pattern instead of load-compare-save on shared
     * this.ScheduledJobs entities (see plans/scheduled-job-engine-decoupling.md
     * for why the old pattern was unsafe once polling became concurrent).
     *
     * @private
     */
    private async cleanupStaleLocks(_contextUser: UserInfo): Promise<void> {
        const now = new Date();

        // Use the engine's already-loaded cache instead of round-tripping to
        // the DB — this method runs in StartPolling's upfront block, IMMEDIATELY
        // after Config() loads this.Base.ScheduledJobs, so the cached lock-column
        // values are current (no stale-state risk that the sweep path has). Saves
        // one query + silences the "already loaded by SchedulingEngineBase"
        // telemetry warning.
        //
        // Caveat: only safe HERE because the cache was just loaded. The sweep
        // path (sweepStaleInflightJobs) MUST hit the DB because by then the
        // cache's lock columns are stale (atomic sprocs bypass the entity cache).
        const stale = this.Base.ScheduledJobs.filter(job =>
            job.LockToken != null &&
            (job.ExpectedCompletionAt == null || job.ExpectedCompletionAt < now)
        );

        // "None found" is the common, uninteresting case — stay silent (the
        // "Checking…/No stale locks found" chatter was the noise). Only stale
        // locks that are actually FOUND/cleared are genuinely actionable and
        // are logged below.
        if (stale.length === 0) {
            return;
        }

        let cleanedCount = 0;
        for (const job of stale) {
            try {
                // Atomic reclaim: acquire returns Acquired=1 if the lock was
                // stale (per the sproc's WHERE clause). Then immediately release
                // with the new token to leave the lock free.
                const lockResult = await this.tryAcquireLock(job.ID);
                if (lockResult.acquired) {
                    await this.releaseLockIfTokenMatches(job.ID, lockResult.token!);
                    this.log(`Cleared stale lock on "${job.Name}" (was held by ${job.LockedByInstance})`);
                    cleanedCount++;
                } else {
                    // Another instance acquired between our cache load and acquire.
                    this.log(`Stale lock on "${job.Name}" was cleared by another holder`);
                }
            } catch (error) {
                this.logError(`Failed to clean stale lock for job ${job.Name}`, error);
            }
        }

        this.log(`Cleaned ${cleanedCount} stale lock(s)`);
    }

    /**
     * Engine chatter (polling start/stop, lock-sproc checks, config changes, lock queueing). Verbose-only
     * so it stays out of the default startup/run log — it honors the GLOBAL verbose flag (set from the
     * server's configured level). Actual job RUNS (▶️ start / ✅ complete) use console.log and always show;
     * failures go through logError and always show.
     */
    private log(message: string): void {
        LogStatusEx({
            message: `[ScheduledJobEngine] ${message}`,
            verboseOnly: true,
        });
    }

    private logError(message: string, error?: unknown): void {
        // Passed only when there is one: LogError prints every extra argument, so an absent error read "undefined".
        LogError(`[ScheduledJobEngine] ${message}`, undefined, ...(error === undefined ? [] : [error]));
    }
}
