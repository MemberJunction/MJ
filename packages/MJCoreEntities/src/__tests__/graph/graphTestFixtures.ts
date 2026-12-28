/**
 * Shared fixtures for the semantic-graph unit tests: a fake metadata + RunView + RunQuery provider
 * whose reads honour the user they run as (a per-user row filter stands in for row-level security),
 * and builders for users, entities and graph rows.
 *
 * The fake answers only the filter shapes graph code emits (`[GraphID] = '…'`, `[GraphID] IN (…)`,
 * `[Status] IN (…)`, `[Status] = '…'`, and a whole-filter `[pk] IN (…)`); everything else is ignored,
 * and the engine's own frontier matching does the rest. Every read is logged with the user it ran as.
 */
import {
    AllMetadata,
    ApplicationInfo,
    AuditLogTypeInfo,
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    CompositeKey,
    EntityAlternateBaseViewInfo,
    EntityDependency,
    EntityInfo,
    EntityPermissionType,
    EntityRecordNameInput,
    EntityRecordNameResult,
    EntitySearchResult,
    EntityUserPermissionInfo,
    FullTextSearchParams,
    FullTextSearchResult,
    GetEntityObjectOptions,
    GetRecordDependenciesOptions,
    IFileSystemProvider,
    ILocalStorageProvider,
    IMetadataProvider,
    IRunQueryProvider,
    IRunViewProvider,
    IsPlatformSQL,
    LibraryInfo,
    MetadataInfo,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    ProviderConfigDataBase,
    ProviderType,
    QueryCategoryInfo,
    QueryDependencyInfo,
    QueryEntityInfo,
    QueryExecutionSpec,
    QueryFieldInfo,
    QueryInfo,
    QueryParameterInfo,
    QueryPermissionInfo,
    QuerySQLInfo,
    RecordDependency,
    RecordMergeRequest,
    RecordMergeResult,
    RoleInfo,
    RowLevelSecurityFilterInfo,
    SQLDialectInfo,
    SearchEntityParams,
    TransactionGroupBase,
    UserInfo,
    type DatasetItemFilterType,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityMergeOptions,
    type ExplorerNavigationItem,
    type PlatformSQL,
    type RunQueryParams,
    type RunQueryResult,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ComputeQueryFingerprintAsync, QueryDefinitionRowsFromEngine } from '../../custom/approvals';
import { MJQueryEntityExtended } from '../../custom/MJQueryEntityExtended';
import { MJQueryDependencyEntity, MJQueryEntityEntity } from '../../generated/entity_subclasses';
import type { GraphSnapshotRecord } from '../../graph/BaseGraphEdgeProvider';

export const IDS = {
    GraphTypeCanon: '11111111-1111-4111-8111-111111111101',
    GraphCanon: '11111111-1111-4111-8111-111111111102',
    GraphNetwork: '11111111-1111-4111-8111-111111111103',
    GraphDisabled: '11111111-1111-4111-8111-111111111104',
    EntityMeta: '22222222-2222-4222-8222-222222222201',
    FieldMeta: '22222222-2222-4222-8222-222222222202',
    AbvMeta: '22222222-2222-4222-8222-222222222203',
    QueryMeta: '22222222-2222-4222-8222-222222222204',
    ConceptMeta: '22222222-2222-4222-8222-222222222205',
    EdgesMeta: '22222222-2222-4222-8222-222222222206',
    Invoices: '33333333-3333-4333-8333-333333333301',
    Accounts: '33333333-3333-4333-8333-333333333302',
    Contacts: '33333333-3333-4333-8333-333333333303',
    AccountContacts: '33333333-3333-4333-8333-333333333304',
    SecretDeals: '33333333-3333-4333-8333-333333333305',
    InvoicesAccountFkField: '44444444-4444-4444-8444-444444444401',
    InvoicesOpenAbv: '55555555-5555-4555-8555-555555555501',
    InvoicesBrokenAbv: '55555555-5555-4555-8555-555555555502',
    QueryArAging: '66666666-6666-4666-8666-666666666601',
    QueryBaseInvoices: '66666666-6666-4666-8666-666666666602',
    QueryRestricted: '66666666-6666-4666-8666-666666666603',
    ConceptOpenAr: '77777777-7777-4777-8777-777777777701',
    ConceptRevenue: '77777777-7777-4777-8777-777777777702',
    ConceptHidden: '77777777-7777-4777-8777-777777777703',
    EdgeTypeDescribes: '88888888-8888-4888-8888-888888888801',
    EdgeTypeMeasures: '88888888-8888-4888-8888-888888888802',
    EdgeTypeBroader: '88888888-8888-4888-8888-888888888803',
    EdgeTypeRelated: '88888888-8888-4888-8888-888888888804',
    EdgeTypeReads: '88888888-8888-4888-8888-888888888805',
} as const;

export type FakeRow = GraphSnapshotRecord;

export function MakeUser(id: string, roles: string[] = ['Analyst'], type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r) => ({ UserID: id, RoleID: `role-${r}`, Role: r })),
    });
}

/**
 * Entity read rule for the fake: which roles may read, whether reads are row-filtered (RLS), and which
 * fields each role is denied (field-level security: the row still comes back, without those columns).
 */
export interface FakeEntityRule {
    ReadRoles?: string[] | 'all';
    RowFiltered?: boolean;
    DeniedReadFieldsByRole?: Record<string, string[]>;
}

/** Lower-cased field names `user` may not read on an entity with `rule`. */
function deniedReadFields(rule: FakeEntityRule, user: UserInfo): Set<string> {
    const denied = new Set<string>();
    for (const role of roleNames(user)) {
        for (const field of rule.DeniedReadFieldsByRole?.[role] ?? []) {
            denied.add(field.toLowerCase());
        }
    }
    return denied;
}

