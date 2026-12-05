import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { DatabaseProviderBase } from '../generic/databaseProviderBase';
import { EntityInfo } from '../generic/entityInfo';
import { ProviderType } from '../generic/interfaces';
import type { UserInfo } from '../generic/securityInfo';

/**
 * Unit tests for #6805 PR 1 (P2, P3, P4):
 * - P2: Parent-delete protection (`BaseEntity.Delete` -> `CheckForChildRecords`) sees soft-deleted
 *       subtype rows via `FindISAChildEntity(..., { includeDeleted: true })` and blocks the delete.
 * - P3 (sibling check): Disjoint subtype creation (`BaseEntity.EnforceDisjointSubtype`) sees
 *       soft-deleted sibling rows via `FindISAChildEntities(..., { includeDeleted: true })` and throws.
 * - P3 (merge refusal): `DatabaseProviderBase.MergeRecords` sees soft-deleted subtype rows via
 *       `FindISAChildEntity(..., { includeDeleted: true })` and refuses the merge.
 * - P4 (regression): Normal subtype discovery during `Load()` does NOT pass `includeDeleted: true`,
 *       so soft-deleted subtype rows are not hydrated as live children.
 */

const USER = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as UserInfo;

function makeEntities() {
    const parentInfo = {
        ID: 'ent-parent',
        Name: 'People',
        SchemaName: 'crm',
        BaseTable: 'Person',
        BaseView: 'vwPeople',
        DeleteType: 'Soft',
        AllowDeleteAPI: true,
        AllowRecordMerge: true,
        AllowMultipleSubtypes: false,
        CascadeDeletes: false,
        IsParentType: true,
        IsChildType: false,
        ParentID: null,
        ParentEntityInfo: null,
        ParentChain: [],
        PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { Name: 'ID', CodeName: 'ID', IsPrimaryKey: true },
        Fields: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        ChildEntities: [] as EntityInfo[],
        GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
    } as unknown as EntityInfo;

    const childA = {
        ID: 'ent-child-a',
        Name: 'Sales Contacts',
        SchemaName: 'crm',
        BaseTable: 'SalesContact',
        BaseView: 'vwSalesContacts',
        DeleteType: 'Soft',
        AllowDeleteAPI: true,
        IsParentType: false,
        IsChildType: true,
        ParentID: 'ent-parent',
        ParentEntityInfo: parentInfo,
        ParentChain: [parentInfo],
        PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { Name: 'ID', CodeName: 'ID', IsPrimaryKey: true },
        Fields: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        ChildEntities: [],
        GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
    } as unknown as EntityInfo;

    const childB = {
        ID: 'ent-child-b',
        Name: 'Members',
        SchemaName: 'crm',
        BaseTable: 'Member',
        BaseView: 'vwMembers',
        DeleteType: 'Soft',
        AllowDeleteAPI: true,
        IsParentType: false,
        IsChildType: true,
        ParentID: 'ent-parent',
        ParentEntityInfo: parentInfo,
        ParentChain: [parentInfo],
        PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { Name: 'ID', CodeName: 'ID', IsPrimaryKey: true },
        Fields: [{ Name: 'ID', CodeName: 'ID', IsPrimaryKey: true }],
        ChildEntities: [],
        GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
    } as unknown as EntityInfo;

    (parentInfo as unknown as { ChildEntities: EntityInfo[] }).ChildEntities = [childA, childB];
    return { parentInfo, childA, childB };
}

