/**
 * declared-columns.checks.ts — the 'declared-columns' bundle (server transport): declared virtual
 * columns proven against a live database whose views and field records CodeGen built from
 * `metadata/entities/.declared-columns.json`.
 *
 *   DC1 `MJ: Application Roles`.RecordName holds "Application · Role", and the record-name API
 *       returns it.
 *   DC2 A user denied `Name` on the source entities (field security) can neither read, filter,
 *       sort nor search by a declared column through RunView, and gets no record name. An allowed
 *       user runs the identical request first, so the cache is warm.
 *   DC3 The same for a user with a row filter on the source entities, although the filter
 *       excludes no fixture row.
 *   DC4 The `EntityAction` name column of `MJ: Entity Action Invocations`, which copies a declared
 *       name, and the declared name built from it, are hidden from both users.
 *   DC5 Outside a metadata push, a save that changes `AdditionalSchemaInfo` or `DeclaredColumn`
 *       is refused, and a save of another Configuration key succeeds.
 *
 * FIXTURES: Setup creates three roles with read grants, a row filter, one application with a role,
 * one entity action with an invocation, and denies `Name` on `MJ: Applications` and `MJ: Actions`
 * to one role. A source entity without field security gets it switched on for the run; one that
 * already has it (`MJ: Actions` ships that way) keeps its flag and its rules, and the three roles
 * get their own rules beside them. Setup also makes the columns under test user-searchable (none
 * ships that way, so a search could not reach them for anyone). The three users exist in memory
 * only. Teardown removes all of it, including every field rule of the three roles, and restores
 * the flags and the Configuration values DC5 touches.
 */
import { CompositeKey, DatabaseProviderBase, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { BaseEntity, EntityInfo, RunViewParams } from '@memberjunction/core';
import type {
    MJApplicationEntity,
    MJApplicationRoleEntity,
    MJEntityActionEntity,
    MJEntityActionInvocationEntity,
    MJEntityEntity,
    MJEntityFieldEntity,
    MJEntityFieldPermissionEntity,
    MJEntityPermissionEntity,
    MJRoleEntity,
    MJRowLevelSecurityFilterEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { FieldOf, Q, QuoteIdent, QuoteTable, RestrictableFields, SetRule } from './fls-enforcement.checks';

const APP_ROLES = 'MJ: Application Roles';
const ENTITY_ACTIONS = 'MJ: Entity Actions';
const INVOCATIONS = 'MJ: Entity Action Invocations';
/** The columns under test, made searchable for the run. */
const SEARCHED_COLUMNS = [
    [APP_ROLES, 'RecordName'],
    [ENTITY_ACTIONS, 'RecordName'],
    [INVOCATIONS, 'EntityAction'],
    [INVOCATIONS, 'RecordName'],
] as const;
/** The entities the field denial and the row filter close; each is a source of a declared name. */
const SOURCE_ENTITIES = ['MJ: Applications', 'MJ: Actions'] as const;
/** Everything the three fixture roles may read. */
const GRANTED_ENTITIES = [
    ...SOURCE_ENTITIES,
    APP_ROLES,
    ENTITY_ACTIONS,
    INVOCATIONS,
    'MJ: Roles',
    'MJ: Entities',
    'MJ: Entity Action Invocation Types',
];

type RoleKey = 'Allowed' | 'FieldDenied' | 'RowFiltered';

/** One column under test on one fixture row, with the value an allowed user must see. */
interface ColumnCase {
    readonly Label: string;
    readonly EntityName: string;
    readonly Column: string;
    readonly RowID: string;
    readonly Value: string;
}

/** A Configuration value DC5 may change, as stored before the run. */
interface StoredConfiguration {
    readonly Table: 'Entity' | 'EntityField';
    readonly ID: string;
    readonly Value: string | null;
}

interface Fixture {
    readonly Tag: string;
    RoleIDs: Record<RoleKey, string>;
    Users: Partial<Record<RoleKey, UserInfo>>;
    ApplicationID?: string;
    ApplicationRoleID?: string;
    EntityActionID?: string;
    InvocationID?: string;
    /** Entities whose field security this run switched on (not those that already had it). */
    SecuredEntities: string[];
    /** Entity field IDs this run made searchable. */
    SearchableFieldIDs: string[];
    Configurations: StoredConfiguration[];
    AppRoleName?: ColumnCase;
    EntityActionName?: ColumnCase;
    CopiedName?: ColumnCase;
    InvocationName?: ColumnCase;
}

const fixtures = new WeakMap<IntegrationCheckContext, Fixture>();

function fixtureOf(ctx: IntegrationCheckContext): Fixture {
    const fx = fixtures.get(ctx);
    Assert(fx != null, 'the declared-columns fixture was not provisioned');
    return fx!;
}

function required<T>(value: T | undefined, what: string): T {
    Assert(value !== undefined, `fixture is missing ${what}`);
    return value!;
}

function entityOf(ctx: IntegrationCheckContext, name: string): EntityInfo {
    const entity = ctx.Provider.EntityByName(name);
    Assert(entity != null, `entity '${name}' not found in provider metadata`);
    return entity!;
}

async function mustSave(entity: BaseEntity, what: string): Promise<void> {
    Assert(await entity.Save(), `${what} failed: ${entity.LatestResult?.CompleteMessage ?? 'no message'}`);
}

async function newRecord<T extends BaseEntity>(ctx: IntegrationCheckContext, entityName: string): Promise<T> {
    const record = await ctx.Provider.GetEntityObject<T>(entityName, ctx.User);
    record.NewRecord();
    return record;
}

async function firstRow(ctx: IntegrationCheckContext, entityName: string): Promise<{ ID: string; Name: string }> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string; Name: string }>(
        { EntityName: entityName, Fields: ['ID', 'Name'], OrderBy: 'Name', MaxRows: 1, ResultType: 'simple' }, ctx.User);
    Assert(result.Success, `reading ${entityName} failed: ${result.ErrorMessage}`);
    Assert(result.Results.length === 1, `the database has no ${entityName} row to build the fixture on`);
    return result.Results[0];
}

