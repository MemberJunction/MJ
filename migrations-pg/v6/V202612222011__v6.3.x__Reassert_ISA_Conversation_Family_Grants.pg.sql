-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612222011__v6.3.x__Reassert_ISA_Conversation_Family_Grants.sql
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spCreateComment'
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spUpdateComment'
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spDeleteComment'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spCreateFieldSuggestion'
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spUpdateFieldSuggestion'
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spDeleteFieldSuggestion'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('__mj."AgentChannel"') IS NOT NULL THEN
    BEGIN REVOKE DELETE ON __mj."AgentChannel" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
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
    WHERE n.oid = to_regnamespace('__mj') AND p.proname = 'spDeleteAgentChannel'
  LOOP
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
    BEGIN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_Developer", "cdp_Integration"', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;
  END LOOP;
END $$;
