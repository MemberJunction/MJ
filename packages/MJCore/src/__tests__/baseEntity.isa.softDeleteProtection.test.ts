import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { ProviderType, type IEntityDataProvider } from '../generic/interfaces';
import { UserInfo } from '../generic/securityInfo';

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

describe('IS-A role-model cascade, RequireResolvedSubtype & HasSoftDeleteInHierarchy (#6805 PR 1)', () => {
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

    it('EntityInfo.HasSoftDeleteInHierarchy checks own DeleteType and every ancestor in ParentChain', () => {
        const hardRoot = makeEntityInfo({ id: 'h-root', name: 'HardRoot', baseTable: 'HardRoot', baseView: 'vwHardRoots', deleteType: 'Hard' });
        const hardMid = makeEntityInfo({ id: 'h-mid', name: 'HardMid', baseTable: 'HardMid', baseView: 'vwHardMids', parentId: 'h-root', deleteType: 'Hard' });
        const softRoot = makeEntityInfo({ id: 's-root', name: 'SoftRoot', baseTable: 'SoftRoot', baseView: 'vwSoftRoots', deleteType: 'Soft' });
        const hardMidUnderSoft = makeEntityInfo({ id: 's-mid', name: 'HardMidUnderSoft', baseTable: 'HardMidUnderSoft', baseView: 'vwHardMidUnderSoft', parentId: 's-root', deleteType: 'Hard' });
        const hardLeafUnderSoft = makeEntityInfo({ id: 's-leaf', name: 'HardLeafUnderSoft', baseTable: 'HardLeafUnderSoft', baseView: 'vwHardLeafUnderSoft', parentId: 's-mid', deleteType: 'Hard' });
        Metadata.Provider = {
            Entities: [hardRoot, hardMid, softRoot, hardMidUnderSoft, hardLeafUnderSoft],
            CurrentUser: user,
        } as unknown as ProviderBase;

        expect(hardRoot.HasSoftDeleteInHierarchy).toBe(false);
        expect(hardMid.HasSoftDeleteInHierarchy).toBe(false);
        expect(softRoot.HasSoftDeleteInHierarchy).toBe(true);
        expect(hardMidUnderSoft.HasSoftDeleteInHierarchy).toBe(true);
        expect(hardLeafUnderSoft.HasSoftDeleteInHierarchy).toBe(true);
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
});