export interface FakeEntitySpec {
    ID: string;
    Name: string;
    NameField?: string;
    Description?: string;
    Icon?: string;
    ParentID?: string;
    Fields?: Array<{ ID: string; Name: string; RelatedEntityID?: string; RelatedEntity?: string; Description?: string }>;
    AlternateBaseViews?: Array<{ ID: string; Name: string; Description?: string; IsUsable: boolean; ParentID?: string; ViewName?: string; Status?: string }>;
    Rule?: FakeEntityRule;
}

function roleNames(user: UserInfo): string[] {
    return (user.UserRoles ?? []).map((r) => String(r.Role));
}

class FakeEntityInfo extends EntityInfo {
    private readonly _rule: FakeEntityRule;
    private readonly _fakeAbvs: EntityAlternateBaseViewInfo[];

    public constructor(spec: FakeEntitySpec) {
        const hasId = (spec.Fields ?? []).some((f) => f.Name.toLowerCase() === 'id');
        const entityFields = [
            ...(hasId ? [] : [{ ID: `${spec.ID}-pk`, EntityID: spec.ID, Name: 'ID', IsPrimaryKey: true, IsNameField: spec.NameField === 'ID', Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true }]),
            ...(spec.Fields ?? []).map((f) => ({
                ID: f.ID,
                EntityID: spec.ID,
                Name: f.Name,
                IsPrimaryKey: f.Name.toLowerCase() === 'id',
                IsNameField: spec.NameField === f.Name,
                RelatedEntityID: f.RelatedEntityID ?? null,
                RelatedEntity: f.RelatedEntity ?? null,
                Description: f.Description ?? null,
                Type: 'nvarchar',
                ReadOnly: false,
                AllowUpdateAPI: true,
            })),
            ...(spec.NameField && spec.NameField !== 'ID' && !(spec.Fields ?? []).some((f) => f.Name === spec.NameField)
                ? [{ ID: `${spec.ID}-name`, EntityID: spec.ID, Name: spec.NameField, IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true }]
                : []),
        ];
        super({
            ID: spec.ID,
            Name: spec.Name,
            DisplayName: spec.Name,
            Description: spec.Description ?? null,
            Icon: spec.Icon ?? null,
            ParentID: spec.ParentID ?? null,
            Status: 'Active',
            EntityFields: entityFields,
        });
        this._rule = spec.Rule ?? { ReadRoles: 'all' };
        this._fakeAbvs = (spec.AlternateBaseViews ?? []).map(
            (abv) =>
                new EntityAlternateBaseViewInfo({
                    ID: abv.ID,
                    EntityID: spec.ID,
                    Name: abv.Name,
                    Description: abv.Description ?? null,
                    IsUsable: abv.IsUsable,
                    ParentID: abv.ParentID ?? null,
                    ViewName: abv.ViewName ?? abv.Name,
                    Status: abv.Status ?? 'Active',
                }),
        );
    }

    public override get AlternateBaseViews(): EntityAlternateBaseViewInfo[] {
        return this._fakeAbvs;
    }

    public override get FieldLevelSecurityApplies(): boolean {
        return this._rule.DeniedReadFieldsByRole !== undefined;
    }

    public override GetUserPermisions(user: UserInfo): EntityUserPermissionInfo {
        const canRead =
            this._rule.ReadRoles === 'all' ||
            this._rule.ReadRoles === undefined ||
            roleNames(user).some((r) => (this._rule.ReadRoles as string[]).includes(r));
        const perms = new EntityUserPermissionInfo();
        perms.Entity = this;
        perms.User = user;
        perms.CanRead = canRead;
        perms.CanCreate = false;
        perms.CanUpdate = false;
        perms.CanDelete = false;
        return perms;
    }

    public override UserExemptFromRowLevelSecurity(user: UserInfo, _type?: EntityPermissionType): boolean {
        return this.GetUserPermisions(user).CanRead && this._rule.RowFiltered !== true;
    }

    public override GetDeniedReadFields(user: UserInfo): Set<string> {
        return deniedReadFields(this._rule, user);
    }

    public override IsFieldReadableByUser(fieldName: string | null | undefined, user: UserInfo | null | undefined): boolean {
        if (!fieldName || !user) {
            return true;
        }
        return !deniedReadFields(this._rule, user).has(fieldName.trim().toLowerCase());
    }
}

export function MakeFakeEntityInfo(spec: FakeEntitySpec): EntityInfo {
    return new FakeEntityInfo(spec);
}

function makeEntity(spec: FakeEntitySpec): EntityInfo {
    return new FakeEntityInfo(spec);
}

