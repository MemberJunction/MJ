/**
 * Entity fixtures for the record-name template CodeGen tests (D-17, D-23, D-24, D-25).
 *
 * Schema `__mj`:
 *   Applications (name field Name), Role Categories (name field Name),
 *   Roles (name field Name, FK CategoryID → Role Categories),
 *   Application Roles (FKs ApplicationID → Applications, RoleID → Roles; carries the template),
 *   AAA Role Notes (FK ApplicationRoleID → Application Roles; sorts BEFORE its target).
 * Schema `app`:
 *   App Notes (FK ApplicationRoleID → Application Roles; a cross-schema referrer).
 */
import { EntityInfo, IMetadataProvider, Metadata } from '@memberjunction/core';

export const APPLICATIONS_ID = '10000000-0000-0000-0000-000000000001';
export const CATEGORIES_ID = '10000000-0000-0000-0000-000000000002';
export const ROLES_ID = '10000000-0000-0000-0000-000000000003';
export const APP_ROLES_ID = '10000000-0000-0000-0000-000000000004';
export const ROLE_NOTES_ID = '10000000-0000-0000-0000-000000000005';
export const APP_NOTES_ID = '10000000-0000-0000-0000-000000000006';
export const SUMMARIES_ID = '10000000-0000-0000-0000-000000000007';
export const SUMMARY_NOTES_ID = '10000000-0000-0000-0000-000000000008';

/** What a fixture FK points at. */
export interface FKTarget {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    ClassName: string;
}

/** One field of a fixture entity. */
export interface FieldFixture {
    Name: string;
    Type?: string;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    AutoUpdateIsNameField?: boolean;
    IsVirtual?: boolean;
    IsComputed?: boolean;
    /** Makes the field an FK with a name join to `Target`, selected under `NameMap`. */
    FK?: { Target: FKTarget; NameMap: string };
}

/** One fixture entity. */
export interface EntityFixture {
    ID: string;
    Name: string;
    SchemaName?: string;
    BaseTable: string;
    BaseView?: string;
    Template?: string | null;
    VirtualEntity?: boolean;
    BaseViewGenerated?: boolean;
    Fields: FieldFixture[];
}

function fieldRow(entity: EntityFixture, f: FieldFixture, index: number): Record<string, unknown> {
    const row: Record<string, unknown> = {
        // 2xxxxxxx-0000-0000-0000-<entity suffix><field index>: unique per entity and field
        ID: `2${entity.ID.slice(1, 24)}${entity.ID.slice(-4)}${String(index + 1).padStart(8, '0')}`,
        EntityID: entity.ID,
        Entity: entity.Name,
        Name: f.Name,
        CodeName: f.Name,
        Type: f.Type ?? (f.Name.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar'),
        Length: f.Name.endsWith('ID') ? 16 : 510,
        Sequence: index + 1,
        IsPrimaryKey: f.IsPrimaryKey ?? f.Name === 'ID',
        IsNameField: f.IsNameField ?? false,
        AutoUpdateIsNameField: f.AutoUpdateIsNameField ?? true,
        IsVirtual: f.IsVirtual ?? false,
        IsComputed: f.IsComputed ?? false,
        AllowsNull: f.Name !== 'ID',
        AllowUpdateAPI: true,
        AutoIncrement: false,
        DefaultValue: '',
    };
    if (f.FK) {
        Object.assign(row, {
            RelatedEntityID: f.FK.Target.ID,
            RelatedEntityFieldName: 'ID',
            IncludeRelatedEntityNameFieldInBaseView: true,
            RelatedEntity: f.FK.Target.Name,
            RelatedEntityClassName: f.FK.Target.ClassName,
            RelatedEntityCodeName: f.FK.Target.ClassName,
            RelatedEntitySchemaName: f.FK.Target.SchemaName,
            RelatedEntityBaseTable: f.FK.Target.BaseTable,
            RelatedEntityBaseView: f.FK.Target.BaseView,
            RelatedEntityNameFieldMap: f.FK.NameMap, // pre-known → no metadata write-back
        });
    }
    return row;
}

/** Builds an `EntityInfo` from a fixture. */
export function MakeEntity(fixture: EntityFixture): EntityInfo {
    const schema = fixture.SchemaName ?? '__mj';
    return new EntityInfo({
        ID: fixture.ID,
        Name: fixture.Name,
        SchemaName: schema,
        BaseTable: fixture.BaseTable,
        BaseTableCodeName: fixture.BaseTable,
        ClassName: fixture.BaseTable,
        CodeName: fixture.BaseTable,
        BaseView: fixture.BaseView ?? `vw${fixture.BaseTable}s`,
        BaseViewGenerated: fixture.BaseViewGenerated ?? true,
        VirtualEntity: fixture.VirtualEntity ?? false,
        IncludeInAPI: true,
        DeleteType: 'Hard',
        RecordNameTemplate: fixture.Template ?? null,
        EntityFields: fixture.Fields.map((f, i) => fieldRow(fixture, f, i)),
        EntityPermissions: [],
    });
}

/** The FK-target description of a fixture. */
export function TargetOf(fixture: EntityFixture): FKTarget {
    return {
        ID: fixture.ID,
        Name: fixture.Name,
        SchemaName: fixture.SchemaName ?? '__mj',
        BaseTable: fixture.BaseTable,
        BaseView: fixture.BaseView ?? `vw${fixture.BaseTable}s`,
        ClassName: fixture.BaseTable,
    };
}

export const APPLICATIONS: EntityFixture = {
    ID: APPLICATIONS_ID, Name: 'Applications', BaseTable: 'Application',
    Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
};
export const CATEGORIES: EntityFixture = {
    ID: CATEGORIES_ID, Name: 'Role Categories', BaseTable: 'RoleCategory', BaseView: 'vwRoleCategories',
    Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
};
export const ROLES: EntityFixture = {
    ID: ROLES_ID, Name: 'Roles', BaseTable: 'Role',
    Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }, { Name: 'CategoryID', FK: { Target: TargetOf(CATEGORIES), NameMap: 'Category' } }],
};