/** The `ID` column as fixture SQL must write it: PostgreSQL column names are case-sensitive. */
function idColumn(ctx: IntegrationCheckContext): string {
    return QuoteIdent(ctx, 'ID');
}

// ─────────────────────────────────────────────────────────────────── setup

async function createRole(ctx: IntegrationCheckContext, name: string): Promise<string> {
    const role = await newRecord<MJRoleEntity>(ctx, 'MJ: Roles');
    role.Name = name;
    role.Description = 'declared-columns integration check role (safe to delete).';
    await mustSave(role, `creating role ${name}`);
    return role.ID;
}

async function createRowFilter(ctx: IntegrationCheckContext, fx: Fixture): Promise<string> {
    const filter = await newRecord<MJRowLevelSecurityFilterEntity>(ctx, 'MJ: Row Level Security Filters');
    filter.Name = `${fx.Tag}-filter`;
    filter.Description = 'declared-columns integration check filter (safe to delete).';
    // Excludes no fixture row: the column must be hidden because a filter exists at all.
    filter.FilterText = `Name <> '${fx.Tag}-excluded'`;
    await mustSave(filter, 'creating the row filter');
    return filter.ID;
}

async function grantRead(ctx: IntegrationCheckContext, entityName: string, roleId: string, filterId: string | null): Promise<void> {
    const permission = await newRecord<MJEntityPermissionEntity>(ctx, 'MJ: Entity Permissions');
    permission.EntityID = entityOf(ctx, entityName).ID;
    permission.RoleID = roleId;
    permission.CanRead = true;
    permission.CanCreate = false;
    permission.CanUpdate = false;
    permission.CanDelete = false;
    permission.ReadRLSFilterID = filterId;
    await mustSave(permission, `granting read on ${entityName}`);
}

async function createRolesAndGrants(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    for (const key of ['Allowed', 'FieldDenied', 'RowFiltered'] as const) {
        fx.RoleIDs[key] = await createRole(ctx, `${fx.Tag}-${key}`);
    }
    const filterId = await createRowFilter(ctx, fx);
    const sources: readonly string[] = SOURCE_ENTITIES;
    for (const [key, roleId] of Object.entries(fx.RoleIDs)) {
        for (const entityName of GRANTED_ENTITIES) {
            const filtered = key === 'RowFiltered' && sources.includes(entityName);
            await grantRead(ctx, entityName, roleId, filtered ? filterId : null);
        }
    }
}