/** Entities every graph test shares: the metadata entities plus a small business schema. */
export function StandardEntitySpecs(overrides: Partial<Record<string, FakeEntityRule>> = {}): FakeEntitySpec[] {
    const rule = (name: string): FakeEntityRule | undefined => overrides[name];
    return [
        { ID: IDS.EntityMeta, Name: 'MJ: Entities', NameField: 'Name', Rule: rule('MJ: Entities') },
        { ID: IDS.FieldMeta, Name: 'MJ: Entity Fields', NameField: 'Name', Rule: rule('MJ: Entity Fields') },
        { ID: IDS.AbvMeta, Name: 'MJ: Entity Alternate Base Views', NameField: 'Name', Rule: rule('MJ: Entity Alternate Base Views') },
        { ID: IDS.QueryMeta, Name: 'MJ: Queries', NameField: 'Name', Rule: rule('MJ: Queries') },
        {
            ID: IDS.ConceptMeta,
            Name: 'MJ: Graph Concepts',
            NameField: 'Name',
            Fields: [{ ID: 'f-concept-desc', Name: 'Description' }],
            Rule: rule('MJ: Graph Concepts'),
        },
        { ID: IDS.EdgesMeta, Name: 'MJ: Graph Edges', Rule: rule('MJ: Graph Edges') },
        { ID: '22222222-2222-4222-8222-222222222210', Name: 'MJ: Graphs', NameField: 'Name', Rule: rule('MJ: Graphs') },
        { ID: '22222222-2222-4222-8222-222222222211', Name: 'MJ: Graph Types', NameField: 'Name' },
        { ID: '22222222-2222-4222-8222-222222222212', Name: 'MJ: Graph Edge Types', NameField: 'Name' },
        { ID: '22222222-2222-4222-8222-222222222213', Name: 'MJ: Graph Edge Type Endpoints' },
        { ID: '22222222-2222-4222-8222-222222222214', Name: 'MJ: Graph Edge Providers', NameField: 'Name' },
        { ID: '22222222-2222-4222-8222-222222222215', Name: 'MJ: Graph Concept Types', NameField: 'Name' },
        { ID: '22222222-2222-4222-8222-222222222216', Name: 'MJ: Graph Authority Tiers', NameField: 'Name' },
        { ID: IDS.Accounts, Name: 'Accounts', NameField: 'Name', Rule: rule('Accounts') },
        {
            ID: IDS.Invoices,
            Name: 'Invoices',
            NameField: 'InvoiceNumber',
            Description: 'Customer billing invoices',
            ParentID: IDS.Accounts,
            Fields: [{ ID: IDS.InvoicesAccountFkField, Name: 'AccountID', RelatedEntityID: IDS.Accounts, RelatedEntity: 'Accounts', Description: 'Owning account FK' }],
            AlternateBaseViews: [
                { ID: IDS.InvoicesOpenAbv, Name: 'vwInvoicesOpen', Description: 'Unpaid open invoices', IsUsable: true, ViewName: 'vwInvoicesOpen', Status: 'Active' },
                { ID: IDS.InvoicesBrokenAbv, Name: 'vwInvoicesBroken', Description: 'Unusable view', IsUsable: false, ViewName: 'vwInvoicesBroken', Status: 'Disabled' },
            ],
            Rule: rule('Invoices'),
        },
        { ID: IDS.Contacts, Name: 'Contacts', NameField: 'FullName', Rule: rule('Contacts') },
        {
            ID: IDS.AccountContacts,
            Name: 'AccountContacts',
            Fields: [
                { ID: 'f-ac-account', Name: 'AccountID', RelatedEntityID: IDS.Accounts, RelatedEntity: 'Accounts' },
                { ID: 'f-ac-contact', Name: 'ContactID', RelatedEntityID: IDS.Contacts, RelatedEntity: 'Contacts' },
                { ID: 'f-ac-role', Name: 'Role' },
            ],
            Rule: rule('AccountContacts'),
        },
        { ID: IDS.SecretDeals, Name: 'SecretDeals', NameField: 'Title', Rule: rule('SecretDeals') ?? { ReadRoles: ['Executive'] } },
    ];
}

export interface ReadLogEntry {
    EntityName: string;
    UserID: string | undefined;
    Filter: string;
    MaxRows?: number;
    OrderBy?: string;
}

/**
 * Fake provider. `Rows[entityName]` holds the table; `HiddenFor[userId]` lists `entityName|recordId`
 * keys that user's reads never return (row-level security). Reads by a user without read permission
 * on the entity fail, as the server does.
 */
export class FakeGraphProvider implements IMetadataProvider, IRunViewProvider, IRunQueryProvider {
    public Entities: EntityInfo[];
    public Rows: Record<string, FakeRow[]> = {};
    public HiddenFor: Record<string, string[]> = {};
    public ReadLog: ReadLogEntry[] = [];
    public QueryLog: Array<{ Params: RunQueryParams; UserID: string | undefined }> = [];
    public QueryRows: FakeRow[] = [];
    public Authorizations: AuthorizationInfo[] = [];
    public AuthorizationRoles: AuthorizationRoleInfo[] = [];
    public Applications: ApplicationInfo[] = [];
    public Roles: RoleInfo[] = [];
    public RowLevelSecurityFilters: RowLevelSecurityFilterInfo[] = [];
    public AuditLogTypes: AuditLogTypeInfo[] = [];
    public Queries: QueryInfo[] = [];
    public QueryFields: QueryFieldInfo[] = [];
    public QueryCategories: QueryCategoryInfo[] = [];
    public QueryPermissions: QueryPermissionInfo[] = [];
    public QueryEntities: QueryEntityInfo[] = [];
    public QueryParameters: QueryParameterInfo[] = [];
    public QueryDependencies: QueryDependencyInfo[] = [];
    public SQLDialects: SQLDialectInfo[] = [];
    public QuerySQLs: QuerySQLInfo[] = [];
    public Libraries: LibraryInfo[] = [];
    public VisibleExplorerNavigationItems: ExplorerNavigationItem[] = [];
    public AllExplorerNavigationItems: ExplorerNavigationItem[] = [];
    public LatestRemoteMetadata: MetadataInfo[] = [];
    public LatestLocalMetadata: MetadataInfo[] = [];
    public AllMetadata: AllMetadata = new AllMetadata();
    public ProviderType: ProviderType = 'Database';
    public DatabaseConnection: null = null;
    public InstanceConnectionString: string = 'fake-graph-provider';
    public CurrentUser: UserInfo = new UserInfo(null, { ID: 'fake-current-user', Name: 'Fake User', Type: 'User', IsActive: true });

    public get ConfigData(): ProviderConfigDataBase {
        return new ProviderConfigDataBase({}, '', [], [], false);
    }

