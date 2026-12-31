/**
 * The PostgreSQL statement that replaces or drops a declared computed column, all or nothing
 * (declared columns design §4). PostgreSQL refuses to drop a column a view reads, so a replacement
 * saves the views and functions that depend on it, drops them, changes the column and puts them
 * back, with the column's own comment. It looks them up itself when it runs, because CodeGen logs it as a migration for databases
 * that have other views.
 */
import { PostgreSQLDialect } from '@memberjunction/sql-dialect';
import {
    AlterStatements, COLUMN_CHANGE_LOCK_WAIT_MS, ExpressionTypeSQL, TABLE_IN_USE_REASON, TableColumnsSQL,
    type ColumnChange, type ColumnTarget, type ExpressionToStore, type ViewName,
} from '../../declared-columns/computed-columns';
import { DoBlockSQL } from '../../declared-columns/do-block';
import { SQLLiteral } from '../../declared-columns/field-update-sql';
import type { CodeGenTransaction } from '../../codeGenDatabaseProvider';

const dialect = new PostgreSQLDialect();

const literal = (text: string): string => SQLLiteral(text, dialect);

const regclass = (schema: string, name: string): string => `to_regclass(${literal(dialect.QuoteSchema(schema, name))})`;

/** CTE `cols`: the column, and its copies in partitions and other tables that inherit it. */
const columnsCTE = (target: ColumnTarget): string => `tabs(oid) AS (
        SELECT ${regclass(target.Schema, target.Table)}::oid
        UNION
        SELECT h.inhrelid FROM pg_inherits h JOIN tabs ON h.inhparent = tabs.oid
    ), cols AS (
        SELECT a.attrelid, a.attnum, a.attacl FROM tabs JOIN pg_attribute a ON a.attrelid = tabs.oid
        WHERE a.attname = ${literal(target.Column)} AND NOT a.attisdropped
    )`;

/**
 * CTE `deps`: what depends on the column, apart from its own generation expression. `view_oid` is set
 * for an ordinary view.
 */
const DEPENDENTS_CTE = `deps AS (
        SELECT CASE WHEN v.oid IS NULL THEN d.classid ELSE 'pg_class'::regclass::oid END AS classid, COALESCE(v.oid, d.objid) AS objid,
               CASE WHEN v.oid IS NULL THEN d.objsubid ELSE 0 END AS objsubid, CASE v.relkind WHEN 'v' THEN v.oid END AS view_oid
        FROM cols JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = cols.attrelid AND d.refobjsubid = cols.attnum
        LEFT JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid AND r.rulename = '_RETURN'
        LEFT JOIN pg_class v ON v.oid = r.ev_class
        WHERE NOT EXISTS (SELECT 1 FROM pg_attrdef g WHERE d.classid = 'pg_attrdef'::regclass AND g.oid = d.objid AND g.adrelid = cols.attrelid AND g.adnum = cols.attnum)
    )`;

/**
 * What PostgreSQL would drop with the column, or refuse over, as rows of `label`. Grants and
 * security labels are not in `pg_depend`.
 */
const blockersSQL = (viewCondition: string): string => `SELECT pg_describe_object(classid, objid, objsubid) AS label FROM deps WHERE ${viewCondition}
        UNION ALL
        SELECT format('the %s grant on the column to %s', x.privilege_type, CASE x.grantee WHEN 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END)
        FROM cols CROSS JOIN LATERAL aclexplode(cols.attacl) x
        UNION ALL
        SELECT 'a security label on the column' FROM cols JOIN pg_seclabel s ON s.classoid = 'pg_class'::regclass AND s.objoid = cols.attrelid AND s.objsubid = cols.attnum`;

/** Locks the table, so nothing starts to depend on the column meanwhile, and refuses a blocker. */
function checkSQL(target: ColumnTarget, viewCondition: string): string {
    return `LOCK TABLE ${dialect.QuoteSchema(target.Schema, target.Table)} IN ACCESS EXCLUSIVE MODE;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = ${regclass(target.Schema, target.Table)} AND attname = ${literal(target.Column)} AND attgenerated <> '') THEN
        RAISE EXCEPTION '% The table has no computed column of that name.', v_failed;
    END IF;
    WITH RECURSIVE ${columnsCTE(target)}, ${DEPENDENTS_CTE}
    SELECT b.label INTO v_blocker FROM (
        ${blockersSQL(viewCondition)}
    ) b ORDER BY b.label LIMIT 1;
    ${RAISE_BLOCKER_SQL}`;
}

