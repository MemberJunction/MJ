/**
 * Reading declared columns: shape checks on untrusted JSON, and which expression runs on which
 * database.
 */
import type { IColumnExpression, IColumnSource, IDeclaredColumn, IDeclaredColumnField } from '@memberjunction/core';

export type ColumnPlatform = IColumnExpression['Platform'];

const PLATFORMS: ReadonlySet<string> = new Set<ColumnPlatform>(['sqlserver', 'postgresql']);

/** A declaration CodeGen cannot apply. Every one found in a run is reported together. */
export class DeclarationError extends Error {
    constructor(public readonly EntityName: string, public readonly ColumnName: string, public readonly Reason: string) {
        super(`Declared column "${ColumnName}" on ${EntityName}: ${Reason}`);
    }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const isExpression = (value: unknown): value is IColumnExpression =>
    isObject(value) && typeof value.Platform === 'string' && PLATFORMS.has(value.Platform) && isText(value.SQL);

const isSource = (value: unknown): value is IColumnSource =>
    isObject(value) && isText(value.Entity) && isText(value.Field);

/** A column name both databases accept unchanged in a view and MJ accepts as a field name. */
const COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function expressionsOf(raw: unknown, fail: (reason: string) => never): IColumnExpression[] {
    if (!Array.isArray(raw) || raw.length === 0) return fail('"Expressions" is empty. Add at least one { "Platform", "SQL" } entry.');
    if (!raw.every(isExpression)) return fail('every entry of "Expressions" needs a "Platform" of sqlserver or postgresql, and "SQL".');
    const platforms = raw.map(e => e.Platform);
    const duplicate = platforms.find((platform, i) => platforms.indexOf(platform) !== i);
    return duplicate ? fail(`"Expressions" has two entries for platform "${duplicate}".`) : raw;
}

/** Checks one `NewColumns` entry. Throws {@link DeclarationError} when it cannot be read. */
export function ParseDeclaredColumn(raw: unknown, entityName: string): IDeclaredColumn {
    const name = isObject(raw) && typeof raw.Name === 'string' ? raw.Name : '(unnamed)';
    const fail = (reason: string): never => {
        throw new DeclarationError(entityName, name, reason);
    };
    if (!isObject(raw) || !COLUMN_NAME.test(name)) return fail('"Name" must be letters, digits and underscores, not starting with a digit.');
    if (name.startsWith('__mj')) return fail('names starting with "__mj" are reserved.');
    expressionsOf(raw.Expressions, fail);
    if (raw.Computed !== undefined && typeof raw.Computed !== 'boolean') return fail('"Computed" must be true or false.');
    if (raw.Sources !== undefined && !(Array.isArray(raw.Sources) && raw.Sources.every(isSource))) {
        return fail('"Sources" must be a list of { "Entity", "Field" }.');
    }
    if (raw.Field !== undefined && !isObject(raw.Field)) return fail('"Field" must be an object.');
    return {
        Name: name,
        Expressions: raw.Expressions as IColumnExpression[],
        ...(raw.Computed === undefined ? {} : { Computed: raw.Computed }),
        ...(raw.Sources === undefined ? {} : { Sources: raw.Sources as IColumnSource[] }),
        ...(raw.Field === undefined ? {} : { Field: raw.Field as IDeclaredColumnField }),
    };
}

/**
 * The expression that runs on `platform`: its own entry, or the first entry, which the caller then
 * has to write out for this database.
 */
export function ExpressionFor(column: IDeclaredColumn, platform: ColumnPlatform): IColumnExpression {
    return column.Expressions.find(e => e.Platform === platform) ?? column.Expressions[0];
}
