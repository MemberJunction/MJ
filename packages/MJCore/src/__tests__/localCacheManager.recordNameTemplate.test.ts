/**
 * Record-name template cascade in LocalCacheManager: a change to an entity a template reads makes
 * stale every cached RunView slot whose rows carry a name built from it — the template entity's
 * own slots (its view computes the template column) and the slots of every entity whose view
 * inlines that name through an FK name column. Covered for local saves and deletes, batched
 * changes, and remote-invalidate events, against an in-memory and a persisted (JSON) store.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GetGlobalObjectStore, MJEventType, MJGlobal } from '@memberjunction/global';
import { LocalCacheManager, CacheCategory } from '../generic/localCacheManager';
import { BaseEntity, type BaseEntityEvent } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import type { ILocalStorageProvider, IMetadataProvider } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';
import { MockCacheStorageProvider } from './mocks/MockCacheStorageProvider';

const ROLES_ID = 'a1000000-0000-0000-0000-000000000001';
const ENTITIES_ID = 'a1000000-0000-0000-0000-000000000002';
const ENTITY_FIELDS_ID = 'a1000000-0000-0000-0000-000000000003';
const EFP_ID = 'a1000000-0000-0000-0000-000000000004';
const AUDIT_NOTES_ID = 'a1000000-0000-0000-0000-000000000005';
const ACCOUNTS_ID = 'a1000000-0000-0000-0000-000000000006';
const ROLE_GRANTS_ID = 'a1000000-0000-0000-0000-000000000007';
const PERMISSION_LOGS_ID = 'a1000000-0000-0000-0000-000000000008';

interface FieldFixture {
    Name: string;
    IsVirtual?: boolean;
    RelatedEntityID?: string;
    RelatedEntityNameFieldMap?: string;
}

function makeEntity(id: string, name: string, fields: FieldFixture[], recordNameTemplate: string | null = null): EntityInfo {
    const sanitized = name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: sanitized,
        BaseView: `vw${sanitized}`,
        BaseViewGenerated: true,
        AllowCaching: true,
        RecordNameTemplate: recordNameTemplate,
        Fields: [{ Name: 'ID' }, { Name: 'Name' }, ...fields].map((f: FieldFixture, idx) => ({
            ID: `${id}-f-${idx}`,
            EntityID: id,
            Entity: name,
            Name: f.Name,
            CodeName: f.Name,
            Type: 'nvarchar',
            Sequence: idx + 1,
            IsPrimaryKey: f.Name === 'ID',
            IsNameField: f.Name === 'Name',
            IsVirtual: f.IsVirtual ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
        })),
    });
}

/** The template graph from the plan: EFP names read Entity Fields, Roles, and (through the virtual column) Entities. */
function buildGraph(): { provider: IMetadataProvider; byName: Map<string, EntityInfo> } {
    const entities = [
        makeEntity(ROLES_ID, 'MJ: Roles', []),
        makeEntity(ENTITIES_ID, 'MJ: Entities', []),
        makeEntity(ENTITY_FIELDS_ID, 'MJ: Entity Fields', [
            { Name: 'EntityID', RelatedEntityID: ENTITIES_ID, RelatedEntityNameFieldMap: 'Entity' },
            { Name: 'Entity', IsVirtual: true },
        ]),
        makeEntity(EFP_ID, 'MJ: Entity Field Permissions', [
            { Name: 'EntityFieldID', RelatedEntityID: ENTITY_FIELDS_ID },
            { Name: 'RoleID', RelatedEntityID: ROLES_ID },
        ], '{EntityFieldID.Entity}.{EntityFieldID.Name} · {RoleID}'),
        // Inlines the EFP template through its FK name column.
        makeEntity(AUDIT_NOTES_ID, 'Audit Notes', [
            { Name: 'PermissionID', RelatedEntityID: EFP_ID, RelatedEntityNameFieldMap: 'Permission' },
            { Name: 'Permission', IsVirtual: true },
        ]),
        // FK to Roles with a name column, but Roles has no template: a Roles save already
        // reaches it through the ordinary entity invalidation rules, not this cascade.
        makeEntity(ROLE_GRANTS_ID, 'Role Grants', [
            { Name: 'RoleID', RelatedEntityID: ROLES_ID, RelatedEntityNameFieldMap: 'Role' },
            { Name: 'Role', IsVirtual: true },
        ]),
        // FK to the template entity without a name column: its view shows no derived name.
        makeEntity(PERMISSION_LOGS_ID, 'Permission Logs', [
            { Name: 'PermissionID', RelatedEntityID: EFP_ID },
        ]),
        makeEntity(ACCOUNTS_ID, 'Accounts', []),
    ];
    const byName = new Map(entities.map(e => [e.Name.toLowerCase(), e]));
    const byID = new Map(entities.map(e => [e.ID.toLowerCase(), e]));
    const provider = {
        Entities: entities,
        EntityByID: (id: string) => byID.get(id.trim().toLowerCase()),
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        RowLevelSecurityFilters: [],
    } as unknown as IMetadataProvider;
    for (const e of entities) {
        e.SetOwningProvider(provider);
    }
    return { provider, byName };
}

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

