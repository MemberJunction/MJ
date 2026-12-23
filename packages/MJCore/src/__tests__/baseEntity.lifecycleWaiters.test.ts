import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { EntityInfo } from '../generic/entityInfo';
import { EntityDeleteOptions, EntitySaveOptions, IEntityDataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { TransactionGroupBase } from '../generic/transactionGroup';
import { UserInfo } from '../generic/securityInfo';
import {
    ALL_ENTITY_DATA,
    MEETING_ENTITY_ID,
    MOCK_ROLE_ID,
    MOCK_USER_ID,
    PRODUCT_ENTITY_ID,
    STANDALONE_ENTITY_ID,
} from './mocks/MockEntityData';

const TEST_USER = {
    ID: MOCK_USER_ID,
    Name: 'Test User',
    Email: 'test@example.com',
    UserRoles: [{ RoleID: MOCK_ROLE_ID, Role: 'Admin' }],
} as unknown as UserInfo;

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function settlesWithin<T>(promise: Promise<T>, ms = 150): Promise<{ settled: boolean; value?: T }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const result = await Promise.race([
            promise.then((value) => ({ settled: true as const, value })),
            new Promise<{ settled: false }>((res) => {
                timer = setTimeout(() => res({ settled: false }), ms);
            }),
        ]);
        return result;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

class TestEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
}

class CompositeProductEntity extends TestEntity {
    public readonly Items = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Items',
        RelatedEntity: 'Standalone Items',
        RelatedEntityJoinField: 'Name',
        OnRemove: 'delete',
    });
}

let productInfo: EntityInfo;
let meetingInfo: EntityInfo;
let standaloneInfo: EntityInfo;

