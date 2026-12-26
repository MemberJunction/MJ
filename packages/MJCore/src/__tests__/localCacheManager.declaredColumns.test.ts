/**
 * A change to an entity that declared columns read makes stale every cached RunView slot of the
 * entities that read it, through any number of links: local saves and deletes, batched changes and
 * remote-invalidate events, against an in-memory and a persisted (JSON) store.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore, MJEventType, MJGlobal } from '@memberjunction/global';
import { LocalCacheManager, CacheCategory } from '../generic/localCacheManager';
import { BaseEntity, type BaseEntityEvent } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import type { ILocalStorageProvider, IMetadataProvider } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';
import { baseSpecs, buildWorld, type World } from './fixtures/declaredColumnFixtures';

/** An isolating store: values are JSON-copied in and out, as a persisted (Redis / IndexedDB) store does. */
class JsonStorageProvider implements ILocalStorageProvider {
    public readonly SharesReferences = false;
    private store = new Map<string, string>();
    private k(key: string, category?: string): string { return `${category ?? 'default'}::${key}`; }
    public async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
        const v = this.store.get(this.k(key, category));
        return v === undefined ? null : (JSON.parse(v) as T);
    }
    public async SetItem<T>(key: string, value: T, category?: string): Promise<void> {
        this.store.set(this.k(key, category), JSON.stringify(value));
    }
    public async Remove(key: string, category?: string): Promise<void> { this.store.delete(this.k(key, category)); }
    public async ClearCategory(category: string): Promise<void> {
        for (const k of Array.from(this.store.keys())) if (k.startsWith(`${category}::`)) this.store.delete(k);
    }
    public async GetCategoryKeys(category: string): Promise<string[]> {
        return Array.from(this.store.keys()).filter(k => k.startsWith(`${category}::`)).map(k => k.substring(category.length + 2));
    }
}

const SLOT_ENTITIES = ['Contacts', 'Deals', 'Skills', 'Agents'];
/** What a change to `Accounts`, which `Contacts` reads and `Deals` reads through it, leaves cached. */
const AFTER_SOURCE_CHANGE = ['Skills', 'Agents'];

function slotOf(entityName: string): string {
    return `${entityName}|_|_|-1|0|_|_`;
}

type Internal = {
    HandleBaseEntityEvent(e: BaseEntityEvent): Promise<void>;
    HandleRemoteInvalidateEvent(e: BaseEntityEvent): Promise<void>;
};

function resetManager(): void {
    delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
}

function localEvent(info: EntityInfo, type: 'save' | 'delete', owner: object): BaseEntityEvent {
    const row = { ID: 'b1000000-0000-0000-0000-000000000001', Name: 'Renamed' };
    return {
        type,
        payload: type === 'delete' ? { OldValues: row } : null,
        baseEntity: { EntityInfo: info, ProviderToUse: owner, ISAChild: null, GetAll: () => ({ ...row }) },
    } as unknown as BaseEntityEvent;
}

function remoteEvent(entityName: string, provider: IMetadataProvider): BaseEntityEvent {
    return {
        type: 'remote-invalidate',
        entityName,
        provider,
        payload: { action: 'save' },
    } as unknown as BaseEntityEvent;
}

/** Lets fire-and-forget event handlers finish. */
async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

const STORES: Array<{ Label: string; Create: () => ILocalStorageProvider }> = [
    { Label: 'in-memory store', Create: () => new MockCacheStorageProvider() },
    { Label: 'persisted (JSON) store', Create: () => new JsonStorageProvider() },
];

