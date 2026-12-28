import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import {
    ProviderType,
    type IEntityDataProvider,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '../generic/interfaces';
import { RLSSessionContext } from '../generic/rlsSessionIdentity';
import { UserInfo } from '../generic/securityInfo';
import { TransformSimpleObjectToEntityObject } from '../generic/util';
import { WellKnownUserSource } from '../generic/wellKnownUserSource';
import {
    ADMIN_ROLE_ID,
    BuildLoadHintEntities,
    InMemoryISAStore,
    LIMITED_ROLE_ID,
    LoadHintTestProvider,
    MakeLoadHintUser,
} from './mocks/ISALoadHintFixture';

class TestISAEntity extends BaseEntity {
    public OverrideValidateRequiredSubtype?: (resolved: string | null) => boolean | Promise<boolean>;

    protected override ValidateRequiredSubtype(resolvedSubtype: string | null): boolean | Promise<boolean> {
        if (this.OverrideValidateRequiredSubtype) {
            return this.OverrideValidateRequiredSubtype(resolvedSubtype);
        }
        return super.ValidateRequiredSubtype(resolvedSubtype);
    }
}

function makeEntityInfo(opts: {
    id: string;
    name: string;
    baseTable: string;
    baseView: string;
    parentId?: string | null;
    deleteType?: 'Hard' | 'Soft';
    cascadeDeletes?: boolean;
    allowMultipleSubtypes?: boolean;
    subtypeSelector?: string | null;
    canDelete?: boolean;
    extraFields?: Array<{ Name: string; Type?: string; RelatedEntityID?: string }>;
}): EntityInfo {
    const fields: Array<Record<string, unknown>> = [
        {
            ID: `${opts.id}-pk`,
            Name: 'ID',
            Sequence: 1,
            Type: 'uniqueidentifier',
            IsPrimaryKey: true,
            IsVirtual: false,
            AllowsNull: false,
            AllowUpdateAPI: false,
            AutoIncrement: false,
            DefaultValue: '',
        },
        ...(opts.extraFields ?? []).map((f, idx) => ({
            ID: `${opts.id}-f-${idx}`,
            Name: f.Name,
            Sequence: idx + 2,
            Type: f.Type ?? 'nvarchar',
            Length: 100,
            IsPrimaryKey: false,
            IsVirtual: false,
            AllowsNull: true,
            AllowUpdateAPI: true,
            AutoIncrement: false,
            DefaultValue: '',
            RelatedEntityID: f.RelatedEntityID ?? null,
        })),
    ];
    return new EntityInfo({
        ID: opts.id,
        Name: opts.name,
        SchemaName: 'dbo',
        BaseTable: opts.baseTable,
        BaseTableCodeName: opts.baseTable,
        BaseView: opts.baseView,
        BaseViewGenerated: true,
        ParentID: opts.parentId ?? null,
        DeleteType: opts.deleteType ?? 'Soft',
        CascadeDeletes: opts.cascadeDeletes ?? false,
        AllowMultipleSubtypes: opts.allowMultipleSubtypes ?? false,
        SubtypeSelector: opts.subtypeSelector ?? null,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityPermissions: [
            {
                ID: `${opts.id}-perm`,
                EntityID: opts.id,
                RoleID: 'role-1',
                Type: 'Allow',
                CanCreate: true,
                CanRead: true,
                CanUpdate: true,
                CanDelete: opts.canDelete ?? true,
            },
        ],
        EntityFields: fields,
    });
}

function makeUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'user-1',
        Name: 'Tester',
        Email: 'tester@example.com',
        FirstName: 'Test',
        LastName: 'User',
        IsActive: true,
        UserRoles: [{ UserID: 'user-1', RoleID: 'role-1', Role: 'UI' }],
    });
}