    public get LocalStorageProvider(): ILocalStorageProvider {
        throw new Error('LocalStorageProvider not implemented in FakeGraphProvider');
    }

    public get FileSystemProvider(): IFileSystemProvider | null {
        return null;
    }

    public LocalMetadataObsolete(): boolean {
        return false;
    }

    public async Config(): Promise<boolean> {
        return true;
    }

    public async Refresh(): Promise<boolean> {
        return true;
    }

    public async RefreshIfNeeded(): Promise<boolean> {
        return false;
    }

    public async CheckToSeeIfRefreshNeeded(): Promise<boolean> {
        return false;
    }

    public async RefreshRemoteMetadataTimestamps(): Promise<boolean> {
        return true;
    }

    public async SaveLocalMetadataToStorage(): Promise<void> {}

    public async RemoveLocalMetadataFromStorage(): Promise<void> {}

    public GetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;
    public GetEntityObject<T extends BaseEntity>(entityName: string, loadKey: CompositeKey, contextUser?: UserInfo): Promise<T>;
    public async GetEntityObject<T extends BaseEntity>(
        _entityName: string,
        _loadKeyOrUser?: CompositeKey | UserInfo,
        _contextUser?: UserInfo,
    ): Promise<T> {
        throw new Error('GetEntityObject not implemented in FakeGraphProvider');
    }

    public async GetEntityObjectWithOptions<T extends BaseEntity>(
        _entityName: string,
        _options: GetEntityObjectOptions,
        _contextUser?: UserInfo,
    ): Promise<T> {
        throw new Error('GetEntityObjectWithOptions not implemented in FakeGraphProvider');
    }

    public async GetRecordDependencies(
        _entityName: string,
        _compositeKey: CompositeKey,
        _contextUserOrOptions?: UserInfo | GetRecordDependenciesOptions,
        _options?: GetRecordDependenciesOptions,
    ): Promise<RecordDependency[]> {
        return [];
    }

    public async GetRecordDuplicates(_params: PotentialDuplicateRequest): Promise<PotentialDuplicateResponse> {
        throw new Error('GetRecordDuplicates not implemented in FakeGraphProvider');
    }

    public async GetEntityDependencies(): Promise<EntityDependency[]> {
        return [];
    }

    public async MergeRecords(_request: RecordMergeRequest): Promise<RecordMergeResult> {
        throw new Error('MergeRecords not implemented in FakeGraphProvider');
    }

    public async GetEntityRecordName(): Promise<string> {
        return '';
    }

