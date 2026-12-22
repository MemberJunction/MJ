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

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual };
});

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
        public SuperSaveCalled = false;
        public SuperDeleteCalled = false;
        public SuperSaveResult = true;
        public SuperDeleteResult = true;
        public ProviderToUse: unknown = undefined;
        private dirty = new Set<string>();
        public MarkDirty(...names: string[]): void {
            names.forEach(n => this.dirty.add(n));
        }
        public GetFieldByName(name: string): { Dirty: boolean } {
            return { Dirty: this.dirty.has(name) };
        }
        public async Save(): Promise<boolean> {
            this.SuperSaveCalled = true;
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

interface MockHooks {
    ID: string;
    IsSaved: boolean;
    SuperSaveCalled: boolean;
    SuperDeleteCalled: boolean;
    SuperSaveResult: boolean;
    SuperDeleteResult: boolean;
    ProviderToUse: unknown;
    MarkDirty(...names: string[]): void;
}

const OLD_NEXT_RUN = new Date('2029-12-31T04:00:00Z');

function makeJob(): MJScheduledJobEntityServer & MockHooks {
    const job = new MJScheduledJobEntityServer() as MJScheduledJobEntityServer & MockHooks;
    job.NextRunAt = OLD_NEXT_RUN;
    return job;
}

describe('MJScheduledJobEntityServer.Save', () => {
    beforeEach(() => {
        getNextRunTime.mockClear();
        publishScheduledJobChange.mockClear();
        publishScheduledJobChange.mockResolvedValue(true);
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

    it('publishes cross-process invalidation on every Save (1st, 2nd, and 3rd)', async () => {
        const storage = { SharedAcrossProcesses: true, IsPubSubEnabled: true };
        const provider = { LocalStorageProvider: storage };

        const job1 = makeJob();
        job1.ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        job1.ProviderToUse = provider;
        expect(await job1.Save()).toBe(true);

        const job2 = makeJob();
        job2.ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
        job2.ProviderToUse = provider;
        expect(await job2.Save()).toBe(true);

        const job3 = makeJob();
        job3.ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
        job3.ProviderToUse = provider;
        expect(await job3.Save()).toBe(true);

        expect(publishScheduledJobChange).toHaveBeenCalledTimes(3);
        expect(publishScheduledJobChange).toHaveBeenNthCalledWith(1, storage, 'save', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
        expect(publishScheduledJobChange).toHaveBeenNthCalledWith(2, storage, 'save', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
        expect(publishScheduledJobChange).toHaveBeenNthCalledWith(3, storage, 'save', 'cccccccc-cccc-cccc-cccc-cccccccccccc');
    });

    it('publishes cross-process invalidation on Delete with the pre-delete job ID', async () => {
        const storage = { SharedAcrossProcesses: true, IsPubSubEnabled: true };
        const job = makeJob();
        job.ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
        job.ProviderToUse = { LocalStorageProvider: storage };

        expect(await job.Delete()).toBe(true);

        expect(job.SuperDeleteCalled).toBe(true);
        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'delete', 'dddddddd-dddd-dddd-dddd-dddddddddddd');
    });

    it('does not publish cross-process invalidation when Save or Delete returns false', async () => {
        const storage = { SharedAcrossProcesses: true, IsPubSubEnabled: true };
        const job = makeJob();
        job.ProviderToUse = { LocalStorageProvider: storage };
        job.SuperSaveResult = false;
        job.SuperDeleteResult = false;

        expect(await job.Save()).toBe(false);
        expect(await job.Delete()).toBe(false);

        expect(publishScheduledJobChange).not.toHaveBeenCalled();
    });

    it('defers cross-process publication until transaction commit when inside an entity transaction', async () => {
        const storage = { SharedAcrossProcesses: true, IsPubSubEnabled: true };
        const postCommitCallbacks: Array<() => void | Promise<void>> = [];
        const provider = {
            LocalStorageProvider: storage,
            TransactionDepth: 1,
            CapturePostCommitToken: vi.fn(() => 'tx-token-1'),
            RunAfterCommit: vi.fn((cb: () => void | Promise<void>) => {
                postCommitCallbacks.push(cb);
            }),
        };
        const job = makeJob();
        job.ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
        job.ProviderToUse = provider;

        expect(await job.Save()).toBe(true);

        // Must NOT publish before commit
        expect(publishScheduledJobChange).not.toHaveBeenCalled();
        expect(provider.RunAfterCommit).toHaveBeenCalledTimes(1);

        // Once the transaction commits, the callback publishes
        for (const cb of postCommitCallbacks) {
            await cb();
        }
        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'save', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    });

    it('still succeeds on Save when cross-process publish rejects', async () => {
        const storage = { SharedAcrossProcesses: true, IsPubSubEnabled: true };
        publishScheduledJobChange.mockRejectedValueOnce(new Error('redis down'));
        const job = makeJob();
        job.ProviderToUse = { LocalStorageProvider: storage };

        expect(await job.Save()).toBe(true);
    });
});