const SLOT_ENTITIES = ['MJ: Entity Field Permissions', 'Audit Notes', 'Role Grants', 'Permission Logs', 'Accounts', 'MJ: Entity Fields'];
/** What a change to a source of the EFP template leaves cached. */
const AFTER_SOURCE_CHANGE = ['Role Grants', 'Permission Logs', 'Accounts', 'MJ: Entity Fields'];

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

describe.each(STORES)('LocalCacheManager record-name template cascade — $Label', ({ Create }) => {
    let manager: LocalCacheManager;
    let storage: ILocalStorageProvider;
    let provider: IMetadataProvider;
    let byName: Map<string, EntityInfo>;
    const owner = { name: 'provider' };

    function info(name: string): EntityInfo {
        const found = byName.get(name.toLowerCase());
        if (!found) throw new Error(`fixture entity ${name} missing`);
        return found;
    }

    async function seedSlots(target: LocalCacheManager): Promise<void> {
        for (const name of SLOT_ENTITIES) {
            const params = { EntityName: name } as RunViewParams;
            await target.SetRunViewResult(slotOf(name), params, [{ ID: '1', Name: `${name} row` }], '', undefined, undefined, provider);
        }
    }

    async function cachedSlots(): Promise<string[]> {
        const keys = await storage.GetCategoryKeys!(CacheCategory.RunViewCache);
        return SLOT_ENTITIES.filter(name => keys.includes(slotOf(name)));
    }

    beforeEach(async () => {
        ({ provider, byName } = buildGraph());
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

    it('a saved source entity invalidates the dependent template entity and its inlining referrers', async () => {
        await (manager as unknown as Internal).HandleBaseEntityEvent(localEvent(info('MJ: Roles'), 'save', owner));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a deleted source entity does the same', async () => {
        await (manager as unknown as Internal).HandleBaseEntityEvent(localEvent(info('MJ: Roles'), 'delete', owner));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('renaming an MJ: Entities row invalidates MJ: Entity Field Permissions through the virtual-column provenance edge', async () => {
        await (manager as unknown as Internal).HandleBaseEntityEvent(localEvent(info('MJ: Entities'), 'save', owner));

        expect(await cachedSlots()).not.toContain('MJ: Entity Field Permissions');
        expect(await cachedSlots()).not.toContain('Audit Notes');
        expect(await cachedSlots()).toContain('Accounts');
    });

    it('a save of the template entity itself invalidates the referrers that inline its name', async () => {
        await (manager as unknown as Internal).HandleBaseEntityEvent(localEvent(info('MJ: Entity Field Permissions'), 'save', owner));

        expect(await cachedSlots()).not.toContain('Audit Notes');
        expect(await cachedSlots()).toEqual(expect.arrayContaining(['Role Grants', 'Permission Logs', 'Accounts', 'MJ: Entity Fields']));
    });

    it('a save of an entity no template reads leaves other slots alone', async () => {
        await (manager as unknown as Internal).HandleBaseEntityEvent(localEvent(info('Accounts'), 'save', owner));

        expect(await cachedSlots()).toEqual(SLOT_ENTITIES);
    });

    it('a remote-invalidate for a source entity runs the same cascade through HandleRemoteInvalidateEvent', async () => {
        await (manager as unknown as Internal).HandleRemoteInvalidateEvent(remoteEvent('MJ: Roles', provider));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a remote-invalidate raised on the event bus reaches the cascade', async () => {
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: remoteEvent('MJ: Entities', provider),
        });
        await settle();

        expect(await cachedSlots()).not.toContain('MJ: Entity Field Permissions');
        expect(await cachedSlots()).not.toContain('Audit Notes');
    });

    it('a batch of saves runs the cascade when it closes', async () => {
        manager.BeginEntityEventBatch(owner);
        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            component: null,
            args: localEvent(info('MJ: Roles'), 'save', owner),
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
            args: localEvent(info('MJ: Roles'), 'save', owner),
        });
        await settle();

        await manager.EndEntityEventBatch(owner, false);

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });

    it('a manager that did not write the slots (another process, or after a restart) still finds and removes them', async () => {
        resetManager();
        const fresh = LocalCacheManager.Instance;
        await fresh.Initialize(storage);

        await (fresh as unknown as Internal).HandleRemoteInvalidateEvent(remoteEvent('MJ: Roles', provider));

        expect(await cachedSlots()).toEqual(AFTER_SOURCE_CHANGE);
    });
});
