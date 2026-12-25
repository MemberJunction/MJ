/**
 * Turning one declared expression into the SQL the view (or the table) holds, and into the list of
 * fields it reads (design §4).
 */
import type { IColumnSource, IDeclaredColumn } from '@memberjunction/core';
import {
    AnalyzeDeclaredExpression,
    FindUnmarkedColumnNames,
    ListColumnMarkers,
    ReplaceColumnMarkers,
    type DeclaredColumnKind,
    type DeclaredParsedAnalysis,
    type DeclaredTableName,
} from '@memberjunction/sql-parser';
import { DeclarationError, ExpressionFor, type ColumnPlatform } from './column-declaration';

/** One column a base view has, as a declared expression may use it. */
export interface ViewColumn {
    Name: string;
    /** The SQL behind the name: `e.[FirstName]`, `MJRole_RoleID.[Name]`. */
    SQL: string;
    Kind: DeclaredColumnKind;
    /** Every field reading this column reads. */
    Sources: IColumnSource[];
}

/** An entity a subquery or a `Sources` entry can name. */
export interface SourceEntity {
    Name: string;
    /** Null when the entity has no primary key. */
    PrimaryKey: string | null;
    Columns: ReadonlyMap<string, { Name: string; Kind: DeclaredColumnKind }>;
}

export interface ColumnSQLContext {
    EntityName: string;
    Platform: ColumnPlatform;
    /** The view's columns, keyed by lower-case name. */
    ViewColumns: ReadonlyMap<string, ViewColumn>;
    /** Names of every column declared on this entity, lower case. */
    OwnDeclared: ReadonlySet<string>;
    /** The entity whose base table or base view a subquery reads, or null. */
    EntityForTable(table: DeclaredTableName): SourceEntity | null;
    EntityByName(name: string): SourceEntity | null;
}

export interface ComposedColumn {
    SQL: string;
    Sources: IColumnSource[];
    /** True when the expression reads only the entity's own table columns. */
    OwnTableOnly: boolean;
}

const lower = (name: string): string => name.toLowerCase();

export function UniqueSources(sources: IColumnSource[]): IColumnSource[] {
    const byKey = new Map(sources.map(s => [`${lower(s.Entity)}\u0000${lower(s.Field)}`, { Entity: s.Entity, Field: s.Field }]));
    return [...byKey.keys()].sort().map(key => byKey.get(key)!);
}

/** The author's `Sources`, checked against the entities and fields that exist. */
function listedSources(column: IDeclaredColumn, context: ColumnSQLContext, fail: (reason: string) => never): IColumnSource[] {
    return (column.Sources ?? []).map(source => {
        const isOwn = lower(source.Entity) === lower(context.EntityName);
        if (isOwn) {
            if (context.OwnDeclared.has(lower(source.Field))) return fail(`"Sources" names "${source.Field}", a column declared on the same entity.`);
            const field = context.ViewColumns.get(lower(source.Field));
            return field ? { Entity: context.EntityName, Field: field.Name } : fail(`it reads "${source.Entity}.${source.Field}", which does not exist.`);
        }
        const entity = context.EntityByName(source.Entity);
        const field = entity?.Columns.get(lower(source.Field));
        return entity && field ? { Entity: entity.Name, Field: field.Name } : fail(`it reads "${source.Entity}.${source.Field}", which does not exist.`);
    });
}

/** The fields behind the subqueries' tables. A table that is no entity must be covered by `Sources`. */
function subquerySources(analysis: DeclaredParsedAnalysis, column: IDeclaredColumn, context: ColumnSQLContext, fail: (reason: string) => never): IColumnSource[] {
    const sources: IColumnSource[] = [];
    for (const table of analysis.Tables) {
        const entity = context.EntityForTable(table);
        const written = table.Schema ? `${table.Schema}.${table.Table}` : table.Table;
        if (!entity) {
            if (column.Sources === undefined) return fail(`it reads "${written}", which is not an entity's table or view. List what it reads in "Sources", even as [].`);
            continue;
        }
        if (entity.PrimaryKey === null) return fail(`it reads "${written}", but the entity "${entity.Name}" has no primary key. Declare one for it in "PrimaryKey" of additionalSchemaInfo, or read another entity.`);
        const read = analysis.TableColumns.filter(c => lower(c.Table) === lower(table.Table) && lower(c.Schema ?? '') === lower(table.Schema ?? ''));
        for (const { Column } of read) {
            const field = entity.Columns.get(lower(Column));
            if (!field) return fail(`it reads "${written}.${Column}", which does not exist.`);
            sources.push({ Entity: entity.Name, Field: field.Name });
        }
        // Counting or testing rows reads the entity even when it names no column.
        if (read.length === 0) sources.push({ Entity: entity.Name, Field: entity.PrimaryKey });
    }
    return sources;
}

