/**
 * The declared columns of one CodeGen SQL pass: what applies to each entity, the SQL and sources
 * composed for them, the foreign-key names that copy them, and the order their views need.
 */
import type { EntityFieldInfo, EntityInfo, IColumnSource, IDeclaredColumn, IDeclaredColumnRecord, IFieldSettings } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import type { DeclaredTableName } from '@memberjunction/sql-parser';
import { DeclarationError, type ColumnPlatform } from './column-declaration';
import { ComposeColumnSQL, type ComposedColumn, type ViewColumn } from './column-sql';
import { ResolveDeclaredColumns, type ResolvedColumn } from './resolve-columns';
import { EntitiesNotInExcludedSchemas } from '../schema-filters';
import { NamePinnedByHand } from './name-field';
import { FileColumnDeclarations, IsFieldSettingsEntry, type SchemaInfoConfig } from './schema-declarations';
import { EntityForTable, NamesView, SourceEntityOf } from './view-columns';
import type { ViewDependency } from './view-order';

export interface DeclaredColumnRunInputs {
    /** Every entity, so sources on entities outside this run resolve. */
    Entities: readonly EntityInfo[];
    /** Nothing is declared or checked for entities in these schemas. Only what is applied to them counts. */
    ExcludeSchemas: readonly string[];
    File: SchemaInfoConfig | null;
    Platform: ColumnPlatform;
    RetractRemovedFileColumns: boolean;
    /** Only what CodeGen's records say is applied: nothing newly declared, changed or removed. */
    AppliedOnly?: boolean;
}

/** Everything declared for one entity. */
export interface EntityColumns {
    Entity: EntityInfo;
    Columns: ResolvedColumn[];
    /** Applied columns to take away. */
    Removed: string[];
    Fields: IFieldSettings[];
}

/** A view column that selects a column of a joined entity. */
export interface NameCopy {
    EntityName: string;
    Alias: string;
    RelatedEntityName: string;
    SourceField: string;
    /** True when the join reads the related entity's view rather than its table. */
    JoinsView: boolean;
}

export interface NameFieldChoice {
    NameField: string;
    IsVirtual: boolean;
    IsComputed: boolean;
}

const lower = (name: string): string => name.toLowerCase();

const recordOf = (field: EntityFieldInfo): IDeclaredColumnRecord | undefined => field.ConfigurationObject?.DeclaredColumn;

/** CodeGen's records on the entity's fields, keyed by field name. */
export function RecordsOf(entity: EntityInfo): Map<string, IDeclaredColumnRecord> {
    return new Map(entity.Fields.flatMap(field => {
        const record = recordOf(field);
        return record ? [[field.Name, record] as const] : [];
    }));
}

export class DeclaredColumnRun {
    public readonly Errors: DeclarationError[] = [];
    public readonly Warnings: string[] = [];
    private readonly byEntity = new Map<string, EntityColumns>();
    private readonly composed = new Map<string, Map<string, ComposedColumn>>();
    private readonly copies = new Map<string, NameCopy>();
    /** Lower-case names of the entities whose declarations apply. */
    private readonly inScope: ReadonlySet<string>;

    constructor(private readonly inputs: DeclaredColumnRunInputs) {
        const managed = EntitiesNotInExcludedSchemas(inputs.Entities, inputs.ExcludeSchemas);
        this.inScope = new Set(managed.map(e => lower(e.Name)));
        for (const entity of managed) this.resolveEntity(entity);
    }

    public get Platform(): ColumnPlatform {
        return this.inputs.Platform;
    }

    public AddError(entityName: string, columnName: string, reason: string): void {
        const error = new DeclarationError(entityName, columnName, reason);
        if (!this.Errors.some(known => known.message === error.message)) this.Errors.push(error);
    }

    /** Entities with a column, a removal or a field setting. */
    public get Declaring(): EntityColumns[] {
        return [...this.byEntity.values()];
    }

    /** True when nothing is declared or recorded anywhere, so CodeGen has nothing extra to do. */
    public get IsEmpty(): boolean {
        return this.byEntity.size === 0 && this.Errors.length === 0 && !this.inputs.Entities.some(e => e.Fields.some(f => recordOf(f)));
    }

    public For(entityName: string): EntityColumns | undefined {
        return this.byEntity.get(lower(entityName));
    }

    /** Names of the entity's declared columns that live in the view (not computed). */
    public ViewColumnNames(entityName: string): Set<string> {
        return new Set((this.For(entityName)?.Columns ?? []).filter(c => !c.Column.Computed).map(c => lower(c.Column.Name)));
    }