const RAISE_BLOCKER_SQL = `IF v_blocker IS NOT NULL THEN
        RAISE EXCEPTION '% It cannot be done without losing %. Drop that first, and create it again afterwards.', v_failed, v_blocker USING ERRCODE = 'dependent_objects_still_exist';
    END IF;`;

/**
 * Walks from the views that read the column to everything that depends on those, through their row
 * types too, as pairs of an object and what it depends on (NULL for a view that reads the column).
 * Only views and functions are followed: anything else is a dead end that is refused next.
 */
const collectSQL = (target: ColumnTarget): string => `WITH RECURSIVE ${columnsCTE(target)}, ${DEPENDENTS_CTE}, reach(classid, objid, objsubid, parent) AS (
        SELECT 'pg_class'::regclass::oid, view_oid, 0, NULL::text FROM deps
        UNION
        SELECT o.classid, o.objid, o.objsubid, reach.classid || '/' || reach.objid || '/0'
        FROM reach
        LEFT JOIN pg_class c ON reach.classid = 'pg_class'::regclass AND c.oid = reach.objid AND c.relkind = 'v'
        LEFT JOIN pg_type t ON t.oid = c.reltype
        CROSS JOIN LATERAL (VALUES (reach.classid, reach.objid), ('pg_type'::regclass::oid, t.oid), ('pg_type'::regclass::oid, t.typarray)) ref(classid, objid)
        JOIN pg_depend d ON d.refclassid = ref.classid AND d.refobjid = ref.objid
        LEFT JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid AND r.rulename = '_RETURN'
        CROSS JOIN LATERAL (SELECT CASE WHEN r.oid IS NULL THEN d.classid ELSE 'pg_class'::regclass::oid END,
                                   COALESCE(r.ev_class, d.objid), CASE WHEN r.oid IS NULL THEN d.objsubid ELSE 0 END) o(classid, objid, objsubid)
        WHERE (c.oid IS NOT NULL OR reach.classid = 'pg_proc'::regclass)
          AND NOT (d.classid = 'pg_type'::regclass AND d.deptype = 'i')
          AND (o.classid, o.objid) <> (reach.classid, reach.objid)
    )
    SELECT COALESCE(array_agg(classid || '/' || objid || '/' || objsubid), '{}'), COALESCE(array_agg(parent), '{}') INTO v_child, v_parent FROM reach;`;

/** Refuses whatever `v_child` holds that the statements in {@link SAVE_SQL} would not put back in full. */
const REFUSE_UNSAVEABLE_SQL = `SELECT b.label INTO v_blocker FROM (
        SELECT pg_describe_object(k.classid, k.objid, k.objsubid) AS label FROM ${keysSQL('v_child')}
        LEFT JOIN pg_class c ON k.classid = 'pg_class'::regclass AND c.oid = k.objid AND c.relkind = 'v' AND k.objsubid = 0
        LEFT JOIN pg_proc p ON k.classid = 'pg_proc'::regclass AND p.oid = k.objid AND p.prokind IN ('f', 'p')
        WHERE c.oid IS NULL AND p.oid IS NULL
        UNION ALL
        SELECT format('the %s grant on column %I of view %s', x.privilege_type, a.attname, a.attrelid::regclass) FROM ${keysSQL('v_child')}
        JOIN pg_attribute a ON k.classid = 'pg_class'::regclass AND a.attrelid = k.objid CROSS JOIN LATERAL aclexplode(a.attacl) x
        UNION ALL
        SELECT 'a security label on ' || pg_describe_object(k.classid, k.objid, 0) FROM ${keysSQL('v_child')}
        JOIN pg_seclabel s ON s.classoid = k.classid AND s.objoid = k.objid
    ) b ORDER BY b.label LIMIT 1;
    ${RAISE_BLOCKER_SQL}`;

/** An array of `classid/objid/objsubid` keys as rows `k`, in array order. */
function keysSQL(array: string): string {
    return `(SELECT split_part(u.key, '/', 1)::oid AS classid, split_part(u.key, '/', 2)::oid AS objid, split_part(u.key, '/', 3)::int AS objsubid, u.pos
              FROM unnest(${array}) WITH ORDINALITY u(key, pos)) k`;
}

