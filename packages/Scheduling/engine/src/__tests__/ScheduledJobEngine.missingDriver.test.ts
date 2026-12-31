/**
 * #7922: a process never claims a job whose DriverClass it has no class for.
 *
 * During an upgrade or an Open App install, the job rows arrive before the code that has their driver.
 * The server still running the previous build used to take the job's lock, write a run row, and call
 * Execute on a hollow BaseScheduledJob, every tick, until the new build was live.
 *
 * These tests use the REAL ClassFactory, BaseScheduledJob and SchedulingEngineBase. The other engine
 * suites fake the factory, and a fake that answers `null` for an unknown key is what hid this bug:
 * the real one answers with an instance of the base class. Only the database is simulated. "Another
 * server" is a change to the rows, or a driver registered between two ticks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** One `__mj.ScheduledJob` row. */
interface JobRow {
    ID: string;
    Name: string;
    Status: string;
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
    ExpectedCompletionAt: Date | null;
    OwnerUserID: string | null;
    NotifyUserID: string | null;
    NotifyOnSuccess: boolean;
    NotifyOnFailure: boolean;
    NotifyViaEmail: boolean;
    NotifyViaInApp: boolean;
}

interface JobEntity extends JobRow {
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

/** One `__mj.ScheduledJobRun` row. */
interface RunRow {
    ID: string;
    ScheduledJobID: string;
    ExecutedByUserID: string;
    Status: string;
    QueuedAt: Date | null;
    StartedAt: Date | null;
    CompletedAt: Date | null;
    Success: boolean | null;
    ErrorMessage: string | null;
    Details: string | null;
}

interface RunEntity extends RunRow {
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

const sim = vi.hoisted(() => {
    const jobRows = new Map<string, JobRow>();
    const runRows = new Map<string, RunRow>();
    const acquiredLocks: string[] = [];
    const grantedLocks: string[] = [];
    const errors: string[] = [];
    const notifications: Array<{ RecipientUserID?: string | null; Content: { Subject: string; Body: string }; Channels: string[]; JobLocked?: boolean }> = [];
    let runSeq = 0;

    async function executeSproc(sproc: string, params: unknown[]): Promise<Array<Record<string, unknown>>> {
        const row = jobRows.get(String(params[0]));
        switch (sproc) {
            case 'spAcquireScheduledJobLock': {
                acquiredLocks.push(String(params[0]));
                const dueBefore = params[4] as Date | null;
                const notDue = dueBefore && !(row?.NextRunAt && row.NextRunAt <= dueBefore);
                if (!row || notDue || (row.LockToken && row.ExpectedCompletionAt && row.ExpectedCompletionAt > new Date())) {
                    return [{ Acquired: 0 }];
                }
                row.LockToken = String(params[1]);
                row.ExpectedCompletionAt = params[3] as Date;
                grantedLocks.push(row.ID);
                return [{ Acquired: 1 }];
            }
            case 'spReleaseScheduledJobLockIfTokenMatches': {
                if (!row || row.LockToken !== String(params[1])) {
                    return [{ Released: 0 }];
                }
                row.LockToken = null;
                row.ExpectedCompletionAt = null;
                return [{ Released: 1 }];
            }
            case 'spUpdateScheduledJobStatistics': {
                if (row) {
                    row.RunCount++;
                    row.LastRunAt = params[2] as Date;
                    row.NextRunAt = params[3] as Date;
                }
                return [];
            }
            default:
                return [{ permission_name: 'EXECUTE' }];
        }
    }

    function newRun(): RunEntity {
        const run: RunEntity = {
            ID: `run-${++runSeq}`,
            ScheduledJobID: '',
            ExecutedByUserID: '',
            Status: 'Running',
            QueuedAt: null,
            StartedAt: null,
            CompletedAt: null,
            Success: null,
            ErrorMessage: null,
            Details: null,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                const { LatestResult: _latest, Save: _save, ...row } = run;
                runRows.set(run.ID, { ...row });
                return true;
            },
        };
        return run;
    }

    /** Answers the engine's reads of the two tables by the filter parts it uses. */
    function runView(params: { EntityName: string; ExtraFilter?: string }): unknown[] {
        const filter = params.ExtraFilter ?? '';
        if (params.EntityName === 'MJ: Scheduled Job Runs') {
            const jobId = filter.match(/ScheduledJobID='([^']+)'/)?.[1];
            const since = filter.match(/StartedAt >= '([^']+)'/)?.[1];
            return [...runRows.values()].filter(r =>
                r.ScheduledJobID === jobId &&
                (!filter.includes("Status='Running'") || r.Status === 'Running') &&
                (!since || (r.StartedAt !== null && r.StartedAt >= new Date(since)))
            );
        }
        const id = filter.match(/^ID='([^']+)'/)?.[1];
        return [...jobRows.values()].filter(r => r.ID === id && (!filter.includes("Status='Active'") || r.Status === 'Active'));
    }

    const provider = {
        MJCoreSchemaName: '__mj',
        PlatformKey: 'sqlserver',
        Dialect: { ProcedureCallSyntax: (_schema: string, name: string) => `EXEC ${name}` },
        ExecuteSQL: (_sql: string, params: unknown[], options: { description?: string }) =>
            executeSproc(options?.description ?? '', params),
        GetEntityObject: async (): Promise<RunEntity> => newRun(),
    };

    return { jobRows, runRows, acquiredLocks, grantedLocks, errors, notifications, newRun, runView, provider };
});

