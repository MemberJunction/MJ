-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from SQL Server using TypeScript conversion pipeline
-- ============================================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Schema
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;

-- Ensure backslashes in string literals are treated literally (not as escape sequences)
SET standard_conforming_strings = on;


-- ===================== Data (INSERT/UPDATE/DELETE) =====================

-- Line-only metadata sync for lts/6.1 and lts/6.2: the Magic Link Baseline part of #7329. Magic-link
-- sessions see and change only their own user settings, record-view history and notification
-- preferences. The links from the Magic Link Baseline entity permissions to the filter live in
-- metadata/entity-permissions/.entity-permissions.json, and the caching settings in
-- metadata/entities/.phase1-sensitive-rls-caching.json. On next they reach databases through the
-- release metadata sync, which can't come to the line, and line hosts get metadata only through
-- `mj migrate`. The filter row itself is already seeded on the line (V202606071200 and the baseline).
--
-- WHAT IT UPDATES (3 spUpdateEntityPermission + 2 spUpdateEntity calls, no creates or deletes).
-- Each call passes only the columns below; the line's tolerant procedures keep every other column.
--   - E658EA96 (MJ: User Settings)                  Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Rows by UserID
--   - B48D8799 (MJ: User Record Logs)               Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Rows by UserID
--   - F8388976 (MJ: User Notification Preferences)  Read + Create + Update + DeleteRLSFilterID = Magic Link: Own Rows by UserID
--   - MJ: User Settings                  AllowCaching = 0 (spUpdateEntity, entity looked up by Name)
--   - MJ: User Notification Preferences  AllowCaching = 0 (spUpdateEntity, entity looked up by Name)
--
-- LINE-ONLY, NOT ON next. The values match #7329's diff of .entity-permissions.json for these three
-- records and its .phase1-sensitive-rls-caching.json records for these two entities exactly. The
-- filter and entities are looked up by Name, as the JSON's @lookup does; permissions by ID.
-- Re-running sets the same values. The version sits after every migration on the line (and after
-- V202611161601) and before next's next migration (V202611161958), so a line database that later
-- moves to next applies next's migrations in order.
--
-- The last two blocks check every link and both caching settings above and fail the migration if
-- one is missing (for example, a filter row that is not there), so a skipped update cannot pass
-- unnoticed. A permission row that does not exist on this database is skipped by the check.
-- Classified `metadata-migration` (§12): data only, no DDL.
-- PostgreSQL copy of the SQL Server file, written by hand in the shape of this line's metadata syncs.

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_3f1c9a7d2b6e UUID;
  p_CreateRLSFilterID_3f1c9a7d2b6e UUID;
  p_UpdateRLSFilterID_3f1c9a7d2b6e UUID;
  p_DeleteRLSFilterID_3f1c9a7d2b6e UUID;
  p_ID_3f1c9a7d2b6e UUID;
BEGIN
  p_ReadRLSFilterID_3f1c9a7d2b6e := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_CreateRLSFilterID_3f1c9a7d2b6e := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_UpdateRLSFilterID_3f1c9a7d2b6e := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_DeleteRLSFilterID_3f1c9a7d2b6e := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_ID_3f1c9a7d2b6e := CAST('E658EA96-64F8-473E-9EBC-0EE92672237A' AS uuid);
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_3f1c9a7d2b6e,
    'CreateRLSFilterID', p_CreateRLSFilterID_3f1c9a7d2b6e,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_3f1c9a7d2b6e,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_3f1c9a7d2b6e,
    'ID', p_ID_3f1c9a7d2b6e
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_3f1c9a7d2b6e, p_CreateRLSFilterID := p_CreateRLSFilterID_3f1c9a7d2b6e, p_UpdateRLSFilterID := p_UpdateRLSFilterID_3f1c9a7d2b6e, p_DeleteRLSFilterID := p_DeleteRLSFilterID_3f1c9a7d2b6e, p_ID := p_ID_3f1c9a7d2b6e);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_8d24e05b71ca UUID;
  p_CreateRLSFilterID_8d24e05b71ca UUID;
  p_UpdateRLSFilterID_8d24e05b71ca UUID;
  p_DeleteRLSFilterID_8d24e05b71ca UUID;
  p_ID_8d24e05b71ca UUID;
BEGIN
  p_ReadRLSFilterID_8d24e05b71ca := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_CreateRLSFilterID_8d24e05b71ca := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_UpdateRLSFilterID_8d24e05b71ca := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_DeleteRLSFilterID_8d24e05b71ca := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_ID_8d24e05b71ca := CAST('B48D8799-C03E-43CA-ADD6-BB77C160B31A' AS uuid);
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_8d24e05b71ca,
    'CreateRLSFilterID', p_CreateRLSFilterID_8d24e05b71ca,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_8d24e05b71ca,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_8d24e05b71ca,
    'ID', p_ID_8d24e05b71ca
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_8d24e05b71ca, p_CreateRLSFilterID := p_CreateRLSFilterID_8d24e05b71ca, p_UpdateRLSFilterID := p_UpdateRLSFilterID_8d24e05b71ca, p_DeleteRLSFilterID := p_DeleteRLSFilterID_8d24e05b71ca, p_ID := p_ID_8d24e05b71ca);
  END IF;
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_c6a91f3e4d08 UUID;
  p_CreateRLSFilterID_c6a91f3e4d08 UUID;
  p_UpdateRLSFilterID_c6a91f3e4d08 UUID;
  p_DeleteRLSFilterID_c6a91f3e4d08 UUID;
  p_ID_c6a91f3e4d08 UUID;
