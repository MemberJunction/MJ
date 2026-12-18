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
        CascadeDeletes: false,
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

    it('role-model parent Delete cascades down to all live overlapping children in one transaction (bottom-up order)', async () => {
        const deletedEntities: string[] = [];
        const txnLog: string[] = [];
        const id = '11111111-1111-1111-1111-111111111111';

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

    it('role-model parent Delete rolls back atomically when a child lacks Delete permission (no permission bypass)', async () => {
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

    it('RequireResolvedSubtype refuses saving a bare parent when no subtype resolves, and allows ValidateRequiredSubtype override', async () => {
        const provider = {
            ProviderType: ProviderType.Database,
            CurrentUser: user,
            Entities: [productInfo, meetingInfo, publicationInfo],
            Save: vi.fn().mockResolvedValue({ ID: '33333333-3333-3333-3333-333333333333' }),
        };

        const product = new TestISAEntity(productInfo, provider as unknown as IEntityDataProvider);
        product.ContextCurrentUser = user;
        product.NewRecord();
        product.Set('ID', '33333333-3333-3333-3333-333333333333');
        vi.spyOn(product, 'ResolveSubtypeEntityName').mockResolvedValue(null);

        const refused = await product.Save();
        expect(refused).toBe(false);
        expect(provider.Save).not.toHaveBeenCalled();
        expect(product.LatestResult?.Message).toMatch(/RequireResolvedSubtype/i);

        // Subclass override permits custom rule
        product.OverrideValidateRequiredSubtype = () => true;
        const allowed = await product.Save();
        expect(allowed).toBe(true);
        expect(provider.Save).toHaveBeenCalledTimes(1);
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
