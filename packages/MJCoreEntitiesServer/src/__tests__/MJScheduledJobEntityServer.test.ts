import { afterEach, describe, expect, it, vi } from 'vitest';
import { type UserInfo } from '@memberjunction/core';
import { MJScheduledJobEntityServer } from '../custom/MJScheduledJobEntityServer.server.js';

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
    const owner: UserInfo = {
        ID: '11111111-1111-4111-8111-111111111111',
        Type: 'Owner',
        IsActive: true,
        UserRoles: [],
    } as unknown as UserInfo;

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
