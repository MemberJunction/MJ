import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    ClearAllDataHooks,
    CompositeKey,
    EntityInfo,
    EntityTransactionScope,
    IMetadataProvider,
    Metadata,
    ProviderBase,
    ProviderType,
    RegisterDataHook,
    UserInfo,
} from '../index';

const FULL_ROLE_ID = '33333333-3333-3333-3333-333333333333';
const NO_DELETE_ROLE_ID = '44444444-4444-4444-4444-444444444444';

const OVERLAP_PARENT_ID = 'bbbb0001-0000-0000-0000-000000000001';
const OVERLAP_CHILD_A_ID = 'bbbb0002-0000-0000-0000-000000000002';
const OVERLAP_CHILD_B_ID = 'bbbb0003-0000-0000-0000-000000000003';

const DISJOINT_PARENT_ID = 'cccc0001-0000-0000-0000-000000000001';
const DISJOINT_CHILD_A_ID = 'cccc0002-0000-0000-0000-000000000002';
const DISJOINT_CHILD_B_ID = 'cccc0003-0000-0000-0000-000000000003';
const TYPE_LOOKUP_ID = 'dddd0001-0000-0000-0000-000000000001';

class CascadeTestEntity extends BaseEntity {
    public SetTestParentEntity(parent: BaseEntity | null): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
    }
    public SetTestParentFieldNames(names: Set<string>): void {
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames = names;
    }
    public SetTestEverSaved(val: boolean): void {
        (this as unknown as { _everSaved: boolean })._everSaved = val;
    }
    public SetTestChildDiscoveryDone(val: boolean): void {
        (this as unknown as { _childEntityDiscoveryDone: boolean })._childEntityDiscoveryDone = val;
    }
}

function makeUser(id: string, roleId: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        FirstName: id,
        LastName: 'User',
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: roleId, RoleName: id }],
    });
}

let fullUser: UserInfo;
let noDeleteUser: UserInfo;
let overlapParentInfo: EntityInfo;
let overlapChildAInfo: EntityInfo;
let overlapChildBInfo: EntityInfo;
let disjointParentInfo: EntityInfo;
let disjointChildAInfo: EntityInfo;
let disjointChildBInfo: EntityInfo;
let typeLookupInfo: EntityInfo;
let allEntities: EntityInfo[];

