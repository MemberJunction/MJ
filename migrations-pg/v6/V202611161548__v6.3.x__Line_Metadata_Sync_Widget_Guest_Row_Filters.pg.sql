-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from SQL Server using TypeScript conversion pipeline
-- ============================================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Schema
--
-- The schema name is emitted UNQUOTED, so PostgreSQL folds it to lowercase. That is deliberate and
-- self-consistent: everything downstream in a converted migration refers to it unquoted too, so
-- both definition and lookup land on the same folded name.
--
-- DOWNSTREAM NOTE for the build engineer: a PostgreSQL database that was populated by an EARLIER
-- converter — one that emitted a quoted, case-preserved name — already holds that mixed-case
-- schema: for a target named MySchema_Name, the quoted "MySchema_Name". Re-converting against
-- that database creates a SECOND, empty schema myschema_name rather than reusing the existing
-- one, because IF NOT EXISTS compares the folded name and finds no match. The repo's own committed
-- migrations-pg files are unaffected (the only quoted CREATE SCHEMAs there are the four pg_dump
-- baselines, which this path does not produce), so this is an open-app / downstream concern, not
-- one for this repo's Flyway history.
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;

-- Ensure backslashes in string literals are treated literally (not as escape sequences)
SET standard_conforming_strings = on;

-- NOTE: Earlier converter versions made INTEGER to BOOLEAN cast implicit by
-- modifying the system catalog so SS-style INSERT INTO bool_col VALUES (1)
-- would work. That modification required pg_catalog write privileges, which
-- managed PG (RDS, Aurora, Cloud SQL, Azure) does not grant. As of v5.30 all
-- bulk INSERTs are emitted with native TRUE/FALSE values directly, so the
-- cast modification is no longer needed. Removed to support managed-PG
-- installs out of the box.


-- ===================== Data (INSERT/UPDATE/DELETE) =====================

-- Line-only metadata sync for lts/6.1: the metadata half of the #6165 backport (security fix in
-- Widget Guest row filters). The backport's V202611161547 seeds the filter rows; the links from the
-- Widget Guest entity permissions to those filters live in
-- metadata/entity-permissions/.entity-permissions.json. On next they reached databases through the
-- release metadata sync (V202611180023), which can't come to the line, and line hosts get metadata
-- only through `mj migrate`. Without this file a host would get the code and the filter rows only.
--
-- WHAT IT UPDATES (6 spUpdateEntityPermission calls, no creates or deletes). Each call passes only
-- the filter columns below; the line's tolerant spUpdateEntityPermission keeps every other column.
--   - F6EE8067 (MJ: AI Agent Runs)                    UpdateRLSFilterID = Widget Guest: Own Agent Runs
--   - 343A55BB (MJ: AI Agent Run Steps)               UpdateRLSFilterID = Widget Guest: Own Agent Run Steps
--   - 38382D9B (MJ: AI Prompt Runs)                   UpdateRLSFilterID = Widget Guest: Own Prompt Runs
--   - 75AC2DF9 (MJ: AI Agent Requests)                Read + UpdateRLSFilterID = Widget Guest: Own Agent Requests
--   - 72B995BE (MJ: Conversation Detail Artifacts)    ReadRLSFilterID = Widget Guest: Own Conversation Detail Artifacts
--   - CFDBE38F (MJ: Conversation Skills)              Read + UpdateRLSFilterID = Widget Guest: Own Conversation Skills
--
-- LINE-ONLY, NOT ON next. The statements are the ones next's V202611180023 sync recorded for these
-- six records, matching the .entity-permissions.json diff of #6165 exactly. Filters are looked up
-- by Name, as the JSON's @lookup does. Re-running sets the same values. The version sits one minute
-- after V202611161547 so that, when a 6.1 database later moves to next, none of next's later
-- migrations sort before an applied version; next's own sync then sets these same values.
-- Classified `metadata-migration` (§12): data only, no DDL.

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_UpdateRLSFilterID_f3ee14142045 UUID;
  p_ID_f3ee14142045 UUID;
