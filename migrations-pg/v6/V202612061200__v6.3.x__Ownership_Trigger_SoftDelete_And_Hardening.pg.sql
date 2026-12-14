-- @mj-pg-provenance: split-bake v1 source=V202612061200__v6.3.x__Ownership_Trigger_SoftDelete_And_Hardening.sql source-sha256=3d3d907de089a188dfe35df071005b375d650ebc879c06ae988994206f03574f mode=needs-hand-rebaked
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612061200__v6.3.x__Ownership_Trigger_SoftDelete_And_Hardening.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), procedural triggers/functions hand-authored from .needs-hand,
-- and CodeGen objects (views/sprocs/triggers/grants) baked natively from `mj codegen`.
-- Applies standalone via `mj migrate` — no deploy codegen.
--
-- F1 / B1 / B2 (R6): Enable MJ Core true soft-delete (DeleteType = 'Soft',
--   CascadeDeletes = FALSE, AllowRecordMerge = TRUE, __mj_DeletedAt) on
--   MJ: Conversations so owner deletes preserve all child conversation records
--   intact and hide them via vwConversations and child RLS filters (restore
--   brings everything back). Partial index IDX_RLS_Conversation_UserID_CreatedAt_Active
--   is built offline (standard for transactional migrations). Align AIAgentRun
--   and NotetakerSession triggers so caller-owned detach (own X -> NULL) and
--   caller-owned first-bind (NULL -> own active X, checking both child and target
--   parent ownership per SF2) succeed while direct X -> Y reassignment and
--   cross-owner bind/detach are rejected.
-- SF1: Block updates to soft-deleted Conversation rows (except owner restore)
--   and block inserts/updates on Conversation-linked child tables targeting a
--   soft-deleted Conversation.
-- F2: Explicitly reject primary-key ID modifications in all 18 ownership triggers
--   and restrict Conversation.__mj_DeletedAt (soft-delete/restore) to the owner.
-- F3: Gate all 18 triggers via fn_mj_rls_is_table_enforced (after bypass/system
--   short-circuit) so triggers remain inert when no native RLS policy is enabled.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."Conversation"
ADD COLUMN "__mj_DeletedAt" TIMESTAMPTZ NULL;

COMMENT ON COLUMN __mj."Conversation"."__mj_DeletedAt" IS 'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows and their children are hidden from reads while retained intact for observability and restore.';

UPDATE __mj."Entity"
SET "DeleteType" = 'Soft',
    "CascadeDeletes" = FALSE,
    "AllowRecordMerge" = TRUE
WHERE
  "Name" = 'MJ: Conversations';

-- F1 (R6) + F6: Partial covering index keeping active conversation list queries on an Index Scan
-- now that vwConversations filters WHERE __mj_DeletedAt IS NULL.
CREATE INDEX IF NOT EXISTS "IDX_RLS_Conversation_UserID_CreatedAt_Active"
    ON __mj."Conversation" ("UserID", "__mj_CreatedAt" DESC)
    INCLUDE ("Name", "AnchorType", "LinkedEntityID", "LinkedRecordID", "TypeID", "ParentID", "ProjectID", "AdditionalData", "ExternalID", "__mj_DeletedAt")
    WHERE ("__mj_DeletedAt" IS NULL);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '81a5fa9c-2305-4dfa-bd47-e8b3c4970368' OR ("EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = '__mj_DeletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('81a5fa9c-2305-4dfa-bd47-e8b3c4970368', '13248F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Conversations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'), '__mj_DeletedAt', 'Deleted At', 'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows and their children are hidden from reads while retained intact for observability and restore.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- F3: Catalog helper returning TRUE iff native RLS policies (pol_rls_*) are enabled on the table.
CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_is_table_enforced"(p_table_name TEXT)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
    SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_policy p ON p.polrelid = c.oid
        WHERE n.nspname = '__mj'
          AND c.relname = p_table_name
          AND c.relrowsecurity = TRUE
          AND p.polname LIKE 'pol_rls_%'
    );
$fn$;

GRANT EXECUTE ON FUNCTION __mj."fn_mj_rls_is_table_enforced"(TEXT) TO PUBLIC;

-- SF1: Fast PK-seek helper (SECURITY DEFINER) returning TRUE iff the specified
-- Conversation row is soft-deleted (__mj_DeletedAt IS NOT NULL).
CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_is_conversation_soft_deleted"(p_conversation_id UUID)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
    SELECT p_conversation_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM __mj."Conversation" c
        WHERE c."ID" = p_conversation_id
          AND c."__mj_DeletedAt" IS NOT NULL
    );
$fn$;

-- Restrict direct EXECUTE from PUBLIC; explicitly grant EXECUTE only to the roles that write
-- Conversation-linked child tables (cdp_UI, cdp_Developer, cdp_Integration, mj_rls_bypass, and
-- any existing non-pg_ role with INSERT/UPDATE privilege on Conversation child tables).
REVOKE ALL ON FUNCTION __mj."fn_mj_rls_is_conversation_soft_deleted"(UUID) FROM PUBLIC;

