import type { DeclaredQueryRelation } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';

/**
 * The catalog query behind `PostgreSQLDataProvider.LoadDeclaredRelationReferences` (#7624): what
 * each declared query relation reads directly, from the `pg_depend` rows of its view rule, one row
 * per referenced object, in the shape `ParseDeclaredRelationReferenceRows` reads.
 *
 * `Readable` is 1 only for a plain view (`relkind = 'v'`) created `WITH (security_invoker = true,
 * security_barrier = true)`. Without `security_invoker` the view reads its base views as its owner,
 * so a `BYPASSRLS` owner skips native row-level security beneath it; a view created or replaced
 * without the options is therefore left unread, and the gate refuses it over a protected entity.
 * PostgreSQL stores an option as written (`on`, `1`, `yes`, `true`), so each value is read with
 * the `boolean` cast, which accepts the same spellings PostgreSQL accepted when it stored them.
 * The cast sits inside `CASE`, not after `AND`: PostgreSQL does not promise to short-circuit `AND`
 * in a `WHERE`, so it could cast another option's value (`check_option=local`) and fail the whole
 * catalog read, which refuses every declaration over a protected entity.
 * PostgreSQL records no dependencies for a
 * function with a string body, so a table function stays unread, and a materialized view holds rows
 * copied at refresh time without the reader's row-level security, so it stays unread too. The
 * saved-query relation gate keeps refusing an unread relation over a protected entity.
 *
 * A referenced relation comes back as its schema and name. A referenced function also comes back
 * by name, so it can never pass as an entity base view: a function body may read any table. Other
 * referenced objects (operators, for example) come back with an empty schema for the same reason;
 * types and collations read no rows and are left out. Built-in objects are pinned, so PostgreSQL
 * records no dependency on them.
 */
export function BuildPostgreSQLDeclaredRelationReferencesSQL(relations: readonly DeclaredQueryRelation[]): string {
    if (relations.length === 0) {
        throw new Error('BuildPostgreSQLDeclaredRelationReferencesSQL needs at least one declared relation');
    }
    const values = relations
        .map((r) => `('${EscapeSQLString(r.SchemaName)}', '${EscapeSQLString(r.ObjectName)}')`)
        .join(', ');
    return `
SELECT d.rel_schema AS "RelSchema", d.rel_object AS "RelObject",
       CASE WHEN c.oid IS NOT NULL
                 AND EXISTS (SELECT 1 FROM unnest(c.reloptions) AS o(opt)
                             WHERE CASE WHEN lower(split_part(o.opt, '=', 1)) = 'security_invoker' THEN split_part(o.opt, '=', 2)::boolean ELSE false END)
                 AND EXISTS (SELECT 1 FROM unnest(c.reloptions) AS o(opt)
                             WHERE CASE WHEN lower(split_part(o.opt, '=', 1)) = 'security_barrier' THEN split_part(o.opt, '=', 2)::boolean ELSE false END)
            THEN 1 ELSE 0 END AS "Readable",
       NULL::text AS "RefServer", NULL::text AS "RefDatabase",
       ref.ref_schema AS "RefSchema", ref.ref_object AS "RefObject"
FROM (VALUES ${values}) AS d(rel_schema, rel_object)
LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = d.rel_schema
LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = d.rel_object AND c.relkind = 'v'
LEFT JOIN LATERAL (
    SELECT DISTINCT
           CASE
               WHEN dep.refclassid = 'pg_catalog.pg_class'::regclass THEN rn.nspname
               WHEN dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN pn.nspname
               ELSE ''
           END AS ref_schema,
           CASE
               WHEN dep.refclassid = 'pg_catalog.pg_class'::regclass THEN rc.relname
               WHEN dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN pp.proname
               ELSE dep.refclassid::regclass::text || ':' || dep.refobjid::text
           END AS ref_object
    FROM pg_catalog.pg_rewrite r
    INNER JOIN pg_catalog.pg_depend dep
            ON dep.classid = 'pg_catalog.pg_rewrite'::regclass AND dep.objid = r.oid
    LEFT JOIN pg_catalog.pg_class rc
           ON dep.refclassid = 'pg_catalog.pg_class'::regclass AND rc.oid = dep.refobjid
    LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
    LEFT JOIN pg_catalog.pg_proc pp
           ON dep.refclassid = 'pg_catalog.pg_proc'::regclass AND pp.oid = dep.refobjid
    LEFT JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
    WHERE r.ev_class = c.oid
      AND NOT (dep.refclassid = 'pg_catalog.pg_class'::regclass AND dep.refobjid = c.oid)
      AND dep.refclassid NOT IN ('pg_catalog.pg_type'::regclass, 'pg_catalog.pg_collation'::regclass)
) ref ON TRUE;`;
}