describe('IS-A role-model cascade, RequireResolvedSubtype & unreadable-child handling (#6805 PR 1)', () => {
    let personInfo: EntityInfo;
    let memberInfo: EntityInfo;
    let volunteerInfo: EntityInfo;
    let productInfo: EntityInfo;
    let meetingInfo: EntityInfo;
    let publicationInfo: EntityInfo;
    let user: UserInfo;

    beforeEach(() => {
        user = makeUser();
        personInfo = makeEntityInfo({
            id: 'ent-person',
            name: 'People',
            baseTable: 'Person',
            baseView: 'vwPeople',
            deleteType: 'Soft',
            allowMultipleSubtypes: true,
        });
        memberInfo = makeEntityInfo({
            id: 'ent-member',
            name: 'Members',
            baseTable: 'Member',
            baseView: 'vwMembers',
            parentId: 'ent-person',
            deleteType: 'Soft',
        });
        volunteerInfo = makeEntityInfo({
            id: 'ent-volunteer',
            name: 'Volunteers',
            baseTable: 'Volunteer',
            baseView: 'vwVolunteers',
            parentId: 'ent-person',
            deleteType: 'Soft',
        });
        productInfo = makeEntityInfo({
            id: 'ent-product',
            name: 'Products',
            baseTable: 'Product',
            baseView: 'vwProducts',
            deleteType: 'Soft',
            allowMultipleSubtypes: false,
            subtypeSelector: JSON.stringify({
                Path: 'ProductTypeID.ExtensionEntity',
                AutoEnsureOnSave: true,
                RequireResolvedSubtype: true,
            }),
            extraFields: [{ Name: 'ProductTypeID', Type: 'uniqueidentifier' }],
        });
        meetingInfo = makeEntityInfo({
            id: 'ent-meeting',
            name: 'Meetings',
            baseTable: 'Meeting',
            baseView: 'vwMeetings',
            parentId: 'ent-product',
            deleteType: 'Soft',
        });
        publicationInfo = makeEntityInfo({
            id: 'ent-publication',
            name: 'Publications',
            baseTable: 'Publication',
            baseView: 'vwPublications',
            parentId: 'ent-product',
            deleteType: 'Soft',
        });

        Metadata.Provider = {
            Entities: [personInfo, memberInfo, volunteerInfo, productInfo, meetingInfo, publicationInfo],
            CurrentUser: user,
        } as unknown as ProviderBase;
    });

    afterEach(() => {
        Metadata.Provider = null as unknown as ProviderBase;
        vi.restoreAllMocks();
    });

    it('EntityInfo.SubtypeSelectorConfig parses RequireResolvedSubtype boolean and rejects non-booleans', () => {
        expect(productInfo.SubtypeSelectorConfig?.RequireResolvedSubtype).toBe(true);

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        productInfo.SubtypeSelector = JSON.stringify({ Path: 'ProductTypeID.ExtensionEntity', RequireResolvedSubtype: 'yes' });
        expect(productInfo.SubtypeSelectorConfig?.RequireResolvedSubtype).toBe(false);
        errSpy.mockRestore();
    });

    it('role-model parent Delete refuses when CascadeDeletes is false and live children exist (no transaction opened)', async () => {
        const id = '00000000-0000-0000-0000-000000000001';
        personInfo.CascadeDeletes = false;

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, volunteerInfo],
            BeginEntityTransaction: vi.fn(),
            FindISAChildEntities: vi.fn().mockResolvedValue([
                { ChildEntityName: 'Members' },
                { ChildEntityName: 'Volunteers' },
            ]),
            Delete: vi.fn().mockResolvedValue(true),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        const ok = await person.Delete();

        expect(ok).toBe(false);
        expect(provider.BeginEntityTransaction).not.toHaveBeenCalled();
        expect(provider.Delete).not.toHaveBeenCalled();
        expect(person.LatestResult?.Message).toContain('it is referenced as a Members, Volunteers record');
        expect(person.LatestResult?.Message).toContain('enable CascadeDeletes on the People entity');
    });

    it('role-model parent Delete cascades down to all live overlapping children in one transaction when CascadeDeletes is true (bottom-up order)', async () => {
        const deletedEntities: string[] = [];
        const txnLog: string[] = [];
        const id = '11111111-1111-1111-1111-111111111111';
        personInfo.CascadeDeletes = true;

        const makeChild = (info: EntityInfo) => {
            const c = new TestISAEntity(info, provider as unknown as IEntityDataProvider);
            c.ContextCurrentUser = user;
            c.Set('ID', id);
            (c as unknown as { _everSaved: boolean })._everSaved = true;
            c.Fields.forEach(f => f.ResetOldValue());
            c.InnerLoad = vi.fn().mockResolvedValue(true);
            return c;
        };

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, volunteerInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockResolvedValue([
                { ChildEntityName: 'Members' },
                { ChildEntityName: 'Volunteers' },
            ]),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                return name === 'Members' ? makeChild(memberInfo) : makeChild(volunteerInfo);
            }),
            Delete: vi.fn().mockImplementation(async (e: BaseEntity) => {
                deletedEntities.push(e.EntityInfo.Name);
                return true;
            }),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        const ok = await person.Delete();

        expect(ok).toBe(true);
        expect(deletedEntities).toEqual(['Members', 'Volunteers', 'People']);
        expect(txnLog).toEqual(['begin', 'commit']);
    });

    it('overlapping parent with one child already linked in memory still discovers and cascades to remaining live siblings', async () => {
        const deletedEntities: string[] = [];
        const txnLog: string[] = [];
        const id = '11111111-1111-1111-1111-222222222222';
        personInfo.CascadeDeletes = true;

        const makeChild = (info: EntityInfo) => {
            const c = new TestISAEntity(info, provider as unknown as IEntityDataProvider);
            c.ContextCurrentUser = user;
            c.Set('ID', id);
            (c as unknown as { _everSaved: boolean })._everSaved = true;
            c.Fields.forEach(f => f.ResetOldValue());
            c.InnerLoad = vi.fn().mockResolvedValue(true);
            return c;
        };

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, volunteerInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockResolvedValue([
                { ChildEntityName: 'Members' },
                { ChildEntityName: 'Volunteers' },
            ]),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => makeChild(name === 'Members' ? memberInfo : volunteerInfo)),
            Delete: vi.fn().mockImplementation(async (e: BaseEntity) => {
                deletedEntities.push(e.EntityInfo.Name);
                return true;
            }),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        // Pre-link Members in memory; Volunteers must still be discovered and deleted (and Members not deleted twice)
        const linkedMember = makeChild(memberInfo);
        (person as unknown as { _childEntity: BaseEntity })._childEntity = linkedMember;

        const ok = await person.Delete();

        expect(ok).toBe(true);
        expect(provider.FindISAChildEntities).toHaveBeenCalledTimes(1);
        expect(deletedEntities).toEqual(['Members', 'Volunteers', 'People']);
        expect(txnLog).toEqual(['begin', 'commit']);
    });

    it('role-model parent Delete rolls back atomically when a discovered child fails InnerLoad (no silent skip)', async () => {
        const deletedEntities: string[] = [];
        const txnLog: string[] = [];
        const id = '22222222-2222-2222-2222-111111111111';
        personInfo.CascadeDeletes = true;

        const makeChild = (info: EntityInfo, loadResult: boolean) => {
            const c = new TestISAEntity(info, provider as unknown as IEntityDataProvider);
            c.ContextCurrentUser = user;
            c.Set('ID', id);
            (c as unknown as { _everSaved: boolean })._everSaved = true;
            c.Fields.forEach(f => f.ResetOldValue());
            c.InnerLoad = vi.fn().mockResolvedValue(loadResult);
            return c;
        };

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, volunteerInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockResolvedValue([
                { ChildEntityName: 'Members' },
                { ChildEntityName: 'Volunteers' },
            ]),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                return name === 'Members' ? makeChild(memberInfo, true) : makeChild(volunteerInfo, false);
            }),
            Delete: vi.fn().mockImplementation(async (e: BaseEntity) => {
                deletedEntities.push(e.EntityInfo.Name);
                return true;
            }),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        const ok = await person.Delete();

        expect(ok).toBe(false);
        expect(txnLog).toEqual(['begin', 'rollback']);
        expect(deletedEntities).not.toContain('People');
        expect(person.LatestResult?.Message).toContain('failed to load child record');
        expect(person.LatestResult?.Message).toContain('Volunteers');
    });

    it('role-model parent Delete rolls back atomically when a child lacks Delete permission (no permission bypass)', async () => {
        personInfo.CascadeDeletes = true;
        const restrictedVolunteerInfo = makeEntityInfo({
            id: 'ent-volunteer-denied',
            name: 'Volunteers',
            baseTable: 'Volunteer',
            baseView: 'vwVolunteers',
            parentId: 'ent-person',
            deleteType: 'Soft',
            canDelete: false,
        });
        Metadata.Provider = {
            Entities: [personInfo, memberInfo, restrictedVolunteerInfo],
            CurrentUser: user,
        } as unknown as ProviderBase;

        const deletedEntities: string[] = [];
        const txnLog: string[] = [];
        const id = '22222222-2222-2222-2222-222222222222';

        const makeChild = (info: EntityInfo) => {
            const c = new TestISAEntity(info, provider as unknown as IEntityDataProvider);
            c.ContextCurrentUser = user;
            c.Set('ID', id);
            (c as unknown as { _everSaved: boolean })._everSaved = true;
            c.Fields.forEach(f => f.ResetOldValue());
            c.InnerLoad = vi.fn().mockResolvedValue(true);
            return c;
        };

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, restrictedVolunteerInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockResolvedValue([
                { ChildEntityName: 'Members' },
                { ChildEntityName: 'Volunteers' },
            ]),
            GetEntityObject: vi.fn().mockImplementation(async (name: string) => {
                return name === 'Members' ? makeChild(memberInfo) : makeChild(restrictedVolunteerInfo);
            }),
            Delete: vi.fn().mockImplementation(async (e: BaseEntity) => {
                deletedEntities.push(e.EntityInfo.Name);
                return true;
            }),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        const ok = await person.Delete();

        expect(ok).toBe(false);
        expect(txnLog).toEqual(['begin', 'rollback']);
        expect(deletedEntities).not.toContain('People');
        expect(person.LatestResult?.Message).toContain('Volunteers');
    });

    it('RequireResolvedSubtype allows null-resolving bare parents by default, requires attachment when a subtype resolves, supports strict ValidateRequiredSubtype override, and cascades upward on direct child delete regardless of CascadeDeletes', async () => {
        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [productInfo, meetingInfo, publicationInfo],
            BeginEntityTransaction: vi.fn().mockResolvedValue({
                IsNested: false,
                Commit: vi.fn(),
                Rollback: vi.fn(),
            }),
            Save: vi.fn().mockResolvedValue({ ID: '33333333-3333-3333-3333-333333333333' }),
            Delete: vi.fn().mockResolvedValue(true),
        };

        // 1. Plain parent whose selector resolves to null (e.g. Chat Conversation) saves cleanly by default
        const bareProduct = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        bareProduct.ContextCurrentUser = user;
        bareProduct.NewRecord();
        bareProduct.Set('ID', '33333333-3333-3333-3333-333333333333');
        vi.spyOn(bareProduct, 'ResolveSubtypeEntityName').mockResolvedValue(null);

        expect(await bareProduct.Save()).toBe(true);
        expect(provider.Save).toHaveBeenCalledTimes(1);

        // 2. Strict subclass override can still forbid null-resolving parents
        const strictProduct = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        strictProduct.ContextCurrentUser = user;
        strictProduct.NewRecord();
        strictProduct.Set('ID', '33333333-3333-3333-3333-333333333339');
        vi.spyOn(strictProduct, 'ResolveSubtypeEntityName').mockResolvedValue(null);
        strictProduct.OverrideValidateRequiredSubtype = (resolved) => Boolean(resolved && resolved.trim().length > 0);
        expect(await strictProduct.Save()).toBe(false);
        expect(strictProduct.LatestResult?.Message).toMatch(/RequireResolvedSubtype/i);

        // 3. When selector resolves to a subtype entity without AutoEnsureOnSave and no child is attached, Save refuses
        productInfo.SubtypeSelector = JSON.stringify({
            Path: 'ProductTypeID.ExtensionEntity',
            AutoEnsureOnSave: false,
            RequireResolvedSubtype: true,
        });
        const unattached = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        unattached.ContextCurrentUser = user;
        unattached.NewRecord();
        unattached.Set('ID', '33333333-3333-3333-3333-333333333334');
        vi.spyOn(unattached, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');

        expect(await unattached.Save()).toBe(false);
        expect(unattached.LatestResult?.Message).toContain("requires subtype 'Meetings' to be attached");

        // 4. Direct child delete cascades upward to parent even when parent has CascadeDeletes = false
        productInfo.CascadeDeletes = false;
        const deletedNames: string[] = [];
        provider.Delete = vi.fn().mockImplementation(async (e: BaseEntity) => {
            deletedNames.push(e.EntityInfo.Name);
            return true;
        });

        const parentRec = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        parentRec.ContextCurrentUser = user;
        parentRec.Set('ID', '33333333-3333-3333-3333-333333333335');
        (parentRec as unknown as { _everSaved: boolean })._everSaved = true;

        const childRec = new TestISAEntity(meetingInfo, provider as unknown as IEntityDataProvider);
        childRec.ContextCurrentUser = user;
        childRec.Set('ID', '33333333-3333-3333-3333-333333333335');
        (childRec as unknown as { _everSaved: boolean })._everSaved = true;
        (childRec as unknown as { _parentEntity: BaseEntity })._parentEntity = parentRec;
        (parentRec as unknown as { _childEntity: BaseEntity })._childEntity = childRec;

        expect(await childRec.Delete()).toBe(true);
        expect(deletedNames).toEqual(['Meetings', 'Products']);
    });

    it('EnforceDisjointSubtype checks live siblings via FindISAChildEntities (one live subtype)', async () => {
        const findSpy = vi.fn().mockResolvedValue([{ ChildEntityName: 'Publications' }]);
        const provider = {
            ProviderType: ProviderType.Database,
            FindISAChildEntities: findSpy,
            CurrentUser: user,
        };

        const meeting = new TestISAEntity(meetingInfo, provider as unknown as IEntityDataProvider);
        meeting.ContextCurrentUser = user;
        meeting.Set('ID', '44444444-4444-4444-4444-444444444444');

        await expect(
            (meeting as unknown as { EnforceDisjointSubtype: () => Promise<void> }).EnforceDisjointSubtype()
        ).rejects.toThrow(/already exists as Publications/i);

        expect(findSpy).toHaveBeenCalledWith(productInfo, '44444444-4444-4444-4444-444444444444', user);
    });

    it('deleting a RequireResolvedSubtype disjoint parent cascades downward to its live child even when CascadeDeletes is false', async () => {
        productInfo.CascadeDeletes = false;
        const id = '55555555-5555-5555-5555-555555555555';
        const deletedEntities: string[] = [];
        const txnLog: string[] = [];

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [productInfo, meetingInfo, publicationInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockResolvedValue([{ ChildEntityName: 'Meetings' }]),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                const c = new TestISAEntity(meetingInfo, provider as unknown as IEntityDataProvider);
                c.ContextCurrentUser = user;
                c.Set('ID', id);
                (c as unknown as { _everSaved: boolean })._everSaved = true;
                c.Fields.forEach(f => f.ResetOldValue());
                c.InnerLoad = vi.fn().mockResolvedValue(true);
                return c;
            }),
            Delete: vi.fn().mockImplementation(async (e: BaseEntity) => {
                deletedEntities.push(e.EntityInfo.Name);
                return true;
            }),
        };

        const product = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        product.ContextCurrentUser = user;
        product.Set('ID', id);
        (product as unknown as { _everSaved: boolean })._everSaved = true;
        product.Fields.forEach(f => f.ResetOldValue());

        expect(await product.Delete()).toBe(true);
        expect(deletedEntities).toEqual(['Meetings', 'Products']);
        expect(txnLog).toEqual(['begin', 'commit']);
    });

    it('unsaved prospective _childEntity does not count as a live child on parent Delete and does not mask provider discovery', async () => {
        const id = '66666666-6666-6666-6666-666666666666';
        // Role-model disjoint parent (CascadeDeletes=false, no RequireResolvedSubtype)
        const bareParentInfo = makeEntityInfo({
            id: 'ent-role-parent',
            name: 'RoleParents',
            baseTable: 'RoleParent',
            baseView: 'vwRoleParents',
            deleteType: 'Soft',
            cascadeDeletes: false,
            allowMultipleSubtypes: false,
        });
        const bareChildInfo = makeEntityInfo({
            id: 'ent-role-child',
            name: 'RoleChildren',
            baseTable: 'RoleChild',
            baseView: 'vwRoleChildren',
            parentId: 'ent-role-parent',
            deleteType: 'Soft',
        });
        Metadata.Provider = {
            Entities: [bareParentInfo, bareChildInfo],
            CurrentUser: user,
        } as unknown as ProviderBase;

        const findManySpy = vi.fn().mockResolvedValue([]);
        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [bareParentInfo, bareChildInfo],
            FindISAChildEntities: findManySpy,
            Delete: vi.fn().mockResolvedValue(true),
        };

        const parent = new TestISAEntity(bareParentInfo, provider as unknown as IEntityDataProvider);
        parent.ContextCurrentUser = user;
        parent.Set('ID', id);
        (parent as unknown as { _everSaved: boolean })._everSaved = true;
        parent.Fields.forEach(f => f.ResetOldValue());

        // Attach an UNSAVED prospective child (_everSaved = false)
        const unsavedChild = new TestISAEntity(bareChildInfo, provider as unknown as IEntityDataProvider);
        unsavedChild.ContextCurrentUser = user;
        unsavedChild.Set('ID', id);
        (parent as unknown as { _childEntity: BaseEntity })._childEntity = unsavedChild;

        // Parent delete must succeed (unsaved child is NOT a live persisted child),
        // AND must still probe provider discovery to ensure no real saved child exists.
        expect(await parent.Delete()).toBe(true);
        expect(findManySpy).toHaveBeenCalledTimes(1);
        expect(provider.Delete).toHaveBeenCalledTimes(1);
    });

    it('cascade discovery uses System user inside RLSSessionContext so native RLS cannot hide live children, then enforces deleting user permissions on each child', async () => {
        personInfo.CascadeDeletes = true;
        const id = '77777777-7777-7777-7777-777777777777';
        const systemUser = new UserInfo(null, {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Name: 'System',
            Email: 'system@example.com',
            IsActive: true,
            UserRoles: [{ UserID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', RoleID: 'd372ee5d-e56d-472c-b2e7-3d26b81548c1', Role: 'System' }],
        });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        const discoveryCallUsers: Array<{ explicit?: string; ambient?: string }> = [];
        const loadedAsUsers: Array<string | undefined> = [];
        const txnLog: string[] = [];

        const provider = {
            ProviderType: ProviderType.Database,
            SupportsEntityTransactions: true,
            CurrentUser: user,
            Entities: [personInfo, memberInfo, volunteerInfo],
            BeginEntityTransaction: vi.fn().mockImplementation(async () => {
                txnLog.push('begin');
                return {
                    IsNested: false,
                    Commit: async () => { txnLog.push('commit'); },
                    Rollback: async () => { txnLog.push('rollback'); },
                };
            }),
            FindISAChildEntities: vi.fn().mockImplementation(async (_ei: EntityInfo, _pk: string, ctxUser?: UserInfo) => {
                discoveryCallUsers.push({
                    explicit: ctxUser?.ID,
                    ambient: RLSSessionContext.Instance.GetAmbientUser()?.ID,
                });
                // Simulate native RLS: only System user can see the hidden Volunteers child
                return ctxUser?.ID === systemUser.ID ? [{ ChildEntityName: 'Volunteers' }] : [];
            }),
            GetEntityObject: vi.fn().mockImplementation(async (_name: string, ctxUser?: UserInfo) => {
                loadedAsUsers.push(ctxUser?.ID);
                const c = new TestISAEntity(volunteerInfo, provider as unknown as IEntityDataProvider);
                c.ContextCurrentUser = ctxUser ?? user;
                c.Set('ID', id);
                (c as unknown as { _everSaved: boolean })._everSaved = true;
                // Deleting user cannot read Volunteers row under RLS -> InnerLoad returns false
                c.InnerLoad = vi.fn().mockResolvedValue(false);
                return c;
            }),
            Delete: vi.fn().mockResolvedValue(true),
        };

        const person = new TestISAEntity(personInfo, provider as unknown as IEntityDataProvider);
        person.ContextCurrentUser = user;
        person.Set('ID', id);
        (person as unknown as { _everSaved: boolean })._everSaved = true;
        person.Fields.forEach(f => f.ResetOldValue());

        expect(await person.Delete()).toBe(false);
        // Discovery ran as System user both explicitly and in ambient RLSSessionContext
        expect(discoveryCallUsers).toEqual([{ explicit: systemUser.ID, ambient: systemUser.ID }]);
        // Child was instantiated and loaded as the deleting user, NOT System
        expect(loadedAsUsers).toEqual([user.ID]);
        // Transaction rolled back and parent row was never deleted
        expect(txnLog).toEqual(['begin', 'rollback']);
        expect(provider.Delete).not.toHaveBeenCalled();
    });

    it('ChildAccessDenied sets HasUnreadableISAChild and prevents duplicate child attachment via EnsureISAChild, ReconcileISAChild, or Save', async () => {
        const id = '88888888-8888-8888-8888-888888888888';
        const provider = {
            ProviderType: ProviderType.Network,
            CurrentUser: user,
            Entities: [productInfo, meetingInfo, publicationInfo],
            FindISAChildEntity: vi.fn().mockResolvedValue({ ChildEntityName: '', ChildAccessDenied: true }),
            GetEntityObject: vi.fn(),
            Save: vi.fn().mockResolvedValue({ ID: id }),
        };

        const product = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        product.ContextCurrentUser = user;
        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');

        await product.LoadFromData({ ID: id, ProductTypeID: 'type-meeting' });
        expect(product.ISAChild).toBeNull();
        expect(product.HasUnreadableISAChild).toBe(true);

        // ReconcileISAChild returns null without attaching an unsaved duplicate child
        expect(await product.ReconcileISAChild()).toBeNull();
        expect(provider.GetEntityObject).not.toHaveBeenCalled();

        // Explicit EnsureISAChild stops cleanly with a clear error instead of attaching a duplicate
        await expect(product.EnsureISAChild('Meetings')).rejects.toThrow(/cannot read/i);

        // Saving parent fields without changing the selector succeeds without trying to insert a duplicate child
        expect(await product.Save()).toBe(true);
        expect(provider.GetEntityObject).not.toHaveBeenCalled();

        // Changing the subtype selector FK on a record with an unreadable child is refused cleanly
        product.Set('ProductTypeID', 'type-publication');
        expect(await product.Save()).toBe(false);
        expect(product.LatestResult?.Message).toMatch(/not readable by the current user/i);
    });

    it('InitializeChildEntity sets HasUnreadableISAChild when discovery finds a child name whose row load comes back empty', async () => {
        const id = '89999999-9999-9999-9999-999999999999';
        const provider = {
            ProviderType: ProviderType.Database,
            CurrentUser: user,
            Entities: [productInfo, meetingInfo, publicationInfo],
            FindISAChildEntity: vi.fn().mockResolvedValue({ ChildEntityName: 'Meetings' }),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                const child = new TestISAEntity(meetingInfo, provider as unknown as IEntityDataProvider);
                child.ContextCurrentUser = user;
                child.InnerLoad = vi.fn().mockResolvedValue(false);
                return child;
            }),
            Save: vi.fn().mockResolvedValue({ ID: id }),
        };

        const product = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        product.ContextCurrentUser = user;
        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');

        await product.LoadFromData({ ID: id, ProductTypeID: 'type-meeting' });
        expect(product.ISAChild).toBeNull();
        expect(product.HasUnreadableISAChild).toBe(true);
        // Saving parent fields succeeds without attempting to insert a duplicate child
        expect(await product.Save({ IgnoreDirtyState: true })).toBe(true);
        expect(provider.Save).toHaveBeenCalledTimes(1);
        expect(provider.GetEntityObject).toHaveBeenCalledTimes(1); // only the single load attempt during LoadFromData
    });
});