async function createApplicationRows(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    const app = await newRecord<MJApplicationEntity>(ctx, 'MJ: Applications');
    app.Name = `${fx.Tag}-app`;
    app.DefaultForNewUser = false;
    await mustSave(app, 'creating the application');
    fx.ApplicationID = app.ID;

    const appRole = await newRecord<MJApplicationRoleEntity>(ctx, APP_ROLES);
    appRole.ApplicationID = app.ID;
    appRole.RoleID = fx.RoleIDs.Allowed;
    appRole.CanAccess = true;
    appRole.CanAdmin = false;
    await mustSave(appRole, 'creating the application role');
    fx.ApplicationRoleID = appRole.ID;
    fx.AppRoleName = {
        Label: 'declared name of an application role', EntityName: APP_ROLES, Column: 'RecordName',
        RowID: appRole.ID, Value: `${fx.Tag}-app · ${fx.Tag}-Allowed`,
    };
}

async function createActionRows(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    const action = await firstRow(ctx, 'MJ: Actions');
    const invocationType = await firstRow(ctx, 'MJ: Entity Action Invocation Types');

    const entityAction = await newRecord<MJEntityActionEntity>(ctx, ENTITY_ACTIONS);
    entityAction.EntityID = entityOf(ctx, APP_ROLES).ID;
    entityAction.ActionID = action.ID;
    entityAction.Status = 'Pending'; // never fires
    await mustSave(entityAction, 'creating the entity action');
    fx.EntityActionID = entityAction.ID;
    const entityActionName = `${APP_ROLES} · ${action.Name}`;

    const invocation = await newRecord<MJEntityActionInvocationEntity>(ctx, INVOCATIONS);
    invocation.EntityActionID = entityAction.ID;
    invocation.InvocationTypeID = invocationType.ID;
    invocation.Status = 'Disabled';
    await mustSave(invocation, 'creating the invocation');
    fx.InvocationID = invocation.ID;

    fx.EntityActionName = {
        Label: 'declared name of an entity action', EntityName: ENTITY_ACTIONS, Column: 'RecordName',
        RowID: entityAction.ID, Value: entityActionName,
    };
    fx.CopiedName = {
        Label: 'foreign-key name copying a declared name', EntityName: INVOCATIONS, Column: 'EntityAction',
        RowID: invocation.ID, Value: entityActionName,
    };
    fx.InvocationName = {
        Label: 'declared name built from that copy', EntityName: INVOCATIONS, Column: 'RecordName',
        RowID: invocation.ID, Value: `${entityActionName} · ${invocationType.Name}`,
    };
}

async function setFieldSecurity(ctx: IntegrationCheckContext, entityName: string, enabled: boolean): Promise<void> {
    const record = await ctx.Provider.GetEntityObject<MJEntityEntity>('MJ: Entities', ctx.User);
    Assert(await record.Load(entityOf(ctx, entityName).ID), `failed to load the '${entityName}' entity record`);
    record.EnableFieldLevelSecurity = enabled;
    await mustSave(record, `setting field security on ${entityName} to ${enabled}`);
}

/**
 * Sets one field rule for a fixture role, creating it or updating the one the role already holds.
 * Only fixture roles are passed, so no shipped rule is ever changed.
 */
async function setRoleFieldRule(
    ctx: IntegrationCheckContext,
    fieldId: string,
    roleId: string,
    read: MJEntityFieldPermissionEntity['ReadAccess'],
): Promise<void> {
    const c = (name: string): string => QuoteIdent(ctx, name);
    const rows = await Q<{ ID: string }>(ctx,
        `SELECT ${c('ID')} FROM ${QuoteTable(ctx, 'EntityFieldPermission')} ` +
        `WHERE ${c('EntityFieldID')} = '${fieldId}' AND ${c('RoleID')} = '${roleId}'`);
    const rule = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
    if (rows.length > 0) {
        Assert(await rule.Load(rows[0].ID), `failed to load field rule ${rows[0].ID}`);
    } else {
        rule.NewRecord();
        rule.EntityFieldID = fieldId;
        rule.RoleID = roleId;
        rule.UpdateAccess = 'No Access';
        rule.CreateAccess = 'No Access';
    }
    rule.ReadAccess = read;
    await mustSave(rule, `setting read ${read} on field ${fieldId} for role ${roleId}`);
}

