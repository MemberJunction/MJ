/**
 * Declared columns at the database provider's read paths: RunView select list, filter and sort,
 * single-record and related-row loads, user search, view-property filters, dataset items and the
 * RunView cache key. The declaring entity has field security off; its column reads `Test Actions`,
 * which is closed to the restricted role in each of three ways. The same applies to a foreign-key
 * name that copies the column. An allowed user always asks first.
 */

import { describe, it, expect, vi } from 'vitest';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import {
    SaveSQLResult,
    DeleteSQLResult,
    EntityInfo,
    EntityFieldInfo,
    UserInfo,
    UserRoleInfo,
    ProviderType,
    PotentialDuplicateResponse,
    DatasetResultType,
    DatasetStatusResultType,
    ILocalStorageProvider,
    IMetadataProvider,
    EntityRelationshipInfo,
    FieldSecurityError,
    UserViewProperty,
    RowLevelSecurityFilterInfo,
    FieldSecurityDenialMessage,
} from '@memberjunction/core';
import type { RunQueryResult, RunViewParams, RunViewResult } from '@memberjunction/core';
import { CompositeKey } from '@memberjunction/core';
import { RecordMergeResult } from '@memberjunction/core';
import { TransactionGroupBase } from '@memberjunction/core';
import { QueryExecutionSpec } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return {
                Config: vi.fn(),
                Encrypt: vi.fn(),
                IsEncrypted: vi.fn().mockReturnValue(false),
                GetKeyByID: vi.fn().mockReturnValue({ Marker: '$ENC$' }),
            };
        },
    },
}));

// ---------------------------------------------------------------------------
// Concrete subclass exposing the protected members under test.
// Stub block patterned after SearchSQLTestProvider in createViewUserSearchSQL.test.ts.
// ---------------------------------------------------------------------------
class DeclaredColumnTestProvider extends GenericDatabaseProvider {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;
    private _entities: EntityInfo[] = [];

    public seedEntities(entities: EntityInfo[]): void {
        this._entities = entities;
    }
    private _filters: RowLevelSecurityFilterInfo[] = [];
    public seedRowFilters(filters: RowLevelSecurityFilterInfo[]): void { this._filters = filters; }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] { return this._filters; }
    public RunViewAs(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        return this.InternalRunView(params, user);
    }
    public override get Entities(): EntityInfo[] { return this._entities; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find(e => e.Name.trim().toLowerCase() === name?.trim().toLowerCase());
    }

    public fieldString(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null, user?: UserInfo): string {
        return this.getRunTimeViewFieldString(params, viewEntity, user);
    }
    public loadSelectList(entityInfo: EntityInfo, user?: UserInfo): string {
        return this.buildFieldSecuritySelectList(entityInfo, user);
    }
    public searchSQL(entityInfo: EntityInfo, term: string, user?: UserInfo): string {
        return this.createViewUserSearchSQL(entityInfo, term, user);
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        return this._entities.find(e => e.ID.toLowerCase() === id?.trim().toLowerCase());
    }
    public relatedRowsSQL(relInfo: EntityRelationshipInfo, relEntityInfo: EntityInfo, pkValue: string, user: UserInfo): string | null {
        return this.BuildParameterizedRelatedRowsLoadSQL(relInfo, relEntityInfo, pkValue, true, user)?.sql ?? null;
    }
    public viewPropertyValues(viewEntity: MJUserViewEntityExtended, entityInfo: EntityInfo, params: RunViewParams, user: UserInfo): void {
        this.ResolveRunViewPropertyValues(viewEntity, entityInfo, params, user);
    }
    public datasetDenied(entityInfo: EntityInfo, user: UserInfo): Set<string> {
        return this['datasetItemDeniedFields']('Declared Column Dataset', entityInfo, user);
    }

    // --- Abstract-member implementations (just enough to satisfy the type system) ---
    protected get UUIDFunctionPattern(): RegExp { return DeclaredColumnTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return DeclaredColumnTestProvider._defaultPattern; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }

    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    protected get AllowRefresh(): boolean { return false; }
    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): object { return {}; }
    public async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected async InternalGetEntityRecordNames(): Promise<{ EntityID: string; PrimaryKey: CompositeKey; RecordName: string }[]> { return []; }
    public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public async SetRecordFavoriteStatus(): Promise<void> {}
    protected async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [] }; }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _user?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported');
    }
    protected async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(null as unknown as IMetadataProvider, {}); }
    public async GetRecordDependencies(): Promise<{ EntityName: string; RelatedEntityName: string; FieldName: string; PrimaryKey: CompositeKey; }[]> { return []; }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        return { EntityName: '', PrimaryKey: new CompositeKey(), DuplicateRunDetailMatchRecords: [] } as unknown as PotentialDuplicateResponse;
    }
    public async MergeRecords(): Promise<RecordMergeResult> {
        return { Success: false, OverallStatus: 'Error', RecordMergeLogID: '', RecordStatus: [], Request: {} as unknown as RecordMergeResult['Request'], KeyValueOfSurvivingRecord: new CompositeKey() } as unknown as RecordMergeResult;
    }
    public async GetDatasetByName(): Promise<DatasetResultType> {
        return { Success: false, Status: 'Error', Results: [], LatestUpdateDate: new Date(), EntityUpdateDates: [] } as unknown as DatasetResultType;
    }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        return { Success: false, Status: 'Error', LatestUpdateDate: new Date(), EntityUpdateDates: [] } as unknown as DatasetStatusResultType;
    }
    public get InstanceConnectionString(): string { return 'declared-column-read-test'; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return {} as TransactionGroupBase; }
    public get LocalStorageProvider(): ILocalStorageProvider {
        return {
            GetItem: async () => null,
            SetItem: async () => {},
            Remove: async () => {},
        } as unknown as ILocalStorageProvider;
    }
}