/** Puts the objects in an order they can be created in. Objects that need each other have none. */
const ORDER_SQL = `v_left := ARRAY(SELECT DISTINCT unnest(v_child));
    WHILE cardinality(v_left) > 0 LOOP
        v_next := ARRAY(SELECT l.key FROM unnest(v_left) l(key) WHERE NOT EXISTS (
            SELECT 1 FROM unnest(v_child, v_parent) e(child, parent) WHERE e.child = l.key AND e.parent = ANY (v_left)) ORDER BY l.key);
        IF cardinality(v_next) = 0 THEN
            RAISE EXCEPTION '% These need each other, so they cannot be put back: %.', v_failed,
                (SELECT string_agg(pg_describe_object(k.classid, k.objid, 0), ', ') FROM ${keysSQL('v_left')});
        END IF;
        v_order := v_order || v_next;
        v_left := ARRAY(SELECT unnest(v_left) EXCEPT SELECT unnest(v_next));
    END LOOP;`;

/** An access list as comparable JSON. Who made each grant is left out: a new object's owner makes them all. */
const accessSQL = (acl: string): string => `(SELECT COALESCE(jsonb_agg(g.entry ORDER BY g.entry), '[]') FROM (
                SELECT format('%s/%s/%s', x.grantee, x.privilege_type, bool_or(x.is_grantable)) AS entry FROM aclexplode(${acl}) x GROUP BY x.grantee, x.privilege_type) g)`;

/** The access list the restored object `v_current` has now, defaults included, as one row `acl`. */
const CURRENT_ACL_SQL = `(SELECT COALESCE(relacl, acldefault('r', relowner)) AS acl FROM pg_class WHERE v_object ->> 'Kind' = 'VIEW' AND oid = to_regclass(v_current)
                UNION ALL
                SELECT COALESCE(proacl, acldefault('f', proowner)) FROM pg_proc WHERE v_object ->> 'Kind' = 'ROUTINE' AND oid = to_regprocedure(v_current)) o`;

/**
 * Saves each object as the statements that bring it back. `Grants` lists every privilege, the
 * owner's included, and those PostgreSQL gives by default when none were ever set.
 */
const SAVE_SQL = `v_saved := ARRAY(
        SELECT jsonb_build_object('Name', o.name, 'Kind', o.kind, 'Create', o.definition, 'Owner', o.owner::regrole::text,
            'Access', ${accessSQL('o.acl')},
            'Grants', (SELECT COALESCE(jsonb_agg(format('GRANT %s ON %s %s TO %s%s', x.privilege_type, o.grant_kind, o.name,
                    CASE x.grantee WHEN 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END, CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)), '[]')
                FROM aclexplode(o.acl) x),
            'Comments', (SELECT COALESCE(jsonb_agg(format('COMMENT ON %s IS %L',
                    CASE s.objsubid WHEN 0 THEN o.kind || ' ' || o.name ELSE format('COLUMN %s.%I', o.name, a.attname) END, s.description)), '[]')
                FROM pg_description s LEFT JOIN pg_attribute a ON a.attrelid = k.objid AND a.attnum = s.objsubid
                WHERE s.classoid = k.classid AND s.objoid = k.objid))
        FROM ${keysSQL('v_order')}
        CROSS JOIN LATERAL (
            SELECT c.oid::regclass::text AS name, 'VIEW' AS kind, 'TABLE' AS grant_kind, c.relowner AS owner, COALESCE(c.relacl, acldefault('r', c.relowner)) AS acl,
                format('CREATE VIEW %s%s AS %s', c.oid::regclass, ' WITH (' || (SELECT string_agg(format('%I = %L', w.option_name, w.option_value), ', ')
                    FROM pg_options_to_table(c.reloptions) w) || ')', pg_get_viewdef(c.oid)) AS definition
            FROM pg_class c WHERE k.classid = 'pg_class'::regclass AND c.oid = k.objid
            UNION ALL
            SELECT p.oid::regprocedure::text, 'ROUTINE', 'ROUTINE', p.proowner, COALESCE(p.proacl, acldefault('f', p.proowner)), pg_get_functiondef(p.oid)
            FROM pg_proc p WHERE k.classid = 'pg_proc'::regclass AND p.oid = k.objid
        ) o ORDER BY k.pos);`;

/** The column's comments go with it, so they are saved as the statements that bring them back. */
const saveCommentsSQL = (target: ColumnTarget): string => `WITH RECURSIVE ${columnsCTE(target)}
    SELECT COALESCE(array_agg(format('COMMENT ON COLUMN %s.%I IS %L', cols.attrelid::regclass, ${literal(target.Column)}, s.description)), '{}') INTO v_comments
    FROM cols JOIN pg_description s ON s.classoid = 'pg_class'::regclass AND s.objoid = cols.attrelid AND s.objsubid = cols.attnum;`;