    public async GetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        return [];
    }

    public async GetCachedRecordName(): Promise<string | undefined> {
        return undefined;
    }

    public HasCachedRecordName(): boolean {
        return false;
    }

    public GetCachedRecordNameOnlyIfCached(): string | undefined {
        return undefined;
    }

    public SetCachedRecordName(): void {}

    public async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }

    public async SetRecordFavoriteStatus(): Promise<void> {}

    public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('CreateTransactionGroup not implemented in FakeGraphProvider');
    }

    public async GetDatasetByName(): Promise<DatasetResultType> {
        throw new Error('GetDatasetByName not implemented in FakeGraphProvider');
    }

    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        throw new Error('GetDatasetStatusByName not implemented in FakeGraphProvider');
    }

    public async GetAndCacheDatasetByName(): Promise<DatasetResultType> {
        throw new Error('GetAndCacheDatasetByName not implemented in FakeGraphProvider');
    }

    public async GetLocalDatasetTimestamp(): Promise<Date> {
        return new Date(0);
    }

    public async IsDatasetCacheUpToDate(): Promise<boolean> {
        return true;
    }

    public async GetCachedDataset(): Promise<DatasetResultType> {
        throw new Error('GetCachedDataset not implemented in FakeGraphProvider');
    }

    public async CacheDataset(): Promise<void> {}

    public async IsDatasetCached(): Promise<boolean> {
        return false;
    }

    public GetDatasetCacheKey(datasetName: string): string {
        return datasetName;
    }

    public async ClearDatasetCache(): Promise<void> {}

    public async RunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        return Promise.all(params.map((p) => this.RunQuery(p, contextUser)));
    }

    public async ExecuteQueryFromSpec(_spec: QueryExecutionSpec, _contextUser?: UserInfo): Promise<RunQueryResult> {
        throw new Error('ExecuteQueryFromSpec not implemented in FakeGraphProvider');
    }

    public async FullTextSearch(_params: FullTextSearchParams): Promise<FullTextSearchResult> {
        throw new Error('FullTextSearch not implemented in FakeGraphProvider');
    }

    public async SearchEntity(_params: SearchEntityParams): Promise<EntitySearchResult[]> {
        return [];
    }

    public async SearchEntities(params: SearchEntityParams[]): Promise<EntitySearchResult[][]> {
        return params.map(() => []);
    }

    public constructor(specs: FakeEntitySpec[] = StandardEntitySpecs()) {
        this.Entities = specs.map(makeEntity);
    }

    /**
     * Engines bind the FIRST provider they are configured with (`BaseEngine.SetProvider` is
     * first-wins), so a test file shares one fake and resets it per test instead of making new ones.
     */
    public Reset(rows: Record<string, FakeRow[]>, specs: FakeEntitySpec[] = StandardEntitySpecs()): this {
        this.Entities = specs.map(makeEntity);
        // Simulate SQL table DEFAULT NULL for ScopeEntityID/ScopeRecordID on full MJ: Graphs rows when omitted in mock fixtures
        const normalizedRows: Record<string, FakeRow[]> = { ...rows };
        if (Array.isArray(normalizedRows['MJ: Graphs'])) {
            normalizedRows['MJ: Graphs'] = normalizedRows['MJ: Graphs'].map((g) => ({
                ScopeEntityID: null,
                ScopeRecordID: null,
                ...g,
            }));
        }
        this.Rows = normalizedRows;
        this.HiddenFor = {};
        this.ReadLog = [];
        this.QueryLog = [];
        this.QueryRows = [];
        this.ProviderType = 'Database';
        return this;
    }

    public EntityByName(name: string): EntityInfo | undefined {
        const lower = name?.trim().toLowerCase();
        return this.Entities.find((e) => e.Name.toLowerCase() === lower);
    }

    public EntityByID(id: string): EntityInfo | undefined {
        return this.Entities.find((e) => UUIDsEqual(e.ID, id));
    }

    public async RunView<T = FakeRow>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> {
        const entityName = params.EntityName ?? '';
        const filter = SqlText(params.ExtraFilter);
        this.ReadLog.push({ EntityName: entityName, UserID: user?.ID, Filter: filter, MaxRows: params.MaxRows, OrderBy: params.OrderBy === undefined ? undefined : SqlText(params.OrderBy) });
        const entity = this.EntityByName(entityName);
        if (entity && user && !entity.GetUserPermisions(user).CanRead) {
            return Result<T>([], false, `User ${user.ID} cannot read ${entityName}`);
        }
        const hidden = new Set((user ? this.HiddenFor[user.ID] ?? [] : []).map((k) => k.toLowerCase()));
        let rows = (this.Rows[entityName] ?? []).filter((r) => !hidden.has(`${entityName}|${String(r['ID'])}`.toLowerCase()));
        rows = ApplyKnownFilters(rows, filter);
        if (POLICY_READ_ENTITIES.has(entityName) || filter.includes('[EdgeType]')) {
            rows = ApplyConjunctiveFilters(rows, filter);
        }
        const denied = entity && user ? entity.GetDeniedReadFields(user) : new Set<string>();
        if (denied.size > 0) {
            // The provider drops a denied column but still returns the row.
            rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !denied.has(k.toLowerCase()))));
        }
        if (params.AfterKey && params.AfterKey.KeyValuePairs.length === 1) {
            const afterVal = String(params.AfterKey.KeyValuePairs[0].Value ?? '');
            rows = rows
                .slice()
                .sort((a, b) => String(a['ID'] ?? '').localeCompare(String(b['ID'] ?? '')))
                .filter((r) => String(r['ID'] ?? '') > afterVal);
        }
        if (params.MaxRows && params.MaxRows > 0) {
            const start = params.StartRow && params.StartRow > 0 ? params.StartRow : 0;
            rows = rows.slice(start, start + params.MaxRows);
        } else if (params.StartRow && params.StartRow > 0) {
            rows = rows.slice(params.StartRow);
        }
        return Result<T>(rows as T[], true, '');
    }

    public async RunViews<T = FakeRow>(params: RunViewParams[], user?: UserInfo): Promise<RunViewResult<T>[]> {
        return Promise.all(params.map((p) => this.RunView<T>(p, user)));
    }

    public async RunQuery(params: RunQueryParams, user?: UserInfo): Promise<RunQueryResult> {
        this.QueryLog.push({ Params: params, UserID: user?.ID });
        const rows = params.MaxRows ? this.QueryRows.slice(0, params.MaxRows) : this.QueryRows;
        return {
            Success: true,
            QueryID: 'q',
            QueryName: params.QueryName ?? '',
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: this.QueryRows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        } as RunQueryResult;
    }

    /**
     * Traversal reads of `entityName`, optionally only those run as `userId`. Provenance reads made by
     * graph access policies are excluded; {@link PolicyReadsOf} returns those.
     */
    public ReadsOf(entityName: string, userId?: string): ReadLogEntry[] {
        return this.ReadLog.filter(
            (r) => r.EntityName === entityName && !IsAccessPolicyRead(r) && (userId === undefined || r.UserID === userId),
        );
    }

    /** Reads of `entityName` made by graph access policies. */
    public PolicyReadsOf(entityName: string): ReadLogEntry[] {
        return this.ReadLog.filter((r) => r.EntityName === entityName && IsAccessPolicyRead(r));
    }
}

/** The SQL text of a `RunViewParams` fragment (graph code passes plain strings; a `PlatformSQL` reads its default). */
function SqlText(value: string | PlatformSQL | undefined): string {
    return IsPlatformSQL(value) ? value.default : (value ?? '');
}

function Result<T>(rows: T[], success: boolean, error: string): RunViewResult<T> {
    return { Success: success, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1, ErrorMessage: error, UserViewRunID: '' } as RunViewResult<T>;
}

function ListValues(list: string): string[] {
    return Array.from(list.matchAll(/'([^']*)'/g)).map((m) => m[1]);
}

