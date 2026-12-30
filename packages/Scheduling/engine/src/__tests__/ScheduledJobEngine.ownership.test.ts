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
const provider = {
    GetEntityObject: async () => ({ ID: 'run', Save: vi.fn().mockResolvedValue(true), StartedAt: new Date() }),
};

vi.mock('@memberjunction/core', () => ({
    UserInfo: class {},
    WellKnownUserSource: { Instance: { IsSystemUser: (u: UserInfo) => u === owner } },
    Metadata: class {},
    LogError: vi.fn(),
    LogStatus: vi.fn(),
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
});