DO $$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass')
       AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
        ALTER FUNCTION __mj."fn_mj_rls_is_conversation_soft_deleted"(UUID) OWNER TO mj_rls_bypass;
        GRANT EXECUTE ON FUNCTION __mj."fn_mj_rls_is_conversation_soft_deleted"(UUID) TO mj_rls_bypass;
    END IF;
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
              OR has_table_privilege(r.oid, '__mj."ConversationDetail"', 'INSERT')
              OR has_table_privilege(r.oid, '__mj."ConversationDetail"', 'UPDATE')
              OR has_table_privilege(r.oid, '__mj."AIAgentRun"', 'INSERT')
              OR has_table_privilege(r.oid, '__mj."AIAgentRun"', 'UPDATE')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION __mj."fn_mj_rls_is_conversation_soft_deleted"(UUID) TO %I', v_grantee.rolname);
    END LOOP;
END $$;

-- 1. Conversation: immutable ID, UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID;
--    owner-only __mj_DeletedAt (soft-delete/restore) across all conversations (F2/B2);
--    non-owner field-anchored updates restricted to resolution/status columns only.
CREATE OR REPLACE FUNCTION __mj."trgConversation_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_caller_uid TEXT;
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('Conversation') THEN
        RETURN NEW;
    END IF;

    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on Conversation cannot be modified.'
            USING ERRCODE = '42501';
    END IF;

    IF NEW."UserID" IS DISTINCT FROM OLD."UserID"
       OR NEW."TypeID" IS DISTINCT FROM OLD."TypeID"
       OR NEW."AnchorType" IS DISTINCT FROM OLD."AnchorType"
       OR NEW."LinkedEntityID" IS DISTINCT FROM OLD."LinkedEntityID"
       OR NEW."LinkedRecordID" IS DISTINCT FROM OLD."LinkedRecordID"
    THEN
        RAISE EXCEPTION 'Immutable ownership or anchor columns on Conversation cannot be modified.'
            USING ERRCODE = '42501';
    END IF;

    v_caller_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));

    -- F2 (B2): Soft-delete and restore (__mj_DeletedAt) are restricted to the conversation owner across ALL conversations.
    IF NEW."__mj_DeletedAt" IS DISTINCT FROM OLD."__mj_DeletedAt"
       AND LOWER(COALESCE(OLD."UserID"::text, '')) <> v_caller_uid THEN
        RAISE EXCEPTION 'Only the conversation owner may soft-delete or restore a Conversation.'
            USING ERRCODE = '42501';
    END IF;

    -- SF1: Reject any modification to an already soft-deleted Conversation unless the owner is restoring it (__mj_DeletedAt -> NULL).
    IF OLD."__mj_DeletedAt" IS NOT NULL AND NEW."__mj_DeletedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'Soft-deleted Conversation rows cannot be modified unless being restored by the owner.'
            USING ERRCODE = '42501';
    END IF;

    IF OLD."AnchorType" = 'Field' THEN
        IF LOWER(COALESCE(OLD."UserID"::text, '')) <> v_caller_uid THEN
            IF NEW."Name" IS DISTINCT FROM OLD."Name"
               OR NEW."Description" IS DISTINCT FROM OLD."Description"
               OR NEW."ExternalID" IS DISTINCT FROM OLD."ExternalID"
               OR NEW."IsArchived" IS DISTINCT FROM OLD."IsArchived"
               OR NEW."IsPinned" IS DISTINCT FROM OLD."IsPinned"
               OR NEW."ProjectID" IS DISTINCT FROM OLD."ProjectID"
               OR NEW."ParentID" IS DISTINCT FROM OLD."ParentID"
               OR NEW."EnvironmentID" IS DISTINCT FROM OLD."EnvironmentID"
               OR NEW."DataContextID" IS DISTINCT FROM OLD."DataContextID"
               OR NEW."ApplicationScope" IS DISTINCT FROM OLD."ApplicationScope"
               OR NEW."ApplicationID" IS DISTINCT FROM OLD."ApplicationID"
               OR NEW."DefaultAgentID" IS DISTINCT FROM OLD."DefaultAgentID"
               OR NEW."AdditionalData" IS DISTINCT FROM OLD."AdditionalData"
               OR NEW."RecordingFileID" IS DISTINCT FROM OLD."RecordingFileID"
               OR NEW."EgressID" IS DISTINCT FROM OLD."EgressID"
               OR NEW."VisitorKey" IS DISTINCT FROM OLD."VisitorKey"
               OR NEW."LastConversationID" IS DISTINCT FROM OLD."LastConversationID"
               OR NEW."AnchorKey" IS DISTINCT FROM OLD."AnchorKey"
               OR NEW."AnchorMetadata" IS DISTINCT FROM OLD."AnchorMetadata"
               OR NEW."TestRunID" IS DISTINCT FROM OLD."TestRunID"
            THEN
                RAISE EXCEPTION 'Non-owner updates on field-anchored conversations may only modify resolution or status fields.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversation_ImmutableOwnership" ON __mj."Conversation";
