/**
 * D-11 — record-name template columns at the MJCore read-enforcement points.
 *
 * A record-name template can reach a value the user may not read: a field-security denial on a
 * hop target, or a row they cannot see. The generated column holding the composed name (the own
 * `RecordName` column) and every referrer's FK name column pointing at a template entity are then
 * withheld for that user, exactly as a denied field is, at every point that narrows what a user
 * sees. These tests pin each MJCore point, for BOTH column kinds, with a restricted user who is
 * denied the template's terminal field, and an admin who is not.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo, FieldPermissionAccess, FieldSecurityError } from '../generic/entityInfo';
import { ProjectEntityValuesForUser } from '../generic/entityValueFieldSecurity';
import { FieldSecuritySQLGate } from '../generic/fieldSecuritySQLGate';
import { CompositeFilterSQLCompiler } from '../generic/filters/compositeFilterSQL';
import { GetIndexRestrictedFieldNames } from '../generic/indexRestrictedFields';
import type { IEntityDataProvider, IMetadataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { RunViewParams } from '../views/runView';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

const ADMIN_ROLE = '20000000-0000-0000-0000-000000000001';
const RESTRICTED_ROLE = '20000000-0000-0000-0000-000000000002';
const ACTIONS_ID = '21000000-0000-0000-0000-000000000001';
const TEMPLATE_ID = '21000000-0000-0000-0000-000000000002';
const REFERRER_ID = '21000000-0000-0000-0000-000000000003';

const TEMPLATE_ENTITY = 'Test Entity Actions';
const REFERRER_ENTITY = 'Test Entity Action Params';

/** The two template-derived columns, as each entity names them. */
const OWN_COLUMN = 'RecordName';
const REFERRER_COLUMN = 'Entity Action';

function readRule(fieldID: string, roleID: string, access: FieldPermissionAccess): Record<string, unknown> {
    return {
        ID: `${fieldID}-${roleID}`,
        EntityFieldID: fieldID,
        RoleID: roleID,
        ReadAccess: access,
        UpdateAccess: FieldPermissionAccess.NoAccess,
        CreateAccess: FieldPermissionAccess.NoAccess,
    };
}

function everyRoleReads(entityID: string): Array<Record<string, unknown>> {
    return [ADMIN_ROLE, RESTRICTED_ROLE].map((roleID) => ({
        EntityID: entityID, RoleID: roleID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true,
    }));
}

interface FieldSpec {
    Name: string;
    Type?: string;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    IsVirtual?: boolean;
    RelatedEntityID?: string;
    RelatedEntityNameFieldMap?: string;
    IncludeInUserSearchAPI?: boolean;
    EntityFieldPermissions?: Array<Record<string, unknown>>;
}

function entity(id: string, name: string, fields: FieldSpec[], extra: Record<string, unknown> = {}): EntityInfo {
    const table = name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: table,
        BaseView: `vw${table}`,
        BaseViewGenerated: true,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        Permissions: everyRoleReads(id),
        ...extra,
        Fields: fields.map((f, i) => ({
            ID: `${id}-f${i}`,
            EntityID: id,
            Entity: name,
            Sequence: i + 1,
            Name: f.Name,
            CodeName: f.Name.replace(/[^A-Za-z0-9_]/g, '_'),
            Type: f.Type ?? 'nvarchar',
            Length: 200,
            AllowsNull: true,
            AllowUpdateAPI: true,
            IsPrimaryKey: f.IsPrimaryKey ?? false,
            IsNameField: f.IsNameField ?? false,
            IsVirtual: f.IsVirtual ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
            IncludeInUserSearchAPI: f.IncludeInUserSearchAPI ?? false,
            UserSearchPredicateAPI: 'Contains',
            EntityFieldPermissions: f.EntityFieldPermissions ?? [],
        })),
    });
}

/**
 * Actions carries field security: the restricted role is denied its name field. The template
 * entity names its records `{ActionID}` — the action's name — so the composed name reaches a
 * value the restricted user may not read. Neither the template entity nor its referrer has field
 * security of its own: the template is the only reason anything is withheld on them.
 */
function buildWorld(): { actions: EntityInfo; template: EntityInfo; referrer: EntityInfo; all: EntityInfo[] } {
    const actions = entity(ACTIONS_ID, 'Test Actions', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: [
            readRule(`${ACTIONS_ID}-f0`, ADMIN_ROLE, FieldPermissionAccess.Allow),
            readRule(`${ACTIONS_ID}-f0`, RESTRICTED_ROLE, FieldPermissionAccess.Allow),
        ] },
        { Name: 'Name', IsNameField: true, EntityFieldPermissions: [
            readRule(`${ACTIONS_ID}-f1`, ADMIN_ROLE, FieldPermissionAccess.Allow),
            readRule(`${ACTIONS_ID}-f1`, RESTRICTED_ROLE, FieldPermissionAccess.Deny),
        ] },
    ], { EnableFieldLevelSecurity: true });
    const template = entity(TEMPLATE_ID, TEMPLATE_ENTITY, [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'ActionID', Type: 'uniqueidentifier', RelatedEntityID: ACTIONS_ID },
        { Name: 'Label', IncludeInUserSearchAPI: true },
        { Name: OWN_COLUMN, IsVirtual: true, IncludeInUserSearchAPI: true },
    ], { RecordNameTemplate: '{ActionID}' });
    const referrer = entity(REFERRER_ID, REFERRER_ENTITY, [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'EntityActionID', Type: 'uniqueidentifier', RelatedEntityID: TEMPLATE_ID, RelatedEntityNameFieldMap: REFERRER_COLUMN },
        { Name: 'Value', IncludeInUserSearchAPI: true },
        { Name: REFERRER_COLUMN, IsVirtual: true, IncludeInUserSearchAPI: true },
    ]);
    return { actions, template, referrer, all: [actions, template, referrer] };
}