const RESTORE_COMMENTS_SQL = `FOREACH v_sql IN ARRAY v_comments LOOP
        EXECUTE v_sql;
    END LOOP;`;

/** Without CASCADE: anything the checks above did not foresee stops the change instead of vanishing. */
const DROP_SQL = `FOR v_i IN REVERSE cardinality(v_saved) .. 1 LOOP
        v_current := v_saved[v_i] ->> 'Name';
        EXECUTE format('DROP %s %s', v_saved[v_i] ->> 'Kind', v_current);
    END LOOP;
    v_current := NULL;`;

/**
 * Bodies are checked once everything is back, because a function can name another in its text
 * without PostgreSQL knowing. The schema's default privileges apply to anything new, so every
 * privilege is taken away before the saved ones are given. PostgreSQL only warns when a login may not
 * grant, so the result is compared.
 */
const RESTORE_SQL = `PERFORM set_config('check_function_bodies', 'off', true);
    FOREACH v_object IN ARRAY v_saved LOOP
        v_current := v_object ->> 'Name';
        EXECUTE v_object ->> 'Create';
        EXECUTE format('ALTER %s %s OWNER TO %s', v_object ->> 'Kind', v_current, v_object ->> 'Owner');
        FOR v_role IN
            SELECT DISTINCT CASE x.grantee WHEN 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
            FROM ${CURRENT_ACL_SQL} CROSS JOIN LATERAL aclexplode(o.acl) x
        LOOP
            EXECUTE format('REVOKE ALL ON %s %s FROM %s', CASE v_object ->> 'Kind' WHEN 'VIEW' THEN 'TABLE' ELSE 'ROUTINE' END, v_current, v_role);
        END LOOP;
        FOR v_sql IN SELECT jsonb_array_elements_text((v_object -> 'Grants') || (v_object -> 'Comments')) LOOP
            EXECUTE v_sql;
        END LOOP;
        IF v_object -> 'Access' <> (SELECT ${accessSQL('o.acl')} FROM ${CURRENT_ACL_SQL}) THEN
            RAISE EXCEPTION 'this login may not give its grants back.';
        END IF;
    END LOOP;
    PERFORM set_config('check_function_bodies', v_check_bodies, true);
    FOREACH v_object IN ARRAY v_saved LOOP
        v_current := v_object ->> 'Name';
        SELECT format('SELECT %s(%s)', l.lanvalidator::regproc, p.oid) INTO v_sql FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE v_object ->> 'Kind' = 'ROUTINE' AND p.oid = to_regprocedure(v_current) AND l.lanvalidator <> 0;
        IF FOUND THEN EXECUTE v_sql; END IF;
    END LOOP;
    v_current := NULL;`;

/** Limits every lock wait up to the end of the transaction, unless the session has a limit already. */
const LIMIT_LOCK_WAIT_SQL = `set_config('lock_timeout', CASE current_setting('lock_timeout') WHEN '0' THEN '${COLUMN_CHANGE_LOCK_WAIT_MS}' ELSE current_setting('lock_timeout') END, true)`;

/**
 * The `DO` block of one change. The caller's transaction can go on after it (a migration does), so
 * the lock limit is put back. After an error PostgreSQL puts it back itself.
 */
function changeBlock(target: ColumnTarget, declarations: string, body: string, handlers = ''): string {
    return DoBlockSQL('mj_column', `${failedDeclaration(target)}
    v_lock_timeout CONSTANT text := current_setting('lock_timeout');${declarations}`, `PERFORM ${LIMIT_LOCK_WAIT_SQL};
    ${body}
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION '% %', v_failed, ${literal(TABLE_IN_USE_REASON)} USING ERRCODE = 'lock_not_available';${handlers}`);
}

const failedDeclaration = (target: ColumnTarget): string =>
    `v_failed CONSTANT text := ${literal(`Computed column ${dialect.QuoteSchema(target.Schema, target.Table)}.${dialect.QuoteIdentifier(target.Column)} was not changed.`)};
    v_blocker text;`;

const executeSQL = (statements: string[]): string => statements.map(s => `EXECUTE ${literal(s)};`).join('\n    ');

