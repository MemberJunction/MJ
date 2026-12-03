-- =============================================================================
-- Wave 3 (Phase 1b): Database-Level Row-Level Security Enforcement (sensitive)
-- PostgreSQL counterpart of V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql
-- =============================================================================

SET search_path TO __mj, public;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        CREATE ROLE mj_rls_bypass NOLOGIN;
    END IF;
    GRANT USAGE ON SCHEMA "__mj" TO mj_rls_bypass;
    GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO mj_rls_bypass;
END $$;

INSERT INTO "__mj"."Role" ("ID", "Name", "Description")
SELECT
    'd372ee5d-e56d-472c-b2e7-3d26b81548c1'::uuid,
    'System',
    'Built-in internal server service role assigned only to the System user so scheduled jobs, migrations, and internal engine routines remain exempt from user-scoped Row-Level Security without granting human roles ambient access.'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."Role" WHERE "ID" = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1'::uuid
);

INSERT INTO "__mj"."UserRole" ("ID", "UserID", "RoleID")
SELECT
    '74959f13-fc0c-498b-8420-34124ad29b37'::uuid,
    'ecafccec-6a37-ef11-86d4-000d3a4e707e'::uuid,
    'd372ee5d-e56d-472c-b2e7-3d26b81548c1'::uuid
WHERE EXISTS (SELECT 1 FROM "__mj"."User" WHERE "ID" = 'ecafccec-6a37-ef11-86d4-000d3a4e707e'::uuid)
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."UserRole"
      WHERE "UserID" = 'ecafccec-6a37-ef11-86d4-000d3a4e707e'::uuid
        AND "RoleID" = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1'::uuid
  );

-- Native PostgreSQL RLS enforcement for MJ: AI Agent Run Steps (__mj.AIAgentRunStep) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."AIAgentRunStep" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."AIAgentRunStep" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_aiagentrunstep_select" ON "__mj"."AIAgentRunStep";

CREATE POLICY "pol_rls_aiagentrunstep_select" ON "__mj"."AIAgentRunStep" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrunstep_insert" ON "__mj"."AIAgentRunStep";

CREATE POLICY "pol_rls_aiagentrunstep_insert" ON "__mj"."AIAgentRunStep" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrunstep_update" ON "__mj"."AIAgentRunStep";

CREATE POLICY "pol_rls_aiagentrunstep_update" ON "__mj"."AIAgentRunStep" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("AgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar WHERE ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrunstep_delete" ON "__mj"."AIAgentRunStep";

CREATE POLICY "pol_rls_aiagentrunstep_delete" ON "__mj"."AIAgentRunStep" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwAIAgentContextItems" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRequests" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRunSteps" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'AIAgentRunStep'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: AI Agent Runs (__mj.AIAgentRun) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."AIAgentRun" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."AIAgentRun" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_aiagentrun_select" ON "__mj"."AIAgentRun";

CREATE POLICY "pol_rls_aiagentrun_select" ON "__mj"."AIAgentRun" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrun_insert" ON "__mj"."AIAgentRun";

CREATE POLICY "pol_rls_aiagentrun_insert" ON "__mj"."AIAgentRun" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrun_update" ON "__mj"."AIAgentRun";

CREATE POLICY "pol_rls_aiagentrun_update" ON "__mj"."AIAgentRun" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aiagentrun_delete" ON "__mj"."AIAgentRun";

CREATE POLICY "pol_rls_aiagentrun_delete" ON "__mj"."AIAgentRun" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwAIAgentContextItems" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentExamples" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentLearningCycleProposalSources" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentLearningCycles" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentNotes" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRequests" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRunMedias" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRunSteps" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationSkills" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwDuplicateRunDetailMatches" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwExperimentSessionIterations" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwExperimentSessions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwProcessRunDetails" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwRubricEvaluations" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwTasks" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwUserRoutineRuns" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'AIAgentRun'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: AI Prompt Runs (__mj.AIPromptRun) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."AIPromptRun" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."AIPromptRun" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_aipromptrun_select" ON "__mj"."AIPromptRun";

CREATE POLICY "pol_rls_aipromptrun_select" ON "__mj"."AIPromptRun" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND c."ParentID" IS NULL AND c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), ''))))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aipromptrun_insert" ON "__mj"."AIPromptRun";

