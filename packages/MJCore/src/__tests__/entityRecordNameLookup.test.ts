/**
 * The set-based record-name lookup (`DatabaseProviderBase.InternalGetEntityRecordNames` through
 * `EntityRecordNameLookup`): one query per entity per chunk, keys normalized and deduplicated,
 * results in input order, failures marked per entity group (D-13, D-14), and the record-name
 * template compiled at query time under the caller's permissions (D-12).
 *
 * The test database records every query and answers with whatever `Answer` returns, so these
 * tests read the SQL and the parameters themselves.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, DeleteSQLResult, SaveSQLResult } from '../generic/databaseProviderBase';
import { EntityInfo, EntityPermissionType, FieldPermissionAccess } from '../generic/entityInfo';
import { RowLevelSecurityFilterInfo, UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { CompositeKey } from '../generic/compositeKey';
import { Metadata } from '../generic/metadata';
import { EntityRecordNameInput, EntityRecordNameResult, IMetadataProvider, RunQueryResult, RunViewResult } from '../generic/interfaces';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { ENTITY_RECORD_NAME_NOT_FOUND_STATUS, EntityRecordNameLookup } from '../generic/entityRecordNameLookup';
import {
    ClearEntitySingleRecordReadCheckers,
    ClearPostRunViewProtectedEntities,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
} from '../generic/dataHooks';
import { WellKnownUserSource } from '../generic/wellKnownUserSource';

const ROLES_ID = 'E1000000-0000-0000-0000-000000000001';
const ASSIGNMENTS_ID = 'E1000000-0000-0000-0000-000000000002';
const TAGS_ID = 'E1000000-0000-0000-0000-000000000003';
const LINES_ID = 'E1000000-0000-0000-0000-000000000004';
const ADMIN_ROLE = 'B1000000-0000-0000-0000-000000000001';
const MEMBER_ROLE = 'B1000000-0000-0000-0000-000000000002';
const ROLE_FILTER_ID = 'F1000000-0000-0000-0000-000000000001';
const ASSIGNMENT_FILTER_ID = 'F1000000-0000-0000-0000-000000000002';

const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UUID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** Both row filters read an unqualified `Status`, a column both relations have. */
const ROW_FILTERS: RowLevelSecurityFilterInfo[] = [
    new RowLevelSecurityFilterInfo({ ID: ROLE_FILTER_ID, Name: 'Active roles', FilterText: "Status = 'Active'" }),
    new RowLevelSecurityFilterInfo({ ID: ASSIGNMENT_FILTER_ID, Name: 'Open assignments', FilterText: "Status = 'Open'" }),
];

interface WorldOptions {
    /** Which sides of the Assignment → Role foreign key carry the integration instance code. */
    InstanceScoped?: 'both' | 'target';
    /** Name of the Roles entity (to make it a hardcoded or hook-guarded entity). */
    RolesName?: string;
    /** Whether the member role may read Roles at all. */
    MemberReadsRoles?: boolean;
    /** Field of Assignments denied to the member by field-level security. */
    AssignmentFieldDenied?: 'RoleID' | 'Label' | null;
    /** Whether Roles.Name is denied to the member by field-level security. */
    RoleNameDenied?: boolean;
    /** Record-name template of Assignments. */
    Template?: string;
}

function readPermission(entityID: string, roleID: string, filterID?: string): Record<string, unknown> {
    return { ID: `${entityID}-${roleID}`, EntityID: entityID, RoleID: roleID, CanRead: true, Type: 'Allow', ReadRLSFilterID: filterID ?? null };
}

function fieldRules(fieldID: string, memberAccess: FieldPermissionAccess): Array<Record<string, unknown>> {
    return [
        { ID: `${fieldID}-a`, EntityFieldID: fieldID, RoleID: ADMIN_ROLE, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess },
        { ID: `${fieldID}-m`, EntityFieldID: fieldID, RoleID: MEMBER_ROLE, ReadAccess: memberAccess, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess },
    ];
}

