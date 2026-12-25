/**
 * Working out what a declaration changes on an `EntityField` row: the properties in `Field`, the
 * `AutoUpdate*` flags they turn off, and the `Configuration` value that holds CodeGen's record.
 */
import type { IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';

/** A stored value of an `EntityField` column. */
export type FieldValue = string | number | boolean | Date | null;

/** One `EntityField` row, keyed by column name. */
export type FieldRow = Record<string, FieldValue>;

/** Properties that describe the column the view really has. CodeGen never writes them. */
const COLUMN_DESCRIBING: ReadonlySet<string> = new Set([
    'Type', 'Length', 'Precision', 'Scale', 'AllowsNull', 'Sequence', 'IsVirtual', 'IsComputed', 'AllowUpdateAPI',
]);

/** The flag that stops CodeGen's own guesses overwriting a property. */
const AUTO_UPDATE_FLAGS: Readonly<Record<string, string>> = {
    IsNameField: 'AutoUpdateIsNameField',
    Description: 'AutoUpdateDescription',
    DisplayName: 'AutoUpdateDisplayName',
    Category: 'AutoUpdateCategory',
    DefaultInView: 'AutoUpdateDefaultInView',
    IncludeInUserSearchAPI: 'AutoUpdateIncludeInUserSearchAPI',
    UserSearchPredicateAPI: 'AutoUpdateUserSearchPredicate',
    FullTextSearchEnabled: 'AutoUpdateFullTextSearch',
    ExtendedType: 'AutoUpdateExtendedType',
    RelatedEntityID: 'AutoUpdateRelatedEntityInfo',
    RelatedEntityFieldName: 'AutoUpdateRelatedEntityInfo',
    IncludeRelatedEntityNameFieldInBaseView: 'AutoUpdateRelatedEntityInfo',
    RelatedEntityNameFieldMap: 'AutoUpdateRelatedEntityInfo',
    RelatedEntityJoinFields: 'AutoUpdateRelatedEntityInfo',
};

/** What the entry is about. Writing them would move the row to another column. */
const IDENTIFYING: ReadonlySet<string> = new Set(['EntityID', 'Name']);

/** `ID` is only used when the row is created, and `Configuration` is merged key by key. */
const NOT_A_PLAIN_COLUMN: ReadonlySet<string> = new Set(['ID', 'Configuration']);

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value as the column stores it: objects become JSON text. */
function storedForm(value: unknown): FieldValue {
    if (value === null || value === undefined) return null;
    if (typeof value === 'object' && !(value instanceof Date)) return JSON.stringify(value);
    return value as FieldValue;
}

/** JSON values compared with sorted keys, so reformatting is not a change. */
export function CanonicalJSON(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(CanonicalJSON).join(',')}]`;
    if (isObject(value)) {
        const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
        return `{${keys.map(k => `${JSON.stringify(k)}:${CanonicalJSON(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

function parsedJSON(text: string): unknown {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the stored value already is the declared one, allowing for how each database returns it. */
function matches(property: string, current: FieldValue | undefined, declared: FieldValue): boolean {
    if (current === null || current === undefined || declared === null) return (current ?? null) === declared;
    if (typeof declared === 'boolean') return (current === true || current === 1) === declared;
    if (typeof declared === 'number') return Number(current) === declared;
    const text = String(current);
    const wanted = String(declared);
    if (text === wanted) return true;
    const a = parsedJSON(text);
    const b = parsedJSON(wanted);
    if (isObject(a) && isObject(b)) return CanonicalJSON(a) === CanonicalJSON(b);
    // Identifiers and type names differ only in case between databases; other text is compared as written.
    return (property === 'Type' || UUID.test(wanted)) && text.toLowerCase() === wanted.toLowerCase();
}

export interface FieldChanges {
    /** Columns to write, with their new values. */
    Sets: Record<string, FieldValue>;
    /** Column-describing properties the finished view disagrees with. */
    Mismatches: string[];
}

/**
 * The column writes that make `row` follow `declared`. Running it again on the result gives none.
 */
export function PlanFieldChanges(row: FieldRow, declared: IDeclaredColumnField): FieldChanges {
    const changes: FieldChanges = { Sets: {}, Mismatches: [] };
    for (const [property, value] of Object.entries(declared)) {
        if (value === undefined || NOT_A_PLAIN_COLUMN.has(property)) continue;
        const wanted = storedForm(value);
        if (IDENTIFYING.has(property)) {
            changes.Mismatches.push(`"${property}" cannot be set in "Field": it comes from the entity and the entry's own "Name".`);
            continue;
        }
        if (!(property in row)) {
            changes.Mismatches.push(`"${property}" is not an EntityField property.`);
            continue;
        }
        const current = row[property];
        if (COLUMN_DESCRIBING.has(property)) {
            if (!matches(property, current, wanted)) {
                changes.Mismatches.push(`"${property}" is declared as ${JSON.stringify(wanted)}, but the view gives ${JSON.stringify(current)}.`);
            }
            continue;
        }
        if (!matches(property, current, wanted)) changes.Sets[property] = wanted;
        const flag = AUTO_UPDATE_FLAGS[property];
        // A flag the declaration sets itself is left to that entry.
        if (flag && !(flag in declared) && !matches(flag, row[flag], false)) changes.Sets[flag] = false;
    }
    return changes;
}

export interface ConfigurationChanges {
    /** Other keys of `Configuration` the declaration sets. */
    Keys?: Record<string, unknown> | null;
    /** The new record; `null` removes it; `undefined` leaves it as it is. */
    DeclaredColumn?: IDeclaredColumnRecord | null;
}

/**
 * The new `EntityField.Configuration` text, or `undefined` when nothing changes. Only the named
 * keys are touched: `Hierarchy`, `Clone` and keys this code does not know stay as they are.
 * Throws when the stored value is not a JSON object, so it is never overwritten blindly.
 */
export function MergeFieldConfiguration(stored: string | null, changes: ConfigurationChanges): string | null | undefined {
    const current = stored === null || stored.trim() === '' ? {} : parsedJSON(stored);
    if (!isObject(current)) throw new Error(`the stored Configuration is not a JSON object: ${stored}`);
    const next: Record<string, unknown> = { ...current, ...(changes.Keys ?? {}) };
    delete next.DeclaredColumn;
    const record = changes.DeclaredColumn === undefined ? current.DeclaredColumn : changes.DeclaredColumn;
    if (record !== null && record !== undefined) next.DeclaredColumn = record;
    if (CanonicalJSON(next) === CanonicalJSON(current)) return undefined;
    return Object.keys(next).length === 0 ? null : JSON.stringify(next);
}
