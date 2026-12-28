import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseEntity } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { ClearAllDataHooks, PostSaveHook, PreSaveHook, RegisterDataHook } from '../generic/dataHooks';
import { EntityInfo } from '../generic/entityInfo';
import { EntitySubtypeResolver } from '../generic/entitySubtypeResolver';
import {
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    ProviderConfigDataBase,
    ProviderType,
} from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

const ROLE_ID = 'role-isa-fixes-1';
const PROD_TYPE_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000001';
const PRODUCT_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000002';
const MEETING_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000003';
const WEBINAR_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000004';
const PUBLICATION_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000005';
const AUTO_PARENT_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000006';
const AUTO_CHILD_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000007';
const AUTO_CHILD_B_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000013';
const PERSON_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000008';
const MEMBER_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000009';
const VOLUNTEER_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000010';
const RESOLVER_PARENT_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000011';
const RESOLVER_CHILD_A_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000012';
const PRODUCT_LINE_ENTITY_ID = 'aaaa0001-0000-4000-8000-000000000014';

const TYPE_MEETING_ID = '10000000-0000-4000-8000-000000000001';
const TYPE_PUBLICATION_ID = '10000000-0000-4000-8000-000000000002';
const TYPE_NONE_ID = '10000000-0000-4000-8000-000000000003';

function makeUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-isa-fix';
    u.Name = 'ISA Tester';
    u.Email = 'isa@example.com';
    u.IsActive = true;
    const role = new UserRoleInfo({ UserID: 'user-isa-fix', RoleID: ROLE_ID, Role: 'Admin' });
    (u as unknown as Record<string, unknown>)['_UserRoles'] = [role];
    return u;
}

