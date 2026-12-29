import type { DeclaredRelationReference } from './clientClauseScreen.js';

/**
 * One row of a platform's catalog query for what declared query relations read (#7624): one per
 * object a relation reads directly, or a single row with null `RefObject` when it reads none or
 * the catalog could not be read for it.
 */
export interface DeclaredRelationReferenceRow {
    /** The declared relation's schema, as declared. */
    RelSchema: string;
    /** The declared relation's name, as declared. */
    RelObject: string;
    /**
     * 1 when the catalog records what this relation reads and the login may see it (SQL Server:
     * the object exists and the login holds VIEW DEFINITION on the database; PostgreSQL: a plain view
     * created with security_invoker and security_barrier); otherwise 0.
     */
    Readable: number | boolean | null;
    /** Set only for a reference to another server; such a reference can never match an entity. */
    RefServer?: string | null;
    /** Set only for a reference to another database; such a reference can never match an entity. */
    RefDatabase?: string | null;
    RefSchema: string | null;
    RefObject: string | null;
}

/**
 * Groups catalog rows into what each declared relation reads directly, keyed `schema.object`
 * lowercased, for `GenericDatabaseProvider.LoadDeclaredRelationReferences`.
 *
 * A relation whose rows say the catalog was not readable is left out, so the relation gate keeps
 * treating it as unread. A reference to another server or database is kept with those names
 * folded into its schema, and a reference without a schema keeps an empty one: neither can match
 * an entity base view, so the gate refuses the relation rather than guessing what it reads.
 */
export function ParseDeclaredRelationReferenceRows(rows: readonly DeclaredRelationReferenceRow[]): Map<string, DeclaredRelationReference[]> {
    const result = new Map<string, DeclaredRelationReference[]>();
    const unreadable = new Set<string>();
    for (const row of rows) {
        const key = `${row.RelSchema}.${row.RelObject}`.trim().toLowerCase();
        if (!isReadable(row.Readable)) {
            unreadable.add(key);
            continue;
        }
        const references = result.get(key) ?? [];
        result.set(key, references);
        if (!row.RefObject) {
            continue;
        }
        const schemaName = [row.RefServer, row.RefDatabase, row.RefSchema ?? ''].filter((part) => part !== null && part !== undefined).join('.');
        const duplicate = references.some((r) =>
            r.SchemaName.toLowerCase() === schemaName.toLowerCase() && r.ObjectName.toLowerCase() === row.RefObject?.toLowerCase());
        if (!duplicate) {
            references.push({ SchemaName: schemaName, ObjectName: row.RefObject });
        }
    }
    for (const key of unreadable) {
        result.delete(key);
    }
    return result;
}

function isReadable(value: number | boolean | null): boolean {
    return value === true || Number(value) === 1;
}
