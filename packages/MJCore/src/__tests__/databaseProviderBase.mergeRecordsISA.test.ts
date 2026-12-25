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
const LOSER_2_ID = '55555555-5555-5555-5555-555555555555';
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
    EnableFieldLevelSecurity?: boolean;
    DeniedReadFields?: string[];
    Fields?: MockFieldSpec[];
}): EntityInfo {
    const fields = (opts.Fields ?? [{ Name: 'ID', IsPrimaryKey: true }]).map((f) => ({
        Name: f.Name,
        CodeName: f.Name,
        IsPrimaryKey: f.IsPrimaryKey ?? false,
        IsVirtual: f.IsVirtual ?? false,
        IsSpecialDateField: f.IsSpecialDateField ?? false,
        AutoIncrement: f.AutoIncrement ?? false,
        IsComputed: f.IsComputed ?? false,
        ReadOnly: f.IsPrimaryKey ?? false,
    }));
    const pkFields = fields.filter((f) => f.IsPrimaryKey);
    const flsEnabled = opts.EnableFieldLevelSecurity ?? false;
    const deniedSet = new Set((opts.DeniedReadFields ?? []).map((n) => n.toLowerCase()));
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
        EnableFieldLevelSecurity: flsEnabled,
        FieldLevelSecurityApplies: flsEnabled,
        EffectiveReadFieldSecurityApplies: flsEnabled,
        GetDeniedReadFields: () => deniedSet,
        GetEffectiveDeniedReadFields: () => deniedSet,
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
        if (this.provider.deletedKeys.has(`${this.entityName}:${this.loadedKey}`)) {
            return false;
        }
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
        if (this.loadedKey) {
            this.provider.deletedKeys.add(`${this.entityName}:${this.loadedKey}`);
            // Simulate BaseEntity.Delete cascading up to the root unless the test explicitly
            // keeps the root live (e.g. to verify the post-leaf live-root safety check).
            if (!this.provider.keepRootAliveAfterLeafDelete) {
                const info = this.provider.EntityByName(this.entityName);
                let parent = info?.ParentEntityInfo ?? null;
                while (parent) {
                    this.provider.deletedKeys.add(`${parent.Name}:${this.loadedKey}`);
                    parent = parent.ParentEntityInfo ?? null;
                }
            }
        }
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
    /** Keys marked deleted during the test so subsequent InnerLoad returns false */
    public deletedKeys = new Set<string>();
    /** When true, leaf deletes do not cascade-delete the root (simulates #7122 overlapping sibling retention) */
    public keepRootAliveAfterLeafDelete = false;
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
    peopleDeleteType?: 'Hard' | 'Soft';
    salesContactDeleteType?: 'Hard' | 'Soft';
    salesContactAllowMerge?: boolean;
    salesContactFLS?: boolean;
    salesContactDeniedReadFields?: string[];
} = {}): ISAMergeTestProvider {
    const provider = new ISAMergeTestProvider();
    const people = makeEntity({
        ID: '10000000-0000-0000-0000-000000000001',
        Name: 'People',
        AllowRecordMerge: true,
        DeleteType: opts.peopleDeleteType ?? 'Soft',
        AllowMultipleSubtypes: opts.allowMultipleSubtypes ?? true,
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email' },
            { Name: 'FirstName' },
            { Name: '__mj_DeletedAt', IsSpecialDateField: true },
        ],
    });
    const salesContacts = makeEntity({
        ID: '10000000-0000-0000-0000-000000000002',
        Name: 'Sales Contacts',
        ParentID: people.ID,
        AllowRecordMerge: opts.salesContactAllowMerge ?? true,
        DeleteType: opts.salesContactDeleteType ?? 'Soft',
        AllowMultipleSubtypes: true,
        EnableFieldLevelSecurity: opts.salesContactFLS ?? false,
        DeniedReadFields: opts.salesContactDeniedReadFields ?? [],
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email', IsVirtual: true },
            { Name: 'LeadStatus' },
            { Name: 'OwnerUserID' },
            { Name: 'CommissionTier' },
            { Name: '__mj_CreatedAt', IsSpecialDateField: true },
        ],
    });
    const enterpriseContacts = makeEntity({
        ID: '10000000-0000-0000-0000-000000000009',
        Name: 'Enterprise Contacts',
        ParentID: salesContacts.ID,
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'AccountTier' },
        ],
    });
    const applicants = makeEntity({
        ID: '10000000-0000-0000-0000-000000000003',
        Name: 'Applicants',
        ParentID: people.ID,
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true },
            { Name: 'Email', IsVirtual: true },
            { Name: 'ApplicationSource' },
        ],
    });
    linkParentChild(people, salesContacts);
    linkParentChild(salesContacts, enterpriseContacts);
    linkParentChild(people, applicants);

    const contactMethods = makeEntity({
        ID: '10000000-0000-0000-0000-000000000004',
        Name: 'Contact Methods',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'PersonID' }],
    });
    const dealContactRoles = makeEntity({
        ID: '10000000-0000-0000-0000-000000000005',
        Name: 'Deal Contact Roles',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'SalesContactID' }],
    });
    const organizations = makeEntity({
        ID: '10000000-0000-0000-0000-000000000006',
        Name: 'Organizations',
        AllowRecordMerge: true,
        DeleteType: 'Soft',
        AllowMultipleSubtypes: true,
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'ParentID' }, { Name: 'Name' }],
    });
    const mergeLogs = makeEntity({ ID: '10000000-0000-0000-0000-000000000007', Name: 'MJ: Record Merge Logs' });
    const mergeDelLogs = makeEntity({ ID: '10000000-0000-0000-0000-000000000008', Name: 'MJ: Record Merge Deletion Logs' });

    provider.entities = [
        people,
        salesContacts,
        enterpriseContacts,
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

    it('allows a Hard-delete IS-A parent to merge bare records when neither record has subtype rows', async () => {
        const provider = buildPeopleSalesSchema({ peopleDeleteType: 'Hard' });
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, []);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        expect(provider.txEvents).toEqual(['BEGIN', 'COMMIT']);
        expect(provider.ops).toContainEqual({ op: 'Delete', entity: 'People', id: LOSER_ID });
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

    it('transfers an IS-A subtype row from loser to survivor and applies SubtypeFieldMaps overrides', async () => {
        const provider = buildPeopleSalesSchema();
        // Survivor is a bare Person; loser has Sales Contacts
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);
        provider.seedData.set(`Sales Contacts:${LOSER_ID}`, {
            ID: LOSER_ID,
            Email: 'loser@example.com', // virtual parent field - must NOT be copied onto subtype
            LeadStatus: 'Hot',
            OwnerUserID: 'owner-99',
            CommissionTier: 'Gold',
            __mj_CreatedAt: '2026-01-01', // special date field - must NOT be copied
        });
        provider.depsMap.set(`Sales Contacts:${LOSER_ID}`, [
            { EntityName: 'Sales Contacts', RelatedEntityName: 'Deal Contact Roles', FieldName: 'SalesContactID', PrimaryKey: CompositeKey.FromID(DEP_ROW_2) },
        ]);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];
        req.SubtypeFieldMaps = [
            { EntityName: 'Sales Contacts', FieldMap: [{ FieldName: 'LeadStatus', Value: 'Customer' }] },
        ];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        // Promoted survivor to Sales Contacts via AttachToParent
        expect(provider.ops).toContainEqual({
            op: 'AttachToParent', entity: 'Sales Contacts', id: SURVIVOR_ID,
        });
        // Copied own-table writable fields AND applied SubtypeFieldMaps override on LeadStatus
        expect(provider.ops).toContainEqual({
            op: 'Save',
            entity: 'Sales Contacts',
            id: SURVIVOR_ID,
            fields: { LeadStatus: 'Customer', OwnerUserID: 'owner-99', CommissionTier: 'Gold' },
        });
        // Repointed subtype dependency after transfer, then deleted loser leaf
        expect(provider.ops).toContainEqual({
            op: 'Save', entity: 'Deal Contact Roles', id: DEP_ROW_2, fields: { SalesContactID: SURVIVOR_ID },
        });
        expect(provider.ops).toContainEqual({
            op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID,
        });
    });

    it('transfers subtype once when two losers share a subtype the survivor lacked', async () => {
        const provider = buildPeopleSalesSchema();
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_2_ID}`, ['Sales Contacts']);
        provider.seedData.set(`Sales Contacts:${LOSER_ID}`, { ID: LOSER_ID, LeadStatus: 'Hot' });
        provider.seedData.set(`Sales Contacts:${LOSER_2_ID}`, { ID: LOSER_2_ID, LeadStatus: 'Warm' });

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID), CompositeKey.FromID(LOSER_2_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        // Only the first loser should trigger AttachToParent; second sees survivor already holds Sales Contacts
        expect(provider.ops.filter((o) => o.op === 'AttachToParent' && o.entity === 'Sales Contacts')).toHaveLength(1);
        expect(provider.ops).toContainEqual({ op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID });
        expect(provider.ops).toContainEqual({ op: 'Delete', entity: 'Sales Contacts', id: LOSER_2_ID });
    });

    it('discovers and transfers multi-level (grandchild) IS-A hierarchies top-down', async () => {
        const provider = buildPeopleSalesSchema();
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`Sales Contacts:${LOSER_ID}`, ['Enterprise Contacts']);
        provider.seedData.set(`Sales Contacts:${LOSER_ID}`, { ID: LOSER_ID, LeadStatus: 'Enterprise' });
        provider.seedData.set(`Enterprise Contacts:${LOSER_ID}`, { ID: LOSER_ID, AccountTier: 'Strategic' });

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        const attachOrder = provider.ops.filter((o) => o.op === 'AttachToParent').map((o) => o.entity);
        expect(attachOrder).toEqual(['Sales Contacts', 'Enterprise Contacts']);
        // Only the deepest leaf (Enterprise Contacts) is directly deleted
        expect(provider.ops.filter((o) => o.op === 'Delete')).toEqual([
            { op: 'Delete', entity: 'Enterprise Contacts', id: LOSER_ID },
        ]);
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

    it('explicitly deletes loser root if leaf deletes leave root row still live (#7122 overlapping sibling safety)', async () => {
        const provider = buildPeopleSalesSchema({ allowMultipleSubtypes: true });
        provider.keepRootAliveAfterLeafDelete = true;
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts', 'Applicants']);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        const result = await provider.MergeRecords(req, provider.testUser);

        expect(result.Success).toBe(true);
        expect(provider.ops.filter((o) => o.op === 'Delete')).toEqual([
            { op: 'Delete', entity: 'Sales Contacts', id: LOSER_ID },
            { op: 'Delete', entity: 'Applicants', id: LOSER_ID },
            { op: 'Delete', entity: 'People', id: LOSER_ID },
        ]);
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
        expect(provider.txEvents).toEqual([]);
        expect(provider.ops).toEqual([]);
    });

    it('refuses IS-A merge when a touched subtype has AllowRecordMerge = false', async () => {
        const provider = buildPeopleSalesSchema({ salesContactAllowMerge: false });
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, []);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];

        await expect(provider.MergeRecords(req, provider.testUser)).rejects.toThrow(/does not allow record merging/);
        expect(provider.txEvents).toEqual([]);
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

    it('enforces field-level security on SubtypeFieldMaps before opening a transaction', async () => {
        const provider = buildPeopleSalesSchema({
            salesContactFLS: true,
            salesContactDeniedReadFields: ['CommissionTier'],
        });
        const intern = {
            ID: 'user-intern',
            Name: 'Intern',
            UserRoles: [{ RoleID: 'role-intern', Role: 'Intern' }],
        } as unknown as UserInfo;
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, ['Sales Contacts']);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, ['Sales Contacts']);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];
        req.SubtypeFieldMaps = [
            { EntityName: 'Sales Contacts', FieldMap: [{ FieldName: 'CommissionTier', Value: 'Platinum' }] },
        ];

        await expect(provider.MergeRecords(req, intern)).rejects.toThrow();
        expect(provider.txEvents).toEqual([]);
        expect(provider.ops).toEqual([]);
    });

    it('rejects SubtypeFieldMaps entries naming an entity outside the IS-A hierarchy', async () => {
        const provider = buildPeopleSalesSchema();
        provider.isaChildrenMap.set(`People:${SURVIVOR_ID}`, []);
        provider.isaChildrenMap.set(`People:${LOSER_ID}`, []);

        const req = new RecordMergeRequest();
        req.EntityName = 'People';
        req.SurvivingRecordCompositeKey = CompositeKey.FromID(SURVIVOR_ID);
        req.RecordsToMerge = [CompositeKey.FromID(LOSER_ID)];
        req.SubtypeFieldMaps = [
            { EntityName: 'Organizations', FieldMap: [{ FieldName: 'Name', Value: 'Oops' }] },
        ];

        await expect(provider.MergeRecords(req, provider.testUser)).rejects.toThrow(/not an IS-A subtype of People/);
        expect(provider.txEvents).toEqual([]);
    });

    it('clears survivor self-reference and skips loser self-reference on same-entity ParentID', async () => {
        const provider = buildPeopleSalesSchema();
        provider.depsMap.set(`Organizations:${LOSER_ID}`, [
            // Loser pointing to itself (must be skipped, not saved before delete)
            { EntityName: 'Organizations', RelatedEntityName: 'Organizations', FieldName: 'ParentID', PrimaryKey: CompositeKey.FromID(LOSER_ID) },
            // Survivor's ParentID currently points to loser (must be cleared to null to avoid self-cycle)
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
        // Loser self-reference was NOT saved
        expect(provider.ops.find((o) => o.op === 'Save' && o.entity === 'Organizations' && o.id === LOSER_ID)).toBeUndefined();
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