// ---------------------------------------------------------------------------
// The world: `RecordName` on the declaring entity reads the name of a `Test Actions` record. The
// referrer's FK name column copies it. Neither of those two entities has field security of its own.
// ---------------------------------------------------------------------------

const ADMIN_ROLE = '30000000-0000-0000-0000-000000000001';
const RESTRICTED_ROLE = '30000000-0000-0000-0000-000000000002';
const ACTIONS_ID = '31000000-0000-0000-0000-000000000001';
const DECLARING_ID = '31000000-0000-0000-0000-000000000002';
const REFERRER_ID = '31000000-0000-0000-0000-000000000003';
const DECLARING_ENTITY = 'Test Entity Actions';
const REFERRER_ENTITY = 'Test Entity Action Params';
const OWN_COLUMN = 'RecordName';
const REFERRER_COLUMN = 'Entity Action';
const PARENT_KEY = '32000000-0000-0000-0000-000000000001';
const FILTER_ID = '33000000-0000-0000-0000-000000000001';
const ACTIONS_ENTITY = 'Test Actions';

/** How `Test Actions` is closed to the restricted role. */
type Closing = 'a denied field' | 'a row filter' | 'no read permission';

interface FieldSpec {
    Name: string;
    Type?: string;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    IsVirtual?: boolean;
    RelatedEntityID?: string;
    RelatedEntityNameFieldMap?: string;
    Searchable?: boolean;
    ReadRules?: Array<[string, string]>;
    /** Sources of the field's `DeclaredColumn` record. */
    Sources?: Array<{ Entity: string; Field: string }>;
}

function entity(provider: IMetadataProvider, id: string, name: string, fields: FieldSpec[], extra: Record<string, unknown> = {}): EntityInfo {
    const table = name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: id, Name: name, SchemaName: '__mj', BaseTable: table, BaseView: `vw${table}`, BaseViewGenerated: true,
        IncludeInAPI: true,
        Permissions: [ADMIN_ROLE, RESTRICTED_ROLE].map(roleID => ({ EntityID: id, RoleID: roleID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true })),
        ...extra,
        Fields: fields.map((f, i) => ({
            ID: `${id}-f${i}`, EntityID: id, Entity: name, Sequence: i + 1, Name: f.Name,
            CodeName: f.Name.replace(/[^A-Za-z0-9_]/g, '_'), Type: f.Type ?? 'nvarchar', Length: 200,
            IsPrimaryKey: f.IsPrimaryKey ?? false, IsNameField: f.IsNameField ?? false, IsVirtual: f.IsVirtual ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null, RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
            IncludeInUserSearchAPI: f.Searchable ?? false, UserSearchPredicateAPI: 'Contains',
            Configuration: f.Sources ? JSON.stringify({ DeclaredColumn: { Sources: f.Sources } }) : null,
            EntityFieldPermissions: (f.ReadRules ?? []).map(([roleID, access]) => ({
                ID: `${id}-f${i}-${roleID}`, EntityFieldID: `${id}-f${i}`, RoleID: roleID,
                ReadAccess: access, UpdateAccess: 'No Access', CreateAccess: 'No Access',
            })),
        })),
    }, provider);
}