function rolesEntity(o: WorldOptions): EntityInfo {
    const permissions = [readPermission(ROLES_ID, ADMIN_ROLE)];
    if (o.MemberReadsRoles !== false) {
        permissions.push(readPermission(ROLES_ID, MEMBER_ROLE, ROLE_FILTER_ID));
    }
    const nameAccess = o.RoleNameDenied ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow;
    return new EntityInfo({
        ID: ROLES_ID, Name: o.RolesName ?? 'Roles', SchemaName: '__mj', BaseTable: 'Role', BaseView: 'vwRoles',
        EnableFieldLevelSecurity: !!o.RoleNameDenied,
        Permissions: permissions,
        Fields: [
            { ID: 'ro-id', EntityID: ROLES_ID, Sequence: 1, Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'ro-name', EntityID: ROLES_ID, Sequence: 2, Name: 'Name', CodeName: 'Name', Type: 'nvarchar', IsNameField: true, EntityFieldPermissions: fieldRules('ro-name', nameAccess) },
            ...(o.InstanceScoped ? [{ ID: 'ro-instance', EntityID: ROLES_ID, Sequence: 9, Name: '__mj_integration_InstanceCode', CodeName: 'InstanceCode', Type: 'nvarchar', IsPrimaryKey: true }] : []),
            { ID: 'ro-status', EntityID: ROLES_ID, Sequence: 3, Name: 'Status', CodeName: 'Status', Type: 'nvarchar', EntityFieldPermissions: fieldRules('ro-status', FieldPermissionAccess.Allow) },
        ],
    });
}

function assignmentsEntity(o: WorldOptions): EntityInfo {
    const access = (field: 'RoleID' | 'Label') => (o.AssignmentFieldDenied === field ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow);
    return new EntityInfo({
        ID: ASSIGNMENTS_ID, Name: 'Assignments', SchemaName: '__mj', BaseTable: 'Assignment', BaseView: 'vwAssignments',
        EnableFieldLevelSecurity: !!o.AssignmentFieldDenied,
        RecordNameTemplate: o.Template ?? '{RoleID} · {Label}',
        Permissions: [readPermission(ASSIGNMENTS_ID, ADMIN_ROLE), readPermission(ASSIGNMENTS_ID, MEMBER_ROLE, ASSIGNMENT_FILTER_ID)],
        Fields: [
            { ID: 'as-id', EntityID: ASSIGNMENTS_ID, Sequence: 1, Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'as-role', EntityID: ASSIGNMENTS_ID, Sequence: 2, Name: 'RoleID', CodeName: 'RoleID', Type: 'uniqueidentifier', RelatedEntityID: ROLES_ID, RelatedEntityFieldName: 'ID', RelatedEntityNameFieldMap: 'Role', EntityFieldPermissions: fieldRules('as-role', access('RoleID')) },
            { ID: 'as-label', EntityID: ASSIGNMENTS_ID, Sequence: 3, Name: 'Label', CodeName: 'Label', Type: 'nvarchar', EntityFieldPermissions: fieldRules('as-label', access('Label')) },
            ...(o.InstanceScoped === 'both' ? [{ ID: 'as-instance', EntityID: ASSIGNMENTS_ID, Sequence: 9, Name: '__mj_integration_InstanceCode', CodeName: 'InstanceCode', Type: 'nvarchar' }] : []),
            { ID: 'as-status', EntityID: ASSIGNMENTS_ID, Sequence: 4, Name: 'Status', CodeName: 'Status', Type: 'nvarchar', EntityFieldPermissions: fieldRules('as-status', FieldPermissionAccess.Allow) },
            { ID: 'as-role-name', EntityID: ASSIGNMENTS_ID, Sequence: 5, Name: 'Role', CodeName: 'Role', Type: 'nvarchar', IsVirtual: true, EntityFieldPermissions: fieldRules('as-role-name', FieldPermissionAccess.Allow) },
        ],
    });
}

/** `Tags`, keyed by a text `Code`, named by `Title`. */
function tagsEntity(): EntityInfo {
    return new EntityInfo({
        ID: TAGS_ID, Name: 'Tags', SchemaName: '__mj', BaseTable: 'Tag', BaseView: 'vwTags',
        Permissions: [readPermission(TAGS_ID, ADMIN_ROLE), readPermission(TAGS_ID, MEMBER_ROLE)],
        Fields: [
            { ID: 'tg-code', EntityID: TAGS_ID, Sequence: 1, Name: 'Code', CodeName: 'Code', Type: 'nvarchar', IsPrimaryKey: true },
            { ID: 'tg-title', EntityID: TAGS_ID, Sequence: 2, Name: 'Title', CodeName: 'Title', Type: 'nvarchar', IsNameField: true },
        ],
    });
}

