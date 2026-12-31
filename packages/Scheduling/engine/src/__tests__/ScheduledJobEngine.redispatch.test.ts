/**
 * A scheduled job that is running is never dispatched again by the process running it.
 *
 * Reported on a production tenant (MJ 6.1.6): a nightly integration sync started a second run 9 s
 * after the first one finished, and that duplicate was then dispatched again every lease interval.
 * Three gaps in the engine combine to do it:
 *
 *   1. Any ScheduledJob save during a run (`advancePastMissedRuns`, a schedule toggle,
 *      `expireFinishedJobs`) fires OnJobChanged → Config(true), which REPLACES the `ScheduledJobs`
 *      entries with new objects read from the database — still carrying the run's pre-run
 *      `NextRunAt`. The dispatch loop then treats the running job as due.
 *   2. `updateJobStatistics` advanced only the object captured at dispatch, so once the run
 *      finished the live entry still read as due and the next tick ran the job again.
 *   3. The lease sweep untracked a hung run without moving `NextRunAt`, so the tick that swept it
 *      dispatched it again straight away, and again every lease interval after that.
 *
 * The harness models the database instead of queueing canned sproc results: the lock sprocs, the
 * stats sproc and the sweep's lease query all read and write one row per job, and Config(true)
 * rebuilds `ScheduledJobs` from those rows as new objects, the way the base engine's reload does.
 * So "the live entry is no longer the object the run holds" follows from the scenario rather than
 * being set up by hand.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const owner = vi.hoisted(() => ({ ID: 'a1111111-1111-4111-8111-111111111111', IsActive: true }));

// ---------------------------------------------------------------------------
// The simulated database and engine surroundings
// ---------------------------------------------------------------------------

/** One `__mj.ScheduledJob` row: the columns the engine reads or the sprocs write. */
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