    /** Has a `Computed` column calculated in the view, or back in the table. Its record says the same. */
    public SetComputed(entityName: string, columnName: string, computed: boolean): void {
        const columns = this.For(entityName)?.Columns ?? [];
        const index = columns.findIndex(c => lower(c.Column.Name) === lower(columnName));
        if (index < 0) return;
        const { Computed, ...inView } = columns[index].Column;
        columns[index] = { ...columns[index], Column: computed ? { ...inView, Computed: true } : inView };
    }

    private resolveEntity(entity: EntityInfo): void {
        const info = this.inputs.AppliedOnly ? undefined : entity.ConfigurationObject?.AdditionalSchemaInfo;
        const file = FileColumnDeclarations(this.inputs.File, entity.SchemaName, entity.BaseTable);
        const metadataColumns = this.newColumnsOf(entity.Name, info?.NewColumns);
        const metadataFields = this.fieldSettingsOf(entity.Name, info?.Fields);
        const resolved = ResolveDeclaredColumns({
            EntityName: entity.Name,
            Metadata: metadataColumns,
            File: file.NewColumns,
            Records: RecordsOf(entity),
            // A file that could not be read is not an empty one, so nothing is removed because of it.
            RetractRemovedFileColumns: this.inputs.RetractRemovedFileColumns && this.inputs.File !== null,
        });
        const fileOnly = file.Fields.filter(f => !metadataFields.some(m => lower(m.Name) === lower(f.Name)));
        const fields = [...fileOnly, ...metadataFields];
        this.Errors.push(...resolved.Errors);
        this.Warnings.push(...resolved.Warnings);
        if (resolved.Columns.length === 0 && resolved.Removed.length === 0 && fields.length === 0) return;
        const declared = { Entity: entity, Columns: resolved.Columns, Removed: resolved.Removed, Fields: fields };
        this.byEntity.set(lower(entity.Name), declared);
        this.checkEntity(declared);
    }

    /** `NewColumns` as stored JSON: absent or null is "not pushed", anything but a list is an error. */
    private newColumnsOf(entityName: string, raw: unknown): unknown[] | undefined {
        if (raw === undefined || raw === null) return undefined;
        if (Array.isArray(raw)) return raw;
        this.Errors.push(new DeclarationError(entityName, 'NewColumns', '"NewColumns" must be a list.'));
        return undefined;
    }

    private fieldSettingsOf(entityName: string, raw: unknown): IFieldSettings[] {
        if (raw === undefined || raw === null) return [];
        const settings = Array.isArray(raw) ? raw.filter(IsFieldSettingsEntry) : [];
        if (!Array.isArray(raw) || settings.length !== raw.length) {
            this.Errors.push(new DeclarationError(entityName, 'Fields', '"Fields" must be a list of { "Name", "Field" }.'));
        }
        return settings;
    }

    /** The errors that need no SQL: views CodeGen does not own, unknown fields and second declared names. */
    private checkEntity(declared: EntityColumns): void {
        const { Entity: entity, Columns: columns, Fields: fields } = declared;
        if (columns.length === 0 && fields.length === 0) return;
        const first = columns[0]?.Column.Name ?? fields[0].Name;
        const fail = (column: string, reason: string) => this.Errors.push(new DeclarationError(entity.Name, column, reason));
        const hasNoTable = entity.VirtualEntity || !!entity.ExternalDataSourceID;
        const customView = !entity.BaseViewGenerated && !entity.HasLayeredBaseView;
        if (columns.length > 0 && (hasNoTable || (customView && columns.some(c => !c.Column.Computed)))) {
            fail(first, `CodeGen does not write the view ${entity.BaseView}. Add the column to that view.`);
        }
        for (const setting of fields) {
            const known = entity.Fields.some(f => lower(f.Name) === lower(setting.Name)) ||
                columns.some(c => lower(c.Column.Name) === lower(setting.Name));
            // A foreign-key name column can be set in the run that first creates it.
            if (!known && !entity.Fields.some(f => lower(f.Name) === `${lower(setting.Name)}id`)) {
                fail(setting.Name, '"Fields" names a field the entity does not have.');
            }
        }
        this.checkNameFields(declared);
    }

    /** The names of the fields declared to be the entity's name, a column before a setting. */
    private declaredNameFields(declared: EntityColumns): string[] {
        const names = [
            ...declared.Columns.filter(c => c.Column.Field?.IsNameField).map(c => c.Column.Name),
            ...declared.Fields.filter(f => f.Field.IsNameField).map(f => f.Name),
        ];
        return [...new Map(names.map(name => [lower(name), name])).values()];
    }

