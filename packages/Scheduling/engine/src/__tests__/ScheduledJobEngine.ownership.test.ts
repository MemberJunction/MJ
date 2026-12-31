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

const { systemUserLookup } = vi.hoisted(() => ({ systemUserLookup: { current: undefined as undefined | (() => unknown) } }));
vi.mock('@memberjunction/core', () => ({
    UserInfo: class {},
    GetSystemUserLookup: () => systemUserLookup.current ?? (() => owner),
    Metadata: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    LogStatusEx: vi.fn(),
}));
vi.mock('@memberjunction/actions', () => ({ RunAsActionRoot: <T>(work: () => T): T => work() }));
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

    it('backfills ownerless jobs as the System user when polling starts as another user, and logs when none is found', async () => {
        job.OwnerUserID = null;
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity as never);
        const logError = vi.fn();
        Object.assign(engine, {
            Config: async (refresh: boolean) => { if (refresh) job.OwnerUserID = entity.OwnerUserID; },
            ensureJobChangeSubscription: vi.fn(),
            initializeNextRunTimes: async () => { throw new Error('stop before timer'); },
            logError,
        });
        try {
            await expect(engine.StartPolling(caller)).rejects.toThrow('stop before timer');
            expect(get).toHaveBeenCalledWith('MJ: Scheduled Jobs', owner);
            expect(entity.OwnerUserID).toBe(owner.ID);

            job.OwnerUserID = null;
            systemUserLookup.current = () => null;
            await expect(engine.StartPolling(caller)).rejects.toThrow('stop before timer');
            expect(logError).toHaveBeenCalledWith(expect.stringContaining('Scheduled jobs backfill skipped'));
        } finally {
            systemUserLookup.current = undefined;
            get.mockRestore();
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