BEGIN
  p_ReadRLSFilterID_c6a91f3e4d08 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_CreateRLSFilterID_c6a91f3e4d08 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_UpdateRLSFilterID_c6a91f3e4d08 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_DeleteRLSFilterID_c6a91f3e4d08 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Magic Link: Own Rows by UserID')
  );
  p_ID_c6a91f3e4d08 := CAST('F8388976-E46E-4710-95AA-28C63D66B16E' AS uuid);
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityPermission'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityPermission"(p_data := jsonb_build_object(
    'ReadRLSFilterID', p_ReadRLSFilterID_c6a91f3e4d08,
    'CreateRLSFilterID', p_CreateRLSFilterID_c6a91f3e4d08,
    'UpdateRLSFilterID', p_UpdateRLSFilterID_c6a91f3e4d08,
    'DeleteRLSFilterID', p_DeleteRLSFilterID_c6a91f3e4d08,
    'ID', p_ID_c6a91f3e4d08
  ));
  ELSE
    PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_c6a91f3e4d08, p_CreateRLSFilterID := p_CreateRLSFilterID_c6a91f3e4d08, p_UpdateRLSFilterID := p_UpdateRLSFilterID_c6a91f3e4d08, p_DeleteRLSFilterID := p_DeleteRLSFilterID_c6a91f3e4d08, p_ID := p_ID_c6a91f3e4d08);
  END IF;
END $mj$;

-- Save MJ: Entities (core SP call only)
DO $mj$
DECLARE
  p_AllowCaching_5e0b7c2a19d4 BOOLEAN;
  p_ID_5e0b7c2a19d4 UUID;
BEGIN
  p_AllowCaching_5e0b7c2a19d4 := FALSE;
  p_ID_5e0b7c2a19d4 := (
    SELECT
      "ID"
    FROM
      __mj."Entity"
    WHERE
      LOWER("Name") = LOWER('MJ: User Settings')
  );
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(
    'AllowCaching', p_AllowCaching_5e0b7c2a19d4,
    'ID', p_ID_5e0b7c2a19d4
  ));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_5e0b7c2a19d4, p_ID := p_ID_5e0b7c2a19d4);
  END IF;
END $mj$;

-- Save MJ: Entities (core SP call only)
DO $mj$
DECLARE
  p_AllowCaching_a47d3e8f60b1 BOOLEAN;
  p_ID_a47d3e8f60b1 UUID;
BEGIN
  p_AllowCaching_a47d3e8f60b1 := FALSE;
  p_ID_a47d3e8f60b1 := (
    SELECT
      "ID"
    FROM
      __mj."Entity"
    WHERE
      LOWER("Name") = LOWER('MJ: User Notification Preferences')
  );
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntity'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntity"(p_data := jsonb_build_object(
    'AllowCaching', p_AllowCaching_a47d3e8f60b1,
    'ID', p_ID_a47d3e8f60b1
  ));
  ELSE
    PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_a47d3e8f60b1, p_ID := p_ID_a47d3e8f60b1);
  END IF;
END $mj$;

-- Check: every link above is in place.
DO $mj$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      (CAST('E658EA96-64F8-473E-9EBC-0EE92672237A' AS uuid), 'ReadRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('E658EA96-64F8-473E-9EBC-0EE92672237A' AS uuid), 'CreateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('E658EA96-64F8-473E-9EBC-0EE92672237A' AS uuid), 'UpdateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('E658EA96-64F8-473E-9EBC-0EE92672237A' AS uuid), 'DeleteRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('B48D8799-C03E-43CA-ADD6-BB77C160B31A' AS uuid), 'ReadRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('B48D8799-C03E-43CA-ADD6-BB77C160B31A' AS uuid), 'CreateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('B48D8799-C03E-43CA-ADD6-BB77C160B31A' AS uuid), 'UpdateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('B48D8799-C03E-43CA-ADD6-BB77C160B31A' AS uuid), 'DeleteRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('F8388976-E46E-4710-95AA-28C63D66B16E' AS uuid), 'ReadRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('F8388976-E46E-4710-95AA-28C63D66B16E' AS uuid), 'CreateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('F8388976-E46E-4710-95AA-28C63D66B16E' AS uuid), 'UpdateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      (CAST('F8388976-E46E-4710-95AA-28C63D66B16E' AS uuid), 'DeleteRLSFilterID', 'Magic Link: Own Rows by UserID')
    ) AS x ("PermissionID", "ColumnName", "FilterName")
    INNER JOIN __mj."EntityPermission" ep ON ep."ID" = x."PermissionID"
    LEFT JOIN __mj."RowLevelSecurityFilter" f
      ON f."ID" = CASE x."ColumnName" WHEN 'ReadRLSFilterID' THEN ep."ReadRLSFilterID" WHEN 'CreateRLSFilterID' THEN ep."CreateRLSFilterID" WHEN 'UpdateRLSFilterID' THEN ep."UpdateRLSFilterID" ELSE ep."DeleteRLSFilterID" END
    WHERE f."ID" IS NULL OR LOWER(f."Name") <> LOWER(x."FilterName")
  ) THEN
    RAISE EXCEPTION 'Magic Link Baseline row filter links were not applied: a filter row is missing. See V202611161602__v6.3.x__Line_Metadata_Sync_Magic_Link_User_Records.';
  END IF;
END $mj$;

-- Check: caching is off for both entities.
DO $mj$
BEGIN
  IF EXISTS (
    SELECT 1 FROM __mj."Entity"
    WHERE "Name" IN ('MJ: User Settings', 'MJ: User Notification Preferences') AND "AllowCaching" <> FALSE
  ) THEN
    RAISE EXCEPTION 'Magic Link Baseline caching settings were not applied. See V202611161602__v6.3.x__Line_Metadata_Sync_Magic_Link_User_Records.';
  END IF;
END $mj$;