/** `Lines`, keyed by `(OrderID, LineNumber)`. */
function linesEntity(): EntityInfo {
    return new EntityInfo({
        ID: LINES_ID, Name: 'Lines', SchemaName: '__mj', BaseTable: 'Line', BaseView: 'vwLines',
        Permissions: [readPermission(LINES_ID, ADMIN_ROLE)],
        Fields: [
            { ID: 'ln-order', EntityID: LINES_ID, Sequence: 1, Name: 'OrderID', CodeName: 'OrderID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'ln-number', EntityID: LINES_ID, Sequence: 2, Name: 'LineNumber', CodeName: 'LineNumber', Type: 'int', IsPrimaryKey: true },
            { ID: 'ln-desc', EntityID: LINES_ID, Sequence: 3, Name: 'Description', CodeName: 'Description', Type: 'nvarchar', IsNameField: true },
        ],
    });
}

function buildUser(id: string, roleID: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Name = id;
    user.Email = `${id}@example.com`;
    user.IsActive = true;
    (user as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: id, RoleID: roleID, Role: `Role-${roleID}` })];
    return user;
}

interface SentQuery {
    SQL: string;
    Parameters: unknown[];
}

type Answerer = (sql: string, parameters: unknown[]) => Record<string, unknown>[];

/** A SQL Server-shaped provider over the test entities that records every query. */
class LookupProvider extends DatabaseProviderBase {
    public Sent: SentQuery[] = [];
    public Answer: Answerer = () => [];
    public CaseInsensitive = true;

    constructor(private readonly entities: EntityInfo[]) {
        super();
        for (const e of entities) {
            e.SetOwningProvider(this);
        }
    }

    public override get Entities(): EntityInfo[] { return this.entities; }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] { return ROW_FILTERS; }
    public override get RecordNameKeysCaseInsensitive(): boolean { return this.CaseInsensitive; }

    async ExecuteSQL<T>(sql: string, parameters?: unknown[]): Promise<Array<T>> {
        this.Sent.push({ SQL: sql, Parameters: parameters ?? [] });
        return this.Answer(sql, parameters ?? []) as T[];
    }

    public override BuildParameterPlaceholder(index: number): string { return `@p${index}`; }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }
}

/** Answers each bound key of a single-column-key query with a row named `${prefix}${value}`, key echoed as the database returns it. */
function echoRows(keyColumn: string, nameColumn: string, transformKey: (v: unknown) => unknown = (v) => v): Answerer {
    return (_sql, parameters) => parameters.map((v) => ({ [keyColumn]: transformKey(v), [nameColumn]: `Name ${String(v)}` }));
}

function key(field: string, value: unknown): CompositeKey {
    return new CompositeKey([{ FieldName: field, Value: value }]);
}

function input(entityName: string, compositeKey: CompositeKey): EntityRecordNameInput {
    return { EntityName: entityName, CompositeKey: compositeKey };
}

