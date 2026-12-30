import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJScheduledJobEntityServer } from '../custom/MJScheduledJobEntityServer.server';

const OWNER_ID = '11111111-1111-1111-1111-111111111111';
const USER_A = '22222222-2222-2222-2222-222222222222';
const USER_B = '33333333-3333-3333-3333-333333333333';

function makeUser(id: string, isOwner = false, isActive = true): UserInfo {
    return { ID: id, Type: isOwner ? 'Owner' : 'User', IsActive: isActive } as unknown as UserInfo;
}

function makeJob(caller: UserInfo, saved: boolean, storedOwner: string | null, proposedOwner: string | null, targetActive = true) {
    const job = Object.create(MJScheduledJobEntityServer.prototype) as MJScheduledJobEntityServer;
    Object.defineProperty(job, 'ContextCurrentUser', { value: caller, configurable: true });
    Object.defineProperty(job, 'IsSaved', { value: saved, configurable: true });
    Object.defineProperty(job, 'OwnerUserID', { value: proposedOwner, writable: true, configurable: true });
    Object.defineProperty(job, 'Status', { value: 'Disabled', writable: true, configurable: true });
    Object.defineProperty(job, 'CronExpression', { value: '0 * * * *', writable: true, configurable: true });
    Object.defineProperty(job, 'Timezone', { value: 'UTC', writable: true, configurable: true });
    Object.defineProperty(job, 'GetFieldByName', {
        value: (name: string) => name === 'OwnerUserID' ? { OldValue: storedOwner, Dirty: storedOwner !== proposedOwner } : { Dirty: false },
        configurable: true,
    });
    Object.defineProperty(job, 'RegisterResultHistoryEntry', { value: vi.fn(), configurable: true });
    Object.defineProperty(job, 'ProviderToUse', {
        value: {
            GetEntityObject: vi.fn().mockResolvedValue({
                ID: proposedOwner,
                IsActive: targetActive,
                Load: vi.fn().mockResolvedValue(true),
            }),
        } as unknown as IMetadataProvider,
        configurable: true,
    });
    return job;
}

describe('MJScheduledJobEntityServer ownership guards', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('defaults OwnerUserID to caller on create when omitted', async () => {
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);
        const job = makeJob(makeUser(USER_A), false, null, null);
        expect(await job.Save()).toBe(true);
        expect(job.OwnerUserID).toBe(USER_A);
        expect(superSave).toHaveBeenCalledOnce();
    });

    it('refuses non-owner creating a job owned by another user', async () => {
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);
        const job = makeJob(makeUser(USER_A), false, null, USER_B);
        expect(await job.Save()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
    });

    it('refuses non-owner editing or deleting another user job', async () => {
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);
        const superDel = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Delete').mockResolvedValue(true);
        const job = makeJob(makeUser(USER_A), true, USER_B, USER_B);
        expect(await job.Save()).toBe(false);
        expect(await job.Delete()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
        expect(superDel).not.toHaveBeenCalled();
    });

    it('allows Owner to reassign to an active user, and refuses inactive target', async () => {
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);
        const okJob = makeJob(makeUser(OWNER_ID, true), true, USER_A, USER_B, true);
        expect(await okJob.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledOnce();

        const badJob = makeJob(makeUser(OWNER_ID, true), true, USER_A, USER_B, false);
        expect(await badJob.Save()).toBe(false);
        expect(superSave).toHaveBeenCalledOnce();
    });
});