class RunViewSaveTestProvider extends LoadHintTestProvider {
    public readonly SavedEntities: Array<{ EntityName: string; IsSaved: boolean; ID: string }> = [];
    public readonly DiscoveryCalls: Array<{ EntityName: string; ExplicitUserID?: string; AmbientUserID?: string }> = [];
    public HideDiscoveryFromUserID: string | null = null;

    public override async FindISAChildEntity(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string } | null> {
        this.DiscoveryCalls.push({
            EntityName: entityInfo.Name,
            ExplicitUserID: contextUser?.ID,
            AmbientUserID: RLSSessionContext.Instance.GetAmbientUser()?.ID,
        });
        if (this.HideDiscoveryFromUserID && contextUser?.ID === this.HideDiscoveryFromUserID) {
            return null;
        }
        return super.FindISAChildEntity(entityInfo, recordPKValue);
    }

    public async RunViews<T = Record<string, unknown>>(
        params: RunViewParams[]
    ): Promise<RunViewResult<T>[]> {
        return params.map(p => {
            const info = this.EntityByName(p.EntityName);
            if (!info) {
                return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'Not found' };
            }
            const idMatch = p.ExtraFilter?.match(/'([^']+)'/g)?.map(s => s.slice(1, -1)) ?? [];
            const rows: Record<string, unknown>[] = [];
            for (const id of idMatch) {
                const row = this.Store.ViewRow(info, id);
                if (row) rows.push(row);
            }
            return {
                Success: true,
                Results: rows as unknown as T[],
                UserViewRunID: '',
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
            };
        });
    }

    public async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
        const id = String(entity.Get('ID'));
        // Enforce PK uniqueness in the store, just like a real database table
        if (!entity.IsSaved && this.Store.HasRow(entity.EntityInfo.Name, id)) {
            throw new Error(`Violation of PRIMARY KEY constraint on ${entity.EntityInfo.Name}: duplicate key '${id}'`);
        }
        this.SavedEntities.push({ EntityName: entity.EntityInfo.Name, IsSaved: entity.IsSaved, ID: id });
        const data = await entity.GetDataObject();
        this.Store.Insert(entity.EntityInfo.Name, { ...data, ID: id });
        return { ...data, ID: id };
    }
}