/** Applies the filter shapes graph code emits; unknown clauses are ignored. */
function ApplyKnownFilters(rows: FakeRow[], filter: string): FakeRow[] {
    let result = rows;
    const graphEq = /\[GraphID\] = '([^']+)'/.exec(filter);
    if (graphEq) {
        result = result.filter((r) => UUIDsEqual(String(r['GraphID']), graphEq[1]));
    }
    const graphIn = /\[GraphID\] IN \(([^)]*)\)/.exec(filter);
    if (graphIn) {
        const ids = ListValues(graphIn[1]).map((v) => NormalizeUUID(v));
        result = result.filter((r) => ids.includes(NormalizeUUID(String(r['GraphID']))));
    }
    const statusIn = /\[Status\] IN \(([^)]*)\)/.exec(filter);
    if (statusIn) {
        const statuses = ListValues(statusIn[1]);
        result = result.filter((r) => statuses.includes(String(r['Status'])));
    }
    const statusEq = /\[Status\] = '([^']+)'/.exec(filter);
    if (statusEq) {
        result = result.filter((r) => String(r['Status']) === statusEq[1]);
    }
    const edgeTypeIn = /\[EdgeTypeID\] IN \(([^)]*)\)/.exec(filter);
    if (edgeTypeIn) {
        const ids = ListValues(edgeTypeIn[1]).map((v) => NormalizeUUID(v));
        result = result.filter((r) => ids.includes(NormalizeUUID(String(r['EdgeTypeID']))));
    }
    const pkIn = /^\[?(\w+)\]? IN \(([^)]*)\)$/.exec(filter.trim());
    if (pkIn) {
        const ids = ListValues(pkIn[2]).map((v) => v.toLowerCase());
        result = result.filter((r) => ids.includes(String(r[pkIn[1]]).toLowerCase()));
    }
    const pkEq = /^\[?ID\]? = '([^']+)'$/.exec(filter.trim());
    if (pkEq) {
        result = result.filter((r) => String(r['ID']).toLowerCase() === pkEq[1].toLowerCase());
    }
    // GraphPermissionProvider filters: `(UserID='...') OR (RoleID IN (...))` or `UserID='...' AND PermissionLevel='None' AND GraphID IN (...)`.
    const userOrRole = /^\(UserID='([^']+)'\)\s+OR\s+\(RoleID IN \(([^)]*)\)\)$/i.exec(filter.trim());
    if (userOrRole) {
        const uid = userOrRole[1].toLowerCase();
        const roleIds = new Set(ListValues(userOrRole[2]).map((v) => v.toLowerCase()));
        result = result.filter(
            (r) =>
                (r['UserID'] != null && String(r['UserID']).toLowerCase() === uid) ||
                (r['RoleID'] != null && roleIds.has(String(r['RoleID']).toLowerCase())),
        );
    }
    const userAndDeny = /UserID='([^']+)'\s+AND\s+PermissionLevel='None'\s+AND\s+GraphID\s+IN\s*\(([^)]*)\)/i.exec(filter.trim());
    if (userAndDeny) {
        const uid = userAndDeny[1].toLowerCase();
        const gids = new Set(ListValues(userAndDeny[2]).map((v) => NormalizeUUID(v)));
        result = result.filter(
            (r) =>
                r['UserID'] != null &&
                String(r['UserID']).toLowerCase() === uid &&
                r['PermissionLevel'] === 'None' &&
                gids.has(NormalizeUUID(String(r['GraphID']))),
        );
    }
    const scopeEntityEq = /\[ScopeEntityID\] = '([^']+)'/.exec(filter);
    if (scopeEntityEq) {
        result = result.filter((r) => r['ScopeEntityID'] != null && UUIDsEqual(String(r['ScopeEntityID']), scopeEntityEq[1]));
    }
    const scopeLowerIn = /LOWER\(\[ScopeRecordID\]\) IN \(([^)]*)\)/i.exec(filter);
    const scopeExactIn = /(?<!LOWER\()\[ScopeRecordID\] IN \(([^)]*)\)/.exec(filter);
    if (scopeLowerIn || scopeExactIn) {
        const lowerSet = scopeLowerIn ? new Set(ListValues(scopeLowerIn[1]).map((v) => v.toLowerCase())) : null;
        const exactSet = scopeExactIn ? new Set(ListValues(scopeExactIn[1])) : null;
        result = result.filter((r) => {
            if (r['ScopeRecordID'] == null) return false;
            const raw = String(r['ScopeRecordID']);
            if (lowerSet && lowerSet.has(raw.toLowerCase())) return true;
            if (exactSet && exactSet.has(raw)) return true;
            return false;
        });
    }
    if (/\[ScopeEntityID\] IS NULL AND \[ScopeRecordID\] IS NULL/i.test(filter)) {
        result = result.filter((r) => r['ScopeEntityID'] == null && r['ScopeRecordID'] == null);
    }
    return result;
}

/** Entities read only by graph access policies, whose filters the conjunctive pass applies in full. */
const POLICY_READ_ENTITIES = new Set(['MJ: Content Items', 'MJ: Content Item Chunks', 'MJ: Entity Record Documents']);

/** A provenance read made by a graph access policy (a concept's SourcedFrom edges). */
function IsAccessPolicyRead(entry: ReadLogEntry): boolean {
    return entry.Filter.includes("[EdgeType] = 'SourcedFrom'");
}

/** Fields the shapes above already handle; the conjunctive pass leaves them alone. */
const HANDLED_FIELDS = new Set(['graphid', 'status']);

/**
 * Applies `[Field] = 'v'` and `[Field] IN ('a', ...)` clauses of a filter that is a plain AND of such
 * clauses (the shape access policies emit). A filter containing OR is left to the shapes above. A
 * `1 = 0` clause matches nothing.
 */
function ApplyConjunctiveFilters(rows: FakeRow[], filter: string): FakeRow[] {
    if (/\bOR\b/i.test(filter)) {
        return rows;
    }
    if (/\b1 = 0\b/.test(filter)) {
        return [];
    }
    let result = rows;
    for (const m of filter.matchAll(/\[(\w+)\] = '([^']*)'/g)) {
        const [field, value] = [m[1], m[2]];
        if (!HANDLED_FIELDS.has(field.toLowerCase()) && field !== 'ID') {
            result = result.filter((r) => String(r[field] ?? '').toLowerCase() === value.toLowerCase());
        }
    }
    for (const m of filter.matchAll(/\[(\w+)\] IN \(([^)]*)\)/g)) {
        const field = m[1];
        if (!HANDLED_FIELDS.has(field.toLowerCase()) && filter.trim() !== m[0]) {
            const values = ListValues(m[2]).map((v) => v.toLowerCase());
            result = result.filter((r) => values.includes(String(r[field] ?? '').toLowerCase()));
        }
    }
    return result;
}

