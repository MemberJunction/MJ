/**
 * #6217: the scheduler wakes only when a job, or a work-gated driver's work, is due.
 *
 * Runs the real SchedulingEngineBase (interval math) under the real SchedulingEngine (timer, due
 * checks, gate wiring) with a fake driver whose pending work the test controls. Lock acquisition and
 * job execution are spied out; the questions here are when the engine wakes and what it runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import type { RunViewParams } from '@memberjunction/core';
import type { MJEvent } from '@memberjunction/global';

vi.mock('os', () => ({
    default: { hostname: () => 'test-host' },
    hostname: () => 'test-host',
}));

const { dbCalls, fakeProvider, jobTable, readTimestamp, memorySchedule } = vi.hoisted(() => {
    const readTimestamp = vi.fn<(params: RunViewParams) => Date | null>(() => null);
    const memorySchedule = vi.fn<() => { Eligible: boolean; MaintenanceAt: Date | null }>();
    const dbCalls = { runView: 0, executeSQL: 0 };
    /** What the reconcile probe sees in the job table: its row count and newest update. */
    const jobTable = { count: 1, newest: '2026-11-03T00:00:00.000Z' };
    const fakeProvider = {
        MJCoreSchemaName: '__mj',
        EntityByName: () => ({ SchemaName: '__mj', BaseView: 'vwRecordProcesses' }),
        ExecuteSQL: async (): Promise<Array<Record<string, unknown>>> => {
            dbCalls.executeSQL++;
            return [{ permission_name: 'EXECUTE' }];
        },
    };
    return { dbCalls, fakeProvider, jobTable, readTimestamp, memorySchedule };
});

vi.mock('@memberjunction/core', () => ({
    BaseEntity: { BaseEventCode: 'BaseEntity' },
    BaseEngine: class {
        protected async Load(): Promise<void> {
            // rows are seeded directly by the tests
        }
        protected async HandleIndividualBaseEntityEvent(): Promise<boolean> {
            return true;
        }
        protected async OnExternalCacheChange(): Promise<void> {
            // no-op
        }
        public get ProviderToUse(): typeof fakeProvider {
            return fakeProvider;
        }
        public get RunViewProviderToUse(): Record<string, never> {
            return {};
        }
        public get ContextUser(): { ID: string } {
            return { ID: 'user-1' };
        }
        static getInstance<T>(): T {
            const ctor = this as unknown as { __instance?: T } & (new () => T);
            if (!ctor.__instance) {
                ctor.__instance = new ctor();
            }
            return ctor.__instance;
        }
    },
    UserInfo: class UserInfo { ID = 'user-1'; },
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
        static FromMetadataProvider(provider: object) {
            expect(provider).toBe(fakeProvider);
            return new this();
        }
        async RunViews(params: RunViewParams[], user: UserInfo) {
            expect(user.ID).toBe('user-1');
            dbCalls.runView++;
            return params.map(query => {
                const row: Record<string, Date> = {};
                for (const field of query.Fields ?? []) {
                    const timestamp = readTimestamp({ ...query, Fields: [field] });
                    if (timestamp) row[field] = timestamp;
                }
                return { Success: true, Results: Object.keys(row).length ? [row] : [] };
            });
        }
        async RunView(params: { EntityName: string }): Promise<{ Success: boolean; Results: unknown[]; TotalRowCount: number }> {
            dbCalls.runView++;
            if (params.EntityName === 'MJ: Scheduled Job Runs') {
                // The dead-holder check after a lock is won: no run is left Running in these tests.
                return { Success: true, Results: [], TotalRowCount: 0 };
            }
            return { Success: true, Results: [{ ID: 'newest', __mj_UpdatedAt: jobTable.newest }], TotalRowCount: jobTable.count };
        }
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobTypeEntity: class {},
    MJScheduledJobRunEntity: class {},
}));

