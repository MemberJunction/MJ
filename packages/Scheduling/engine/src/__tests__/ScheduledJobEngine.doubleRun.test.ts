/**
 * Regression tests for scheduler double-run defects (WS1 / Option A).
 *
 * Exercises the real SchedulingEngine + SchedulingEngineBase + CronExpressionHelper
 * against a simulated database table for ScheduledJob and ScheduledJobRun rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const owner = vi.hoisted(() => ({ ID: 'a1111111-1111-4111-8111-111111111111', IsActive: true }));

vi.mock('os', () => ({
    default: { hostname: () => 'test-host' },
    hostname: () => 'test-host',
}));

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
    RunImmediatelyIfNeverRun: boolean;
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

interface SprocCallRecord {
    Sproc: string;
    SQL: string;
    Params: unknown[];
}

const sim = vi.hoisted(() => {
    const jobRows = new Map<string, JobRow>();
    const runRows = new Map<string, RunRow>();
    const sprocCalls: SprocCallRecord[] = [];
    const executions = new Map<string, number>();
    let runSeq = 0;

    const state = {
        tableUpdatedAt: '2026-12-17T12:00:00.000Z',
        platformKey: 'sqlserver' as 'sqlserver' | 'postgresql',
        beforeReconcileRead: undefined as (() => Promise<void>) | undefined,
        executeImpl: undefined as ((job: JobRow) => Promise<{ Success: boolean }>) | undefined,
    };

    const copyRow = (source: JobRow): JobRow => ({ ...source });

    function toEntity(row: JobRow): JobEntity {
        const entity: JobEntity = {
            ...copyRow(row),
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
                jobRows.set(entity.ID, copyRow(entity));
                state.tableUpdatedAt = new Date().toISOString();
                return true;
            },
        };
        return entity;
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

    const fakeProvider = {
        GetEntityObject: async (): Promise<RunEntity> => newRun(),
        MJCoreSchemaName: '__mj',
        get PlatformKey() {
            return state.platformKey;
        },
        get Dialect() {
            return {
                ProcedureCallSyntax: (schema: string, name: string, params: string[]) =>
                    state.platformKey === 'postgresql'
                        ? `SELECT * FROM ${schema}."${name}"(${params.join(', ')})`
                        : `EXEC [${schema}].[${name}] ${params.join(', ')}`,
            };
        },
        ExecuteSQL: async (
            sql: string,
            params: unknown[],
            options?: { description?: string }
        ): Promise<Array<Record<string, unknown>>> => {
            const sproc = options?.description ?? '';
            sprocCalls.push({ Sproc: sproc, SQL: sql, Params: [...(params ?? [])] });

            if (sproc === 'Scheduling engine permission probe') {
                return [{ permission_name: 'EXECUTE' }];
            }

            const jobId = String(params?.[0] ?? '');
            const row = jobRows.get(jobId);
            const now = new Date();

            switch (sproc) {
                case 'spAcquireScheduledJobLock': {
                    if (!row) {
                        return [{ Acquired: 0 }];
                    }
                    const free = !row.LockToken || !row.ExpectedCompletionAt || row.ExpectedCompletionAt < now;
                    const dueBefore = params.length >= 5 ? (params[4] as Date | null) : null;
                    const dueOk = dueBefore === null || (row.NextRunAt !== null && row.NextRunAt <= dueBefore);
                    if (!free || !dueOk) {
                        return [{ Acquired: 0 }];
                    }
                    row.LockToken = String(params[1]);
                    row.LockedAt = now;
                    row.LockedByInstance = String(params[2]);
                    row.ExpectedCompletionAt = params[3] as Date;
                    state.tableUpdatedAt = now.toISOString();
                    return [{ Acquired: 1 }];
                }
                case 'spUpdateScheduledJobStatistics': {
                    if (row) {
                        row.RunCount++;
                        if (params[1] === 1) {
                            row.SuccessCount++;
                        } else {
                            row.FailureCount++;
                        }
                        row.LastRunAt = params[2] as Date;
                        row.NextRunAt = params[3] as Date;
                        state.tableUpdatedAt = now.toISOString();
                    }
                    return [];
                }
                case 'spReleaseScheduledJobLockIfTokenMatches': {
                    if (!row || row.LockToken !== String(params[1])) {
                        return [{ Released: 0 }];
                    }
                    row.LockToken = null;
                    row.LockedAt = null;
                    row.LockedByInstance = null;
                    row.ExpectedCompletionAt = null;
                    state.tableUpdatedAt = now.toISOString();
                    return [{ Released: 1 }];
                }
                case 'spSetScheduledJobNextRunAt': {
                    if (row) {
                        row.NextRunAt = params[1] as Date;
                        state.tableUpdatedAt = now.toISOString();
                    }
                    return [];
                }
                default:
                    return [{ permission_name: 'EXECUTE' }];
            }
        },
    };

    const plugin = {
        IsHighFrequencyByDesign: true,
        NextWorkDueAt: () => undefined,
        PrepareWorkGate: async () => undefined,
        WorkGateChanged$: null,
        Execute: async (context: { Schedule: JobRow }): Promise<{ Success: boolean }> => {
            const jobId = context.Schedule.ID;
            executions.set(jobId, (executions.get(jobId) ?? 0) + 1);
            if (state.executeImpl) {
                return await state.executeImpl(context.Schedule);
            }
            return { Success: true };
        },
        FormatNotification: () => ({ Subject: '', Body: '', Priority: 'Normal' }),
    };

    return {
        jobRows,
        runRows,
        sprocCalls,
        executions,
        state,
        toEntity,
        newRun,
        fakeProvider,
        plugin,
        reset() {
            jobRows.clear();
            runRows.clear();
            sprocCalls.length = 0;
            executions.clear();
            runSeq = 0;
            state.tableUpdatedAt = '2026-12-17T12:00:00.000Z';
            state.platformKey = 'sqlserver';
            state.beforeReconcileRead = undefined;
            state.executeImpl = undefined;
        },
    };
});

vi.mock('@memberjunction/core', () => ({
    BaseEngine: class {
        protected async Load(
            configs: Array<{ EntityName: string; PropertyName: string }>,
            _provider?: unknown,
            forceRefresh?: boolean
        ): Promise<void> {
            const self = this as unknown as Record<string, unknown>;
            for (const cfg of configs) {
                if (cfg.EntityName === 'MJ: Scheduled Job Types') {
                    self[cfg.PropertyName] = [{ ID: 'type-1', DriverClass: 'TestDriver' }];
                } else if (cfg.EntityName === 'MJ: Scheduled Jobs') {
                    if (forceRefresh || !Array.isArray(self[cfg.PropertyName]) || (self[cfg.PropertyName] as unknown[]).length === 0) {
                        self[cfg.PropertyName] = [...sim.jobRows.values()].map(sim.toEntity);
                    }
                }
            }
        }
        protected async HandleIndividualBaseEntityEvent(): Promise<boolean> {
            return true;
        }
        protected async OnExternalCacheChange(): Promise<void> {
            // no-op
        }
        public get ProviderToUse(): typeof sim.fakeProvider {
            return sim.fakeProvider;
        }
        public get RunViewProviderToUse(): Record<string, never> {
            return {};
        }
        public get ContextUser(): { ID: string } {
            return owner;
        }
        static getInstance<T>(): T {
            const ctor = this as unknown as { __instance?: T } & (new () => T);
            if (!ctor.__instance) {
                ctor.__instance = new ctor();
            }
            return ctor.__instance;
        }
    },
    UserInfo: class UserInfo { ID = owner.ID; IsActive = owner.IsActive; },
    RLSSessionContext: {
        Instance: {
            RunWithUser: <T>(_user: object | null | undefined, fn: () => T): T => fn(),
        },
    },
    Metadata: class {},
    IMetadataProvider: class {},
    LocalCacheManager: { Instance: { IsInitialized: false } },
    LogError: vi.fn(),
    LogStatusEx: vi.fn(),
    IsVerboseLoggingEnabled: vi.fn(() => false),
    RunView: class {
        async RunView(params: { EntityName: string; ExtraFilter?: string; OrderBy?: string }): Promise<{
            Success: boolean;
            Results: unknown[];
            TotalRowCount?: number;
        }> {
            if (params.EntityName === 'MJ: Scheduled Job Runs') {
                const jobId = params.ExtraFilter?.match(/ScheduledJobID='([^']+)'/)?.[1];
                const running = [...sim.runRows.values()]
                    .filter(r => r.ScheduledJobID === jobId && r.Status === 'Running')
                    .map(r => Object.assign(sim.newRun(), r, { ID: r.ID }));
                return { Success: true, Results: running, TotalRowCount: running.length };
            }
            if (params.EntityName === 'MJ: Scheduled Jobs' && params.OrderBy === '__mj_UpdatedAt DESC') {
                if (sim.state.beforeReconcileRead) {
                    await sim.state.beforeReconcileRead();
                }
                return {
                    Success: true,
                    Results: sim.jobRows.size > 0 ? [{ ID: 'newest', __mj_UpdatedAt: sim.state.tableUpdatedAt }] : [],
                    TotalRowCount: sim.jobRows.size,
                };
            }
            if (params.EntityName === 'MJ: Scheduled Jobs' && params.ExtraFilter) {
                const ids = [...(params.ExtraFilter.match(/ID IN \(([^)]*)\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(m => m[1]);
                const now = new Date();
                const stale = ids
                    .map(id => sim.jobRows.get(id))
                    .filter((row): row is JobRow => !!row)
                    .filter(row => !row.LockToken || !row.ExpectedCompletionAt || row.ExpectedCompletionAt < now)
                    .map(row => ({ ID: row.ID, Name: row.Name, ExpectedCompletionAt: row.ExpectedCompletionAt }));
                return { Success: true, Results: stale, TotalRowCount: stale.length };
            }
            return { Success: true, Results: [], TotalRowCount: 0 };
        }
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobTypeEntity: class {},
    MJScheduledJobRunEntity: class {},
}));

vi.mock('@memberjunction/scheduling-base-types', () => ({}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    const { FakeClassFactory } = await import('./fakeClassFactory');
    const store: Record<string, unknown> = {};
    class BaseSingleton<T> {
        protected static getInstance<T>(this: new () => T): T {
            if (!store[this.name]) {
                store[this.name] = new this();
            }
            return store[this.name] as T;
        }
    }
    return {
        BaseSingleton,
        IsValidUUID: actual.IsValidUUID,
        ToEpochMs: actual.ToEpochMs,
        UUIDSet: actual.UUIDSet,
        UUIDMap: actual.UUIDMap,
        RequiresSubclass: actual.RequiresSubclass,
        UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
        RegisterClass: () => () => undefined,
        MJGlobal: {
            Instance: {
                ClassFactory: FakeClassFactory(() => sim.plugin),
            },
        },
    };
});

vi.mock('../NotificationManager', () => ({
    NotificationManager: { SendScheduledJobNotification: vi.fn().mockResolvedValue(undefined) },
}));

import { UserInfo } from '@memberjunction/core';
import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';
import { SchedulingEngine } from '../ScheduledJobEngine';

type BaseInternals = {
    _scheduledJobs: JobEntity[];
    _scheduledJobTypes: Array<{ ID: string; DriverClass: string }>;
    _jobsChanged: { next: () => void };
};

type EngineInternals = {
    inflightJobPromises: Map<string, Promise<unknown>>;
    acceptingDispatches: boolean;
    isPolling: boolean;
    hasInitialized: boolean;
    pollingTimer?: NodeJS.Timeout;
    pollTick?: () => Promise<void>;
    _lastReconcileAt: number;
    _jobTableSnapshot?: { Count: number; MaxUpdatedAt: string | null };
    gateDrivers: Map<string, unknown>;
    onBaseJobsChanged: () => Promise<void>;
};

function makeJobRow(overrides: Partial<JobRow> = {}): JobRow {
    return {
        ID: 'job-1',
        Name: 'Quarter-Hour Sync',
        Status: 'Active',
        OwnerUserID: owner.ID,
        JobTypeID: 'type-1',
        CronExpression: '0 */15 * * * *',
        Timezone: 'UTC',
        ConcurrencyMode: 'Skip',
        MissedRunPolicy: 'Skip',
        StartAt: null,
        EndAt: null,
        MaxRuntimeMinutes: null,
        NextRunAt: new Date('2026-12-17T12:15:00.000Z'),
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
        RunImmediatelyIfNeverRun: false,
        ...overrides,
    };
}

