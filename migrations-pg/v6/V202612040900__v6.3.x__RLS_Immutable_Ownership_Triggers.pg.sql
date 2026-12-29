-- =============================================================================
-- Database-Layer Immutable Ownership & Parent-Key Triggers for Sensitive Entities
-- (PostgreSQL counterpart of V202612040900__v6.3.x__RLS_Immutable_Ownership_Triggers.sql)
--
-- Enforces at the database layer that non-System, non-bypass UPDATE statements
-- (including direct raw SQL) cannot reassign ownership or re-parent rows across
-- sensitive entities, and that non-owner updates on field-anchored conversations
-- are restricted strictly to resolution/status fields.
--
-- Pure DDL triggers (no table/column/metadata changes; zero CodeGen drift).
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;

CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_is_bypass_or_system"()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
    SELECT COALESCE(
        (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = current_user),
        FALSE
    )
    OR (
        EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass')
        AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')
    )
    OR (
        'd372ee5d-e56d-472c-b2e7-3d26b81548c1' = ANY(
            string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',')
        )
    );
$fn$;

-- 1. Conversation: immutable UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID
--    plus non-owner field-anchored update restriction (resolution/status columns only).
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

    IF NEW."UserID" IS DISTINCT FROM OLD."UserID"
       OR NEW."TypeID" IS DISTINCT FROM OLD."TypeID"
       OR NEW."AnchorType" IS DISTINCT FROM OLD."AnchorType"
       OR NEW."LinkedEntityID" IS DISTINCT FROM OLD."LinkedEntityID"
       OR NEW."LinkedRecordID" IS DISTINCT FROM OLD."LinkedRecordID"
    THEN
        RAISE EXCEPTION 'Immutable ownership or anchor columns on Conversation cannot be modified.'
            USING ERRCODE = '42501';
    END IF;

    IF OLD."AnchorType" = 'Field' THEN
        v_caller_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));
        IF (
            v_caller_uid <> ''
            OR EXISTS (
                SELECT 1
                FROM pg_catalog.pg_policy p
                JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = '__mj'
                  AND c.relname = 'Conversation'
                  AND p.polname LIKE 'pol_rls_%'
            )
        ) AND LOWER(COALESCE(OLD."UserID"::text, '')) <> v_caller_uid THEN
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

-- 2. ConversationDetail: immutable ConversationID, UserID
CREATE OR REPLACE FUNCTION __mj."trgConversationDetail_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationDetail cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetail_ImmutableOwnership" ON __mj."ConversationDetail";
CREATE TRIGGER "trgConversationDetail_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationDetail"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetail_ImmutableOwnership_func"();

-- 3. ConversationBranch: immutable ConversationID, UserID
CREATE OR REPLACE FUNCTION __mj."trgConversationBranch_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationBranch cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationBranch_ImmutableOwnership" ON __mj."ConversationBranch";
CREATE TRIGGER "trgConversationBranch_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationBranch"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationBranch_ImmutableOwnership_func"();

-- 4. ConversationArtifact: immutable ConversationID
CREATE OR REPLACE FUNCTION __mj."trgConversationArtifact_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationID on ConversationArtifact cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationArtifact_ImmutableOwnership" ON __mj."ConversationArtifact";
CREATE TRIGGER "trgConversationArtifact_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationArtifact"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationArtifact_ImmutableOwnership_func"();

-- 5. ConversationDetailAttachment: immutable ConversationDetailID
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailAttachment_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationDetailID on ConversationDetailAttachment cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailAttachment_ImmutableOwnership" ON __mj."ConversationDetailAttachment";
CREATE TRIGGER "trgConversationDetailAttachment_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationDetailAttachment"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailAttachment_ImmutableOwnership_func"();

-- 6. ConversationDetailArtifact: immutable ConversationDetailID
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailArtifact_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable parent column ConversationDetailID on ConversationDetailArtifact cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailArtifact_ImmutableOwnership" ON __mj."ConversationDetailArtifact";
CREATE TRIGGER "trgConversationDetailArtifact_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationDetailArtifact"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailArtifact_ImmutableOwnership_func"();

-- 7. ConversationDetailRating: immutable ConversationDetailID, UserID
CREATE OR REPLACE FUNCTION __mj."trgConversationDetailRating_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ConversationDetailID" IS NOT DISTINCT FROM OLD."ConversationDetailID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on ConversationDetailRating cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversationDetailRating_ImmutableOwnership" ON __mj."ConversationDetailRating";
CREATE TRIGGER "trgConversationDetailRating_ImmutableOwnership"
BEFORE UPDATE ON __mj."ConversationDetailRating"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgConversationDetailRating_ImmutableOwnership_func"();

-- 8. AIAgentRun: immutable UserID, and ConversationID once set
CREATE OR REPLACE FUNCTION __mj."trgAIAgentRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND (OLD."ConversationID" IS NULL OR NEW."ConversationID" IS NOT DISTINCT FROM OLD."ConversationID") THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on AIAgentRun cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAIAgentRun_ImmutableOwnership" ON __mj."AIAgentRun";
CREATE TRIGGER "trgAIAgentRun_ImmutableOwnership"
BEFORE UPDATE ON __mj."AIAgentRun"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAIAgentRun_ImmutableOwnership_func"();