function composeParsed(
    analysis: DeclaredParsedAnalysis,
    column: IDeclaredColumn,
    context: ColumnSQLContext,
    fail: (reason: string) => never
): ComposedColumn {
    if (analysis.Status === 'custom' && column.Sources === undefined) {
        return fail(`it calls ${analysis.CustomFunctions.join(', ')}, which CodeGen does not know. List what the function reads in "Sources", even as [].`);
    }
    const sibling = analysis.OuterColumns.find(name => context.OwnDeclared.has(lower(name)));
    if (sibling) return fail(`it uses "${sibling}", another column declared on the same entity. SQL does not allow that; repeat its expression.`);
    const viewColumns = analysis.OuterColumns.map(name => context.ViewColumns.get(lower(name))!);
    const viewAliases = new Set(viewColumns.map(c => lower(c.SQL.split('.')[0].replace(/["[\]]/g, ''))));
    const captured = analysis.Aliases.find(alias => viewAliases.has(lower(alias)));
    if (captured) return fail(`a subquery uses the alias "${captured}", which the view already uses. Choose another alias.`);
    const rendered = analysis.Expression.Render({
        Platform: context.Platform,
        OuterColumnSQL: name => context.ViewColumns.get(lower(name))!.SQL,
        ColumnKind: reference => {
            if (!reference.Table) return context.ViewColumns.get(lower(reference.Column))?.Kind ?? null;
            return context.EntityForTable(reference.Table)?.Columns.get(lower(reference.Column))?.Kind ?? null;
        },
    });
    if (rendered.IsValid === false) return fail(`${rendered.Reason}. Add a "${context.Platform}" entry to "Expressions".`);
    const sources = [
        ...viewColumns.flatMap(c => c.Sources),
        ...subquerySources(analysis, column, context, fail),
        ...listedSources(column, context, fail),
    ];
    const ownTableOnly = analysis.Tables.length === 0 &&
        sources.every(s => lower(s.Entity) === lower(context.EntityName));
    return { SQL: rendered.SQL, Sources: UniqueSources(sources), OwnTableOnly: ownTableOnly };
}

/** Text the parser cannot read: `{{Column}}` markers, plus `Sources` for anything else. */
function composeMarked(sql: string, column: IDeclaredColumn, context: ColumnSQLContext, fail: (reason: string) => never): ComposedColumn {
    if (column.Sources === undefined) return fail('the parser cannot read it. Mark each column as {{Name}} and list anything else it reads in "Sources", even as [].');
    const listed = listedSources(column, context, fail);
    const covered = new Set([
        ...ListColumnMarkers(sql).map(lower),
        ...listed.filter(s => lower(s.Entity) === lower(context.EntityName)).map(s => lower(s.Field)),
    ]);
    const unmarked = FindUnmarkedColumnNames(sql, [...context.ViewColumns.values()].map(c => c.Name))
        .filter(name => !covered.has(lower(name)));
    if (unmarked.length > 0) {
        return fail(`it contains ${unmarked.join(', ')} without a {{…}} marker. Mark each, or list it in "Sources" if it is only text.`);
    }
    const replaced = ReplaceColumnMarkers(sql, name => context.ViewColumns.get(lower(name))?.SQL ?? null);
    if (replaced.IsValid === false) return fail(`${replaced.Reason}.`);
    const marked = ListColumnMarkers(sql).map(name => context.ViewColumns.get(lower(name))!);
    const sources = [...marked.flatMap(c => c.Sources), ...listed];
    const ownTableOnly = sources.every(s => lower(s.Entity) === lower(context.EntityName));
    return { SQL: replaced.SQL, Sources: UniqueSources(sources), OwnTableOnly: ownTableOnly };
}

/** Composes a declared column for `context.Platform`. Throws {@link DeclarationError} when it cannot. */
export function ComposeColumnSQL(column: IDeclaredColumn, context: ColumnSQLContext): ComposedColumn {
    const fail = (reason: string): never => {
        throw new DeclarationError(context.EntityName, column.Name, reason);
    };
    const expression = ExpressionFor(column, context.Platform);
    const analysis = AnalyzeDeclaredExpression(expression.SQL, {
        Platform: expression.Platform,
        OuterColumns: [...context.ViewColumns.values()].map(c => c.Name).concat(
            [...context.OwnDeclared].filter(name => !context.ViewColumns.has(name))),
        TableColumns: table => {
            const entity = context.EntityForTable(table);
            return entity ? [...entity.Columns.values()].map(c => c.Name) : null;
        },
    });
    if (analysis.Status === 'refused') return fail(`${analysis.Reason}.`);
    if (analysis.Status === 'unreadable') {
        if (expression.Platform !== context.Platform) return fail(`${analysis.Reason}. Add a "${context.Platform}" entry to "Expressions".`);
        return composeMarked(expression.SQL, column, context, fail);
    }
    return composeParsed(analysis as DeclaredParsedAnalysis, column, context, fail);
}
