/**
 * Unit tests for cross-process scheduled job invalidation & wake-up (Ticket #5):
 * - Dedicated pub/sub channel helpers (`ScheduledJobChangeChannel`)
 * - Scheduler subscribing to cross-process job changes on startup (even with 0 active jobs)
 * - Immediate reload, NextRunAt seeding, and poll-timer re-arm on EVERY peer save/delete
 * - Stale-cron NextRunAt overwrite prevention when a job's cron changes before or during execution
 * - Coalescing overlapping cross-process reloads without lost wake-ups
 * - Single-process / non-Redis graceful fallback and transient subscribe retry
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const owner = vi.hoisted(() => ({ ID: 'a1111111-1111-4111-8111-111111111111', IsActive: true }));
import { Subject } from 'rxjs';

vi.mock('os', () => ({
    default: { hostname: () => 'test-host' },
    hostname: () => 'test-host',
}));

type ChannelHandler = (message: string) => void | Promise<void>;

const { pubSubState, dbState, fakeProvider, createInstance } = vi.hoisted(() => {
    const handlers = new Map<string, Set<ChannelHandler>>();
    const pubSubState = {
        handlers,
        sharedAcrossProcesses: true,
        isPubSubEnabled: true,
        subscribeShouldFail: false,
        subscribeGate: null as null | (() => Promise<void>),
        subscribeCalls: 0,
        unsubscribeCalls: 0,
        published: [] as Array<{ channel: string; payload: string }>,
        async deliver(channel: string, payload: string): Promise<void> {
            const set = handlers.get(channel);
            if (!set) return;
            for (const h of [...set]) {
                await h(payload);
            }
        },
        reset(): void {
            handlers.clear();
            this.sharedAcrossProcesses = true;
            this.isPubSubEnabled = true;
            this.subscribeShouldFail = false;
            this.subscribeGate = null;
            this.subscribeCalls = 0;
            this.unsubscribeCalls = 0;
            this.published = [];
        },
    };

    const storageProvider = {
        get SharedAcrossProcesses() { return pubSubState.sharedAcrossProcesses; },
        get IsPubSubEnabled() { return pubSubState.isPubSubEnabled; },
        async SubscribeToChannel(channel: string, handler: ChannelHandler): Promise<() => void> {
            pubSubState.subscribeCalls++;
            if (pubSubState.subscribeGate) {
                await pubSubState.subscribeGate();
            }
            if (pubSubState.subscribeShouldFail) {
                throw new Error('Redis subscriber unavailable');
            }
            let set = handlers.get(channel);
            if (!set) {
                set = new Set();
                handlers.set(channel, set);
            }
            set.add(handler);
            return () => {
                pubSubState.unsubscribeCalls++;
                set?.delete(handler);
            };
        },
        async PublishMessageAndWait(channel: string, payload: string): Promise<number> {
            pubSubState.published.push({ channel, payload });
            const set = handlers.get(channel);
            if (!set) return 0;
            for (const h of [...set]) {
                await h(payload);
            }
            return set.size;
        },
    };

    const dbState = {
        rows: [] as Array<Record<string, unknown>>,
        sprocCalls: [] as Array<{ sql: string; params: unknown[] }>,
        configReloads: 0,
        tableUpdatedAt: '2026-12-22T00:00:00.000Z',
        onStatsUpdate: null as null | (() => Promise<void>),
        reset(): void {
            this.rows = [];
            this.sprocCalls = [];
            this.configReloads = 0;
            this.tableUpdatedAt = '2026-12-22T00:00:00.000Z';
            this.onStatsUpdate = null;
        },
    };

    const fakeProvider = {
        MJCoreSchemaName: '__mj',
        PlatformKey: 'postgresql',
        Dialect: {
            ProcedureCallSyntax: (schema: string, name: string, placeholders: string[]) =>
                `SELECT * FROM ${schema}."${name}"(${placeholders.join(', ')})`,
        },
        get LocalStorageProvider() {
            return storageProvider;
        },
        ExecuteSQL: vi.fn(async (sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
            dbState.sprocCalls.push({ sql, params });
            if (sql.includes('spAcquireScheduledJobLock')) {
                return [{ Acquired: 1 }];
            }
            if (sql.includes('spReleaseScheduledJobLockIfTokenMatches')) {
                return [{ Released: 1 }];
            }
            if (sql.includes('spSetScheduledJobNextRunAt')) {
                const [jobId, nextRunAt] = params;
                const row = dbState.rows.find(r => r.ID === jobId);
                if (row) row.NextRunAt = nextRunAt;
                return [{ Updated: 1 }];
            }
            if (sql.includes('spUpdateScheduledJobStatistics')) {
                if (dbState.onStatsUpdate) {
                    await dbState.onStatsUpdate();
                }
                const [jobId, success, lastRunAt, nextRunAt] = params;
                const row = dbState.rows.find(r => r.ID === jobId);
                if (row) {
                    row.RunCount = Number(row.RunCount ?? 0) + 1;
                    if (success) row.SuccessCount = Number(row.SuccessCount ?? 0) + 1;
                    else row.FailureCount = Number(row.FailureCount ?? 0) + 1;
                    row.LastRunAt = lastRunAt;
                    row.NextRunAt = nextRunAt;
                }
                return [{ Updated: 1 }];
            }
            return [{ permission_name: 'EXECUTE' }];
        }),
        GetEntityObject: vi.fn(async () => ({
            ID: 'run-1',
            ScheduledJobID: '',
            ExecutedByUserID: '',
            Status: 'Running',
            StartedAt: new Date(),
            CompletedAt: null,
            Success: null,
            ErrorMessage: null,
            Details: null,
            Save: vi.fn().mockResolvedValue(true),
        })),
    };

    const createInstance = vi.fn();
    return { pubSubState, dbState, fakeProvider, createInstance };
});

vi.mock('@memberjunction/core', () => ({
    BaseEngine: class {
        protected async Load(): Promise<void> {
            // Overridden per test via dbState
        }
        protected async HandleIndividualBaseEntityEvent(): Promise<boolean> {
            return true;
        }
        protected async OnExternalCacheChange(): Promise<void> {}
        public get ProviderToUse() { return fakeProvider; }
        public get RunViewProviderToUse() { return fakeProvider; }
        public get ContextUser() { return owner; }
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
    LocalCacheManager: {
        Instance: {
            IsInitialized: true,
            InvalidateEntityCaches: vi.fn().mockResolvedValue(undefined),
        },
    },
    LogError: vi.fn(),
    LogWarning: vi.fn(),
    LogStatusEx: vi.fn(),
    IsVerboseLoggingEnabled: vi.fn(() => false),
    RunView: class {
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            if (params.EntityName === 'MJ: Scheduled Job Runs') {
                return { Success: true, Results: [], TotalRowCount: 0 };
            }
            if (params.ExtraFilter) {
                const rows = dbState.rows.filter(r => params.ExtraFilter === `ID='${r.ID}'`);
                return { Success: true, Results: rows, TotalRowCount: rows.length };
            }
            return {
                Success: true,
                Results: [{ ID: 'newest', __mj_UpdatedAt: dbState.tableUpdatedAt }],
                TotalRowCount: dbState.rows.length,
            };
        }
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobTypeEntity: class {},
    MJScheduledJobRunEntity: class {},
}));

vi.mock('@memberjunction/scheduling-base-types', () => ({}));

const { processUUID } = vi.hoisted(() => ({
    processUUID: { current: '11111111-1111-1111-1111-111111111111' },
}));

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
        UUIDsEqual: actual.UUIDsEqual,
        RegisterClass: () => () => undefined,
        MJGlobal: {
            Instance: {
                get ProcessUUID() { return processUUID.current; },
                ClassFactory: FakeClassFactory(createInstance, (key) => key === 'TestDriver'),
            },
        },
    };
});

vi.mock('../NotificationManager', () => ({
    NotificationManager: { SendScheduledJobNotification: vi.fn() },
}));

import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';
import { UserInfo } from '@memberjunction/core';
import { SchedulingEngine } from '../ScheduledJobEngine';
import { BaseScheduledJob } from '../BaseScheduledJob';
import {
    SCHEDULED_JOBS_CHANGED_CHANNEL,
    FormatScheduledJobChangeMessage,
    ParseScheduledJobChangeMessage,
    PublishScheduledJobChange,
} from '../ScheduledJobChangeChannel';

class TestDriver extends BaseScheduledJob {
    public static ExecuteImpl: () => Promise<{ Success: boolean }> = async () => ({ Success: true });
    public override get IsHighFrequencyByDesign(): boolean { return true; }
    async Execute() { return TestDriver.ExecuteImpl(); }
    ValidateConfiguration() { return { Success: true, Errors: [] } as never; }
    FormatNotification() { return { Subject: '', Body: '', Priority: 'Normal' as const }; }
}

type JobRow = {
    ID: string;
    Name: string;
    Status: string;
    OwnerUserID: string;
    JobTypeID: string;
    CronExpression: string;
    Timezone: string;
    ConcurrencyMode: string;
    MissedRunPolicy: string;
    MaxRuntimeMinutes: number | null;
    NextRunAt: Date | null;
    LastRunAt: Date | null;
    StartAt: Date | null;
    EndAt: Date | null;
    RunImmediatelyIfNeverRun: boolean;
    RunCount: number;
    SuccessCount: number;
    FailureCount: number;
    Save: ReturnType<typeof vi.fn>;
};

function makeJob(id: string, overrides: Partial<JobRow> = {}): JobRow {
    return {
        ID: id,
        Name: `Job-${id}`,
        Status: 'Active',
        OwnerUserID: owner.ID,
        JobTypeID: 'type-1',
        CronExpression: '0 0 * * * *',
        Timezone: 'UTC',
        ConcurrencyMode: 'Skip',
        MissedRunPolicy: 'Skip',
        MaxRuntimeMinutes: null,
        NextRunAt: null,
        LastRunAt: null,
        StartAt: null,
        EndAt: null,
        RunImmediatelyIfNeverRun: false,
        RunCount: 0,
        SuccessCount: 0,
        FailureCount: 0,
        Save: vi.fn().mockResolvedValue(true),
        ...overrides,
    };
}

const flushMicrotasks = async (n = 30) => {
    for (let i = 0; i < n; i++) {
        await Promise.resolve();
    }
};

const START = new Date('2026-12-22T12:00:00.000Z');
const PEER_UUID = '22222222-2222-2222-2222-222222222222';

describe('ScheduledJobChangeChannel helpers', () => {
    beforeEach(() => {
        pubSubState.reset();
        processUUID.current = '11111111-1111-1111-1111-111111111111';
    });

    it('suppresses own-process echo case-insensitively', () => {
        const msg = FormatScheduledJobChangeMessage('11111111-1111-1111-1111-111111111111', 'save', 'job-1');
        expect(ParseScheduledJobChangeMessage(msg, '11111111-1111-1111-1111-111111111111'.toUpperCase())).toBe('own');
    });

    it('parses valid peer messages and falls back safely on malformed payloads', () => {
        const peerMsg = FormatScheduledJobChangeMessage(PEER_UUID, 'delete', 'job-9');
        expect(ParseScheduledJobChangeMessage(peerMsg, processUUID.current)).toEqual({
            Action: 'delete',
            JobID: 'job-9',
        });
        expect(ParseScheduledJobChangeMessage('not-json', processUUID.current)).toEqual({ Action: 'save' });
    });

    it('publishes onto SCHEDULED_JOBS_CHANGED_CHANNEL on shared pub/sub storage and skips local-only storage', async () => {
        expect(await PublishScheduledJobChange(fakeProvider.LocalStorageProvider, 'save', 'job-1')).toBe(true);
        expect(pubSubState.published).toHaveLength(1);
        expect(pubSubState.published[0].channel).toBe(SCHEDULED_JOBS_CHANGED_CHANNEL);

        pubSubState.sharedAcrossProcesses = false;
        expect(await PublishScheduledJobChange(fakeProvider.LocalStorageProvider, 'save', 'job-2')).toBe(false);
        expect(pubSubState.published).toHaveLength(1);
    });

    it('returns false after timeoutMs when PublishMessageAndWait hangs (does not stall saves)', async () => {
        vi.useFakeTimers();
        try {
            const hangingStorage = {
                SharedAcrossProcesses: true,
                IsPubSubEnabled: true,
                PublishMessageAndWait: () => new Promise<number>(() => { /* never settles */ }),
            };
            const pending = PublishScheduledJobChange(hangingStorage as never, 'save', 'job-hung', 2_000);
            await vi.advanceTimersByTimeAsync(2_000);
            expect(await pending).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('SchedulingEngine cross-process invalidation and wake-up (Ticket #5)', () => {
    const base = SchedulingEngineBase.Instance as unknown as {
        _scheduledJobs: JobRow[];
        _scheduledJobTypes: Array<{ ID: string; DriverClass: string }>;
        _jobsChanged: Subject<void>;
    };
    const engine = SchedulingEngine.Instance;
    const user = new UserInfo() as UserInfo;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(START);
        pubSubState.reset();
        dbState.reset();
        fakeProvider.ExecuteSQL.mockClear();
        TestDriver.ExecuteImpl = async () => ({ Success: true });
        createInstance.mockImplementation(() => new TestDriver());
        base._scheduledJobTypes = [{ ID: 'type-1', DriverClass: 'TestDriver' }];
        base._scheduledJobs = [];
        engine.JobReconcileIntervalMs = 0;

        // Wire engine.Config to clone current dbState.rows into base._scheduledJobs (Active-only)
        vi.spyOn(engine, 'Config').mockImplementation(async (forceRefresh?: boolean) => {
            if (forceRefresh || base._scheduledJobs.length === 0) {
                if (forceRefresh) dbState.configReloads++;
                base._scheduledJobs = dbState.rows
                    .filter(r => r.Status === 'Active')
                    .map(r => ({ ...(r as JobRow) }));
            }
            return true;
        });
    });

    afterEach(async () => {
        await engine.StopPolling({ waitForInflight: true });
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('subscribes on StartPolling and picks up 1st, 2nd, and 3rd peer saves while re-arming from a 55m sleep timer', async () => {
        const longJob = makeJob('job-long', {
            CronExpression: '0 0 * * * *',
            NextRunAt: new Date(START.getTime() + 55 * 60_000),
        });
        dbState.rows = [longJob];

        await engine.StartPolling(user);
        expect(pubSubState.subscribeCalls).toBe(1);
        expect(engine.ActivePollingInterval).toBe(55 * 60_000);

        // Save #1 from Process 2: new Active 30s job with NextRunAt = null
        dbState.rows.push(makeJob('job-1', { CronExpression: '*/30 * * * * *', NextRunAt: null }));
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-1'));
        await flushMicrotasks();

        expect(engine.ScheduledJobs.map(j => j.ID)).toContain('job-1');
        expect(engine.ScheduledJobs.find(j => j.ID === 'job-1')?.NextRunAt).toEqual(new Date('2026-12-22T12:00:30.000Z'));
        expect(engine.ActivePollingInterval).toBe(30_000);

        // Save #2 from Process 2: new Active 15s job with NextRunAt = null
        dbState.rows.push(makeJob('job-2', { CronExpression: '*/15 * * * * *', NextRunAt: null }));
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-2'));
        await flushMicrotasks();

        expect(engine.ScheduledJobs.map(j => j.ID)).toContain('job-2');
        expect(engine.ScheduledJobs.find(j => j.ID === 'job-2')?.NextRunAt).toEqual(new Date('2026-12-22T12:00:15.000Z'));
        expect(engine.ActivePollingInterval).toBe(15_000);

        // Save #3 from Process 2: new Active 5s job with NextRunAt = null
        dbState.rows.push(makeJob('job-3', { CronExpression: '*/5 * * * * *', NextRunAt: null }));
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-3'));
        await flushMicrotasks();

        expect(engine.ScheduledJobs.map(j => j.ID)).toContain('job-3');
        expect(engine.ScheduledJobs.find(j => j.ID === 'job-3')?.NextRunAt).toEqual(new Date('2026-12-22T12:00:05.000Z'));
        expect(engine.ActivePollingInterval).toBe(5_000);

        // Advancing 5 seconds MUST dispatch job-3 (proving the 55-minute timer was cancelled and re-armed!)
        const executeSpy = vi.spyOn(TestDriver.prototype, 'Execute');
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();
        expect(executeSpy).toHaveBeenCalledTimes(1);
    });

    it('wakes a suspended scheduler (0 active jobs at boot) when a peer creates the first Active job', async () => {
        dbState.rows = [];
        await engine.StartPolling(user);
        expect(engine.IsPolling).toBe(false);
        expect(pubSubState.subscribeCalls).toBe(1);

        dbState.rows = [makeJob('job-first', { CronExpression: '*/20 * * * * *', NextRunAt: null })];
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-first'));
        await flushMicrotasks();

        expect(engine.IsPolling).toBe(true);
        expect(engine.ScheduledJobs.map(j => j.ID)).toEqual(['job-first']);
        expect(engine.ActivePollingInterval).toBe(20_000);
    });

    it('applies a peer cron edit promptly and never overwrites NextRunAt with the stale cron even mid-execution', async () => {
        const job1 = makeJob('job-cron', {
            CronExpression: '*/30 * * * * *',
            NextRunAt: new Date('2026-12-22T12:00:05.000Z'),
        });
        dbState.rows = [job1];

        let finishExecution!: (res: { Success: boolean }) => void;
        TestDriver.ExecuteImpl = () => new Promise(resolve => { finishExecution = resolve; });

        await engine.StartPolling(user);

        // At 12:00:05Z job-cron starts executing while holding the old 30s cron
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();
        expect(finishExecution).toBeDefined();

        // While job-cron is STILL running, Process 2 edits its cron to every 10 minutes (`0 */10 * * * *`)
        // and MJScheduledJobEntityServer sets DB NextRunAt = 12:10:00Z
        dbState.rows[0] = makeJob('job-cron', {
            CronExpression: '0 */10 * * * *',
            NextRunAt: new Date('2026-12-22T12:10:00.000Z'),
        });
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-cron'));
        await flushMicrotasks();

        expect(engine.ScheduledJobs.find(j => j.ID === 'job-cron')?.CronExpression).toBe('0 */10 * * * *');

        // Now the in-flight execution finishes at 12:00:06Z
        await vi.advanceTimersByTimeAsync(1_000);
        finishExecution({ Success: true });
        await flushMicrotasks();

        // spUpdateScheduledJobStatistics MUST have written 12:10:00Z (new 10m cron), NOT 12:00:30Z (old 30s cron)!
        const statsCall = dbState.sprocCalls.find(c => c.sql.includes('spUpdateScheduledJobStatistics'));
        expect(statsCall).toBeDefined();
        expect((statsCall!.params[3] as Date).toISOString()).toBe('2026-12-22T12:10:00.000Z');
        expect((dbState.rows[0].NextRunAt as Date).toISOString()).toBe('2026-12-22T12:10:00.000Z');
    });

    it('coalesces overlapping peer invalidations arriving mid-reload so the latest change is never dropped', async () => {
        dbState.rows = [makeJob('job-long', { NextRunAt: new Date(START.getTime() + 55 * 60_000) })];
        await engine.StartPolling(user);

        let releaseFirstReload!: () => void;
        let reloadAttempts = 0;
        vi.spyOn(engine, 'Config').mockImplementation(async (forceRefresh?: boolean) => {
            if (forceRefresh) {
                reloadAttempts++;
                if (reloadAttempts === 1) {
                    await new Promise<void>(resolve => { releaseFirstReload = resolve; });
                }
                base._scheduledJobs = dbState.rows.filter(r => r.Status === 'Active').map(r => ({ ...(r as JobRow) }));
            }
            return true;
        });

        // Message 1 starts reload #1 and blocks
        dbState.rows.push(makeJob('job-a', { CronExpression: '*/30 * * * * *', NextRunAt: new Date(START.getTime() + 30_000) }));
        const p1 = pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-a'));
        await flushMicrotasks();
        expect(reloadAttempts).toBe(1);

        // Message 2 arrives WHILE reload #1 is in flight with a newer job-b
        dbState.rows.push(makeJob('job-b', { CronExpression: '*/10 * * * * *', NextRunAt: new Date(START.getTime() + 10_000) }));
        const p2 = pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-b'));
        await flushMicrotasks();
        expect(reloadAttempts).toBe(1); // Did NOT overlap!

        // Release reload #1 -> follow-up reload #2 runs and picks up job-b
        releaseFirstReload();
        await Promise.all([p1, p2]);
        await flushMicrotasks();

        expect(reloadAttempts).toBe(2);
        expect(engine.ScheduledJobs.map(j => j.ID)).toContain('job-b');
        expect(engine.ActivePollingInterval).toBe(10_000);
    });

    it('ignores self-echo messages published by this same process', async () => {
        dbState.rows = [makeJob('job-long', { NextRunAt: new Date(START.getTime() + 55 * 60_000) })];
        await engine.StartPolling(user);
        dbState.configReloads = 0;

        await pubSubState.deliver(
            SCHEDULED_JOBS_CHANGED_CHANNEL,
            FormatScheduledJobChangeMessage(processUUID.current, 'save', 'job-long')
        );
        await flushMicrotasks();

        expect(dbState.configReloads).toBe(0);
    });

    it('works cleanly without Redis (single-process fallback) and retries failed subscribe on ReconcileJobsIfDue', async () => {
        pubSubState.sharedAcrossProcesses = false;
        dbState.rows = [makeJob('job-local', { NextRunAt: new Date(START.getTime() + 60_000) })];
        await engine.StartPolling(user);
        expect(pubSubState.subscribeCalls).toBe(0);
        expect(engine.IsPolling).toBe(true);
        await engine.StopPolling({ waitForInflight: true });

        // Now enable shared storage, simulate transient subscribe failure at boot, then recovery
        pubSubState.sharedAcrossProcesses = true;
        pubSubState.subscribeShouldFail = true;
        engine.JobReconcileIntervalMs = 5_000;
        await engine.StartPolling(user);
        expect(pubSubState.subscribeCalls).toBe(1);

        pubSubState.subscribeShouldFail = false;
        await engine.ReconcileJobsIfDue(user, Date.now() + 10_000);
        await flushMicrotasks();
        expect(pubSubState.subscribeCalls).toBe(2);
    });

    it('updates the post-write live entry when a reload replaces ScheduledJobs mid-spUpdateScheduledJobStatistics', async () => {
        const job1 = makeJob('job-race', {
            CronExpression: '0 * * * * *',
            NextRunAt: new Date('2026-12-22T12:00:05.000Z'),
        });
        const jobOther = makeJob('job-other', {
            CronExpression: '0 0 * * * *',
            NextRunAt: new Date('2026-12-22T13:00:00.000Z'),
        });
        dbState.rows = [job1, jobOther];

        let releaseStatsWrite!: () => void;
        let statsWriteStarted = false;
        dbState.onStatsUpdate = () => {
            statsWriteStarted = true;
            return new Promise<void>(resolve => { releaseStatsWrite = resolve; });
        };

        await engine.StartPolling(user);

        // At 12:00:05Z job-race runs and pauses inside spUpdateScheduledJobStatistics
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();
        expect(statsWriteStarted).toBe(true);

        // While spUpdateScheduledJobStatistics is STILL in flight, a peer edits job-other,
        // triggering a reload that replaces engine.ScheduledJobs with fresh objects carrying
        // job-race's OLD NextRunAt (12:00:05Z)!
        dbState.rows[1] = makeJob('job-other', {
            CronExpression: '0 */30 * * * *',
            NextRunAt: new Date('2026-12-22T12:30:00.000Z'),
        });
        await pubSubState.deliver(
            SCHEDULED_JOBS_CHANGED_CHANNEL,
            FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-other')
        );
        await flushMicrotasks();

        const replacedLiveEntry = engine.ScheduledJobs.find(j => j.ID === 'job-race')!;
        expect(replacedLiveEntry.NextRunAt?.toISOString()).toBe('2026-12-22T12:00:05.000Z');

        // Now spUpdateScheduledJobStatistics finishes -> MUST update the REPLACED live entry!
        releaseStatsWrite();
        await flushMicrotasks();

        expect(replacedLiveEntry.NextRunAt?.toISOString()).toBe('2026-12-22T12:01:00.000Z');
        expect(replacedLiveEntry.RunCount).toBe(1);
    });

    it('uses the updated Timezone when a peer edits only Timezone during a run', async () => {
        // 0 0 9 * * * in UTC at 12:00:06Z -> next day 09:00Z
        // 0 0 9 * * * in America/New_York (UTC-5 in Dec) at 12:00:06Z (07:00:06 EST) -> same day 14:00:00Z!
        const job1 = makeJob('job-tz', {
            CronExpression: '0 0 9 * * *',
            Timezone: 'UTC',
            NextRunAt: new Date('2026-12-22T12:00:05.000Z'),
        });
        dbState.rows = [job1];

        let finishExecution!: (res: { Success: boolean }) => void;
        TestDriver.ExecuteImpl = () => new Promise(resolve => { finishExecution = resolve; });

        await engine.StartPolling(user);
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();

        // Peer edits Timezone to America/New_York mid-run (keeping DB NextRunAt in the past to force recomputation)
        dbState.rows[0] = makeJob('job-tz', {
            CronExpression: '0 0 9 * * *',
            Timezone: 'America/New_York',
            NextRunAt: new Date('2026-12-22T12:00:05.000Z'),
        });
        await pubSubState.deliver(
            SCHEDULED_JOBS_CHANGED_CHANNEL,
            FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-tz')
        );
        await flushMicrotasks();

        await vi.advanceTimersByTimeAsync(1_000);
        finishExecution({ Success: true });
        await flushMicrotasks();

        const statsCall = dbState.sprocCalls.find(c => c.sql.includes('spUpdateScheduledJobStatistics'));
        expect((statsCall!.params[3] as Date).toISOString()).toBe('2026-12-22T14:00:00.000Z');
    });

    it('preserves a caller-set future NextRunAt saved alongside a mid-run cron edit', async () => {
        const job1 = makeJob('job-explicit-next', {
            CronExpression: '*/30 * * * * *',
            NextRunAt: new Date('2026-12-22T12:00:05.000Z'),
        });
        dbState.rows = [job1];

        let finishExecution!: (res: { Success: boolean }) => void;
        TestDriver.ExecuteImpl = () => new Promise(resolve => { finishExecution = resolve; });

        await engine.StartPolling(user);
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();

        // Peer edits cron AND sets an explicit future NextRunAt = 2026-12-23T00:00:00Z
        const explicitNext = new Date('2026-12-23T00:00:00.000Z');
        dbState.rows[0] = makeJob('job-explicit-next', {
            CronExpression: '0 */10 * * * *',
            NextRunAt: explicitNext,
        });
        await pubSubState.deliver(
            SCHEDULED_JOBS_CHANGED_CHANNEL,
            FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-explicit-next')
        );
        await flushMicrotasks();

        await vi.advanceTimersByTimeAsync(1_000);
        finishExecution({ Success: true });
        await flushMicrotasks();

        const statsCall = dbState.sprocCalls.find(c => c.sql.includes('spUpdateScheduledJobStatistics'));
        expect((statsCall!.params[3] as Date).toISOString()).toBe('2026-12-23T00:00:00.000Z');
    });

    it('unsubscribes from the cross-process channel on StopPolling({ waitForInflight: true })', async () => {
        dbState.rows = [makeJob('job-stop', { NextRunAt: new Date(START.getTime() + 60_000) })];
        await engine.StartPolling(user);
        expect(pubSubState.subscribeCalls).toBe(1);
        expect(pubSubState.unsubscribeCalls).toBe(0);

        await engine.StopPolling({ waitForInflight: true });
        expect(pubSubState.unsubscribeCalls).toBe(1);

        dbState.configReloads = 0;
        await pubSubState.deliver(
            SCHEDULED_JOBS_CHANGED_CHANNEL,
            FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-after-stop')
        );
        await flushMicrotasks();
        expect(dbState.configReloads).toBe(0);
    });

    it('immediately unsubscribes when StopPolling({ waitForInflight: true }) runs while SubscribeToChannel is still pending', async () => {
        let resolveSubscribe!: () => void;
        pubSubState.subscribeGate = () => new Promise<void>(resolve => { resolveSubscribe = resolve; });
        dbState.rows = [makeJob('job-gen', { NextRunAt: new Date(START.getTime() + 60_000) })];

        const startPromise = engine.StartPolling(user);
        await flushMicrotasks();
        expect(pubSubState.subscribeCalls).toBe(1);

        // Shut down BEFORE SubscribeToChannel resolves
        await engine.StopPolling({ waitForInflight: true });
        expect(pubSubState.unsubscribeCalls).toBe(0);

        // Now SubscribeToChannel resolves -> generation mismatch MUST immediately call unsubscribe()!
        resolveSubscribe();
        await startPromise;
        await flushMicrotasks();
        expect(pubSubState.unsubscribeCalls).toBe(1);
    });

    /** Starts one run of `job`, applies `edit` to its row as a peer save, then finishes the run. */
    const runWithPeerEdit = async (job: JobRow, edit: Partial<JobRow>): Promise<void> => {
        dbState.rows = [job];
        let finish!: (result: { Success: boolean }) => void;
        TestDriver.ExecuteImpl = () => new Promise(resolve => { finish = resolve; });
        await engine.StartPolling(user);
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();
        dbState.rows[0] = { ...dbState.rows[0], ...edit };
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', job.ID));
        await flushMicrotasks();
        finish({ Success: true });
        await flushMicrotasks(100);
    };
    const dueInFiveSeconds = () => new Date(START.getTime() + 5_000);

    it('reloads again when a peer reload that started before the statistics write finishes after it', async () => {
        dbState.rows = [makeJob('job-overlap', { NextRunAt: dueInFiveSeconds() })];
        let finish!: (result: { Success: boolean }) => void;
        TestDriver.ExecuteImpl = () => new Promise(resolve => { finish = resolve; });
        await engine.StartPolling(user);
        await vi.advanceTimersByTimeAsync(5_000);
        await flushMicrotasks();

        const config = vi.mocked(engine.Config);
        const reload = config.getMockImplementation()!;
        let landReload!: () => void;
        config.mockImplementationOnce(async () => {
            const staleRows = dbState.rows.map(r => ({ ...(r as JobRow) }));
            await new Promise<void>(resolve => { landReload = resolve; });
            base._scheduledJobs = staleRows;
            return true;
        });
        config.mockImplementation(reload);
        const delivered = pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'other'));
        await flushMicrotasks();
        finish({ Success: true });
        await flushMicrotasks(100);
        landReload();
        await delivered;

        expect(engine.ScheduledJobs[0].NextRunAt).toEqual(new Date('2026-12-22T13:00:00.000Z'));
    });

    it('records a successful run from the original schedule when a peer saves an invalid cron during it', async () => {
        await runWithPeerEdit(makeJob('job-bad-cron', { NextRunAt: dueInFiveSeconds() }), { CronExpression: 'not a cron' });

        expect(dbState.rows[0]).toMatchObject({
            RunCount: 1,
            SuccessCount: 1,
            FailureCount: 0,
            NextRunAt: new Date('2026-12-22T13:00:00.000Z'),
        });
    });

    it('uses the saved schedule when a peer edits the cron and pauses the job during its run', async () => {
        const savedNextRun = new Date('2026-12-23T03:00:00.000Z');
        await runWithPeerEdit(
            makeJob('job-paused', { CronExpression: '*/30 * * * * *', NextRunAt: dueInFiveSeconds() }),
            { Status: 'Paused', CronExpression: '0 0 3 * * *', NextRunAt: savedNextRun }
        );

        expect(dbState.rows[0]).toMatchObject({ RunCount: 1, NextRunAt: savedNextRun });
    });

    it('retries a failed subscribe with no active jobs and no reconcile check, reloads, and unsubscribes on shutdown', async () => {
        pubSubState.subscribeShouldFail = true;
        await engine.StartPolling(user);
        expect(pubSubState.subscribeCalls).toBe(1);

        dbState.rows = [makeJob('job-missed', { CronExpression: '0 */10 * * * *' })];
        pubSubState.subscribeShouldFail = false;
        await vi.advanceTimersByTimeAsync(60_000);
        await flushMicrotasks();

        expect(pubSubState.subscribeCalls).toBe(2);
        expect(engine.ScheduledJobs.map(j => j.ID)).toEqual(['job-missed']);
        await engine.StopPolling({ waitForInflight: true });
        expect(pubSubState.unsubscribeCalls).toBe(1);
    });

    it('writes nothing and drops the subscription when polling stops during the subscribe', async () => {
        const storage = fakeProvider.LocalStorageProvider;
        const unsubscribe = vi.fn();
        let subscribed!: () => void;
        vi.spyOn(storage, 'SubscribeToChannel').mockImplementation(
            () => new Promise(resolve => { subscribed = () => resolve(unsubscribe); })
        );
        const job = makeJob('job-stopped');
        dbState.rows = [job];

        const starting = engine.StartPolling(user);
        await flushMicrotasks();
        await engine.StopPolling({ waitForInflight: true });
        subscribed();
        await starting;

        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(job.Save).not.toHaveBeenCalled();
    });

    it('retries a peer reload that failed until it succeeds', async () => {
        dbState.rows = [makeJob('job-long', { NextRunAt: new Date(START.getTime() + 55 * 60_000) })];
        await engine.StartPolling(user);
        dbState.rows.push(makeJob('job-new', { CronExpression: '0 */10 * * * *' }));

        const loaded = vi.spyOn(SchedulingEngineBase.Instance, 'LastJobLoadSucceeded', 'get').mockReturnValue(false);
        vi.mocked(engine.Config).mockImplementationOnce(async () => true);
        await pubSubState.deliver(SCHEDULED_JOBS_CHANGED_CHANNEL, FormatScheduledJobChangeMessage(PEER_UUID, 'save', 'job-new'));
        expect(engine.ScheduledJobs.map(j => j.ID)).toEqual(['job-long']);

        loaded.mockReturnValue(true);
        await vi.advanceTimersByTimeAsync(60_000);
        await flushMicrotasks();
        expect(engine.ScheduledJobs.map(j => j.ID)).toEqual(['job-long', 'job-new']);
    });
});