CREATE POLICY "pol_rls_aipromptrun_insert" ON "__mj"."AIPromptRun" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aipromptrun_update" ON "__mj"."AIPromptRun";

CREATE POLICY "pol_rls_aipromptrun_update" ON "__mj"."AIPromptRun" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND c."ParentID" IS NULL AND c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), ''))))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND c."ParentID" IS NULL AND c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), ''))))) OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR "ID" IN (SELECT ars."TargetLogID" FROM "__mj"."AIAgentRunStep" ars INNER JOIN "__mj"."AIAgentRun" ar ON ar."ID" = ars."AgentRunID" WHERE ars."StepType" = 'Prompt' AND ars."TargetLogID" IS NOT NULL AND ar."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_aipromptrun_delete" ON "__mj"."AIPromptRun";

CREATE POLICY "pol_rls_aipromptrun_delete" ON "__mj"."AIPromptRun" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwAIPromptRunMedias" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIPromptRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIResultCaches" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwContentItemTags" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwContentProcessRunPromptRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationCompactionRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwDuplicateRunDetailMatches" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwFieldSuggestions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwRubricEvaluations" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwUserRoutineRuns" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'AIPromptRun'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Agent Channel Participants (__mj.AgentChannelParticipant) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."AgentChannelParticipant" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."AgentChannelParticipant" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_agentchannelparticipant_select" ON "__mj"."AgentChannelParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_agentchannelparticipant_select_check"(p_agentchannelid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_agentchannelparticipant_select_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_agentchannelparticipant_select" ON "__mj"."AgentChannelParticipant" FOR SELECT USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_agentchannelparticipant_select_check"("AgentChannelParticipant"."AgentChannelID", "AgentChannelParticipant"."UserID")));

DROP POLICY IF EXISTS "pol_rls_agentchannelparticipant_insert" ON "__mj"."AgentChannelParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(p_agentchannelid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_agentchannelparticipant_insert" ON "__mj"."AgentChannelParticipant" FOR INSERT WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_agentchannelparticipant_insert_check"("AgentChannelParticipant"."AgentChannelID", "AgentChannelParticipant"."UserID")));

DROP POLICY IF EXISTS "pol_rls_agentchannelparticipant_update" ON "__mj"."AgentChannelParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_agentchannelparticipant_update_check"(p_agentchannelid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_agentchannelparticipant_update_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_agentchannelparticipant_update" ON "__mj"."AgentChannelParticipant" FOR UPDATE USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_agentchannelparticipant_update_check"("AgentChannelParticipant"."AgentChannelID", "AgentChannelParticipant"."UserID"))) WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_agentchannelparticipant_update_check"("AgentChannelParticipant"."AgentChannelID", "AgentChannelParticipant"."UserID")));

DROP POLICY IF EXISTS "pol_rls_agentchannelparticipant_delete" ON "__mj"."AgentChannelParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_agentchannelparticipant_delete_check"(p_agentchannelid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_agentchannelparticipant_delete_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_agentchannelparticipant_delete" ON "__mj"."AgentChannelParticipant" FOR DELETE USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_agentchannelparticipant_delete_check"("AgentChannelParticipant"."AgentChannelID", "AgentChannelParticipant"."UserID")));

ALTER VIEW IF EXISTS "__mj"."vwAgentChannelParticipants" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'AgentChannelParticipant'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Agent Channels (__mj.AgentChannel) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."AgentChannel" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."AgentChannel" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_agentchannel_select" ON "__mj"."AgentChannel";

CREATE POLICY "pol_rls_agentchannel_select" ON "__mj"."AgentChannel" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_agentchannel_insert" ON "__mj"."AgentChannel";

CREATE POLICY "pol_rls_agentchannel_insert" ON "__mj"."AgentChannel" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_agentchannel_update" ON "__mj"."AgentChannel";

CREATE POLICY "pol_rls_agentchannel_update" ON "__mj"."AgentChannel" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_agentchannel_delete" ON "__mj"."AgentChannel";