function actionsEntity(provider: IMetadataProvider, closing: Closing): EntityInfo {
    const restrictedName = closing === 'a denied field' ? 'Deny' : 'Allow';
    return entity(provider, ACTIONS_ID, ACTIONS_ENTITY, [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, ReadRules: [[ADMIN_ROLE, 'Allow'], [RESTRICTED_ROLE, 'Allow']] },
        { Name: 'Name', IsNameField: true, ReadRules: [[ADMIN_ROLE, 'Allow'], [RESTRICTED_ROLE, restrictedName]] },
    ], {
        EnableFieldLevelSecurity: closing === 'a denied field',
        Permissions: [ADMIN_ROLE, RESTRICTED_ROLE].map((RoleID) => ({
            EntityID: ACTIONS_ID, RoleID, Type: 'Allow',
            CanRead: !(closing === 'no read permission' && RoleID === RESTRICTED_ROLE),
            ReadRLSFilterID: closing === 'a row filter' && RoleID === RESTRICTED_ROLE ? FILTER_ID : null,
        })),
    });
}

function buildWorld(provider: IMetadataProvider, closing: Closing): EntityInfo[] {
    const newColumns = { AdditionalSchemaInfo: { NewColumns: [{ Name: OWN_COLUMN }] } };
    const declaring = entity(provider, DECLARING_ID, DECLARING_ENTITY, [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'ActionID', Type: 'uniqueidentifier', RelatedEntityID: ACTIONS_ID },
        { Name: 'Label', Searchable: true },
        { Name: OWN_COLUMN, IsVirtual: true, IsNameField: true, Searchable: true, Sources: [{ Entity: ACTIONS_ENTITY, Field: 'Name' }] },
    ], { Configuration: JSON.stringify(newColumns) });
    const referrer = entity(provider, REFERRER_ID, REFERRER_ENTITY, [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'EntityActionID', Type: 'uniqueidentifier', RelatedEntityID: DECLARING_ID, RelatedEntityNameFieldMap: REFERRER_COLUMN },
        { Name: 'Value', Searchable: true },
        { Name: REFERRER_COLUMN, IsVirtual: true, Searchable: true, Sources: [{ Entity: DECLARING_ENTITY, Field: OWN_COLUMN }] },
    ]);
    return [actionsEntity(provider, closing), declaring, referrer];
}

function buildUser(roleID: string, id: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = id;
    u.Email = `${id}@example.com`;
    u.IsActive = true;
    (u as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: id, RoleID: roleID, Role: `Role-${roleID}` })];
    return u;
}