function replaceColumnSQL(change: ColumnChange, alters: string[]): string {
    return changeBlock(change, `
    v_check_bodies CONSTANT text := current_setting('check_function_bodies');
    v_child text[];
    v_parent text[];
    v_left text[];
    v_next text[];
    v_order text[] := '{}';
    v_saved jsonb[];
    v_comments text[];
    v_object jsonb;
    v_current text;
    v_role text;
    v_sql text;`, `${checkSQL(change, 'view_oid IS NULL')}
    ${collectSQL(change)}
    ${REFUSE_UNSAVEABLE_SQL}
    ${ORDER_SQL}
    ${SAVE_SQL}
    ${saveCommentsSQL(change)}
    ${DROP_SQL}
    ${executeSQL(alters)}
    ${RESTORE_COMMENTS_SQL}
    ${RESTORE_SQL}`, `
WHEN OTHERS THEN
    IF v_current IS NULL THEN RAISE; END IF;
    RAISE EXCEPTION '% % cannot be put back: %', v_failed, v_current, SQLERRM USING ERRCODE = SQLSTATE;`);
}

/**
 * One statement for the whole change, so it is one transaction wherever it runs. Adding a column
 * disturbs no view: PostgreSQL views keep the columns they were created with.
 */
export function PostgreSQLColumnChangeSQL(change: ColumnChange): string {
    const alters = AlterStatements(change, 'postgresql', dialect);
    if (!change.Drop) return changeBlock(change, '', executeSQL(alters));
    if (change.Add) return replaceColumnSQL(change, alters);
    return changeBlock(change, '', `${checkSQL(change, 'TRUE')}
    ${executeSQL(alters)}`);
}

/**
 * A query with one row, `Blocker`: the first thing other than `writtenViews` that depends on the
 * column, or NULL. Views that read the column through one of `writtenViews` count too, `SELECT *`
 * included: PostgreSQL stores the column names, so they cannot outlive the column.
 */
export function PostgreSQLColumnBlockerSQL(target: ColumnTarget, writtenViews: readonly ViewName[]): string {
    const written = `ARRAY[${writtenViews.map(v => regclass(v.Schema, v.Name)).join(', ')}]::oid[]`;
    return `WITH RECURSIVE ${columnsCTE(target)}, ${DEPENDENTS_CTE}
    SELECT (SELECT b.label FROM (
        ${blockersSQL(`view_oid IS NULL OR view_oid <> ALL (${written})`)}
        UNION ALL
        SELECT CASE WHEN v.oid IS NULL THEN pg_describe_object(d.classid, d.objid, d.objsubid) ELSE pg_describe_object('pg_class'::regclass, v.oid, 0) END
        FROM pg_attribute a JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum
        LEFT JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid AND r.rulename = '_RETURN'
        LEFT JOIN pg_class v ON v.oid = r.ev_class
        WHERE a.attrelid = ANY (${written}) AND a.attname = ${literal(target.Column)} AND COALESCE(v.oid <> ALL (${written}), TRUE)
    ) b ORDER BY b.label LIMIT 1) AS "Blocker"`;
}

/** The classes of errors by which PostgreSQL refuses an expression: syntax or an unknown name, a bad value, an unsupported feature. */
const REFUSED_EXPRESSION: ReadonlySet<string> = new Set(['42', '22', '0A']);

function isRefusedExpression(e: unknown): boolean {
    return e instanceof Error && 'code' in e && typeof e.code === 'string' && REFUSED_EXPRESSION.has(e.code.slice(0, 2));
}

/**
 * The text and type PostgreSQL would store for a generated column, or null when it refuses the
 * column. The column is added to an empty copy of the table, so `transaction` must be rolled back.
 */
export async function PostgreSQLStoredExpression(transaction: CodeGenTransaction, expression: ExpressionToStore): Promise<string | null> {
    const copy = { Schema: 'pg_temp', Table: '__mj_expression_check', Column: '__mj_expression' };
    await transaction.query(`SELECT ${LIMIT_LOCK_WAIT_SQL}`);
    await transaction.query(`CREATE TEMPORARY TABLE ${dialect.QuoteIdentifier(copy.Table)} (LIKE ${dialect.QuoteSchema(expression.Schema, expression.Table)})`);
    try {
        const { recordset: [{ Type }] } = await transaction.query(ExpressionTypeSQL(copy.Schema, copy.Table, expression.SQL, dialect));
        const [alter] = AlterStatements({ ...copy, Drop: false, Add: { SQL: expression.SQL, Type: String(Type) } }, 'postgresql', dialect);
        await transaction.query(alter);
    }
    catch (e) {
        if (isRefusedExpression(e)) return null;
        throw e;
    }
    const { recordset } = await transaction.query(TableColumnsSQL(copy.Schema, copy.Table, 'postgresql', dialect));
    return String(recordset.find(column => column.Name === copy.Column)!.Expression);
}