/** Graph metadata rows for the engine's configs. */
export function CanonMetadataRows(): Record<string, FakeRow[]> {
    return {
        'MJ: Graph Types': [{ ID: IDS.GraphTypeCanon, Name: 'Canon', IsCanon: true, Status: 'Active' }],
        'MJ: Graphs': [
            { ID: IDS.GraphCanon, Name: 'MJ Canon', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Active' },
            { ID: IDS.GraphNetwork, Name: 'Member Network', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'OnDemand', Status: 'Active' },
            { ID: IDS.GraphDisabled, Name: 'Old Graph', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'Preload', Status: 'Disabled' },
        ],
        'MJ: Graph Edge Types': [
            { ID: IDS.EdgeTypeDescribes, Name: 'Describes', InverseName: 'Described By', IsDirected: true, DefaultWeight: 0.7, AllowStored: true, GraphID: null },
            { ID: IDS.EdgeTypeMeasures, Name: 'Measures', InverseName: 'Measured By', IsDirected: true, DefaultWeight: 0.9, AllowStored: true, GraphID: null },
            { ID: IDS.EdgeTypeBroader, Name: 'Broader Than', InverseName: 'Narrower Than', IsDirected: true, DefaultWeight: 0.8, AllowStored: true, GraphID: null },
            { ID: IDS.EdgeTypeRelated, Name: 'Related To', InverseName: null, IsDirected: false, DefaultWeight: 0.5, AllowStored: true, GraphID: null },
        ],
        'MJ: Graph Edge Type Endpoints': [],
        'MJ: Graph Edge Providers': [],
        'MJ: Graph Concepts': [
            {
                ID: IDS.ConceptOpenAr,
                GraphID: IDS.GraphCanon,
                Graph: 'MJ Canon',
                Name: 'Open AR',
                Synonyms: JSON.stringify(['Unpaid Invoices', 'Receivables']),
                Description: 'Unpaid customer invoices past billing date',
                Specification: 'Balance > 0 AND Status = Open',
                AuthorityTier: 'BoardPolicy',
                ConceptType: 'Metric',
                Status: 'Approved',
            },
            { ID: IDS.ConceptRevenue, GraphID: IDS.GraphCanon, Graph: 'MJ Canon', Name: 'Net Revenue', Synonyms: 'Bookings', Description: 'Recognized net revenue', ConceptType: 'Metric', Status: 'Approved' },
            { ID: IDS.ConceptHidden, GraphID: IDS.GraphCanon, Graph: 'MJ Canon', Name: 'Executive Bonus Pool', Synonyms: null, Description: 'Confidential', ConceptType: 'Metric', Status: 'Approved' },
        ],
        'MJ: Graph Concept Types': [],
        'MJ: Graph Authority Tiers': [],
        'MJ: Graph Edges': [],
    };
}

let edgeSeq = 0;

/** A stored edge row between two nodes. */
export function StoredEdge(
    graphId: string,
    edgeTypeId: string,
    edgeTypeName: string,
    source: { EntityID: string; EntityName: string; RecordID: string },
    target: { EntityID: string; EntityName: string; RecordID: string },
    weight: number,
    status: 'Approved' | 'Proposed' | 'Rejected' = 'Approved',
    id?: string,
): FakeRow {
    edgeSeq++;
    return {
        ID: id ?? `e0000000-0000-4000-8000-${String(edgeSeq).padStart(12, '0')}`,
        GraphID: graphId,
        Graph: '',
        EdgeTypeID: edgeTypeId,
        EdgeType: edgeTypeName,
        SourceEntityID: source.EntityID,
        SourceEntity: source.EntityName,
        SourceRecordID: source.RecordID,
        TargetEntityID: target.EntityID,
        TargetEntity: target.EntityName,
        TargetRecordID: target.RecordID,
        Weight: weight,
        Description: null,
        Attributes: null,
        Origin: 'Declared',
        Status: status,
        Confidence: null,
    };
}

export const NODE = {
    Concept: (id: string) => ({ EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: id }),
    Abv: (id: string) => ({ EntityID: IDS.AbvMeta, EntityName: 'MJ: Entity Alternate Base Views', RecordID: id }),
    Query: (id: string) => ({ EntityID: IDS.QueryMeta, EntityName: 'MJ: Queries', RecordID: id }),
    Entity: (id: string) => ({ EntityID: IDS.EntityMeta, EntityName: 'MJ: Entities', RecordID: id }),
    Account: (id: string) => ({ EntityID: IDS.Accounts, EntityName: 'Accounts', RecordID: id }),
    Deal: (id: string) => ({ EntityID: IDS.SecretDeals, EntityName: 'SecretDeals', RecordID: id }),
};

/** Options for constructing a test `MJQueryEntityExtended` stub with a valid approval fingerprint. */
export interface FakeApprovedQueryOptions {
    ID: string;
    Name: string;
    CategoryPath?: string;
    Description?: string | null;
    Status?: MJQueryEntityExtended['Status'];
    SQL?: string;
    CanRunFor?: (u: UserInfo) => boolean;
}

const FAKE_QUERY_ENTITY_INFO = makeEntity({
    ID: IDS.QueryMeta,
    Name: 'MJ: Queries',
    NameField: 'Name',
    Fields: [
        { ID: 'f-q-id', Name: 'ID' },
        { ID: 'f-q-name', Name: 'Name' },
        { ID: 'f-q-cat', Name: 'CategoryPath' },
        { ID: 'f-q-desc', Name: 'Description' },
        { ID: 'f-q-status', Name: 'Status' },
        { ID: 'f-q-sql', Name: 'SQL' },
        { ID: 'f-q-tpl', Name: 'UsesTemplate' },
        { ID: 'f-q-eds', Name: 'ExternalDataSourceID' },
        { ID: 'f-q-afp', Name: 'ApprovedFingerprint' },
        { ID: 'f-q-aat', Name: 'ApprovedAt' },
        { ID: 'f-q-aby', Name: 'ApprovedByUserID' },
    ],
});

const FAKE_QUERY_ENTITY_LINK_INFO = makeEntity({
    ID: '22222222-2222-4222-8222-222222222221',
    Name: 'MJ: Query Entities',
    Fields: [
        { ID: 'f-qe-id', Name: 'ID' },
        { ID: 'f-qe-qid', Name: 'QueryID' },
        { ID: 'f-qe-eid', Name: 'EntityID' },
        { ID: 'f-qe-ent', Name: 'Entity' },
        { ID: 'f-qe-abvid', Name: 'AlternateBaseViewID' },
        { ID: 'f-qe-abv', Name: 'AlternateBaseView' },
    ],
});

const FAKE_QUERY_DEP_INFO = makeEntity({
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'MJ: Query Dependencies',
    Fields: [
        { ID: 'f-qd-id', Name: 'ID' },
        { ID: 'f-qd-qid', Name: 'QueryID' },
        { ID: 'f-qd-did', Name: 'DependsOnQueryID' },
        { ID: 'f-qd-dep', Name: 'DependsOnQuery' },
        { ID: 'f-qd-ref', Name: 'ReferencePath' },
        { ID: 'f-qd-alias', Name: 'Alias' },
    ],
});

class FakeApprovedQueryEntity extends MJQueryEntityExtended {
    private readonly _canRunFor?: (u: UserInfo) => boolean;
    private readonly _fakeCategoryPath: string;

    public constructor(canRunFor: ((u: UserInfo) => boolean) | undefined, categoryPath: string) {
        super(FAKE_QUERY_ENTITY_INFO);
        this._canRunFor = canRunFor;
        this._fakeCategoryPath = categoryPath;
    }

    public override get CategoryPath(): string {
        return this._fakeCategoryPath;
    }

    public override UserCanRun(user: UserInfo): { canRun: boolean; deniedEntities: string[] } {
        const canRun = this._canRunFor ? this._canRunFor(user) : true;
        return {
            canRun,
            deniedEntities: canRun ? [] : ['Invoices'],
        };
    }
}

/** Build a mock `MJQueryEntityExtended` carrying a real SHA-256 `ApprovedFingerprint` when approved. */
export async function MakeFakeApprovedQuery(options: FakeApprovedQueryOptions): Promise<MJQueryEntityExtended> {
    const status = options.Status ?? 'Approved';
    const sql = options.SQL ?? `SELECT '${options.Name}' AS QueryName`;
    const approvedFingerprint = status === 'Approved'
        ? await ComputeQueryFingerprintAsync(
              { SQL: sql, UsesTemplate: false, ExternalDataSourceID: null },
              QueryDefinitionRowsFromEngine(options.ID),
          )
        : null;
    const entity = new FakeApprovedQueryEntity(options.CanRunFor, options.CategoryPath ?? '');
    await entity.LoadFromData({
        ID: options.ID,
        Name: options.Name,
        CategoryPath: options.CategoryPath ?? '',
        Description: options.Description === undefined ? `${options.Name} description` : options.Description,
        Status: status,
        SQL: sql,
        UsesTemplate: false,
        ExternalDataSourceID: null,
        ApprovedFingerprint: approvedFingerprint,
        ApprovedAt: status === 'Approved' ? new Date('2026-01-01T00:00:00.000Z') : null,
        ApprovedByUserID: null,
    });
    return entity;
}

/** Build typed `MJQueryEntityEntity` instances for stubbing `QueryEngine.Instance.QueryEntities`. */
export async function MakeFakeQueryEntities(
    rows: Array<{
        ID?: string;
        QueryID: string;
        EntityID: string;
        Entity?: string;
        AlternateBaseViewID?: string | null;
        AlternateBaseView?: string | null;
    }>,
): Promise<MJQueryEntityEntity[]> {
    return Promise.all(
        rows.map(async (row, idx) => {
            const entity = new MJQueryEntityEntity(FAKE_QUERY_ENTITY_LINK_INFO);
            await entity.LoadFromData({
                ID: row.ID ?? `qe-${idx + 1}`,
                QueryID: row.QueryID,
                EntityID: row.EntityID,
                Entity: row.Entity ?? '',
                AlternateBaseViewID: row.AlternateBaseViewID ?? null,
                AlternateBaseView: row.AlternateBaseView ?? null,
            });
            return entity;
        }),
    );
}

/** Build typed `MJQueryDependencyEntity` instances for stubbing `QueryEngine.Instance.QueryDependencies`. */
export async function MakeFakeQueryDependencies(
    rows: Array<{
        ID?: string;
        QueryID: string;
        DependsOnQueryID: string;
        DependsOnQuery?: string;
        ReferencePath?: string;
        Alias?: string | null;
    }>,
): Promise<MJQueryDependencyEntity[]> {
    return Promise.all(
        rows.map(async (row, idx) => {
            const entity = new MJQueryDependencyEntity(FAKE_QUERY_DEP_INFO);
            await entity.LoadFromData({
                ID: row.ID ?? `qd-${idx + 1}`,
                QueryID: row.QueryID,
                DependsOnQueryID: row.DependsOnQueryID,
                DependsOnQuery: row.DependsOnQuery ?? '',
                ReferencePath: row.ReferencePath ?? '',
                Alias: row.Alias ?? null,
            });
            return entity;
        }),
    );
}
