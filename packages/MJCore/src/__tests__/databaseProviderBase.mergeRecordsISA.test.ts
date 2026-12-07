import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    DatabaseProviderBase,
    SaveSQLResult,
    DeleteSQLResult,
} from '../generic/databaseProviderBase';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    RecordDependency,
    RecordMergeRequest,
    UserInfo,
    RunQueryResult,
    QueryExecutionSpec,
} from '../index';

const SURVIVOR_ID = '11111111-1111-1111-1111-111111111111';
const LOSER_ID = '22222222-2222-2222-2222-222222222222';
const DEP_ROW_1 = '33333333-3333-3333-3333-333333333333';
const DEP_ROW_2 = '44444444-4444-4444-4444-444444444444';

interface MockFieldSpec {
    Name: string;
    IsPrimaryKey?: boolean;
    IsVirtual?: boolean;
    IsSpecialDateField?: boolean;
    AutoIncrement?: boolean;
    IsComputed?: boolean;
}

function makeEntity(opts: {
    ID: string;
    Name: string;
    ParentID?: string | null;
    AllowRecordMerge?: boolean;
    DeleteType?: 'Hard' | 'Soft';
    AllowMultipleSubtypes?: boolean;
    Fields?: MockFieldSpec[];
}): EntityInfo {
    const fields = (opts.Fields ?? [{ Name: 'ID', IsPrimaryKey: true }]).map((f) => ({
        Name: f.Name,
        IsPrimaryKey: f.IsPrimaryKey ?? false,
        IsVirtual: f.IsVirtual ?? false,
        IsSpecialDateField: f.IsSpecialDateField ?? false,
        AutoIncrement: f.AutoIncrement ?? false,
        IsComputed: f.IsComputed ?? false,
        ReadOnly: f.IsPrimaryKey ?? false,
    }));
    const pkFields = fields.filter((f) => f.IsPrimaryKey);
    const e: Record<string, unknown> = {
        ID: opts.ID,
        Name: opts.Name,
        ParentID: opts.ParentID ?? null,
        AllowRecordMerge: opts.AllowRecordMerge ?? true,
        DeleteType: opts.DeleteType ?? 'Soft',
        AllowMultipleSubtypes: opts.AllowMultipleSubtypes ?? false,
        Fields: fields,
        PrimaryKeys: pkFields,
        FirstPrimaryKey: pkFields[0],
        ParentEntityInfo: null,
        ChildEntities: [] as EntityInfo[],
        EnableFieldLevelSecurity: false,
        FieldPermissions: [],
        FieldByName: (name: string) =>
            fields.find((f) => f.Name.toLowerCase() === name.toLowerCase()),
    };
    return e as unknown as EntityInfo;
}

function linkParentChild(parent: EntityInfo, child: EntityInfo): void {
    (child as unknown as { ParentEntityInfo: EntityInfo }).ParentEntityInfo = parent;
    (child as unknown as { ParentID: string }).ParentID = parent.ID;
    (parent as unknown as { ChildEntities: EntityInfo[] }).ChildEntities.push(child);
}

interface RecordedOp {
    op: string;
    entity: string;
    id?: string;
    fields?: Record<string, unknown>;
}

class FakeBaseEntity {
    public data: Record<string, unknown> = {};
    public loadedKey: string | undefined;
    public attachedParentKey: string | undefined;
    public isNew = false;

    constructor(
        public readonly entityName: string,
        private readonly provider: ISAMergeTestProvider,
    ) {}

    NewRecord(): void {
        this.isNew = true;
        this.data = {};
    }

    async InnerLoad(key: CompositeKey): Promise<boolean> {
        this.loadedKey = key.Values();
        const seed = this.provider.seedData.get(`${this.entityName}:${this.loadedKey}`);
        if (seed) {
            this.data = { ...seed };
        }
        return true;
    }

    async AttachToParent(parentKey: CompositeKey): Promise<boolean> {
        this.attachedParentKey = parentKey.Values();
        this.provider.ops.push({
            op: 'AttachToParent',
            entity: this.entityName,
            id: this.attachedParentKey,
        });
        return true;
    }

    Get(field: string): unknown {
        return this.data[field];
    }

    Set(field: string, value: unknown): void {
        this.data[field] = value;
    }

