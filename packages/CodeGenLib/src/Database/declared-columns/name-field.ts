/**
 * One name per entity. A field a person pinned as the name (`IsNameField` on, `AutoUpdateIsNameField`
 * off) stays the name, and a declared name yields to it. The database that runs a logged statement can
 * have such a field when the one that wrote the log does not, so the statement decides it again there.
 */
import type { IDeclaredColumnField } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { PlanFieldChanges, type FieldChanges, type FieldRow, type FieldValue } from './field-settings';

const lower = (name: string): string => name.toLowerCase();

const isOn = (value: FieldValue | undefined): boolean => value === true || value === 1;

/** The parts of a field row or of an `EntityFieldInfo` that say whether it is the name. */
export interface NameMarks {
    Name: FieldValue;
    IsNameField: FieldValue;
    AutoUpdateIsNameField: FieldValue;
}

/**
 * The name of the field a person pinned as the entity's name, or undefined. `decided` holds the
 * lower-case names of the fields whose mark the declarations decide: a pin there is CodeGen's own.
 */
export function NamePinnedByHand(fields: readonly NameMarks[], decided: ReadonlySet<string>): string | undefined {
    const pinned = fields.find(f => isOn(f.IsNameField) && !isOn(f.AutoUpdateIsNameField) && !decided.has(lower(String(f.Name))));
    return pinned && String(pinned.Name);
}

/** A value for `IsNameField`: on, unless the entity has a name pinned by hand where the statement runs. */
export class NameClaim {
    constructor(private readonly entityID: string, private readonly decided: ReadonlySet<string>) {}

    /** The value as an SQL expression. */
    public SQL(table: string, dialect: SQLDialect): string {
        const column = (name: string) => `pinned.${dialect.QuoteIdentifier(name)}`;
        const names = [...this.decided].sort().map(name => dialect.StringLiteralPrefix(name) + dialect.QuoteStringLiteral(name));
        return `CASE WHEN EXISTS (SELECT 1 FROM ${table} pinned WHERE ${column('EntityID')} = ${dialect.QuoteStringLiteral(this.entityID)} ` +
            `AND ${column('IsNameField')} = ${dialect.BooleanLiteral(true)} AND ${column('AutoUpdateIsNameField')} = ${dialect.BooleanLiteral(false)} ` +
            `AND LOWER(${column('Name')}) NOT IN (${names.join(', ')})) THEN ${dialect.BooleanLiteral(false)} ELSE ${dialect.BooleanLiteral(true)} END`;
    }
}

export interface NamedFieldChanges extends Omit<FieldChanges, 'Sets'> {
    Sets: Record<string, FieldValue | NameClaim>;
}

/** {@link PlanFieldChanges} for one of the entity's `rows`, where a declared name yields to one pinned by hand. */
export function PlanNamedFieldChanges(row: FieldRow, declared: IDeclaredColumnField, rows: readonly FieldRow[], decided: ReadonlySet<string>): NamedFieldChanges {
    if (declared.IsNameField !== true) return PlanFieldChanges(row, declared);
    const names = new Set([...decided, lower(String(row.Name))]);
    const marks = rows.map((r): NameMarks => ({ Name: r.Name, IsNameField: r.IsNameField, AutoUpdateIsNameField: r.AutoUpdateIsNameField }));
    const yields = NamePinnedByHand(marks, names) !== undefined;
    const changes: NamedFieldChanges = PlanFieldChanges(row, yields ? { ...declared, IsNameField: false } : declared);
    if ('IsNameField' in changes.Sets || 'AutoUpdateIsNameField' in changes.Sets) {
        const { IsNameField, ...others } = changes.Sets;
        changes.Sets = { IsNameField: new NameClaim(String(row.EntityID), names), ...others };
    }
    return changes;
}