function setup(closing: Closing): DeclaredColumnTestProvider {
    const provider = new DeclaredColumnTestProvider();
    provider.seedRowFilters([new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Mine', FilterText: "Owner = 'me'" })]);
    provider.seedEntities(buildWorld(provider as unknown as IMetadataProvider, closing));
    return provider;
}

function entityNamed(provider: DeclaredColumnTestProvider, name: string): EntityInfo {
    const found = provider.EntityByName(name);
    if (!found) throw new Error(`fixture entity ${name} missing`);
    return found;
}

/** A saved view declaring one property that filters `field`. */
function viewFiltering(e: EntityInfo, field: string): MJUserViewEntityExtended {
    const property: UserViewProperty = { Name: 'Match', Type: 'string', Target: { Field: field, Operator: '=' } };
    return { ID: 'view-1', Name: 'Named', EntityID: e.ID, Columns: [], ViewEntityInfo: e, PropertiesObject: [property] } as unknown as MJUserViewEntityExtended;
}

/** The one-to-many relationship whose related rows live on `e`, joined by `joinField`. */
function relationshipTo(e: EntityInfo, joinField: string): EntityRelationshipInfo {
    return new EntityRelationshipInfo({ Type: 'One To Many', RelatedEntityID: e.ID, RelatedEntity: e.Name, RelatedEntityJoinField: joinField, RelatedEntityBaseView: e.BaseView });
}

const admin = () => buildUser(ADMIN_ROLE, 'admin-user');
const restricted = () => buildUser(RESTRICTED_ROLE, 'restricted-user');

const COLUMNS = [
    { label: 'the declared column', entityName: DECLARING_ENTITY, column: OWN_COLUMN, plain: 'Label', joinField: 'ActionID' },
    { label: 'a referrer FK name column', entityName: REFERRER_ENTITY, column: REFERRER_COLUMN, plain: 'Value', joinField: 'EntityActionID' },
];

const CLOSINGS: Closing[] = ['a denied field', 'a row filter', 'no read permission'];
const CASES = CLOSINGS.flatMap((closing) => COLUMNS.map((c) => ({ ...c, closing })));

describe.each(CASES)('$label, source closed by $closing', ({ closing, entityName, column, plain, joinField }) => {
    const quoted = `[${column}]`;

    it('RunView select list: dropped from an explicit Fields list and from the implicit list', () => {
        const provider = setup(closing);
        const explicit = (user: UserInfo) => provider.fieldString({ EntityName: entityName, Fields: [plain, column] } as RunViewParams, null, user);
        expect(explicit(admin())).toContain(quoted);
        expect(explicit(restricted())).not.toContain(quoted);
        expect(explicit(restricted())).toContain(`[${plain}]`);
        const implicit = provider.fieldString({ EntityName: entityName } as RunViewParams, null, restricted());
        expect(implicit).not.toContain(quoted);
        expect(implicit).not.toBe('*');
        expect(provider.fieldString({ EntityName: entityName } as RunViewParams, null, admin())).toBe('*');
    });

    it('single-record Load: the SELECT list leaves the column out for the restricted user only', () => {
        const provider = setup(closing);
        const e = entityNamed(provider, entityName);
        expect(provider.loadSelectList(e, admin())).toBe('*');
        expect(provider.loadSelectList(e, restricted())).not.toContain(quoted);
        expect(provider.loadSelectList(e, restricted())).toContain(`[${plain}]`);
    });

    it('related-row loads: the related entity\'s SELECT list leaves the column out for the restricted user only', () => {
        const provider = setup(closing);
        const e = entityNamed(provider, entityName);
        const restrictedSQL = provider.relatedRowsSQL(relationshipTo(e, joinField), e, PARENT_KEY, restricted());
        expect(restrictedSQL).not.toBeNull();
        expect(restrictedSQL).not.toContain(quoted);
        expect(restrictedSQL).toContain(`[${plain}]`);
        expect(provider.relatedRowsSQL(relationshipTo(e, joinField), e, PARENT_KEY, admin())).toMatch(/^SELECT \* FROM/);
    });

    it('user search: the column is never searched for the restricted user', () => {
        const provider = setup(closing);
        const e = entityNamed(provider, entityName);
        expect(provider.searchSQL(e, 'secret', restricted())).not.toContain(quoted);
        expect(provider.searchSQL(e, 'secret', restricted())).toContain(`[${plain}]`);
        expect(provider.searchSQL(e, 'secret', admin())).toContain(quoted);
    });

    it('view properties: a property filtering the column is refused for the restricted user only', () => {
        const provider = setup(closing);
        const e = entityNamed(provider, entityName);
        const params = { ViewEntity: viewFiltering(e, column), Properties: { Match: 'secret action' } } as unknown as RunViewParams;
        expect(() => provider.viewPropertyValues(viewFiltering(e, column), e, params, restricted())).toThrow(FieldSecurityError);
        expect(() => provider.viewPropertyValues(viewFiltering(e, column), e, params, admin())).not.toThrow();
    });

    it('dataset items: the column is among the fields removed for the restricted user only', () => {
        const provider = setup(closing);
        const e = entityNamed(provider, entityName);
        expect(provider.datasetDenied(e, restricted()).has(column.toLowerCase())).toBe(true);
        expect(provider.datasetDenied(e, admin()).size).toBe(0);
    });

    it.each(['ExtraFilter', 'OrderBy'] as const)('RunView: the restricted user may not name the column in %s', async (clause) => {
        const provider = setup(closing);
        const params: RunViewParams = { EntityName: entityName, [clause]: clause === 'OrderBy' ? quoted : `${quoted} LIKE 'a%'` };
        await expect(provider.RunViewAs(params, admin())).resolves.toBeDefined();

        await expect(provider.RunViewAs(params, restricted())).rejects.toThrow(FieldSecurityDenialMessage(column, entityName));
    });

    it('RunView cache key: the restricted user never shares a slot with the allowed user who asked first', () => {
        const provider = setup(closing);
        const params: RunViewParams = { EntityName: entityName };
        const allowed = provider.ComputeRunViewCacheFingerprint(params, admin());

        expect(provider.ComputeRunViewCacheFingerprint(params, restricted())).not.toBe(allowed);
    });
});