/** Application Roles with the given template (or none). */
export function AppRolesFixture(template: string | null, extraFields: FieldFixture[] = []): EntityFixture {
    return {
        ID: APP_ROLES_ID, Name: 'Application Roles', BaseTable: 'ApplicationRole', Template: template,
        Fields: [
            { Name: 'ID' },
            { Name: 'ApplicationID', FK: { Target: TargetOf(APPLICATIONS), NameMap: 'Application' } },
            { Name: 'RoleID', FK: { Target: TargetOf(ROLES), NameMap: 'Role' } },
            ...extraFields,
        ],
    };
}

/** A same-schema referrer of Application Roles whose name sorts before its target. */
export function RoleNotesFixture(): EntityFixture {
    return {
        ID: ROLE_NOTES_ID, Name: 'AAA Role Notes', BaseTable: 'RoleNote',
        Fields: [{ Name: 'ID' }, { Name: 'Text' }, { Name: 'ApplicationRoleID', FK: { Target: TargetOf(AppRolesFixture(null)), NameMap: 'ApplicationRole' } }],
    };
}

/** A referrer of Application Roles in another schema. */
export function AppNotesFixture(): EntityFixture {
    return {
        ID: APP_NOTES_ID, Name: 'App Notes', SchemaName: 'app', BaseTable: 'AppNote',
        Fields: [{ Name: 'ID' }, { Name: 'ApplicationRoleID', FK: { Target: TargetOf(AppRolesFixture(null)), NameMap: 'ApplicationRole' } }],
    };
}

/** The metadata stub CodeGen reads through `new Metadata()`. */
export interface RecordNameMetadataStub {
    readonly Entities: EntityInfo[];
    EntityByName(name: string): EntityInfo | undefined;
    EntityByID(id: string): EntityInfo | undefined;
    Refresh(): Promise<boolean>;
}

/** Installs `entities` as the process-global metadata and returns a function restoring the previous provider. */
export function InstallMetadata(entities: EntityInfo[]): () => void {
    const previous = Metadata.Provider; // global-provider-ok: the test swaps the process-global provider and restores it
    const stub: RecordNameMetadataStub = {
        Entities: entities,
        EntityByName: (name) => entities.find((e) => e.Name.trim().toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        Refresh: async () => true,
    };
    Metadata.Provider = stub as unknown as IMetadataProvider; // global-provider-ok: CodeGen reads `new Metadata()`
    return () => {
        Metadata.Provider = previous; // global-provider-ok: restores the process-global provider the test replaced
    };
}