    private checkNameFields(declared: EntityColumns): void {
        const { Entity: entity } = declared;
        const names = this.declaredNameFields(declared);
        if (names.length > 1) {
            this.Errors.push(new DeclarationError(entity.Name, names[0], `the entity would have two pinned name fields: ${names.join(', ')}.`));
        }
        const byHand = this.namePinnedByHand(entity);
        if (names.length === 1 && byHand !== undefined) {
            this.Warnings.push(`"${byHand}" was made the name field of ${entity.Name} by hand, so "${names[0]}" is not used as its name. ` +
                `To use it, turn off IsNameField on "${byHand}", or declare that under "Fields".`);
        }
    }

    /**
     * Lower-case names of the entity's fields whose name mark the declarations decide: the declared
     * columns, those being removed, and the fields whose settings say whether they are the name.
     */
    public NamesDecided(entityName: string): ReadonlySet<string> {
        const declared = this.For(entityName);
        return new Set([
            ...(declared?.Columns ?? []).map(c => c.Column.Name),
            ...(declared?.Removed ?? []),
            ...(declared?.Fields ?? []).filter(f => typeof f.Field.IsNameField === 'boolean').map(f => f.Name),
        ].map(lower));
    }

    private namePinnedByHand(entity: EntityInfo): string | undefined {
        return NamePinnedByHand(entity.Fields, this.NamesDecided(entity.Name));
    }

    /**
     * The name field CodeGen should use for `entity` when declarations change it, or null to use
     * the entity's metadata. A declared name yields to one pinned by hand.
     */
    public NameFieldOverride(entity: EntityInfo): NameFieldChoice | null {
        const declared = this.For(entity.Name);
        if (!declared) return null;
        const [declaredName] = this.declaredNameFields(declared);
        const name = declaredName === undefined ? undefined : this.namePinnedByHand(entity) ?? declaredName;
        const column = declared.Columns.find(c => name !== undefined && lower(c.Column.Name) === lower(name))?.Column;
        if (column) return { NameField: column.Name, IsVirtual: true, IsComputed: column.Computed === true };
        const field = name === undefined ? undefined : entity.Fields.find(f => lower(f.Name) === lower(name));
        if (field) return { NameField: field.Name, IsVirtual: field.IsVirtual, IsComputed: field.IsComputed === true };
        const current = entity.NameField?.Name;
        const removed = current !== undefined && declared.Removed.some(r => lower(r) === lower(current));
        return removed ? { NameField: '', IsVirtual: false, IsComputed: false } : null;
    }

    /** False when CodeGen writes no view for the entity, so it cannot tell what a column copies. */
    public WritesView(entityName: string): boolean {
        const entity = this.inputs.Entities.find(e => lower(e.Name) === lower(entityName));
        return !!entity && !entity.VirtualEntity && !entity.ExternalDataSourceID &&
            (entity.BaseViewGenerated || entity.HasLayeredBaseView);
    }

    private copyKey(entityName: string, alias: string): string {
        return `${lower(entityName)}\u0000${lower(alias)}`;
    }

    public AddJoinedColumn(copy: NameCopy): void {
        this.copies.set(this.copyKey(copy.EntityName, copy.Alias), copy);
    }

    /** True for a column of an entity out of scope that CodeGen's record there calls declared, or a copy of one. */
    private hasAppliedRecord(entityName: string, fieldName: string): boolean {
        if (this.inScope.has(lower(entityName))) return false;
        const entity = this.inputs.Entities.find(e => lower(e.Name) === lower(entityName));
        return !!entity?.Fields.some(f => lower(f.Name) === lower(fieldName) && recordOf(f));
    }

    /** The foreign-key names that copy a declared column, directly or through other copies. */
    public CopiesOfDeclared(): NameCopy[] {
        const all = [...this.copies.values()];
        const found = new Set<NameCopy>();
        const isDeclaredSource = (copy: NameCopy): boolean => {
            if (this.hasAppliedRecord(copy.RelatedEntityName, copy.SourceField)) return true;
            if (this.For(copy.RelatedEntityName)?.Columns.some(c => lower(c.Column.Name) === lower(copy.SourceField))) return true;
            const upstream = this.copies.get(this.copyKey(copy.RelatedEntityName, copy.SourceField));
            return !!upstream && found.has(upstream);
        };
        let grew = true;
        while (grew) {
            grew = false;
            for (const copy of all.filter(c => !found.has(c) && isDeclaredSource(c))) {
                found.add(copy);
                grew = true;
            }
        }
        return [...found];
    }