/** A job entity as the engine holds it in `ScheduledJobs`. */
interface JobEntity extends JobRow {
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

/** One `__mj.ScheduledJobRun` row. */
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

/** A run the test holds open until it calls `Finish`. */
interface HeldRun {
    Started: Promise<void>;
    Finish: (success?: boolean) => void;
}

const sim = vi.hoisted(() => {
    const jobRows = new Map<string, JobRow>();
    const runRows = new Map<string, RunRow>();
    /** Every lock-sproc call, in order. */
    const lockCalls: Array<{ Sproc: string; JobID: string }> = [];
    /** Job IDs whose entity was saved in full (BaseEntity.Save), in order. */
    const jobSaves: string[] = [];
    /** Plugin Execute calls per job ID. */
    const executions = new Map<string, number>();
    /** Runs the next Execute calls will hold open, in order; an Execute with none queued succeeds at once. */
    const heldRuns: Array<{ MarkStarted: () => void; Outcome: Promise<{ Success: boolean }> }> = [];
    const hooks: {
        /** Awaited inside the sweep's lease query before it reads the rows. */
        BeforeSweepReads?: () => Promise<void>;
        /** While set, the lock release waits for it — a release still in flight. */
        HoldRelease?: Promise<void>;
        /** While true, the statistics sproc fails (a lost connection, a deadlock victim). */
        FailStatsSproc?: boolean;
        /** While true, a read of `MJ: Scheduled Job Runs` throws instead of returning a result. */
        ThrowOnRunRead?: boolean;
        /** One-shot: awaited inside the next read of `MJ: Scheduled Job Runs`. */
        BeforeRunRead?: () => Promise<void>;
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
        ContextUser: owner,
        RunViewProviderToUse: {},
        ProviderToUse: {
            GetEntityObject: async (): Promise<RunEntity> => newRun(),
            MJCoreSchemaName: '__mj',
            PlatformKey: 'sqlserver',
            Dialect: {
                ProcedureCallSyntax: (schema: string, name: string, params: string[]) =>
                    `EXEC [${schema}].[${name}] ${params.join(', ')}`,
            },
            ExecuteSQL: (_sql: string, params: unknown[], options: { description?: string }) =>
                executeSproc(options?.description ?? '', params),
        },
        /** Config(true) is the reload a ScheduledJob save triggers: new objects, read from the rows. */
        Config: async (forceRefresh?: boolean): Promise<boolean> => {
            if (forceRefresh) {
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
            // A full-entity save writes every column back, lock columns included, and then reloads
            // the job list, as MJScheduledJobEntityExtended.Save does.
            Save: async () => {
                jobSaves.push(entity.ID);
                jobRows.set(entity.ID, copyRow(entity));
                await base.Config(true);
                return true;
            },
        };
        return entity;
    }

    async function executeSproc(sproc: string, params: unknown[]): Promise<Array<Record<string, unknown>>> {
        const jobId = String(params[0]);
        const row = jobRows.get(jobId);
        const now = new Date();
        switch (sproc) {
            case 'spAcquireScheduledJobLock': {
                lockCalls.push({ Sproc: sproc, JobID: jobId });
                if (!row) {
                    return [{ Acquired: 0 }];
                }
                const free = !row.LockToken || !row.ExpectedCompletionAt || row.ExpectedCompletionAt < now;
                if (!free) {
                    return [{ Acquired: 0 }];
                }
                row.LockToken = String(params[1]);
                row.LockedAt = now;
                row.LockedByInstance = String(params[2]);
                row.ExpectedCompletionAt = params[3] as Date;
                return [{ Acquired: 1 }];
            }
            case 'spReleaseScheduledJobLockIfTokenMatches': {
                lockCalls.push({ Sproc: sproc, JobID: jobId });
                if (hooks.HoldRelease) {
                    await hooks.HoldRelease;
                }
                if (!row || row.LockToken !== String(params[1])) {
                    return [{ Released: 0 }];
                }
                row.LockToken = null;
                row.LockedAt = null;
                row.LockedByInstance = null;
                row.ExpectedCompletionAt = null;
                return [{ Released: 1 }];
            }
            case 'spUpdateScheduledJobStatistics': {
                if (hooks.FailStatsSproc) {
                    throw new Error('Transaction was deadlocked and has been chosen as the deadlock victim');
                }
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
                // The startup permission probe and anything else: answer "granted".
                return [{ permission_name: 'EXECUTE' }];
        }
    }

    /** The sweep's query: tracked jobs whose lock is gone or whose lease has run out. */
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

    /** The sweep's orphan cleanup query: a job's runs still marked Running, as fresh objects. */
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

    /** For each read of `MJ: Scheduled Job Runs`, whether it bypassed the server cache. */
    const runReadBypassedCache: boolean[] = [];

    return { jobRows, runRows, lockCalls, jobSaves, executions, heldRuns, hooks, base, plugin, staleLeases, runningRuns, newRun, runReadBypassedCache };
});

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('os', () => ({
    default: { hostname: () => 'test-host' },
    hostname: () => 'test-host',
}));

vi.mock('@memberjunction/core', () => ({
    UserInfo: class UserInfo { ID = owner.ID; IsActive = owner.IsActive; },
    IMetadataProvider: class {},
    Metadata: class {},
    RunView: class {
        async RunView(params: { EntityName: string; ExtraFilter?: string; BypassCache?: boolean }): Promise<{ Success: boolean; Results: unknown[] }> {
            if (params.EntityName === 'MJ: Scheduled Jobs') {
                if (sim.hooks.BeforeSweepReads) {
                    await sim.hooks.BeforeSweepReads();
                }
                return { Success: true, Results: sim.staleLeases(params.ExtraFilter ?? '') };
            }
            if (params.EntityName === 'MJ: Scheduled Job Runs') {
                sim.runReadBypassedCache.push(params.BypassCache === true);
                if (sim.hooks.ThrowOnRunRead) {
                    throw new Error('Connection lost');
                }
                const beforeRead = sim.hooks.BeforeRunRead;
                if (beforeRead) {
                    sim.hooks.BeforeRunRead = undefined;
                    await beforeRead();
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
    // CronExpressionHelper (used for real here) imports these for its validator.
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
    const { IsValidUUID, ToEpochMs, UUIDSet, UUIDMap, RequiresSubclass } = await importOriginal<typeof import('@memberjunction/global')>();
    const { FakeClassFactory } = await import('./fakeClassFactory');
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
        UUIDSet,
        UUIDMap,
        RequiresSubclass,
        MJGlobal: { Instance: { ClassFactory: FakeClassFactory(() => sim.plugin) } },
        RegisterClass: () => (target: unknown) => target,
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The engine's private state these tests drive or inspect. */
interface EngineInternals {
    inflightJobPromises: Map<string, Promise<unknown>>;
    acceptingDispatches: boolean;
    isPolling: boolean;
}

const HOUR_MS = 60 * 60 * 1000;
const user = owner as UserInfo;
const engine = (): SchedulingEngine => SchedulingEngine.Instance;
const internals = (): EngineInternals => SchedulingEngine.Instance as unknown as EngineInternals;

/** Add a job row that is due now (an hourly job whose NextRunAt passed a second ago) and load it. */
async function seedJob(overrides: Partial<JobRow> = {}): Promise<string> {
    const id = `job-${sim.jobRows.size + 1}`;
    sim.jobRows.set(id, {
        ID: id,
        Name: `Nightly sync ${id}`,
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

/** Hold the next plugin Execute open until the test finishes it. */
function holdNextRun(): HeldRun {
    let markStarted: () => void = () => undefined;
    let finish: (outcome: { Success: boolean }) => void = () => undefined;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const outcome = new Promise<{ Success: boolean }>(resolve => { finish = resolve; });
    sim.heldRuns.push({ MarkStarted: markStarted, Outcome: outcome });
    return { Started: started, Finish: (success = true) => finish({ Success: success }) };
}

/** Let every pending promise reaction run, including the dispatch's untracking `.finally`. */
async function drain(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

/** The entry the dispatch loop will look at for this job. */
function liveEntry(jobId: string): JobEntity {
    const entry = sim.base.ScheduledJobs.find(j => j.ID === jobId);
    if (!entry) {
        throw new Error(`No live entry for ${jobId}`);
    }
    return entry;
}

function row(jobId: string): JobRow {
    const r = sim.jobRows.get(jobId);
    if (!r) {
        throw new Error(`No row for ${jobId}`);
    }
    return r;
}

/** The DB's view of time passing past the lease this run took. */
function expireLease(jobId: string): void {
    row(jobId).ExpectedCompletionAt = new Date(Date.now() - 1000);
}

const acquireAttempts = (jobId: string): number =>
    sim.lockCalls.filter(c => c.Sproc === 'spAcquireScheduledJobLock' && c.JobID === jobId).length;
const queuedRuns = (jobId: string): RunRow[] =>
    [...sim.runRows.values()].filter(r => r.ScheduledJobID === jobId && r.QueuedAt !== null);
const stats = (j: JobRow) => ({
    RunCount: j.RunCount,
    SuccessCount: j.SuccessCount,
    FailureCount: j.FailureCount,
    LastRunAt: j.LastRunAt?.getTime() ?? null,
    NextRunAt: j.NextRunAt?.getTime() ?? null,
});

beforeEach(() => {
    sim.jobRows.clear();
    sim.runRows.clear();
    sim.lockCalls.length = 0;
    sim.jobSaves.length = 0;
    sim.executions.clear();
    sim.heldRuns.length = 0;
    sim.runReadBypassedCache.length = 0;
    sim.hooks.BeforeSweepReads = undefined;
    sim.hooks.HoldRelease = undefined;
    sim.hooks.FailStatsSproc = false;
    sim.hooks.ThrowOnRunRead = false;
    sim.hooks.BeforeRunRead = undefined;
    sim.base.ScheduledJobs = [];

    const state = internals();
    state.inflightJobPromises.clear();
    state.acceptingDispatches = true;
    // A live poller: OnJobChanged then only reloads, as it does mid-run in production, instead of
    // starting a poll loop of its own.
    state.isPolling = true;
    engine().MaxConcurrentJobs = 5;
    engine().LeaseTimeoutMs = 10 * 60 * 1000;
});

afterEach(() => {
    internals().isPolling = false;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('a mid-run reload (OnJobChanged → Config(true)) brings back the pre-run NextRunAt', () => {
    it('does not make the next tick contend for the running job\'s lock or queue a run behind it', async () => {
        const id = await seedJob({ ConcurrencyMode: 'Queue' });
        const run = holdNextRun();

        const first = await engine().DispatchScheduledJobs(user);
        expect(first.dispatched).toBe(1);
        await run.Started;
        const dispatchedEntry = liveEntry(id);

        // A ScheduledJob save anywhere in the process reloads the list while the run is going.
        await engine().OnJobChanged(user);
        expect(liveEntry(id)).not.toBe(dispatchedEntry);
        expect(liveEntry(id).NextRunAt!.getTime()).toBeLessThanOrEqual(Date.now());

        const second = await engine().DispatchScheduledJobs(user);

        expect(second).toEqual({ swept: 0, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 });
        expect(acquireAttempts(id)).toBe(1);
        expect(queuedRuns(id)).toEqual([]);
        expect(sim.executions.get(id)).toBe(1);

        run.Finish();
        await drain();
    });

    it('does not save the running job\'s row as a "missed run" when the run outlasts its next occurrence', async () => {
        const id = await seedJob({ MissedRunPolicy: 'Skip' });
        const run = holdNextRun();

        await engine().DispatchScheduledJobs(user);
        await run.Started;
        await engine().OnJobChanged(user);

        // Two hours later the run is still going; its hourly occurrence has come and gone.
        const later = new Date(Date.now() + 2 * HOUR_MS);
        const tick = await engine().DispatchScheduledJobs(user, later);

        expect(sim.jobSaves).not.toContain(id);
        expect(tick).toEqual({ swept: 0, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 });
        expect(sim.executions.get(id)).toBe(1);

        run.Finish();
        await drain();
    });
});

describe('a run that finishes after a mid-run reload', () => {
    it('leaves the live entry carrying the advanced NextRunAt and stats, so the next tick does not run it again', async () => {
        const id = await seedJob();
        const run = holdNextRun();

        await engine().DispatchScheduledJobs(user);
        await run.Started;
        const tracked = internals().inflightJobPromises.get(id);
        await engine().OnJobChanged(user);

        run.Finish(true);
        await tracked;
        await drain();
        // Untracked, so it is the entry's NextRunAt — not the in-flight guard — that keeps it idle.
        expect(internals().inflightJobPromises.has(id)).toBe(false);

        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 1, FailureCount: 0 });
        expect(stats(liveEntry(id))).toEqual(stats(row(id)));

        const next = await engine().DispatchScheduledJobs(user);

        expect(next.dispatched).toBe(0);
        expect(acquireAttempts(id)).toBe(1);
        expect(sim.executions.get(id)).toBe(1);
    });
});

describe('a hung run reclaimed by the lease sweep', () => {
    it.each([
        ['with no reload', false],
        ['after a mid-run reload', true],
    ])('counts as a failed run, moves to its next occurrence, and is not dispatched again (%s)', async (_label, reload) => {
        const id = await seedJob();
        holdNextRun(); // never finished

        await engine().DispatchScheduledJobs(user);
        await drain();
        if (reload) {
            await engine().OnJobChanged(user);
        }
        expireLease(id);

        const sweepTick = await engine().DispatchScheduledJobs(user);

        expect(sweepTick.swept).toBe(1);
        expect(sweepTick.dispatched).toBe(0);
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 0, FailureCount: 1 });
        expect(stats(liveEntry(id))).toEqual(stats(row(id)));

        const following = await engine().DispatchScheduledJobs(user);

        expect(following).toEqual({ swept: 0, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 });
        expect(acquireAttempts(id)).toBe(1);
        expect(sim.executions.get(id)).toBe(1);
    });

    it('is not counted a second time when the hung execution settles later', async () => {
        const id = await seedJob();
        const hung = holdNextRun();

        await engine().DispatchScheduledJobs(user);
        await hung.Started;
        const tracked = internals().inflightJobPromises.get(id);
        expireLease(id);
        await engine().DispatchScheduledJobs(user);
        const advancedTo = row(id).NextRunAt!.getTime();

        hung.Finish(true);
        await tracked;
        await drain();

        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 0, FailureCount: 1 });
        expect(row(id).NextRunAt!.getTime()).toBe(advancedTo);
        expect(stats(liveEntry(id))).toEqual(stats(row(id)));
    });
});

describe('a run the sweep sees just as it finishes is counted once, as what it was', () => {
    it('a run that released its lock while the sweep was reading is not counted as failed', async () => {
        // The sweep's query matches `LockToken IS NULL` too, so a job that finished and released its
        // lock while the query was in flight comes back as "stale" (see abandonOrphanedRunRecords).
        const id = await seedJob();
        const run = holdNextRun();

        await engine().DispatchScheduledJobs(user);
        await run.Started;
        const tracked = internals().inflightJobPromises.get(id);
        sim.hooks.BeforeSweepReads = async () => {
            sim.hooks.BeforeSweepReads = undefined;
            run.Finish(true);
            await tracked;
            await drain();
        };

        await engine().DispatchScheduledJobs(user);

        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 1, FailureCount: 0 });
    });

    it('a run whose lease ran out while it was recording its outcome is not also counted as failed', async () => {
        const id = await seedJob();
        const run = holdNextRun();

        await engine().DispatchScheduledJobs(user);
        await run.Started;
        const tracked = internals().inflightJobPromises.get(id);

        let releaseLock: () => void = () => undefined;
        sim.hooks.HoldRelease = new Promise<void>(resolve => { releaseLock = resolve; });
        run.Finish(true);
        await drain();
        // Its statistics are written; its lock release is still in flight; its lease has run out.
        expect(row(id).RunCount).toBe(1);
        expect(internals().inflightJobPromises.get(id)).toBe(tracked);
        expireLease(id);

        await engine().DispatchScheduledJobs(user);
        sim.hooks.HoldRelease = undefined;
        releaseLock();
        await tracked;

        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 1, FailureCount: 0 });
    });
});

describe('a run whose process died is counted as failed, not started again every lease period (#7316)', () => {
    /**
     * The state a crashed process leaves behind: its lock is still held but the lease has run out,
     * its run record still says Running, and NextRunAt never moved because the run never ended.
     * This process has never seen the job, so the in-process sweep cannot know about it.
     */
    async function seedCrashedRun(overrides: Partial<JobRow> = {}): Promise<string> {
        const id = await seedJob({
            LockToken: 'token-of-dead-process',
            LockedAt: new Date(Date.now() - 3 * HOUR_MS),
            LockedByInstance: 'dead-host-1234',
            ExpectedCompletionAt: new Date(Date.now() - 1000),
            // The occurrence the dead run was started for: it never ended, so NextRunAt never moved.
            NextRunAt: new Date(Date.now() - 3 * HOUR_MS),
            ...overrides,
        });
        sim.runRows.set('run-of-dead-process', {
            ID: 'run-of-dead-process',
            ScheduledJobID: id,
            Status: 'Running',
            QueuedAt: null,
            // A run starts at or after its occurrence.
            StartedAt: new Date(row(id).NextRunAt!.getTime() + 1000),
            CompletedAt: null,
            Success: false,
            ErrorMessage: null,
        });
        return id;
    }

    it('does not run the job again; counts the dead run as failed, closes it and moves NextRunAt', async () => {
        const id = await seedCrashedRun();

        const result = await engine().DispatchScheduledJobs(user);

        expect(sim.executions.get(id)).toBeUndefined();
        expect(result.dispatched).toBe(0);
        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 0, FailureCount: 1, LockToken: null });
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(sim.runRows.get('run-of-dead-process')).toMatchObject({ Status: 'Failed', Success: false });
        expect(sim.runRows.get('run-of-dead-process')!.ErrorMessage).toContain('stopped before it finished');
        // Another process wrote that run; a cached "no Running runs" answer would hide it.
        expect(sim.runReadBypassedCache).toEqual([true]);
    });

    it('stays quiet on the next tick, and runs again at its next occurrence', async () => {
        const id = await seedCrashedRun();
        await engine().DispatchScheduledJobs(user);

        await engine().DispatchScheduledJobs(user);
        expect(sim.executions.get(id)).toBeUndefined();
        expect(acquireAttempts(id)).toBe(1);

        // The next occurrence arrives.
        row(id).NextRunAt = new Date(Date.now() - 1000);
        await sim.base.Config(true);
        await engine().DispatchScheduledJobs(user);
        await drain();
        expect(sim.executions.get(id)).toBe(1);
        expect(row(id)).toMatchObject({ RunCount: 2, SuccessCount: 1, FailureCount: 1 });
    });

    it('the ExecuteScheduledJobs polling path does the same', async () => {
        const id = await seedCrashedRun();

        const runs = await engine().ExecuteScheduledJobs(user);

        expect(runs).toEqual([]);
        expect(sim.executions.get(id)).toBeUndefined();
        expect(row(id)).toMatchObject({ FailureCount: 1, LockToken: null });
    });

    it('a Concurrent-mode job is not affected: another holder\'s Running run is legitimate there', async () => {
        const id = await seedCrashedRun({ ConcurrencyMode: 'Concurrent', LockToken: null, ExpectedCompletionAt: null });

        await engine().DispatchScheduledJobs(user);
        await drain();

        expect(sim.executions.get(id)).toBe(1);
        expect(sim.runRows.get('run-of-dead-process')!.Status).toBe('Running');
    });

    it('does not name the instance the cached job entry last saw: that entry can be stale', async () => {
        const id = await seedCrashedRun();
        // Lock sprocs never refresh ScheduledJobs, so a long-running process can hold any old value.
        liveEntry(id).LockedByInstance = 'host-that-held-it-last-week';

        await engine().DispatchScheduledJobs(user);

        expect(sim.runRows.get('run-of-dead-process')!.ErrorMessage).not.toContain('host-that-held-it-last-week');
    });

    it('leaves the dead run open when its failure cannot be counted, and counts it once on a later tick', async () => {
        const id = await seedCrashedRun();
        sim.hooks.FailStatsSproc = true;

        await engine().DispatchScheduledJobs(user);

        // Closing the run here would leave NextRunAt in the past with nothing left to recover, and
        // the next tick would start the crashing job again.
        expect(sim.executions.get(id)).toBeUndefined();
        expect(sim.runRows.get('run-of-dead-process')!.Status).toBe('Running');
        expect(row(id).LockToken).toBeNull();

        sim.hooks.FailStatsSproc = false;
        await engine().DispatchScheduledJobs(user);
        await drain();

        expect(sim.executions.get(id)).toBeUndefined();
        expect(row(id)).toMatchObject({ RunCount: 1, SuccessCount: 0, FailureCount: 1 });
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());
        expect(sim.runRows.get('run-of-dead-process')!.Status).toBe('Failed');
    });

    it('a run read that throws neither leaks the lock nor stops the tick dispatching other jobs', async () => {
        const crashed = await seedCrashedRun();
        const other = await seedJob();
        sim.hooks.ThrowOnRunRead = true;

        const tick = await engine().DispatchScheduledJobs(user);
        await drain();

        // A failed read is treated as before #7316: the job runs. Neither lock is left held.
        expect(tick.dispatched).toBe(2);
        expect(sim.executions.get(crashed)).toBe(1);
        expect(sim.executions.get(other)).toBe(1);
        expect(row(crashed).LockToken).toBeNull();
        expect(row(other).LockToken).toBeNull();
    });

    it('closes a dead run whose StartedAt arrived as an ISO string', async () => {
        const id = await seedCrashedRun();
        const deadRun = sim.runRows.get('run-of-dead-process')!;
        const started = deadRun.StartedAt!.toISOString();
        deadRun.StartedAt = started as unknown as Date;

        await engine().DispatchScheduledJobs(user);

        expect(sim.executions.get(id)).toBeUndefined();
        expect(sim.runRows.get('run-of-dead-process')).toMatchObject({ Status: 'Failed' });
        expect(sim.runRows.get('run-of-dead-process')!.ErrorMessage).toContain(started);
    });

    it('a run that started within the due tolerance before its occurrence still counts as that occurrence', async () => {
        // isJobDue starts a job up to 1 s before NextRunAt, so its run can start just before it.
        const id = await seedCrashedRun();
        sim.runRows.get('run-of-dead-process')!.StartedAt = new Date(row(id).NextRunAt!.getTime() - 500);

        await engine().DispatchScheduledJobs(user);

        expect(sim.executions.get(id)).toBeUndefined();
        expect(row(id)).toMatchObject({ FailureCount: 1 });
    });

    it("a MissedRunPolicy='Skip' job recovers the dead run when it skips the missed occurrences", async () => {
        const id = await seedCrashedRun({ MissedRunPolicy: 'Skip', NextRunAt: new Date(Date.now() - 3 * HOUR_MS) });

        await engine().DispatchScheduledJobs(user);

        expect(sim.executions.get(id)).toBeUndefined();
        expect(sim.runRows.get('run-of-dead-process')!.Status).toBe('Failed');
        expect(row(id)).toMatchObject({ RunCount: 1, FailureCount: 1, LockToken: null });
        expect(row(id).NextRunAt!.getTime()).toBeGreaterThan(Date.now());

        // The next healthy occurrence runs: nothing stale is left to be blamed on it.
        row(id).NextRunAt = new Date(Date.now() - 1000);
        await sim.base.Config(true);
        await engine().DispatchScheduledJobs(user);
        await drain();
        expect(sim.executions.get(id)).toBe(1);
        expect(row(id)).toMatchObject({ RunCount: 2, SuccessCount: 1, FailureCount: 1 });
    });

    it('an on-demand run after a crash runs, and closes the dead run so the next scheduled run is not skipped', async () => {
        const id = await seedCrashedRun();

        await engine().ExecuteScheduledJob(id, user);

        expect(sim.executions.get(id)).toBe(1);
        expect(sim.runRows.get('run-of-dead-process')!.Status).toBe('Failed');
        expect(row(id)).toMatchObject({ RunCount: 2, SuccessCount: 1, FailureCount: 1, LockToken: null });

        row(id).NextRunAt = new Date(Date.now() - 1000);
        await sim.base.Config(true);
        await engine().DispatchScheduledJobs(user);
        await drain();
        expect(sim.executions.get(id)).toBe(2);
    });
});

describe('a Running record left by an EARLIER occurrence is stale, not a crash of this one (#7316 review)', () => {
    /**
     * Before #7316 nothing closed a crashed run's record outside the in-process sweep, so a job that
     * was mid-run during a crash or a deploy restart can carry an old Running row. The job has run
     * and succeeded many times since; the row belongs to none of those occurrences.
     */
    async function seedJobWithStaleRunningRow(): Promise<string> {
        const id = await seedJob({
            LastRunAt: new Date(Date.now() - 2 * HOUR_MS),
            RunCount: 40,
            SuccessCount: 40,
        });
        sim.runRows.set('stale-run', {
            ID: 'stale-run',
            ScheduledJobID: id,
            Status: 'Running',
            QueuedAt: null,
            StartedAt: new Date(Date.now() - 30 * 24 * HOUR_MS),
            CompletedAt: null,
            Success: false,
            ErrorMessage: null,
        });
        return id;
    }

    it('closes the stale record and runs the due occurrence, without counting a failure', async () => {
        const id = await seedJobWithStaleRunningRow();

        const tick = await engine().DispatchScheduledJobs(user);
        await drain();

        expect(tick.dispatched).toBe(1);
        expect(sim.executions.get(id)).toBe(1);
        expect(row(id)).toMatchObject({ RunCount: 41, SuccessCount: 41, FailureCount: 0 });
        expect(sim.runRows.get('stale-run')).toMatchObject({ Status: 'Failed' });
    });

    it('the ExecuteScheduledJobs polling path does the same', async () => {
        const id = await seedJobWithStaleRunningRow();

        await engine().ExecuteScheduledJobs(user);

        expect(sim.executions.get(id)).toBe(1);
        expect(row(id)).toMatchObject({ FailureCount: 0 });
        expect(sim.runRows.get('stale-run')).toMatchObject({ Status: 'Failed' });
    });
});

describe("a hung RunAll job swept while its backlog is still due (#7316 review)", () => {
    it('is not counted twice while the sweep is still closing its run', async () => {
        const id = await seedJob({ MissedRunPolicy: 'RunAll', NextRunAt: new Date(Date.now() - 3 * HOUR_MS) });
        holdNextRun(); // never finished
        await engine().DispatchScheduledJobs(user);
        await drain();
        expireLease(id);

        // The sweep's fire-and-forget close of the Running run is still in flight.
        let finishClose: () => void = () => undefined;
        sim.hooks.BeforeRunRead = () => new Promise<void>(resolve => { finishClose = resolve; });
        const sweepTick = await engine().DispatchScheduledJobs(user);

        expect(sweepTick.swept).toBe(1);
        expect(row(id)).toMatchObject({ RunCount: 1, FailureCount: 1 });
        expect(sim.executions.get(id)).toBe(1);

        finishClose();
        await drain();
        expect([...sim.runRows.values()].filter(r => r.ScheduledJobID === id && r.Status === 'Running')).toEqual([]);

        // The backlog then goes on at the poll cadence.
        await engine().DispatchScheduledJobs(user);
        await drain();
        expect(sim.executions.get(id)).toBe(2);
        expect(row(id)).toMatchObject({ RunCount: 2, FailureCount: 1, SuccessCount: 1 });
    });
});
