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

-- Line-only metadata sync for lts/6.1 and lts/6.2: the metadata half of the #7607 backport (Magic Link Baseline
-- row filters). The seed migration
--   V202611161600__v6.3.x__Magic_Link_Workspace_Row_Filters
-- adds the two new filter rows; the links from the Magic Link Baseline entity permissions to the
-- filters live in metadata/entity-permissions/.entity-permissions.json. On next
-- they reach databases through the release metadata sync, which can't come to the line, and line
-- hosts get metadata only through `mj migrate`.
--
-- WHAT IT UPDATES (3 spUpdateEntityPermission + 2 spUpdateEntity calls, no creates or deletes).
-- Each call passes only the columns below; the line's tolerant procedures keep every other column.
--   - 677F4E7E (MJ: Workspaces)          Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Rows by UserID
--   - 68F43C79 (MJ: Workspace Items)     Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Workspace Items
--   - BFD5321D (MJ: User Favorites)      Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Non-Anonymous Rows by UserID
--   - MJ: Workspace Items              AllowCaching = 0 (spUpdateEntity, entity looked up by Name)
--   - MJ: User Favorites               AllowCaching = 0 (spUpdateEntity, entity looked up by Name)
--
-- LINE-ONLY, NOT ON next. The values match #7607's diff of .entity-permissions.json and
-- metadata/entities/.agent-notes-and-user-metadata-rls-caching.json exactly. Filters and entities
-- are looked up by Name, as the JSON's @lookup does. Re-running sets the same values.
-- The version sits after every migration on the line and before next's next migration
-- (V202611161958), so a line database that later moves to next applies next's migrations in order.
-- Classified `metadata-migration` (§12): data only, no DDL.

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_b767ab5f62b5 UUID;
  p_CreateRLSFilterID_b767ab5f62b5 UUID;
  p_UpdateRLSFilterID_b767ab5f62b5 UUID;
  p_DeleteRLSFilterID_b767ab5f62b5 UUID;
  p_ID_b767ab5f62b5 UUID;
BEGIN
  p_ReadRLSFilterID_b767ab5f62b5 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_CreateRLSFilterID_b767ab5f62b5 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_UpdateRLSFilterID_b767ab5f62b5 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_DeleteRLSFilterID_b767ab5f62b5 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_ID_b767ab5f62b5 := '677F4E7E-9EB6-4335-A2D6-01D759AD79DD';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_b767ab5f62b5,
    'CreateRLSFilterID', p_CreateRLSFilterID_b767ab5f62b5,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_b767ab5f62b5,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_b767ab5f62b5,
    'ID', p_ID_b767ab5f62b5
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_b767ab5f62b5, p_CreateRLSFilterID := p_CreateRLSFilterID_b767ab5f62b5, p_UpdateRLSFilterID := p_UpdateRLSFilterID_b767ab5f62b5, p_DeleteRLSFilterID := p_DeleteRLSFilterID_b767ab5f62b5, p_ID := p_ID_b767ab5f62b5);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_685075bafde0 UUID;
  p_CreateRLSFilterID_685075bafde0 UUID;
  p_UpdateRLSFilterID_685075bafde0 UUID;
  p_DeleteRLSFilterID_685075bafde0 UUID;
  p_ID_685075bafde0 UUID;
BEGIN
  p_ReadRLSFilterID_685075bafde0 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Workspace Items')
  );
  p_CreateRLSFilterID_685075bafde0 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Workspace Items')
  );
  p_UpdateRLSFilterID_685075bafde0 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Workspace Items')
  );
  p_DeleteRLSFilterID_685075bafde0 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Workspace Items')
  );
  p_ID_685075bafde0 := '68F43C79-53AF-43D5-9434-47CBE82C2276';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_685075bafde0,
    'CreateRLSFilterID', p_CreateRLSFilterID_685075bafde0,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_685075bafde0,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_685075bafde0,
    'ID', p_ID_685075bafde0
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_685075bafde0, p_CreateRLSFilterID := p_CreateRLSFilterID_685075bafde0, p_UpdateRLSFilterID := p_UpdateRLSFilterID_685075bafde0, p_DeleteRLSFilterID := p_DeleteRLSFilterID_685075bafde0, p_ID := p_ID_685075bafde0);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_37d69122717f UUID;
  p_CreateRLSFilterID_37d69122717f UUID;
  p_UpdateRLSFilterID_37d69122717f UUID;
  p_DeleteRLSFilterID_37d69122717f UUID;
  p_ID_37d69122717f UUID;
BEGIN
  p_ReadRLSFilterID_37d69122717f := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Non-Anonymous Rows by UserID')
  );
  p_CreateRLSFilterID_37d69122717f := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Non-Anonymous Rows by UserID')
  );
  p_UpdateRLSFilterID_37d69122717f := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Non-Anonymous Rows by UserID')
  );
  p_DeleteRLSFilterID_37d69122717f := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Non-Anonymous Rows by UserID')
  );
  p_ID_37d69122717f := 'BFD5321D-B170-432F-945B-223A92EA35E2';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_37d69122717f,
    'CreateRLSFilterID', p_CreateRLSFilterID_37d69122717f,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_37d69122717f,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_37d69122717f,
    'ID', p_ID_37d69122717f
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_37d69122717f, p_CreateRLSFilterID := p_CreateRLSFilterID_37d69122717f, p_UpdateRLSFilterID := p_UpdateRLSFilterID_37d69122717f, p_DeleteRLSFilterID := p_DeleteRLSFilterID_37d69122717f, p_ID := p_ID_37d69122717f);
  END IF;
END $mj$;

-- Save MJ: Entities (core SP call only)
DO $mj$
DECLARE
  p_AllowCaching_b2eadf473ca5 BOOLEAN;
  p_ID_b2eadf473ca5 UUID;
BEGIN
  p_AllowCaching_b2eadf473ca5 := FALSE;
  p_ID_b2eadf473ca5 := (
    SELECT
      "ID"
    FROM
      __mj."Entity"
    WHERE
      LOWER("Name") = LOWER('MJ: Workspace Items')
  );
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(
    'AllowCaching', p_AllowCaching_b2eadf473ca5,
    'ID', p_ID_b2eadf473ca5
  ));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_b2eadf473ca5, p_ID := p_ID_b2eadf473ca5);
  END IF;
END $mj$;

-- Save MJ: Entities (core SP call only)
DO $mj$
DECLARE
  p_AllowCaching_9f9aec2774f7 BOOLEAN;
  p_ID_9f9aec2774f7 UUID;
BEGIN
  p_AllowCaching_9f9aec2774f7 := FALSE;
  p_ID_9f9aec2774f7 := (
    SELECT
      "ID"
    FROM
      __mj."Entity"
    WHERE
      LOWER("Name") = LOWER('MJ: User Favorites')
  );
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(
    'AllowCaching', p_AllowCaching_9f9aec2774f7,
    'ID', p_ID_9f9aec2774f7
  ));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_9f9aec2774f7, p_ID := p_ID_9f9aec2774f7);
  END IF;
END $mj$;