beforeAll(() => {
    fullUser = makeUser('u-full', FULL_ROLE_ID);
    noDeleteUser = makeUser('u-nodelete', NO_DELETE_ROLE_ID);

    overlapParentInfo = new EntityInfo({
        ID: OVERLAP_PARENT_ID,
        Name: 'People',
        SchemaName: 'dbo',
        BaseTable: 'Person',
        BaseView: 'vwPeople',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowMultipleSubtypes: true,
        CascadeDeletes: true,
        Permissions: [
            { EntityID: OVERLAP_PARENT_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: OVERLAP_PARENT_ID, RoleID: NO_DELETE_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false },
        ],
        Fields: [
            { ID: 'op-id', EntityID: OVERLAP_PARENT_ID, Sequence: 1, Name: 'ID', Entity: 'People', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'op-name', EntityID: OVERLAP_PARENT_ID, Sequence: 2, Name: 'Name', Entity: 'People', Type: 'nvarchar' },
        ],
    });

    overlapChildAInfo = new EntityInfo({
        ID: OVERLAP_CHILD_A_ID,
        Name: 'PersonMembers',
        SchemaName: 'dbo',
        BaseTable: 'PersonMember',
        BaseView: 'vwPersonMembers',
        ParentID: OVERLAP_PARENT_ID,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: [
            { EntityID: OVERLAP_CHILD_A_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: OVERLAP_CHILD_A_ID, RoleID: NO_DELETE_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'oca-id', EntityID: OVERLAP_CHILD_A_ID, Sequence: 1, Name: 'ID', Entity: 'PersonMembers', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'oca-tier', EntityID: OVERLAP_CHILD_A_ID, Sequence: 2, Name: 'Tier', Entity: 'PersonMembers', Type: 'nvarchar' },
        ],
    });

    overlapChildBInfo = new EntityInfo({
        ID: OVERLAP_CHILD_B_ID,
        Name: 'PersonVolunteers',
        SchemaName: 'dbo',
        BaseTable: 'PersonVolunteer',
        BaseView: 'vwPersonVolunteers',
        ParentID: OVERLAP_PARENT_ID,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: [
            { EntityID: OVERLAP_CHILD_B_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: OVERLAP_CHILD_B_ID, RoleID: NO_DELETE_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'ocb-id', EntityID: OVERLAP_CHILD_B_ID, Sequence: 1, Name: 'ID', Entity: 'PersonVolunteers', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'ocb-area', EntityID: OVERLAP_CHILD_B_ID, Sequence: 2, Name: 'Area', Entity: 'PersonVolunteers', Type: 'nvarchar' },
        ],
    });

    typeLookupInfo = new EntityInfo({
        ID: TYPE_LOOKUP_ID,
        Name: 'AssetTypes',
        SchemaName: 'dbo',
        BaseTable: 'AssetType',
        BaseView: 'vwAssetTypes',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: [
            { EntityID: TYPE_LOOKUP_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'tl-id', EntityID: TYPE_LOOKUP_ID, Sequence: 1, Name: 'ID', Entity: 'AssetTypes', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'tl-target', EntityID: TYPE_LOOKUP_ID, Sequence: 2, Name: 'TargetEntityName', Entity: 'AssetTypes', Type: 'nvarchar', AllowUpdateAPI: true },
        ],
    });

    disjointParentInfo = new EntityInfo({
        ID: DISJOINT_PARENT_ID,
        Name: 'Assets',
        SchemaName: 'dbo',
        BaseTable: 'Asset',
        BaseView: 'vwAssets',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowMultipleSubtypes: false,
        CascadeDeletes: true,
        SubtypeSelector: JSON.stringify({ Path: 'AssetTypeID.TargetEntityName' }),
        Permissions: [
            { EntityID: DISJOINT_PARENT_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: DISJOINT_PARENT_ID, RoleID: NO_DELETE_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false },
        ],
        Fields: [
            { ID: 'dp-id', EntityID: DISJOINT_PARENT_ID, Sequence: 1, Name: 'ID', Entity: 'Assets', Type: 'uniqueidentifier', IsPrimaryKey: true },
            {
                ID: 'dp-type',
                EntityID: DISJOINT_PARENT_ID,
                Sequence: 2,
                Name: 'AssetTypeID',
                Entity: 'Assets',
                Type: 'uniqueidentifier',
                RelatedEntityID: TYPE_LOOKUP_ID,
                RelatedEntity: 'AssetTypes',
                RelatedEntityFieldName: 'ID',
            },
            { ID: 'dp-name', EntityID: DISJOINT_PARENT_ID, Sequence: 3, Name: 'Name', Entity: 'Assets', Type: 'nvarchar' },
        ],
    });

    disjointChildAInfo = new EntityInfo({
        ID: DISJOINT_CHILD_A_ID,
        Name: 'BookAssets',
        SchemaName: 'dbo',
        BaseTable: 'BookAsset',
        BaseView: 'vwBookAssets',
        ParentID: DISJOINT_PARENT_ID,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: [
            { EntityID: DISJOINT_CHILD_A_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'dca-id', EntityID: DISJOINT_CHILD_A_ID, Sequence: 1, Name: 'ID', Entity: 'BookAssets', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'dca-isbn', EntityID: DISJOINT_CHILD_A_ID, Sequence: 2, Name: 'ISBN', Entity: 'BookAssets', Type: 'nvarchar' },
        ],
    });

    disjointChildBInfo = new EntityInfo({
        ID: DISJOINT_CHILD_B_ID,
        Name: 'VideoAssets',
        SchemaName: 'dbo',
        BaseTable: 'VideoAsset',
        BaseView: 'vwVideoAssets',
        ParentID: DISJOINT_PARENT_ID,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Permissions: [
            { EntityID: DISJOINT_CHILD_B_ID, RoleID: FULL_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'dcb-id', EntityID: DISJOINT_CHILD_B_ID, Sequence: 1, Name: 'ID', Entity: 'VideoAssets', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'dcb-len', EntityID: DISJOINT_CHILD_B_ID, Sequence: 2, Name: 'DurationSeconds', Entity: 'VideoAssets', Type: 'int' },
        ],
    });

    allEntities = [
        overlapParentInfo,
        overlapChildAInfo,
        overlapChildBInfo,
        typeLookupInfo,
        disjointParentInfo,
        disjointChildAInfo,
        disjointChildBInfo,
    ];

    Metadata.Provider = {
        Entities: allEntities,
        EntityByName: (name: string) => allEntities.find(e => e.Name === name),
        CurrentUser: fullUser,
        ProviderType: ProviderType.Database,
    } as unknown as ProviderBase;
});

