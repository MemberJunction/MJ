/**
 * Metadata for the declared-column tests:
 *
 * - `Accounts` declares `Label` (its name) from `Name` and `City`.
 * - `Contacts.Account` copies `Label` through a foreign key, and `Contacts` declares `Card` (its name) from `Account` and `Title`.
 * - `Deals.Contact` copies `Card`: three linked entities.
 * - `Skills` declares `Summary` from `Agent`, an ordinary foreign-key name.
 * - `Pets` > `Cats` > `Kittens` is an IS-A chain. `Pets.Tag` is a computed column read from `OwnerPhone`,
 *   `Pets.Display` a view column read from it; `Cats` declares its own `Display` and a `Greeting` from the inherited phone.
 */
import { EntityInfo, FieldPermissionAccess } from '../../generic/entityInfo';
import type { IMetadataProvider } from '../../generic/interfaces';
import { RowLevelSecurityFilterInfo, UserInfo, UserRoleInfo } from '../../generic/securityInfo';

export const ADMIN_ROLE = 'b1000000-0000-0000-0000-000000000001';
export const SALES_ROLE = 'b1000000-0000-0000-0000-000000000002';
export const FILTER_ID = 'f1000000-0000-0000-0000-000000000001';

export type Source = { Entity: string; Field: string; OtherRows?: boolean };

export interface FieldSpec {
    Name: string;
    Virtual?: boolean;
    Computed?: boolean;
    NameField?: boolean;
    /** Entity key of the related entity, for a foreign key. */
    To?: string;
    NameMap?: string;
    JoinFields?: string;
    /** Sources of the `DeclaredColumn` record. */
    Sources?: Source[];
    /** Raw `Configuration` text, overriding {@link Sources}. */
    Configuration?: string;
    DeniedToSales?: boolean;
    /** An encrypted field, with the API settings given. */
    Encrypted?: { AllowDecryptInAPI?: boolean; SendEncryptedValue?: boolean };
}

export interface EntitySpec {
    Name: string;
    Fields: FieldSpec[];
    NewColumns?: string[];
    Parent?: string;
    RowFilterForSales?: boolean;
    NoReadForSales?: boolean;
}

export type Specs = Record<string, EntitySpec>;

export function baseSpecs(): Specs {
    return {
        Accounts: {
            Name: 'Accounts', NewColumns: ['Label'],
            Fields: [
                { Name: 'Name' }, { Name: 'City' },
                { Name: 'Label', Virtual: true, NameField: true, Sources: [{ Entity: 'Accounts', Field: 'Name' }, { Entity: 'Accounts', Field: 'City' }] },
            ],
        },
        Contacts: {
            Name: 'Contacts', NewColumns: ['Card'],
            Fields: [
                { Name: 'AccountID', To: 'Accounts', NameMap: 'Account' },
                { Name: 'Account', Virtual: true, Sources: [{ Entity: 'Accounts', Field: 'Label' }] },
                { Name: 'Title' },
                { Name: 'Card', Virtual: true, NameField: true, Sources: [{ Entity: 'Contacts', Field: 'Account' }, { Entity: 'Contacts', Field: 'Title' }] },
            ],
        },
        Deals: {
            Name: 'Deals',
            Fields: [
                { Name: 'ContactID', To: 'Contacts', NameMap: 'Contact' },
                { Name: 'Contact', Virtual: true, Sources: [{ Entity: 'Contacts', Field: 'Card' }] },
                { Name: 'Stage' },
            ],
        },
        Agents: { Name: 'Agents', Fields: [{ Name: 'Name' }] },
        Skills: {
            Name: 'Skills', NewColumns: ['Summary'],
            Fields: [
                { Name: 'AgentID', To: 'Agents', NameMap: 'Agent' },
                { Name: 'Agent', Virtual: true },
                { Name: 'Summary', Virtual: true, Sources: [{ Entity: 'Skills', Field: 'Agent' }] },
            ],
        },
        Pets: {
            Name: 'Pets',
            Fields: [
                { Name: 'OwnerPhone' }, { Name: 'Color' },
                { Name: 'Tag', Virtual: true, Computed: true, Sources: [{ Entity: 'Pets', Field: 'OwnerPhone' }] },
                { Name: 'Display', Virtual: true, Sources: [{ Entity: 'Pets', Field: 'OwnerPhone' }] },
            ],
        },
        Cats: {
            Name: 'Cats', Parent: 'Pets', NewColumns: ['Display', 'Greeting'],
            Fields: [
                { Name: 'OwnerPhone', Virtual: true }, { Name: 'Color', Virtual: true }, { Name: 'Tag', Virtual: true },
                { Name: 'Display', Virtual: true, Sources: [{ Entity: 'Cats', Field: 'Color' }] },
                { Name: 'Greeting', Virtual: true, Sources: [{ Entity: 'Cats', Field: 'OwnerPhone' }] },
            ],
        },
        Kittens: {
            Name: 'Kittens', Parent: 'Cats',
            Fields: [{ Name: 'OwnerPhone', Virtual: true }, { Name: 'Tag', Virtual: true }],
        },
    };
}

