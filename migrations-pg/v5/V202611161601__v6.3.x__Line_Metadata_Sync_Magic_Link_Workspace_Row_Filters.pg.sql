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

-- Line-only metadata sync for lts/5: the metadata half of the #7607 backport (Magic Link Baseline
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
--
-- The last two blocks check every link and both caching settings above and fail the migration if
-- one is missing (for example, a filter row that is not there), so a skipped update cannot pass
-- unnoticed. A permission row that does not exist on this database is skipped by the check.
-- Classified `metadata-migration` (§12): data only, no DDL.
-- PostgreSQL copy of the SQL Server file, written by hand in the shape of this line's metadata syncs.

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
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_b767ab5f62b5, p_CreateRLSFilterID := p_CreateRLSFilterID_b767ab5f62b5, p_UpdateRLSFilterID := p_UpdateRLSFilterID_b767ab5f62b5, p_DeleteRLSFilterID := p_DeleteRLSFilterID_b767ab5f62b5, p_ID := p_ID_b767ab5f62b5);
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
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_685075bafde0, p_CreateRLSFilterID := p_CreateRLSFilterID_685075bafde0, p_UpdateRLSFilterID := p_UpdateRLSFilterID_685075bafde0, p_DeleteRLSFilterID := p_DeleteRLSFilterID_685075bafde0, p_ID := p_ID_685075bafde0);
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
  PERFORM __mj."spUpdateEntityPermission"(p_ReadRLSFilterID := p_ReadRLSFilterID_37d69122717f, p_CreateRLSFilterID := p_CreateRLSFilterID_37d69122717f, p_UpdateRLSFilterID := p_UpdateRLSFilterID_37d69122717f, p_DeleteRLSFilterID := p_DeleteRLSFilterID_37d69122717f, p_ID := p_ID_37d69122717f);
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
  PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_b2eadf473ca5, p_ID := p_ID_b2eadf473ca5);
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
  PERFORM __mj."spUpdateEntity"(p_AllowCaching := p_AllowCaching_9f9aec2774f7, p_ID := p_ID_9f9aec2774f7);
END $mj$;

-- Check: every link above is in place.
DO $mj$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('677F4E7E-9EB6-4335-A2D6-01D759AD79DD'::UUID, 'ReadRLSFilterID', 'Magic Link: Own Rows by UserID'),
      ('677F4E7E-9EB6-4335-A2D6-01D759AD79DD'::UUID, 'CreateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      ('677F4E7E-9EB6-4335-A2D6-01D759AD79DD'::UUID, 'UpdateRLSFilterID', 'Magic Link: Own Rows by UserID'),
      ('677F4E7E-9EB6-4335-A2D6-01D759AD79DD'::UUID, 'DeleteRLSFilterID', 'Magic Link: Own Rows by UserID'),
      ('68F43C79-53AF-43D5-9434-47CBE82C2276'::UUID, 'ReadRLSFilterID', 'Magic Link: Own Workspace Items'),
      ('68F43C79-53AF-43D5-9434-47CBE82C2276'::UUID, 'CreateRLSFilterID', 'Magic Link: Own Workspace Items'),
      ('68F43C79-53AF-43D5-9434-47CBE82C2276'::UUID, 'UpdateRLSFilterID', 'Magic Link: Own Workspace Items'),
      ('68F43C79-53AF-43D5-9434-47CBE82C2276'::UUID, 'DeleteRLSFilterID', 'Magic Link: Own Workspace Items'),
      ('BFD5321D-B170-432F-945B-223A92EA35E2'::UUID, 'ReadRLSFilterID', 'Magic Link: Own Non-Anonymous Rows by UserID'),
      ('BFD5321D-B170-432F-945B-223A92EA35E2'::UUID, 'CreateRLSFilterID', 'Magic Link: Own Non-Anonymous Rows by UserID'),
      ('BFD5321D-B170-432F-945B-223A92EA35E2'::UUID, 'UpdateRLSFilterID', 'Magic Link: Own Non-Anonymous Rows by UserID'),
      ('BFD5321D-B170-432F-945B-223A92EA35E2'::UUID, 'DeleteRLSFilterID', 'Magic Link: Own Non-Anonymous Rows by UserID')
    ) AS x ("PermissionID", "ColumnName", "FilterName")
    INNER JOIN __mj."EntityPermission" ep ON ep."ID" = x."PermissionID"
    LEFT JOIN __mj."RowLevelSecurityFilter" f
      ON f."ID" = CASE x."ColumnName" WHEN 'ReadRLSFilterID' THEN ep."ReadRLSFilterID" WHEN 'CreateRLSFilterID' THEN ep."CreateRLSFilterID" WHEN 'UpdateRLSFilterID' THEN ep."UpdateRLSFilterID" ELSE ep."DeleteRLSFilterID" END
    WHERE f."ID" IS NULL OR LOWER(f."Name") <> LOWER(x."FilterName")
  ) THEN
    RAISE EXCEPTION 'Magic Link Baseline row filter links were not applied: a filter row is missing. See V202611161601__v6.3.x__Line_Metadata_Sync_Magic_Link_Workspace_Row_Filters.';
  END IF;
END $mj$;

-- Check: caching is off for both entities.
DO $mj$
BEGIN
  IF EXISTS (
    SELECT 1 FROM __mj."Entity"
    WHERE "Name" IN ('MJ: Workspace Items', 'MJ: User Favorites') AND "AllowCaching" <> FALSE
  ) THEN
    RAISE EXCEPTION 'Magic Link Baseline caching settings were not applied. See V202611161601__v6.3.x__Line_Metadata_Sync_Magic_Link_Workspace_Row_Filters.';
  END IF;
END $mj$;
