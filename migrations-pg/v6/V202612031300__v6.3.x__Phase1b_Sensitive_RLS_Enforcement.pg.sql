-- =============================================================================
-- Wave 3 (Phase 1b): Database-Level Row-Level Security Prerequisites (W1)
-- PostgreSQL counterpart of V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql
--
-- Ships ONLY the database prerequisites required before enabling DB-level RLS:
-- 1. Provisions the mj_rls_bypass database role (gracefully handles managed
--    PostgreSQL hosts without CREATEROLE privilege).
-- 2. Creates all composite RLS filter/join indexes BEFORE any DML (preventing
--    SQLSTATE 55006 pending-trigger-event errors on UserRole).
-- 3. Ensures the built-in System role exists and is assigned to the System user.
--
-- Security policies are NOT created unconditionally in this migration; they are
-- reconciled (created or dropped) by `mj rls reconcile` / `mj codegen` according
-- to `rlsEnforcement.mode` in `mj.config.cjs` (W1).
-- =============================================================================

SET search_path TO __mj, public;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        BEGIN
            CREATE ROLE mj_rls_bypass NOLOGIN;
        EXCEPTION
            WHEN insufficient_privilege THEN
                RAISE NOTICE 'Skipping CREATE ROLE mj_rls_bypass (insufficient_privilege on managed host); ask a cluster administrator to create role mj_rls_bypass before enabling database-level RLS.';
        END;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO mj_rls_bypass;
        GRANT SELECT ON ALL TABLES IN SCHEMA "__mj" TO mj_rls_bypass;
        BEGIN
            EXECUTE format('GRANT mj_rls_bypass TO %I', current_user);
        EXCEPTION
            WHEN insufficient_privilege OR feature_not_supported THEN
                NULL;
        END;
    END IF;
END $$;

-- Genuinely missing composite RLS filter/join indexes (placed BEFORE DML to avoid SQLSTATE 55006)
CREATE INDEX IF NOT EXISTS "idx_rls_aiagentrun_conversationid_userid"
    ON "__mj"."AIAgentRun" ("ConversationID", "UserID");

CREATE INDEX IF NOT EXISTS "idx_rls_aiagentrunstep_agentrunid_steptype_targetlogid"
    ON "__mj"."AIAgentRunStep" ("AgentRunID", "StepType", "TargetLogID");

CREATE INDEX IF NOT EXISTS "idx_rls_conversation_linkedentityid_projectid_typeid_userid_anc"
    ON "__mj"."Conversation" ("LinkedEntityID", "ProjectID", "TypeID", "UserID", "AnchorType", "ParentID");

CREATE INDEX IF NOT EXISTS "idx_rls_conversationbranch_conversationid_userid"
    ON "__mj"."ConversationBranch" ("ConversationID", "UserID");

CREATE INDEX IF NOT EXISTS "idx_rls_conversationdetail_conversationid_userid_userrating"
    ON "__mj"."ConversationDetail" ("ConversationID", "UserID", "UserRating");

CREATE INDEX IF NOT EXISTS "idx_rls_conversationdetail_userrating"
    ON "__mj"."ConversationDetail" ("UserRating");

CREATE INDEX IF NOT EXISTS "idx_rls_entitypermission_canread_roleid_type"
    ON "__mj"."EntityPermission" ("CanRead", "RoleID", "Type");

CREATE INDEX IF NOT EXISTS "idx_rls_resourcepermission_permissionlevel_resourcetypeid_rolei"
    ON "__mj"."ResourcePermission" ("PermissionLevel", "ResourceTypeID", "RoleID", "Status", "Type", "UserID", "EndSharingAt", "StartSharingAt");

CREATE INDEX IF NOT EXISTS "idx_rls_resourcepermission_resourcetypeid_roleid_status_type_us"
    ON "__mj"."ResourcePermission" ("ResourceTypeID", "RoleID", "Status", "Type", "UserID", "EndSharingAt", "StartSharingAt");

CREATE INDEX IF NOT EXISTS "idx_rls_userrole_roleid_userid"
    ON "__mj"."UserRole" ("RoleID", "UserID");

-- W4 benchmark-driven indexes: fast owner conversation pagination, partial rated-detail lookup,
-- and ResourcePermission record lookup (placed BEFORE DML to avoid SQLSTATE 55006).
CREATE INDEX IF NOT EXISTS "idx_rls_conversation_userid_createdat"
    ON "__mj"."Conversation" ("UserID", "__mj_CreatedAt" DESC);

CREATE INDEX IF NOT EXISTS "idx_rls_conversationdetail_rated_conversationid"
    ON "__mj"."ConversationDetail" ("ConversationID")
    WHERE "UserRating" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_rls_resourcepermission_type_status_lowerrecordid"
    ON "__mj"."ResourcePermission" ("ResourceTypeID", "Status", LOWER("ResourceRecordID"));

-- Ensure trgConversationDetail_AssignSequence_func runs SECURITY DEFINER (owned by the RLS-exempt
-- migration role) so MAX("Sequence") always spans ALL rows of the conversation under active RLS,
-- never only caller-visible rows.
CREATE OR REPLACE FUNCTION "__mj"."trgConversationDetail_AssignSequence_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = __mj, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(1296126789, hashtext(NEW."ConversationID"::text));

    SELECT COALESCE(MAX("Sequence"), 0) + 1
      INTO NEW."Sequence"
      FROM "__mj"."ConversationDetail"
     WHERE "ConversationID" = NEW."ConversationID";

    RETURN NEW;
END;
$$;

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