CREATE TRIGGER "trgConversation_ImmutableOwnership"
BEFORE UPDATE ON __mj."Conversation"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversation_ImmutableOwnership_func"();

-- 2. ConversationDetail: immutable ID, ConversationID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationDetail_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationDetail') THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."ConversationID") THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationDetail cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationDetail cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetail_ImmutableOwnership" ON __mj."ConversationDetail";
CREATE TRIGGER "trgConversationDetail_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationDetail"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetail_ImmutableOwnership_func"();

-- 3. ConversationBranch: immutable ID, ConversationID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationBranch_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationBranch') THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."ConversationID") THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationBranch cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationBranch cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationBranch_ImmutableOwnership" ON __mj."ConversationBranch";
CREATE TRIGGER "trgConversationBranch_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationBranch"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationBranch_ImmutableOwnership_func"();

-- 4. ConversationArtifact: immutable ID, ConversationID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationArtifact_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationArtifact') THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."ConversationID") THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationArtifact cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationID on ConversationArtifact cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationArtifact_ImmutableOwnership" ON __mj."ConversationArtifact";
CREATE TRIGGER "trgConversationArtifact_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationArtifact"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationArtifact_ImmutableOwnership_func"();

-- 5. ConversationDetailAttachment: immutable ID, ConversationDetailID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailAttachment_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationDetailAttachment') THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM __mj."ConversationDetail" cd
        WHERE cd."ID" = NEW."ConversationDetailID"
          AND __mj."fn_mj_rls_is_conversation_soft_deleted"(cd."ConversationID")
    ) THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationDetailAttachment cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationDetailID on ConversationDetailAttachment cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailAttachment_ImmutableOwnership" ON __mj."ConversationDetailAttachment";
CREATE TRIGGER "trgConversationDetailAttachment_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationDetailAttachment"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailAttachment_ImmutableOwnership_func"();

-- 6. ConversationDetailArtifact: immutable ID, ConversationDetailID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailArtifact_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationDetailArtifact') THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM __mj."ConversationDetail" cd
        WHERE cd."ID" = NEW."ConversationDetailID"
          AND __mj."fn_mj_rls_is_conversation_soft_deleted"(cd."ConversationID")
    ) THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationDetailArtifact cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationDetailID on ConversationDetailArtifact cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailArtifact_ImmutableOwnership" ON __mj."ConversationDetailArtifact";
CREATE TRIGGER "trgConversationDetailArtifact_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationDetailArtifact"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailArtifact_ImmutableOwnership_func"();

-- 7. ConversationDetailRating: immutable ID, ConversationDetailID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailRating_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('ConversationDetailRating') THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM __mj."ConversationDetail" cd
        WHERE cd."ID" = NEW."ConversationDetailID"
          AND __mj."fn_mj_rls_is_conversation_soft_deleted"(cd."ConversationID")
    ) THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on ConversationDetailRating cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationDetailRating cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailRating_ImmutableOwnership" ON __mj."ConversationDetailRating";
CREATE TRIGGER "trgConversationDetailRating_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."ConversationDetailRating"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailRating_ImmutableOwnership_func"();

-- 8. AIAgentRun: immutable ID and UserID; block INSERT/UPDATE targeting soft-deleted Conversation (SF1);
--    ConversationID permits caller-owned first-bind (NULL -> own active X, checking both child UserID and
--    target Conversation.UserID per SF2) and caller-owned detach (own X -> NULL), rejecting X -> Y reassignment (F1/B1/N2).
CREATE OR REPLACE FUNCTION __mj."trgAIAgentRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_caller_uid TEXT;
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('AIAgentRun') THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."ConversationID" IS NOT NULL AND __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."ConversationID") THEN
            RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on AIAgentRun cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    IF NEW."UserID" IS DISTINCT FROM OLD."UserID"
       OR (OLD."ConversationID" IS NOT NULL AND NEW."ConversationID" IS NOT NULL AND NEW."ConversationID" IS DISTINCT FROM OLD."ConversationID") THEN
        RAISE EXCEPTION 'Immutable ownership or parent columns on AIAgentRun cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    v_caller_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));
    IF OLD."ConversationID" IS NOT NULL AND NEW."ConversationID" IS NULL THEN
        IF NOT EXISTS (
            SELECT 1
            FROM __mj."Conversation" c
            WHERE c."ID" = OLD."ConversationID"
              AND LOWER(COALESCE(c."UserID"::text, '')) = v_caller_uid
        ) THEN
            RAISE EXCEPTION 'ConversationID on AIAgentRun may only be detached by the owner of the bound Conversation.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    IF OLD."ConversationID" IS NULL AND NEW."ConversationID" IS NOT NULL THEN
        IF OLD."UserID" IS NULL
           OR v_caller_uid = ''
           OR LOWER(OLD."UserID"::text) <> v_caller_uid
           OR NOT EXISTS (
            SELECT 1
            FROM __mj."Conversation" c
            WHERE c."ID" = NEW."ConversationID"
              AND LOWER(COALESCE(c."UserID"::text, '')) = v_caller_uid
              AND c."__mj_DeletedAt" IS NULL
        ) THEN
            RAISE EXCEPTION 'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    IF NEW."ConversationID" IS NOT NULL
       AND COALESCE(OLD."Status", '') NOT IN ('Running', 'Paused', 'AwaitingFeedback')
       AND __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."ConversationID") THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAIAgentRun_ImmutableOwnership" ON __mj."AIAgentRun";