/**
 * For an entity that already has field security: leaves the flag and every existing rule alone,
 * and gives the three fixture roles their own rules — `Allow` read on every restrictable field,
 * except `Name`, which the field-denied role is denied. Teardown deletes these rules by role.
 */
async function ruleConfiguredEntity(ctx: IntegrationCheckContext, fx: Fixture, entityName: string): Promise<void> {
    const entity = entityOf(ctx, entityName);
    const nameField = FieldOf(entity, 'Name');
    for (const [key, roleId] of Object.entries(fx.RoleIDs)) {
        for (const field of RestrictableFields(entity)) {
            const denied = key === 'FieldDenied' && UUIDsEqual(field.ID, nameField.ID);
            await setRoleFieldRule(ctx, field.ID, roleId, denied ? 'Deny' : 'Allow');
        }
    }
}

/**
 * Denies the source entities' `Name` to the field-denied role. An entity without field security
 * gets it switched on for the run (and off again in teardown); one that already has it keeps its
 * configuration, and only the fixture roles' rules are added.
 */
async function denySourceNames(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    for (const entityName of SOURCE_ENTITIES) {
        if (entityOf(ctx, entityName).EnableFieldLevelSecurity) {
            await ruleConfiguredEntity(ctx, fx, entityName);
            continue;
        }
        fx.SecuredEntities.push(entityName);
        await setFieldSecurity(ctx, entityName, true);
        await ctx.Provider.Refresh();
        const nameField = FieldOf(entityOf(ctx, entityName), 'Name');
        const [saved, message] = await SetRule(ctx, nameField.ID, fx.RoleIDs.FieldDenied, 'Deny', 'No Access', 'No Access');
        Assert(saved, `denying ${entityName}.Name failed: ${message}`);
    }
}

async function setSearchable(ctx: IntegrationCheckContext, fieldId: string, searchable: boolean): Promise<void> {
    const record = await ctx.Provider.GetEntityObject<MJEntityFieldEntity>('MJ: Entity Fields', ctx.User);
    Assert(await record.Load(fieldId), `failed to load entity field ${fieldId}`);
    record.IncludeInUserSearchAPI = searchable;
    await mustSave(record, `setting IncludeInUserSearchAPI on field ${fieldId} to ${searchable}`);
}

async function makeColumnsSearchable(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    for (const [entityName, column] of SEARCHED_COLUMNS) {
        const field = FieldOf(entityOf(ctx, entityName), column);
        if (!field.IncludeInUserSearchAPI) {
            fx.SearchableFieldIDs.push(field.ID);
            await setSearchable(ctx, field.ID, true);
        }
    }
}

function buildUser(ctx: IntegrationCheckContext, fx: Fixture, key: RoleKey): UserInfo {
    const id = crypto.randomUUID();
    const email = `${fx.Tag}-${key}@integration.test`;
    return new UserInfo(ctx.Provider, {
        ID: id,
        Name: email,
        Email: email,
        Type: 'User',
        IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: id, RoleID: fx.RoleIDs[key], Role: `${fx.Tag}-${key}` })],
    });
}

/** Records the Configuration values DC5 may change, so teardown can put them back byte for byte. */
async function rememberConfigurations(ctx: IntegrationCheckContext, fx: Fixture): Promise<void> {
    const entity = entityOf(ctx, APP_ROLES);
    const targets = [
        { Table: 'Entity' as const, ID: entity.ID },
        { Table: 'EntityField' as const, ID: FieldOf(entity, 'RecordName').ID },
    ];
    for (const target of targets) {
        fx.Configurations.push({ ...target, Value: await storedConfiguration(ctx, target.Table, target.ID) });
    }
}