vi.mock('@memberjunction/scheduling-base-types', () => ({}));
vi.mock('@memberjunction/ai-core-plus', () => ({}));
vi.mock('@memberjunction/ai-agents', () => ({ GetMemoryManagerSchedule: memorySchedule, EXTRACTED_PENDING_NOTE_TTL_DAYS: 7 }));
vi.mock('@memberjunction/ai-prompts', () => ({}));
vi.mock('@memberjunction/record-set-processor', () => ({}));
vi.mock('@memberjunction/actions', () => ({}));
vi.mock('@memberjunction/templates', () => ({}));
vi.mock('@memberjunction/notifications', () => ({}));
const activity = new Subject<MJEvent>();

const { createInstance } = vi.hoisted(() => ({ createInstance: vi.fn() }));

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
        ToEpochMs: actual.ToEpochMs, UUIDSet: actual.UUIDSet, UUIDMap: actual.UUIDMap, RequiresSubclass: actual.RequiresSubclass,
        UUIDsEqual: actual.UUIDsEqual, SafeJSONParse: actual.SafeJSONParse, MJEventType: actual.MJEventType, SafeExpressionEvaluator: actual.SafeExpressionEvaluator,
        RegisterClass: () => () => undefined,
        MJGlobal: { Instance: { ClassFactory: FakeClassFactory(createInstance), GetEventListener: () => activity } },
    };
});

vi.mock('../NotificationManager', () => ({
    NotificationManager: { SendScheduledJobNotification: vi.fn() },
}));

import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { UserInfo } from '@memberjunction/core';
import { AgentScheduledJobDriver } from '../drivers/AgentScheduledJobDriver';
import { RecordProcessScheduledJobDriver } from '../drivers/RecordProcessScheduledJobDriver';
import { UserRoutineDispatcherDriver } from '../drivers/UserRoutineDispatcherDriver';
import { SchedulingEngine } from '../ScheduledJobEngine';
import { BaseScheduledJob } from '../BaseScheduledJob';
import type { ScheduledJobResult, NotificationContent } from '@memberjunction/scheduling-base-types';
import type { ValidationResult } from '@memberjunction/core';

/** A work-gated driver whose pending work the test sets. */
class FakeGatedDriver extends BaseScheduledJob {
    public WorkDue: Date | null | undefined = null;
    public Prepared = 0;
    public readonly Changed = new Subject<void>();
    public override get IsHighFrequencyByDesign(): boolean {
        return true; // keeps the high-frequency banner out of the test output
    }
    public override NextWorkDueAt(): Date | null | undefined {
        return this.WorkDue;
    }
    public override async PrepareWorkGate(): Promise<void> {
        this.Prepared++;
    }
    public override get WorkGateChanged$() {
        return this.Changed.asObservable();
    }
    async Execute(): Promise<ScheduledJobResult> {
        return { Success: true };
    }
    ValidateConfiguration(): ValidationResult {
        return { Success: true, Errors: [] } as unknown as ValidationResult;
    }
    FormatNotification(): NotificationContent {
        return { Subject: '', Body: '', Priority: 'Normal' };
    }
}

/** An ordinary driver: not gated. */
class FakePlainDriver extends FakeGatedDriver {
    public override NextWorkDueAt(): Date | null | undefined {
        return undefined;
    }
    public override get WorkGateChanged$() {
        return null;
    }
}

type JobRow = Pick<MJScheduledJobEntity, 'ID' | 'Name' | 'Status' | 'JobTypeID' | 'CronExpression' | 'Timezone' | 'ConcurrencyMode' | 'MaxRuntimeMinutes'> & {
    Configuration?: string;
    NextRunAt: Date | null;
    StartAt: Date | null;
    EndAt: Date | null;
    MissedRunPolicy: MJScheduledJobEntity['MissedRunPolicy'];
};

type BaseInternals = { _scheduledJobs: JobRow[]; _scheduledJobTypes: Array<{ ID: string; DriverClass: string }> };
type EngineInternals = {
    tryAcquireLock: (jobId: string) => Promise<{ acquired: boolean; token?: string }>;
    executeJobWithLock: (job: JobRow) => Promise<null>;
    initializeNextRunTimes: () => Promise<void>;
    cleanupStaleLocks: () => Promise<void>;
    probeLockSprocPermissions: () => Promise<void>;
    gateDrivers: Map<string, BaseScheduledJob | null>;
    onBaseJobsChanged: () => Promise<void>;
    _lastReconcileAt: number;
    _jobTableSnapshot?: unknown;
};