describe('EntityRecordNameLookup (set-based record names)', () => {
    const admin = buildUser('C1000000-0000-0000-0000-000000000001', ADMIN_ROLE);
    const member = buildUser('C1000000-0000-0000-0000-000000000002', MEMBER_ROLE);
    let provider: LookupProvider;
    let savedProvider: IMetadataProvider;

    function useWorld(o: WorldOptions = {}): void {
        provider = new LookupProvider([rolesEntity(o), assignmentsEntity(o), tagsEntity(), linesEntity()]);
        Metadata.Provider = provider;
    }

    beforeEach(() => {
        savedProvider = Metadata.Provider;
        useWorld();
    });

    afterEach(() => {
        Metadata.Provider = savedProvider;
        ClearPostRunViewProtectedEntities();
        ClearEntitySingleRecordReadCheckers();
        vi.restoreAllMocks();
    });

    describe('grouping, chunking and order', () => {
        it('answers an empty input with no results and no query', async () => {
            expect(await provider.GetEntityRecordNames([], admin)).toEqual([]);
            expect(provider.Sent).toHaveLength(0);
        });

        it('chunks a single-column key at MaxRecordNameLookupParameters values per query', async () => {
            provider.Answer = echoRows('Code', 'Title');
            const max = DatabaseProviderBase.MaxRecordNameLookupParameters;
            expect(max).toBe(1000);
            const items = Array.from({ length: max + 1 }, (_v, i) => input('Tags', key('Code', `T${i}`)));

            const results = await provider.GetEntityRecordNames(items, admin);

            expect(provider.Sent.map((q) => q.Parameters.length)).toEqual([max, 1]);
            expect(results.every((r) => r.Success)).toBe(true);
            expect(results[max].RecordName).toBe(`Name T${max}`);
        });

        it('chunks a composite key by records, so no query binds more than the limit', async () => {
            provider.Answer = (_sql, p) => {
                const rows: Record<string, unknown>[] = [];
                for (let i = 0; i < p.length; i += 2) rows.push({ OrderID: p[i], LineNumber: p[i + 1], Description: `Line ${String(p[i + 1])}` });
                return rows;
            };
            const perChunk = DatabaseProviderBase.MaxRecordNameLookupParameters / 2;
            const items = Array.from({ length: perChunk + 1 }, (_v, i) =>
                input('Lines', new CompositeKey([{ FieldName: 'OrderID', Value: UUID_A }, { FieldName: 'LineNumber', Value: i }])));

            const results = await provider.GetEntityRecordNames(items, admin);

            expect(provider.Sent.map((q) => q.Parameters.length)).toEqual([perChunk * 2, 2]);
            expect(provider.Sent[0].SQL).toContain('(([OrderID] = @p0 AND [LineNumber] = @p1) OR ([OrderID] = @p2 AND [LineNumber] = @p3)');
            expect(results.map((r) => r.RecordName)).toEqual(items.map((_v, i) => `Line ${i}`));
        });

        it('runs one query per entity and answers mixed entities in input order', async () => {
            provider.Answer = (sql, p) => sql.includes('[vwTags]')
                ? p.map((v) => ({ Code: v, Title: `Tag ${String(v)}` }))
                : p.map((v) => ({ ID: v, MJRecordNameLookupValue: `Assignment ${String(v)}` }));
            const items = [
                input('Tags', key('Code', 'one')),
                input('Assignments', key('ID', UUID_A)),
                input('tags', key('Code', 'two')),
                input('ASSIGNMENTS', key('ID', UUID_B)),
            ];

            const results = await provider.GetEntityRecordNames(items, admin);

            expect(provider.Sent).toHaveLength(2);
            expect(results.map((r) => r.RecordName)).toEqual(['Tag one', `Assignment ${UUID_A}`, 'Tag two', `Assignment ${UUID_B}`]);
            expect(results.map((r) => r.EntityName)).toEqual(['Tags', 'Assignments', 'tags', 'ASSIGNMENTS']);
        });

        it('binds a duplicated key once and answers every input that asked for it', async () => {
            provider.Answer = echoRows('ID', 'MJRecordNameLookupValue');
            const items = [input('Assignments', key('ID', UUID_A)), input('Assignments', key('ID', UUID_B)), input('Assignments', key('ID', UUID_A.toUpperCase()))];

            const results = await provider.GetEntityRecordNames(items, admin);

            expect(provider.Sent[0].Parameters).toEqual([UUID_A, UUID_B]);
            expect(results.map((r) => r.Success)).toEqual([true, true, true]);
            expect(results[2].RecordName).toBe(results[0].RecordName);
        });
    });

    describe('matching rows back to inputs', () => {
        it('matches a lowercase UUID input to the upper-case UUID the database returns', async () => {
            provider.Answer = echoRows('ID', 'MJRecordNameLookupValue', (v) => String(v).toUpperCase());

            const [result] = await provider.GetEntityRecordNames([input('Assignments', key('ID', UUID_C))], admin);

            expect(result.Success).toBe(true);
            expect(result.RecordName).toBe(`Name ${UUID_C}`);
        });

        it('matches a mixed-case text key the way a case-insensitive database compares it', async () => {
            provider.Answer = () => [{ Code: 'ALPHA', Title: 'Alpha tag' }];

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'Alpha '))], admin);

            expect(result.RecordName).toBe('Alpha tag');
        });

        it('matches text keys exactly when the database compares them exactly', async () => {
            provider.CaseInsensitive = false;
            provider.Answer = () => [{ Code: 'ALPHA', Title: 'Alpha tag' }];

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'Alpha'))], admin);

            expect(result.Success).toBe(false);
        });

        it('answers a record the database does not return as not found, never as a failure', async () => {
            provider.Answer = () => [];

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'gone'))], admin);

            expect(result).toMatchObject({ Success: false, Status: ENTITY_RECORD_NAME_NOT_FOUND_STATUS });
            expect(EntityRecordNameResult.IsLookupFailure(result)).toBe(false);
        });

        it('answers a null, blank or wrongly typed key value as not found, without binding it', async () => {
            provider.Answer = echoRows('Code', 'Title');
            const results = await provider.GetEntityRecordNames([
                input('Tags', key('Code', null)),
                input('Tags', key('Code', '   ')),
                input('Assignments', key('ID', 'not-a-uuid')),
                input('Lines', new CompositeKey([{ FieldName: 'OrderID', Value: UUID_A }, { FieldName: 'LineNumber', Value: 'x' }])),
                input('Tags', key('Code', 'kept')),
            ], admin);

            expect(results.map((r) => r.Success)).toEqual([false, false, false, false, true]);
            expect(results.slice(0, 4).every((r) => r.Status === ENTITY_RECORD_NAME_NOT_FOUND_STATUS)).toBe(true);
            expect(provider.Sent).toHaveLength(1);
            expect(provider.Sent[0].Parameters).toEqual(['kept']);
        });

        it('answers a key whose value is null, or that names a field beyond the primary key, as not found without binding it', async () => {
            provider.Answer = echoRows('Code', 'Title');
            const nullValue = new CompositeKey();
            nullValue.KeyValuePairs = [{ FieldName: 'Code', Value: null }];
            const extraField = new CompositeKey([{ FieldName: 'Code', Value: 'a' }, { FieldName: 'Extra', Value: 'b' }]);

            const results = await provider.GetEntityRecordNames([input('Tags', nullValue), input('Tags', extraField)], admin);

            expect(results.map((r) => r.Status)).toEqual([ENTITY_RECORD_NAME_NOT_FOUND_STATUS, ENTITY_RECORD_NAME_NOT_FOUND_STATUS]);
            expect(provider.Sent).toHaveLength(0);
        });

        it('answers a record whose name columns are all empty as not found', async () => {
            provider.Answer = (_sql, p) => p.map((v) => ({ Code: v, Title: null }));

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'blank'))], admin);

            expect(result).toMatchObject({ Success: false, Status: ENTITY_RECORD_NAME_NOT_FOUND_STATUS });
            expect(result.RecordName).toBeUndefined();
        });

        it('answers an unknown entity as not found and still answers the others', async () => {
            provider.Answer = echoRows('Code', 'Title');
            const results = await provider.GetEntityRecordNames([input('Nope', key('ID', UUID_A)), input('Tags', key('Code', 'x'))], admin);

            expect(results.map((r) => r.Status)).toEqual([ENTITY_RECORD_NAME_NOT_FOUND_STATUS, 'Success']);
        });
    });

    describe('failures (D-14)', () => {
        it("marks exactly the inputs of the entity whose query threw with Status 'Error'", async () => {
            provider.Answer = (sql, p) => {
                if (sql.includes('[vwAssignments]')) throw new Error('connection reset');
                return p.map((v) => ({ Code: v, Title: `Tag ${String(v)}` }));
            };
            const results = await provider.GetEntityRecordNames([
                input('Assignments', key('ID', UUID_A)),
                input('Tags', key('Code', 'one')),
                input('Assignments', key('ID', UUID_B)),
            ], admin);

            expect(results.map((r) => r.Status)).toEqual([EntityRecordNameResult.ErrorStatus, 'Success', EntityRecordNameResult.ErrorStatus]);
            expect(results.map((r) => EntityRecordNameResult.IsLookupFailure(r))).toEqual([true, false, true]);
        });

        it('rejects a single-record lookup whose query threw, without the database error text', async () => {
            provider.Answer = () => { throw new Error('timeout on server db-7'); };

            const lookup = provider.GetEntityRecordName('Tags', key('Code', 'x'), admin);

            await expect(lookup).rejects.toThrow(/name.*'Tags'.*could not be looked up/i);
            await expect(lookup).rejects.not.toThrow(/db-7/);
        });

        it('answers a single-record lookup of a missing record with an empty name', async () => {
            provider.Answer = () => [];

            expect(await provider.GetEntityRecordName('Tags', key('Code', 'x'), admin)).toBe('');
        });

        it('answers an entity whose template does not resolve like a missing name, without a query', async () => {
            useWorld({ Template: '{NoSuchField}' });

            const [result] = await provider.GetEntityRecordNames([input('Assignments', key('ID', UUID_A))], admin);

            expect(result.Status).toBe(ENTITY_RECORD_NAME_NOT_FOUND_STATUS);
            expect(provider.Sent).toHaveLength(0);
        });
    });

    describe('PostRunView-protected entities', () => {
        function readableProbe(keys: string[]): ReturnType<typeof vi.spyOn> {
            return vi.spyOn(provider, 'RunView').mockResolvedValue({ Success: true, Results: keys.map((c) => ({ Code: c })) } as unknown as RunViewResult);
        }

        it('probes visibility once per group, with every key, and looks up only the visible ones', async () => {
            RegisterPostRunViewProtectedEntity('Tags');
            const probe = readableProbe(['b']);
            provider.Answer = echoRows('Code', 'Title');

            const results = await provider.GetEntityRecordNames([input('Tags', key('Code', 'a')), input('Tags', key('Code', 'b'))], member);

            expect(probe).toHaveBeenCalledTimes(1);
            const filter = (probe.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
            expect(filter).toContain("Code='a'");
            expect(filter).toContain("Code='b'");
            expect(provider.Sent[0].Parameters).toEqual(['b']);
            expect(results.map((r) => r.Success)).toEqual([false, true]);
        });

        it("marks the group with Status 'Error' when the probe fails", async () => {
            RegisterPostRunViewProtectedEntity('Tags');
            vi.spyOn(provider, 'RunView').mockResolvedValue({ Success: false, Results: [] } as unknown as RunViewResult);

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'a'))], member);

            expect(EntityRecordNameResult.IsLookupFailure(result)).toBe(true);
            expect(provider.Sent).toHaveLength(0);
        });

        it('skips the probe for the system user, who reads every record', async () => {
            RegisterPostRunViewProtectedEntity('Tags');
            vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === admin);
            const probe = readableProbe([]);
            provider.Answer = echoRows('Code', 'Title');

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'a'))], admin);

            expect(probe).not.toHaveBeenCalled();
            expect(result).toMatchObject({ Success: true, RecordName: 'Name a' });
        });

        it('withholds every name when there is no user', async () => {
            RegisterPostRunViewProtectedEntity('Tags');

            const [result] = await provider.GetEntityRecordNames([input('Tags', key('Code', 'a'))]);

            expect(result.Status).toBe(ENTITY_RECORD_NAME_NOT_FOUND_STATUS);
            expect(provider.Sent).toHaveLength(0);
        });
    });

    describe('template lookups (D-12)', () => {
        function templateSQL(user: UserInfo | undefined, o: WorldOptions = {}): string {
            useWorld(o);
            const lookup = new EntityRecordNameLookup(provider, user, 1000, true);
            return lookup.BuildTemplateQuery(provider.EntityByName('Assignments'), [{ Values: [UUID_A], Text: UUID_A }]).SQL;
        }

        it('reads the root and every hop through a derived table that applies their own read row filter', () => {
            const rootFilter = assignmentsEntity({}).GetEffectiveRowFilterWhereClause(member, EntityPermissionType.Read, '');
            useWorld();
            const roleFilter = provider.EntityByName('Roles').GetEffectiveRowFilterWhereClause(member, EntityPermissionType.Read, '');
            expect(rootFilter).toContain("Status = 'Open'");
            expect(roleFilter).toContain("Status = 'Active'");

            const sql = templateSQL(member);

            expect(sql).toContain(`FROM (SELECT * FROM [__mj].[vwAssignments] WHERE ${rootFilter}) AS r`);
            expect(sql).toContain(`LEFT OUTER JOIN (SELECT * FROM [__mj].[vwRoles] WHERE ${roleFilter}) AS h1 ON h1.[ID] = r.[RoleID]`);
            expect(sql).toContain('WHERE r.[ID] IN (@p0)');
            expect(sql).toContain('AS [MJRecordNameLookupValue]');
            expect(sql).not.toContain('[RecordName]');
        });

        it('joins plain views when the user has no row filter', () => {
            const sql = templateSQL(admin);

            expect(sql).toContain('FROM [__mj].[vwAssignments] AS r LEFT OUTER JOIN [__mj].[vwRoles] AS h1 ON h1.[ID] = r.[RoleID]');
        });

        it('matches the integration instance as well as the key when both sides carry the instance code', () => {
            const scoped = templateSQL(admin, { InstanceScoped: 'both' });

            expect(scoped).toContain('AS h1 ON h1.[ID] = r.[RoleID] AND h1.[__mj_integration_InstanceCode] = r.[__mj_integration_InstanceCode]');
        });

        it('does not match on the instance when only the target carries the instance code', () => {
            expect(templateSQL(admin, { InstanceScoped: 'target' })).not.toContain('__mj_integration_InstanceCode');
        });

        it('returns the compiled name from the lookup alias', async () => {
            provider.Answer = (_sql, p) => [{ ID: String(p[0]).toUpperCase(), MJRecordNameLookupValue: 'Developer · Lead' }];

            expect(await provider.GetEntityRecordName('Assignments', key('ID', UUID_A), member)).toBe('Developer · Lead');
        });

        const causes: Array<{ Name: string; Options: WorldOptions; Setup?: () => void }> = [
            { Name: 'the user cannot read the hop target', Options: { MemberReadsRoles: false } },
            { Name: 'the foreign-key field on the path is denied', Options: { AssignmentFieldDenied: 'RoleID' } },
            { Name: "the target's name field is denied", Options: { RoleNameDenied: true } },
            { Name: 'the hop target is PostRunView-protected', Options: {}, Setup: () => RegisterPostRunViewProtectedEntity('Roles') },
            { Name: 'the hop target has a single-record read checker', Options: {}, Setup: () => RegisterEntitySingleRecordReadChecker('Roles', async () => true) },
            { Name: 'the hop target is hardcoded row-restricted', Options: { RolesName: 'MJ: Collections' } },
        ];
        for (const cause of causes) {
            it(`compiles the part to NULL with no join when ${cause.Name}`, () => {
                cause.Setup?.();
                const restricted = templateSQL(member, cause.Options);

                expect(restricted).not.toContain('vwRoles');
                expect(restricted).toMatch(/NULLIF\(TRIM\(CAST\(r\.\[Label\]/);
            });
        }

        it('compiles an FK name column to NULL unless the user reads every record it can name', () => {
            const template = { Template: '{Role} · {Label}' };

            // The view computes the column without the caller's row filter, so a row filter on the
            // named entity closes it as surely as no read permission at all.
            expect(templateSQL(member, { ...template, MemberReadsRoles: false })).not.toContain('r.[Role]');
            expect(templateSQL(member, template)).not.toContain('r.[Role]');
            expect(templateSQL(member, template)).toContain('r.[Label]');
            expect(templateSQL(admin, template)).toContain('r.[Role]');
        });

        it('compiles a denied terminal column to NULL and keeps the readable part', () => {
            const sql = templateSQL(member, { AssignmentFieldDenied: 'Label' });

            expect(sql).not.toContain('[Label]');
            expect(sql).toContain('LEFT OUTER JOIN');
        });

        it('joins a guarded hop target for the system user', () => {
            RegisterPostRunViewProtectedEntity('Roles');
            vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u === admin);

            expect(templateSQL(admin)).toContain('[vwRoles]');
            expect(templateSQL(member)).not.toContain('[vwRoles]');
        });

        it('closes every part on a field-security entity when there is no user', () => {
            const sql = templateSQL(undefined, { AssignmentFieldDenied: 'Label' });

            expect(sql).not.toContain('[vwRoles]');
            expect(sql).not.toContain('[Label]');
        });
    });
});
