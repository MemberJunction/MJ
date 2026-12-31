import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { SchedulingEngine } from '../ScheduledJobEngine';

const caller = Object.assign(new UserInfo(), { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', IsActive: true });
const owner = Object.assign(new UserInfo(), { ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', IsActive: true });
const job = {
    Status: 'Active',
    ID: 'job',
    Name: 'Scheduled task',
    JobTypeID: 'job-type-1',
    OwnerUserID: owner.ID as string | null,
    ConcurrencyMode: 'Concurrent',
};
const jobType = { ID: 'job-type-1', DriverClass: 'TestDriver' };
const jobsChanged$ = new Subject<void>();
const provider = {
    GetEntityObject: async () => ({ ID: 'run', Save: vi.fn().mockResolvedValue(true), StartedAt: new Date() }),
};

const { getSystemUser } = vi.hoisted(() => ({ getSystemUser: vi.fn() }));
vi.mock('@memberjunction/core', () => ({
    UserInfo: class {},
    WellKnownUserSource: { Instance: { IsSystemUser: (u: UserInfo) => u === owner, GetSystemUser: getSystemUser } },
    Metadata: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    LogStatusEx: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@memberjunction/scheduling-engine-base', () => ({
    SchedulingEngineBase: {
        get Instance() {
            return {
                ScheduledJobs: [job],
                ScheduledJobTypes: [jobType],
                ProviderToUse: provider,
                Config: vi.fn(),
                JobsChanged$: jobsChanged$,
                MaxPollingIntervalMs: 60_000,
                ActivePollingInterval: 60_000,
            };
        },
    },
}));
vi.mock('../NotificationManager', () => ({}));

describe('scheduled job execution identity', () => {
    const engine = SchedulingEngine.Instance;
    const findUser = vi.fn<() => Promise<UserInfo | undefined>>();
    const execute = vi.fn(async (context: ScheduledJobExecutionContext) => {
        expect(context.ContextUser).toBe(owner);
        expect(context.Provider).toBe(provider);
        return { Success: true };
    });
    const release = vi.fn();
    let createInstanceSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.clearAllMocks();
        job.OwnerUserID = owner.ID;
        findUser.mockResolvedValue(owner);
        vi.stubGlobal('___SINGLETON__UserCache', { FindUser: findUser, GetSystemUser: () => owner });
        createInstanceSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue({ Execute: execute } as never);
        Object.assign(engine, {
            tryAcquireLock: async () => ({ acquired: true, token: 'token' }),
            releaseLockIfTokenMatches: release,
            updateJobStatistics: vi.fn(),
            UpdatePollingInterval: vi.fn(),
            sendNotificationsIfNeeded: vi.fn(),
        });
    });

    afterEach(() => {
        createInstanceSpy.mockRestore();
        vi.unstubAllGlobals();
    });

    it.each([true, false])('backfills an ownerless shipped job before polling (saved=%s)', async saved => {
        job.OwnerUserID = null;
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(saved) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity as never);
        Object.assign(engine, {
            Config: async (refresh: boolean) => { if (refresh && saved) job.OwnerUserID = entity.OwnerUserID; },
            ensureJobChangeSubscription: vi.fn(),
            initializeNextRunTimes: async () => { throw new Error('stop before timer'); },
            logError: vi.fn(),
        });
        await expect(engine.StartPolling(owner)).rejects.toThrow('stop before timer');
        expect(get).toHaveBeenCalledWith('MJ: Scheduled Jobs', owner);
        expect(entity.OwnerUserID).toBe(owner.ID);
        expect(entity.Save).toHaveBeenCalled();
        get.mockRestore();
        const run = await engine.ExecuteScheduledJob(job.ID, caller);
        expect(run.Status).toBe(saved ? 'Completed' : 'Failed');
        expect(execute).toHaveBeenCalledTimes(saved ? 1 : 0);
    });

    it('backfills ownerless jobs (active and inactive) by resolving the System user even with custom systemUserEmail, and logs when System user is missing', async () => {
        job.OwnerUserID = null;
        job.Status = 'Paused';
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity as never);
        const logError = vi.fn();
        getSystemUser.mockResolvedValueOnce(owner);
        Object.assign(engine, {
            Config: async (refresh: boolean) => { if (refresh) job.OwnerUserID = entity.OwnerUserID; },
            ensureJobChangeSubscription: vi.fn(),
            initializeNextRunTimes: async () => { throw new Error('stop before timer'); },
            logError,
        });
        await expect(engine.StartPolling(caller)).rejects.toThrow('stop before timer');
        expect(getSystemUser).toHaveBeenCalledWith(provider);
        expect(get).toHaveBeenCalledWith('MJ: Scheduled Jobs', owner);
        expect(entity.OwnerUserID).toBe(owner.ID);

        // When System user cannot be resolved, log an error loudly instead of failing silently
        job.OwnerUserID = null;
        getSystemUser.mockResolvedValueOnce(null as unknown as UserInfo);
        await expect(engine.StartPolling(caller)).rejects.toThrow('stop before timer');
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('Scheduled jobs backfill skipped'));
        job.Status = 'Active';
        get.mockRestore();
    });

    it('retries polling when JobsChanged$ arrives during a failing StartPolling instead of leaving polling off', async () => {
        job.OwnerUserID = owner.ID;
        const prevEnsure = (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription;
        delete (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription;
        let attempt = 0;
        let releaseRetryDone!: () => void;
        const retryDone = new Promise<void>(resolve => { releaseRetryDone = resolve; });
        Object.assign(engine, {
            Config: vi.fn().mockResolvedValue(true),
            initializeNextRunTimes: vi.fn(async () => {
                attempt++;
                if (attempt === 1) {
                    jobsChanged$.next();
                    throw new Error('transient startup error');
                }
            }),
            cleanupStaleLocks: vi.fn().mockResolvedValue(undefined),
            probeLockSprocPermissions: vi.fn(async () => {
                if (attempt >= 2) releaseRetryDone();
            }),
            warnAboutHighFrequencyJobs: vi.fn(),
            logError: vi.fn(),
        });
        try {
            await expect(engine.StartPolling(owner)).rejects.toThrow('transient startup error');
            await retryDone;
            // Allow microtask to finish enabling polling
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(attempt).toBe(2);
            expect(engine.IsPolling).toBe(true);
        } finally {
            await engine.StopPolling({ waitForInflight: true });
            if (prevEnsure !== undefined) {
                (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription = prevEnsure;
            }
        }
    });

    it('binds the owner for drivers that perform no identity lookup of their own', async () => {
        const run = await engine.ExecuteScheduledJob(job.ID, caller);
        expect(run.Status).toBe('Completed');
        expect(execute).toHaveBeenCalledOnce();
        expect(findUser).toHaveBeenCalledWith({ ID: owner.ID });
    });

    it.each([null, '', ' ', 'malformed'])('refuses owner %s before invoking the driver', async id => {
        job.OwnerUserID = id;
        const run = await engine.ExecuteScheduledJob(job.ID, caller);
        expect(run.Status).toBe('Failed');
        expect(findUser).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledWith(job.ID, 'token');
    });

    it.each([undefined, caller, Object.assign(new UserInfo(), { ID: owner.ID, IsActive: false })])(
        'refuses an absent, mismatched or inactive owner (%o)', async resolved => {
            findUser.mockResolvedValue(resolved);
            const run = await engine.ExecuteScheduledJob(job.ID, caller);
            expect(run.Status).toBe('Failed');
            expect(execute).not.toHaveBeenCalled();
            expect(release).toHaveBeenCalledOnce();
        });

    it('does not recurse when JobsChanged$ fires during owner backfill inside StartPolling', async () => {
        job.OwnerUserID = null;
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity as never);
        const startSpy = vi.spyOn(engine, 'StartPolling');
        const configCalls: boolean[] = [];
        const prevEnsure = (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription;
        // Restore real ensureJobChangeSubscription on prototype so JobsChanged$ subscription actually fires
        delete (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription;
        Object.assign(engine, {
            Config: async (refresh: boolean) => {
                configCalls.push(refresh);
                if (refresh) {
                    job.OwnerUserID = entity.OwnerUserID;
                    // Simulate SchedulingEngineBase emitting JobsChanged$ when Config(true) finishes during backfill
                    jobsChanged$.next();
                }
            },
            initializeNextRunTimes: vi.fn().mockResolvedValue(undefined),
            cleanupStaleLocks: vi.fn().mockResolvedValue(undefined),
            probeLockSprocPermissions: vi.fn().mockResolvedValue(undefined),
            warnAboutHighFrequencyJobs: vi.fn(),
            logError: vi.fn(),
        });
        try {
            await engine.StartPolling(owner);
            expect(engine.IsPolling).toBe(true);
            expect(configCalls).toEqual([false, true]);
            expect(startSpy).toHaveBeenCalledTimes(1);
        } finally {
            await engine.StopPolling({ waitForInflight: true });
            startSpy.mockRestore();
            get.mockRestore();
            if (prevEnsure !== undefined) {
                (engine as unknown as Record<string, unknown>).ensureJobChangeSubscription = prevEnsure;
            }
        }
    });

    it('cancels an in-flight StartPolling when StopPolling is called mid-startup', async () => {
        job.OwnerUserID = owner.ID;
        let releaseConfig!: () => void;
        const configStarted = new Promise<void>(resolve => {
            Object.assign(engine, {
                Config: () => new Promise<boolean>(done => {
                    resolve();
                    releaseConfig = () => done(true);
                }),
                initializeNextRunTimes: vi.fn().mockResolvedValue(undefined),
                cleanupStaleLocks: vi.fn().mockResolvedValue(undefined),
                probeLockSprocPermissions: vi.fn().mockResolvedValue(undefined),
                warnAboutHighFrequencyJobs: vi.fn(),
                logError: vi.fn(),
            });
        });
        const startup = engine.StartPolling(owner);
        await configStarted;
        await engine.StopPolling({ waitForInflight: true });
        releaseConfig();
        await startup;
        expect(engine.IsPolling).toBe(false);
    });
});
