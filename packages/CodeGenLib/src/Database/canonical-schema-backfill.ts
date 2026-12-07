/**
 * Backfill of `SchemaInfo.CanonicalSchemaName`, the case-stable schema name that `vwEntities` and
 * the GraphQL type-name path prefer over the physical `SchemaName` (which PostgreSQL folds to
 * lowercase). CodeGen runs this right after `spUpdateSchemaInfoFromDatabase` (issue #5641).
 *
 * How `CanonicalSchemaName` is populated:
 * 1. **Open App schemas:** backfilled automatically from the installed Open App record
 *    (`OpenApp.SchemaName`, the manifest's casing). Each UPDATE is logged into CodeGen's
 *    migration keyed on `SchemaName`, so installs that never run CodeGen receive it too.
 * 2. **Non-Open-App schemas:** declared in the database via an `MJ: Schema Info` metadata-sync
 *    folder (see `guides/POSTGRES_SCHEMA_CASING_GUIDE.md` §3d for full details) containing a
 *    `.mj-sync.json` naming `"entity": "MJ: Schema Info"` and a record file such as
 *    `metadata/schema-info/.schema-info.json`, pushed with `mj sync push`:
 *    ```json
 *    [
 *      {
 *        "fields": {
 *          "SchemaName": "crm",
 *          "CanonicalSchemaName": "CRM"
 *        },
 *        "primaryKey": {
 *          "ID": "@lookup:MJ: Schema Info.SchemaName=crm?create&EntityIDMin=100000&EntityIDMax=199999"
 *        }
 *      }
 *    ]
 *    ```
 *    The `@lookup:...?create&EntityIDMin=...&EntityIDMax=...` primary key updates an existing
 *    `SchemaInfo` row on installs where CodeGen already registered the schema (avoiding a unique
 *    constraint violation on `IX_SchemaInfo` and leaving its existing ID range intact), while
 *    auto-creating the row with the required `EntityIDMin`/`EntityIDMax` values on a fresh
 *    database before the first `mj codegen` run. On PostgreSQL `SchemaName` must be the lowercase
 *    physical schema name so `spUpdateSchemaInfoFromDatabase` matches the row (`LEFT JOIN` on
 *    `SchemaName`) and does not insert a duplicate. Both `spUpdateSchemaInfoFromDatabase` and this
 *    backfill never overwrite a non-NULL `CanonicalSchemaName`.
 */
import type { SQLDialect } from '@memberjunction/sql-dialect';

/** A `SchemaInfo` row whose `CanonicalSchemaName` is NULL. */
export interface CanonicalSchemaCandidate {
    ID: string;
    SchemaName: string;
}

/** Where a backfilled value came from. */
export type CanonicalSchemaSource = 'OpenApp';

/** One `SchemaInfo` row to update. */
export interface CanonicalSchemaAssignment {
    ID: string;
    SchemaName: string;
    CanonicalSchemaName: string;
    Source: CanonicalSchemaSource;
}

/** Result of {@link ResolveCanonicalSchemaNames}. */
export interface CanonicalSchemaResolution {
    Assignments: CanonicalSchemaAssignment[];
}

/**
 * Decides which NULL `CanonicalSchemaName` rows to fill from installed Open App records. Pure; no I/O.
 * @param candidates SchemaInfo rows with a NULL CanonicalSchemaName
 * @param openAppSchemaNames non-NULL `OpenApp.SchemaName` values
 * @param excludedSchemas schemas CodeGen does not process this run; their rows are left alone
 */
export function ResolveCanonicalSchemaNames(
    candidates: ReadonlyArray<CanonicalSchemaCandidate>,
    openAppSchemaNames: ReadonlyArray<string>,
    excludedSchemas: ReadonlyArray<string>,
): CanonicalSchemaResolution {
    const fold = (s: string) => s.trim().toLowerCase();
    const excluded = new Set(excludedSchemas.map(fold));

    const fromApps = new Map<string, string>();
    for (const name of openAppSchemaNames) {
        if (name?.trim() && !fromApps.has(fold(name))) fromApps.set(fold(name), name.trim());
    }

    const assignments: CanonicalSchemaAssignment[] = [];
    for (const row of candidates) {
        const key = fold(row.SchemaName);
        if (excluded.has(key)) continue;
        const app = fromApps.get(key);
        if (app) {
            assignments.push({ ID: row.ID, SchemaName: row.SchemaName, CanonicalSchemaName: app, Source: 'OpenApp' });
        }
    }
    return { Assignments: assignments };
}

/** SQL selecting the SchemaInfo rows with a NULL CanonicalSchemaName. */
export function BuildCanonicalSchemaCandidatesSQL(dialect: SQLDialect, coreSchema: string): string {
    const q = (n: string) => dialect.QuoteIdentifier(n);
    return `SELECT ${q('ID')}, ${q('SchemaName')} FROM ${dialect.QuoteSchema(coreSchema, 'SchemaInfo')} WHERE ${q('CanonicalSchemaName')} IS NULL`;
}

/** SQL selecting the installed Open Apps' schema names. */
export function BuildOpenAppSchemaNamesSQL(dialect: SQLDialect, coreSchema: string): string {
    const q = (n: string) => dialect.QuoteIdentifier(n);
    return `SELECT ${q('SchemaName')} FROM ${dialect.QuoteSchema(coreSchema, 'OpenApp')} WHERE ${q('SchemaName')} IS NOT NULL`;
}

/**
 * One UPDATE per assignment, keyed on `SchemaName` (unique on SchemaInfo) and still guarded on NULL
 * so a value written in between is never overwritten. Not keyed on `ID`: each database generates
 * its own SchemaInfo IDs, and the logged UPDATE must match the row in an Open App publisher's
 * migration on every database that installs it.
 */
export function BuildCanonicalSchemaUpdateSQL(dialect: SQLDialect, coreSchema: string, assignment: CanonicalSchemaAssignment): string {
    const q = (n: string) => dialect.QuoteIdentifier(n);
    return (
        `UPDATE ${dialect.QuoteSchema(coreSchema, 'SchemaInfo')} ` +
        `SET ${q('CanonicalSchemaName')} = ${dialect.QuoteStringLiteral(assignment.CanonicalSchemaName)} ` +
        `WHERE ${q('SchemaName')} = ${dialect.QuoteStringLiteral(assignment.SchemaName)} AND ${q('CanonicalSchemaName')} IS NULL`
    );
}