-- 9. AIAgentRunStep: immutable AgentRunID
CREATE OR REPLACE FUNCTION __mj."trgAIAgentRunStep_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."AgentRunID" IS NOT DISTINCT FROM OLD."AgentRunID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 10. AIPromptRun: immutable UserID
CREATE OR REPLACE FUNCTION __mj."trgAIPromptRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 11. AgentChannelParticipant: immutable AgentChannelID, UserID
CREATE OR REPLACE FUNCTION __mj."trgAgentChannelParticipant_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."AgentChannelID" IS NOT DISTINCT FROM OLD."AgentChannelID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or parent columns on AgentChannelParticipant cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ImmutableOwnership" ON __mj."AgentChannelParticipant";
CREATE TRIGGER "trgAgentChannelParticipant_ImmutableOwnership"
BEFORE UPDATE ON __mj."AgentChannelParticipant"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgAgentChannelParticipant_ImmutableOwnership_func"();

-- 12. Transcript: immutable OwnerUserID
CREATE OR REPLACE FUNCTION __mj."trgTranscript_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."OwnerUserID" IS NOT DISTINCT FROM OLD."OwnerUserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 13. TranscriptionRun: immutable TranscriptID
CREATE OR REPLACE FUNCTION __mj."trgTranscriptionRun_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 14. TranscriptSegment: immutable TranscriptID, TranscriptionRunID
CREATE OR REPLACE FUNCTION __mj."trgTranscriptSegment_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID"
       AND NEW."TranscriptionRunID" IS NOT DISTINCT FROM OLD."TranscriptionRunID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 15. NotetakerSession: immutable OwnerUserID, and TranscriptID once set
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSession_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."OwnerUserID" IS NOT DISTINCT FROM OLD."OwnerUserID"
       AND (OLD."TranscriptID" IS NULL OR NEW."TranscriptID" IS NOT DISTINCT FROM OLD."TranscriptID") THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or transcript binding on NotetakerSession cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerSession_ImmutableOwnership" ON __mj."NotetakerSession";
CREATE TRIGGER "trgNotetakerSession_ImmutableOwnership"
BEFORE UPDATE ON __mj."NotetakerSession"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgNotetakerSession_ImmutableOwnership_func"();

-- 16. NotetakerSessionParticipant: immutable NotetakerSessionID, UserID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSessionParticipant_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 17. NotetakerRecordingShard: immutable NotetakerSessionID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerRecordingShard_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- 18. NotetakerNote: immutable NotetakerSessionID
CREATE OR REPLACE FUNCTION __mj."trgNotetakerNote_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."NotetakerSessionID" IS NOT DISTINCT FROM OLD."NotetakerSessionID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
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

-- Revoke PUBLIC EXECUTE on any pre-existing RLS SECURITY DEFINER helpers immediately on upgrade
-- AND immediately re-grant EXECUTE to mj_rls_bypass, cdp_* roles, and roles holding table DML
-- privileges on the policy's protected table (mirroring PostgreSQLRLSEnforcementDriver), so
-- existing v3 deployments never suffer a permission-denied outage before `mj rls reconcile` runs.
DO $mj_rls_revoke$
DECLARE
    fn_rec RECORD;
    v_grantee RECORD;
    v_has_policy_dep BOOLEAN;
BEGIN
    FOR fn_rec IN
        SELECT p.oid AS fn_oid,
               n.nspname,
               p.proname,
               pg_catalog.pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname LIKE 'fn_rls_%_check'
    LOOP
        EXECUTE format(
            'REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC',
            fn_rec.nspname,
            fn_rec.proname,
            fn_rec.args
        );

        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
            EXECUTE format(
                'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %I',
                fn_rec.nspname,
                fn_rec.proname,
                fn_rec.args,
                'mj_rls_bypass'
            );
        END IF;

        SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_depend dep
            WHERE dep.classid = 'pg_catalog.pg_policy'::regclass
              AND dep.refclassid = 'pg_catalog.pg_proc'::regclass
              AND dep.refobjid = fn_rec.fn_oid
        ) INTO v_has_policy_dep;

        FOR v_grantee IN
            SELECT DISTINCT r.rolname
            FROM pg_catalog.pg_roles r
            WHERE r.rolname NOT LIKE 'pg_%'
              AND (
                  r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
                  OR (
                      v_has_policy_dep
                      AND EXISTS (
                          SELECT 1
                          FROM pg_catalog.pg_policy pol
                          JOIN pg_catalog.pg_depend dep
                            ON dep.classid = 'pg_catalog.pg_policy'::regclass
                           AND dep.objid = pol.oid
                           AND dep.refclassid = 'pg_catalog.pg_proc'::regclass
                           AND dep.refobjid = fn_rec.fn_oid
                          WHERE has_table_privilege(r.oid, pol.polrelid, 'SELECT')
                             OR has_table_privilege(r.oid, pol.polrelid, 'INSERT')
                             OR has_table_privilege(r.oid, pol.polrelid, 'UPDATE')
                             OR has_table_privilege(r.oid, pol.polrelid, 'DELETE')
                      )
                  )
                  OR (
                      NOT v_has_policy_dep
                      AND EXISTS (
                          SELECT 1
                          FROM pg_catalog.pg_policy pol
                          JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid
                          JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
                          WHERE ns.nspname = '__mj'
                            AND pol.polname LIKE 'pol_rls_%'
                            AND (
                                has_table_privilege(r.oid, pol.polrelid, 'SELECT')
                                OR has_table_privilege(r.oid, pol.polrelid, 'INSERT')
                                OR has_table_privilege(r.oid, pol.polrelid, 'UPDATE')
                                OR has_table_privilege(r.oid, pol.polrelid, 'DELETE')
                            )
                      )
                  )
              )
        LOOP
            EXECUTE format(
                'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %I',
                fn_rec.nspname,
                fn_rec.proname,
                fn_rec.args,
                v_grantee.rolname
            );
        END LOOP;
    END LOOP;
END;
$mj_rls_revoke$;