    /**
     * Composes one declared column against the view's columns. A failure is kept in {@link Errors}
     * and null is returned, so every problem in the run is reported together.
     */
    public Compose(entity: EntityInfo, column: ResolvedColumn, viewColumns: ReadonlyMap<string, ViewColumn>): ComposedColumn | null {
        try {
            const composed = this.composeSQL(entity, column.Column, viewColumns);
            const forEntity = this.composed.get(lower(entity.Name)) ?? new Map<string, ComposedColumn>();
            forEntity.set(lower(column.Column.Name), composed);
            this.composed.set(lower(entity.Name), forEntity);
            return composed;
        }
        catch (e) {
            if (!(e instanceof DeclarationError)) throw e;
            if (!this.Errors.some(known => known.message === e.message)) this.Errors.push(e);
            return null;
        }
    }

    /** What {@link Compose} would give, without keeping the result or the failure. Null when it fails. */
    public Preview(entity: EntityInfo, column: IDeclaredColumn, viewColumns: ReadonlyMap<string, ViewColumn>): ComposedColumn | null {
        try {
            return this.composeSQL(entity, column, viewColumns);
        }
        catch (e) {
            if (!(e instanceof DeclarationError)) throw e;
            return null;
        }
    }

    private composeSQL(entity: EntityInfo, column: IDeclaredColumn, viewColumns: ReadonlyMap<string, ViewColumn>): ComposedColumn {
        return ComposeColumnSQL(column, {
            EntityName: entity.Name,
            Platform: this.inputs.Platform,
            ViewColumns: viewColumns,
            OwnDeclared: this.ViewColumnNames(entity.Name),
            EntityForTable: table => this.sourceEntityForTable(table),
            EntityByName: name => this.sourceEntityByName(name),
        });
    }

    private sourceEntityForTable(table: DeclaredTableName) {
        const entity = EntityForTable(this.inputs.Entities, table);
        if (!entity) return null;
        if (NamesView(entity, table)) return SourceEntityOf(entity, this.declaredNames(entity.Name));
        const computed = (this.For(entity.Name)?.Columns ?? []).filter(c => c.Column.Computed).map(c => c.Column.Name);
        return SourceEntityOf(entity, computed, 'table');
    }

    private sourceEntityByName(name: string) {
        const entity = this.inputs.Entities.find(e => lower(e.Name) === lower(name));
        return entity ? SourceEntityOf(entity, this.declaredNames(entity.Name)) : null;
    }

    private declaredNames(entityName: string): string[] {
        return (this.For(entityName)?.Columns ?? []).map(c => c.Column.Name);
    }

    /** The record each declared column and each copy of one should carry, keyed by entity then field. */
    public Records(): Map<string, Map<string, IDeclaredColumnRecord>> {
        const records = new Map<string, Map<string, IDeclaredColumnRecord>>();
        const set = (entityName: string, field: string, record: IDeclaredColumnRecord) => {
            const forEntity = records.get(lower(entityName)) ?? new Map<string, IDeclaredColumnRecord>();
            forEntity.set(lower(field), record);
            records.set(lower(entityName), forEntity);
        };
        for (const copy of this.CopiesOfDeclared()) {
            set(copy.EntityName, copy.Alias, { Sources: [{ Entity: copy.RelatedEntityName, Field: copy.SourceField }] });
        }
        for (const { Entity, Columns } of this.byEntity.values()) {
            for (const { Column, DeclaredIn } of Columns) {
                const composed = this.composed.get(lower(Entity.Name))?.get(lower(Column.Name));
                if (composed) set(Entity.Name, Column.Name, { Declaration: Column, DeclaredIn, Sources: composed.Sources });
            }
        }
        return records;
    }

    /** The joins and reads that decide which view is written first. */
    public Dependencies(): ViewDependency[] {
        const idOf = new Map(this.inputs.Entities.map(e => [lower(e.Name), NormalizeUUID(e.ID)]));
        const declaredCopies = new Set(this.CopiesOfDeclared());
        const dependency = (from: string, to: string, declared: boolean): ViewDependency[] => {
            const From = idOf.get(lower(from));
            const To = idOf.get(lower(to));
            return From && To ? [{ From, To, Declared: declared }] : [];
        };
        const joins = [...this.copies.values()]
            .filter(copy => copy.JoinsView || declaredCopies.has(copy))
            .flatMap(copy => dependency(copy.EntityName, copy.RelatedEntityName, declaredCopies.has(copy)));
        const isViewColumn = (s: IColumnSource): boolean => this.ViewColumnNames(s.Entity).has(lower(s.Field));
        const reads = [...this.byEntity.values()].flatMap(({ Entity }) =>
            [...(this.composed.get(lower(Entity.Name))?.values() ?? [])]
                .flatMap(c => [...c.ViewsRead, ...c.Sources.filter(isViewColumn).map(s => s.Entity)])
                .flatMap(name => dependency(Entity.Name, name, true)));
        return [...joins, ...reads];
    }
}