    async Save(): Promise<boolean> {
        if (this.provider.failSaveOnEntity === this.entityName) {
            return false;
        }
        if (this.entityName === 'MJ: Record Merge Logs' && !this.data['ID']) {
            this.data['ID'] = 'merge-log-1';
        }
        if (this.entityName === 'MJ: Record Merge Deletion Logs' && !this.data['ID']) {
            this.data['ID'] = 'merge-del-log-1';
        }
        this.provider.ops.push({
            op: 'Save',
            entity: this.entityName,
            id: this.attachedParentKey ?? this.loadedKey,
            fields: { ...this.data },
        });
        return true;
    }

    async Delete(): Promise<boolean> {
        this.provider.ops.push({
            op: 'Delete',
            entity: this.entityName,
            id: this.loadedKey,
        });
        return true;
    }
}

class ISAMergeTestProvider extends DatabaseProviderBase {
    public entities: EntityInfo[] = [];
    public ops: RecordedOp[] = [];
    public txEvents: string[] = [];
    /** Map of `${parentEntityName}:${pkValue}` -> child entity names */
    public isaChildrenMap = new Map<string, string[]>();
    /** Map of `${entityName}:${pkValue}` -> RecordDependency[] */
    public depsMap = new Map<string, RecordDependency[]>();
    /** Map of `${entityName}:${pkValue}` -> initial field values */
    public seedData = new Map<string, Record<string, unknown>>();
    public failSaveOnEntity: string | null = null;
    public testUser = { ID: 'user-1', Name: 'Tester', UserRoles: [] } as unknown as UserInfo;

