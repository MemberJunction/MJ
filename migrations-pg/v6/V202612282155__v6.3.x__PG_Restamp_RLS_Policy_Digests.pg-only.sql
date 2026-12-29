-- Re-stamps the @mj-rls-expr-md5 digest of Row-Level Security policies that were stamped while the
-- core schema was in search_path. pg_get_expr leaves out the name of a schema that search_path
-- contains, so those digests do not match the ones MJAPI calculates at startup.
--
-- Only a policy whose stored digest equals the digest calculated under that search_path is changed.
-- A policy with any other digest was changed after it was compiled, and stays reported.
--
-- DECISION TREE ANSWERS (migrations-pg/MIGRATION_DECISION_TREE.md):
--   Q1 (documented MJ override?):     NO
--   Q2 (test normalization correct?): YES - MJAPI's own startup check reports the difference
--   Q3 (apply error vs diverge?):     DIVERGE
--   Q4 (runtime breakage?):           YES - MJAPI refuses to start (AssertRLSEnforcementStartupHealth)
--   Q5 (SS source is anomaly?):       NO - SQL Server digests do not depend on a search path

RESET search_path;

DO $mj_restamp$
DECLARE
    v_session_path TEXT := pg_catalog.current_setting('search_path');
    v_stamp_path   TEXT := pg_catalog.format('%I, public', '${flyway:defaultSchema}');
    v_digest_sql   TEXT := $digest$
        SELECT md5(
            COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
            COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
            p.polcmd::text || E'\x1f' ||
            p.polpermissive::text || E'\x1f' ||
            COALESCE(
                (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
                 FROM pg_catalog.pg_proc fn
                 WHERE fn.pronamespace = c.relnamespace
                   AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                       CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
                ''
            )
        )
        FROM pg_catalog.pg_policy p
        JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        WHERE p.oid = $1
    $digest$;
    v_policy       RECORD;
    v_stamp_digest TEXT;
    v_live_digest  TEXT;
    v_restamped    INTEGER := 0;
BEGIN
    FOR v_policy IN
        SELECT s.*, substring(s.policy_comment FROM '@mj-rls-expr-md5: ([a-f0-9]{32})') AS stored_digest
        FROM (
            SELECT p.oid AS policy_oid, p.polname AS policy_name, n.nspname AS schema_name, c.relname AS table_name,
                   pg_catalog.obj_description(p.oid, 'pg_policy') AS policy_comment
            FROM pg_catalog.pg_policy p
            JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = '${flyway:defaultSchema}'
              AND p.polname LIKE 'pol\_rls\_%'
        ) s
        WHERE s.policy_comment ~ '@mj-rls-expr-md5: [a-f0-9]{32}'
    LOOP
        PERFORM pg_catalog.set_config('search_path', v_stamp_path, true);
        EXECUTE v_digest_sql INTO v_stamp_digest USING v_policy.policy_oid;
        PERFORM pg_catalog.set_config('search_path', 'public', true);
        EXECUTE v_digest_sql INTO v_live_digest USING v_policy.policy_oid;

        IF v_policy.stored_digest = v_stamp_digest AND v_policy.stored_digest <> v_live_digest THEN
            EXECUTE pg_catalog.format(
                'COMMENT ON POLICY %I ON %I.%I IS %L',
                v_policy.policy_name, v_policy.schema_name, v_policy.table_name,
                replace(v_policy.policy_comment, '@mj-rls-expr-md5: ' || v_policy.stored_digest, '@mj-rls-expr-md5: ' || v_live_digest)
            );
            v_restamped := v_restamped + 1;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('search_path', v_session_path, true);
    RAISE NOTICE 'Re-stamped % Row-Level Security policy digest(s).', v_restamped;
END $mj_restamp$;