export function entityID(key: string): string {
    const index = Object.keys(baseSpecs()).indexOf(key) + 1;
    return `a1000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
}

export function fieldOf(specs: Specs, entity: string, field: string): FieldSpec {
    const found = specs[entity].Fields.find((f) => f.Name === field);
    if (!found) {
        throw new Error(`fixture field ${entity}.${field} missing`);
    }
    return found;
}

function fieldConfiguration(spec: FieldSpec): string | null {
    if (spec.Configuration !== undefined) {
        return spec.Configuration;
    }
    return spec.Sources ? JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources: spec.Sources } }) : null;
}

function fieldRules(fieldID: string, deniedToSales: boolean): Array<Record<string, unknown>> {
    return [ADMIN_ROLE, SALES_ROLE].map((RoleID) => ({
        ID: `${fieldID}-${RoleID}`, EntityFieldID: fieldID, RoleID,
        ReadAccess: deniedToSales && RoleID === SALES_ROLE ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow,
        UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess,
    }));
}

function buildEntity(key: string, spec: EntitySpec, provider: IMetadataProvider): EntityInfo {
    const id = entityID(key);
    const secured = spec.Fields.some((f) => f.DeniedToSales);
    const fields: FieldSpec[] = [{ Name: 'ID' }, ...spec.Fields];
    const newColumns = spec.NewColumns?.map((Name) => ({ Name, Expressions: [{ Platform: 'sqlserver', SQL: "''" }] }));
    return new EntityInfo({
        ID: id, Name: spec.Name, SchemaName: 'x', BaseTable: key, BaseView: `vw${key}`, AllowCaching: true,
        ParentID: spec.Parent ? entityID(spec.Parent) : null,
        Configuration: newColumns ? JSON.stringify({ AdditionalSchemaInfo: { NewColumns: newColumns } }) : null,
        EnableFieldLevelSecurity: secured,
        Permissions: [
            { ID: `${id}-admin`, EntityID: id, RoleID: ADMIN_ROLE, CanRead: true, Type: 'Allow' },
            { ID: `${id}-sales`, EntityID: id, RoleID: SALES_ROLE, CanRead: !spec.NoReadForSales, Type: 'Allow', ReadRLSFilterID: spec.RowFilterForSales ? FILTER_ID : null },
        ],
        Fields: fields.map((f, i) => ({
            ID: `${id}-f${i}`, EntityID: id, Sequence: i + 1, Name: f.Name, CodeName: f.Name,
            Type: f.Name === 'ID' || f.To ? 'uniqueidentifier' : 'nvarchar',
            IsPrimaryKey: f.Name === 'ID', IsVirtual: !!f.Virtual, IsComputed: !!f.Computed, IsNameField: !!f.NameField || (f.Name === 'Name' && key === 'Agents'),
            RelatedEntityID: f.To ? entityID(f.To) : null, RelatedEntityFieldName: f.To ? 'ID' : null,
            RelatedEntityNameFieldMap: f.NameMap ?? null, RelatedEntityJoinFields: f.JoinFields ?? null,
            Configuration: fieldConfiguration(f),
            ...(f.Encrypted ? { Encrypt: true, EncryptionKeyID: 'key-1', ...f.Encrypted } : {}),
            EntityFieldPermissions: secured ? fieldRules(`${id}-f${i}`, !!f.DeniedToSales) : [],
        })),
    }, provider);
}

export interface World {
    Provider: IMetadataProvider;
    Entity(name: string): EntityInfo;
}

export function buildWorld(specs: Specs): World {
    const entities: EntityInfo[] = [];
    const byName = new Map<string, EntityInfo>();
    const provider = {
        Entities: entities,
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        RowLevelSecurityFilters: [new RowLevelSecurityFilterInfo({ ID: FILTER_ID, Name: 'Mine', FilterText: "Owner = 'me'" })],
    } as unknown as IMetadataProvider;
    for (const [key, spec] of Object.entries(specs)) {
        const entity = buildEntity(key, spec, provider);
        entities.push(entity);
        byName.set(entity.Name.toLowerCase(), entity);
    }
    return {
        Provider: provider,
        Entity: (name) => {
            const found = byName.get(name.toLowerCase());
            if (!found) {
                throw new Error(`fixture entity ${name} missing`);
            }
            return found;
        },
    };
}

/** A user with one role, or with whatever role `roleID` gives when it is asked. */
export function buildUser(roleID: string | (() => string)): UserInfo {
    const current = typeof roleID === 'string' ? () => roleID : roleID;
    const user = new UserInfo();
    user.ID = `user-${current()}`;
    user.Email = `${current()}@example.com`;
    Object.defineProperty(user, 'UserRoles', { get: () => [new UserRoleInfo({ UserID: user.ID, RoleID: current(), Role: current() })] });
    return user;
}