async function flushMicrotasks(rounds = 30): Promise<void> {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
}

describe('SchedulingEngine double-run prevention (WS1 / Option A)', () => {
    const engine = SchedulingEngine.Instance;
    const base = SchedulingEngineBase.Instance as unknown as BaseInternals;
    const internals = engine as unknown as EngineInternals;
    const user = new UserInfo() as UserInfo;

    function seedJobs(...rows: JobRow[]): JobEntity[] {
        sim.jobRows.clear();
        for (const r of rows) {
            sim.jobRows.set(r.ID, r);
        }
        base._scheduledJobTypes = [{ ID: 'type-1', DriverClass: 'TestDriver' }];
        base._scheduledJobs = rows.filter(r => r.Status === 'Active').map(sim.toEntity);
        return base._scheduledJobs;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        sim.reset();
        internals.inflightJobPromises.clear();
        internals.acceptingDispatches = true;
        internals.isPolling = false;
        internals.hasInitialized = false;
        if (internals.pollingTimer) {
            clearTimeout(internals.pollingTimer);
            internals.pollingTimer = undefined;
        }
        internals.pollTick = undefined;
        internals._lastReconcileAt = 0;
        internals._jobTableSnapshot = undefined;
        internals.gateDrivers.clear();
        engine.JobReconcileIntervalMs = 0;
        engine.MaxConcurrentJobs = 5;
        engine.LeaseTimeoutMs = 10 * 60_000;
        base._scheduledJobs = [];
        base._scheduledJobTypes = [{ ID: 'type-1', DriverClass: 'TestDriver' }];
    });

    afterEach(async () => {
        await engine.StopPolling({ waitForInflight: true });
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe('Case 1: Early dispatch within DUE_TOLERANCE_MS', () => {
        it('advances NextRunAt to 12:30:00Z when a 0 */15 * * * * job due at 12:15:00Z runs at 12:14:59.500Z and finishes at 12:14:59.700Z', async () => {
            const scheduledSlot = new Date('2026-12-17T12:15:00.000Z');
            const dispatchTime = new Date('2026-12-17T12:14:59.500Z');
            const finishTime = new Date('2026-12-17T12:14:59.700Z');
            const expectedNext = new Date('2026-12-17T12:30:00.000Z');

            vi.setSystemTime(dispatchTime);
            const [job] = seedJobs(makeJobRow({
                CronExpression: '0 */15 * * * *',
                NextRunAt: scheduledSlot,
                MissedRunPolicy: 'Skip',
            }));

            sim.state.executeImpl = async () => {
                vi.setSystemTime(finishTime);
                return { Success: true };
            };

            const firstTick = await engine.DispatchScheduledJobs(user, dispatchTime);
            expect(firstTick.dispatched).toBe(1);
            await Promise.allSettled([...internals.inflightJobPromises.values()]);

            expect(sim.executions.get('job-1')).toBe(1);
            expect(job.NextRunAt?.toISOString()).toBe(expectedNext.toISOString());
            expect(sim.jobRows.get('job-1')?.NextRunAt?.toISOString()).toBe(expectedNext.toISOString());

            // The exact scheduled timestamp arrives 300ms later and must not run the job a second time.
            vi.setSystemTime(scheduledSlot);
            const secondTick = await engine.DispatchScheduledJobs(user, scheduledSlot);
            expect(secondTick.dispatched).toBe(0);
            expect(sim.executions.get('job-1')).toBe(1);
        });

        it('manual Run Now before the next slot leaves NextRunAt on that slot', async () => {
            vi.setSystemTime(new Date('2026-12-17T12:05:00.000Z'));
            const [job] = seedJobs(makeJobRow({
                CronExpression: '0 */15 * * * *',
                NextRunAt: new Date('2026-12-17T12:15:00.000Z'),
                MissedRunPolicy: 'Skip',
            }));

            await engine.ExecuteScheduledJob('job-1', user);

            expect(sim.executions.get('job-1')).toBe(1);
            expect(sim.jobRows.get('job-1')?.NextRunAt?.toISOString()).toBe('2026-12-17T12:15:00.000Z');
            expect(job.NextRunAt?.toISOString()).toBe('2026-12-17T12:15:00.000Z');
        });

        it('ExecuteScheduledJobs started within DUE_TOLERANCE_MS of the slot advances past it', async () => {
            const scheduledSlot = new Date('2026-12-17T12:15:00.000Z');
            const dispatchTime = new Date('2026-12-17T12:14:59.500Z');
            const finishTime = new Date('2026-12-17T12:14:59.700Z');
            const expectedNext = new Date('2026-12-17T12:30:00.000Z');

            vi.setSystemTime(dispatchTime);
            const [job] = seedJobs(makeJobRow({
                CronExpression: '0 */15 * * * *',
                NextRunAt: scheduledSlot,
                MissedRunPolicy: 'Skip',
            }));
            sim.state.executeImpl = async () => {
                vi.setSystemTime(finishTime);
                return { Success: true };
            };

            await engine.ExecuteScheduledJobs(user, dispatchTime);
            expect(job.NextRunAt?.toISOString()).toBe(expectedNext.toISOString());
            expect(sim.jobRows.get('job-1')?.NextRunAt?.toISOString()).toBe(expectedNext.toISOString());

            vi.setSystemTime(scheduledSlot);
            await engine.ExecuteScheduledJobs(user, scheduledSlot);
            expect(sim.executions.get('job-1')).toBe(1);
        });
    });

    describe('Case 2: Overlapping poll() / JobsChanged$ re-arm coalescing', () => {
        it('coalesces a second poll firing while an active poll awaits ReconcileJobsIfDue instead of interleaving dispatches', async () => {
            const startTime = new Date('2026-12-17T12:14:55.000Z');
            vi.setSystemTime(startTime);
            seedJobs(makeJobRow({
                CronExpression: '0 */15 * * * *',
                NextRunAt: new Date('2026-12-17T12:15:00.000Z'),
            }));

            engine.JobReconcileIntervalMs = 1_000;
            await engine.StartPolling(user);

            // Pause the first poll tick inside ReconcileJobsIfDue.
            let reconcileReadCount = 0;
            let releaseReconcile!: () => void;
            const reconcileEntered = new Promise<void>(resolve => {
                sim.state.beforeReconcileRead = async () => {
                    reconcileReadCount++;
                    if (reconcileReadCount === 1) {
                        resolve();
                        await new Promise<void>(r => { releaseReconcile = r; });
                    }
                };
            });

            let activeDispatches = 0;
            let maxConcurrentDispatches = 0;
            const originalDispatch = engine.DispatchScheduledJobs.bind(engine);
            const dispatchSpy = vi.spyOn(engine, 'DispatchScheduledJobs').mockImplementation(async (...args) => {
                activeDispatches++;
                maxConcurrentDispatches = Math.max(maxConcurrentDispatches, activeDispatches);
                try {
                    return await originalDispatch(...args);
                } finally {
                    activeDispatches--;
                }
            });

            // Trigger poll #1 at 12:15:00Z; it blocks inside ReconcileJobsIfDue.
            await vi.advanceTimersByTimeAsync(5_000);
            await reconcileEntered;
            expect(dispatchSpy).toHaveBeenCalledTimes(0);

            // While poll #1 is still blocked in ReconcileJobsIfDue, JobsChanged$ re-arms the timer
            // and a second poll fires.
            base._jobsChanged.next();
            await flushMicrotasks();
            await vi.advanceTimersByTimeAsync(SchedulingEngineBase.OverduePollingIntervalMs);
            await flushMicrotasks();

            // Must NOT have interleaved a DispatchScheduledJobs call while poll #1 is in flight.
            expect(dispatchSpy).toHaveBeenCalledTimes(0);

            // Unblock poll #1; poll #1 runs DispatchScheduledJobs, then the coalesced pending pass
            // runs sequentially after poll #1 finishes.
            releaseReconcile();
            await flushMicrotasks(60);
            await Promise.allSettled([...internals.inflightJobPromises.values()]);

            expect(maxConcurrentDispatches).toBe(1);
            expect(dispatchSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
            expect(sim.executions.get('job-1')).toBe(1);
        });
    });

    describe('Case 3: Re-arm polling timer after job completion without hiding external reconcile changes', () => {
        it('re-arms the polling timer for the updated NextRunAt after job completion instead of staying on OverduePollingIntervalMs (10s)', async () => {
            const startTime = new Date('2026-12-17T12:14:55.000Z');
            vi.setSystemTime(startTime);
            seedJobs(makeJobRow({
                CronExpression: '0 */15 * * * *',
                NextRunAt: new Date('2026-12-17T12:15:00.000Z'),
            }));

            let finishRun: ((value: { Success: boolean }) => void) | undefined;
            sim.state.executeImpl = () =>
                new Promise<{ Success: boolean }>(resolve => {
                    finishRun = resolve;
                });

            await engine.StartPolling(user);
            expect(engine.ActivePollingInterval).toBe(5_000);

            const dispatchSpy = vi.spyOn(engine, 'DispatchScheduledJobs');

            // 12:15:00Z: job dispatches in background; NextRunAt is still 12:15:00Z so interval is 10s.
            await vi.advanceTimersByTimeAsync(5_000);
            expect(sim.executions.get('job-1')).toBe(1);
            expect(engine.ActivePollingInterval).toBe(SchedulingEngineBase.OverduePollingIntervalMs);
            expect(finishRun).toBeDefined();

            // 500ms later (12:15:00.500Z), job completes and advances NextRunAt to 12:30:00Z.
            await vi.advanceTimersByTimeAsync(500);
            finishRun!({ Success: true });
            await flushMicrotasks(60);

            // Timer must leave OverduePollingIntervalMs (10s) and sleep until 12:30:00Z (899,500ms).
            expect(engine.ActivePollingInterval).toBe(15 * 60_000 - 500);

            dispatchSpy.mockClear();
            // Advance 30s (3x the old 10s overdue timer): zero polls should fire.
            await vi.advanceTimersByTimeAsync(30_000);
            expect(dispatchSpy).not.toHaveBeenCalled();

            // Advance the remaining time to 12:30:00Z: the timer wakes right on schedule.
            sim.state.executeImpl = async () => ({ Success: true });
            await vi.advanceTimersByTimeAsync(15 * 60_000 - 500 - 30_000);
            await flushMicrotasks(60);
            expect(dispatchSpy).toHaveBeenCalledTimes(1);
            expect(sim.executions.get('job-1')).toBe(2);
        });

        it('an external job-row change made while a job runs is still found by the next reconcile', async () => {
            vi.setSystemTime(new Date('2026-12-17T12:14:55.000Z'));
            seedJobs(makeJobRow({ NextRunAt: new Date('2026-12-17T12:15:00.000Z') }));

            let finishRun: ((v: { Success: boolean }) => void) | undefined;
            sim.state.executeImpl = () =>
                new Promise<{ Success: boolean }>(resolve => {
                    finishRun = resolve;
                });

            engine.JobReconcileIntervalMs = 5 * 60_000;
            await engine.StartPolling(user);
            await vi.advanceTimersByTimeAsync(5_000);

            // External DB write (e.g. pause or cron edit from another instance without a cache event)
            // happens while the job is running.
            vi.setSystemTime(new Date('2026-12-17T12:16:00.000Z'));
            sim.state.tableUpdatedAt = '2026-12-17T12:16:00.000Z';

            finishRun!({ Success: true });
            await flushMicrotasks(80);

            vi.setSystemTime(new Date('2026-12-17T12:21:00.000Z'));
            expect(await engine.ReconcileJobsIfDue(user, Date.now())).toBe(true);
        });
    });

    describe('Case 4: DB due-time CAS guard (@DueBefore / p_DueBefore)', () => {
        it('DispatchScheduledJobs passes dueBefore = evalTime + DUE_TOLERANCE_MS and skips dispatch when Acquired = 0', async () => {
            const evalTime = new Date('2026-12-17T12:15:00.000Z');
            const expectedDueBefore = new Date(evalTime.getTime() + 1_000);
            vi.setSystemTime(evalTime);

            // This server's cache still has NextRunAt = 12:15:00Z, but another server already
            // ran the occurrence and advanced the DB row's NextRunAt to 12:30:00Z.
            seedJobs(makeJobRow({ NextRunAt: new Date('2026-12-17T12:15:00.000Z') }));
            sim.jobRows.get('job-1')!.NextRunAt = new Date('2026-12-17T12:30:00.000Z');

            const result = await engine.DispatchScheduledJobs(user, evalTime);

            const acquireCall = sim.sprocCalls.find(c => c.Sproc === 'spAcquireScheduledJobLock');
            expect(acquireCall).toBeDefined();
            expect(acquireCall!.SQL).toContain('@DueBefore=@p4');
            expect(acquireCall!.Params).toHaveLength(5);
            expect((acquireCall!.Params[4] as Date).toISOString()).toBe(expectedDueBefore.toISOString());

            expect(result.dispatched).toBe(0);
            expect(result.lockedOut).toBe(1);
            expect(sim.executions.get('job-1') ?? 0).toBe(0);
        });

        it('ExecuteScheduledJobs passes dueBefore = evalTime + DUE_TOLERANCE_MS and does not execute when Acquired = 0', async () => {
            const evalTime = new Date('2026-12-17T12:15:00.000Z');
            const expectedDueBefore = new Date(evalTime.getTime() + 1_000);
            vi.setSystemTime(evalTime);

            seedJobs(makeJobRow({ NextRunAt: new Date('2026-12-17T12:15:00.000Z') }));
            sim.jobRows.get('job-1')!.NextRunAt = new Date('2026-12-17T12:30:00.000Z');

            const runs = await engine.ExecuteScheduledJobs(user, evalTime);

            const acquireCall = sim.sprocCalls.find(c => c.Sproc === 'spAcquireScheduledJobLock');
            expect(acquireCall).toBeDefined();
            expect(acquireCall!.Params).toHaveLength(5);
            expect((acquireCall!.Params[4] as Date).toISOString()).toBe(expectedDueBefore.toISOString());
            expect(runs).toHaveLength(0);
            expect(sim.executions.get('job-1') ?? 0).toBe(0);
        });

        it('manual ExecuteScheduledJob passes null for dueBefore so future-scheduled jobs can run on demand', async () => {
            const now = new Date('2026-12-17T12:15:00.000Z');
            vi.setSystemTime(now);

            seedJobs(makeJobRow({ NextRunAt: new Date('2026-12-17T12:30:00.000Z') }));

            const run = await engine.ExecuteScheduledJob('job-1', user);

            const acquireCall = sim.sprocCalls.find(c => c.Sproc === 'spAcquireScheduledJobLock');
            expect(acquireCall).toBeDefined();
            expect(acquireCall!.Params).toHaveLength(5);
            expect(acquireCall!.Params[4]).toBeNull();
            expect(run.Status).toBe('Completed');
            expect(sim.executions.get('job-1')).toBe(1);
        });

        it('PostgreSQL dialect emits 5 positional placeholders ($1..$5) for spAcquireScheduledJobLock', async () => {
            const evalTime = new Date('2026-12-17T12:15:00.000Z');
            vi.setSystemTime(evalTime);
            sim.state.platformKey = 'postgresql';

            seedJobs(makeJobRow({ NextRunAt: new Date('2026-12-17T12:15:00.000Z') }));

            const result = await engine.DispatchScheduledJobs(user, evalTime);
            await Promise.allSettled([...internals.inflightJobPromises.values()]);

            const acquireCall = sim.sprocCalls.find(c => c.Sproc === 'spAcquireScheduledJobLock');
            expect(acquireCall).toBeDefined();
            expect(acquireCall!.SQL).toContain('SELECT * FROM __mj."spAcquireScheduledJobLock"($1, $2, $3, $4, $5)');
            expect(acquireCall!.Params).toHaveLength(5);
            expect((acquireCall!.Params[4] as Date).toISOString()).toBe('2026-12-17T12:15:01.000Z');
            expect(result.dispatched).toBe(1);
        });
    });
});