CREATE TRIGGER "trgAIAgentRun_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."AIAgentRun"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAIAgentRun_ImmutableOwnership_func"();

-- 9. AIAgentRunStep: immutable ID, AgentRunID
CREATE OR REPLACE FUNCTION __mj."trgAIAgentRunStep_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."AgentRunID" IS NOT DISTINCT FROM OLD."AgentRunID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('AIAgentRunStep') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on AIAgentRunStep cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column AgentRunID on AIAgentRunStep cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAIAgentRunStep_ImmutableOwnership" ON __mj."AIAgentRunStep";
CREATE TRIGGER "trgAIAgentRunStep_ImmutableOwnership"
BEFORE UPDATE ON __mj."AIAgentRunStep"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAIAgentRunStep_ImmutableOwnership_func"();

-- 10. AIPromptRun: immutable ID, UserID
CREATE OR REPLACE FUNCTION __mj."trgAIPromptRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('AIPromptRun') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on AIPromptRun cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership column UserID on AIPromptRun cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAIPromptRun_ImmutableOwnership" ON __mj."AIPromptRun";
CREATE TRIGGER "trgAIPromptRun_ImmutableOwnership"
BEFORE UPDATE ON __mj."AIPromptRun"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAIPromptRun_ImmutableOwnership_func"();

-- 11. AgentChannelParticipant: immutable ID, AgentChannelID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR REPLACE FUNCTION __mj."trgAgentChannelParticipant_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('AgentChannelParticipant') THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_conversation_soft_deleted"(NEW."AgentChannelID") THEN
        RAISE EXCEPTION 'Cannot write records referencing a soft-deleted Conversation.'
            USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."AgentChannelID" IS NOT DISTINCT FROM OLD."AgentChannelID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on AgentChannelParticipant cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on AgentChannelParticipant cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ImmutableOwnership" ON __mj."AgentChannelParticipant";
CREATE TRIGGER "trgAgentChannelParticipant_ImmutableOwnership"
BEFORE INSERT OR UPDATE ON __mj."AgentChannelParticipant"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAgentChannelParticipant_ImmutableOwnership_func"();

-- 12. Transcript: immutable ID, OwnerUserID
CREATE OR REPLACE FUNCTION __mj."trgTranscript_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."OwnerUserID" IS NOT DISTINCT FROM OLD."OwnerUserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('Transcript') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on Transcript cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership column OwnerUserID on Transcript cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgTranscript_ImmutableOwnership" ON __mj."Transcript";
CREATE TRIGGER "trgTranscript_ImmutableOwnership"
BEFORE UPDATE ON __mj."Transcript"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgTranscript_ImmutableOwnership_func"();

-- 13. TranscriptionRun: immutable ID, TranscriptID
CREATE OR REPLACE FUNCTION __mj."trgTranscriptionRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('TranscriptionRun') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on TranscriptionRun cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column TranscriptID on TranscriptionRun cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgTranscriptionRun_ImmutableOwnership" ON __mj."TranscriptionRun";
CREATE TRIGGER "trgTranscriptionRun_ImmutableOwnership"
BEFORE UPDATE ON __mj."TranscriptionRun"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgTranscriptionRun_ImmutableOwnership_func"();

-- 14. TranscriptSegment: immutable ID, TranscriptID, TranscriptionRunID
CREATE OR REPLACE FUNCTION __mj."trgTranscriptSegment_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID"
       AND NEW."TranscriptionRunID" IS NOT DISTINCT FROM OLD."TranscriptionRunID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('TranscriptSegment') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on TranscriptSegment cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent columns on TranscriptSegment cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgTranscriptSegment_ImmutableOwnership" ON __mj."TranscriptSegment";
CREATE TRIGGER "trgTranscriptSegment_ImmutableOwnership"
BEFORE UPDATE ON __mj."TranscriptSegment"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgTranscriptSegment_ImmutableOwnership_func"();

