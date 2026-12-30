import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJScheduledJobEntityServer } from '../custom/MJScheduledJobEntityServer.server.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const USER_A = '22222222-2222-4222-8222-222222222222';
const USER_B = '33333333-3333-4333-8333-333333333333';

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
    afterEach(() => {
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

interface FieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

function makeScheduledJob(options: {
    isSaved: boolean;
    caller: UserInfo;
    ownerUserID: string | null;
    cronExpression: string;
    timezone?: string;
    nextRunAt: Date | null;
    fields: Record<string, FieldState>;
}): MJScheduledJobEntityServer {
    const job = Object.create(MJScheduledJobEntityServer.prototype) as MJScheduledJobEntityServer;
    Object.defineProperty(job, 'IsSaved', { value: options.isSaved, configurable: true });
    Object.defineProperty(job, 'ContextCurrentUser', { value: options.caller, configurable: true });
    Object.defineProperty(job, 'OwnerUserID', { value: options.ownerUserID, writable: true, configurable: true });
    Object.defineProperty(job, 'CronExpression', { value: options.cronExpression, writable: true, configurable: true });
    Object.defineProperty(job, 'Timezone', { value: options.timezone ?? 'UTC', writable: true, configurable: true });
    Object.defineProperty(job, 'NextRunAt', { value: options.nextRunAt, writable: true, configurable: true });
    Object.defineProperty(job, 'GetFieldByName', {
        value: (name: string) => options.fields[name],
        configurable: true,
    });
    return job;
}

describe('MJScheduledJobEntityServer NextRunAt handling', () => {
    const owner = makeUser(OWNER_ID, true);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('preserves caller-supplied NextRunAt when creating a new scheduled job', async () => {
        const callerNextRunAt = new Date('2025-01-01T00:00:00.000Z');
        const job = makeScheduledJob({
            isSaved: false,
            caller: owner,
            ownerUserID: owner.ID,
            cronExpression: '0 0 1 1 *',
            nextRunAt: callerNextRunAt,
            fields: {
                CronExpression: { Dirty: true },
                NextRunAt: { Dirty: true },
            },
        });
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);

        expect(await job.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(job.NextRunAt).toBe(callerNextRunAt);
    });

    it('recomputes NextRunAt when updating CronExpression on an existing job without setting NextRunAt', async () => {
        const staleNextRunAt = new Date('2020-01-01T00:00:00.000Z');
        const job = makeScheduledJob({
            isSaved: true,
            caller: owner,
            ownerUserID: owner.ID,
            cronExpression: '*/5 * * * *',
            nextRunAt: staleNextRunAt,
            fields: {
                OwnerUserID: { OldValue: owner.ID },
                CronExpression: { Dirty: true },
                NextRunAt: { Dirty: false },
            },
        });
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);

        const before = Date.now();
        expect(await job.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(job.NextRunAt).toBeInstanceOf(Date);
        expect(job.NextRunAt!.getTime()).toBeGreaterThanOrEqual(before);
        expect(job.NextRunAt).not.toBe(staleNextRunAt);
    });

    it('preserves caller-supplied NextRunAt when updating CronExpression and explicitly setting NextRunAt', async () => {
        const explicitNextRunAt = new Date('2025-06-15T12:00:00.000Z');
        const job = makeScheduledJob({
            isSaved: true,
            caller: owner,
            ownerUserID: owner.ID,
            cronExpression: '*/5 * * * *',
            nextRunAt: explicitNextRunAt,
            fields: {
                OwnerUserID: { OldValue: owner.ID },
                CronExpression: { Dirty: true },
                NextRunAt: { Dirty: true },
            },
        });
        const superSave = vi.spyOn(Object.getPrototypeOf(MJScheduledJobEntityServer.prototype), 'Save').mockResolvedValue(true);

        expect(await job.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(job.NextRunAt).toBe(explicitNextRunAt);
    });
});