vi.mock('@memberjunction/core', () => ({
    BaseEngine: class {
        protected async Load(): Promise<void> {
            // rows are seeded by the tests
        }
        public get ProviderToUse(): typeof sim.provider {
            return sim.provider;
        }
        public get RunViewProviderToUse(): typeof sim.provider {
            return sim.provider;
        }
        public get ContextUser(): { ID: string } {
            return { ID: 'user-1' };
        }
        private static instance?: object;
        static getInstance<T>(): T {
            this.instance ??= new this();
            return this.instance as T;
        }
    },
    UserInfo: class UserInfo { ID = 'user-1'; },
    IMetadataProvider: class {},
    Metadata: class {
        // The process-global provider. The engine owns one, so it must never come here.
        async GetEntityObject(): Promise<RunEntity> {
            throw new Error('the engine asked the global provider instead of its own');
        }
    },
    RunView: class {
        async RunView(params: { EntityName: string; ExtraFilter?: string }): Promise<{ Success: boolean; Results: unknown[] }> {
            return { Success: true, Results: sim.runView(params) };
        }
    },
    RLSSessionContext: { Instance: { RunWithUser: <T>(_user: object | null | undefined, fn: () => T): T => fn() } },
    LocalCacheManager: { Instance: { IsInitialized: false } },
    LogError: (message: string): void => { sim.errors.push(message); },
    LogStatusEx: (): void => undefined,
    IsVerboseLoggingEnabled: (): boolean => false,
    ValidationResult: class { Success = true; Errors: unknown[] = []; },
    ValidationErrorInfo: class {},
    ValidationErrorType: { Failure: 'Failure', Warning: 'Warning' },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobRunEntity: class {},
    MJScheduledJobTypeEntity: class {},
}));

vi.mock('../NotificationManager', () => ({
    NotificationManager: {
        SendScheduledJobNotification: async (params: (typeof sim.notifications)[number]): Promise<boolean> => {
            sim.notifications.push({ ...params, JobLocked: [...sim.jobRows.values()].some(r => r.LockToken !== null) });
            return true;
        },
    },
}));