-- 15. NotetakerSession: immutable ID and OwnerUserID; TranscriptID permits caller-owned initial bind (NULL -> own X)
--     and caller-owned parent-delete detach (own X -> NULL) while rejecting reassignment to a different non-null transcript (F1/B1/N2).
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSession_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_caller_uid TEXT;
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."OwnerUserID" IS NOT DISTINCT FROM OLD."OwnerUserID"
       AND NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('NotetakerSession') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on NotetakerSession cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    IF NEW."OwnerUserID" IS DISTINCT FROM OLD."OwnerUserID"
       OR (OLD."TranscriptID" IS NOT NULL AND NEW."TranscriptID" IS NOT NULL AND NEW."TranscriptID" IS DISTINCT FROM OLD."TranscriptID") THEN
        RAISE EXCEPTION 'Immutable ownership or transcript binding on NotetakerSession cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    v_caller_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));
    IF OLD."TranscriptID" IS NOT NULL AND NEW."TranscriptID" IS NULL THEN
        IF NOT EXISTS (
            SELECT 1
            FROM __mj."Transcript" t
            WHERE t."ID" = OLD."TranscriptID"
              AND LOWER(COALESCE(t."OwnerUserID"::text, '')) = v_caller_uid
        ) THEN
            RAISE EXCEPTION 'TranscriptID on NotetakerSession may only be detached by the owner of the bound Transcript.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    IF OLD."TranscriptID" IS NULL AND NEW."TranscriptID" IS NOT NULL THEN
        IF OLD."OwnerUserID" IS NULL
           OR v_caller_uid = ''
           OR LOWER(OLD."OwnerUserID"::text) <> v_caller_uid
           OR NOT EXISTS (
            SELECT 1
            FROM __mj."Transcript" t
            WHERE t."ID" = NEW."TranscriptID"
              AND LOWER(COALESCE(t."OwnerUserID"::text, '')) = v_caller_uid
        ) THEN
            RAISE EXCEPTION 'TranscriptID on NotetakerSession may only be bound to a Transcript owned by the current user.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerSession_ImmutableOwnership" ON __mj."NotetakerSession";
CREATE TRIGGER "trgNotetakerSession_ImmutableOwnership"
BEFORE UPDATE ON __mj."NotetakerSession"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgNotetakerSession_ImmutableOwnership_func"();

-- 16. NotetakerSessionParticipant: immutable ID, NotetakerSessionID, UserID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSessionParticipant_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('NotetakerSessionParticipant') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on NotetakerSessionParticipant cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on NotetakerSessionParticipant cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerSessionParticipant_ImmutableOwnership" ON __mj."NotetakerSessionParticipant";
CREATE TRIGGER "trgNotetakerSessionParticipant_ImmutableOwnership"
BEFORE UPDATE ON __mj."NotetakerSessionParticipant"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgNotetakerSessionParticipant_ImmutableOwnership_func"();

-- 17. NotetakerRecordingShard: immutable ID, NotetakerSessionID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerRecordingShard_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('NotetakerRecordingShard') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on NotetakerRecordingShard cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column NotetakerSessionID on NotetakerRecordingShard cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerRecordingShard_ImmutableOwnership" ON __mj."NotetakerRecordingShard";
CREATE TRIGGER "trgNotetakerRecordingShard_ImmutableOwnership"
BEFORE UPDATE ON __mj."NotetakerRecordingShard"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgNotetakerRecordingShard_ImmutableOwnership_func"();