function buildUser(roleID: string, id: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Name = id;
    user.Email = `${id}@example.com`;
    user.IsActive = true;
    (user as unknown as Record<string, unknown>)['_UserRoles'] = [new UserRoleInfo({ UserID: id, RoleID: roleID, Role: `Role-${roleID}` })];
    return user;
}

/** A provider over the test world, exposing the protected post-cache projection. */
class RecordNameWorldProvider extends TestMetadataProvider {
    constructor(private readonly world: EntityInfo[]) {
        super();
        for (const e of world) {
            e.SetOwningProvider(this);
        }
    }
    public override get Entities(): EntityInfo[] { return this.world; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this.world.find((e) => e.Name.trim().toLowerCase() === name?.trim().toLowerCase());
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        return this.world.find((e) => e.ID.toLowerCase() === id?.trim().toLowerCase());
    }
    public ProjectRows<T>(rows: T[], params: RunViewParams, user: UserInfo): T[] {
        return this.ApplyFieldSecurityProjection(rows, params, user);
    }
}

class PlainEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
}

const ROW_ID = '22000000-0000-0000-0000-000000000001';

/** Each template-derived column, on the entity that carries it. */
const COLUMNS: Array<{ label: string; entityName: string; column: string; plainColumn: string }> = [
    { label: 'the own template column', entityName: TEMPLATE_ENTITY, column: OWN_COLUMN, plainColumn: 'Label' },
    { label: 'a referrer FK name column', entityName: REFERRER_ENTITY, column: REFERRER_COLUMN, plainColumn: 'Value' },
];

let world: ReturnType<typeof buildWorld>;
let provider: RecordNameWorldProvider;
let admin: UserInfo;
let restricted: UserInfo;
let previousProvider: IMetadataProvider | null;

function entityNamed(name: string): EntityInfo {
    const found = provider.EntityByName(name);
    if (!found) {
        throw new Error(`fixture entity ${name} missing`);
    }
    return found;
}

function rowFor(entityName: string): Record<string, unknown> {
    return entityName === TEMPLATE_ENTITY
        ? { ID: ROW_ID, ActionID: ROW_ID, Label: 'shown', [OWN_COLUMN]: 'secret action' }
        : { ID: ROW_ID, EntityActionID: ROW_ID, Value: 'shown', [REFERRER_COLUMN]: 'secret action' };
}

beforeAll(() => {
    world = buildWorld();
    provider = new RecordNameWorldProvider(world.all);
    admin = buildUser(ADMIN_ROLE, 'admin-user');
    restricted = buildUser(RESTRICTED_ROLE, 'restricted-user');
    previousProvider = Metadata.Provider;
    Metadata.Provider = provider;
});

afterAll(() => {
    Metadata.Provider = previousProvider as ProviderBase;
});

describe('the world withholds both column kinds from the restricted user only', () => {
    it('neither entity has field security of its own, yet the effective gate applies', () => {
        expect(world.template.FieldLevelSecurityApplies).toBe(false);
        expect(world.referrer.FieldLevelSecurityApplies).toBe(false);
        expect(world.template.EffectiveReadFieldSecurityApplies).toBe(true);
        expect(world.referrer.EffectiveReadFieldSecurityApplies).toBe(true);
        expect([...world.template.GetEffectiveDeniedReadFields(restricted)]).toEqual(['recordname']);
        expect([...world.referrer.GetEffectiveDeniedReadFields(restricted)].sort()).toEqual(['entity action', 'entity_action']);
        expect(world.template.GetEffectiveDeniedReadFields(admin).size).toBe(0);
        expect(world.referrer.GetEffectiveDeniedReadFields(admin).size).toBe(0);
    });

    it('the provider delegate returns the same effective set', () => {
        expect(provider.GetEffectiveDeniedReadFields(world.template, restricted).has('recordname')).toBe(true);
        expect(provider.GetEffectiveDeniedReadFields(world.referrer, restricted).has('entity action')).toBe(true);
    });
});

