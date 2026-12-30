import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { SchedulingEngine } from '../ScheduledJobEngine.js';
import { SetSystemUserLookup, GetSystemUserLookup } from '@memberjunction/core';
import { afterEach, describe, expect, it } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { BaseScheduledJob } from '../BaseScheduledJob.js';

describe('Scheduled job owner resolution', () => {
    const cacheHolder = globalThis as { ___SINGLETON__UserCache?: { Users: UserInfo[] } };
    const originalCache = cacheHolder.___SINGLETON__UserCache;

    afterEach(() => {
        cacheHolder.___SINGLETON__UserCache = originalCache;
    });

    const systemUser = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', IsActive: true });
    const activeOwner = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
    const inactiveOwner = new UserInfo(null, { ID: '33333333-3333-4333-8333-333333333333', IsActive: false });

    it('refuses ownerless jobs', async () => {
        await expect(
            BaseScheduledJob.ResolveScheduleOwnerUser({ ID: 'j1', Name: 'NoOwner', OwnerUserID: null }, systemUser)
        ).rejects.toThrow(/valid owner is required/);
    });

    it('resolves an active non-system owner from the 5.x UserCache.Users array', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, activeOwner, inactiveOwner] };
        const resolved = await BaseScheduledJob.ResolveScheduleOwnerUser(
            { ID: 'j2', Name: 'UserJob', OwnerUserID: activeOwner.ID.toUpperCase() },
            systemUser
        );
        expect(resolved).toBe(activeOwner);
    });

    it('refuses inactive owners resolved from UserCache.Users', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, activeOwner, inactiveOwner] };
        await expect(
            BaseScheduledJob.ResolveScheduleOwnerUser(
                { ID: 'j3', Name: 'InactiveJob', OwnerUserID: inactiveOwner.ID },
                systemUser
            )
        ).rejects.toThrow(/inactive/);
    });

    it('resolves an active non-system owner through the real UserCache singleton', async () => {
        cacheHolder.___SINGLETON__UserCache = originalCache;
        const realCache = UserCache.Instance as unknown as { _users: UserInfo[] };
        const prevUsers = realCache._users;
        realCache._users = [systemUser, activeOwner, inactiveOwner];
        try {
            const resolved = await BaseScheduledJob.ResolveScheduleOwnerUser(
                { ID: 'j-real-cache', Name: 'RealCacheJob', OwnerUserID: activeOwner.ID },
                systemUser
            );
            expect(resolved).toBe(activeOwner);
        } finally {
            realCache._users = prevUsers;
        }
    });

    it('refuses missing owners not present in UserCache.Users', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser] };
        await expect(
            BaseScheduledJob.ResolveScheduleOwnerUser(
                { ID: 'j4', Name: 'MissingOwnerJob', OwnerUserID: '44444444-4444-4444-8444-444444444444' },
                systemUser
            )
        ).rejects.toThrow(/not found in UserCache/);
    });
});

describe('SchedulingEngine.StartPolling re-entrancy guard', () => {
    it('does not recurse when JobsChanged$ emits during backfillJobOwners inside StartPolling', async () => {
        const engine = SchedulingEngine.Instance;
        await engine.StopPolling({ waitForInflight: true });
        const prevLookup = GetSystemUserLookup();
        const sysUser = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', IsActive: true });
        SetSystemUserLookup(() => sysUser);

        const jobsChanged$ = new Subject<void>();
        const job = { ID: 'job-1', Name: 'Shipped Job', Status: 'Active', OwnerUserID: null as string | null, NextRunAt: new Date(Date.now() + 60_000) };
        let saveCount = 0;

        const fakeProvider = {
            GetEntityObject: vi.fn().mockImplementation(async () => ({
                ID: job.ID,
                OwnerUserID: null as string | null,
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockImplementation(async () => {
                    saveCount += 1;
                    // Emit JobsChanged$ synchronously during backfill Save — previously caused infinite recursion
                    jobsChanged$.next();
                    return true;
                }),
            })),
        };
        const fakeBase = {
            ProviderToUse: fakeProvider,
            JobsChanged$: jobsChanged$.asObservable(),
            ScheduledJobs: [job],
            ScheduledJobTypes: [],
            Config: vi.fn().mockResolvedValue(undefined),
            UpdatePollingInterval: vi.fn(),
        };

        const baseSpy = vi.spyOn(engine as unknown as { Base: typeof fakeBase }, 'Base', 'get').mockReturnValue(fakeBase);
        const configSpy = vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        const initSpy = vi.spyOn(engine as unknown as { initializeNextRunTimes: () => Promise<void> }, 'initializeNextRunTimes').mockResolvedValue(undefined);
        const cleanupSpy = vi.spyOn(engine as unknown as { cleanupStaleLocks: () => Promise<void> }, 'cleanupStaleLocks').mockResolvedValue(undefined);
        const probeSpy = vi.spyOn(engine as unknown as { probeLockSprocPermissions: () => Promise<void> }, 'probeLockSprocPermissions').mockResolvedValue(undefined);
        const dispatchSpy = vi.spyOn(engine, 'DispatchScheduledJobs').mockResolvedValue({ swept: 0, dispatched: 0, lockedOut: 0, skippedAtCapacity: 0 });
        const startSpy = vi.spyOn(engine, 'StartPolling');

        try {
            await engine.StartPolling(sysUser);
            expect(saveCount).toBe(1);
            expect(startSpy).toHaveBeenCalledTimes(1);
            expect(job.OwnerUserID).toBe(sysUser.ID);
            expect(engine.IsPolling).toBe(true);
        } finally {
            await engine.StopPolling({ waitForInflight: true });
            SetSystemUserLookup(prevLookup ?? undefined);
            baseSpy.mockRestore();
            configSpy.mockRestore();
            initSpy.mockRestore();
            cleanupSpy.mockRestore();
            probeSpy.mockRestore();
            dispatchSpy.mockRestore();
            startSpy.mockRestore();
        }
    });
});