import { MJGlobal } from '@memberjunction/global';
import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';
import type { UserInfo, ValidationResult } from '@memberjunction/core';
import type { NotificationContent, ScheduledJobResult } from '@memberjunction/scheduling-base-types';
import { BaseScheduledJob } from '../BaseScheduledJob';
import { SchedulingEngine } from '../ScheduledJobEngine';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-12-18T00:55:30.000Z');
const user = { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', IsActive: true } as UserInfo;

let executed: string[] = [];

/** Register a working driver under `key`: the new build going live. */
function registerDriver(key: string): void {
    class WorkingDriver extends BaseScheduledJob {
        async Execute(): Promise<ScheduledJobResult> {
            executed.push(key);
            return { Success: true };
        }
        ValidateConfiguration(): ValidationResult {
            return { Success: true, Errors: [] } as unknown as ValidationResult;
        }
        FormatNotification(): NotificationContent {
            return { Subject: key, Body: key, Priority: 'Normal' };
        }
    }
    MJGlobal.Instance.ClassFactory.Register(BaseScheduledJob, WorkingDriver, key);
}

type BaseInternals = { _scheduledJobs: JobEntity[]; _scheduledJobTypes: Array<{ ID: string; Name: string; DriverClass: string | null }> };
const base = SchedulingEngineBase.Instance as unknown as BaseInternals;

/** A server process: its own engine, so its own memory, over the shared rows. */
function startProcess(): SchedulingEngine {
    const engine = new (SchedulingEngine as unknown as new () => SchedulingEngine)();
    engine.JobReconcileIntervalMs = 0;
    return engine;
}

/** Load the job rows into memory as new objects, as Config(true) does. */
function reload(): void {
    base._scheduledJobs = [...sim.jobRows.values()].filter(r => r.Status === 'Active').map(source => {
        const entity: JobEntity = {
            ...source,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                const { LatestResult: _latest, Save: _save, ...row } = entity;
                sim.jobRows.set(entity.ID, { ...row });
                return true;
            },
        };
        return entity;
    });
}

let jobSeq = 0;
/** An Active five-minute job that came due 30 seconds ago, with its own type and an unregistered driver. */
function seedJob(overrides: Partial<JobRow> = {}, driverClass?: string | null): { id: string; driverClass: string } {
    const n = ++jobSeq;
    const key = driverClass === undefined ? `DriverFromNextBuild${n}` : driverClass;
    base._scheduledJobTypes.push({ ID: `type-${n}`, Name: `Type ${n}`, DriverClass: key });
    const id = `job-${n}`;
    sim.jobRows.set(id, {
        ID: id,
        Name: `Election Scheduler ${n}`,
        Status: 'Active',
        JobTypeID: `type-${n}`,
        CronExpression: '*/5 * * * *',
        Timezone: 'UTC',
        ConcurrencyMode: 'Skip',
        MissedRunPolicy: 'RunOnce',
        StartAt: null,
        EndAt: null,
        MaxRuntimeMinutes: null,
        NextRunAt: new Date(NOW.getTime() - 30_000),
        LastRunAt: null,
        RunCount: 0,
        SuccessCount: 0,
        FailureCount: 0,
        LockToken: null,
        ExpectedCompletionAt: null,
        OwnerUserID: user.ID,
        NotifyUserID: null,
        NotifyOnSuccess: false,
        NotifyOnFailure: true,
        NotifyViaEmail: false,
        NotifyViaInApp: true,
        ...overrides,
    });
    reload();
    return { id, driverClass: key ?? '' };
}

const row = (id: string): JobRow => sim.jobRows.get(id)!;
const runsOf = (id: string): RunRow[] => [...sim.runRows.values()].filter(r => r.ScheduledJobID === id);