describe('RunView list-load & server RLS save protection (reconcileISAChainBeforeSave)', () => {
    const productId = 'a1000000-0000-0000-0000-000000000001';
    const meetingTypeId = 'a2000000-0000-0000-0000-000000000001';
    const pubTypeId = 'a2000000-0000-0000-0000-000000000002';

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function setupFixture(roleId: string): {
        provider: RunViewSaveTestProvider;
        store: InMemoryISAStore;
        user: UserInfo;
        productsInfo: EntityInfo;
    } {
        const entities = BuildLoadHintEntities({ MirrorParentFields: true });
        const productsInfo = entities.find(e => e.Name === 'Products')!;
        Object.defineProperty(productsInfo, 'SubtypeSelector', {
            value: JSON.stringify({
                Path: 'ProductTypeID.ProductExtensionEntity',
                UseForLoadedRecords: true,
                AutoEnsureOnSave: true,
                RequireResolvedSubtype: true,
            }),
            configurable: true,
        });
        const store = new InMemoryISAStore();
        store.Insert('Product Types', { ID: meetingTypeId, Name: 'Meeting', ProductExtensionEntity: 'Meetings' });
        store.Insert('Product Types', { ID: pubTypeId, Name: 'Publication', ProductExtensionEntity: 'Publications' });
        store.Insert('Products', { ID: productId, Name: 'Original Name', ProductTypeID: meetingTypeId });
        store.Insert('Meetings', { ID: productId, Venue: 'Room 101' });

        const user = MakeLoadHintUser(roleId);
        const provider = new RunViewSaveTestProvider(entities, store, user);
        Metadata.Provider = provider as unknown as IMetadataProvider;
        return { provider, store, user, productsInfo };
    }

    it('RunView list-loaded parent with row-filter hidden child saves parent rename without duplicate child insert', async () => {
        const { provider, store, user, productsInfo } = setupFixture(ADMIN_ROLE_ID);
        store.HideFromLoads('Meetings', productId);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);

        const row = store.ViewRow(productsInfo, productId)!;
        const [product] = await TransformSimpleObjectToEntityObject<BaseEntity>(
            provider as unknown as IMetadataProvider,
            'Products',
            [row],
            user
        );

        // List hydration ran discovery, saw no readable Meetings row, and left ISAChild null
        expect(product.ISAChild).toBeNull();
        expect(product.HasUnreadableISAChild).toBe(false);

        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');
        product.Set('Name', 'Renamed via RunView');

        expect(await product.Save()).toBe(true);
        expect(product.HasUnreadableISAChild).toBe(true);
        expect(provider.SavedEntities).toEqual([{ EntityName: 'Products', IsSaved: true, ID: productId }]);

        // Attempting to change the subtype selector FK is still refused cleanly
        product.Set('ProductTypeID', pubTypeId);
        expect(await product.Save()).toBe(false);
        expect(product.LatestResult?.Message).toMatch(/not readable by the current user/i);
    });

    it('RunView list-loaded parent where caller lacks CanRead on child saves parent rename cleanly without permission error or duplicate insert', async () => {
        const { provider, store, user, productsInfo } = setupFixture(LIMITED_ROLE_ID);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);

        const row = store.ViewRow(productsInfo, productId)!;
        const [product] = await TransformSimpleObjectToEntityObject<BaseEntity>(
            provider as unknown as IMetadataProvider,
            'Products',
            [row],
            user
        );

        expect(product.ISAChild).toBeNull();
        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');
        product.Set('Name', 'Renamed by Limited User');

        expect(await product.Save()).toBe(true);
        expect(product.HasUnreadableISAChild).toBe(true);
        expect(provider.SavedEntities).toEqual([{ EntityName: 'Products', IsSaved: true, ID: productId }]);

        // Attempting to change the subtype selector FK is refused cleanly
        product.Set('ProductTypeID', pubTypeId);
        expect(await product.Save()).toBe(false);
        expect(product.LatestResult?.Message).toMatch(/not readable by the current user/i);
    });

    it('server single-record Load() where DB RLS hides child re-runs save discovery as System inside RLSSessionContext and avoids duplicate insert', async () => {
        const { provider, store, user } = setupFixture(ADMIN_ROLE_ID);
        const systemUser = new UserInfo(null, {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Name: 'System',
            Email: 'system@example.com',
            IsActive: true,
            UserRoles: [{ UserID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', RoleID: ADMIN_ROLE_ID, Role: 'System' }],
        });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        // Simulate DB RLS hiding the Meetings row from caller during both Load() discovery and child InnerLoad()
        provider.HideDiscoveryFromUserID = user.ID;
        store.HideFromLoads('Meetings', productId);

        const product = await provider.LoadRecord('Products', productId, user);
        expect(product.ISAChild).toBeNull();
        expect(product.HasUnreadableISAChild).toBe(false);

        provider.DiscoveryCalls.length = 0;
        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue('Meetings');
        product.Set('Name', 'Renamed Under Server RLS');

        expect(await product.Save()).toBe(true);
        expect(product.HasUnreadableISAChild).toBe(true);
        expect(provider.DiscoveryCalls).toEqual([
            { EntityName: 'Products', ExplicitUserID: systemUser.ID, AmbientUserID: systemUser.ID },
        ]);
        expect(provider.SavedEntities).toEqual([{ EntityName: 'Products', IsSaved: true, ID: productId }]);
    });
});