describe.each(COLUMNS)('$label', ({ entityName, column, plainColumn }) => {
    const sqlColumn = (): string => `[${column}]`;

    it('IsFieldReadableByUser: unreadable for the restricted user, readable for the admin', () => {
        const e = entityNamed(entityName);
        expect(e.IsFieldReadableByUser(column, restricted)).toBe(false);
        expect(e.IsFieldReadableByUser(column, admin)).toBe(true);
        expect(e.IsFieldReadableByUser(plainColumn, restricted)).toBe(true);
    });

    it('ExtraFilter: naming the column is a violation for the restricted user only', () => {
        const e = entityNamed(entityName);
        const filter = `${sqlColumn()} LIKE 'secret%'`;
        const context = (user: UserInfo) => ({ User: user, Dialect: 'sqlserver' as const, Catalog: world.all, TargetEntity: e });
        expect(FieldSecuritySQLGate.FindViolation(filter, context(restricted))).not.toBeNull();
        expect(FieldSecuritySQLGate.FindViolation(filter, context(admin))).toBeNull();
        expect(FieldSecuritySQLGate.FindViolation(`[${plainColumn}] = 'x'`, context(restricted))).toBeNull();
    });

    it('ExtraFilter: the column alone makes the user one who carries denials, in a catalog with no field security', () => {
        const e = entityNamed(entityName);
        const catalog = [world.template, world.referrer];
        const filter = `${sqlColumn()} LIKE 'secret%'`;
        expect(FieldSecuritySQLGate.CatalogHasDenialsForUser(catalog, restricted)).toBe(true);
        expect(FieldSecuritySQLGate.CatalogHasDenialsForUser(catalog, admin)).toBe(false);
        expect(FieldSecuritySQLGate.FindViolation(filter, { User: restricted, Dialect: 'sqlserver', Catalog: catalog, TargetEntity: e })).not.toBeNull();
        // A "no such column" rejection reads as the denial, so the two cannot be told apart.
        const rejection = new Error(`Invalid column name '${column}'.`);
        expect(FieldSecuritySQLGate.ErrorForInvalidColumn(rejection, e, restricted)).toBeInstanceOf(FieldSecurityError);
        expect(FieldSecuritySQLGate.ErrorForInvalidColumn(rejection, e, admin)).toBeNull();
    });

    it('OrderBy: sorting by the column is a violation for the restricted user only', () => {
        const e = entityNamed(entityName);
        const context = (user: UserInfo) => ({ User: user, Dialect: 'sqlserver' as const, Catalog: world.all, TargetEntity: e });
        expect(FieldSecuritySQLGate.FindSortViolation(`${sqlColumn()} DESC`, context(restricted))).not.toBeNull();
        expect(FieldSecuritySQLGate.FindSortViolation(`${sqlColumn()} DESC`, context(admin))).toBeNull();
    });

    it('composite filter: a condition on the column is refused for the restricted user only', () => {
        const e = entityNamed(entityName);
        const filter = { logic: 'and' as const, filters: [{ field: column, operator: 'eq' as const, value: 'secret action' }] };
        expect(() => CompositeFilterSQLCompiler.AssertFieldsAllowed(filter, e, restricted)).toThrow(FieldSecurityError);
        expect(() => CompositeFilterSQLCompiler.AssertFieldsAllowed(filter, e, admin)).not.toThrow();
    });

    it('post-cache projection: the column is dropped from simple rows for the restricted user only', () => {
        const params = { EntityName: entityName, ResultType: 'simple' } as RunViewParams;
        const [narrowed] = provider.ProjectRows([rowFor(entityName)], params, restricted);
        expect(column in narrowed).toBe(false);
        expect(narrowed[plainColumn]).toBe('shown');
        const [full] = provider.ProjectRows([rowFor(entityName)], params, admin);
        expect(full[column]).toBe('secret action');
    });

    it('boundary projection (ProjectEntityValuesForUser): the column is dropped for the restricted user only', () => {
        const e = entityNamed(entityName);
        const narrowed = ProjectEntityValuesForUser(provider, e, rowFor(entityName), restricted);
        expect(narrowed && column in narrowed).toBe(false);
        expect(ProjectEntityValuesForUser(provider, e, rowFor(entityName), admin)?.[column]).toBe('secret action');
    });

    it('BaseEntity hydration: an object built for the restricted user never holds the column', async () => {
        const e = entityNamed(entityName);
        const restrictedObject = new PlainEntity(e, provider as unknown as IEntityDataProvider);
        restrictedObject.ContextCurrentUser = restricted;
        await restrictedObject.LoadFromData(rowFor(entityName));
        expect(column in (restrictedObject.GetAll() as Record<string, unknown>)).toBe(false);
        expect(JSON.stringify(restrictedObject)).not.toContain('secret action');
        expect(restrictedObject.Get(plainColumn)).toBe('shown');

        const adminObject = new PlainEntity(e, provider as unknown as IEntityDataProvider);
        adminObject.ContextCurrentUser = admin;
        await adminObject.LoadFromData(rowFor(entityName));
        expect(adminObject.Get(column)).toBe('secret action');
    });

    it('derived indexes: the column is index-restricted although the entity has no field security', () => {
        const e = entityNamed(entityName);
        expect(GetIndexRestrictedFieldNames(e).has(column.toLowerCase())).toBe(true);
        expect(GetIndexRestrictedFieldNames(e).has(plainColumn.toLowerCase())).toBe(false);
    });
});