describe('IS-A child lookups see soft-deleted subtype rows (#6805 PR 1)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('P2: CheckForChildRecords passes includeDeleted: true so parent-delete protection sees soft-deleted subtypes', async () => {
        const { parentInfo } = makeEntities();
        // Simulated DB: child row is soft-deleted, so BaseView (includeDeleted=false) returns null,
        // while BaseTable (includeDeleted=true) returns 'Sales Contacts'.
        const findOne = vi.fn(async (_ei, _pk, _u, opts?: { includeDeleted?: boolean }) =>
            opts?.includeDeleted ? { ChildEntityName: 'Sales Contacts' } : null
        );
        const mockProvider = {
            ProviderType: ProviderType.Database,
            FindISAChildEntity: findOne,
        };

        const entity = Object.create(BaseEntity.prototype) as Record<string, unknown>;
        entity._EntityInfo = parentInfo;
        entity._contextCurrentUser = USER;
        Object.defineProperty(entity, 'EntityInfo', { get: () => parentInfo });
        Object.defineProperty(entity, 'PrimaryKey', { get: () => CompositeKey.FromID('pk-1') });
        Object.defineProperty(entity, 'ProviderToUse', { get: () => mockProvider });

        const check = await (entity.CheckForChildRecords as (opts?: { includeDeleted?: boolean }) => Promise<{ HasChildren: boolean; ChildEntityName: string }>)({
            includeDeleted: true,
        });
        expect(findOne).toHaveBeenCalledWith(parentInfo, 'pk-1', USER, { includeDeleted: true });
        expect(check).toEqual({ HasChildren: true, ChildEntityName: 'Sales Contacts' });
    });

    it('P3 (sibling check): EnforceDisjointSubtype sees soft-deleted sibling rows and throws', async () => {
        const { parentInfo, childB } = makeEntities();
        // Sales Contacts is soft-deleted -> only visible when includeDeleted: true
        const findMany = vi.fn(async (_ei, _pk, _u, opts?: { includeDeleted?: boolean }) =>
            opts?.includeDeleted ? [{ ChildEntityName: 'Sales Contacts' }] : []
        );
        const mockProvider = {
            ProviderType: ProviderType.Database,
            FindISAChildEntities: findMany,
        };

        const entity = Object.create(BaseEntity.prototype) as Record<string, unknown>;
        entity._EntityInfo = childB;
        entity._contextCurrentUser = USER;
        Object.defineProperty(entity, 'EntityInfo', { get: () => childB });
        Object.defineProperty(entity, 'PrimaryKey', { get: () => CompositeKey.FromID('pk-1') });
        Object.defineProperty(entity, 'ProviderToUse', { get: () => mockProvider });

        await expect(
            (entity.EnforceDisjointSubtype as () => Promise<void>)()
        ).rejects.toThrow(/already exists as Sales Contacts/);
        expect(findMany).toHaveBeenCalledWith(parentInfo, 'pk-1', USER, { includeDeleted: true });
    });

    it('P3 (merge refusal): DatabaseProviderBase.MergeRecords sees soft-deleted subtype rows and refuses merge', async () => {
        const { parentInfo } = makeEntities();
        const findOne = vi.fn(async (_ei, _pk, _u, opts?: { includeDeleted?: boolean }) =>
            opts?.includeDeleted ? { ChildEntityName: 'Sales Contacts' } : null
        );

        const fakeProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            EntityByName: (name: string) => EntityInfo | undefined;
            FindISAChildEntity: typeof findOne;
        };
        fakeProvider.EntityByName = (name: string) => (name === 'People' ? parentInfo : undefined);
        fakeProvider.FindISAChildEntity = findOne;

        await expect(
            fakeProvider.MergeRecords(
                {
                    EntityName: 'People',
                    SurvivingRecordCompositeKey: CompositeKey.FromID('pk-survivor'),
                    RecordsToMerge: [CompositeKey.FromID('pk-loser')],
                },
                USER
            )
        ).rejects.toThrow(/has a Sales Contacts subtype row; merging records another entity extends is not supported yet/);
        expect(findOne).toHaveBeenCalledWith(parentInfo, 'pk-survivor', USER, { includeDeleted: true });
    });

    it('P4 (regression): discoverChildEntityName (normal Load) does NOT pass includeDeleted: true', async () => {
        const { parentInfo } = makeEntities();
        const findOne = vi.fn(async (_ei, _pk, _u, opts?: { includeDeleted?: boolean }) =>
            opts?.includeDeleted ? { ChildEntityName: 'Sales Contacts' } : null
        );
        const mockProvider = {
            ProviderType: ProviderType.Database,
            FindISAChildEntity: findOne,
        };

        const entity = Object.create(BaseEntity.prototype) as Record<string, unknown>;
        entity._EntityInfo = parentInfo;
        entity._contextCurrentUser = USER;
        Object.defineProperty(entity, 'EntityInfo', { get: () => parentInfo });
        Object.defineProperty(entity, 'PrimaryKey', { get: () => CompositeKey.FromID('pk-1') });
        Object.defineProperty(entity, 'ProviderToUse', { get: () => mockProvider });

        const found = await (entity.discoverChildEntityName as () => Promise<string | null>)();
        expect(found).toBeNull();
        expect(findOne).toHaveBeenCalledWith(parentInfo, 'pk-1', USER);
    });
});
