-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerRecordingShard"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerRecordingShard" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerRecordingShard" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerRecordingShards"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerRecordingShards" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerRecordingShards" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerRecordingShard'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerRecordingShard'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerRecordingShard'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."UserConnectedAccountToken"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccountToken" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccountToken" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwUserConnectedAccountTokens"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccountTokens" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccountTokens" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateUserConnectedAccountToken'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateUserConnectedAccountToken'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteUserConnectedAccountToken'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."CommunicationSubscription"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."CommunicationSubscription" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."CommunicationSubscription" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwCommunicationSubscriptions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwCommunicationSubscriptions" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwCommunicationSubscriptions" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateCommunicationSubscription'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateCommunicationSubscription'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteCommunicationSubscription'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."Conversation"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Conversation" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Conversation" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversations"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversations" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversations" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversations" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversations" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversation'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversation'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversation'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationDetail"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetail" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetail" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationDetails"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetails" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetails" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationDetails" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationDetails" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationDetail'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationDetail'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationDetail'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationDetailAttachment"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailAttachment" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailAttachment" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationDetailAttachments"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailAttachments" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailAttachments" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationDetailAttachments" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationDetailAttachments" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationDetailAttachment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationDetailAttachment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationDetailAttachment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationDetailArtifact"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailArtifact" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailArtifact" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationDetailArtifacts"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailArtifacts" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailArtifacts" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationDetailArtifacts" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationDetailArtifacts" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationDetailArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationDetailArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationDetailArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationArtifact"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationArtifact" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationArtifact" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationArtifacts"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationArtifacts" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationArtifacts" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationArtifacts" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationArtifacts" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationArtifact'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationBranch"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationBranch" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationBranch" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationBranches"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationBranches" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationBranches" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationBranches" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationBranches" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationBranch'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationBranch'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationBranch'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."Transcript"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Transcript" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Transcript" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwTranscripts"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscripts" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscripts" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwTranscripts" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwTranscripts" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateTranscript'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTranscript'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteTranscript'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerTemplate"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerTemplate" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerTemplate" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerTemplates"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerTemplates" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerTemplates" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwNotetakerTemplates" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwNotetakerTemplates" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerTemplate'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerTemplate'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerTemplate'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerSession"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerSession" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerSession" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerSessions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessions" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessions" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwNotetakerSessions" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerSession'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerSession'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerSession'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerSessionParticipant"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerSessionParticipant" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerSessionParticipant" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerSessionParticipants"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessionParticipants" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessionParticipants" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwNotetakerSessionParticipants" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwNotetakerSessionParticipants" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerSessionParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerSessionParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerSessionParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerNote"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerNote" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerNote" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerNotes"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerNotes" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerNotes" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwNotetakerNotes" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwNotetakerNotes" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerNote'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerNote'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerNote'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."UserConnectedAccount"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccount" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccount" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwUserConnectedAccounts"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccounts" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccounts" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccounts" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwUserConnectedAccounts" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateUserConnectedAccount'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateUserConnectedAccount'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteUserConnectedAccount'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."UserConnectedAccountBinding"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccountBinding" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserConnectedAccountBinding" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwUserConnectedAccountBindings"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccountBindings" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccountBindings" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwUserConnectedAccountBindings" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwUserConnectedAccountBindings" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateUserConnectedAccountBinding'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateUserConnectedAccountBinding'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteUserConnectedAccountBinding'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIAgentUserPolicyCommunicationChannel"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentUserPolicyCommunicationChannel" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentUserPolicyCommunicationChannel" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIAgentUserPolicyCommunicationChannels"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicyCommunicationChannels" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicyCommunicationChannels" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicyCommunicationChannels" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIAgentUserPolicyCommunicationChannels" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIAgentUserPolicyCommunicationChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentUserPolicyCommunicationChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIAgentUserPolicyCommunicationChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."UserWorkSurfacePreference"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserWorkSurfacePreference" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."UserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwUserWorkSurfacePreferences"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserWorkSurfacePreferences" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwUserWorkSurfacePreferences" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwUserWorkSurfacePreferences" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwUserWorkSurfacePreferences" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateUserWorkSurfacePreference'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateUserWorkSurfacePreference'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteUserWorkSurfacePreference'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationDetailRating"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailRating" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."ConversationDetailRating" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationDetailRating" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationDetailRatings"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailRatings" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationDetailRatings" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationDetailRatings" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationDetailRatings" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationDetailRating'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationDetailRating'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationDetailRating'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."ConversationSkill"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationSkill" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."ConversationSkill" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."ConversationSkill" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwConversationSkills"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationSkills" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwConversationSkills" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwConversationSkills" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwConversationSkills" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateConversationSkill'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateConversationSkill'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteConversationSkill'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."Comment"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Comment" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."Comment" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."Comment" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwComments"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwComments" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwComments" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwComments" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwComments" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateComment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateComment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteComment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."FieldSuggestion"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."FieldSuggestion" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."FieldSuggestion" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."FieldSuggestion" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwFieldSuggestions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwFieldSuggestions" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwFieldSuggestions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwFieldSuggestions" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwFieldSuggestions" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateFieldSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateFieldSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteFieldSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."TranscriptionRun"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."TranscriptionRun" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."TranscriptionRun" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."TranscriptionRun" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwTranscriptionRuns"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscriptionRuns" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscriptionRuns" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwTranscriptionRuns" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwTranscriptionRuns" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateTranscriptionRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTranscriptionRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteTranscriptionRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIAgentUserPolicy"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentUserPolicy" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AIAgentUserPolicy" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIAgentUserPolicies"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicies" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicies" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicies" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIAgentUserPolicies" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIAgentUserPolicy'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentUserPolicy'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIAgentUserPolicy'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIAgentSuggestion"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentSuggestion" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AIAgentSuggestion" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentSuggestion" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIAgentSuggestions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentSuggestions" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentSuggestions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIAgentSuggestions" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIAgentSuggestions" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIAgentSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIAgentSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."TranscriptSegment"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."TranscriptSegment" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, DELETE ON __mj."TranscriptSegment" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."TranscriptSegment" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwTranscriptSegments"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscriptSegments" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwTranscriptSegments" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwTranscriptSegments" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwTranscriptSegments" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateTranscriptSegment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTranscriptSegment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteTranscriptSegment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."WorkActivity"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."WorkActivity" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT ON __mj."WorkActivity" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."WorkActivity" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwWorkActivities"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwWorkActivities" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwWorkActivities" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwWorkActivities" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwWorkActivities" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateWorkActivity'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateWorkActivity'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteWorkActivity'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIPromptRun"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIPromptRun" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AIPromptRun" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIPromptRuns"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIPromptRuns" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIPromptRuns" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIPromptRuns" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIPromptRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIPromptRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIPromptRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIAgentRun"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentRun" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AIAgentRun" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIAgentRuns"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentRuns" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIAgentRuns" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIAgentRuns" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIAgentRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIAgentRun'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AIAgentRunStep"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AIAgentRunStep" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AIAgentRunStep" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAIAgentRunSteps"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentRunSteps" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAIAgentRunSteps" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAIAgentRunSteps" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAIAgentRunStep'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentRunStep'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAIAgentRunStep'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AgentChannel"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AgentChannel" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AgentChannel" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAgentChannels"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAgentChannels" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAgentChannels" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAgentChannels" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAgentChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAgentChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAgentChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AgentChannelParticipant"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."AgentChannelParticipant" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."AgentChannelParticipant" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwAgentChannelParticipants"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAgentChannelParticipants" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwAgentChannelParticipants" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwAgentChannelParticipants" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateAgentChannelParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAgentChannelParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteAgentChannelParticipant'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."NotetakerType"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."NotetakerType" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."NotetakerType" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerTypes"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwNotetakerTypes" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwNotetakerTypes" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwNotetakerTypes" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateNotetakerType'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateNotetakerType'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteNotetakerType'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."MeetingProvider"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."MeetingProvider" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."MeetingProvider" FROM "cdp_UI", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE DELETE ON __mj."MeetingProvider" FROM "cdp_Developer"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."vwMeetingProviders"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwMeetingProviders" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON __mj."vwMeetingProviders" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON __mj."vwMeetingProviders" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spCreateMeetingProvider'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_Developer"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spUpdateMeetingProvider'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_Developer"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj' AND p.proname = 'spDeleteMeetingProvider'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;