function buildMetadata(opts: {
    productCascadeDeletes?: boolean;
    onSubtypeChange?: 'Refuse' | 'Replace';
} = {}) {
    const onSubtypeChange = opts.onSubtypeChange ?? 'Replace';
    const entities = [
        {
            ID: PROD_TYPE_ENTITY_ID,
            Name: 'FixProductTypes',
            SchemaName: 'dbo',
            BaseTable: 'FixProductType',
            BaseView: 'vwFixProductTypes',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-pt-1', EntityID: PROD_TYPE_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-pt-2', EntityID: PROD_TYPE_ENTITY_ID, Name: 'ExtensionEntity', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: PROD_TYPE_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: PRODUCT_ENTITY_ID,
            Name: 'FixProducts',
            SchemaName: 'dbo',
            BaseTable: 'FixProduct',
            BaseView: 'vwFixProducts',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            CascadeDeletes: opts.productCascadeDeletes ?? false,
            AllowMultipleSubtypes: false,
            SubtypeSelector: JSON.stringify({
                Path: 'ProductTypeID.ExtensionEntity',
                AutoEnsureOnSave: true,
                OnSubtypeChange: onSubtypeChange,
            }),
            EntityFields: [
                { ID: 'f-p-1', EntityID: PRODUCT_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-p-2', EntityID: PRODUCT_ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true },
                {
                    ID: 'f-p-3',
                    EntityID: PRODUCT_ENTITY_ID,
                    Name: 'ProductTypeID',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: false,
                    Sequence: 3,
                    AllowsNull: true,
                    AllowUpdateAPI: true,
                    RelatedEntityID: PROD_TYPE_ENTITY_ID,
                    RelatedEntity: 'FixProductTypes',
                    RelatedEntityFieldName: 'ID',
                },
            ],
            EntityPermissions: [
                { EntityID: PRODUCT_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: PRODUCT_LINE_ENTITY_ID,
            Name: 'FixProductLines',
            SchemaName: 'dbo',
            BaseTable: 'FixProductLine',
            BaseView: 'vwFixProductLines',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-pl-1', EntityID: PRODUCT_LINE_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-pl-2', EntityID: PRODUCT_LINE_ENTITY_ID, Name: 'ProductID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true, RelatedEntityID: PRODUCT_ENTITY_ID, RelatedEntity: 'FixProducts', RelatedEntityFieldName: 'ID' },
                { ID: 'f-pl-3', EntityID: PRODUCT_LINE_ENTITY_ID, Name: 'Label', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: PRODUCT_LINE_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: MEETING_ENTITY_ID,
            Name: 'FixMeetings',
            ParentID: PRODUCT_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'FixMeeting',
            BaseView: 'vwFixMeetings',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowMultipleSubtypes: false,
            EntityFields: [
                { ID: 'f-m-1', EntityID: MEETING_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-m-2', EntityID: MEETING_ENTITY_ID, Name: 'Venue', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-m-3', EntityID: MEETING_ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-m-4', EntityID: MEETING_ENTITY_ID, Name: 'ProductTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, Sequence: 4, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: MEETING_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: WEBINAR_ENTITY_ID,
            Name: 'FixWebinars',
            ParentID: MEETING_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'FixWebinar',
            BaseView: 'vwFixWebinars',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-w-1', EntityID: WEBINAR_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-w-2', EntityID: WEBINAR_ENTITY_ID, Name: 'Platform', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-w-3', EntityID: WEBINAR_ENTITY_ID, Name: 'Venue', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-w-4', EntityID: WEBINAR_ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 4, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-w-5', EntityID: WEBINAR_ENTITY_ID, Name: 'ProductTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, Sequence: 5, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: WEBINAR_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: PUBLICATION_ENTITY_ID,
            Name: 'FixPublications',
            ParentID: PRODUCT_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'FixPublication',
            BaseView: 'vwFixPublications',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-pub-1', EntityID: PUBLICATION_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-pub-2', EntityID: PUBLICATION_ENTITY_ID, Name: 'ISBN', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-pub-3', EntityID: PUBLICATION_ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-pub-4', EntityID: PUBLICATION_ENTITY_ID, Name: 'ProductTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, Sequence: 4, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: PUBLICATION_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: AUTO_PARENT_ENTITY_ID,
            Name: 'AutoParents',
            SchemaName: 'dbo',
            BaseTable: 'AutoParent',
            BaseView: 'vwAutoParents',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowMultipleSubtypes: false,
            EntityFields: [
                { ID: 'f-ap-1', EntityID: AUTO_PARENT_ENTITY_ID, Name: 'ID', Type: 'int', IsPrimaryKey: true, AutoIncrement: true, ReadOnly: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-ap-2', EntityID: AUTO_PARENT_ENTITY_ID, Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: AUTO_PARENT_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: AUTO_CHILD_ENTITY_ID,
            Name: 'AutoChildren',
            ParentID: AUTO_PARENT_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'AutoChild',
            BaseView: 'vwAutoChildren',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-ac-1', EntityID: AUTO_CHILD_ENTITY_ID, Name: 'ID', Type: 'int', IsPrimaryKey: true, ReadOnly: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-ac-2', EntityID: AUTO_CHILD_ENTITY_ID, Name: 'Detail', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-ac-3', EntityID: AUTO_CHILD_ENTITY_ID, Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: AUTO_CHILD_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: AUTO_CHILD_B_ENTITY_ID,
            Name: 'AutoChildrenB',
            ParentID: AUTO_PARENT_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'AutoChildB',
            BaseView: 'vwAutoChildrenB',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-acb-1', EntityID: AUTO_CHILD_B_ENTITY_ID, Name: 'ID', Type: 'int', IsPrimaryKey: true, ReadOnly: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-acb-2', EntityID: AUTO_CHILD_B_ENTITY_ID, Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: AUTO_CHILD_B_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: PERSON_ENTITY_ID,
            Name: 'FixPersons',
            SchemaName: 'dbo',
            BaseTable: 'FixPerson',
            BaseView: 'vwFixPersons',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowMultipleSubtypes: true,
            EntityFields: [
                { ID: 'f-per-1', EntityID: PERSON_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-per-2', EntityID: PERSON_ENTITY_ID, Name: 'FullName', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: PERSON_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: MEMBER_ENTITY_ID,
            Name: 'FixMembers',
            ParentID: PERSON_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'FixMember',
            BaseView: 'vwFixMembers',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-mem-1', EntityID: MEMBER_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-mem-2', EntityID: MEMBER_ENTITY_ID, Name: 'Tier', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-mem-3', EntityID: MEMBER_ENTITY_ID, Name: 'FullName', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: MEMBER_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: VOLUNTEER_ENTITY_ID,
            Name: 'FixVolunteers',
            ParentID: PERSON_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'FixVolunteer',
            BaseView: 'vwFixVolunteers',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-vol-1', EntityID: VOLUNTEER_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-vol-2', EntityID: VOLUNTEER_ENTITY_ID, Name: 'Hours', Type: 'int', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-vol-3', EntityID: VOLUNTEER_ENTITY_ID, Name: 'FullName', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: VOLUNTEER_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: RESOLVER_PARENT_ENTITY_ID,
            Name: 'ResolverParents',
            SchemaName: 'dbo',
            BaseTable: 'ResolverParent',
            BaseView: 'vwResolverParents',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowMultipleSubtypes: false,
            EntityFields: [
                { ID: 'f-rp-1', EntityID: RESOLVER_PARENT_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-rp-2', EntityID: RESOLVER_PARENT_ENTITY_ID, Name: 'Kind', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: RESOLVER_PARENT_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: RESOLVER_CHILD_A_ENTITY_ID,
            Name: 'ResolverChildrenA',
            ParentID: RESOLVER_PARENT_ENTITY_ID,
            SchemaName: 'dbo',
            BaseTable: 'ResolverChildA',
            BaseView: 'vwResolverChildrenA',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'f-rca-1', EntityID: RESOLVER_CHILD_A_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'f-rca-2', EntityID: RESOLVER_CHILD_A_ENTITY_ID, Name: 'Extra', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'f-rca-3', EntityID: RESOLVER_CHILD_A_ENTITY_ID, Name: 'Kind', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: RESOLVER_CHILD_A_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
    ];

    return {
        Applications: [],
        Entities: entities,
        get EntityFields() {
            return entities.flatMap(e => e.EntityFields || []);
        },
        get EntityPermissions() {
            return entities.flatMap(e => e.EntityPermissions || []);
        },
        EntityFieldValues: [],
        EntityRelationships: [],
        EntitySettings: [],
        ApplicationEntities: [],
        ApplicationSettings: [],
        Roles: [{ ID: ROLE_ID, Name: 'Admin' }],
        RowLevelSecurityFilters: [],
        AuditLogTypes: [],
        Authorizations: [],
        AuthorizationRoles: [],
        QueryCategories: [],
        Queries: [],
        QueryFields: [],
        QueryPermissions: [],
        QueryEntities: [],
        QueryParameters: [],
        EntityDocumentTypes: [],
        Libraries: [],
        ExplorerNavigationItems: [],
    };
}

type TestEntityClass = new (info: EntityInfo, provider: IEntityDataProvider) => BaseEntity;

/** Leaf whose Save() override writes a computed value with a second super.Save(). */
class TwoStepMeeting extends BaseEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!(await super.Save(options))) {
            return false;
        }
        this.Set('Venue', 'computed-after-save');
        return super.Save();
    }
}

class ProductWithLines extends BaseEntity {
    public readonly Lines = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Lines',
        RelatedEntity: 'FixProductLines',
        RelatedEntityJoinField: 'ProductID',
        OnRemove: 'delete',
        Load: 'explicit',
    });
}

class InMemoryISAProvider extends TestMetadataProvider {
    public Rows = new Map<string, Map<string, Record<string, unknown>>>();
    public SupportsTx = true;
    public TxDepth = 0;
    public CommitFailsAtOuter = false;
    public FailSaveOnEntity: string | null = null;
    public FailLoadOnEntity: string | null = null;
    public NextAutoId = 42;
    public ObservedDisjointFilters: string[] = [];
    public ObservedDisjointLookups: Array<{ entity: string; pk: string }> = [];
    public ObservedSavedPKs = new Map<string, unknown[]>();
    public DeleteCalls: Array<{ entity: string; id: string }> = [];
    public OnBeforeSaveHook: ((entity: BaseEntity) => Promise<void>) | null = null;
    public OnBeforeFindChildHook: (() => Promise<void>) | null = null;
    public DisableFindISAChildEntities = false;
    public EntityClasses = new Map<string, TestEntityClass>();
    private _txSnapshots: Array<Map<string, Map<string, Record<string, unknown>>>> = [];

    public get SupportsEntityTransactions(): boolean {
        return this.SupportsTx;
    }

    public override get ProviderType(): ProviderType {
        return this.SupportsTx ? ProviderType.Database : ProviderType.Network;
    }

    public SeedRow(entityName: string, id: string | number, row: Record<string, unknown>): void {
        const key = entityName.toLowerCase();
        if (!this.Rows.has(key)) this.Rows.set(key, new Map());
        this.Rows.get(key)!.set(String(id).toLowerCase(), { ...row });
    }

    public HasRow(entityName: string, id: string | number): boolean {
        return this.Rows.get(entityName.toLowerCase())?.has(String(id).toLowerCase()) ?? false;
    }

    private cloneStore(): Map<string, Map<string, Record<string, unknown>>> {
        const copy = new Map<string, Map<string, Record<string, unknown>>>();
        for (const [k, tbl] of this.Rows) {
            const tblCopy = new Map<string, Record<string, unknown>>();
            for (const [id, r] of tbl) tblCopy.set(id, { ...r });
            copy.set(k, tblCopy);
        }
        return copy;
    }

    public async BeginEntityTransaction() {
        this.TxDepth++;
        const snapshot = this.cloneStore();
        this._txSnapshots.push(snapshot);
        let settled = false;
        const depthAtBegin = this.TxDepth;
        return {
            IsNested: depthAtBegin > 1,
            Commit: async () => {
                if (settled) return;
                settled = true;
                const isOuter = this.TxDepth === 1;
                if (isOuter && this.CommitFailsAtOuter) {
                    this.TxDepth--;
                    const snap = this._txSnapshots.pop();
                    if (snap) this.Rows = snap;
                    throw new Error('outer commit failed');
                }
                this.TxDepth--;
                this._txSnapshots.pop();
            },
            Rollback: async () => {
                if (settled) return;
                settled = true;
                this.TxDepth--;
                const snap = this._txSnapshots.pop();
                if (snap) this.Rows = snap;
            },
        };
    }

    public override async GetEntityObject<T extends BaseEntity = BaseEntity>(
        entityName: string,
        contextUser?: UserInfo
    ): Promise<T> {
        const info = this.EntityByName(entityName);
        if (!info) throw new Error(`Unknown entity '${entityName}'`);
        const entityClass = this.EntityClasses.get(info.Name) ?? (BaseEntity as unknown as TestEntityClass);
        const instance = new entityClass(
            info,
            this as unknown as IEntityDataProvider
        ) as T;
        if (contextUser) instance.ContextCurrentUser = contextUser;
        await instance.InitializeParentEntity();
        return instance;
    }

    public async Load(entity: BaseEntity, compositeKey: CompositeKey): Promise<Record<string, unknown> | null> {
        const name = entity.EntityInfo.Name;
        if (this.FailLoadOnEntity === name) {
            throw new Error(`Load failed for ${name}`);
        }
        const id = String(compositeKey.Values()).toLowerCase();
        const own = this.Rows.get(name.toLowerCase())?.get(id);
        if (!own) return null;
        // Merge ancestor rows so child view includes parent columns
        const merged: Record<string, unknown> = {};
        const chain: EntityInfo[] = [];
        let cur: EntityInfo | null = entity.EntityInfo;
        while (cur) {
            chain.unshift(cur);
            cur = cur.ParentEntityInfo;
        }
        for (const lvl of chain) {
            const r = this.Rows.get(lvl.Name.toLowerCase())?.get(id);
            if (r) Object.assign(merged, r);
        }
        return merged;
    }

    public async Save(entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions): Promise<Record<string, unknown> | null> {
        if (this.OnBeforeSaveHook) {
            await this.OnBeforeSaveHook(entity);
        }
        const name = entity.EntityInfo.Name;
        if (this.FailSaveOnEntity === name) {
            return null;
        }
        const pkName = entity.EntityInfo.FirstPrimaryKey.Name;
        let pkVal = entity.Get(pkName);
        if (pkVal == null && entity.EntityInfo.FirstPrimaryKey.AutoIncrement) {
            pkVal = this.NextAutoId++;
        }
        if (!this.ObservedSavedPKs.has(name)) this.ObservedSavedPKs.set(name, []);
        this.ObservedSavedPKs.get(name)!.push(pkVal);

        const ownData: Record<string, unknown> = {};
        for (const f of entity.EntityInfo.Fields) {
            if (!f.IsVirtual) {
                ownData[f.Name] = f.Name === pkName ? pkVal : entity.Get(f.Name);
            }
        }
        const key = name.toLowerCase();
        if (!this.Rows.has(key)) this.Rows.set(key, new Map());
        this.Rows.get(key)!.set(String(pkVal).toLowerCase(), ownData);

        const merged: Record<string, unknown> = {};
        const ancestors: BaseEntity[] = [];
        let p = entity.ISAParent;
        while (p) {
            ancestors.unshift(p);
            p = p.ISAParent;
        }
        for (const anc of ancestors) {
            const persistedAnc = this.Rows.get(anc.EntityInfo.Name.toLowerCase())?.get(String(pkVal).toLowerCase());
            Object.assign(merged, persistedAnc ?? anc.GetAll());
        }
        Object.assign(merged, ownData);
        return merged;
    }

    public async Delete(entity: BaseEntity, _options: EntityDeleteOptions): Promise<boolean> {
        const name = entity.EntityInfo.Name;
        const id = String(entity.PrimaryKey.Values()).toLowerCase();
        this.DeleteCalls.push({ entity: name, id });
        const tbl = this.Rows.get(name.toLowerCase());
        if (!tbl || !tbl.has(id)) {
            return false;
        }
        tbl.delete(id);
        return true;
    }

    public override async RunViews(params: Array<{ ExtraFilter?: string }>): Promise<Array<{ Success: boolean; Results: unknown[] }>> {
        for (const p of params) {
            if (p.ExtraFilter) this.ObservedDisjointFilters.push(p.ExtraFilter);
        }
        return params.map(() => ({ Success: true, Results: [] }));
    }

    public async FindISAChildEntity(entityInfo: EntityInfo, recordPKValue: string): Promise<{ ChildEntityName: string } | null> {
        if (this.OnBeforeFindChildHook) {
            await this.OnBeforeFindChildHook();
        }
        const id = String(recordPKValue).toLowerCase();
        for (const child of entityInfo.ChildEntities) {
            if (this.Rows.get(child.Name.toLowerCase())?.has(id)) {
                return { ChildEntityName: child.Name };
            }
        }
        return null;
    }

    public FindISAChildEntities?: (entityInfo: EntityInfo, recordPKValue: string) => Promise<{ ChildEntityName: string }[]> =
        async (entityInfo: EntityInfo, recordPKValue: string) => {
            this.ObservedDisjointLookups.push({ entity: entityInfo.Name, pk: String(recordPKValue) });
            const id = String(recordPKValue).toLowerCase();
            const found: { ChildEntityName: string }[] = [];
            for (const child of entityInfo.ChildEntities) {
                if (this.Rows.get(child.Name.toLowerCase())?.has(id)) {
                    found.push({ ChildEntityName: child.Name });
                }
            }
            return found;
        };
}

async function setupProvider(opts: { productCascadeDeletes?: boolean; onSubtypeChange?: 'Refuse' | 'Replace'; supportsTx?: boolean } = {}) {
    const provider = new InMemoryISAProvider();
    provider.SupportsTx = opts.supportsTx ?? true;
    provider.setMockDelay(0);
    provider.setMockMetadata(buildMetadata(opts));
    await provider.Config(new ProviderConfigDataBase({}, '__mj', [], [], true));
    provider.SeedRow('FixProductTypes', TYPE_MEETING_ID, { ID: TYPE_MEETING_ID, ExtensionEntity: 'FixMeetings' });
    provider.SeedRow('FixProductTypes', TYPE_PUBLICATION_ID, { ID: TYPE_PUBLICATION_ID, ExtensionEntity: 'FixPublications' });
    provider.SeedRow('FixProductTypes', TYPE_NONE_ID, { ID: TYPE_NONE_ID, ExtensionEntity: null });
    Metadata.Provider = provider as unknown as IMetadataProvider;
    BaseEntity.Provider = provider as unknown as IEntityDataProvider;
    BaseEntity.ClearSubtypeLookupCache();
    return provider;
}

describe('BaseEntity IS-A hierarchy fixes (PR B)', () => {
    let user: UserInfo;

    beforeEach(() => {
        ClearAllDataHooks();
        user = makeUser();
    });

    afterEach(() => {
        ClearAllDataHooks();
        BaseEntity.ClearSubtypeLookupCache();
    });

    // BE-S1-012
    it('BE-S1-012: disjoint IS-A parent Delete() via CascadeDeleteChildRecord does not double-delete parent and returns true with IsSaved=false', async () => {
        const provider = await setupProvider({ productCascadeDeletes: true });
        const id = '11111111-1111-4111-8111-111111111111';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Conf', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall A' });

        // Load parent before child is attached so _childEntity is null (fallback CascadeDeleteChildRecord path)
        const parent = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        await parent.LoadFromData({ ID: id, Name: 'Conf', ProductTypeID: TYPE_MEETING_ID });
        (parent as unknown as { _childEntity: BaseEntity | null })._childEntity = null;
        expect(parent.ISAChild).toBeNull();
        expect(parent.IsSaved).toBe(true);

        const deleteEvents: string[] = [];
        parent.RegisterEventHandler(e => {
            if (e.type === 'delete') deleteEvents.push(e.baseEntity.EntityInfo.Name);
        });

        const deleted = await parent.Delete();

        expect(deleted).toBe(true);
        expect(parent.IsSaved).toBe(false);
        expect(deleteEvents).toContain('FixProducts');
        expect(provider.HasRow('FixMeetings', id)).toBe(false);
        expect(provider.HasRow('FixProducts', id)).toBe(false);
        // Parent row must only be deleted once, not double-deleted
        const parentDeletes = provider.DeleteCalls.filter(c => c.entity === 'FixProducts');
        expect(parentDeletes).toHaveLength(1);
    });

    // ISA-003
    it('ISA-003: non-transactional subtype replacement failure does not reattach permanently deleted oldChild and allows retry to succeed', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Replace', supportsTx: false });
        const id = '22222222-2222-4222-8222-222222222222';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Event 1', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Room 1' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const oldChild = product.ISAChild!;
        expect(oldChild.EntityInfo.Name).toBe('FixMeetings');

        // Change type to FixPublications, which requires non-null ISBN -> validation failure on replacement save!
        product.Set('ProductTypeID', TYPE_PUBLICATION_ID);
        const firstAttempt = await product.Save();
        expect(firstAttempt).toBe(false);

        // On non-tx provider, oldChild was permanently deleted in DB, so it must NOT be reattached as saved!
        expect(provider.HasRow('FixMeetings', id)).toBe(false);
        expect(product.ISAChild).toBeNull();
        expect(oldChild.IsSaved).toBe(false);

        // User fixes the issue by provisioning FixPublications and setting ISBN, then retries Save()
        const newPub = await product.EnsureISAChild('FixPublications');
        expect(newPub).not.toBeNull();
        newPub!.Set('ISBN', '978-0-123456-78-9');
        const retryAttempt = await product.Save();
        expect(retryAttempt).toBe(true);
        expect(provider.HasRow('FixPublications', id)).toBe(true);
    });

    // ISA-004
    it('ISA-004: concurrent parent.Save(sharedOpts) and child.Save(sharedOpts) cannot bypass OnSubtypeChange Refuse', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Refuse' });
        const id = '33333333-3333-4333-8333-333333333333';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Strict', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Room B' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const meeting = product.ISAChild!;

        // Change selector FK to a forbidden subtype
        product.Set('ProductTypeID', TYPE_PUBLICATION_ID);

        // Make subtype lookup yield so child.Save(sharedOpts) interleaves mid-reconcile
        let releaseLookup!: () => void;
        const lookupGate = new Promise<void>(r => { releaseLookup = r; });
        const origLoad = provider.Load.bind(provider);
        provider.Load = async (e, key) => {
            if (e.EntityInfo.Name === 'FixProductTypes') {
                await lookupGate;
            }
            return origLoad(e, key);
        };

        const sharedOpts = new EntitySaveOptions();
        const p1 = product.Save(sharedOpts);
        // Yield microtask so p1 enters reconcileISAChainBeforeSave
        await Promise.resolve();
        const p2 = meeting.Save(sharedOpts);
        releaseLookup();

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toBe(false);
        expect(r2).toBe(false);
        // Stored ProductTypeID must remain TYPE_MEETING_ID (never overwritten by bypassed child.Save)
        expect(provider.Rows.get('fixproducts')?.get(id)?.ProductTypeID).toBe(TYPE_MEETING_ID);
    });

    it('ISA-004b: concurrent parent.Save() with Replace waits/coalesces with in-flight child.Save() instead of detaching child mid-save', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Replace' });
        const id = '33333333-3333-4333-8333-333333333334';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Live', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Room C' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const meeting = product.ISAChild!;

        let releaseChildSave!: () => void;
        const childGate = new Promise<void>(r => { releaseChildSave = r; });
        provider.OnBeforeSaveHook = async (entity) => {
            if (entity.EntityInfo.Name === 'FixMeetings') {
                await childGate;
            }
        };

        meeting.Set('Venue', 'Updated Room C');
        const pChild = meeting.Save();
        // Wait until meeting save is blocked inside provider.Save
        await new Promise(r => setTimeout(r, 15));

        // Concurrently mutate ProductTypeID and call parent.Save()
        product.Set('ProductTypeID', TYPE_NONE_ID);
        const pParent = product.Save();

        // While child save is in flight, meeting must NOT have been detached or deleted
        await new Promise(r => setTimeout(r, 20));
        expect(meeting.ISAParent).toBe(product);
        expect(provider.DeleteCalls).toHaveLength(0);

        releaseChildSave();
        await Promise.all([pChild, pParent]);
        expect(provider.DeleteCalls).toHaveLength(0);
    });

    // ISA-005
    it('ISA-005: _innerSave mirrors DB-generated parent PK downward to child before EnforceDisjointSubtype and child Save()', async () => {
        const provider = await setupProvider();
        provider.NextAutoId = 77;

        const child = await provider.GetEntityObject<BaseEntity>('AutoChildren', user);
        child.NewRecord();
        child.Set('Title', 'Auto Parent Title');
        child.Set('Detail', 'Auto Child Detail');

        expect(child.Get('ID')).toBeNull();
        const saved = await child.Save();

        expect(saved).toBe(true);
        expect(child.Get('ID')).toBe(77);
        expect(child.PrimaryKey.Values()).toBe('77');
        expect(provider.ObservedDisjointLookups).toContainEqual({ entity: 'AutoParents', pk: '77' });
        expect(provider.ObservedSavedPKs.get('AutoChildren')).toEqual([77]);

        // Also verify Tier 2 RunViews fallback receives the mirrored DB-generated PK when FindISAChildEntities/FindISAChildEntity are absent
        const fallbackProvider = await setupProvider();
        fallbackProvider.NextAutoId = 78;
        fallbackProvider.FindISAChildEntities = undefined;
        (fallbackProvider as unknown as { FindISAChildEntity?: unknown }).FindISAChildEntity = undefined;

        const child2 = await fallbackProvider.GetEntityObject<BaseEntity>('AutoChildren', user);
        child2.NewRecord();
        child2.Set('Title', 'Auto Parent Title 2');
        child2.Set('Detail', 'Auto Child Detail 2');

        expect(await child2.Save()).toBe(true);
        expect(child2.Get('ID')).toBe(78);
        expect(fallbackProvider.ObservedDisjointFilters).toContain("ID = '78'");
        expect(fallbackProvider.ObservedSavedPKs.get('AutoChildren')).toEqual([78]);
    });

    // ISA-007
    it('ISA-007: executeSubtypeReplacementSave does not fire PostSave hooks when outer transaction commit fails', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Replace' });
        const id = '44444444-4444-4444-8444-444444444444';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Book', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Room X' });

        const postSaveCalls: string[] = [];
        const hook: PostSaveHook = (entity) => {
            postSaveCalls.push(entity.EntityInfo.Name);
        };
        RegisterDataHook('PostSave', hook);

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);

        provider.CommitFailsAtOuter = true;
        product.Set('ProductTypeID', TYPE_NONE_ID);
        const result = await product.Save();

        expect(result).toBe(false);
        expect(postSaveCalls).toEqual([]);
    });

    // ISA-008
    it('ISA-008: _innerDelete leaf delegation propagates _unitOfWork so 3-level subtype replacement rollback does not prematurely reset deleted grandchildren', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Replace' });
        const id = '55555555-5555-4555-8555-555555555555';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Deep', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Online' });
        provider.SeedRow('FixWebinars', id, { ID: id, Platform: 'Zoom' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const meeting = product.ISAChild!;
        const webinar = meeting.ISAChild!;
        expect(webinar.EntityInfo.Name).toBe('FixWebinars');

        const newRecordEvents: string[] = [];
        meeting.RegisterEventHandler(e => {
            if (e.type === 'new_record') newRecordEvents.push('FixMeetings');
        });
        webinar.RegisterEventHandler(e => {
            if (e.type === 'new_record') newRecordEvents.push('FixWebinars');
        });

        // Fail the replacement save (FixPublications requires ISBN) so outer transaction rolls back
        product.Set('ProductTypeID', TYPE_PUBLICATION_ID);
        const ok = await product.Save();

        expect(ok).toBe(false);
        // Neither oldChild nor oldGrandChild should have run NewRecord() before outer commit
        expect(newRecordEvents).toEqual([]);
        expect(meeting.IsSaved).toBe(true);
        expect(webinar.IsSaved).toBe(true);
        expect(meeting.Get('ID')).toBe(id);
        expect(webinar.Get('ID')).toBe(id);
    });

    // ISA-009
    it('ISA-009: shouldDeleteParentAfterChildDelete preserves overlapping parent when deleting a role child (#6805 role-model delete)', async () => {
        // Part A: FindISAChildEntities absent -> must preserve overlapping parent
        const providerNoDiscovery = await setupProvider();
        providerNoDiscovery.FindISAChildEntities = undefined;
        const id1 = '66666666-6666-4666-8666-666666666661';
        providerNoDiscovery.SeedRow('FixPersons', id1, { ID: id1, FullName: 'Alex' });
        providerNoDiscovery.SeedRow('FixMembers', id1, { ID: id1, Tier: 'Gold' });
        providerNoDiscovery.SeedRow('FixVolunteers', id1, { ID: id1, Hours: 10 });

        const member1 = await providerNoDiscovery.GetEntityObject<BaseEntity>('FixMembers', user);
        expect(await member1.InnerLoad(CompositeKey.FromID(id1))).toBe(true);
        expect(await member1.Delete()).toBe(true);
        expect(providerNoDiscovery.HasRow('FixPersons', id1)).toBe(true);
        expect(providerNoDiscovery.DeleteCalls.map(c => c.entity)).toEqual(['FixMembers']);

        // Part B: FindISAChildEntities present -> deleting the last overlapping child still preserves the parent
        const providerWithDiscovery = await setupProvider();
        const id2 = '66666666-6666-4666-8666-666666666662';
        providerWithDiscovery.SeedRow('FixPersons', id2, { ID: id2, FullName: 'Sam' });
        providerWithDiscovery.SeedRow('FixMembers', id2, { ID: id2, Tier: 'Silver' });

        const member2 = await providerWithDiscovery.GetEntityObject<BaseEntity>('FixMembers', user);
        expect(await member2.InnerLoad(CompositeKey.FromID(id2))).toBe(true);
        expect(await member2.Delete()).toBe(true);
        expect(providerWithDiscovery.HasRow('FixPersons', id2)).toBe(true);
        expect(providerWithDiscovery.DeleteCalls.map(c => c.entity)).toEqual(['FixMembers']);
    });

    // ISA-010
    it('ISA-010: cleans up pre-await parent/child wiring and _childEntities when load/EnsureISAChild throws', async () => {
        const provider = await setupProvider();
        const id = '77777777-7777-4777-8777-777777777771';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Broken', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall' });

        // 1) linkAndLoadChildEntity: InnerLoad throws -> parent._childEntity must be null
        provider.FailLoadOnEntity = 'FixMeetings';
        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        await expect(product.InnerLoad(CompositeKey.FromID(id))).rejects.toThrow('Load failed for FixMeetings');
        expect(product.ISAChild).toBeNull();

        // 2) EnsureISAChild (disjoint): loadOrMirrorChildRow throws -> parent._childEntity must be null
        provider.FailLoadOnEntity = null;
        const id2 = '77777777-7777-4777-8777-777777777779';
        provider.SeedRow('FixProducts', id2, { ID: id2, Name: 'Broken2', ProductTypeID: TYPE_NONE_ID });
        const product2 = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        await product2.LoadFromData({ ID: id2, Name: 'Broken2', ProductTypeID: TYPE_NONE_ID });
        provider.FailLoadOnEntity = 'FixMeetings';
        await expect(product2.EnsureISAChild('FixMeetings')).rejects.toThrow('Load failed for FixMeetings');
        expect(product2.ISAChild).toBeNull();

        // 3) EnsureISAChild (overlapping): GetEntityObject / loadOrMirrorChildRow throws -> no phantom _childEntities entry
        const personId = '77777777-7777-4777-8777-777777777772';
        provider.SeedRow('FixPersons', personId, { ID: personId, FullName: 'Jordan' });
        provider.FailLoadOnEntity = 'FixMembers';
        const person = await provider.GetEntityObject<BaseEntity>('FixPersons', user);
        await person.LoadFromData({ ID: personId, FullName: 'Jordan' });
        await expect(person.EnsureISAChild('FixMembers')).rejects.toThrow('Load failed for FixMembers');
        expect(person.ISAChildren ?? []).toEqual([]);
    });

    // ISA-011
    it('ISA-011: AttachToParent preserves bidirectional link when existing disjoint sibling exists and restores PKs if InnerLoad throws', async () => {
        const provider = await setupProvider();
        const id = '88888888-8888-4888-8888-888888888881';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Already Meeting', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Room 9' });

        // Case 1: Promoting FixPublications onto FixProducts that already has FixMeetings in DB
        const pub = await provider.GetEntityObject<BaseEntity>('FixPublications', user);
        pub.NewRecord();
        expect(await pub.AttachToParent(CompositeKey.FromID(id))).toBe(true);
        // Bidirectional link must point back to pub, NOT the discovered sibling FixMeetings
        expect(pub.ISAParent?.ISAChild).toBe(pub);
        expect(pub.Get('ID')).toBe(id);

        // Case 2: InnerLoad throws -> fresh chain PK must stay synced between parent and child
        provider.FailLoadOnEntity = 'FixProducts';
        const pub2 = await provider.GetEntityObject<BaseEntity>('FixPublications', user);
        pub2.NewRecord();
        const mintedPk = pub2.Get('ID');
        expect(mintedPk).toBeTruthy();

        await expect(pub2.AttachToParent(CompositeKey.FromID(id))).rejects.toThrow('Load failed for FixProducts');
        expect(pub2.ISAParent?.Get('ID')).toBe(mintedPk);
        expect(pub2.Get('ID')).toBe(mintedPk);
        expect(pub2.ISAParent?.ISAChild).toBe(pub2);
    });

    // ISA-012
    it('ISA-012: ReconcileISAChild detaches unsaved prospective child when EntitySubtypeResolver transitions to null or SubtypeSelector FK is cleared to null', async () => {
        // Case 1: EntitySubtypeResolver transitions from 'ResolverChildrenA' -> null
        class DynamicResolver extends EntitySubtypeResolver {
            public Resolve(entity: BaseEntity): string | null {
                return entity.Get('Kind') === 'A' ? 'ResolverChildrenA' : null;
            }
        }
        MJGlobal.Instance.ClassFactory.Register(EntitySubtypeResolver, DynamicResolver, 'ResolverParents', 1, true);

        const provider = await setupProvider();
        const rp = await provider.GetEntityObject<BaseEntity>('ResolverParents', user);
        rp.NewRecord();
        rp.Set('Kind', 'A');
        const attached = await rp.ReconcileISAChild();
        expect(attached?.EntityInfo.Name).toBe('ResolverChildrenA');
        expect(rp.ISAChild).toBe(attached);

        rp.Set('Kind', null);
        const afterClear = await rp.ReconcileISAChild();
        expect(afterClear).toBeNull();
        expect(rp.ISAChild).toBeNull();

        // Case 2: SubtypeSelector FK set then cleared back to null
        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        product.NewRecord();
        product.Set('Name', 'Draft');
        product.Set('ProductTypeID', TYPE_MEETING_ID);
        const child = await product.ReconcileISAChild();
        expect(child?.EntityInfo.Name).toBe('FixMeetings');

        product.Set('ProductTypeID', null);
        const afterNullFk = await product.ReconcileISAChild();
        expect(afterNullFk).toBeNull();
        expect(product.ISAChild).toBeNull();
    });

    describe('saves that overlap in one IS-A family', () => {
        const id = '99999999-9999-4999-8999-999999999991';

        /** Fails a save that never settles instead of letting the test run into its own timeout. */
        const settled = <T>(work: Promise<T>): Promise<T | 'never settled'> =>
            Promise.race([work, new Promise<'never settled'>(r => setTimeout(() => r('never settled'), 500))]);

        async function loadPersonWithBothSubtypes() {
            const provider = await setupProvider();
            provider.SeedRow('FixPersons', id, { ID: id, FullName: 'Sam' });
            provider.SeedRow('FixMembers', id, { ID: id, Tier: 'Silver' });
            provider.SeedRow('FixVolunteers', id, { ID: id, Hours: 1 });
            const person = await provider.GetEntityObject<BaseEntity>('FixPersons', user);
            await person.InnerLoad(CompositeKey.FromID(id));
            const member = (await person.EnsureISAChild('FixMembers'))!;
            const volunteer = (await person.EnsureISAChild('FixVolunteers'))!;
            return { provider, person, member, volunteer };
        }

        async function loadMeetingProduct(provider: InMemoryISAProvider) {
            provider.SeedRow('FixProducts', id, { ID: id, Name: 'Event', ProductTypeID: TYPE_MEETING_ID });
            provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall' });
            const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
            await product.InnerLoad(CompositeKey.FromID(id));
            return { product, meeting: product.ISAChild! };
        }

        it('writes both sibling subtypes when they save at the same time', async () => {
            const { provider, member, volunteer } = await loadPersonWithBothSubtypes();
            member.Set('Tier', 'Gold');
            volunteer.Set('Hours', 99);

            expect(await settled(Promise.all([member.Save(), volunteer.Save()]))).toEqual([true, true]);
            expect(provider.Rows.get('fixmembers')!.get(id)!.Tier).toBe('Gold');
            expect(provider.Rows.get('fixvolunteers')!.get(id)!.Hours).toBe(99);
        });

        it('writes an overlapping parent saved while one of its subtypes is saving', async () => {
            const { provider, person, member } = await loadPersonWithBothSubtypes();
            let releaseMember!: () => void;
            const memberGate = new Promise<void>(r => { releaseMember = r; });
            provider.OnBeforeSaveHook = async e => { if (e === member) await memberGate; };
            member.Set('Tier', 'Gold');
            const memberSave = member.Save();
            await new Promise(r => setTimeout(r, 15));

            person.Set('FullName', 'Edited');
            const personSave = person.Save();
            releaseMember();

            expect(await settled(Promise.all([memberSave, personSave]))).toEqual([true, true]);
            expect(provider.Rows.get('fixpersons')!.get(id)!.FullName).toBe('Edited');
        });

        it('completes when a PreSave hook on one subtype saves its sibling', async () => {
            const { provider, member, volunteer } = await loadPersonWithBothSubtypes();
            const hook: PreSaveHook = async e => {
                if (e === member) {
                    volunteer.Set('Hours', 5);
                    await volunteer.Save();
                }
                return true;
            };
            RegisterDataHook('PreSave', hook);
            member.Set('Tier', 'Gold');

            expect(await settled(member.Save())).toBe(true);
            expect(provider.Rows.get('fixmembers')!.get(id)!.Tier).toBe('Gold');
            expect(provider.Rows.get('fixvolunteers')!.get(id)!.Hours).toBe(5);
        });

        it('completes when a PreSave hook on a subtype saves its overlapping parent', async () => {
            const { provider, person, member } = await loadPersonWithBothSubtypes();
            const hook: PreSaveHook = async e => {
                if (e === member) {
                    person.Set('FullName', 'From hook');
                    await person.Save();
                }
                return true;
            };
            RegisterDataHook('PreSave', hook);
            member.Set('Tier', 'Gold');

            expect(await settled(member.Save())).toBe(true);
            expect(provider.Rows.get('fixmembers')!.get(id)!.Tier).toBe('Gold');
            expect(provider.Rows.get('fixpersons')!.get(id)!.FullName).toBe('From hook');
        });

        it('writes both saves of a leaf override that calls super.Save() twice, started from the root', async () => {
            const provider = await setupProvider();
            provider.EntityClasses.set('FixMeetings', TwoStepMeeting as unknown as TestEntityClass);
            const { product } = await loadMeetingProduct(provider);
            product.Set('Name', 'Renamed');

            expect(await settled(product.Save())).toBe(true);
            expect(provider.Rows.get('fixproducts')!.get(id)!.Name).toBe('Renamed');
            expect(provider.Rows.get('fixmeetings')!.get(id)!.Venue).toBe('computed-after-save');
        });

        it("writes a parent's related records when its child is already saving", async () => {
            const provider = await setupProvider();
            provider.EntityClasses.set('FixProducts', ProductWithLines as unknown as TestEntityClass);
            const { product, meeting } = await loadMeetingProduct(provider);
            let releaseMeeting!: () => void;
            const meetingGate = new Promise<void>(r => { releaseMeeting = r; });
            provider.OnBeforeSaveHook = async e => { if (e === meeting) await meetingGate; };
            meeting.Set('Venue', 'Room 2');
            const meetingSave = meeting.Save();
            await new Promise(r => setTimeout(r, 15));

            const line = await provider.GetEntityObject<BaseEntity>('FixProductLines', user);
            line.NewRecord();
            (product as ProductWithLines).Lines.Add(line);
            line.Set('Label', 'Line 1');
            const productSave = product.Save();
            releaseMeeting();

            expect(await settled(Promise.all([meetingSave, productSave]))).toEqual([true, true]);
            expect(provider.HasRow('FixProductLines', String(line.Get('ID')))).toBe(true);
        });
    });

    it('deletes the replaced child when a save is retried after the replacement failed to commit', async () => {
        const provider = await setupProvider({ onSubtypeChange: 'Replace' });
        const id = '99999999-9999-4999-8999-999999999992';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Event', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall' });
        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        await product.InnerLoad(CompositeKey.FromID(id));
        const meeting = product.ISAChild!;

        provider.CommitFailsAtOuter = true;
        product.Set('ProductTypeID', TYPE_NONE_ID);
        expect(await product.Save()).toBe(false);
        expect(provider.HasRow('FixMeetings', id)).toBe(true);
        expect(product.ISAChild).toBe(meeting);
        expect(meeting.IsSaved).toBe(true);

        provider.CommitFailsAtOuter = false;
        expect(await product.Save()).toBe(true);
        expect(provider.Rows.get('fixproducts')!.get(id)!.ProductTypeID).toBe(TYPE_NONE_ID);
        expect(provider.HasRow('FixMeetings', id)).toBe(false);
    });

    it('saves a child attached by name to a new parent whose type is not set', async () => {
        const provider = await setupProvider();
        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        product.NewRecord();
        product.Set('Name', 'Untyped');
        const meeting = (await product.EnsureISAChild('FixMeetings'))!;
        meeting.Set('Venue', 'Hall');

        expect(await product.Save()).toBe(true);
        expect(provider.HasRow('FixMeetings', String(product.Get('ID')))).toBe(true);
    });

    it('saves a child attached by name to a saved parent whose type was just cleared', async () => {
        const provider = await setupProvider();
        const id = '99999999-9999-4999-8999-999999999993';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Plain', ProductTypeID: TYPE_NONE_ID });
        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        await product.InnerLoad(CompositeKey.FromID(id));
        product.Set('ProductTypeID', null);
        const meeting = (await product.EnsureISAChild('FixMeetings'))!;
        meeting.Set('Venue', 'Hall');

        expect(await product.Save()).toBe(true);
        expect(provider.HasRow('FixMeetings', id)).toBe(true);
    });

    it('preserves concurrent in-flight edits to inherited parent fields when a child Save() finalizes', async () => {
        const provider = await setupProvider();
        const id = '99999999-9999-4999-8999-999999999994';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Initial', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall A' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const meeting = product.ISAChild!;

        let enteredChildSave!: () => void;
        const childSaveEntered = new Promise<void>(r => { enteredChildSave = r; });
        let releaseChildSave!: () => void;
        const childSaveGate = new Promise<void>(r => { releaseChildSave = r; });
        provider.OnBeforeSaveHook = async (entity) => {
            if (entity === meeting) {
                enteredChildSave();
                await childSaveGate;
            }
        };

        meeting.Set('Venue', 'Hall B');
        const firstSave = meeting.Save();
        await childSaveEntered;

        // Mutate an inherited parent field through the child while the child save is in flight
        meeting.Set('Name', 'Edited In Flight');

        releaseChildSave();
        expect(await firstSave).toBe(true);

        expect(meeting.Get('Name')).toBe('Edited In Flight');
        expect(product.Get('Name')).toBe('Edited In Flight');
        expect(product.Dirty).toBe(true);
        expect(meeting.Dirty).toBe(true);

        provider.OnBeforeSaveHook = null;
        expect(await meeting.Save()).toBe(true);
        expect(provider.Rows.get('fixproducts')!.get(id)!.Name).toBe('Edited In Flight');
    });

    it('preserves concurrent direct parent edits while a child Save() is in flight', async () => {
        const provider = await setupProvider();
        const id = '99999999-9999-4999-8999-999999999995';
        provider.SeedRow('FixProducts', id, { ID: id, Name: 'Initial', ProductTypeID: TYPE_MEETING_ID });
        provider.SeedRow('FixMeetings', id, { ID: id, Venue: 'Hall A' });

        const product = await provider.GetEntityObject<BaseEntity>('FixProducts', user);
        expect(await product.InnerLoad(CompositeKey.FromID(id))).toBe(true);
        const meeting = product.ISAChild!;

        let enteredChildSave!: () => void;
        const childSaveEntered = new Promise<void>(r => { enteredChildSave = r; });
        let releaseChildSave!: () => void;
        const childSaveGate = new Promise<void>(r => { releaseChildSave = r; });
        provider.OnBeforeSaveHook = async (entity) => {
            if (entity === meeting) {
                enteredChildSave();
                await childSaveGate;
            }
        };

        meeting.Set('Venue', 'Hall B');
        const firstSave = meeting.Save();
        await childSaveEntered;

        // Mutate the parent directly while the child save is in flight
        product.Set('Name', 'Parent Direct Edit');

        releaseChildSave();
        expect(await firstSave).toBe(true);

        expect(product.Get('Name')).toBe('Parent Direct Edit');
        expect(meeting.Get('Name')).toBe('Parent Direct Edit');
        expect(product.Dirty).toBe(true);

        provider.OnBeforeSaveHook = null;
        expect(await meeting.Save()).toBe(true);
        expect(provider.Rows.get('fixproducts')!.get(id)!.Name).toBe('Parent Direct Edit');
    });
});