BEGIN
  p_UpdateRLSFilterID_f3ee14142045 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Runs')
  );
  p_ID_f3ee14142045 := 'F6EE8067-2AA2-4C8F-94A6-0570728B5DF8';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'UpdateRLSFilterID', p_UpdateRLSFilterID_f3ee14142045,
    'ID', p_ID_f3ee14142045
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_UpdateRLSFilterID := p_UpdateRLSFilterID_f3ee14142045, p_ID := p_ID_f3ee14142045);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_UpdateRLSFilterID_3197e6373139 UUID;
  p_ID_3197e6373139 UUID;
BEGIN
  p_UpdateRLSFilterID_3197e6373139 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Run Steps')
  );
  p_ID_3197e6373139 := '343A55BB-F236-4800-867D-F0DB37B322E7';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'UpdateRLSFilterID', p_UpdateRLSFilterID_3197e6373139,
    'ID', p_ID_3197e6373139
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_UpdateRLSFilterID := p_UpdateRLSFilterID_3197e6373139, p_ID := p_ID_3197e6373139);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_UpdateRLSFilterID_3d31fdd7ae4e UUID;
  p_ID_3d31fdd7ae4e UUID;
BEGIN
  p_UpdateRLSFilterID_3d31fdd7ae4e := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Prompt Runs')
  );
  p_ID_3d31fdd7ae4e := '38382D9B-174A-469A-A90F-282FDFCD3FD9';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'UpdateRLSFilterID', p_UpdateRLSFilterID_3d31fdd7ae4e,
    'ID', p_ID_3d31fdd7ae4e
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_UpdateRLSFilterID := p_UpdateRLSFilterID_3d31fdd7ae4e, p_ID := p_ID_3d31fdd7ae4e);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_d1a28355003c UUID;
  p_UpdateRLSFilterID_d1a28355003c UUID;
  p_ID_d1a28355003c UUID;
BEGIN
  p_ReadRLSFilterID_d1a28355003c := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Requests')
  );
  p_UpdateRLSFilterID_d1a28355003c := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Requests')
  );
  p_ID_d1a28355003c := '75AC2DF9-DE42-40D6-A347-24B9B4480837';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_d1a28355003c,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_d1a28355003c,
    'ID', p_ID_d1a28355003c
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_d1a28355003c, p_UpdateRLSFilterID := p_UpdateRLSFilterID_d1a28355003c, p_ID := p_ID_d1a28355003c);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_4d99a785a7d5 UUID;
  p_ID_4d99a785a7d5 UUID;
BEGIN
  p_ReadRLSFilterID_4d99a785a7d5 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER(
        'Widget Guest: Own Conversation Detail Artifacts'
      )
  );
  p_ID_4d99a785a7d5 := '72B995BE-337F-4907-9DBC-2A924AD2BB68';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_4d99a785a7d5,
    'ID', p_ID_4d99a785a7d5
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_4d99a785a7d5, p_ID := p_ID_4d99a785a7d5);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_e4d54d421ddc UUID;
  p_UpdateRLSFilterID_e4d54d421ddc UUID;
  p_ID_e4d54d421ddc UUID;
BEGIN
  p_ReadRLSFilterID_e4d54d421ddc := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Conversation Skills')
  );
  p_UpdateRLSFilterID_e4d54d421ddc := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Conversation Skills')
  );
  p_ID_e4d54d421ddc := 'CFDBE38F-1222-40B4-82EC-F3EA49F785C8';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_e4d54d421ddc,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_e4d54d421ddc,
    'ID', p_ID_e4d54d421ddc
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_e4d54d421ddc, p_UpdateRLSFilterID := p_UpdateRLSFilterID_e4d54d421ddc, p_ID := p_ID_e4d54d421ddc);
  END IF;
END $mj$;
