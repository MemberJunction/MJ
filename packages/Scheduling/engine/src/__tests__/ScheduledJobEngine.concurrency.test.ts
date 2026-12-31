import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const owner = vi.hoisted(() => ({ ID: 'a1111111-1111-4111-8111-111111111111', IsActive: true }));

/** One simulated ScheduledJob database row. */
interface JobRow {
    ID: string;
    Name: string;
    Status: string;
    OwnerUserID: string;
    JobTypeID: string;
    CronExpression: string;
    Timezone: string;
    ConcurrencyMode: string;
    MissedRunPolicy: string;
    StartAt: Date | null;
    EndAt: Date | null;
    MaxRuntimeMinutes: number | null;
    NextRunAt: Date | null;
    LastRunAt: Date | null;
    RunImmediatelyIfNeverRun: boolean;
    RunCount: number;
    SuccessCount: number;
    FailureCount: number;
    LockToken: string | null;
    LockedAt: Date | null;
    LockedByInstance: string | null;
    ExpectedCompletionAt: Date | null;
    NotifyOnSuccess: boolean;
    NotifyOnFailure: boolean;
}

interface JobEntity extends JobRow {
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

interface RunRow {
    ID: string;
    ScheduledJobID: string;
    Status: string;
    QueuedAt: Date | null;
    StartedAt: Date | null;
    CompletedAt: Date | null;
    Success: boolean;
    ErrorMessage: string | null;
}

interface RunEntity extends RunRow {
    ExecutedByUserID: string;
    Details: string | null;
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

interface HeldRun {
    Started: Promise<void>;
    Finish: (success?: boolean) => void;
}

const sim = await vi.hoisted(async () => {
    const { Subject } = await import('rxjs');
    const jobsChanged = new Subject<void>();

    const jobRows = new Map<string, JobRow>();
    const runRows = new Map<string, RunRow>();
    const sprocLog: Array<{ Sproc: string; JobID: string; LockTokenAtCall: string | null }> = [];
    const jobSaves: string[] = [];
    const executions = new Map<string, number>();
    const heldRuns: Array<{ MarkStarted: () => void; Outcome: Promise<{ Success: boolean }> }> = [];

    const hooks: {
        BeforeConfig?: () => Promise<void>;
        BeforeAcquireLock?: () => Promise<void>;
        ThrowOnAcquireLock?: boolean;
        BeforeSweepReads?: () => Promise<void>;
        BeforeRunRead?: () => Promise<void>;
        BeforePermissionProbe?: () => Promise<void>;
        DriverMissing?: boolean;
    } = {};

    let runSeq = 0;

    const copyRow = (source: JobRow): JobRow => ({
        ID: source.ID,
        Name: source.Name,
        Status: source.Status,
        OwnerUserID: source.OwnerUserID,
        JobTypeID: source.JobTypeID,
        CronExpression: source.CronExpression,
        Timezone: source.Timezone,
        ConcurrencyMode: source.ConcurrencyMode,
        MissedRunPolicy: source.MissedRunPolicy,
        StartAt: source.StartAt,
        EndAt: source.EndAt,
        MaxRuntimeMinutes: source.MaxRuntimeMinutes,
        NextRunAt: source.NextRunAt,
        LastRunAt: source.LastRunAt,
        RunImmediatelyIfNeverRun: source.RunImmediatelyIfNeverRun,
        RunCount: source.RunCount,
        SuccessCount: source.SuccessCount,
        FailureCount: source.FailureCount,
        LockToken: source.LockToken,
        LockedAt: source.LockedAt,
        LockedByInstance: source.LockedByInstance,
        ExpectedCompletionAt: source.ExpectedCompletionAt,
        NotifyOnSuccess: source.NotifyOnSuccess,
        NotifyOnFailure: source.NotifyOnFailure,
    });

    const base = {
        ScheduledJobs: [] as JobEntity[],
        ScheduledJobTypes: [{ ID: 'type-1', DriverClass: 'TestDriver' }],
        ScheduledJobRuns: [] as RunEntity[],
        ActivePollingInterval: 60_000 as number | null,
        MaxPollingIntervalMs: 60 * 60_000,
        ContextUser: owner,
        RunViewProviderToUse: {},
        JobsChanged$: jobsChanged.asObservable(),
        EmitJobsChanged: () => jobsChanged.next(),
        ProviderToUse: {
            MJCoreSchemaName: '__mj',
            PlatformKey: 'sqlserver',
            Dialect: {
                ProcedureCallSyntax: (schema: string, name: string, params: string[]) =>
                    `EXEC [${schema}].[${name}] ${params.join(', ')}`,
            },
            GetEntityObject: async (): Promise<RunEntity> => newRun(),
            ExecuteSQL: (_sql: string, params: unknown[], options?: { description?: string }) =>
                executeSproc(options?.description ?? '', params),
        },
        Config: async (forceRefresh?: boolean): Promise<boolean> => {
            if (hooks.BeforeConfig) {
                const fn = hooks.BeforeConfig;
                hooks.BeforeConfig = undefined;
                await fn();
            }
            if (forceRefresh || base.ScheduledJobs.length === 0) {
                base.ScheduledJobs = [...jobRows.values()].filter(r => r.Status === 'Active').map(toEntity);
            }
            return true;
        },
        UpdatePollingInterval: (): void => undefined,
        GetJobTypeByName: (): undefined => undefined,
        GetJobTypeByDriverClass: (): undefined => undefined,
        GetJobsByType: (): JobEntity[] => [],
        GetRunsForJob: (): RunEntity[] => [],
    };

    function toEntity(row: JobRow): JobEntity {
        const entity: JobEntity = {
            ...copyRow(row),
            LatestResult: { CompleteMessage: '' },
            // Full-entity Save writes every column (including stale lock columns) and emits JobsChanged$.
            Save: async () => {
                jobSaves.push(entity.ID);
                jobRows.set(entity.ID, copyRow(entity));
                jobsChanged.next();
                return true;
            },
        };
        return entity;
    }

    async function executeSproc(sproc: string, params: unknown[]): Promise<Array<Record<string, unknown>>> {
        const jobId = String(params[0] ?? '');
        const row = jobRows.get(jobId);
        const now = new Date();
        switch (sproc) {
            case 'spAcquireScheduledJobLock': {
                if (hooks.BeforeAcquireLock) {
                    const fn = hooks.BeforeAcquireLock;
                    hooks.BeforeAcquireLock = undefined;
                    await fn();
                }
                if (hooks.ThrowOnAcquireLock) {
                    throw new Error('Simulated DB error acquiring lock');
                }
                sprocLog.push({ Sproc: sproc, JobID: jobId, LockTokenAtCall: row?.LockToken ?? null });
                if (!row) {
                    return [{ Acquired: 0 }];
                }
                const free = !row.LockToken || !row.ExpectedCompletionAt || row.ExpectedCompletionAt < now;
                const dueBefore = params[4] as Date | null;
                const due = !dueBefore || (row.NextRunAt !== null && row.NextRunAt <= dueBefore);
                if (!free || !due) {
                    return [{ Acquired: 0 }];
                }
                row.LockToken = String(params[1]);
                row.LockedAt = now;
                row.LockedByInstance = String(params[2]);
                row.ExpectedCompletionAt = params[3] as Date;
                return [{ Acquired: 1 }];
            }
            case 'spReleaseScheduledJobLockIfTokenMatches': {
                sprocLog.push({ Sproc: sproc, JobID: jobId, LockTokenAtCall: row?.LockToken ?? null });
                if (!row || row.LockToken !== String(params[1])) {
                    return [{ Released: 0 }];
                }
                row.LockToken = null;
                row.LockedAt = null;
                row.LockedByInstance = null;
                row.ExpectedCompletionAt = null;
                return [{ Released: 1 }];
            }
            case 'spSetScheduledJobNextRunAt': {
                sprocLog.push({ Sproc: sproc, JobID: jobId, LockTokenAtCall: row?.LockToken ?? null });
                if (row) {
                    row.NextRunAt = params[1] as Date;
                }
                return [];
            }
            case 'spUpdateScheduledJobStatistics': {
                sprocLog.push({ Sproc: sproc, JobID: jobId, LockTokenAtCall: row?.LockToken ?? null });
                if (row) {
                    row.RunCount++;
                    if (params[1] === 1) {
                        row.SuccessCount++;
                    } else {
                        row.FailureCount++;
                    }
                    row.LastRunAt = params[2] as Date;
                    row.NextRunAt = params[3] as Date;
                }
                return [];
            }
            default:
                if (hooks.BeforePermissionProbe) {
                    const fn = hooks.BeforePermissionProbe;
                    hooks.BeforePermissionProbe = undefined;
                    await fn();
                }
                return [{ permission_name: 'EXECUTE' }];
        }
    }

    function staleLeases(extraFilter: string): Array<{ ID: string; Name: string; ExpectedCompletionAt: Date | null }> {
        const ids = [...(extraFilter.match(/ID IN \(([^)]*)\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(m => m[1]);
        const now = new Date();
        return ids
            .map(id => jobRows.get(id))
            .filter((row): row is JobRow => !!row)
            .filter(row => !row.LockToken || !row.ExpectedCompletionAt || row.ExpectedCompletionAt < now)
            .map(row => ({ ID: row.ID, Name: row.Name, ExpectedCompletionAt: row.ExpectedCompletionAt }));
    }

    function newRun(): RunEntity {
        runSeq++;
        const run: RunEntity = {
            ID: `run-${runSeq}`,
            ScheduledJobID: '',
            ExecutedByUserID: '',
            Status: 'Running',
            QueuedAt: null,
            StartedAt: null,
            CompletedAt: null,
            Success: false,
            ErrorMessage: null,
            Details: null,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                runRows.set(run.ID, {
                    ID: run.ID,
                    ScheduledJobID: run.ScheduledJobID,
                    Status: run.Status,
                    QueuedAt: run.QueuedAt,
                    StartedAt: run.StartedAt,
                    CompletedAt: run.CompletedAt,
                    Success: run.Success,
                    ErrorMessage: run.ErrorMessage,
                });
                return true;
            },
        };
        return run;
    }

    function runningRuns(extraFilter: string): RunEntity[] {
        const jobId = extraFilter.match(/ScheduledJobID='([^']+)'/)?.[1];
        return [...runRows.values()]
            .filter(r => r.ScheduledJobID === jobId && r.Status === 'Running')
            .map(r => {
                const run = newRun();
                Object.assign(run, r, { ID: r.ID });
                return run;
            });
    }

    const plugin = {
        Execute: async (context: { Schedule: { ID: string } }): Promise<{ Success: boolean }> => {
            const jobId = context.Schedule.ID;
            executions.set(jobId, (executions.get(jobId) ?? 0) + 1);
            const held = heldRuns.shift();
            if (!held) {
                return { Success: true };
            }
            held.MarkStarted();
            return held.Outcome;
        },
    };

    return { jobRows, runRows, sprocLog, jobSaves, executions, heldRuns, hooks, base, plugin, staleLeases, runningRuns, newRun };
});

vi.mock('os', () => ({
    default: { hostname: () => 'test-host' },
    hostname: () => 'test-host',
}));

vi.mock('@memberjunction/core', () => ({
    UserInfo: class UserInfo { ID = owner.ID; IsActive = owner.IsActive; },
    IMetadataProvider: class {},
    Metadata: class {
        async GetEntityObject(): Promise<RunEntity> {
            return sim.newRun();
        }
    },
    RunView: class {
        async RunView(params: { EntityName: string; ExtraFilter?: string }): Promise<{ Success: boolean; Results: unknown[]; TotalRowCount?: number }> {
            if (params.EntityName === 'MJ: Scheduled Jobs') {
                if (sim.hooks.BeforeSweepReads) {
                    const fn = sim.hooks.BeforeSweepReads;
                    sim.hooks.BeforeSweepReads = undefined;
                    await fn();
                }
                if (params.ExtraFilter) {
                    return { Success: true, Results: sim.staleLeases(params.ExtraFilter) };
                }
                return { Success: true, Results: [], TotalRowCount: sim.jobRows.size };
            }
            if (params.EntityName === 'MJ: Scheduled Job Runs') {
                if (sim.hooks.BeforeRunRead) {
                    const fn = sim.hooks.BeforeRunRead;
                    sim.hooks.BeforeRunRead = undefined;
                    await fn();
                }
                return { Success: true, Results: sim.runningRuns(params.ExtraFilter ?? '') };
            }
            return { Success: true, Results: [] };
        }
    },
    RLSSessionContext: {
        Instance: {
            RunWithUser: <T>(_user: object | null | undefined, fn: () => T): T => fn(),
        },
    },
    LogError: (): void => undefined,
    LogStatusEx: (): void => undefined,
    IsVerboseLoggingEnabled: (): boolean => false,
    LocalCacheManager: {
        Instance: {
            IsInitialized: false,
            InvalidateEntityCaches: async (): Promise<void> => undefined,
        },
    },
    ValidationResult: class { Success = true; Errors: unknown[] = []; },
    ValidationErrorInfo: class {},
    ValidationErrorType: { Failure: 'Failure', Warning: 'Warning' },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobRunEntity: class {},
    MJScheduledJobTypeEntity: class {},
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const { IsValidUUID, ToEpochMs, UUIDMap, UUIDSet } = await importOriginal<typeof import('@memberjunction/global')>();
    const singletons: Record<string, unknown> = {};
    class BaseSingleton<T> {
        protected static getInstance<T>(this: new () => T): T {
            if (!singletons[this.name]) {
                singletons[this.name] = new this();
            }
            return singletons[this.name] as T;
        }
    }
    return {
        BaseSingleton,
        IsValidUUID,
        ToEpochMs,
        UUIDMap,
        UUIDSet,
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    GetRegistration: () => (sim.hooks.DriverMissing ? null : {}),
                    TryCreateInstance: () => ({ Resolved: true, Instance: sim.plugin }),
                    DescribeMissingRegistration: () => 'not registered',
                },
            },
        },
        RegisterClass: () => (target: unknown) => target,
        RequiresSubclass: () => (target: unknown) => target,
        UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
    };
});

vi.mock('@memberjunction/scheduling-base-types', () => ({
    ScheduledJobResult: class {},
    NotificationChannel: {},
}));

vi.mock('@memberjunction/scheduling-engine-base', () => ({
    SchedulingEngineBase: { get Instance() { return sim.base; } },
}));

vi.mock('../NotificationManager', () => ({
    NotificationManager: { SendScheduledJobNotification: async (): Promise<void> => undefined },
}));

import { SchedulingEngine } from '../ScheduledJobEngine';
import type { UserInfo } from '@memberjunction/core';

interface EngineInternals {
    inflightJobPromises: Map<string, Promise<unknown>>;
    acceptingDispatches: boolean;
    isPolling: boolean;
    pollingTimer?: NodeJS.Timeout;
    _jobsChangedSubscription?: { unsubscribe: () => void };
    _pollingContextUser?: UserInfo;
    _lastReconcileAt: number;
    _jobTableSnapshot?: unknown;
}

const HOUR_MS = 60 * 60 * 1000;
const user = owner as UserInfo;
const engine = (): SchedulingEngine => SchedulingEngine.Instance;
const internals = (): EngineInternals => SchedulingEngine.Instance as unknown as EngineInternals;

async function seedJob(overrides: Partial<JobRow> = {}): Promise<string> {
    const id = `job-${sim.jobRows.size + 1}`;
    sim.jobRows.set(id, {
        ID: id,
        Name: `Job ${id}`,
        Status: 'Active',
        OwnerUserID: owner.ID,
        JobTypeID: 'type-1',
        CronExpression: '0 * * * *',
        Timezone: 'UTC',
        ConcurrencyMode: 'Skip',
        MissedRunPolicy: 'RunOnce',
        StartAt: null,
        EndAt: null,
        MaxRuntimeMinutes: null,
        NextRunAt: new Date(Date.now() - 1000),
        LastRunAt: null,
        RunImmediatelyIfNeverRun: false,
        RunCount: 0,
        SuccessCount: 0,
        FailureCount: 0,
        LockToken: null,
        LockedAt: null,
        LockedByInstance: null,
        ExpectedCompletionAt: null,
        NotifyOnSuccess: false,
        NotifyOnFailure: false,
        ...overrides,
    });
    await sim.base.Config(true);
    return id;
}

function holdNextRun(): HeldRun {
    let markStarted: () => void = () => undefined;
    let finish: (outcome: { Success: boolean }) => void = () => undefined;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const outcome = new Promise<{ Success: boolean }>(resolve => { finish = resolve; });
    sim.heldRuns.push({ MarkStarted: markStarted, Outcome: outcome });
    return { Started: started, Finish: (success = true) => finish({ Success: success }) };
}

function row(jobId: string): JobRow {
    const r = sim.jobRows.get(jobId);
    if (!r) throw new Error(`No row for ${jobId}`);
    return r;
}

function liveEntry(jobId: string): JobEntity {
    const entry = sim.base.ScheduledJobs.find(j => j.ID === jobId);
    if (!entry) throw new Error(`No live entry for ${jobId}`);
    return entry;
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
}

beforeEach(async () => {
    vi.restoreAllMocks();
    sim.jobRows.clear();
    sim.runRows.clear();
    sim.sprocLog.length = 0;
    sim.jobSaves.length = 0;
    sim.executions.clear();
    sim.heldRuns.length = 0;
    sim.hooks.BeforeConfig = undefined;
    sim.hooks.BeforeAcquireLock = undefined;
    sim.hooks.ThrowOnAcquireLock = false;
    sim.hooks.BeforeSweepReads = undefined;
    sim.hooks.BeforeRunRead = undefined;
    sim.hooks.BeforePermissionProbe = undefined;
    sim.hooks.DriverMissing = false;
    sim.base.ScheduledJobs = [];
    sim.base.ActivePollingInterval = 60_000;

    const state = internals();
    if (state.pollingTimer) {
        clearTimeout(state.pollingTimer);
        state.pollingTimer = undefined;
    }
    state._jobsChangedSubscription?.unsubscribe();
    state._jobsChangedSubscription = undefined;
    state._pollingContextUser = undefined;
    state._lastReconcileAt = 0;
    state._jobTableSnapshot = undefined;
    state.inflightJobPromises.clear();
    state.isPolling = false;
    state.acceptingDispatches = true;

    engine().JobReconcileIntervalMs = 0;
    engine().MaxConcurrentJobs = 5;
    engine().LeaseTimeoutMs = 10 * 60 * 1000;
});

afterEach(async () => {
    await engine().StopPolling({ waitForInflight: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
});

// ============================================================================
// S1: skipMissedRuns lock safety and targeted NextRunAt persistence
// ============================================================================

describe('S1: skipMissedRuns does not clobber live locks or call full-entity Save', () => {
    it('returns without advancing or clobbering the DB lock when another holder owns the lock', async () => {
        const missedNextRun = new Date(Date.now() - 3 * HOUR_MS);
        const id = await seedJob({
            ConcurrencyMode: 'Skip',
            MissedRunPolicy: 'Skip',
            NextRunAt: missedNextRun,
        });

        // Another server acquires the lock in the DB; this process's cached entity still has LockToken=null.
        const remoteExpiry = new Date(Date.now() + 10 * 60 * 1000);
        row(id).LockToken = 'remote-holder-token';
        row(id).LockedByInstance = 'other-server-99';
        row(id).ExpectedCompletionAt = remoteExpiry;
        expect(liveEntry(id).LockToken).toBeNull();

        await engine().DispatchScheduledJobs(user);

        expect(sim.jobSaves).toEqual([]);
        expect(sim.sprocLog.filter(c => c.Sproc === 'spSetScheduledJobNextRunAt')).toEqual([]);
        expect(row(id).LockToken).toBe('remote-holder-token');
        expect(row(id).LockedByInstance).toBe('other-server-99');
        expect(row(id).ExpectedCompletionAt).toEqual(remoteExpiry);
        expect(row(id).NextRunAt).toEqual(missedNextRun);
        expect(liveEntry(id).NextRunAt).toEqual(missedNextRun);
    });

    it('holds the lock while advancing NextRunAt via spSetScheduledJobNextRunAt and never calls job.Save()', async () => {
        const id = await seedJob({
            ConcurrencyMode: 'Skip',
            MissedRunPolicy: 'Skip',
            NextRunAt: new Date(Date.now() - 3 * HOUR_MS),
        });

        await engine().DispatchScheduledJobs(user);

        expect(sim.jobSaves).toEqual([]);

        const jobSprocs = sim.sprocLog.filter(c => c.JobID === id);
        expect(jobSprocs.map(c => c.Sproc)).toEqual([
            'spAcquireScheduledJobLock',
            'spSetScheduledJobNextRunAt',
            'spReleaseScheduledJobLockIfTokenMatches',
        ]);
        // Lock must still be held during spSetScheduledJobNextRunAt to prevent TOCTOU races.
        expect(jobSprocs[1].LockTokenAtCall).not.toBeNull();
        expect(row(id).LockToken).toBeNull();
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(liveEntry(id).NextRunAt).toEqual(row(id).NextRunAt);
    });

    it('advances Concurrent-mode jobs via spSetScheduledJobNextRunAt without calling job.Save() or acquiring a lock', async () => {
        const id = await seedJob({
            ConcurrencyMode: 'Concurrent',
            MissedRunPolicy: 'Skip',
            NextRunAt: new Date(Date.now() - 3 * HOUR_MS),
        });

        await engine().DispatchScheduledJobs(user);

        expect(sim.jobSaves).toEqual([]);
        const jobSprocs = sim.sprocLog.filter(c => c.JobID === id);
        expect(jobSprocs.map(c => c.Sproc)).toEqual(['spSetScheduledJobNextRunAt']);
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(liveEntry(id).NextRunAt).toEqual(row(id).NextRunAt);
    });

    it('does not advance NextRunAt when tryAcquireLock throws', async () => {
        const missedNextRun = new Date(Date.now() - 3 * HOUR_MS);
        const id = await seedJob({
            ConcurrencyMode: 'Skip',
            MissedRunPolicy: 'Skip',
            NextRunAt: missedNextRun,
        });
        sim.hooks.ThrowOnAcquireLock = true;

        await expect(engine().DispatchScheduledJobs(user)).resolves.toBeDefined();

        expect(sim.jobSaves).toEqual([]);
        expect(sim.sprocLog.filter(c => c.Sproc === 'spSetScheduledJobNextRunAt')).toEqual([]);
        expect(row(id).NextRunAt).toEqual(missedNextRun);
    });
});

// ============================================================================
// S2: Re-entrant StartPolling must not leak a duplicate polling loop
// ============================================================================

describe('S2: StartPolling re-entrancy guard prevents duplicate polling timers', () => {
    it('does not leak a second polling loop when initializeNextRunTimes emits JobsChanged$ mid-startup', async () => {
        vi.useFakeTimers();
        await seedJob({ NextRunAt: null });

        const dispatchSpy = vi.spyOn(engine(), 'DispatchScheduledJobs').mockResolvedValue({
            swept: 0,
            dispatched: 0,
            lockedOut: 0,
            skippedAtCapacity: 0,
        });

        await engine().StartPolling(user);
        await flushMicrotasks();

        // Advance one polling interval: exactly one poll loop must tick.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);

        // Stop polling and advance another interval: no leaked timer may fire.
        await engine().StopPolling();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
    });

    it('coalesces concurrent StartPolling calls into a single polling loop', async () => {
        vi.useFakeTimers();
        await seedJob({ NextRunAt: new Date(Date.now() + HOUR_MS) });

        let releaseConfig!: () => void;
        sim.hooks.BeforeConfig = () => new Promise<void>(resolve => { releaseConfig = resolve; });

        const dispatchSpy = vi.spyOn(engine(), 'DispatchScheduledJobs').mockResolvedValue({
            swept: 0,
            dispatched: 0,
            lockedOut: 0,
            skippedAtCapacity: 0,
        });

        const p1 = engine().StartPolling(user);
        const p2 = engine().StartPolling(user);
        releaseConfig();
        await Promise.all([p1, p2]);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);

        await engine().StopPolling();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
    });
});

// ============================================================================
// S3: StopPolling({ waitForInflight: true }) shutdown drain across awaits
// ============================================================================

describe('S3: StopPolling({ waitForInflight: true }) drains active dispatches and in-flight jobs safely', () => {
    it('does not launch a job and releases its lock when StopPolling runs during tryAcquireLock', async () => {
        const id = await seedJob();
        internals().isPolling = true;
        internals().acceptingDispatches = true;

        let markInAcquire!: () => void;
        const enteredAcquire = new Promise<void>(resolve => { markInAcquire = resolve; });
        let releaseAcquire!: () => void;
        sim.hooks.BeforeAcquireLock = () => {
            markInAcquire();
            return new Promise<void>(resolve => { releaseAcquire = resolve; });
        };

        const dispatchPromise = engine().DispatchScheduledJobs(user);
        await enteredAcquire;

        let stopSettled = false;
        const stopPromise = engine().StopPolling({ waitForInflight: true }).then(() => {
            stopSettled = true;
        });

        await flushMicrotasks();
        expect(stopSettled).toBe(false);

        releaseAcquire();
        const [dispatchResult] = await Promise.all([dispatchPromise, stopPromise]);

        expect(stopSettled).toBe(true);
        expect(dispatchResult.dispatched).toBe(0);
        expect(sim.executions.get(id)).toBeUndefined();
        expect(internals().inflightJobPromises.size).toBe(0);
        expect(row(id).LockToken).toBeNull();
        expect(sim.sprocLog.filter(c => c.Sproc === 'spReleaseScheduledJobLockIfTokenMatches' && c.JobID === id)).toHaveLength(1);
    });

    it('does not launch a job and releases its lock when StopPolling runs during recoverRunOfDeadHolder', async () => {
        const id = await seedJob();
        internals().isPolling = true;
        internals().acceptingDispatches = true;

        let markInRunRead!: () => void;
        const enteredRunRead = new Promise<void>(resolve => { markInRunRead = resolve; });
        let releaseRunRead!: () => void;
        sim.hooks.BeforeRunRead = () => {
            markInRunRead();
            return new Promise<void>(resolve => { releaseRunRead = resolve; });
        };

        const dispatchPromise = engine().DispatchScheduledJobs(user);
        await enteredRunRead;

        let stopSettled = false;
        const stopPromise = engine().StopPolling({ waitForInflight: true }).then(() => {
            stopSettled = true;
        });

        await flushMicrotasks();
        expect(stopSettled).toBe(false);

        releaseRunRead();
        const [dispatchResult] = await Promise.all([dispatchPromise, stopPromise]);

        expect(stopSettled).toBe(true);
        expect(dispatchResult.dispatched).toBe(0);
        expect(sim.executions.get(id)).toBeUndefined();
        expect(internals().inflightJobPromises.size).toBe(0);
        expect(row(id).LockToken).toBeNull();
        expect(sim.sprocLog.filter(c => c.Sproc === 'spReleaseScheduledJobLockIfTokenMatches' && c.JobID === id)).toHaveLength(1);
    });

    it('still waits for in-flight jobs when isPolling was already set to false by a prior StopPolling()', async () => {
        await seedJob();
        internals().isPolling = true;
        internals().acceptingDispatches = true;

        const run = holdNextRun();
        await engine().DispatchScheduledJobs(user);
        await run.Started;

        // First non-waiting stop flips isPolling=false while the job is still running.
        await engine().StopPolling();
        expect(engine().IsPolling).toBe(false);
        expect(internals().inflightJobPromises.size).toBe(1);

        // Shutdown drain must still wait for the in-flight job to settle.
        let drainSettled = false;
        const drainPromise = engine().StopPolling({ waitForInflight: true }).then(() => {
            drainSettled = true;
        });

        await flushMicrotasks();
        expect(drainSettled).toBe(false);

        run.Finish(true);
        await drainPromise;
        expect(drainSettled).toBe(true);
        expect(internals().inflightJobPromises.size).toBe(0);
    });

    it('does not dispatch due jobs when StopPolling runs during sweepStaleInflightJobs', async () => {
        const jobA = await seedJob();
        const jobB = await seedJob();
        internals().isPolling = true;
        internals().acceptingDispatches = true;

        // Dispatch jobA first so inflightJobPromises is non-empty and sweepStaleInflightJobs queries the DB.
        const runA = holdNextRun();
        // Keep jobB not yet due for the first tick.
        row(jobB).NextRunAt = new Date(Date.now() + HOUR_MS);
        liveEntry(jobB).NextRunAt = row(jobB).NextRunAt;

        await engine().DispatchScheduledJobs(user);
        await runA.Started;

        // Make jobB due on the second tick, and pause inside sweepStaleInflightJobs.
        row(jobB).NextRunAt = new Date(Date.now() - 1000);
        liveEntry(jobB).NextRunAt = row(jobB).NextRunAt;

        let markInSweep!: () => void;
        const enteredSweep = new Promise<void>(resolve => { markInSweep = resolve; });
        let releaseSweep!: () => void;
        sim.hooks.BeforeSweepReads = () => {
            markInSweep();
            return new Promise<void>(resolve => { releaseSweep = resolve; });
        };

        const dispatchPromise = engine().DispatchScheduledJobs(user);
        await enteredSweep;

        const stopPromise = engine().StopPolling({ waitForInflight: true });
        releaseSweep();
        runA.Finish(true);

        const [dispatchResult] = await Promise.all([dispatchPromise, stopPromise]);

        expect(dispatchResult.dispatched).toBe(0);
        expect(sim.executions.get(jobB)).toBeUndefined();
        expect(internals().inflightJobPromises.size).toBe(0);
    });
});

// ============================================================================
// S4: StopPolling during startup
// ============================================================================

/** Pause the next call of a simulator hook; resolves Entered once the engine reaches it. */
function pauseAt(hook: 'BeforeConfig' | 'BeforePermissionProbe' | 'BeforeSweepReads' | 'BeforeAcquireLock'): { Entered: Promise<void>; Release: () => void } {
    let markEntered: () => void = () => undefined;
    let release: () => void = () => undefined;
    const entered = new Promise<void>(resolve => { markEntered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    sim.hooks[hook] = () => {
        markEntered();
        return gate;
    };
    return { Entered: entered, Release: release };
}

describe('S4: StopPolling during startup', () => {
    it('starts polling when StartPolling is called after a stop that cancelled an unfinished startup', async () => {
        await seedJob({ NextRunAt: new Date(Date.now() + HOUR_MS) });
        const config = pauseAt('BeforeConfig');

        const cancelled = engine().StartPolling(user);
        await config.Entered;
        await engine().StopPolling({ waitForInflight: true });
        const restarted = engine().StartPolling(user);
        config.Release();
        await Promise.all([cancelled, restarted]);

        expect(engine().IsPolling).toBe(true);
        expect(internals().acceptingDispatches).toBe(true);
    });

    it('does not listen for job changes or restart after a shutdown that ran while startup was loading', async () => {
        const id = await seedJob({ NextRunAt: null });
        const config = pauseAt('BeforeConfig');

        const startup = engine().StartPolling(user);
        await config.Entered;
        await engine().StopPolling({ waitForInflight: true });
        config.Release();
        await startup;
        sim.base.EmitJobsChanged();
        await flushMicrotasks();

        expect(internals()._jobsChangedSubscription).toBeUndefined();
        expect(engine().IsPolling).toBe(false);
        expect(row(id).NextRunAt).toBeNull();
    });

    it('does not restart when a job-change reaction is still running at shutdown', async () => {
        await seedJob({ NextRunAt: new Date(Date.now() + HOUR_MS) });
        await engine().StartPolling(user);

        sim.base.EmitJobsChanged();
        await engine().StopPolling({ waitForInflight: true });
        await flushMicrotasks();

        expect(engine().IsPolling).toBe(false);
    });

    it('seeds NextRunAt for a job activated after startup has initialized the others', async () => {
        await seedJob({ NextRunAt: new Date(Date.now() + HOUR_MS) });
        const probe = pauseAt('BeforePermissionProbe');

        const startup = engine().StartPolling(user);
        await probe.Entered;
        const activated = await seedJob({ NextRunAt: null });
        sim.base.EmitJobsChanged();
        await flushMicrotasks();
        probe.Release();
        await startup;

        expect(row(activated).NextRunAt).not.toBeNull();
        expect(liveEntry(activated).NextRunAt).toEqual(row(activated).NextRunAt);
    });
});

describe('S5: missing-driver records during shutdown', () => {
    it('does not lock a job to record its missing driver once shutdown has begun', async () => {
        await seedJob({ NextRunAt: new Date(Date.now() - 1000) });
        const lock = pauseAt('BeforeAcquireLock');
        const dispatch = engine().DispatchScheduledJobs(user);
        await lock.Entered;

        const abandoned = await seedJob({ NextRunAt: new Date(Date.now() - 24 * HOUR_MS) });
        sim.hooks.DriverMissing = true;
        const stop = engine().StopPolling({ waitForInflight: true });
        lock.Release();
        await Promise.all([dispatch, stop]);

        expect(sim.sprocLog.filter(c => c.JobID === abandoned)).toEqual([]);
        expect(sim.runRows.size).toBe(0);
    });
});