const START = new Date('2026-11-03T12:00:30.000Z');
const MINUTE = 60_000;

function job(id: string, jobTypeID: string, nextRunAt: Date | null): JobRow {
    return {
        ID: id,
        Name: id,
        Status: 'Active',
        JobTypeID: jobTypeID,
        CronExpression: '0 * * * * *',
        Timezone: 'UTC',
        ConcurrencyMode: 'Skip',
        MaxRuntimeMinutes: null,
        NextRunAt: nextRunAt,
        StartAt: null,
        EndAt: null,
        MissedRunPolicy: 'Skip',
    };
}

describe('SchedulingEngine work gate (#6217)', () => {
    const base = SchedulingEngineBase.Instance as unknown as BaseInternals;
    const engine = SchedulingEngine.Instance;
    const internals = engine as unknown as EngineInternals;
    let gated: FakeGatedDriver;
    let plain: FakePlainDriver;
    let executed: string[];

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(START);
        gated = new FakeGatedDriver();
        plain = new FakePlainDriver();
        internals.gateDrivers.clear();
        createInstance.mockImplementation((_base: unknown, key: string) => (key === 'Gated' ? gated : plain));
        base._scheduledJobTypes = [{ ID: 'type-gated', DriverClass: 'Gated' }, { ID: 'type-plain', DriverClass: 'Plain' }];
        executed = [];
        vi.spyOn(internals, 'initializeNextRunTimes').mockResolvedValue(undefined);
        vi.spyOn(internals, 'cleanupStaleLocks').mockResolvedValue(undefined);
        vi.spyOn(internals, 'probeLockSprocPermissions').mockResolvedValue(undefined);
        vi.spyOn(internals, 'tryAcquireLock').mockResolvedValue({ acquired: true, token: 't' });
        vi.spyOn(internals, 'executeJobWithLock').mockImplementation(async (j: JobRow) => {
            executed.push(j.ID);
            // the real method advances NextRunAt to the next cron occurrence
            j.NextRunAt = new Date(Math.ceil((Date.now() + 1) / MINUTE) * MINUTE);
            return null;
        });
        engine.WorkGateRefreshMs = 60 * MINUTE;
        engine.JobReconcileIntervalMs = 0;
        internals._lastReconcileAt = 0;
        internals._jobTableSnapshot = undefined;
        jobTable.count = 1;
        jobTable.newest = '2026-11-03T00:00:00.000Z';
        dbCalls.runView = 0;
        dbCalls.executeSQL = 0;
    });

    afterEach(async () => {
        await engine.StopPolling({ waitForInflight: true });
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    const user = new UserInfo() as UserInfo;

    describe('shipped maintenance jobs (#8666)', () => {
        const memoryID = 'ddfb765d-9266-4c25-b6b1-49bd42185fb2';
        const stewardID = '0798cd7d-60f0-4baf-ba4a-20e0959a13e3';
        const hour = 60 * MINUTE;
        let memory: AgentScheduledJobDriver;
        let steward: RecordProcessScheduledJobDriver;

        beforeEach(() => {
            memory = new AgentScheduledJobDriver();
            steward = new RecordProcessScheduledJobDriver();
            const drivers = [memory, steward, new UserRoutineDispatcherDriver()];
            base._scheduledJobTypes = drivers.map(driver => ({ ID: driver.constructor.name, DriverClass: driver.constructor.name }));
            createInstance.mockImplementation((_base: object, key: string) => drivers.find(d => d.constructor.name === key));
            const firstQuarter = new Date(START.getTime() + 15 * MINUTE);
            base._scheduledJobs = [
                { ...job(memoryID, memory.constructor.name, firstQuarter), CronExpression: '0 */15 * * * *',
                    Configuration: JSON.stringify({ AgentID: 'a1575099-1576-45e9-a6fd-88102fb7e510' }) },
                { ...job(stewardID, steward.constructor.name, firstQuarter), CronExpression: '0 */15 * * * *',
                    Configuration: JSON.stringify({ RecordProcessID: 'a6e7d1b2-5439-4e8b-9c1d-7f3e2a1b4c5d' }) },
                job('dispatcher', UserRoutineDispatcherDriver.name, START),
            ];
            readTimestamp.mockReset().mockReturnValue(null);
            memorySchedule.mockReset().mockReturnValue({ Eligible: true, MaintenanceAt: null });
        });

        it('shares a single probe when startup and schedule change notifications overlap', async () => {
            const schedule = base._scheduledJobs[0] as MJScheduledJobEntity;
            const prepare = () => memory.PrepareWorkGate(user, SchedulingEngineBase.Instance.ProviderToUse, hour, [schedule]);
            await Promise.all([prepare(), prepare(), prepare()]);
            expect(memorySchedule).toHaveBeenCalledTimes(1);
            expect(memory.NextWorkDueAt(schedule, START)).toBeNull();
        });

        it('makes zero scheduler calls for a full idle hour across four cron boundaries', async () => {
            // Leave reconciliation enabled, with the deployment safety refresh outside the observed hour.
            engine.WorkGateRefreshMs = 2 * hour;
            engine.JobReconcileIntervalMs = 5 * MINUTE;
            await engine.StartPolling(user);
            expect(readTimestamp).toHaveBeenCalled();
            const startup = { ...dbCalls };
            await vi.advanceTimersByTimeAsync(hour);
            expect(dbCalls).toEqual(startup);
            expect(internals.tryAcquireLock).not.toHaveBeenCalled();
            expect(executed).toEqual([]);
        });

        it('re-arms on new conversation activity and consumes only work before the successful checkpoint', async () => {
            await engine.StartPolling(user);
            const message = new Date(START.getTime() + MINUTE);
            readTimestamp.mockImplementation(q => q.EntityName === 'MJ: Conversation Details' ? message : null);
            activity.next({ component: {}, event: 'ComponentEvent', eventCode: 'BaseEntity',
                args: { type: 'save', entityName: 'MJ: Conversation Details', provider: fakeProvider } });
            await vi.advanceTimersByTimeAsync(15 * MINUTE);
            expect(executed).toEqual([memoryID]);
            const schedule = base._scheduledJobs[0] as MJScheduledJobEntity;
            readTimestamp.mockImplementation(q => q.Fields?.[0] === 'StartedAt' ? START : q.EntityName === 'MJ: Conversation Details' ? message : null);
            await memory.RefreshWorkGateAfterRun(schedule, user, SchedulingEngineBase.Instance.ProviderToUse);
            expect(memory.NextWorkDueAt(schedule, START)).toBeInstanceOf(Date);
            readTimestamp.mockImplementation(q => q.Fields?.[0] === 'StartedAt' ? new Date() : q.EntityName === 'MJ: Conversation Details' ? message : null);
            await memory.RefreshWorkGateAfterRun(schedule, user, SchedulingEngineBase.Instance.ProviderToUse);
            expect(memory.NextWorkDueAt(schedule, START)).toBeNull();
        });

        it('keeps ordinary and repurposed jobs on their cron without any maintenance reads', async () => {
            base._scheduledJobs[0].ID = 'custom';
            base._scheduledJobs[1].Configuration = JSON.stringify({ RecordProcessID: 'different' });
            await engine.StartPolling(user);
            await vi.advanceTimersByTimeAsync(15 * MINUTE);
            expect(executed).toEqual(['custom', stewardID]);
            expect(readTimestamp).not.toHaveBeenCalled();
            expect(memorySchedule).not.toHaveBeenCalled();
        });

        it('does not dispatch extraction when no agents use memory', async () => {
            memorySchedule.mockReturnValue({ Eligible: false, MaintenanceAt: null });
            readTimestamp.mockImplementation(q => q.EntityName === 'MJ: Conversation Details' ? START : null);
            await engine.StartPolling(user);
            await vi.advanceTimersByTimeAsync(15 * MINUTE);
            expect(executed).toEqual([]);
        });

        it('wakes for pending note expiration before daily maintenance', async () => {
            memorySchedule.mockReturnValue({ Eligible: true, MaintenanceAt: new Date(START.getTime() + hour) });
            readTimestamp.mockImplementation(q => q.Fields?.[0] === 'ExpiresAt' ? new Date(START.getTime() + 20 * MINUTE) : null);
            await engine.StartPolling(user);
            expect(engine.ActivePollingInterval).toBe(20 * MINUTE);
            await vi.advanceTimersByTimeAsync(20 * MINUTE);
            expect(executed).toEqual([memoryID]);
        });

        it('brackets every nested pipeline identifier for PostgreSQL on both runs and versions', async () => {
            const schedule = base._scheduledJobs[1] as MJScheduledJobEntity;
            await steward.PrepareWorkGate(user, SchedulingEngineBase.Instance.ProviderToUse, hour, [schedule]);
            // PostgreSQL can infer bare names only from the outer entity. In particular it
            // cannot recover the case of vwRecordProcesses or WorkType in this subquery.
            const filters = readTimestamp.mock.calls.map(([query]) => query)
                .filter(q => typeof q.ExtraFilter === 'string' && q.ExtraFilter.includes('SELECT'));
            expect(filters.map(q => q.EntityName).sort()).toEqual([
                'MJ: Feature Pipeline Versions', 'MJ: Process Runs', 'MJ: Process Runs',
            ]);
            for (const query of filters) {
                expect(query.ExtraFilter).toContain(
                    "[RecordProcessID] IN (SELECT [ID] FROM [__mj].[vwRecordProcesses] WHERE [WorkType]='Infer' AND [Status]='Active')"
                );
            }
        });

        it.each(['backfill', 'version'])('sleeps after its own writes but wakes on a subsequent %s', async change => {
            const schedule = base._scheduledJobs[1] as MJScheduledJobEntity;
            const provider = SchedulingEngineBase.Instance.ProviderToUse;
            const active = new Date(START.getTime() - hour);
            readTimestamp.mockImplementation(q => q.EntityName === 'MJ: Record Processes' ? active : null);
            await steward.PrepareWorkGate(user, provider, hour, [schedule]);
            expect(steward.NextWorkDueAt(schedule, START)).toEqual(START);

            let backfill = new Date(START.getTime() + MINUTE);
            const end = new Date(START.getTime() + 2 * MINUTE);
            let version = end; // Writes can share the completion timestamp at millisecond precision.
            vi.setSystemTime(end);
            readTimestamp.mockImplementation(q => {
                if (q.EntityName === 'MJ: Record Processes') return active;
                if (q.EntityName === 'MJ: Feature Pipeline Versions') return version;
                if (q.EntityName !== 'MJ: Process Runs') return null;
                if (q.OrderBy === 'EndTime DESC') return q.Fields?.[0] === 'StartTime' ? START : end;
                return typeof q.ExtraFilter === 'string' && q.ExtraFilter.includes("Status<>'Running'") ? backfill : null;
            });
            await steward.RefreshWorkGateAfterRun(schedule, user, provider);
            expect(steward.NextWorkDueAt(schedule, end)).toBeNull();

            const later = new Date(end.getTime() + 1);
            if (change === 'version') version = later;
            else backfill = later;
            vi.setSystemTime(later);
            await steward.RefreshWorkGateAfterRun(schedule, user, provider);
            expect(steward.NextWorkDueAt(schedule, later)).toEqual(later);
        });

        it('preserves pin changes that arrive while the Steward is running', async () => {
            const schedule = base._scheduledJobs[1] as MJScheduledJobEntity;
            const end = new Date(START.getTime() + 2 * MINUTE);
            vi.setSystemTime(end);
            readTimestamp.mockImplementation(q => {
                if (q.Fields?.[0] === 'StartTime') return START;
                if (q.Fields?.[0] === 'EndTime') return end;
                if (q.EntityName === 'MJ: Record Processes') return new Date(START.getTime() - hour);
                return q.EntityName === 'MJ: AI Prompts' ? new Date(START.getTime() + MINUTE) : null;
            });
            await steward.PrepareWorkGate(user, SchedulingEngineBase.Instance.ProviderToUse, hour, [schedule]);
            expect(steward.NextWorkDueAt(schedule, end)).toEqual(end);
        });

        it('gates a recreated steward schedule and wakes for a new version discovered during reconciliation', async () => {
            base._scheduledJobs[1].ID = 'recreated-job';
            const old = new Date(START.getTime() - hour);
            readTimestamp.mockImplementation(q => q.OrderBy === 'EndTime DESC' ? START : q.EntityName === 'MJ: Record Processes' ? old : null);
            await engine.StartPolling(user);
            expect(engine.ActivePollingInterval).toBe(hour);
            readTimestamp.mockImplementation(q => q.OrderBy === 'EndTime DESC' ? START : q.EntityName === 'MJ: Record Processes' ? old :
                q.EntityName === 'MJ: Feature Pipeline Versions' ? new Date() : null);
            await vi.advanceTimersByTimeAsync(hour);
            expect(executed).toEqual(['recreated-job']);
        });

        it('revisits a deferred backfill once the running process would be considered stale', async () => {
            readTimestamp.mockImplementation(q => q.OrderBy === 'EndTime DESC' ? START :
                q.EntityName === 'MJ: Record Processes' ? new Date(START.getTime() - hour) :
                typeof q.ExtraFilter === 'string' && q.ExtraFilter.includes("Status='Running'") ? START : null);
            await engine.StartPolling(user);
            expect(engine.ActivePollingInterval).toBe(30 * MINUTE);
            await vi.advanceTimersByTimeAsync(30 * MINUTE);
            expect(executed).toEqual([stewardID]);
        });

        it('fails open to the original cron when the work probe fails', async () => {
            readTimestamp.mockImplementation(q => {
                if (q.EntityName === 'MJ: Record Processes') throw new Error('Unavailable');
                return null;
            });
            await engine.StartPolling(user);
            await vi.advanceTimersByTimeAsync(15 * MINUTE);
            expect(executed).toEqual([stewardID]);
        });
    });

    it('never runs or wakes for a gated job with nothing pending, over an hour', async () => {
        base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE))];
        gated.WorkDue = null;

        await engine.StartPolling(user);
        expect(engine.ActivePollingInterval).toBe(60 * MINUTE);

        await vi.advanceTimersByTimeAsync(59 * MINUTE);
        expect(executed).toEqual([]);
        expect(dbCalls.runView + dbCalls.executeSQL).toBe(0);
    });

    it('arms the timer for the work-due time and runs the gated job once then', async () => {
        base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE))];
        gated.WorkDue = new Date(START.getTime() + 10 * MINUTE);

        await engine.StartPolling(user);
        expect(engine.ActivePollingInterval).toBe(10 * MINUTE);

        await vi.advanceTimersByTimeAsync(10 * MINUTE - 1_000);
        expect(executed).toEqual([]);

        gated.WorkDue = new Date(START.getTime() + 10 * MINUTE); // still pending when the timer fires
        await vi.advanceTimersByTimeAsync(1_000);
        expect(executed).toEqual(['dispatcher']);

        gated.WorkDue = null; // the run consumed the work
        gated.Changed.next();
        await vi.advanceTimersByTimeAsync(30 * MINUTE);
        expect(executed).toEqual(['dispatcher']);
    });

    it('re-arms the timer when the gate reports new work after polling started', async () => {
        base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE))];
        gated.WorkDue = null;
        await engine.StartPolling(user);
        expect(engine.ActivePollingInterval).toBe(60 * MINUTE);

        gated.WorkDue = new Date(START.getTime() + 2 * MINUTE);
        gated.Changed.next();
        expect(engine.ActivePollingInterval).toBe(2 * MINUTE);

        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        expect(executed).toEqual(['dispatcher']);
    });

    it('runs a gated job whose work is due now, ignoring its missed-run policy', async () => {
        // NextRunAt an hour back: with MissedRunPolicy=Skip an ungated job would only be advanced.
        base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - 60 * MINUTE))];
        gated.WorkDue = START;
        await engine.StartPolling(user);

        await vi.advanceTimersByTimeAsync(10_000);
        expect(executed).toEqual(['dispatcher']);
    });

    it('keeps ungated jobs on their cron', async () => {
        base._scheduledJobs = [job('plain', 'type-plain', new Date(START.getTime() + 30_000))];
        await engine.StartPolling(user);
        expect(engine.ActivePollingInterval).toBe(30_000);

        await vi.advanceTimersByTimeAsync(30_000);
        expect(executed).toEqual(['plain']);
        // re-armed for the next minute, not half of it
        expect(engine.ActivePollingInterval).toBe(60_000);
    });

    it('prepares each gated driver once per pass', async () => {
        base._scheduledJobs = [
            job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE)),
            job('dispatcher-2', 'type-gated', new Date(START.getTime() - MINUTE)),
        ];
        gated.WorkDue = null;
        await engine.StartPolling(user);
        expect(gated.Prepared).toBe(1);
    });

    it('re-arms the timer when a job change brings a due time forward', async () => {
        base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE))];
        gated.WorkDue = null;
        await engine.StartPolling(user);
        expect(engine.ActivePollingInterval).toBe(60 * MINUTE);

        // a job saved on this server while the timer sleeps for an hour
        base._scheduledJobs = [...base._scheduledJobs, job('plain', 'type-plain', new Date(START.getTime() + 2 * MINUTE))];
        await internals.onBaseJobsChanged();

        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        expect(executed).toEqual(['plain']);
    });

    it('re-arms at the end of a tick for a due time the tick brought forward', async () => {
        // due in 10 minutes, then every minute: the timer armed at the top of the tick uses the 10-minute gap
        base._scheduledJobs = [job('plain', 'type-plain', new Date(START.getTime() + 10 * MINUTE))];
        await engine.StartPolling(user);

        await vi.advanceTimersByTimeAsync(10 * MINUTE);
        expect(executed).toEqual(['plain']);

        await vi.advanceTimersByTimeAsync(MINUTE);
        expect(executed).toEqual(['plain', 'plain']);
    });

    describe('reconcile of job rows written without a cache event (#4822)', () => {
        /** Make the next Config(true) load these rows, as a reload from the database would. */
        function databaseNowHolds(rows: JobRow[]): void {
            jobTable.count = rows.length;
            jobTable.newest = new Date().toISOString();
            vi.spyOn(engine, 'Config').mockImplementation(async (forceRefresh?: boolean) => {
                if (forceRefresh) {
                    base._scheduledJobs = rows;
                }
                return true;
            });
        }

        beforeEach(() => {
            engine.JobReconcileIntervalMs = 5 * MINUTE;
        });

        it('does not run a job disabled elsewhere before its due time', async () => {
            base._scheduledJobs = [job('plain', 'type-plain', new Date(START.getTime() + 30 * MINUTE))];
            await engine.StartPolling(user);

            await vi.advanceTimersByTimeAsync(5 * MINUTE);
            databaseNowHolds([]); // the only job set to Disabled; the active list is now empty

            await vi.advanceTimersByTimeAsync(26 * MINUTE);
            expect(executed).toEqual([]);
        });

        it('loads a job added elsewhere before the first tick at that tick', async () => {
            base._scheduledJobs = [job('dispatcher', 'type-gated', new Date(START.getTime() - MINUTE))];
            gated.WorkDue = null;
            await engine.StartPolling(user);
            expect(engine.ActivePollingInterval).toBe(60 * MINUTE);

            await vi.advanceTimersByTimeAsync(5 * MINUTE);
            const added = job('plain', 'type-plain', new Date(START.getTime() + 10 * MINUTE));
            added.MissedRunPolicy = 'RunOnce';
            databaseNowHolds([...base._scheduledJobs, added]);

            await vi.advanceTimersByTimeAsync(55 * MINUTE);
            expect(engine.ScheduledJobs.map(j => j.ID)).toEqual(['dispatcher', 'plain']);
            expect(executed).toContain('plain');
        });
    });
});
