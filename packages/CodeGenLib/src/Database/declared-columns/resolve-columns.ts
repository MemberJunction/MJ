/**
 * Which columns CodeGen applies to an entity, from what is declared now and from its own record of
 * what it applied before (design §6 and §7).
 */
import type { IDeclaredColumn, IDeclaredColumnRecord } from '@memberjunction/core';
import { DeclarationError, ParseDeclaredColumn } from './column-declaration';

export type DeclarationPlace = NonNullable<IDeclaredColumnRecord['DeclaredIn']>;

/** A column to apply, and where its declaration came from. */
export interface ResolvedColumn {
    Column: IDeclaredColumn;
    DeclaredIn: DeclarationPlace;
}

export interface ColumnDeclarationInputs {
    EntityName: string;
    /** `Configuration.AdditionalSchemaInfo.NewColumns`; undefined when the entity has no such list. */
    Metadata: unknown[] | undefined;
    /** The file's `NewColumns` for the table. */
    File: unknown[] | undefined;
    /** The records on the entity's fields, keyed by field name. */
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
    /** The `retractRemovedSoftKeys` setting. */
    RetractRemovedFileColumns: boolean;
}

export interface ResolvedColumns {
    Columns: ResolvedColumn[];
    /** Applied columns that are no longer declared and are to be removed. */
    Removed: string[];
    Warnings: string[];
    Errors: DeclarationError[];
}

function parse(entries: unknown[], place: DeclarationPlace, inputs: ColumnDeclarationInputs, result: ResolvedColumns): void {
    const seen = new Set<string>();
    for (const raw of entries) {
        try {
            const column = ParseDeclaredColumn(raw, inputs.EntityName);
            const key = column.Name.toLowerCase();
            if (seen.has(key)) throw new DeclarationError(inputs.EntityName, column.Name, 'it is declared twice.');
            seen.add(key);
            const existing = result.Columns.find(c => c.Column.Name.toLowerCase() === key);
            if (!existing) {
                result.Columns.push({ Column: column, DeclaredIn: place });
            }
            else {
                result.Warnings.push(`Column "${column.Name}" on ${inputs.EntityName} is declared in both Configuration and additionalSchemaInfo.json; Configuration is used.`);
            }
        }
        catch (e) {
            if (!(e instanceof DeclarationError)) throw e;
            result.Errors.push(e);
        }
    }
}

/** An applied column whose declaration is not in this run's lists. */
function resolveRecorded(
    name: string,
    record: IDeclaredColumnRecord & { Declaration: NonNullable<IDeclaredColumnRecord['Declaration']> },
    inputs: ColumnDeclarationInputs,
    result: ResolvedColumns
): void {
    const place: DeclarationPlace = record.DeclaredIn ?? 'Metadata';
    const keep = (): void => parse([record.Declaration], place, inputs, result);
    if (place === 'Metadata') {
        // A list that is present is authoritative. A missing one means "not pushed yet".
        if (inputs.Metadata !== undefined) {
            result.Removed.push(name);
            return;
        }
        result.Warnings.push(`Column "${name}" on ${inputs.EntityName}: NewColumns is missing from Configuration (metadata not pushed yet), so the column is built from CodeGen's record.`);
        keep();
        return;
    }
    if (inputs.RetractRemovedFileColumns) {
        result.Removed.push(name);
        return;
    }
    result.Warnings.push(`Column "${name}" on ${inputs.EntityName} is no longer in additionalSchemaInfo.json. It is kept; set retractRemovedSoftKeys to remove it.`);
    keep();
}

/** Applies design §6's table and §7's ownership rule to one entity. */
export function ResolveDeclaredColumns(inputs: ColumnDeclarationInputs): ResolvedColumns {
    const result: ResolvedColumns = { Columns: [], Removed: [], Warnings: [], Errors: [] };
    parse(inputs.Metadata ?? [], 'Metadata', inputs, result);
    parse(inputs.File ?? [], 'File', inputs, result);
    const declared = new Set(result.Columns.map(c => c.Column.Name.toLowerCase()));
    for (const [name, record] of inputs.Records) {
        // A record with no declaration is a foreign-key name that copies a column; nothing to apply.
        if (!record.Declaration || declared.has(name.toLowerCase())) continue;
        resolveRecorded(name, { ...record, Declaration: record.Declaration }, inputs, result);
    }
    return result;
}
