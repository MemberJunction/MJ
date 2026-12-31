import { EntitySaveOptions } from '@memberjunction/core';
/**
 * Unit tests for `MJScheduledJobEntityServer`: on Save of an existing job whose CronExpression or
 * Timezone changed, NextRunAt is recomputed from the new schedule. New jobs, jobs whose schedule
 * did not change, and a NextRunAt the caller set on this save are left alone.
 *
 * The generated base is mocked to a settable stub with per-field Dirty state, and the cron helper
 * is mocked to a deterministic stand-in ('BAD CRON' throws). Real cron math is covered by the
 * scheduling-engine package's own tests.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

const mockGlobalMetadataProvider = { current: undefined as unknown };

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: {
            get Provider() {
                return mockGlobalMetadataProvider.current;
            },
        },
    };
});

const callerID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const otherID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const NEXT_TICK = new Date('2030-01-01T09:00:00Z');
const getNextRunTime = vi.fn((cron: string, _tz: string, _from?: Date): Date => {
    if (cron === 'BAD CRON') throw new Error('Invalid cron expression');
    return NEXT_TICK;
});

const publishScheduledJobChange = vi.fn().mockResolvedValue(true);

vi.mock('@memberjunction/scheduling-engine', () => ({
    CronExpressionHelper: {
        GetNextRunTime: (cron: string, tz: string, from?: Date) => getNextRunTime(cron, tz, from),
    },
    PublishScheduledJobChange: (...args: unknown[]) => publishScheduledJobChange(...args),
}));

vi.mock('@memberjunction/core-entities', () => {
    class MockMJScheduledJobEntity {
        public ID = '11111111-1111-1111-1111-111111111111';
        public CronExpression = '0 0 4 * * *';
        public Timezone = 'UTC';
        public NextRunAt: Date | null = null;
        public IsSaved = true;
        public OwnerUserID: string | null = callerID;
        public StoredOwner: string | null = callerID;
        public ContextCurrentUser = { ID: callerID, IsActive: true, IsOwner: false };
        public RegisterResultHistoryEntry = vi.fn();
        public SuperSaveCalled = false;
        public SuperDeleteCalled = false;
        public SuperSaveResult = true;
        public SuperDeleteResult = true;
        public ProviderToUse: unknown = undefined;
        public TransactionGroup: { TransactionNotifications$: Subject<{ success: boolean }> } | null = null;
        public OnSuperSave?: () => void;
        private dirty = new Set<string>();
        public MarkDirty(...names: string[]): void {
            names.forEach(n => this.dirty.add(n));
        }
        public GetFieldByName(name: string): { Dirty: boolean; OldValue?: string | null } {
            return { Dirty: this.dirty.has(name), OldValue: name === 'OwnerUserID' ? this.StoredOwner : undefined };
        }
        public async Save(): Promise<boolean> {
            this.SuperSaveCalled = true;
            this.OnSuperSave?.();
            return this.SuperSaveResult;
        }
        public async Delete(): Promise<boolean> {
            this.SuperDeleteCalled = true;
            if (this.SuperDeleteResult) {
                // Mirror BaseEntity.Delete calling NewRecord() after deletion, wiping the ID
                this.ID = '00000000-0000-0000-0000-000000000000';
            }
            return this.SuperDeleteResult;
        }
    }
    return { MJScheduledJobEntity: MockMJScheduledJobEntity };
});

import { MJScheduledJobEntityServer } from '../custom/MJScheduledJobEntityServer.server';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

interface MockHooks {
    ID: string;
    IsSaved: boolean;
    StoredOwner: string | null;
    SuperSaveCalled: boolean;
    SuperDeleteCalled: boolean;
    SuperSaveResult: boolean;
    SuperDeleteResult: boolean;
    ProviderToUse: unknown;
    TransactionGroup: { TransactionNotifications$: Subject<{ success: boolean }> } | null;
    OnSuperSave?: () => void;
    MarkDirty(...names: string[]): void;
}

const OLD_NEXT_RUN = new Date('2029-12-31T04:00:00Z');

function makeSharedStorage() {
    return {
        SharedAcrossProcesses: true,
        IsPubSubEnabled: true,
        PublishMessageAndWait: vi.fn().mockResolvedValue(1),
    };
}

function makeInMemoryStorage() {
    return {
        SharedAcrossProcesses: false,
        IsPubSubEnabled: false,
    };
}

function makeJob(): MJScheduledJobEntityServer & MockHooks {
    const job = Reflect.construct(MJScheduledJobEntityServer, []) as MJScheduledJobEntityServer & MockHooks;
    job.NextRunAt = OLD_NEXT_RUN;
    return job;
}

describe('scheduled job ownership', () => {
    it.each([true, false])('defaults creation to the caller (Owner=%s)', async isOwner => {
        const job = makeJob();
        job.IsSaved = false;
        job.OwnerUserID = null;
        Object.assign(job.ContextCurrentUser, { IsOwner: isOwner });
        expect(await job.Save()).toBe(true);
        expect(job.OwnerUserID).toBe(callerID);
    });

    it.each([
        { saved: false, old: null, proposed: otherID },
        { saved: true, old: callerID, proposed: otherID },
        { saved: true, old: otherID, proposed: callerID },
        { saved: true, old: callerID, proposed: null },
        { saved: true, old: null, proposed: callerID },
    ])('rejects unauthorized assignment before save for %o', async ({ saved, old, proposed }) => {
        const job = makeJob();
        job.IsSaved = saved;
        job.StoredOwner = old;
        job.OwnerUserID = proposed;
        expect(await job.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
        expect(job.SuperSaveCalled).toBe(false);
        expect(job.RegisterResultHistoryEntry).toHaveBeenCalledWith(expect.objectContaining({ Success: false }));
    });

    it('does not assign an owner when an existing ownerless schedule is updated', async () => {
        const job = makeJob();
        job.StoredOwner = null;
        job.OwnerUserID = null;
        expect(await job.Save()).toBe(false);
        expect(job.OwnerUserID).toBeNull();
    });

    it.each(['Developer', 'Integration'])('blocks %s edits and deletion of system jobs', async Type => {
        const job = makeJob();
        Object.assign(job.ContextCurrentUser, { Type });
        job.StoredOwner = job.OwnerUserID = otherID;
        Object.assign(job, { JobTypeID: callerID, Configuration: '{}' });
        job.MarkDirty('JobTypeID', 'Configuration');
        expect(await job.Save()).toBe(false);
        job.OwnerUserID = callerID;
        expect(await job.Delete()).toBe(false);
        expect(job.SuperSaveCalled || job.SuperDeleteCalled).toBe(false);
    });

    it('requires a caller before assigning ownership or computing the next run', async () => {
        const job = makeJob();
        Object.assign(job, { ContextCurrentUser: null });
        job.MarkDirty('Timezone');
        expect(await job.Save()).toBe(false);
        expect(job.NextRunAt).toBe(OLD_NEXT_RUN);
        expect(job.SuperSaveCalled).toBe(false);
    });

    it('permits an unchanged owner regardless of UUID case', async () => {
        const job = makeJob();
        job.StoredOwner = callerID;
        job.OwnerUserID = callerID.toUpperCase();
        expect(await job.Save()).toBe(true);
    });

    it('assigns the Owner who activates an ownerless shipped job', async () => {
        const job = makeJob();
        Object.assign(job.ContextCurrentUser, { IsOwner: true });
        Object.assign(job, { Status: 'Active' });
        job.StoredOwner = null;
        job.OwnerUserID = null;
        expect(await job.Save()).toBe(true);
        expect(job.OwnerUserID).toBe(callerID);
    });

    it('permits an Owner to explicitly clear ownership on a non-Active job', async () => {
        const job = makeJob();
        Object.assign(job.ContextCurrentUser, { IsOwner: true });
        job.OwnerUserID = null;
        expect(await job.Save()).toBe(true);
        expect(job.OwnerUserID).toBeNull();
    });

    it('refuses an Owner clearing ownership on an already-owned Active job, while auto-assigning ownerless Active jobs', async () => {
        const ownedActive = makeJob();
        Object.assign(ownedActive.ContextCurrentUser, { IsOwner: true });
        Object.assign(ownedActive, { Status: 'Active' });
        ownedActive.StoredOwner = otherID;
        ownedActive.OwnerUserID = null;
        expect(await ownedActive.Save()).toBe(false);
        expect(ownedActive.SuperSaveCalled).toBe(false);

        const ownerlessActive = makeJob();
        Object.assign(ownerlessActive.ContextCurrentUser, { IsOwner: true });
        Object.assign(ownerlessActive, { Status: 'Active' });
        ownerlessActive.StoredOwner = null;
        ownerlessActive.OwnerUserID = null;
        expect(await ownerlessActive.Save()).toBe(true);
        expect(ownerlessActive.OwnerUserID).toBe(callerID);
    });

    it.each([
        { saved: true, loaded: true, active: true, permitted: true },
        { saved: false, loaded: true, active: true, permitted: true },
        { saved: true, loaded: false, active: true, permitted: false },
        { saved: false, loaded: true, active: false, permitted: false },
    ])('validates delegated ownership for %o', async ({ saved, loaded, active, permitted }) => {
        const job = makeJob();
        job.IsSaved = saved;
        Object.assign(job.ContextCurrentUser, { IsOwner: true });
        job.OwnerUserID = otherID;
        const Load = vi.fn().mockResolvedValue(loaded);
        const GetEntityObject = vi.fn().mockResolvedValue({ ID: otherID, IsActive: active, Load });
        Object.assign(job, { ProviderToUse: { GetEntityObject } });
        expect(await job.Save()).toBe(permitted);
        expect(GetEntityObject).toHaveBeenCalledWith('MJ: Users', job.ContextCurrentUser);
        expect(Load).toHaveBeenCalledWith(otherID);
        expect(job.SuperSaveCalled).toBe(permitted);
    });
});

describe('MJScheduledJobEntityServer.Save', () => {
    beforeEach(() => {
        getNextRunTime.mockClear();
        publishScheduledJobChange.mockClear();
        publishScheduledJobChange.mockResolvedValue(true);
        mockGlobalMetadataProvider.current = undefined;
    });

    it('recomputes NextRunAt when an existing job\'s cron changes', async () => {
        const job = makeJob();
        job.CronExpression = '0 0 9 * * *';
        job.MarkDirty('CronExpression');

        expect(await job.Save()).toBe(true);

        expect(job.NextRunAt).toEqual(NEXT_TICK);
        expect(getNextRunTime).toHaveBeenCalledWith('0 0 9 * * *', 'UTC', expect.any(Date));
        expect(job.SuperSaveCalled).toBe(true);
    });

    it('recomputes NextRunAt when only the time zone changes', async () => {
        const job = makeJob();
        job.Timezone = 'America/New_York';
        job.MarkDirty('Timezone');

        await job.Save();

        expect(job.NextRunAt).toEqual(NEXT_TICK);
        expect(getNextRunTime).toHaveBeenCalledWith('0 0 4 * * *', 'America/New_York', expect.any(Date));
    });

    it('falls back to UTC when the time zone is empty', async () => {
        const job = makeJob();
        job.Timezone = '';
        job.MarkDirty('CronExpression');

        await job.Save();

        expect(getNextRunTime).toHaveBeenCalledWith('0 0 4 * * *', 'UTC', expect.any(Date));
    });

    it('leaves NextRunAt alone when the schedule did not change', async () => {
        const job = makeJob();
        job.MarkDirty('Name', 'Status');

        await job.Save();

        expect(job.NextRunAt).toEqual(OLD_NEXT_RUN);
        expect(getNextRunTime).not.toHaveBeenCalled();
    });

    it('respects a NextRunAt the caller set on the same save', async () => {
        const job = makeJob();
        const explicit = new Date('2030-06-01T00:00:00Z');
        job.CronExpression = '0 0 9 * * *';
        job.NextRunAt = explicit;
        job.MarkDirty('CronExpression', 'NextRunAt');

        await job.Save();

        expect(job.NextRunAt).toEqual(explicit);
        expect(getNextRunTime).not.toHaveBeenCalled();
    });

    it('recomputes when NextRunAt is dirty but null (a cleared value is not a caller-set time)', async () => {
        const job = makeJob();
        job.NextRunAt = null;
        job.MarkDirty('CronExpression', 'NextRunAt');

        await job.Save();

        expect(job.NextRunAt).toEqual(NEXT_TICK);
    });

    it('leaves a new job to the scheduler, which seeds it honouring RunImmediatelyIfNeverRun', async () => {
        const job = makeJob();
        job.IsSaved = false;
        job.NextRunAt = null;
        job.MarkDirty('CronExpression', 'Timezone');

        await job.Save();

        expect(job.NextRunAt).toBeNull();
        expect(getNextRunTime).not.toHaveBeenCalled();
    });

    it('keeps the stored NextRunAt and still saves when the new cron is invalid', async () => {
        const job = makeJob();
        job.CronExpression = 'BAD CRON';
        job.MarkDirty('CronExpression');

        expect(await job.Save()).toBe(true);

        expect(job.NextRunAt).toEqual(OLD_NEXT_RUN);
        expect(job.SuperSaveCalled).toBe(true);
    });

});
