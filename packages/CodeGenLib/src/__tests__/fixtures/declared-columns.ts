/**
 * Real `EntityInfo` metadata for the declared-column tests, installed as the global provider the
 * way CodeGen reads it.
 */
import { EntityInfo, Metadata, type IDeclaredColumnRecord, type IMetadataProvider } from '@memberjunction/core';
import type { FieldRow } from '../../Database/declared-columns/field-settings';

export type FieldSpec = { Name: string } & Record<string, unknown>;

export interface EntitySpec {
    Name: string;
    Table?: string;
    Schema?: string;
    Fields: FieldSpec[];
    Info?: Record<string, unknown>;
    Extra?: Record<string, unknown>;
    Permissions?: Record<string, unknown>[];
}

export function idOf(entityName: string): string {
    const hex = Buffer.from(entityName.toLowerCase()).toString('hex').padEnd(12, '0').slice(-12);
    return `a0000000-0000-0000-0000-${hex}`;
}

/** An `ID` primary key is added unless the spec has one. */
export function entity(spec: EntitySpec, provider?: IMetadataProvider): EntityInfo {
    const id = idOf(spec.Name);
    const table = spec.Table ?? spec.Name;
    const fields: FieldSpec[] = spec.Fields.some(f => f.IsPrimaryKey)
        ? spec.Fields
        : [{ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }, ...spec.Fields];
    return new EntityInfo({
        ID: id, Name: spec.Name, SchemaName: spec.Schema ?? 'app', BaseTable: table, BaseTableCodeName: table,
        ClassName: `app${table}`, BaseView: `vw${table}`, BaseViewGenerated: true, VirtualEntity: false, IncludeInAPI: true,
        Configuration: spec.Info ? JSON.stringify({ AdditionalSchemaInfo: spec.Info }) : null,
        EntityPermissions: spec.Permissions ?? [],
        EntityFields: fields.map((f, i) => ({
            ID: `${id}-f${i}`, EntityID: id, Sequence: i + 1, Type: 'nvarchar', Length: 100, AllowsNull: true,
            AutoIncrement: false, IsVirtual: false, IsComputed: false, IsPrimaryKey: false, IsNameField: false,
            AutoUpdateIsNameField: true, RelatedEntityID: null, ...f,
        })),
        ...spec.Extra,
    }, provider);
}

/** A foreign key to `target` whose name is joined into the view. */
export function foreignKey(name: string, target: string, extra: Record<string, unknown> = {}): FieldSpec {
    const table = String(extra.RelatedTable ?? target);
    return {
        Name: name, Type: 'uniqueidentifier', RelatedEntityID: idOf(target), RelatedEntity: target,
        RelatedEntityFieldName: 'ID', RelatedEntitySchemaName: 'app', RelatedEntityBaseTable: table,
        RelatedEntityBaseView: `vw${table}`, RelatedEntityClassName: `app${table}`,
        IncludeRelatedEntityNameFieldInBaseView: true, ...extra,
    };
}

export function record(sources: Array<[string, string]>, extra: Partial<IDeclaredColumnRecord> = {}): string {
    const DeclaredColumn: IDeclaredColumnRecord = { Sources: sources.map(([Entity, Field]) => ({ Entity, Field })), ...extra };
    return JSON.stringify({ DeclaredColumn });
}

export interface World {
    Entities: EntityInfo[];
    Entity(name: string): EntityInfo;
}

let savedProvider: IMetadataProvider | undefined;

/** Builds the entities and makes them `new Metadata()`'s. Call {@link restoreMetadata} afterwards. */
export function useMetadata(specs: EntitySpec[]): World {
    const entities: EntityInfo[] = [];
    const provider = {
        get Entities() { return entities; },
        EntityByID: (id: string) => entities.find(e => e.ID === id),
        EntityByName: (name: string) => entities.find(e => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RowLevelSecurityFilters: [],
        Refresh: async () => true,
    } as unknown as IMetadataProvider;
    entities.push(...specs.map(s => entity(s, provider)));
    savedProvider ??= Metadata.Provider;
    Metadata.Provider = provider;
    return {
        Entities: entities,
        Entity: name => {
            const found = provider.EntityByName(name);
            if (!found) throw new Error(`fixture entity ${name} missing`);
            return found;
        },
    };
}

export function restoreMetadata(): void {
    if (savedProvider !== undefined) Metadata.Provider = savedProvider;
}

/** An `EntityField` row as `SELECT *` returns it. */
export function fieldRow(name: string, extra: FieldRow = {}): FieldRow {
    return {
        ID: `row-${name}`, Name: name, EntityID: 'e', Type: 'nvarchar', Length: 100, AllowsNull: true, IsVirtual: true,
        IsNameField: false, AutoUpdateIsNameField: true, Description: null, AutoUpdateDescription: true,
        DisplayName: name, AutoUpdateDisplayName: true, Configuration: null, ...extra,
    };
}

/** What a SQL Server field update does to the record of its field. */
export interface RecordWrite {
    Field: string;
    Kind: 'combine stored' | 'combine next' | 'replace' | 'clear' | 'none';
    /** The record the statement carries. */
    Record?: IDeclaredColumnRecord;
}

/** Reads a T-SQL field update. What the statement does on a real database is tested in declared-columns-replay.integration.test.ts. */
export function recordWrite(sql: string): RecordWrite {
    const Field = /\[Name\] = N?'((?:[^']|'')*)'$/.exec(sql)?.[1] ?? '';
    if (sql.includes("JSON_MODIFY(k.Doc, '$.DeclaredColumn', NULL)")) return { Field, Kind: 'clear' };
    const text = /'\$\.DeclaredColumn', JSON_QUERY\(N?'((?:[^']|'')*)'\)/.exec(sql)?.[1];
    if (text === undefined) return { Field, Kind: 'none' };
    const Record: IDeclaredColumnRecord = JSON.parse(text.replace(/''/g, "'"));
    if (!sql.includes('r.Sources')) return { Field, Kind: 'replace', Record };
    return { Field, Kind: sql.includes('JSON_MODIFY(r.Record,') ? 'combine stored' : 'combine next', Record };
}

/** How the stand-in databases store the expression of a computed column. */
export const storedForm = (sql: string): string => `(${sql})`;