-- 18. NotetakerNote: immutable ID, NotetakerSessionID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerNote_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('NotetakerNote') THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on NotetakerNote cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column NotetakerSessionID on NotetakerNote cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerNote_ImmutableOwnership" ON __mj."NotetakerNote";
CREATE TRIGGER "trgNotetakerNote_ImmutableOwnership"
BEFORE UPDATE ON __mj."NotetakerNote"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgNotetakerNote_ImmutableOwnership_func"();

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_user_id"
            ON "__mj"."Conversation" ("UserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LinkedEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_linked_entity_id"
            ON "__mj"."Conversation" ("LinkedEntityID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LinkedRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_linked_record_id"
            ON "__mj"."Conversation" ("LinkedRecordID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DataContextID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_data_context_id"
            ON "__mj"."Conversation" ("DataContextID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EnvironmentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_environment_id"
            ON "__mj"."Conversation" ("EnvironmentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ProjectID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_project_id"
            ON "__mj"."Conversation" ("ProjectID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TestRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_test_run_id"
            ON "__mj"."Conversation" ("TestRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApplicationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_application_id"
            ON "__mj"."Conversation" ("ApplicationID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_default_agent_id"
            ON "__mj"."Conversation" ("DefaultAgentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordingFileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_recording_file_id"
            ON "__mj"."Conversation" ("RecordingFileID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LastConversationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_last_conversation_id"
            ON "__mj"."Conversation" ("LastConversationID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResolvedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_resolved_by_user_id"
            ON "__mj"."Conversation" ("ResolvedByUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_type_id"
            ON "__mj"."Conversation" ("TypeID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_parent_id"
            ON "__mj"."Conversation" ("ParentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Conversation" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."Conversation"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."Conversation" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."Conversation" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Conversation" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."Conversation" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: vwConversations
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Conversations
-----               SCHEMA:      __mj
-----               BASE TABLE:  Conversation
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwConversations"
AS
SELECT
    c.*,
    MJUser_UserID."Name" AS "User",
    MJEntity_LinkedEntityID."Name" AS "LinkedEntity",
    MJDataContext_DataContextID."Name" AS "DataContext",
    MJEnvironment_EnvironmentID."Name" AS "Environment",
    MJProject_ProjectID."Name" AS "Project",
    MJTestRun_TestRunID."Test" AS "TestRun",
    MJApplication_ApplicationID."Name" AS "Application",
    MJAIAgent_DefaultAgentID."Name" AS "DefaultAgent",
    MJFile_RecordingFileID."Name" AS "RecordingFile",
    MJConversation_LastConversationID."Name" AS "LastConversation",
    MJUser_ResolvedByUserID."Name" AS "ResolvedByUser",
    MJConversationType_TypeID."Name" AS "Type",
    MJConversation_ParentID."Name" AS "Parent",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."Conversation" AS c
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "c"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_LinkedEntityID
  ON
    "c"."LinkedEntityID" = MJEntity_LinkedEntityID."ID"
LEFT OUTER JOIN
    "__mj"."DataContext" AS MJDataContext_DataContextID
  ON
    "c"."DataContextID" = MJDataContext_DataContextID."ID"
LEFT OUTER JOIN
    "__mj"."Environment" AS MJEnvironment_EnvironmentID
  ON
    "c"."EnvironmentID" = MJEnvironment_EnvironmentID."ID"
LEFT OUTER JOIN
    "__mj"."Project" AS MJProject_ProjectID
  ON
    "c"."ProjectID" = MJProject_ProjectID."ID"
LEFT OUTER JOIN
    "__mj"."vwTestRuns" AS MJTestRun_TestRunID
  ON
    "c"."TestRunID" = MJTestRun_TestRunID."ID"
LEFT OUTER JOIN
    "__mj"."Application" AS MJApplication_ApplicationID
  ON
    "c"."ApplicationID" = MJApplication_ApplicationID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_DefaultAgentID
  ON
    "c"."DefaultAgentID" = MJAIAgent_DefaultAgentID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_RecordingFileID
  ON
    "c"."RecordingFileID" = MJFile_RecordingFileID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_LastConversationID
  ON
    "c"."LastConversationID" = MJConversation_LastConversationID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ResolvedByUserID
  ON
    "c"."ResolvedByUserID" = MJUser_ResolvedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."ConversationType" AS MJConversationType_TypeID
  ON
    "c"."TypeID" = MJConversationType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_ParentID
  ON
    "c"."ParentID" = MJConversation_ParentID."ID"

LEFT JOIN LATERAL "__mj"."fn_conversation_parent_id_get_hierarchy_meta"(c."ID", c."ParentID") AS hier_ParentID ON true
WHERE
    c."__mj_DeletedAt" IS NULL
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwConversations'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwConversations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwConversations'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwConversations');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwConversations'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwConversations'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwConversations" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwConversations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwConversations'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwConversations');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_Developer";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spCreateConversation
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateConversation"(
    p_id UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_externalid_clear boolean DEFAULT false,
    p_externalid varchar(500) DEFAULT NULL,
    p_name_clear boolean DEFAULT false,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_linkedentityid_clear boolean DEFAULT false,
    p_linkedentityid UUID DEFAULT NULL,
    p_linkedrecordid_clear boolean DEFAULT false,
    p_linkedrecordid varchar(500) DEFAULT NULL,
    p_datacontextid_clear boolean DEFAULT false,
    p_datacontextid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_environmentid UUID DEFAULT NULL,
    p_projectid_clear boolean DEFAULT false,
    p_projectid UUID DEFAULT NULL,
    p_ispinned BOOLEAN DEFAULT NULL,
    p_testrunid_clear boolean DEFAULT false,
    p_testrunid UUID DEFAULT NULL,
    p_applicationscope varchar(20) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_defaultagentid_clear boolean DEFAULT false,
    p_defaultagentid UUID DEFAULT NULL,
    p_additionaldata_clear boolean DEFAULT false,
    p_additionaldata TEXT DEFAULT NULL,
    p_recordingfileid_clear boolean DEFAULT false,
    p_recordingfileid UUID DEFAULT NULL,
    p_egressid_clear boolean DEFAULT false,
    p_egressid varchar(255) DEFAULT NULL,
    p_visitorkey_clear boolean DEFAULT false,
    p_visitorkey varchar(255) DEFAULT NULL,
    p_lastconversationid_clear boolean DEFAULT false,
    p_lastconversationid UUID DEFAULT NULL,
    p_anchortype_clear boolean DEFAULT false,
    p_anchortype varchar(30) DEFAULT NULL,
    p_anchorkey_clear boolean DEFAULT false,
    p_anchorkey varchar(255) DEFAULT NULL,
    p_anchormetadata_clear boolean DEFAULT false,
    p_anchormetadata TEXT DEFAULT NULL,
    p_isresolved BOOLEAN DEFAULT NULL,
    p_resolvedbyuserid_clear boolean DEFAULT false,
    p_resolvedbyuserid UUID DEFAULT NULL,
    p_resolvedat_clear boolean DEFAULT false,
    p_resolvedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwConversations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Conversation"
        (
            "ID",
            "UserID",
                "ExternalID",
                "Name",
                "Description",
                "IsArchived",
                "LinkedEntityID",
                "LinkedRecordID",
                "DataContextID",
                "Status",
                "EnvironmentID",
                "ProjectID",
                "IsPinned",
                "TestRunID",
                "ApplicationScope",
                "ApplicationID",
                "DefaultAgentID",
                "AdditionalData",
                "RecordingFileID",
                "EgressID",
                "VisitorKey",
                "LastConversationID",
                "AnchorType",
                "AnchorKey",
                "AnchorMetadata",
                "IsResolved",
                "ResolvedByUserID",
                "ResolvedAt",
                "TypeID",
                "ParentID"
        )
    VALUES
        (
            v_new_id,
            p_userid,
                CASE WHEN p_externalid_clear = true THEN NULL ELSE COALESCE(p_externalid, NULL) END,
                CASE WHEN p_name_clear = true THEN NULL ELSE COALESCE(p_name, NULL) END,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_isarchived, FALSE),
                CASE WHEN p_linkedentityid_clear = true THEN NULL ELSE COALESCE(p_linkedentityid, NULL) END,
                CASE WHEN p_linkedrecordid_clear = true THEN NULL ELSE COALESCE(p_linkedrecordid, NULL) END,
                CASE WHEN p_datacontextid_clear = true THEN NULL ELSE COALESCE(p_datacontextid, NULL) END,
                COALESCE(p_status, 'Available'),
                CASE WHEN p_environmentid = '00000000-0000-0000-0000-000000000000'::UUID THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE COALESCE(p_environmentid, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN p_projectid_clear = true THEN NULL ELSE COALESCE(p_projectid, NULL) END,
                COALESCE(p_ispinned, FALSE),
                CASE WHEN p_testrunid_clear = true THEN NULL ELSE COALESCE(p_testrunid, NULL) END,
                COALESCE(p_applicationscope, 'Global'),
                CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, NULL) END,
                CASE WHEN p_defaultagentid_clear = true THEN NULL ELSE COALESCE(p_defaultagentid, NULL) END,
                CASE WHEN p_additionaldata_clear = true THEN NULL ELSE COALESCE(p_additionaldata, NULL) END,
                CASE WHEN p_recordingfileid_clear = true THEN NULL ELSE COALESCE(p_recordingfileid, NULL) END,
                CASE WHEN p_egressid_clear = true THEN NULL ELSE COALESCE(p_egressid, NULL) END,
                CASE WHEN p_visitorkey_clear = true THEN NULL ELSE COALESCE(p_visitorkey, NULL) END,
                CASE WHEN p_lastconversationid_clear = true THEN NULL ELSE COALESCE(p_lastconversationid, NULL) END,
                CASE WHEN p_anchortype_clear = true THEN NULL ELSE COALESCE(p_anchortype, NULL) END,
                CASE WHEN p_anchorkey_clear = true THEN NULL ELSE COALESCE(p_anchorkey, NULL) END,
                CASE WHEN p_anchormetadata_clear = true THEN NULL ELSE COALESCE(p_anchormetadata, NULL) END,
                COALESCE(p_isresolved, FALSE),
                CASE WHEN p_resolvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_resolvedbyuserid, NULL) END,
                CASE WHEN p_resolvedat_clear = true THEN NULL ELSE COALESCE(p_resolvedat, NULL) END,
                CASE WHEN p_typeid = '00000000-0000-0000-0000-000000000000'::UUID THEN '7F81FF57-C5A8-464D-B3B4-35A4FCF10717' ELSE COALESCE(p_typeid, '7F81FF57-C5A8-464D-B3B4-35A4FCF10717') END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwConversations"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateConversation" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spUpdateConversation
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateConversation"(
    p_id UUID,
    p_userid UUID DEFAULT NULL,
    p_externalid_clear boolean DEFAULT false,
    p_externalid varchar(500) DEFAULT NULL,
    p_name_clear boolean DEFAULT false,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_linkedentityid_clear boolean DEFAULT false,
    p_linkedentityid UUID DEFAULT NULL,
    p_linkedrecordid_clear boolean DEFAULT false,
    p_linkedrecordid varchar(500) DEFAULT NULL,
    p_datacontextid_clear boolean DEFAULT false,
    p_datacontextid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_environmentid UUID DEFAULT NULL,
    p_projectid_clear boolean DEFAULT false,
    p_projectid UUID DEFAULT NULL,
    p_ispinned BOOLEAN DEFAULT NULL,
    p_testrunid_clear boolean DEFAULT false,
    p_testrunid UUID DEFAULT NULL,
    p_applicationscope varchar(20) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_defaultagentid_clear boolean DEFAULT false,
    p_defaultagentid UUID DEFAULT NULL,
    p_additionaldata_clear boolean DEFAULT false,
    p_additionaldata TEXT DEFAULT NULL,
    p_recordingfileid_clear boolean DEFAULT false,
    p_recordingfileid UUID DEFAULT NULL,
    p_egressid_clear boolean DEFAULT false,
    p_egressid varchar(255) DEFAULT NULL,
    p_visitorkey_clear boolean DEFAULT false,
    p_visitorkey varchar(255) DEFAULT NULL,
    p_lastconversationid_clear boolean DEFAULT false,
    p_lastconversationid UUID DEFAULT NULL,
    p_anchortype_clear boolean DEFAULT false,
    p_anchortype varchar(30) DEFAULT NULL,
    p_anchorkey_clear boolean DEFAULT false,
    p_anchorkey varchar(255) DEFAULT NULL,
    p_anchormetadata_clear boolean DEFAULT false,
    p_anchormetadata TEXT DEFAULT NULL,
    p_isresolved BOOLEAN DEFAULT NULL,
    p_resolvedbyuserid_clear boolean DEFAULT false,
    p_resolvedbyuserid UUID DEFAULT NULL,
    p_resolvedat_clear boolean DEFAULT false,
    p_resolvedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwConversations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Conversation"
    SET
        "UserID" = COALESCE(p_userid, "UserID"),
        "ExternalID" = CASE WHEN p_externalid_clear = true THEN NULL ELSE COALESCE(p_externalid, "ExternalID") END,
        "Name" = CASE WHEN p_name_clear = true THEN NULL ELSE COALESCE(p_name, "Name") END,
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IsArchived" = COALESCE(p_isarchived, "IsArchived"),
        "LinkedEntityID" = CASE WHEN p_linkedentityid_clear = true THEN NULL ELSE COALESCE(p_linkedentityid, "LinkedEntityID") END,
        "LinkedRecordID" = CASE WHEN p_linkedrecordid_clear = true THEN NULL ELSE COALESCE(p_linkedrecordid, "LinkedRecordID") END,
        "DataContextID" = CASE WHEN p_datacontextid_clear = true THEN NULL ELSE COALESCE(p_datacontextid, "DataContextID") END,
        "Status" = COALESCE(p_status, "Status"),
        "EnvironmentID" = COALESCE(p_environmentid, "EnvironmentID"),
        "ProjectID" = CASE WHEN p_projectid_clear = true THEN NULL ELSE COALESCE(p_projectid, "ProjectID") END,
        "IsPinned" = COALESCE(p_ispinned, "IsPinned"),
        "TestRunID" = CASE WHEN p_testrunid_clear = true THEN NULL ELSE COALESCE(p_testrunid, "TestRunID") END,
        "ApplicationScope" = COALESCE(p_applicationscope, "ApplicationScope"),
        "ApplicationID" = CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, "ApplicationID") END,
        "DefaultAgentID" = CASE WHEN p_defaultagentid_clear = true THEN NULL ELSE COALESCE(p_defaultagentid, "DefaultAgentID") END,
        "AdditionalData" = CASE WHEN p_additionaldata_clear = true THEN NULL ELSE COALESCE(p_additionaldata, "AdditionalData") END,
        "RecordingFileID" = CASE WHEN p_recordingfileid_clear = true THEN NULL ELSE COALESCE(p_recordingfileid, "RecordingFileID") END,
        "EgressID" = CASE WHEN p_egressid_clear = true THEN NULL ELSE COALESCE(p_egressid, "EgressID") END,
        "VisitorKey" = CASE WHEN p_visitorkey_clear = true THEN NULL ELSE COALESCE(p_visitorkey, "VisitorKey") END,
        "LastConversationID" = CASE WHEN p_lastconversationid_clear = true THEN NULL ELSE COALESCE(p_lastconversationid, "LastConversationID") END,
        "AnchorType" = CASE WHEN p_anchortype_clear = true THEN NULL ELSE COALESCE(p_anchortype, "AnchorType") END,
        "AnchorKey" = CASE WHEN p_anchorkey_clear = true THEN NULL ELSE COALESCE(p_anchorkey, "AnchorKey") END,
        "AnchorMetadata" = CASE WHEN p_anchormetadata_clear = true THEN NULL ELSE COALESCE(p_anchormetadata, "AnchorMetadata") END,
        "IsResolved" = COALESCE(p_isresolved, "IsResolved"),
        "ResolvedByUserID" = CASE WHEN p_resolvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_resolvedbyuserid, "ResolvedByUserID") END,
        "ResolvedAt" = CASE WHEN p_resolvedat_clear = true THEN NULL ELSE COALESCE(p_resolvedat, "ResolvedAt") END,
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwConversations"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateConversation" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Conversation table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_conversation"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_conversation" ON "__mj"."Conversation";

CREATE TRIGGER "trg_update_conversation"
BEFORE UPDATE ON "__mj"."Conversation"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_conversation"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spDeleteConversation
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteConversation"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN
    UPDATE "__mj"."Conversation"
    SET "__mj_DeletedAt" = NOW()
    WHERE "ID" = p_id
        AND "__mj_DeletedAt" IS NULL;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteConversation" TO "cdp_UI";