async function setup(ctx: IntegrationCheckContext): Promise<void> {
    const fx: Fixture = {
        Tag: `zzz-it-dc-${Date.now()}`,
        RoleIDs: { Allowed: '', FieldDenied: '', RowFiltered: '' },
        Users: {},
        SecuredEntities: [],
        SearchableFieldIDs: [],
        Configurations: [],
    };
    fixtures.set(ctx, fx);
    await rememberConfigurations(ctx, fx);
    await createRolesAndGrants(ctx, fx);
    await createApplicationRows(ctx, fx);
    await createActionRows(ctx, fx);
    await makeColumnsSearchable(ctx, fx);
    await ctx.Provider.Refresh();
    await denySourceNames(ctx, fx);
    await ctx.Provider.Refresh();
    for (const key of ['Allowed', 'FieldDenied', 'RowFiltered'] as const) {
        fx.Users[key] = buildUser(ctx, fx, key);
    }
}

// ─────────────────────────────────────────────────────────────────── teardown

/** Runs one cleanup step; a failure is reported and the remaining steps still run. */
async function attempt(failures: string[], what: string, step: () => Promise<unknown>): Promise<void> {
    try {
        await step();
    } catch (e) {
        failures.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
}

async function restoreConfiguration(ctx: IntegrationCheckContext, stored: StoredConfiguration): Promise<void> {
    const update = (value: string, id: string) =>
        `UPDATE ${QuoteTable(ctx, stored.Table)} SET ${QuoteIdent(ctx, 'Configuration')} = ${value} WHERE ${idColumn(ctx)} = ${id}`;
    if (ctx.Pool) {
        await ctx.Pool.request().input('value', stored.Value).input('id', stored.ID).query(update('@value', '@id'));
        return;
    }
    if (!(ctx.Provider instanceof DatabaseProviderBase)) {
        throw new Error('declared-columns requires the server transport');
    }
    await ctx.Provider.ExecuteSQL(update('$1', '$2'), [stored.Value, stored.ID], undefined, ctx.User);
}

/** Removes the permission rows and switches the flag off again, through the entity path. */
async function removeFieldSecurity(ctx: IntegrationCheckContext, entityName: string): Promise<void> {
    await Q(ctx,
        `DELETE FROM ${QuoteTable(ctx, 'EntityFieldPermission')} WHERE ${QuoteIdent(ctx, 'EntityFieldID')} IN ` +
        `(SELECT ${idColumn(ctx)} FROM ${QuoteTable(ctx, 'EntityField')} ` +
        `WHERE ${QuoteIdent(ctx, 'EntityID')} = '${entityOf(ctx, entityName).ID}')`);
    if (entityOf(ctx, entityName).EnableFieldLevelSecurity) {
        await setFieldSecurity(ctx, entityName, false);
    }
}

async function deleteRows(ctx: IntegrationCheckContext, table: string, where: string): Promise<void> {
    await Q(ctx, `DELETE FROM ${QuoteTable(ctx, table)} WHERE ${where}`);
}

async function teardown(ctx: IntegrationCheckContext): Promise<void> {
    const fx = fixtures.get(ctx);
    if (!fx) {
        return;
    }
    const failures: string[] = [];
    const id = (value: string | undefined) => `'${value ?? '00000000-0000-0000-0000-000000000000'}'`;
    const column = (name: string) => QuoteIdent(ctx, name);
    const byTag = `${column('Name')} LIKE '${EscapeSQLString(fx.Tag)}%'`;
    const tagged = (table: string) => `SELECT ${idColumn(ctx)} FROM ${QuoteTable(ctx, table)} WHERE ${byTag}`;

    await attempt(failures, 'refresh', () => ctx.Provider.Refresh());
    for (const stored of fx.Configurations) {
        await attempt(failures, `restoring ${stored.Table}.Configuration`, () => restoreConfiguration(ctx, stored));
    }
    for (const fieldId of fx.SearchableFieldIDs) {
        await attempt(failures, `search flag on field ${fieldId}`, () => setSearchable(ctx, fieldId, false));
    }
    for (const entityName of fx.SecuredEntities) {
        await attempt(failures, `field security on ${entityName}`, () => removeFieldSecurity(ctx, entityName));
    }
    const steps: Array<[string, string]> = [
        ['EntityActionInvocation', `${idColumn(ctx)} = ${id(fx.InvocationID)}`],
        ['EntityAction', `${idColumn(ctx)} = ${id(fx.EntityActionID)}`],
        ['ApplicationRole', `${column('ApplicationID')} IN (${tagged('Application')})`],
        ['ApplicationEntity', `${column('ApplicationID')} IN (${tagged('Application')})`],
        ['ApplicationSetting', `${column('ApplicationID')} IN (${tagged('Application')})`],
        ['Application', byTag],
        // Field rules first: a rule needs its role's entity permission, and the role itself.
        ['EntityFieldPermission', `${column('RoleID')} IN (${tagged('Role')})`],
        ['EntityPermission', `${column('RoleID')} IN (${tagged('Role')})`],
        ['RowLevelSecurityFilter', byTag],
        ['Role', byTag],
    ];
    for (const [table, where] of steps) {
        await attempt(failures, `deleting from ${table}`, () => deleteRows(ctx, table, where));
    }
    await attempt(failures, 'final refresh', () => ctx.Provider.Refresh());
    fixtures.delete(ctx);
    if (failures.length > 0) {
        console.warn(`      ⚠ declared-columns teardown left state behind:\n        ${failures.join('\n        ')}`);
    }
}

// ─────────────────────────────────────────────────────────────────── reads

/** One row of a view under test: the key plus whichever columns came back. */
type Row = { ID: string } & Partial<Record<string, string | null>>;

type Outcome = { Success: boolean; Rows: Row[]; Message: string };

async function read(ctx: IntegrationCheckContext, params: RunViewParams, user: UserInfo): Promise<Outcome> {
    try {
        const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<Row>(params, user);
        return { Success: result.Success, Rows: result.Results ?? [], Message: result.ErrorMessage ?? '' };
    } catch (e) {
        return { Success: false, Rows: [], Message: e instanceof Error ? e.message : String(e) };
    }
}

/** The four ways a column can be reached through RunView. */
function requestsFor(c: ColumnCase): Record<'Read' | 'Filter' | 'Sort' | 'Search', RunViewParams> {
    const base: RunViewParams = { EntityName: c.EntityName, ResultType: 'simple', CacheLocal: true };
    const byKey = `ID = '${c.RowID}'`;
    return {
        Read: { ...base, ExtraFilter: byKey },
        Filter: { ...base, ExtraFilter: `${byKey} AND ${c.Column} = '${EscapeSQLString(c.Value)}'` },
        Sort: { ...base, ExtraFilter: byKey, OrderBy: `${c.Column} ASC` },
        Search: { ...base, UserSearchString: c.Value },
    };
}

async function recordName(ctx: IntegrationCheckContext, c: ColumnCase, user: UserInfo): Promise<string> {
    return ctx.Provider.GetEntityRecordName(c.EntityName, CompositeKey.FromURLSegment(entityOf(ctx, c.EntityName), c.RowID), user);
}

function rowOf(outcome: Outcome, c: ColumnCase): Row | undefined {
    return outcome.Rows.find((r) => UUIDsEqual(r.ID, c.RowID));
}

/** The allowed user reaches the value every way; this also proves each denial below is not vacuous. */
async function assertOpen(ctx: IntegrationCheckContext, c: ColumnCase, user: UserInfo): Promise<void> {
    for (const [kind, params] of Object.entries(requestsFor(c))) {
        const outcome = await read(ctx, params, user);
        Assert(outcome.Success, `allowed ${kind} of ${c.Label} failed: ${outcome.Message}`);
        AssertEqual(rowOf(outcome, c)?.[c.Column], c.Value, `allowed ${kind} of ${c.Label} must return the row with its value`);
    }
    if (c.Column === 'RecordName') {
        AssertEqual(await recordName(ctx, c, user), c.Value, `allowed record name of ${c.Label}`);
    }
}

/** The closed user reads the row but not the column, and cannot filter, sort, search or name by it. */
async function assertClosed(ctx: IntegrationCheckContext, c: ColumnCase, user: UserInfo, who: string): Promise<void> {
    const requests = requestsFor(c);
    const plain = await read(ctx, requests.Read, user);
    Assert(plain.Success, `${who}: reading ${c.EntityName} must still work: ${plain.Message}`);
    const row = rowOf(plain, c);
    Assert(row !== undefined, `${who}: the row itself must stay readable (${c.Label})`);
    Assert(row![c.Column] === undefined, `LEAK: ${who} read ${c.Label}: ${row![c.Column]}`);

    const narrowed = await read(ctx, { ...requests.Read, Fields: ['ID', c.Column] }, user);
    Assert(narrowed.Rows.every((r) => r[c.Column] === undefined), `LEAK: ${who} got ${c.Label} by naming it in Fields`);

    for (const kind of ['Filter', 'Sort'] as const) {
        const outcome = await read(ctx, requests[kind], user);
        Assert(!outcome.Success, `LEAK: ${who} may ${kind.toLowerCase()} by ${c.Label}`);
        Assert(outcome.Message.includes(c.Column), `${who}: the ${kind} refusal must be about ${c.Column}, got: ${outcome.Message}`);
    }

    const search = await read(ctx, requests.Search, user);
    Assert(rowOf(search, c) === undefined, `LEAK: ${who} found the row by searching for ${c.Label}`);

    if (c.Column === 'RecordName') {
        AssertEqual(await recordName(ctx, c, user), '', `${who} must get no record name for ${c.Label}`);
    }
}

/** Allowed first, so the cache is warm, then the closed user with identical requests. */
async function assertHiddenFrom(ctx: IntegrationCheckContext, c: ColumnCase, key: 'FieldDenied' | 'RowFiltered'): Promise<void> {
    const fx = fixtureOf(ctx);
    await assertOpen(ctx, c, required(fx.Users.Allowed, 'the allowed user'));
    await assertClosed(ctx, c, required(fx.Users[key], `the ${key} user`), key);
}

// ─────────────────────────────────────────────────────────────────── write rules

async function storedConfiguration(ctx: IntegrationCheckContext, table: StoredConfiguration['Table'], id: string): Promise<string | null> {
    const c = QuoteIdent(ctx, 'Configuration');
    const rows = await Q<{ Configuration: string | null }>(ctx, `SELECT ${c} FROM ${QuoteTable(ctx, table)} WHERE ${idColumn(ctx)} = '${id}'`);
    Assert(rows.length === 1, `expected one ${table} row ${id}`);
    return rows[0].Configuration;
}

/** The stored Configuration as an object with one top-level key replaced. */
function withKey(configuration: string | null, key: string, value: object): string {
    const current: object = configuration ? JSON.parse(configuration) : {};
    return JSON.stringify({ ...current, [key]: value });
}

async function assertSaveRefused(
    ctx: IntegrationCheckContext,
    record: MJEntityEntity | MJEntityFieldEntity,
    table: StoredConfiguration['Table'],
    next: string,
    reason: string,
): Promise<void> {
    const before = await storedConfiguration(ctx, table, record.ID);
    record.Configuration = next;
    Assert(!(await record.Save()), `the ${table} save must be refused`);
    const message = record.LatestResult?.CompleteMessage ?? '';
    Assert(message.includes(reason), `the refusal must say "${reason}", got: ${message}`);
    AssertEqual(await storedConfiguration(ctx, table, record.ID), before, `a refused save must not change ${table}.Configuration`);
}

async function loadEntityRecord(ctx: IntegrationCheckContext): Promise<MJEntityEntity> {
    const record = await ctx.Provider.GetEntityObject<MJEntityEntity>('MJ: Entities', ctx.User);
    Assert(await record.Load(entityOf(ctx, APP_ROLES).ID), `failed to load the '${APP_ROLES}' entity record`);
    return record;
}

async function loadFieldRecord(ctx: IntegrationCheckContext): Promise<MJEntityFieldEntity> {
    const record = await ctx.Provider.GetEntityObject<MJEntityFieldEntity>('MJ: Entity Fields', ctx.User);
    Assert(await record.Load(FieldOf(entityOf(ctx, APP_ROLES), 'RecordName').ID), 'failed to load the RecordName field record');
    return record;
}

async function checkEntityWriteRules(ctx: IntegrationCheckContext): Promise<void> {
    const changed = await loadEntityRecord(ctx);
    Assert(changed.Configuration?.includes('AdditionalSchemaInfo') === true, `'${APP_ROLES}' must ship a declaration`);
    await assertSaveRefused(ctx, changed, 'Entity', withKey(changed.Configuration, 'AdditionalSchemaInfo', { NewColumns: [] }), 'mj sync push');

    const removed = await loadEntityRecord(ctx);
    await assertSaveRefused(ctx, removed, 'Entity', '{}', 'mj sync push');

    const other = await loadEntityRecord(ctx);
    other.Configuration = withKey(other.Configuration, 'IntegrationTestMarker', { Run: fixtureOf(ctx).Tag });
    await mustSave(other, 'saving another Entity Configuration key');
    const stored = await storedConfiguration(ctx, 'Entity', other.ID);
    Assert(stored?.includes(fixtureOf(ctx).Tag) === true, 'the other Entity Configuration key must be stored');
}

async function checkFieldWriteRules(ctx: IntegrationCheckContext): Promise<void> {
    const changed = await loadFieldRecord(ctx);
    Assert(changed.Configuration?.includes('DeclaredColumn') === true, 'CodeGen must have written DeclaredColumn on RecordName');
    await assertSaveRefused(ctx, changed, 'EntityField', withKey(changed.Configuration, 'DeclaredColumn', { Sources: [] }), 'Only CodeGen');

    const removed = await loadFieldRecord(ctx);
    await assertSaveRefused(ctx, removed, 'EntityField', '{}', 'Only CodeGen');

    const other = await loadFieldRecord(ctx);
    other.Configuration = withKey(other.Configuration, 'IntegrationTestMarker', { Run: fixtureOf(ctx).Tag });
    await mustSave(other, 'saving another Entity Field Configuration key');
    const stored = await storedConfiguration(ctx, 'EntityField', other.ID);
    Assert(stored?.includes(fixtureOf(ctx).Tag) === true && stored.includes('DeclaredColumn'),
        'the other Entity Field Configuration key must be stored beside DeclaredColumn');
}

// ─────────────────────────────────────────────────────────────────── checks

export const DeclaredColumnsChecks: NamedCheck[] = [
    {
        Id: 'declared-columns.DC1',
        Name: 'declared RecordName has the expected value and the record-name API returns it',
        Fn: async (ctx) => {
            const c = required(fixtureOf(ctx).AppRoleName, 'the application role');
            const rows = await Q<{ RecordName: string }>(ctx,
                `SELECT ${QuoteIdent(ctx, 'RecordName')} FROM ${QuoteTable(ctx, entityOf(ctx, APP_ROLES).BaseView)} ` +
                `WHERE ${idColumn(ctx)} = '${c.RowID}'`);
            AssertEqual(rows[0]?.RecordName, c.Value, 'the base view must compute the declared name');
            AssertEqual(await recordName(ctx, c, ctx.User), c.Value, 'GetEntityRecordName must return the declared name');
        },
    },
    {
        Id: 'declared-columns.DC2',
        Name: 'a field denial on a source hides the declared column on every read path',
        Fn: async (ctx) => {
            const fx = fixtureOf(ctx);
            await assertHiddenFrom(ctx, required(fx.AppRoleName, 'the application role'), 'FieldDenied');
            await assertHiddenFrom(ctx, required(fx.EntityActionName, 'the entity action'), 'FieldDenied');
        },
    },
    {
        Id: 'declared-columns.DC3',
        Name: 'a row filter on a source hides the declared column on every read path',
        Fn: async (ctx) => {
            const fx = fixtureOf(ctx);
            await assertHiddenFrom(ctx, required(fx.AppRoleName, 'the application role'), 'RowFiltered');
            await assertHiddenFrom(ctx, required(fx.EntityActionName, 'the entity action'), 'RowFiltered');
        },
    },
    {
        Id: 'declared-columns.DC4',
        Name: 'a foreign-key name copying a declared name, and the name built from it, are hidden the same way',
        Fn: async (ctx) => {
            const fx = fixtureOf(ctx);
            for (const key of ['FieldDenied', 'RowFiltered'] as const) {
                await assertHiddenFrom(ctx, required(fx.CopiedName, 'the invocation'), key);
                await assertHiddenFrom(ctx, required(fx.InvocationName, 'the invocation'), key);
            }
        },
    },
    {
        Id: 'declared-columns.DC5',
        Name: 'AdditionalSchemaInfo and DeclaredColumn cannot be changed outside a push; other keys can',
        Fn: async (ctx) => {
            await checkEntityWriteRules(ctx);
            await checkFieldWriteRules(ctx);
        },
    },
];

for (const check of DeclaredColumnsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
IntegrationCheckRegistry.Instance.RegisterLifecycle('declared-columns', { Setup: setup, Teardown: teardown });
