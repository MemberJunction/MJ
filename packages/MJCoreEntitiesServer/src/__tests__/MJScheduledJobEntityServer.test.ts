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
    const job = new MJScheduledJobEntityServer() as MJScheduledJobEntityServer & MockHooks;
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
        expect(await job.Save({ ReplayOnly: true })).toBe(false);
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

    it('publishes cross-process invalidation on every Save (1st, 2nd, and 3rd)', async () => {
        const storage = makeSharedStorage();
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

    it('falls back to process-wide Metadata.Provider shared storage when entity provider has in-memory storage (GraphQL per-request provider)', async () => {
        const sharedStorage = makeSharedStorage();
        mockGlobalMetadataProvider.current = { LocalStorageProvider: sharedStorage };

        const job = makeJob();
        job.ID = '12121212-1212-1212-1212-121212121212';
        job.ProviderToUse = { LocalStorageProvider: makeInMemoryStorage() };

        expect(await job.Save()).toBe(true);

        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(sharedStorage, 'save', '12121212-1212-1212-1212-121212121212');
    });

    it('falls back to process-wide Metadata.Provider shared storage when entity provider omits LocalStorageProvider', async () => {
        const sharedStorage = makeSharedStorage();
        mockGlobalMetadataProvider.current = { LocalStorageProvider: sharedStorage };

        const job = makeJob();
        job.ID = '13131313-1313-1313-1313-131313131313';
        job.ProviderToUse = {};

        expect(await job.Save()).toBe(true);

        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(sharedStorage, 'save', '13131313-1313-1313-1313-131313131313');
    });

    it('skips publishing when neither entity provider nor Metadata.Provider has shared pub/sub storage', async () => {
        mockGlobalMetadataProvider.current = { LocalStorageProvider: makeInMemoryStorage() };

        const job = makeJob();
        job.ProviderToUse = { LocalStorageProvider: makeInMemoryStorage() };

        expect(await job.Save()).toBe(true);

        expect(publishScheduledJobChange).not.toHaveBeenCalled();
    });

    it('publishes cross-process invalidation on Delete with the pre-delete job ID', async () => {
        const storage = makeSharedStorage();
        const job = makeJob();
        job.ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
        job.ProviderToUse = { LocalStorageProvider: storage };

        expect(await job.Delete()).toBe(true);

        expect(job.SuperDeleteCalled).toBe(true);
        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'delete', 'dddddddd-dddd-dddd-dddd-dddddddddddd');
    });

    it('does not publish cross-process invalidation when Save or Delete returns false', async () => {
        const storage = makeSharedStorage();
        const job = makeJob();
        job.ProviderToUse = { LocalStorageProvider: storage };
        job.SuperSaveResult = false;
        job.SuperDeleteResult = false;

        expect(await job.Save()).toBe(false);
        expect(await job.Delete()).toBe(false);

        expect(publishScheduledJobChange).not.toHaveBeenCalled();
    });

    it('captures PostCommitToken BEFORE super.Save() and defers publication until ambient transaction commit', async () => {
        const storage = makeSharedStorage();
        const callOrder: string[] = [];
        const postCommitCallbacks: Array<() => void | Promise<void>> = [];
        const activeToken = { Epoch: 1, FrameIds: [1] };
        const provider = {
            LocalStorageProvider: storage,
            TransactionDepth: 1,
            CapturePostCommitToken: vi.fn(() => {
                callOrder.push('captureToken');
                return activeToken;
            }),
            RunAfterCommit: vi.fn((cb: () => void | Promise<void>) => {
                callOrder.push('runAfterCommit');
                postCommitCallbacks.push(cb);
            }),
        };
        const job = makeJob();
        job.ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
        job.ProviderToUse = provider;
        job.OnSuperSave = () => callOrder.push('superSave');

        expect(await job.Save()).toBe(true);

        expect(callOrder).toEqual(['captureToken', 'superSave', 'runAfterCommit']);
        expect(provider.RunAfterCommit).toHaveBeenCalledWith(
            expect.any(Function),
            expect.any(String),
            activeToken
        );
        expect(publishScheduledJobChange).not.toHaveBeenCalled();

        for (const cb of postCommitCallbacks) {
            await cb();
        }
        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'save', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    });

    it('defers publication inside a TransactionGroup until commit notification and publishes on commit', async () => {
        const storage = makeSharedStorage();
        const notifications$ = new Subject<{ success: boolean }>();
        const job = makeJob();
        job.ID = 'f1f1f1f1-f1f1-f1f1-f1f1-f1f1f1f1f1f1';
        job.ProviderToUse = { LocalStorageProvider: storage, TransactionDepth: 0 };
        job.TransactionGroup = { TransactionNotifications$: notifications$ };

        expect(await job.Save()).toBe(true);

        // Save() only queued the item; must NOT publish before Submit() commits
        expect(publishScheduledJobChange).not.toHaveBeenCalled();

        notifications$.next({ success: true });
        await Promise.resolve();

        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'save', 'f1f1f1f1-f1f1-f1f1-f1f1-f1f1f1f1f1f1');
    });

    it('never publishes when a TransactionGroup rolls back', async () => {
        const storage = makeSharedStorage();
        const notifications$ = new Subject<{ success: boolean }>();
        const job = makeJob();
        job.ID = 'f2f2f2f2-f2f2-f2f2-f2f2-f2f2f2f2f2f2';
        job.ProviderToUse = { LocalStorageProvider: storage, TransactionDepth: 0 };
        job.TransactionGroup = { TransactionNotifications$: notifications$ };

        expect(await job.Save()).toBe(true);
        expect(publishScheduledJobChange).not.toHaveBeenCalled();

        notifications$.next({ success: false });
        await Promise.resolve();

        expect(publishScheduledJobChange).not.toHaveBeenCalled();
    });

    it('defers Delete inside a TransactionGroup until commit with pre-delete ID and skips on rollback', async () => {
        const storage = makeSharedStorage();
        const commitNotifications$ = new Subject<{ success: boolean }>();
        const committedJob = makeJob();
        committedJob.ID = 'f3f3f3f3-f3f3-f3f3-f3f3-f3f3f3f3f3f3';
        committedJob.ProviderToUse = { LocalStorageProvider: storage, TransactionDepth: 0 };
        committedJob.TransactionGroup = { TransactionNotifications$: commitNotifications$ };

        expect(await committedJob.Delete()).toBe(true);
        expect(publishScheduledJobChange).not.toHaveBeenCalled();

        commitNotifications$.next({ success: true });
        await Promise.resolve();

        expect(publishScheduledJobChange).toHaveBeenCalledTimes(1);
        expect(publishScheduledJobChange).toHaveBeenCalledWith(storage, 'delete', 'f3f3f3f3-f3f3-f3f3-f3f3-f3f3f3f3f3f3');

        publishScheduledJobChange.mockClear();
        const rollbackNotifications$ = new Subject<{ success: boolean }>();
        const rolledBackJob = makeJob();
        rolledBackJob.ID = 'f4f4f4f4-f4f4-f4f4-f4f4-f4f4f4f4f4f4';
        rolledBackJob.ProviderToUse = { LocalStorageProvider: storage, TransactionDepth: 0 };
        rolledBackJob.TransactionGroup = { TransactionNotifications$: rollbackNotifications$ };

        expect(await rolledBackJob.Delete()).toBe(true);
        rollbackNotifications$.next({ success: false });
        await Promise.resolve();

        expect(publishScheduledJobChange).not.toHaveBeenCalled();
    });

    it('still succeeds on Save when cross-process publish rejects', async () => {
        const storage = makeSharedStorage();
        publishScheduledJobChange.mockRejectedValueOnce(new Error('redis down'));
        const job = makeJob();
        job.ProviderToUse = { LocalStorageProvider: storage };

        expect(await job.Save()).toBe(true);
    });
});
