import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseEntity, BaseEntityEvent, BaseEntityResult } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { EntityInfo } from '../generic/entityInfo';
import { EntitySaveOptions, IEntityDataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo } from '../generic/securityInfo';
import {
    ALL_ENTITY_DATA,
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

const RECORD_ID = '11111111-1111-1111-1111-111111111111';
/** The row as it was before the save under test wrote 'v2'. */
const STALE_ROW = { ID: RECORD_ID, Name: 'v1', Price: 10 };

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

class TestEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
}

let productInfo: EntityInfo;
let standaloneInfo: EntityInfo;

beforeAll(() => {
    const entities = ALL_ENTITY_DATA.map((d) => new EntityInfo(d));
    productInfo = entities.find((e) => e.ID === PRODUCT_ENTITY_ID)!;
    standaloneInfo = entities.find((e) => e.ID === STANDALONE_ENTITY_ID)!;
    Metadata.Provider = {
        Entities: entities,
        CurrentUser: TEST_USER,
    } as unknown as ProviderBase;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('BaseEntity finalizeSave concurrent edits, load epoch fencing, and ResultHistory', () => {
    it('finalizeSave in datestamps_only mode uses pre-save snapshot as OldValue and preserves concurrent edits as dirty', async () => {
        const saveEntered = deferred<void>();
        const saveGate = deferred<Record<string, unknown>>();
        let sentName: unknown;

        const provider = {
            CurrentUser: TEST_USER,
            Save: async (entity: BaseEntity) => {
                sentName = entity.Get('Name');
                saveEntered.resolve();
                return saveGate.promise;
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v1', Price: 10 }, true);

        entity.Set('Name', 'v2');
        const opts = new EntitySaveOptions();
        opts.SaveReturnMode = 'datestamps_only';
        const savePromise = entity.Save(opts);

        await saveEntered.promise;
        // Concurrent edit while provider Save is awaiting I/O
        entity.Set('Name', 'v3');

        // Provider returns only PK (non-preMerged datestamps_only response)
        saveGate.resolve({ ID: '11111111-1111-1111-1111-111111111111' });
        expect(await savePromise).toBe(true);

        expect(sentName).toBe('v2');
        expect(entity.Get('Name')).toBe('v3');
        expect(entity.GetFieldByName('Name')!.OldValue).toBe('v2');
        expect(entity.GetFieldByName('Name')!.Dirty).toBe(true);
        expect(entity.Dirty).toBe(true);
    });

    it('finalizeSave in full-return mode preserves concurrent user edits instead of overwriting them', async () => {
        const saveEntered = deferred<void>();
        const saveGate = deferred<Record<string, unknown>>();
        const provider = {
            CurrentUser: TEST_USER,
            Save: async () => {
                saveEntered.resolve();
                return saveGate.promise;
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v1', Price: 10 }, true);

        entity.Set('Name', 'v2');
        const savePromise = entity.Save();

        await saveEntered.promise;
        // Concurrent edit while Save is in flight
        entity.Set('Name', 'v3');

        saveGate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v2', Price: 10 });
        expect(await savePromise).toBe(true);

        expect(entity.Get('Name')).toBe('v3');
        expect(entity.GetFieldByName('Name')!.OldValue).toBe('v2');
        expect(entity.GetFieldByName('Name')!.Dirty).toBe(true);
        expect(entity.Dirty).toBe(true);
    });

    it('Concurrent Save called after an in-flight mutation runs a follow-up save to persist the newer edit', async () => {
        const save1Entered = deferred<void>();
        const save1Gate = deferred<Record<string, unknown>>();
        const persistedNames: string[] = [];

        const provider = {
            CurrentUser: TEST_USER,
            Save: async (entity: BaseEntity) => {
                const name = String(entity.Get('Name'));
                persistedNames.push(name);
                if (persistedNames.length === 1) {
                    save1Entered.resolve();
                    return save1Gate.promise;
                }
                return { ID: entity.Get('ID'), Name: name, Price: entity.Get('Price') };
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v1', Price: 10 }, true);

        entity.Set('Name', 'v2');
        const p1 = entity.Save();

        await save1Entered.promise;
        // Edit while first save is in flight and call Save() again
        entity.Set('Name', 'v3');
        const p2 = entity.Save();

        save1Gate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v2', Price: 10 });
        expect(await p1).toBe(true);
        expect(await p2).toBe(true);

        expect(persistedNames).toEqual(['v2', 'v3']);
        expect(entity.Get('Name')).toBe('v3');
        expect(entity.Dirty).toBe(false);
    });

    it('finalizeSave reports pre-save changedFieldNames even if Revert or concurrent Set runs during provider I/O', async () => {
        const saveEntered = deferred<void>();
        const saveGate = deferred<Record<string, unknown>>();
        const provider = {
            CurrentUser: TEST_USER,
            Save: async () => {
                saveEntered.resolve();
                return saveGate.promise;
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v1', Price: 10 }, true);

        const events: BaseEntityEvent[] = [];
        entity.RegisterEventHandler((ev) => events.push(ev));

        entity.Set('Name', 'v2');
        const savePromise = entity.Save();

        await saveEntered.promise;
        // Revert mid-save so Dirty becomes false before finalizeSave runs
        entity.Revert();
        expect(entity.Dirty).toBe(false);

        saveGate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'v2', Price: 10 });
        expect(await savePromise).toBe(true);

        const saveEvent = events.find((e) => e.type === 'save');
        expect(saveEvent?.ChangedFieldNames).toEqual(['Name']);
    });

    it('InnerLoad resolving after Delete does not resurrect the deleted record', async () => {
        const loadGate = deferred<Record<string, unknown>>();
        const provider = {
            CurrentUser: TEST_USER,
            Load: () => loadGate.promise,
            Delete: async () => true,
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(standaloneInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Alive' }, true);

        const refreshPromise = entity.Refresh();
        expect(await entity.Delete()).toBe(true);
        expect(entity.IsSaved).toBe(false);

        // Stale refresh response arrives after Delete completed
        loadGate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Zombie' });
        expect(await refreshPromise).toBe(false);

        expect(entity.IsSaved).toBe(false);
        expect(entity.RecordLoaded).toBe(false);
        expect(entity.Get('Name')).not.toBe('Zombie');
    });

    it('Slower earlier InnerLoad does not overwrite a newer InnerLoad or NewRecord', async () => {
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

        // Newer load finishes first
        load2Gate.resolve({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Newer' });
        expect(await p2).toBe(true);
        expect(entity.Get('Name')).toBe('Newer');

        // Stale load finishes second — must be discarded
        load1Gate.resolve({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Stale' });
        expect(await p1).toBe(false);
        expect(entity.Get('ID')).toBe('22222222-2222-2222-2222-222222222222');
        expect(entity.Get('Name')).toBe('Newer');

        // Also check stale load vs NewRecord
        const load3Gate = deferred<Record<string, unknown>>();
        const entity2 = new TestEntity(standaloneInfo, {
            CurrentUser: TEST_USER,
            Load: () => load3Gate.promise,
        } as unknown as IEntityDataProvider);
        const p3 = entity2.InnerLoad(CompositeKey.FromID('33333333-3333-3333-3333-333333333333'));
        entity2.NewRecord();
        entity2.Set('Name', 'FreshNew');
        load3Gate.resolve({ ID: '33333333-3333-3333-3333-333333333333', Name: 'OldLoaded' });
        expect(await p3).toBe(false);
        expect(entity2.IsSaved).toBe(false);
        expect(entity2.Get('Name')).toBe('FreshNew');
    });

    it('InnerLoad leaves no partial RecordLoaded/IsSaved state when InitializeChildEntity throws', async () => {
        class FailingChildInitEntity extends TestEntity {
            protected override async InitializeChildEntity(): Promise<void> {
                throw new Error('child discovery transient network error');
            }
        }

        const provider = {
            CurrentUser: TEST_USER,
            Load: async () => ({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Parent' }),
        } as unknown as IEntityDataProvider;

        const entity = new FailingChildInitEntity(productInfo, provider);
        await expect(entity.InnerLoad(CompositeKey.FromID('11111111-1111-1111-1111-111111111111'))).rejects.toThrow(
            'child discovery transient network error',
        );

        expect(entity.RecordLoaded).toBe(false);
        expect(entity.IsSaved).toBe(false);
    });

    it('a failed Refresh() leaves the record as it was, so its pending edit is saved as an UPDATE', async () => {
        let failDiscovery = false;
        class FlakyChildInitEntity extends TestEntity {
            protected override async InitializeChildEntity(): Promise<void> {
                if (failDiscovery) {
                    throw new Error('child discovery transient network error');
                }
            }
        }

        const writes: Array<{ saved: boolean; name: unknown }> = [];
        const provider = {
            CurrentUser: TEST_USER,
            Load: async () => ({ ID: RECORD_ID, Name: 'v1', Price: 10 }),
            Save: async (e: BaseEntity) => {
                writes.push({ saved: e.IsSaved, name: e.Get('Name') });
                return e.GetAll();
            },
        } as unknown as IEntityDataProvider;

        const entity = new FlakyChildInitEntity(productInfo, provider);
        expect(await entity.InnerLoad(CompositeKey.FromID(RECORD_ID))).toBe(true);
        entity.Set('Name', 'v2');

        failDiscovery = true;
        await expect(entity.Refresh()).rejects.toThrow('child discovery transient network error');

        expect(entity.IsSaved).toBe(true);
        expect(entity.RecordLoaded).toBe(true);
        expect(entity.Dirty).toBe(true);
        expect(await entity.Save()).toBe(true);
        expect(writes).toEqual([{ saved: true, name: 'v2' }]);
    });

    it('a failed first load leaves no row values behind on the empty record', async () => {
        class FailingChildInitEntity extends TestEntity {
            protected override async InitializeChildEntity(): Promise<void> {
                throw new Error('child discovery transient network error');
            }
        }
        const provider = {
            CurrentUser: TEST_USER,
            Load: async () => ({ ID: RECORD_ID, Name: 'Parent' }),
        } as unknown as IEntityDataProvider;

        const entity = new FailingChildInitEntity(productInfo, provider);
        await expect(entity.InnerLoad(CompositeKey.FromID(RECORD_ID))).rejects.toThrow();

        expect(entity.Get('ID')).toBeNull();
        expect(entity.Get('Name')).toBeNull();
    });

    describe('values that land while a save is in flight', () => {
        /** Saves Name 'v2' over 'v1', runs `duringSave` while the write is pending, and saves again. */
        async function saveWith(duringSave: (entity: TestEntity, finishLoad: () => void) => Promise<void>) {
            const saveEntered = deferred<void>();
            const saveGate = deferred<void>();
            const loadGate = deferred<Record<string, unknown>>();
            const writes: unknown[] = [];
            const provider = {
                CurrentUser: TEST_USER,
                Load: () => loadGate.promise,
                Save: async (e: BaseEntity) => {
                    const row = { ID: RECORD_ID, Name: e.Get('Name'), Price: e.Get('Price') };
                    writes.push(row.Name);
                    if (writes.length === 1) {
                        saveEntered.resolve();
                        await saveGate.promise;
                    }
                    return row;
                },
            } as unknown as IEntityDataProvider;

            const entity = new TestEntity(productInfo, provider);
            await entity.LoadFromData(STALE_ROW, true);
            entity.Set('Name', 'v2');
            const firstSave = entity.Save();
            await saveEntered.promise;
            await duringSave(entity, () => loadGate.resolve(STALE_ROW));
            saveGate.resolve();
            expect(await firstSave).toBe(true);

            const afterSave = { name: entity.Get('Name'), dirty: entity.Dirty };
            expect(await entity.Save()).toBe(true);
            return { afterSave, writes };
        }

        const landings: Array<[string, (entity: TestEntity, finishLoad: () => void) => Promise<void>]> = [
            ['Refresh()', async (entity, finishLoad) => {
                const refresh = entity.Refresh();
                finishLoad();
                await refresh;
            }],
            ['LoadFromData(row, true)', async (entity) => { await entity.LoadFromData(STALE_ROW, true); }],
            ['SetMany(row, ..., replaceOldValues)', async (entity) => { entity.SetMany(STALE_ROW, true, true); }],
        ];

        it.each(landings)('%s neither replaces the saved value nor is written by the next save', async (_name, land) => {
            const { afterSave, writes } = await saveWith(land);

            expect(afterSave).toEqual({ name: 'v2', dirty: false });
            expect(writes).toEqual(['v2']);
        });

        it('LoadFromData(values) without replaceOldValues is an edit, so the next save writes it', async () => {
            const { afterSave, writes } = await saveWith(async (entity) => {
                await entity.LoadFromData({ ...STALE_ROW, Name: 'v3' });
            });

            expect(afterSave).toEqual({ name: 'v3', dirty: true });
            expect(writes).toEqual(['v2', 'v3']);
        });

        it('Hydrate(row) followed by an edit keeps only the edit', async () => {
            const { afterSave, writes } = await saveWith(async (entity) => {
                entity.Hydrate(STALE_ROW);
                entity.Set('Price', 99);
            });

            expect(afterSave).toEqual({ name: 'v2', dirty: true });
            expect(writes).toEqual(['v2', 'v2']);
        });
    });

    it('At MAX_RESULT_HISTORY capacity, provider-recorded failure details are not overwritten by catch-block fallback', async () => {
        const provider = {
            CurrentUser: TEST_USER,
            Save: async (entity: BaseEntity) => {
                const detailed = new BaseEntityResult(false, 'Duplicate unique key', 'update');
                detailed.AccessDenied = true;
                entity.RegisterResultHistoryEntry(detailed);
                throw new Error('generic outer error');
            },
            Delete: async (entity: BaseEntity) => {
                const detailed = new BaseEntityResult(false, 'FK reference blocked delete', 'delete');
                entity.RegisterResultHistoryEntry(detailed);
                throw new Error('generic delete throw');
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(standaloneInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Original' }, true);

        // Fill ResultHistory to exact MAX_RESULT_HISTORY (50) capacity
        for (let i = 0; i < BaseEntity.MAX_RESULT_HISTORY; i++) {
            entity.RegisterResultHistoryEntry(new BaseEntityResult(false, `prior-${i}`, 'update'));
        }
        expect(entity.ResultHistory).toHaveLength(BaseEntity.MAX_RESULT_HISTORY);

        entity.Set('Name', 'Updated');
        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.Message).toBe('Duplicate unique key');
        expect(entity.LatestResult?.AccessDenied).toBe(true);

        expect(await entity.Delete()).toBe(false);
        expect(entity.LatestResult?.Message).toBe('FK reference blocked delete');
    });

    it('finalizeSave preserves ResultHistory so LatestResult.NewValues is populated, and post-finalize throws still record failures', async () => {
        const provider = {
            CurrentUser: TEST_USER,
            Save: async (entity: BaseEntity) => {
                const r = new BaseEntityResult(true, '', 'update');
                entity.RegisterResultHistoryEntry(r);
                return entity.GetAll();
            },
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(productInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Before', Price: 10 }, true);
        entity.Set('Name', 'After');

        expect(await entity.Save()).toBe(true);
        expect(entity.LatestResult).not.toBeNull();
        expect(entity.LatestResult?.Success).toBe(true);
        const nameEntry = entity.LatestResult?.NewValues?.find((v) => v.FieldName === 'Name');
        expect(nameEntry?.Value).toBe('After');

        // Now verify a post-finalize throw on a non-UoW entity after a prior failure still records the error
        let throwAfterFinalize = false;
        const postFinalizeProvider = {
            CurrentUser: TEST_USER,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {
                    if (throwAfterFinalize) {
                        throw new Error('post-finalize commit failure');
                    }
                },
                Rollback: async () => {},
            }),
            Save: async (e: BaseEntity) => {
                const r = new BaseEntityResult(true, '', 'update');
                e.RegisterResultHistoryEntry(r);
                return e.GetAll();
            },
        } as unknown as IEntityDataProvider;

        const e2 = new TestEntity(productInfo, postFinalizeProvider);
        await e2.LoadFromData({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Init', Price: 5 }, true);
        // Simulate a prior failure already in ResultHistory
        e2.RegisterResultHistoryEntry(new BaseEntityResult(false, 'prior failure', 'update'));

        // Attach a failing PostSave hook by throwing from runChainPostSaveHooks via hook registration
        const origCommit = (e2 as unknown as { commitEntityTransactionScope: () => Promise<void> }).commitEntityTransactionScope;
        (e2 as unknown as { commitEntityTransactionScope: () => Promise<void> }).commitEntityTransactionScope = async () => {
            if (throwAfterFinalize) {
                throw new Error('post-finalize commit failure');
            }
            return origCommit.call(e2);
        };
        throwAfterFinalize = true;
        e2.Set('Name', 'Edited');

        expect(await e2.Save()).toBe(false);
        expect(e2.LatestResult?.Success).toBe(false);
        expect(e2.LatestResult?.Message).toContain('post-finalize commit failure');
    });
});