afterEach(() => {
    ClearAllDataHooks();
    BaseEntity.ClearSubtypeLookupCache();
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

function createTransactionalMockProvider(options: {
    childrenByParent?: Map<string, string[]>;
    failDeleteEntity?: string;
    runViewsImpl?: (params: unknown[]) => Promise<unknown[]>;
    loadImpl?: (entityInfo: EntityInfo, key: CompositeKey) => Promise<Record<string, unknown> | null>;
}) {
    const deletedEntities: string[] = [];
    const txEvents: string[] = [];
    let txDepth = 0;

    const provider = {
        ProviderType: ProviderType.Database,
        SupportsEntityTransactions: true,
        Entities: allEntities,
        EntityByName: (name: string) => allEntities.find(e => e.Name === name),
        CurrentUser: fullUser,
        SetCachedRecordName: () => undefined,
        async BeginEntityTransaction(): Promise<EntityTransactionScope> {
            txDepth++;
            const isOutermost = txDepth === 1;
            if (isOutermost) {
                txEvents.push('begin');
            }
            let settled = false;
            return {
                IsOutermost: isOutermost,
                async Commit() {
                    if (settled) return;
                    settled = true;
                    txDepth--;
                    if (isOutermost) {
                        txEvents.push('commit');
                    }
                },
                async Rollback() {
                    if (settled) return;
                    settled = true;
                    txDepth--;
                    if (isOutermost) {
                        txEvents.push('rollback');
                    }
                },
            };
        },
        async FindISAChildEntity(entityInfo: EntityInfo): Promise<{ ChildEntityName: string } | null> {
            const list = options.childrenByParent?.get(entityInfo.Name) ?? [];
            return list.length > 0 ? { ChildEntityName: list[0] } : null;
        },
        async FindISAChildEntities(entityInfo: EntityInfo): Promise<{ ChildEntityName: string }[]> {
            const list = options.childrenByParent?.get(entityInfo.Name) ?? [];
            return list.map(ChildEntityName => ({ ChildEntityName }));
        },
        async GetEntityObject<T extends BaseEntity>(entityName: string, user?: UserInfo): Promise<T> {
            const info = allEntities.find(e => e.Name === entityName)!;
            const instance = new CascadeTestEntity(info, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
            if (user) {
                instance.ContextCurrentUser = user;
            }
            if (info.ParentEntityInfo) {
                const parentInst = new CascadeTestEntity(info.ParentEntityInfo, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
                if (user) {
                    parentInst.ContextCurrentUser = user;
                }
                parentInst.SetTestEverSaved(true);
                parentInst.SetTestChildDiscoveryDone(true);
                instance.SetTestParentEntity(parentInst);
                instance.SetTestParentFieldNames(info.ParentEntityFieldNames);
            }
            instance.SetTestChildDiscoveryDone(true);
            return instance as unknown as T;
        },
        async Load(entity: BaseEntity, key: CompositeKey): Promise<Record<string, unknown> | null> {
            if (options.loadImpl) {
                return options.loadImpl(entity.EntityInfo, key);
            }
            return { ID: key.Values() };
        },
        async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
            return entity.GetAll();
        },
        async Delete(entity: BaseEntity): Promise<boolean> {
            if (options.failDeleteEntity === entity.EntityInfo.Name) {
                return false;
            }
            deletedEntities.push(entity.EntityInfo.Name);
            // Remove from simulated child list when a child is deleted
            for (const [, list] of options.childrenByParent ?? []) {
                const idx = list.indexOf(entity.EntityInfo.Name);
                if (idx >= 0) {
                    list.splice(idx, 1);
                }
            }
            return true;
        },
        RunViews: options.runViewsImpl ?? (async () => []),
    };

    return { provider, deletedEntities, txEvents };
}

describe('BaseEntity cascade delete ordering, atomicity, and disjoint subtype checks', () => {
    it('checks parent delete permissions and PreDelete hooks before discovering or deleting children', async () => {
        const childrenByParent = new Map<string, string[]>([
            ['People', ['PersonMembers', 'PersonVolunteers']],
        ]);
        const { provider, deletedEntities } = createTransactionalMockProvider({ childrenByParent });

        const parent = new CascadeTestEntity(overlapParentInfo, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        parent.ContextCurrentUser = noDeleteUser;
        await parent.LoadFromData({ ID: 'person-1', Name: 'Alex' });
        parent.SetTestEverSaved(true);
        parent.SetTestChildDiscoveryDone(true);

        const deletedDenied = await parent.Delete();
        expect(deletedDenied).toBe(false);
        expect(deletedEntities).toEqual([]);
        expect(childrenByParent.get('People')).toEqual(['PersonMembers', 'PersonVolunteers']);

        // Now use a user with Delete permission, but reject in PreDelete hook
        parent.ContextCurrentUser = fullUser;
        RegisterDataHook('PreDelete', () => 'Blocked by PreDelete hook');
        const deletedBlocked = await parent.Delete();
        expect(deletedBlocked).toBe(false);
        expect(deletedEntities).toEqual([]);
        expect(childrenByParent.get('People')).toEqual(['PersonMembers', 'PersonVolunteers']);
    });

    it('cascades all overlapping children and parent inside one transaction scope and rolls back on failure', async () => {
        // Success path: both overlapping children + parent deleted once inside a single transaction
        const childrenOk = new Map<string, string[]>([
            ['People', ['PersonMembers', 'PersonVolunteers']],
        ]);
        const okHarness = createTransactionalMockProvider({ childrenByParent: childrenOk });

        const parentOk = new CascadeTestEntity(overlapParentInfo, okHarness.provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        parentOk.ContextCurrentUser = fullUser;
        await parentOk.LoadFromData({ ID: 'person-2', Name: 'Jordan' });
        parentOk.SetTestEverSaved(true);
        parentOk.SetTestChildDiscoveryDone(true);

        expect(await parentOk.Delete()).toBe(true);
        expect(okHarness.deletedEntities).toEqual(['PersonMembers', 'PersonVolunteers', 'People']);
        expect(okHarness.txEvents).toEqual(['begin', 'commit']);

        // Failure path: second child delete fails -> entire transaction rolls back
        const childrenFail = new Map<string, string[]>([
            ['People', ['PersonMembers', 'PersonVolunteers']],
        ]);
        const failHarness = createTransactionalMockProvider({
            childrenByParent: childrenFail,
            failDeleteEntity: 'PersonVolunteers',
        });

        const parentFail = new CascadeTestEntity(overlapParentInfo, failHarness.provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        parentFail.ContextCurrentUser = fullUser;
        await parentFail.LoadFromData({ ID: 'person-3', Name: 'Sam' });
        parentFail.SetTestEverSaved(true);
        parentFail.SetTestChildDiscoveryDone(true);

        expect(await parentFail.Delete()).toBe(false);
        expect(failHarness.txEvents).toEqual(['begin', 'rollback']);
    });

    it('cascades disjoint child without double-deleting the parent', async () => {
        const children = new Map<string, string[]>([
            ['Assets', ['BookAssets']],
        ]);
        const { provider, deletedEntities, txEvents } = createTransactionalMockProvider({ childrenByParent: children });

        const parent = new CascadeTestEntity(disjointParentInfo, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        parent.ContextCurrentUser = fullUser;
        parent.SetTestChildDiscoveryDone(true);
        await parent.LoadFromData({ ID: 'asset-1', Name: 'Handbook' });
        parent.SetTestEverSaved(true);

        expect(await parent.Delete()).toBe(true);
        expect(deletedEntities).toEqual(['BookAssets', 'Assets']);
        expect(txEvents).toEqual(['begin', 'commit']);
    });

    it('treats unsuccessful disjoint subtype checks as non-passing and fails closed', async () => {
        const saveSpy = vi.fn().mockResolvedValue({ ID: 'asset-2', ISBN: '123' });
        const mockProvider = {
            ProviderType: ProviderType.Database,
            Entities: allEntities,
            EntityByName: (name: string) => allEntities.find(e => e.Name === name),
            CurrentUser: fullUser,
            Save: saveSpy,
            SetCachedRecordName: () => undefined,
            RunViews: vi.fn().mockResolvedValue([
                { Success: false, Results: [], ErrorMessage: 'query failed' },
            ]),
        };

        const child = new CascadeTestEntity(disjointChildAInfo, mockProvider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        child.ContextCurrentUser = fullUser;
        child.NewRecord();
        child.Set('ID', 'asset-2');
        child.Set('ISBN', '123');

        const saved = await child.Save();
        expect(saved).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();

        // Also check Tier-1 FindISAChildEntities detecting sibling conflict
        const tier1Provider = {
            ...mockProvider,
            FindISAChildEntities: vi.fn().mockResolvedValue([{ ChildEntityName: 'VideoAssets' }]),
        };
        const child2 = new CascadeTestEntity(disjointChildAInfo, tier1Provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        child2.ContextCurrentUser = fullUser;
        child2.NewRecord();
        child2.Set('ID', 'asset-3');
        child2.Set('ISBN', '456');

        expect(await child2.Save()).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it('does not cache transient lookup errors in subtype lookup cache and invalidates on type save', async () => {
        let shouldThrow = true;
        let currentTarget = 'BookAssets';
        let loadAttempts = 0;

        const { provider } = createTransactionalMockProvider({
            loadImpl: async (entityInfo) => {
                if (entityInfo.Name === 'AssetTypes') {
                    loadAttempts++;
                    if (shouldThrow) {
                        throw new Error('transient connection timeout');
                    }
                    return { ID: 'type-1', TargetEntityName: currentTarget };
                }
                return null;
            },
        });

        const asset = new CascadeTestEntity(disjointParentInfo, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        asset.ContextCurrentUser = fullUser;
        asset.NewRecord();
        asset.Set('AssetTypeID', 'type-1');

        // First call hits transient error -> returns null, must NOT be cached
        const first = await asset.ResolveSubtypeEntityName();
        expect(first).toBeNull();
        expect(loadAttempts).toBe(1);

        // Second call succeeds once transient error clears
        shouldThrow = false;
        const second = await asset.ResolveSubtypeEntityName();
        expect(second).toBe('BookAssets');
        expect(loadAttempts).toBe(2);

        // Updating and saving the AssetTypes record invalidates the cached lookup entry
        currentTarget = 'VideoAssets';
        const typeRow = new CascadeTestEntity(typeLookupInfo, provider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        typeRow.ContextCurrentUser = fullUser;
        await typeRow.LoadFromData({ ID: 'type-1', TargetEntityName: 'BookAssets' });
        typeRow.SetTestEverSaved(true);
        typeRow.Set('TargetEntityName', 'VideoAssets');
        expect(await typeRow.Save()).toBe(true);

        const third = await asset.ResolveSubtypeEntityName();
        expect(third).toBe('VideoAssets');
        expect(loadAttempts).toBe(3);
    });
});