/** Poll like the timer does: one dispatch every `everyMs`, for `forMs`. */
async function tick(engine: SchedulingEngine, forMs: number, everyMs: number): Promise<void> {
    for (let elapsed = 0; elapsed < forMs; elapsed += everyMs) {
        await vi.advanceTimersByTimeAsync(everyMs);
        await engine.DispatchScheduledJobs(user);
    }
    await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sim.jobRows.clear();
    sim.runRows.clear();
    sim.acquiredLocks.length = 0;
    sim.grantedLocks.length = 0;
    sim.errors.length = 0;
    sim.notifications.length = 0;
    base._scheduledJobs = [];
    base._scheduledJobTypes = [];
    executed = [];
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('BaseScheduledJob in the ClassFactory', () => {
    it('is refused as a fallback, with an error that names the missing class', () => {
        expect(() => MJGlobal.Instance.ClassFactory.CreateInstance<BaseScheduledJob>(BaseScheduledJob, 'NotInThisBuild'))
            .toThrow(/NotInThisBuild/);
    });
});

describe('a due job whose driver this process does not have', () => {
    it('is not locked, not run and not recorded, on one tick or on many', async () => {
        const { id } = seedJob();
        const due = row(id).NextRunAt;
        const engine = startProcess();

        await tick(engine, 2 * HOUR, 5 * MINUTE);

        expect(runsOf(id)).toEqual([]);
        expect(sim.acquiredLocks).toEqual([]);
        expect(sim.notifications).toEqual([]);
        expect(row(id)).toMatchObject({ NextRunAt: due, RunCount: 0, FailureCount: 0 });
    });

    it('does not keep the poll timer on its overdue retry cadence', async () => {
        seedJob();
        const engine = startProcess();
        await engine.DispatchScheduledJobs(user);
        expect(engine.ActivePollingInterval).toBe(HOUR);
    });

    it('is left for another server: a Skip policy does not advance it, a Queue job gets no queue record', async () => {
        const skipped = seedJob({ MissedRunPolicy: 'Skip', NextRunAt: new Date(NOW.getTime() - HOUR) });
        const due = row(skipped.id).NextRunAt;
        const queued = seedJob({ ConcurrencyMode: 'Queue', LockToken: 'other-server', ExpectedCompletionAt: new Date(NOW.getTime() + HOUR) });
        const engine = startProcess();

        await engine.DispatchScheduledJobs(user);
        await engine.ExecuteScheduledJobs(user);

        expect(row(skipped.id).NextRunAt).toEqual(due);
        expect(runsOf(skipped.id)).toEqual([]);
        expect(runsOf(queued.id)).toEqual([]);
        expect(sim.acquiredLocks).toEqual([]);
    });

    it('runs with no manual step once the driver is registered', async () => {
        const { id, driverClass } = seedJob();
        const engine = startProcess();
        await engine.DispatchScheduledJobs(user);
        expect(executed).toEqual([]);

        registerDriver(driverClass);
        await tick(engine, 10_000, 10_000);

        expect(executed).toEqual([driverClass]);
        expect(runsOf(id)).toMatchObject([{ Status: 'Completed' }]);
    });

    it('does not hold up the other due jobs', async () => {
        seedJob();
        const other = seedJob();
        registerDriver(other.driverClass);
        await tick(startProcess(), 10_000, 10_000);
        expect(executed).toEqual([other.driverClass]);
    });

    it('is refused by ExecuteScheduledJob before anything is claimed', async () => {
        const { id, driverClass } = seedJob();
        await expect(startProcess().ExecuteScheduledJob(id, user)).rejects.toThrow(driverClass);
        expect(sim.acquiredLocks).toEqual([]);
        expect(runsOf(id)).toEqual([]);
    });

    it.each([null, '', '   '])('covers a job type whose DriverClass is %j, and never runs some other driver for it', async (driverClass) => {
        registerDriver('SomeOtherDriver');
        const { id } = seedJob({}, driverClass);
        await tick(startProcess(), 10_000, 10_000);
        expect(executed).toEqual([]);
        expect(runsOf(id)).toEqual([]);
        expect(sim.acquiredLocks).toEqual([]);
    });

    it('covers a job whose type this process has not loaded', async () => {
        const { id } = seedJob();
        base._scheduledJobTypes = [];
        await tick(startProcess(), 10_000, 10_000);
        expect(runsOf(id)).toEqual([]);
        expect(sim.acquiredLocks).toEqual([]);
    });
});

describe('a driver that is registered but cannot be constructed', () => {
    it('still fails its run, so the fault shows in the run history', async () => {
        class BrokenDriver extends BaseScheduledJob {
            constructor() {
                super();
                throw new Error('constructor exploded');
            }
            async Execute(): Promise<ScheduledJobResult> { return { Success: true }; }
            ValidateConfiguration(): ValidationResult { return {} as ValidationResult; }
            FormatNotification(): NotificationContent { return { Subject: '', Body: '', Priority: 'Normal' }; }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseScheduledJob, BrokenDriver, 'BrokenDriver');
        const { id } = seedJob({}, 'BrokenDriver');
        await tick(startProcess(), 10_000, 10_000);
        expect(runsOf(id)).toMatchObject([{ Status: 'Failed', ErrorMessage: 'constructor exploded' }]);
    });
});

describe('the signal that a driver is missing', () => {
    it('is logged once per job, not once per tick', async () => {
        const { driverClass } = seedJob();
        const engine = startProcess();
        vi.spyOn(engine as unknown as { probeLockSprocPermissions: () => Promise<void> }, 'probeLockSprocPermissions').mockResolvedValue(undefined);

        await engine.StartPolling(user);
        await vi.advanceTimersByTimeAsync(3 * HOUR);
        await engine.StopPolling({ waitForInflight: true });

        expect(sim.errors.filter(e => e.includes(driverClass))).toHaveLength(1);
    });

    it('becomes one Failed run and one notification after the grace period, and the job stays due', async () => {
        const { id, driverClass } = seedJob();
        const due = row(id).NextRunAt;
        const engine = startProcess();

        await tick(engine, engine.MissingDriverGraceMs - HOUR, HOUR);
        expect(runsOf(id)).toEqual([]);

        await tick(engine, 12 * HOUR, HOUR);
        expect(runsOf(id)).toMatchObject([{ Status: 'Failed', Success: false, ErrorMessage: expect.stringContaining(driverClass) }]);
        expect(runsOf(id)[0].CompletedAt).not.toBeNull();
        expect(runsOf(id)[0].ErrorMessage).toContain('stays due');
        // Sent after the lock is released: a slow mail server must not keep the job from a server that can run it.
        expect(sim.notifications).toMatchObject([{ RecipientUserID: user.ID, Channels: ['InApp'], JobLocked: false }]);
        expect(row(id)).toMatchObject({ NextRunAt: due, LockToken: null });

        // The driver arrives at last: the job runs, with nobody having to touch it.
        registerDriver(driverClass);
        await tick(engine, 10_000, 10_000);
        expect(executed).toEqual([driverClass]);
    });

    it('is not repeated by a restarted or a second server', async () => {
        const { id } = seedJob();
        await tick(startProcess(), 8 * HOUR, HOUR);
        reload();
        await tick(startProcess(), 8 * HOUR, HOUR);
        expect(runsOf(id)).toHaveLength(1);
        expect(sim.notifications).toHaveLength(1);
    });

    it('is not recorded for a job another server ran, even when this one holds a stale copy', async () => {
        const { id } = seedJob();
        row(id).NextRunAt = new Date(NOW.getTime() + 24 * HOUR); // advanced in the database only
        await tick(startProcess(), 8 * HOUR, HOUR);
        expect(runsOf(id)).toEqual([]);
        // Not even locked: that would shut out the server that does run it.
        expect(sim.grantedLocks).toEqual([]);
    });

    it('is not recorded while another server is running the job', async () => {
        const { id } = seedJob();
        row(id).LockToken = 'other-server';
        row(id).ExpectedCompletionAt = new Date(NOW.getTime() + 24 * HOUR);
        await tick(startProcess(), 8 * HOUR, HOUR);
        expect(runsOf(id)).toEqual([]);
        expect(row(id).LockToken).toBe('other-server');
    });

    it('is recorded before a one-shot job expires, though its window closes inside the grace period', async () => {
        const { id } = seedJob({ EndAt: new Date(NOW.getTime() + MINUTE) });
        await tick(startProcess(), 10 * MINUTE, 5 * MINUTE);
        expect(runsOf(id)).toMatchObject([{ Status: 'Failed' }]);
        expect(runsOf(id)[0].ErrorMessage).toContain('will not run');
        expect(runsOf(id)[0].ErrorMessage).not.toContain('stays due');
        expect(row(id).Status).toBe('Expired');
    });
});

describe('the high-frequency warning', () => {
    it('says nothing about a job that does not run here', async () => {
        seedJob({ CronExpression: '* * * * *' });
        await startProcess().OnJobChanged(user);
        expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).not.toContain('HIGH-FREQUENCY');
    });
});