CREATE POLICY "pol_rls_agentchannel_delete" ON "__mj"."AgentChannel" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))) OR ('dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "AgentChannel"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwAgentChannelParticipants" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAgentChannels" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'AgentChannel'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Comments (__mj.Comment) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."Comment" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."Comment" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_comment_select" ON "__mj"."Comment";

CREATE POLICY "pol_rls_comment_select" ON "__mj"."Comment" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "Comment"."ID" AND (((_isa_0."AnchorType" IS NULL OR _isa_0."LinkedEntityID" IS NULL OR _isa_0."LinkedRecordID" IS NULL) AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(_isa_0."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), ''))))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "Comment"."ID" AND ((((_isa_0."AnchorType" IS NULL OR _isa_0."LinkedEntityID" IS NULL OR _isa_0."LinkedRecordID" IS NULL) AND _isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((_isa_0."AnchorType" IS NULL OR _isa_0."LinkedEntityID" IS NULL OR _isa_0."LinkedRecordID" IS NULL) AND (_isa_0."TypeID" IS NULL OR _isa_0."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(_isa_0."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((_isa_0."AnchorType" IS NULL OR _isa_0."LinkedEntityID" IS NULL OR _isa_0."LinkedRecordID" IS NULL) AND _isa_0."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND _isa_0."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((_isa_0."AnchorType" IS NULL OR _isa_0."LinkedEntityID" IS NULL OR _isa_0."LinkedRecordID" IS NULL) AND (_isa_0."TypeID" IS NULL OR _isa_0."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND _isa_0."ParentID" IS NULL AND _isa_0."ProjectID" IS NOT NULL AND (LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(_isa_0."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND _isa_0."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (_isa_0."AnchorType" IS NOT NULL AND _isa_0."LinkedEntityID" IS NOT NULL AND _isa_0."LinkedRecordID" IS NOT NULL AND _isa_0."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND _isa_0."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_comment_insert" ON "__mj"."Comment";

CREATE POLICY "pol_rls_comment_insert" ON "__mj"."Comment" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "Comment"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_comment_update" ON "__mj"."Comment";

CREATE POLICY "pol_rls_comment_update" ON "__mj"."Comment" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "Comment"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_0 WHERE _isa_0."ID" = "Comment"."ID" AND (_isa_0."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_comment_delete" ON "__mj"."Comment";

CREATE POLICY "pol_rls_comment_delete" ON "__mj"."Comment" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwComments" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwFieldSuggestions" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'Comment'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Artifacts (__mj.ConversationArtifact) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationArtifact" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationArtifact" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationartifact_select" ON "__mj"."ConversationArtifact";

CREATE POLICY "pol_rls_conversationartifact_select" ON "__mj"."ConversationArtifact" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationartifact_insert" ON "__mj"."ConversationArtifact";

CREATE POLICY "pol_rls_conversationartifact_insert" ON "__mj"."ConversationArtifact" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationartifact_update" ON "__mj"."ConversationArtifact";

CREATE POLICY "pol_rls_conversationartifact_update" ON "__mj"."ConversationArtifact" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationartifact_delete" ON "__mj"."ConversationArtifact";

CREATE POLICY "pol_rls_conversationartifact_delete" ON "__mj"."ConversationArtifact" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwConversationArtifactPermissions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationArtifacts" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationArtifactVersions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetails" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationArtifact'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Branches (__mj.ConversationBranch) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationBranch" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationBranch" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationbranch_select" ON "__mj"."ConversationBranch";

CREATE POLICY "pol_rls_conversationbranch_select" ON "__mj"."ConversationBranch" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationbranch_insert" ON "__mj"."ConversationBranch";

CREATE POLICY "pol_rls_conversationbranch_insert" ON "__mj"."ConversationBranch" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((("UserID" IS NULL OR "UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) AND "ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationbranch_update" ON "__mj"."ConversationBranch";

CREATE POLICY "pol_rls_conversationbranch_update" ON "__mj"."ConversationBranch" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationbranch_delete" ON "__mj"."ConversationBranch";

CREATE POLICY "pol_rls_conversationbranch_delete" ON "__mj"."ConversationBranch" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwConversationBranches" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetails" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationBranch'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Detail Artifacts (__mj.ConversationDetailArtifact) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationDetailArtifact" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationDetailArtifact" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationdetailartifact_select" ON "__mj"."ConversationDetailArtifact";

CREATE POLICY "pol_rls_conversationdetailartifact_select" ON "__mj"."ConversationDetailArtifact" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailartifact_insert" ON "__mj"."ConversationDetailArtifact";

CREATE POLICY "pol_rls_conversationdetailartifact_insert" ON "__mj"."ConversationDetailArtifact" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailartifact_update" ON "__mj"."ConversationDetailArtifact";

CREATE POLICY "pol_rls_conversationdetailartifact_update" ON "__mj"."ConversationDetailArtifact" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailartifact_delete" ON "__mj"."ConversationDetailArtifact";

CREATE POLICY "pol_rls_conversationdetailartifact_delete" ON "__mj"."ConversationDetailArtifact" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailArtifacts" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationDetailArtifact'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Detail Attachments (__mj.ConversationDetailAttachment) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationDetailAttachment" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationDetailAttachment" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationdetailattachment_select" ON "__mj"."ConversationDetailAttachment";

CREATE POLICY "pol_rls_conversationdetailattachment_select" ON "__mj"."ConversationDetailAttachment" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailattachment_insert" ON "__mj"."ConversationDetailAttachment";

CREATE POLICY "pol_rls_conversationdetailattachment_insert" ON "__mj"."ConversationDetailAttachment" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailattachment_update" ON "__mj"."ConversationDetailAttachment";

CREATE POLICY "pol_rls_conversationdetailattachment_update" ON "__mj"."ConversationDetailAttachment" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversationdetailattachment_delete" ON "__mj"."ConversationDetailAttachment";

CREATE POLICY "pol_rls_conversationdetailattachment_delete" ON "__mj"."ConversationDetailAttachment" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("ConversationDetailID" IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailAttachments" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationDetailAttachment'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Detail Ratings (__mj.ConversationDetailRating) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationDetailRating" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationDetailRating" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationdetailrating_select" ON "__mj"."ConversationDetailRating";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(p_conversationdetailid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1', 'd372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationdetailid IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_conversationdetailid IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetailrating_select" ON "__mj"."ConversationDetailRating" FOR SELECT USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetailrating_select_check"("ConversationDetailRating"."ConversationDetailID", "ConversationDetailRating"."UserID")));

DROP POLICY IF EXISTS "pol_rls_conversationdetailrating_insert" ON "__mj"."ConversationDetailRating";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetailrating_insert_check"(p_conversationdetailid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND p_conversationdetailid IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetailrating_insert_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetailrating_insert" ON "__mj"."ConversationDetailRating" FOR INSERT WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetailrating_insert_check"("ConversationDetailRating"."ConversationDetailID", "ConversationDetailRating"."UserID")));

DROP POLICY IF EXISTS "pol_rls_conversationdetailrating_update" ON "__mj"."ConversationDetailRating";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetailrating_update_check"(p_conversationdetailid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND p_conversationdetailid IN (SELECT cd."ID" FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetailrating_update_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetailrating_update" ON "__mj"."ConversationDetailRating" FOR UPDATE USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetailrating_update_check"("ConversationDetailRating"."ConversationDetailID", "ConversationDetailRating"."UserID"))) WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetailrating_update_check"("ConversationDetailRating"."ConversationDetailID", "ConversationDetailRating"."UserID")));

DROP POLICY IF EXISTS "pol_rls_conversationdetailrating_delete" ON "__mj"."ConversationDetailRating";

CREATE POLICY "pol_rls_conversationdetailrating_delete" ON "__mj"."ConversationDetailRating" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailRatings" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationDetailRating'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversation Details (__mj.ConversationDetail) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."ConversationDetail" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."ConversationDetail" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversationdetail_select" ON "__mj"."ConversationDetail";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetail_select_check"(p_conversationid uuid, p_id uuid, p_userid uuid, p_userrating integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (((p_userrating IS NOT NULL OR p_id IN (SELECT cdr."ConversationDetailID" FROM "__mj"."ConversationDetailRating" cdr)) AND p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94'))))) OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(c."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), '')))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetail_select_check"(uuid, uuid, uuid, integer) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetail_select" ON "__mj"."ConversationDetail" FOR SELECT USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetail_select_check"("ConversationDetail"."ConversationID", "ConversationDetail"."ID", "ConversationDetail"."UserID", "ConversationDetail"."UserRating")));

DROP POLICY IF EXISTS "pol_rls_conversationdetail_insert" ON "__mj"."ConversationDetail";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetail_insert_check"(p_conversationid uuid, p_id uuid, p_userid uuid, p_userrating integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (((p_userid IS NULL OR p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) AND p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(c."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetail_insert_check"(uuid, uuid, uuid, integer) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetail_insert" ON "__mj"."ConversationDetail" FOR INSERT WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetail_insert_check"("ConversationDetail"."ConversationID", "ConversationDetail"."ID", "ConversationDetail"."UserID", "ConversationDetail"."UserRating")));

DROP POLICY IF EXISTS "pol_rls_conversationdetail_update" ON "__mj"."ConversationDetail";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetail_update_check"(p_conversationid uuid, p_id uuid, p_userid uuid, p_userrating integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetail_update_check"(uuid, uuid, uuid, integer) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetail_update" ON "__mj"."ConversationDetail" FOR UPDATE USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetail_update_check"("ConversationDetail"."ConversationID", "ConversationDetail"."ID", "ConversationDetail"."UserID", "ConversationDetail"."UserRating"))) WITH CHECK (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetail_update_check"("ConversationDetail"."ConversationID", "ConversationDetail"."ID", "ConversationDetail"."UserID", "ConversationDetail"."UserRating")));

DROP POLICY IF EXISTS "pol_rls_conversationdetail_delete" ON "__mj"."ConversationDetail";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetail_delete_check"(p_conversationid uuid, p_id uuid, p_userid uuid, p_userrating integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p_conversationid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetail_delete_check"(uuid, uuid, uuid, integer) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversationdetail_delete" ON "__mj"."ConversationDetail" FOR DELETE USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversationdetail_delete_check"("ConversationDetail"."ConversationID", "ConversationDetail"."ID", "ConversationDetail"."UserID", "ConversationDetail"."UserRating")));

ALTER VIEW IF EXISTS "__mj"."vwAgentChannelParticipants" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentContextItems" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentExamples" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentLearningCycleProposalSources" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentNotes" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationCompactionRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailArtifacts" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailAttachments" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetailRatings" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetails" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwTasks" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'ConversationDetail'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Conversations (__mj.Conversation) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."Conversation" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."Conversation" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_conversation_select" ON "__mj"."Conversation";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversation_select_check"(p_additionaldata text, p_anchortype text, p_externalid text, p_id uuid, p_linkedentityid uuid, p_linkedrecordid text, p_parentid uuid, p_projectid uuid, p_typeid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $$
    SELECT COALESCE((NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((p_parentid IS NULL AND p_externalid = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND (p_typeid IS NULL OR p_typeid <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND (p_id IN (SELECT cd."ConversationID" FROM "__mj"."ConversationDetail" cd WHERE cd."UserRating" IS NOT NULL) OR p_id IN (SELECT cd2."ConversationID" FROM "__mj"."ConversationDetail" cd2 INNER JOIN "__mj"."ConversationDetailRating" cdr ON cdr."ConversationDetailID" = cd2."ID"))))) OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND (p_userid = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p_id AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), ''))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ((((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND (p_typeid IS NULL OR p_typeid <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(p_id AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND p_typeid = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND p_id IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((p_anchortype IS NULL OR p_linkedentityid IS NULL OR p_linkedrecordid IS NULL) AND (p_typeid IS NULL OR p_typeid <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND p_parentid IS NULL AND p_projectid IS NOT NULL AND (LOWER(p_additionaldata) LIKE '%"inheritfolderaccess":true%' OR LOWER(p_additionaldata) LIKE '%"inheritfolderaccess": true%' OR LOWER(p_additionaldata) LIKE '%"inheritfolderaccess":"true"%' OR LOWER(p_additionaldata) LIKE '%"inheritfolderaccess": "true"%' OR LOWER(p_additionaldata) LIKE '%"inheritfolderaccess":1%' OR LOWER(p_additionaldata) LIKE '%"inheritfolderaccess": 1%') AND p_projectid IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (p_anchortype IS NOT NULL AND p_linkedentityid IS NOT NULL AND p_linkedrecordid IS NOT NULL AND p_linkedentityid IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND p_linkedentityid NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny'))))))), FALSE);
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO "mj_rls_bypass"';
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversation_select_check"(text, text, text, uuid, uuid, text, uuid, uuid, uuid, uuid) OWNER TO "mj_rls_bypass"';
    END IF;
END $$;

CREATE POLICY "pol_rls_conversation_select" ON "__mj"."Conversation" FOR SELECT USING (((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR "__mj"."fn_rls_conversation_select_check"("Conversation"."AdditionalData", "Conversation"."AnchorType", "Conversation"."ExternalID", "Conversation"."ID", "Conversation"."LinkedEntityID", "Conversation"."LinkedRecordID", "Conversation"."ParentID", "Conversation"."ProjectID", "Conversation"."TypeID", "Conversation"."UserID")));

DROP POLICY IF EXISTS "pol_rls_conversation_insert" ON "__mj"."Conversation";

CREATE POLICY "pol_rls_conversation_insert" ON "__mj"."Conversation" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("ParentID" IS NULL AND "ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversation_update" ON "__mj"."Conversation";

CREATE POLICY "pol_rls_conversation_update" ON "__mj"."Conversation" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("ParentID" IS NULL AND "ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR (("AnchorType" IS NULL OR "LinkedEntityID" IS NULL OR "LinkedRecordID" IS NULL) AND ("TypeID" IS NULL OR "TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST("ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ("AnchorType" = 'Field' AND "LinkedEntityID" IS NOT NULL AND "LinkedRecordID" IS NOT NULL AND "LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND "LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('4b790b85-feba-4aa2-ace4-e4a70eb9c292' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("ParentID" IS NULL AND "ExternalID" = NULLIF(current_setting('mj.scope_resource_id', true), '')))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR (("AnchorType" IS NULL OR "LinkedEntityID" IS NULL OR "LinkedRecordID" IS NULL) AND ("TypeID" IS NULL OR "TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST("ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ("AnchorType" = 'Field' AND "LinkedEntityID" IS NOT NULL AND "LinkedRecordID" IS NOT NULL AND "LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND "LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_conversation_delete" ON "__mj"."Conversation";

CREATE POLICY "pol_rls_conversation_delete" ON "__mj"."Conversation" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND ("UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwAgentChannels" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentExamples" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentNotes" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentRuns" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwAIAgentSessions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwComments" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationArtifacts" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationBranches" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationDetails" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversations" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwConversationSkills" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwFieldSuggestions" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwMeetings" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwUserRoutines" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'Conversation'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Field Suggestions (__mj.FieldSuggestion) [ops: Read, Create, Update, Delete]

ALTER TABLE "__mj"."FieldSuggestion" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."FieldSuggestion" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_fieldsuggestion_select" ON "__mj"."FieldSuggestion";

CREATE POLICY "pol_rls_fieldsuggestion_select" ON "__mj"."FieldSuggestion" FOR SELECT USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_1 WHERE _isa_1."ID" = "FieldSuggestion"."ID" AND (((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND (_isa_1."UserID" = (CASE WHEN NULLIF(current_setting('mj.acting_person_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.acting_person_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(_isa_1."ID" AS VARCHAR(36))) = NULLIF(current_setting('mj.scope_resource_id', true), ''))))))) OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_1 WHERE _isa_1."ID" = "FieldSuggestion"."ID" AND ((((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND _isa_1."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND (_isa_1."TypeID" IS NULL OR _isa_1."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(_isa_1."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND _isa_1."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND _isa_1."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND (_isa_1."TypeID" IS NULL OR _isa_1."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND _isa_1."ParentID" IS NULL AND _isa_1."ProjectID" IS NOT NULL AND (LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(_isa_1."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND _isa_1."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR LOWER(CAST(p."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (_isa_1."AnchorType" IS NOT NULL AND _isa_1."LinkedEntityID" IS NOT NULL AND _isa_1."LinkedRecordID" IS NOT NULL AND _isa_1."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND _isa_1."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_fieldsuggestion_insert" ON "__mj"."FieldSuggestion";

CREATE POLICY "pol_rls_fieldsuggestion_insert" ON "__mj"."FieldSuggestion" FOR INSERT WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_1 WHERE _isa_1."ID" = "FieldSuggestion"."ID" AND (_isa_1."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_fieldsuggestion_update" ON "__mj"."FieldSuggestion";

CREATE POLICY "pol_rls_fieldsuggestion_update" ON "__mj"."FieldSuggestion" FOR UPDATE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_1 WHERE _isa_1."ID" = "FieldSuggestion"."ID" AND ((_isa_1."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR ((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND (_isa_1."TypeID" IS NULL OR _isa_1."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(_isa_1."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR (_isa_1."AnchorType" = 'Field' AND _isa_1."LinkedEntityID" IS NOT NULL AND _isa_1."LinkedRecordID" IS NOT NULL AND _isa_1."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND _isa_1."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))))), FALSE)) WITH CHECK (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] OR ('e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')) AND (EXISTS (SELECT 1 FROM "__mj"."Conversation" AS _isa_1 WHERE _isa_1."ID" = "FieldSuggestion"."ID" AND ((_isa_1."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR ((_isa_1."AnchorType" IS NULL OR _isa_1."LinkedEntityID" IS NULL OR _isa_1."LinkedRecordID" IS NULL) AND (_isa_1."TypeID" IS NULL OR _isa_1."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND LOWER(CAST(_isa_1."ID" AS VARCHAR(36))) IN (SELECT LOWER(rp."ResourceRecordID") FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND rp."PermissionLevel" IN ('Edit', 'Owner') AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR (_isa_1."AnchorType" = 'Field' AND _isa_1."LinkedEntityID" IS NOT NULL AND _isa_1."LinkedRecordID" IS NOT NULL AND _isa_1."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND _isa_1."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))))), FALSE));

DROP POLICY IF EXISTS "pol_rls_fieldsuggestion_delete" ON "__mj"."FieldSuggestion";

CREATE POLICY "pol_rls_fieldsuggestion_delete" ON "__mj"."FieldSuggestion" FOR DELETE USING (COALESCE(((EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) OR (NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]))), FALSE));

ALTER VIEW IF EXISTS "__mj"."vwFieldSuggestions" SET (security_invoker = true, security_barrier = true);

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'FieldSuggestion'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $$;

-- Genuinely missing composite RLS filter/join indexes (pre-existing FK/PK indexes excluded)
CREATE INDEX IF NOT EXISTS "idx_rls_aiagentrun_conversationid_userid" ON "__mj"."AIAgentRun" ("ConversationID", "UserID");
CREATE INDEX IF NOT EXISTS "idx_rls_aiagentrunstep_agentrunid_steptype_targetlogid" ON "__mj"."AIAgentRunStep" ("AgentRunID", "StepType", "TargetLogID");
CREATE INDEX IF NOT EXISTS "idx_rls_conversation_linkedentityid_projectid_typeid_u_b4cd768c" ON "__mj"."Conversation" ("LinkedEntityID", "ProjectID", "TypeID", "UserID", "AnchorType", "ParentID");
CREATE INDEX IF NOT EXISTS "idx_rls_conversationbranch_conversationid_userid" ON "__mj"."ConversationBranch" ("ConversationID", "UserID");
CREATE INDEX IF NOT EXISTS "idx_rls_conversationdetail_conversationid_userid_userrating" ON "__mj"."ConversationDetail" ("ConversationID", "UserID", "UserRating");
CREATE INDEX IF NOT EXISTS "idx_rls_conversationdetail_userrating" ON "__mj"."ConversationDetail" ("UserRating");
CREATE INDEX IF NOT EXISTS "idx_rls_entitypermission_canread_roleid_type" ON "__mj"."EntityPermission" ("CanRead", "RoleID", "Type");
CREATE INDEX IF NOT EXISTS "idx_rls_resourcepermission_permissionlevel_resourcetyp_432e244c" ON "__mj"."ResourcePermission" ("PermissionLevel", "ResourceTypeID", "RoleID", "Status", "Type", "UserID", "EndSharingAt", "StartSharingAt");
CREATE INDEX IF NOT EXISTS "idx_rls_resourcepermission_resourcetypeid_roleid_statu_f4c79c30" ON "__mj"."ResourcePermission" ("ResourceTypeID", "RoleID", "Status", "Type", "UserID", "EndSharingAt", "StartSharingAt");
CREATE INDEX IF NOT EXISTS "idx_rls_userrole_roleid_userid" ON "__mj"."UserRole" ("RoleID", "UserID");
