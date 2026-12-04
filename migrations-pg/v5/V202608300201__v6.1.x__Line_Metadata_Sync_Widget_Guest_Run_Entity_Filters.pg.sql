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

-- Line-only metadata sync for lts/5: the metadata half of the #3885 backport (security fix in
-- Widget Guest row-level security). V202608300200 seeds the filter rows; the links from the Widget Guest
-- entity permissions to those filters live in metadata/entity-permissions/.entity-permissions.json.
-- Line hosts get metadata only through `mj migrate`, so this file carries those links.
--
-- WHAT IT UPDATES (3 spUpdateEntityPermission calls, 3 filter links, no creates or deletes).
-- Each call passes only the filter columns below; the tolerant spUpdateEntityPermission keeps every
-- other column. Filters are looked up by Name, as the JSON's @lookup does. Re-running sets the same values.
--   - F6EE8067 (MJ: AI Agent Runs): ReadRLSFilterID = Widget Guest: Own Agent Runs
--   - 343A55BB (MJ: AI Agent Run Steps): ReadRLSFilterID = Widget Guest: Own Agent Run Steps
--   - 38382D9B (MJ: AI Prompt Runs): ReadRLSFilterID = Widget Guest: Own Prompt Runs
--
-- The last block checks every link above and fails the migration if one is missing (for example,
-- a filter row that is not there), so a skipped link cannot pass unnoticed.
-- A permission row that does not exist on this database is skipped by the check.
--
-- LINE-ONLY, NOT ON next. Versioned after its seed migration, under an unused version.
-- Classified `metadata-migration` (§12): data only, no DDL.
-- PostgreSQL copy of the SQL Server file, written by hand in the shape of this line's metadata syncs.

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_f6ee8067 UUID;
  p_ID_f6ee8067 UUID;
BEGIN
  p_ReadRLSFilterID_f6ee8067 := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Runs')
  );
  p_ID_f6ee8067 := 'F6EE8067-2AA2-4C8F-94A6-0570728B5DF8';
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_f6ee8067, p_ID := p_ID_f6ee8067);
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_343a55bb UUID;
  p_ID_343a55bb UUID;
BEGIN
  p_ReadRLSFilterID_343a55bb := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Agent Run Steps')
  );
  p_ID_343a55bb := '343A55BB-F236-4800-867D-F0DB37B322E7';
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_343a55bb, p_ID := p_ID_343a55bb);
END $mj$;

-- Save MJ: Entity Permissions (core SP call only)
DO $mj$
DECLARE
  p_ReadRLSFilterID_38382d9b UUID;
  p_ID_38382d9b UUID;
BEGIN
  p_ReadRLSFilterID_38382d9b := (
    SELECT
      "ID"
    FROM
      __mj."RowLevelSecurityFilter"
    WHERE
      LOWER("Name") = LOWER('Widget Guest: Own Prompt Runs')
  );
  p_ID_38382d9b := '38382D9B-174A-469A-A90F-282FDFCD3FD9';
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_38382d9b, p_ID := p_ID_38382d9b);
END $mj$;

-- Check: every link above is in place.
DO $mj$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('F6EE8067-2AA2-4C8F-94A6-0570728B5DF8'::UUID, 'ReadRLSFilterID', 'Widget Guest: Own Agent Runs'),
      ('343A55BB-F236-4800-867D-F0DB37B322E7'::UUID, 'ReadRLSFilterID', 'Widget Guest: Own Agent Run Steps'),
      ('38382D9B-174A-469A-A90F-282FDFCD3FD9'::UUID, 'ReadRLSFilterID', 'Widget Guest: Own Prompt Runs')
    ) AS x ("PermissionID", "ColumnName", "FilterName")
    INNER JOIN __mj."EntityPermission" ep ON ep."ID" = x."PermissionID"
    LEFT JOIN __mj."RowLevelSecurityFilter" f
      ON f."ID" = CASE x."ColumnName" WHEN 'ReadRLSFilterID' THEN ep."ReadRLSFilterID" ELSE ep."UpdateRLSFilterID" END
    WHERE f."ID" IS NULL OR LOWER(f."Name") <> LOWER(x."FilterName")
  ) THEN
    RAISE EXCEPTION 'Widget Guest row filter links were not applied: a filter row is missing. See V202608300201__v6.1.x__Line_Metadata_Sync_Widget_Guest_Run_Entity_Filters.';
  END IF;
END $mj$;