describe.each(STORES)('LocalCacheManager declared-column cascade ($Label)', ({ Create }) => {
    let manager: LocalCacheManager;
    let storage: ILocalStorageProvider;
    let world: World;
    const owner = { name: 'provider' };

    const info = (name: string): EntityInfo => world.Entity(name);

    async function seedSlots(target: LocalCacheManager): Promise<void> {
        for (const name of SLOT_ENTITIES) {
            const params = { EntityName: name } as RunViewParams;
            await target.SetRunViewResult(slotOf(name), params, [{ ID: '1', Name: `${name} row` }], '', undefined, undefined, world.Provider);
        }
    }

    async function cachedSlots(): Promise<string[]> {
        const keys = await storage.GetCategoryKeys!(CacheCategory.RunViewCache);
        return SLOT_ENTITIES.filter(name => keys.includes(slotOf(name)));
    }

    beforeEach(async () => {
        world = buildWorld(baseSpecs());
        resetManager();
        manager = LocalCacheManager.Instance;
        storage = Create();
        await manager.Initialize(storage);
        await seedSlots(manager);
        expect(await cachedSlots()).toEqual(SLOT_ENTITIES);
    });

    afterEach(() => {
        resetManager();
    });

    const internal = (): Internal => manager as unknown as Internal;

    it.each(['save', 'delete'] as const)('a %s of a source invalidates its readers through every link', async (type) => {
        await internal().HandleBaseEntityEvent(localEvent(info('Accounts'), type, owner));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a save of an entity no declared column reads leaves other slots alone', async () => {
        await internal().HandleBaseEntityEvent(localEvent(info('Skills'), 'save', owner));

        expect(await cachedSlots()).toEqual(['Contacts', 'Deals', 'Agents']);
    });

    it('a remote-invalidate for a source runs the same cascade', async () => {
        await internal().HandleRemoteInvalidateEvent(remoteEvent('Accounts', world.Provider));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a remote-invalidate raised on the event bus reaches the cascade', async () => {
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: remoteEvent('Accounts', world.Provider),
        });
        await settle();

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a batch of saves runs the cascade when it closes', async () => {
        manager.BeginEntityEventBatch(owner);
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: localEvent(info('Accounts'), 'save', owner),
        });
        await settle();
        expect(await cachedSlots()).toEqual(SLOT_ENTITIES);

        await manager.EndEntityEventBatch(owner, true);

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a failed batch runs the cascade too', async () => {
        manager.BeginEntityEventBatch(owner);
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: localEvent(info('Accounts'), 'save', owner),
        });
        await settle();

        await manager.EndEntityEventBatch(owner, false);

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it.each([true, false] as const)(
        'a source with AllowCaching off still invalidates its dependents when a batch closes (succeeded=%s)',
        async (succeeded) => {
            const accounts = info('Accounts');
            Object.defineProperty(accounts, 'AllowCaching', { value: false, configurable: true });
            expect(manager.IsCachingEnabledForEntity(accounts)).toBe(false);

            manager.BeginEntityEventBatch(owner);
            MJGlobal.Instance.RaiseEvent({
                event: MJEventType.ComponentEvent,
                eventCode: BaseEntity.BaseEventCode,
                component: null,
                args: localEvent(accounts, 'save', owner),
            });
            await settle();

            // Dependents remain cached until the batch closes; the uncached source is marked pending.
            expect(await cachedSlots()).toEqual(SLOT_ENTITIES);
            const pendingSet = (manager as unknown as { _entityEventBatches: { HasPendingChanges(name: string): boolean } })._entityEventBatches;
            expect(pendingSet.HasPendingChanges('Accounts')).toBe(true);

            await manager.EndEntityEventBatch(owner, succeeded);

            expect(pendingSet.HasPendingChanges('Accounts')).toBe(false);
            expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
        }
    );

    it('an uncached entity with no declared-column dependents is not marked pending in a batch', async () => {
        const skills = info('Skills');
        Object.defineProperty(skills, 'AllowCaching', { value: false, configurable: true });

        manager.BeginEntityEventBatch(owner);
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: localEvent(skills, 'save', owner),
        });
        await settle();

        const pendingSet = (manager as unknown as { _entityEventBatches: { HasPendingChanges(name: string): boolean } })._entityEventBatches;
        expect(pendingSet.HasPendingChanges('Skills')).toBe(false);

        await manager.EndEntityEventBatch(owner, true);
        expect(await cachedSlots()).toEqual(SLOT_ENTITIES);
    });

    it('a manager that did not write the slots (another process, or after a restart) still finds and removes them', async () => {
        resetManager();
        const fresh = LocalCacheManager.Instance;
        await fresh.Initialize(storage);

        await (fresh as unknown as Internal).HandleRemoteInvalidateEvent(remoteEvent('Accounts', world.Provider));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });
});
