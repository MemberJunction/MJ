import type { DeclaredQueryRelation } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';

/**
 * The catalog query behind `SQLServerDataProvider.LoadDeclaredRelationReferences` (#7624): what
 * each declared query relation reads directly, one row per referenced object, in the shape
 * `ParseDeclaredRelationReferenceRows` reads.
 *
 * `Readable` is 1 only when all of these hold, so a relation the server cannot fully see stays
 * unread and the saved-query relation gate keeps refusing it over a protected entity:
 * - the login holds database `VIEW DEFINITION` and `SELECT` on `sys.sql_expression_dependencies`.
 *   Without them the view returns no rows, which would read as "reads nothing";
 * - the relation is a view or a T-SQL table function (`V`, `IF`, `TF`). A CLR function or a table
 *   records no dependencies, so the catalog cannot say what it reads.
 *
 * Only `referenced_class = 1` (objects and columns) is kept: types and XML schema collections read
 * no rows. A reference the catalog could not bind (`referenced_id` NULL, e.g. an unqualified name)
 * keeps the schema as written, often NULL, so it cannot match an entity base view.
 */
export function BuildSQLServerDeclaredRelationReferencesSQL(relations: readonly DeclaredQueryRelation[]): string {
    if (relations.length === 0) {
        throw new Error('BuildSQLServerDeclaredRelationReferencesSQL needs at least one declared relation');
    }
    const values = relations
        .map((r) => `(N'${EscapeSQLString(r.SchemaName)}', N'${EscapeSQLString(r.ObjectName)}')`)
        .join(', ');
    return `
SELECT d.RelSchema, d.RelObject,
       CASE WHEN o.object_id IS NOT NULL
             AND o.type IN ('V', 'IF', 'TF')
             AND ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION'), 0) = 1
             AND ISNULL(HAS_PERMS_BY_NAME(N'sys.sql_expression_dependencies', N'OBJECT', N'SELECT'), 0) = 1
            THEN 1 ELSE 0 END AS Readable,
       dep.referenced_server_name AS RefServer,
       dep.referenced_database_name AS RefDatabase,
       COALESCE(rs.name, dep.referenced_schema_name) AS RefSchema,
       COALESCE(ro.name, dep.referenced_entity_name) AS RefObject
FROM (VALUES ${values}) AS d(RelSchema, RelObject)
LEFT JOIN sys.objects o
       ON o.object_id = OBJECT_ID(QUOTENAME(d.RelSchema) + N'.' + QUOTENAME(d.RelObject))
LEFT JOIN sys.sql_expression_dependencies dep
       ON dep.referencing_id = o.object_id
      AND dep.referencing_minor_id = 0
      AND dep.referenced_class = 1
LEFT JOIN sys.objects ro ON ro.object_id = dep.referenced_id
LEFT JOIN sys.schemas rs ON rs.schema_id = ro.schema_id;`;
}