beforeAll(() => {
    const entities = ALL_ENTITY_DATA.map((d) => new EntityInfo(d));
    productInfo = entities.find((e) => e.ID === PRODUCT_ENTITY_ID)!;
    meetingInfo = entities.find((e) => e.ID === MEETING_ENTITY_ID)!;
    standaloneInfo = entities.find((e) => e.ID === STANDALONE_ENTITY_ID)!;
    Metadata.Provider = {
        Entities: entities,
        CurrentUser: TEST_USER,
    } as unknown as ProviderBase;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('BaseEntity async lifecycle waiters and concurrency guards', () => {
    it('EnsureSaveComplete resolves when Save fails via provider null, provider throw, or validation error', async () => {
        const d1 = deferred<Record<string, unknown> | null>();
        const provider1 = {
            CurrentUser: TEST_USER,
            Save: () => d1.promise,
        } as unknown as IEntityDataProvider;
        const e1 = new TestEntity(productInfo, provider1);
        e1.NewRecord();
        e1.Set('Name', 'Widget');

        const save1 = e1.Save();
        const waiter1 = e1.EnsureSaveComplete();
        d1.resolve(null);
        expect(await save1).toBe(false);
        expect((await settlesWithin(waiter1)).settled).toBe(true);

        const d2 = deferred<Record<string, unknown> | null>();
        const provider2 = {
            CurrentUser: TEST_USER,
            Save: () => d2.promise,
        } as unknown as IEntityDataProvider;
        const e2 = new TestEntity(productInfo, provider2);
        e2.NewRecord();
        e2.Set('Name', 'Widget 2');

        const save2 = e2.Save();
        const waiter2 = e2.EnsureSaveComplete();
        d2.reject(new Error('provider boom'));
        expect(await save2).toBe(false);
        expect((await settlesWithin(waiter2)).settled).toBe(true);
    });

    it('EnsureSaveComplete resolves when Save takes the clean non-dirty no-op exit', async () => {
        const provider = {
            CurrentUser: TEST_USER,
            Save: async () => ({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Clean' }),
        } as unknown as IEntityDataProvider;
        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Clean' }, true);

        const savePromise = entity.Save();
        const waiter = entity.EnsureSaveComplete();
        expect(await savePromise).toBe(true);
        expect((await settlesWithin(waiter)).settled).toBe(true);
    });

    it('EnsureDeleteComplete resolves when Delete fails via false return or thrown error', async () => {
        const d1 = deferred<boolean>();
        const provider1 = {
            CurrentUser: TEST_USER,
            Delete: () => d1.promise,
        } as unknown as IEntityDataProvider;
        const e1 = new TestEntity(standaloneInfo, provider1);
        await e1.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Item' }, true);

        const del1 = e1.Delete();
        const waiter1 = e1.EnsureDeleteComplete();
        d1.resolve(false);
        expect(await del1).toBe(false);
        expect((await settlesWithin(waiter1)).settled).toBe(true);

        const d2 = deferred<boolean>();
        const provider2 = {
            CurrentUser: TEST_USER,
            Delete: () => d2.promise,
        } as unknown as IEntityDataProvider;
        const e2 = new TestEntity(standaloneInfo, provider2);
        await e2.LoadFromData({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Item 2' }, true);

        const del2 = e2.Delete();
        const waiter2 = e2.EnsureDeleteComplete();
        d2.reject(new Error('delete boom'));
        expect(await del2).toBe(false);
        expect((await settlesWithin(waiter2)).settled).toBe(true);
    });

    it('EnsureLoadComplete resolves when InnerLoad finds no row or throws', async () => {
        const d1 = deferred<Record<string, unknown> | null>();
        const provider1 = {
            CurrentUser: TEST_USER,
            Load: () => d1.promise,
        } as unknown as IEntityDataProvider;
        const e1 = new TestEntity(standaloneInfo, provider1);

        const load1 = e1.InnerLoad(CompositeKey.FromID('11111111-1111-1111-1111-111111111111'));
        const waiter1 = e1.EnsureLoadComplete();
        d1.resolve(null);
        expect(await load1).toBe(false);
        expect((await settlesWithin(waiter1)).settled).toBe(true);

        const d2 = deferred<Record<string, unknown> | null>();
        const provider2 = {
            CurrentUser: TEST_USER,
            Load: () => d2.promise,
        } as unknown as IEntityDataProvider;
        const e2 = new TestEntity(standaloneInfo, provider2);

        const load2 = e2.InnerLoad(CompositeKey.FromID('22222222-2222-2222-2222-222222222222'));
        const waiter2 = e2.EnsureLoadComplete();
        d2.reject(new Error('load boom'));
        await expect(load2).rejects.toThrow('load boom');
        expect((await settlesWithin(waiter2)).settled).toBe(true);
    });

    it('EnsureSaveComplete resolves strictly after commit and _pendingSave$ clearing so immediate follow-up Save persists edits', async () => {
        const savedCounts: number[] = [];
        const save1Gate = deferred<Record<string, unknown>>();
        const commitGate = deferred<void>();
        let saveCount = 0;

        const provider = {
            CurrentUser: TEST_USER,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: () => commitGate.promise,
                Rollback: async () => {},
            }),
            Save: async (entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions) => {
                saveCount++;
                savedCounts.push(Number(entity.Get('MaxAttendees')));
                if (saveCount === 1) {
                    return save1Gate.promise;
                }
                return entity.GetAll();
            },
        } as unknown as IEntityDataProvider;

        // Wire IS-A parent (Products -> Meetings) so beginEntityTransactionScope opens a scope and commitEntityTransactionScope awaits commitGate
        const parent = new TestEntity(productInfo, provider);
        const child = new TestEntity(meetingInfo, provider);
        (child as unknown as { _parentEntity: BaseEntity })._parentEntity = parent;
        (child as unknown as { _parentEntityFieldNames: Set<string> })._parentEntityFieldNames =
            meetingInfo.ParentEntityFieldNames;

        await child.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Parent', MaxAttendees: 10 }, true);

        child.Set('MaxAttendees', 20);
        const firstSave = child.Save();
        const waiter = child.EnsureSaveComplete();

        let commitCompleted = false;
        let waiterSettledBeforeCommit = false;
        const followUp = waiter.then(async () => {
            waiterSettledBeforeCommit = !commitCompleted;
            expect(child.IsSaving).toBe(false);
            child.Set('MaxAttendees', 30);
            return child.Save();
        });

        // Allow parent save (not dirty) to finish and child save to reach save1Gate
        await new Promise((r) => setTimeout(r, 10));
        save1Gate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Parent', MaxAttendees: 20 });
        await new Promise((r) => setTimeout(r, 10));

        // Commit has not finished yet, so waiter must still be waiting
        expect(waiterSettledBeforeCommit).toBe(false);

        commitCompleted = true;
        commitGate.resolve();

        expect(await firstSave).toBe(true);
        expect(await followUp).toBe(true);
        expect(waiterSettledBeforeCommit).toBe(false);
        expect(savedCounts).toEqual([20, 30]);
        expect(child.Dirty).toBe(false);
        expect(child.Get('MaxAttendees')).toBe(30);
    });

    it('EnsureDeleteComplete resolves strictly after NewRecord cleanup and _pendingDelete$ clearing', async () => {
        const delGate = deferred<boolean>();
        const provider = {
            CurrentUser: TEST_USER,
            Delete: () => delGate.promise,
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(standaloneInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'ToDelete' }, true);

        const delPromise = entity.Delete();
        const waiter = entity.EnsureDeleteComplete();

        let observedDeleting: boolean | null = null;
        let observedSaved: boolean | null = null;
        const afterWaiter = waiter.then(() => {
            observedDeleting = entity.IsDeleting;
            observedSaved = entity.IsSaved;
        });

        delGate.resolve(true);
        expect(await delPromise).toBe(true);
        await afterWaiter;

        expect(observedDeleting).toBe(false);
        expect(observedSaved).toBe(false);
    });

    it('Composite Delete debounces concurrent calls, tracks IsDeleting, holds EnsureDeleteComplete, and rejects TransactionGroup', async () => {
        const childDeleteGate = deferred<boolean>();
        let childDeleteCount = 0;
        let parentDeleteCount = 0;

        const provider = {
            CurrentUser: TEST_USER,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {},
                Rollback: async () => {},
            }),
            GetEntityObject: async () => new TestEntity(standaloneInfo, provider),
            Delete: async (entity: BaseEntity, _options: EntityDeleteOptions) => {
                if (entity.EntityInfo.Name === 'Standalone Items') {
                    childDeleteCount++;
                    return childDeleteGate.promise;
                }
                parentDeleteCount++;
                return true;
            },
        } as unknown as IEntityDataProvider;

        const parent = new CompositeProductEntity(productInfo, provider);
        await parent.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Parent' }, true);
        const child = new TestEntity(standaloneInfo, provider);
        await child.LoadFromData({ ID: '22222222-2222-2222-2222-222222222222', Name: '11111111-1111-1111-1111-111111111111' }, true);
        parent.Items.Add(child);

        // TransactionGroup guard on composite delete
        parent.TransactionGroup = {} as TransactionGroupBase;
        await expect(parent.Delete()).rejects.toThrow(/TransactionGroup/);
        parent.TransactionGroup = null;

        // Concurrent composite deletes must share one graph execution and set IsDeleting
        const del1 = parent.Delete();
        expect(parent.IsDeleting).toBe(true);
        const waiter = parent.EnsureDeleteComplete();
        const del2 = parent.Delete();

        // Waiter must still be pending while child delete is in flight
        expect((await settlesWithin(waiter, 30)).settled).toBe(false);

        childDeleteGate.resolve(true);
        expect(await del1).toBe(true);
        expect(await del2).toBe(true);
        expect((await settlesWithin(waiter)).settled).toBe(true);
        expect(parent.IsDeleting).toBe(false);
        expect(childDeleteCount).toBe(1);
        expect(parentDeleteCount).toBe(1);
    });

    it('Overlapping InnerLoad calls keep IsLoading true and hold EnsureLoadComplete until all loads complete', async () => {
        const load1Gate = deferred<Record<string, unknown>>();
        const load2Gate = deferred<Record<string, unknown>>();
        let call = 0;

        const provider = {
            CurrentUser: TEST_USER,
            Load: () => {
                call++;
                return call === 1 ? load1Gate.promise : load2Gate.promise;
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(standaloneInfo, provider);
        const p1 = entity.InnerLoad(CompositeKey.FromID('11111111-1111-1111-1111-111111111111'));
        const p2 = entity.InnerLoad(CompositeKey.FromID('22222222-2222-2222-2222-222222222222'));
        const waiter = entity.EnsureLoadComplete();

        expect(entity.IsLoading).toBe(true);

        // Finish first load while second is still in flight
        load1Gate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'First' });
        await p1;

        expect(entity.IsLoading).toBe(true);
        expect((await settlesWithin(waiter, 30)).settled).toBe(false);

        // Finish second load
        load2Gate.resolve({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Second' });
        await p2;

        expect(entity.IsLoading).toBe(false);
        expect((await settlesWithin(waiter)).settled).toBe(true);
    });
});
