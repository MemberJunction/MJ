import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { SchedulingEngine } from '../ScheduledJobEngine';

const caller = Object.assign(new UserInfo(), { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', IsActive: true });
const owner = Object.assign(new UserInfo(), { ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', IsActive: true });
const job = { Status: 'Active', ID: 'job', JobTypeID: 'type-1', Name: 'Scheduled task', OwnerUserID: owner.ID as string | null, ConcurrencyMode: 'Concurrent' };
const jobsChanged$ = new Subject<void>();
const provider = {
    GetEntityObject: async () => ({ ID: 'run', Save: vi.fn().mockResolvedValue(true) }),
};

const { getSystemUser } = vi.hoisted(() => ({ getSystemUser: vi.fn() }));
vi.mock('@memberjunction/core', () => ({
    UserInfo: class {},
    WellKnownUserSource: { Instance: { IsSystemUser: (user: UserInfo) => user === owner, GetSystemUser: getSystemUser } },
    LogError: vi.fn(),
    LogStatusEx: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({}));
vi.mock('@memberjunction/scheduling-engine-base', () => ({
    SchedulingEngineBase: {
        get Instance() {
            return {
                ScheduledJobs: [job],
                ScheduledJobTypes: [{ ID: 'type-1', DriverClass: 'TestDriver' }],
                ProviderToUse: provider,
                Config: vi.fn(),
                JobsChanged$: jobsChanged$,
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
    beforeEach(() => {
        vi.clearAllMocks();
        job.OwnerUserID = owner.ID;
        findUser.mockResolvedValue(owner);
        vi.stubGlobal('___SINGLETON__UserCache', { FindUser: findUser });
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue({ Execute: execute } as never);
        Object.assign(engine, {
            MissingDriverReason: () => null,
            tryAcquireLock: async () => ({ acquired: true, token: 'token' }),
            createJobRun: async () => ({ ID: 'run', Status: 'Running', StartedAt: new Date(), Save: vi.fn().mockResolvedValue(true) }),
            updateJobStatistics: vi.fn(),
            releaseLockIfTokenMatches: release,
            recordRunOutcome: vi.fn(),
            UpdatePollingInterval: vi.fn(),
            rearmPollingTimer: vi.fn(),
            sendNotificationsIfNeeded: vi.fn(),
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it.each([true, false])('backfills an ownerless shipped job before polling (saved=%s)', async saved => {
        job.OwnerUserID = null;
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(saved) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity);
        Object.assign(engine, {
            Config: async (refresh: boolean) => { if (refresh && saved) job.OwnerUserID = entity.OwnerUserID; },
            ensureJobChangeSubscription: vi.fn(), ensureCrossProcessJobChangeSubscription: vi.fn(),
            initializeNextRunTimes: async () => { throw new Error('stop before timer'); }, logError: vi.fn(),
        });
        await expect(engine.StartPolling(owner)).rejects.toThrow('stop before timer');
        expect(get).toHaveBeenCalledWith('MJ: Scheduled Jobs', owner);
        expect(entity.OwnerUserID).toBe(owner.ID);
        expect(entity.Save).toHaveBeenCalledOnce();
        get.mockRestore();
        const run = await engine.ExecuteScheduledJob(job.ID, caller);
        expect(run.Status).toBe(saved ? 'Completed' : 'Failed');
        expect(execute).toHaveBeenCalledTimes(saved ? 1 : 0);
    });

    it('backfills ownerless jobs by resolving the System user even when StartPolling uses a custom systemUserEmail, and logs an error when System user is missing', async () => {
        job.OwnerUserID = null;
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity);
        const logError = vi.fn();
        getSystemUser.mockResolvedValueOnce(owner);
        Object.assign(engine, {
            Config: async (refresh: boolean) => { if (refresh) job.OwnerUserID = entity.OwnerUserID; },
            ensureJobChangeSubscription: vi.fn(), ensureCrossProcessJobChangeSubscription: vi.fn(),
            initializeNextRunTimes: async () => { throw new Error('stop before timer'); }, logError,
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
        get.mockRestore();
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

    it('does not recurse when JobsChanged$ fires during backfillJobOwners inside StartPolling', async () => {
        job.OwnerUserID = null;
        await engine.StopPolling({ waitForInflight: true });
        const entity = { ...job, Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        const get = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(entity);
        const configCalls: boolean[] = [];
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        // Restore real ensureJobChangeSubscription from prototype so JobsChanged$ triggers onBaseJobsChanged
        delete (engine as unknown as Record<string, unknown>)['ensureJobChangeSubscription'];
        const seedNextRunAt = vi.fn().mockResolvedValue(undefined);
        Object.assign(engine, {
            Config: async (refresh: boolean) => {
                configCalls.push(refresh);
                if (refresh) {
                    job.OwnerUserID = entity.OwnerUserID;
                    // Simulates SchedulingEngineBase emitting JobsChanged$ during Config(true)
                    jobsChanged$.next();
                }
            },
            initializeNextRunTimes: vi.fn().mockResolvedValue(undefined),
            seedNextRunAtForActivatedJobs: seedNextRunAt,
            cleanupStaleLocks: vi.fn().mockResolvedValue(undefined),
            probeLockSprocPermissions: vi.fn().mockResolvedValue(undefined),
            warnAboutHighFrequencyJobs: vi.fn(),
            logError: vi.fn(),
        });
        try {
            await engine.StartPolling(owner);
            expect(engine.IsPolling).toBe(true);
            expect(seedNextRunAt).toHaveBeenCalledOnce();
            expect(configCalls).toEqual([false, true]);
            expect(entity.Save).toHaveBeenCalledOnce();
            expect(logSpy.mock.calls.some(call => String(call[0]).includes('Job activated, starting polling'))).toBe(false);
        } finally {
            await engine.StopPolling({ waitForInflight: true });
            logSpy.mockRestore();
            get.mockRestore();
        }
    });

    it('cancels an in-flight StartPolling cleanly when StopPolling is called during startup', async () => {
        await engine.StopPolling({ waitForInflight: true });
        let releaseConfig!: () => void;
        const configGate = new Promise<void>(resolve => { releaseConfig = resolve; });
        Object.assign(engine, {
            Config: vi.fn(async () => { await configGate; }),
            initializeNextRunTimes: vi.fn().mockResolvedValue(undefined),
            cleanupStaleLocks: vi.fn().mockResolvedValue(undefined),
            probeLockSprocPermissions: vi.fn().mockResolvedValue(undefined),
            warnAboutHighFrequencyJobs: vi.fn(),
            logError: vi.fn(),
        });
        const startPromise = engine.StartPolling(owner);
        await engine.StopPolling({ waitForInflight: true });
        releaseConfig();
        await startPromise;
        expect(engine.IsPolling).toBe(false);
    });
});