    protected get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^$/; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(s: string, o: string): string { return `[${s}].[${o}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected async InternalExecuteQueryFromSpec(_s: QueryExecutionSpec, _u?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }

    async BeginTransaction(): Promise<void> { this.txEvents.push('BEGIN'); }
    async CommitTransaction(): Promise<void> { this.txEvents.push('COMMIT'); }
    async RollbackTransaction(): Promise<void> { this.txEvents.push('ROLLBACK'); }

    public override get CurrentUser(): UserInfo { return this.testUser; }
    public override get Entities(): EntityInfo[] { return this.entities; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this.entities.find((e) => e.Name.toLowerCase() === name.toLowerCase());
    }

    public override async FindISAChildEntities(
        entityInfo: EntityInfo,
        recordPKValue: string,
    ): Promise<{ ChildEntityName: string }[]> {
        const names = this.isaChildrenMap.get(`${entityInfo.Name}:${recordPKValue}`) ?? [];
        return names.map((ChildEntityName) => ({ ChildEntityName }));
    }

    public override async GetRecordDependencies(
        entityName: string,
        compositeKey: CompositeKey,
    ): Promise<RecordDependency[]> {
        return this.depsMap.get(`${entityName}:${compositeKey.Values()}`) ?? [];
    }

    public override async GetEntityObject<T extends BaseEntity = BaseEntity>(
        entityName: string,
    ): Promise<T> {
        return new FakeBaseEntity(entityName, this) as unknown as T;
    }
}

function buildPeopleSalesSchema(opts: {
    allowMultipleSubtypes?: boolean;
    salesContactDeleteType?: 'Hard' | 'Soft';
    salesContactAllowMerge?: boolean;
} = {}): ISAMergeTestProvider {
    const provider = new ISAMergeTestProvider();
    const people = makeEntity({
        ID: 'ent-people',
        Name: 'People',
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        AllowMultipleSubtypes: opts.allowMultipleSubtypes ?? true,
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email' },
            { Name: 'FirstName' },
            { Name: '__mj_DeletedAt', IsSpecialDateField: true },
        ],
    });
    const salesContacts = makeEntity({
        ID: 'ent-sales-contacts',
        Name: 'Sales Contacts',
        ParentID: 'ent-people',
        AllowRecordMerge: opts.salesContactAllowMerge ?? true,
        DeleteType: opts.salesContactDeleteType ?? 'Soft',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email', IsVirtual: true },
            { Name: 'LeadStatus' },
            { Name: 'OwnerUserID' },
            { Name: '__mj_CreatedAt', IsSpecialDateField: true },
        ],
    });
    const applicants = makeEntity({
        ID: 'ent-applicants',
        Name: 'Applicants',
        ParentID: 'ent-people',
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email', IsVirtual: true },
            { Name: 'ApplicationSource' },
        ],
    });
    linkParentChild(people, salesContacts);
    linkParentChild(people, applicants);

    const contactMethods = makeEntity({
        ID: 'ent-contact-methods',
        Name: 'Contact Methods',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'PersonID' }],
    });
    const dealContactRoles = makeEntity({
        ID: 'ent-deal-contact-roles',
        Name: 'Deal Contact Roles',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'SalesContactID' }],
    });
    const organizations = makeEntity({
        ID: 'ent-orgs',
        Name: 'Organizations',
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        AllowMultipleSubtypes: true,
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ParentID' }, { Name: 'Name' }],
    });
    const mergeLogs = makeEntity({ ID: 'ent-merge-logs', Name: 'MJ: Record Merge Logs' });
    const mergeDelLogs = makeEntity({ ID: 'ent-merge-del-logs', Name: 'MJ: Record Merge Deletion Logs' });

    provider.entities = [
        people,
        salesContacts,
        applicants,
        contactMethods,
        dealContactRoles,
        organizations,
        mergeLogs,
        mergeDelLogs,
    ];
    return provider;
}

describe('DatabaseProviderBase.MergeRecords (IS-A aware)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('merges two People that both have Sales Contacts (subtype collision)', async () => {
        const provider = buildPeopleSalesSchema();
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);

        // Dependencies: People has ContactMethod AND the IS-A PK-FK from Sales Contacts (which must be skipped)
        provider.depsMap.set(`People:${LOSER_ID}`, [
            { EntityName: 'People', RelatedEntityName: 'Sales Contacts', FieldName: 'ID', PrimaryKey: CompositeKey.FromID(LOSER_ID) },
            { EntityName: 'People', RelatedEntityName: 'Contact Methods', FieldName: 'PersonID', PrimaryKey: CompositeKey.FromID(DEP_ROW_1) },
        ]);
        // Sales Contacts has Deal Contact Roles
        provider.depsMap.set(`Sales Contacts:${LOSER_ID}`, [
            { EntityName: 'Sales Contacts', RelatedEntityName: 'Deal Contact Roles', FieldName: 'SalesContactID', PrimaryKey: CompositeKey.FromID(DEP_ROW_2) },
        ]);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];
        req.FieldMap = [{ FieldName: 'Email', Value: 'merged@example.com' }];
        req.SubtypeFieldMaps = [
            { EntityName: 'Sales Contacts', FieldMap: [{ FieldName: 'LeadStatus', Value: 'Qualified' }] },
        ];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        expect(provider.txEvents).toEqual(['BEGIN', 'COMMIT']);

        // Survivor root + subtype updated
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'People', id: SURVIVOR_ID, fields: { Email: 'merged@example.com' },
        });
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Sales Contacts', id: SURVIVOR_ID, fields: { LeadStatus: 'Qualified' },
        });
        // No AttachToParent since survivor already had Sales Contacts
        expect(provider.ops.filter((o) => o.op === 'AttachToParent')).toHaveLength(0);
        // Both subtype and root dependencies repointed
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Deal Contact Roles', id: DEP_ROW_2, fields: { SalesContactID: SURVIVOR_ID },
        });
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Contact Methods', id: DEP_ROW_1, fields: { PersonID: SURVIVOR_ID },
        });
        // IS-A PK-FK edge (Sales Contacts.ID) was NOT re-pointed via generic Save
        expect(provider.ops.find((o) => o.op === 'Save' && o.entity === 'Sales Contacts' && o.id === LOSER_ID)).toBeUndefined();
        // Loser deleted via leaf Sales Contacts
        expect(provider.ops).toContainEqual({
            op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID,
        });
    });

    it('transfers an IS-A subtype row from loser to survivor when survivor lacks that subtype', async () => {
        const provider = buildPeopleSalesSchema();
        // Survivor is a bare Person; loser has Sales Contacts
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);
        provider.seedData.set(`Sales Contacts:${LOSER_ID}`, {
            ID: LOSER_ID,
            Email: 'loser@example.com', // virtual parent field - must NOT be copied onto subtype
            LeadStatus: 'Hot',
            OwnerUserID: 'owner-99',
            __mj_CreatedAt: '2026-01-01', // special date field - must NOT be copied
        });
        provider.depsMap.set(`Sales Contacts:${LOSER_ID}`, [
            { EntityName: 'Sales Contacts', RelatedEntityName: 'Deal Contact Roles', FieldName: 'SalesContactID', PrimaryKey: CompositeKey.FromID(DEP_ROW_2) },
        ]);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        // Promoted survivor to Sales Contacts via AttachToParent
        expect(provider.ops).toContainEqual({
            op: 'AttachToParent', entity: 'Sales Contacts', id: SURVIVOR_ID,
        });
        // Copied only own-table writable fields
        expect(provider.ops).toContainEqual({
            op: 'Save',
            entity: 'Sales Contacts',
            id: SURVIVOR_ID,
            fields: { LeadStatus: 'Hot', OwnerUserID: 'owner-99' },
        });
        // Repointed subtype dependency after transfer, then deleted loser leaf
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Deal Contact Roles', id: DEP_ROW_2, fields: { SalesContactID: SURVIVOR_ID },
        });
        expect(provider.ops).toContainEqual({
            op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID,
        });
    });

    it('supports initiating merge directly from an IS-A child entity and handles overlapping sibling subtypes', async () => {
        const provider = buildPeopleSalesSchema({ allowMultipleSubtypes: true });
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts', 'Applicants']);
        provider.seedData.set(`Applicants:${LOSER_ID}`, {
            ID: LOSER_ID,
            ApplicationSource: 'Website',
        });

        const req = new RecordMergeRequest();
        req.EntityName = 'Sales Contacts'; // initiated from child!
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        // Applicants transferred onto survivor
        expect(provider.ops).toContainEqual({
            op: 'AttachToParent', entity: 'Applicants', id: SURVIVOR_ID,
        });
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Applicants', id: SURVIVOR_ID, fields: { ApplicationSource: 'Website' },
        });
        // Both loser leaves deleted
        expect(provider.ops).toContainEqual({ op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID });
        expect(provider.ops).toContainEqual({ op: 'Delete', entity: 'Applicants', id: LOSER_ID });
    });

    it('refuses merging incompatible subtypes when parent is disjoint (AllowMultipleSubtypes = false)', async () => {
        const provider = buildPeopleSalesSchema({ allowMultipleSubtypes: false });
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Applicants']);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        await expect(provider.MergeRecords(req, provider.testUser)).rejects.toThrow(/AllowMultipleSubtypes = false/);
        // Failed before opening a transaction or writing any merge log
        expect(provider.txEvents).toEqual([]);
        expect(provider.ops).toEqual([]);
    });

    it('refuses IS-A merge when a touched subtype is not DeleteType = Soft', async () => {
        const provider = buildPeopleSalesSchema({ salesContactDeleteType: 'Hard' });
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, []);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        await expect(provider.MergeRecords(req, provider.testUser)).rejects.toThrow(/DeleteType = 'Soft'/);
        expect(provider.txEvents).toEqual([]);
    });

    it('clears self-referencing ParentID instead of creating a cycle when survivor points to loser', async () => {
        const provider = buildPeopleSalesSchema();
        provider.depsMap.set(`Organizations:${LOSER_ID}`, [
            // Survivor's ParentID currently points to loser
            { EntityName: 'Organizations', RelatedEntityName: 'Organizations', FieldName: 'ParentID', PrimaryKey: CompositeKey.FromID(SURVIVOR_ID) },
            // Another org's ParentID points to loser (should be re-pointed to survivor)
            { EntityName: 'Organizations', RelatedEntityName: 'Organizations', FieldName: 'ParentID', PrimaryKey: CompositeKey.FromID(DEP_ROW_1) },
        ]);

        const req = new RecordMergeRequest();
        req.EntityName = 'Organizations';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Organizations', id: SURVIVOR_ID, fields: { ParentID: null },
        });
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Organizations', id: DEP_ROW_1, fields: { ParentID: SURVIVOR_ID },
        });
        expect(provider.ops).toContainEqual({
            op: 'Delete', entity: 'Organizations', id: LOSER_ID,
        });
    });

    it('rolls back transaction if dependency re-pointing fails', async () => {
        const provider = buildPeopleSalesSchema();
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);
        provider.depsMap.set(`Sales Contacts:${LOSER_ID}`, [
            { EntityName: 'Sales Contacts', RelatedEntityName: 'Deal Contact Roles', FieldName: 'SalesContactID', PrimaryKey: CompositeKey.FromID(DEP_ROW_2) },
        ]);
        provider.failSaveOnEntity = 'Deal Contact Roles';

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        await expect(provider.MergeRecords(req, provider.testUser)).rejects.toThrow(/Deal Contact Roles/);
        expect(provider.txEvents).toEqual(['BEGIN', 'ROLLBACK']);
    });
});
