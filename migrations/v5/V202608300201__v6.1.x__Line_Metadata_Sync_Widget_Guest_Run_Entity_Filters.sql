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

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_f6ee8067 UNIQUEIDENTIFIER,
@ID_f6ee8067 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_f6ee8067 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Widget Guest: Own Agent Runs')
  )
SET
  @ID_f6ee8067 = 'F6EE8067-2AA2-4C8F-94A6-0570728B5DF8' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_f6ee8067,
  @ID = @ID_f6ee8067;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_343a55bb UNIQUEIDENTIFIER,
@ID_343a55bb UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_343a55bb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Widget Guest: Own Agent Run Steps')
  )
SET
  @ID_343a55bb = '343A55BB-F236-4800-867D-F0DB37B322E7' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_343a55bb,
  @ID = @ID_343a55bb;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_38382d9b UNIQUEIDENTIFIER,
@ID_38382d9b UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_38382d9b = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Widget Guest: Own Prompt Runs')
  )
SET
  @ID_38382d9b = '38382D9B-174A-469A-A90F-282FDFCD3FD9' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_38382d9b,
  @ID = @ID_38382d9b;

GO

-- Check: every link above is in place.
IF EXISTS (
  SELECT 1
  FROM (VALUES
    ('F6EE8067-2AA2-4C8F-94A6-0570728B5DF8', N'ReadRLSFilterID', N'Widget Guest: Own Agent Runs'),
    ('343A55BB-F236-4800-867D-F0DB37B322E7', N'ReadRLSFilterID', N'Widget Guest: Own Agent Run Steps'),
    ('38382D9B-174A-469A-A90F-282FDFCD3FD9', N'ReadRLSFilterID', N'Widget Guest: Own Prompt Runs')
  ) AS x (PermissionID, ColumnName, FilterName)
  INNER JOIN [${flyway:defaultSchema}].[EntityPermission] ep ON ep.[ID] = x.PermissionID
  LEFT JOIN [${flyway:defaultSchema}].[RowLevelSecurityFilter] f
    ON f.[ID] = CASE x.ColumnName WHEN N'ReadRLSFilterID' THEN ep.[ReadRLSFilterID] ELSE ep.[UpdateRLSFilterID] END
  WHERE f.[ID] IS NULL OR LOWER(f.[Name]) <> LOWER(x.FilterName)
)
  THROW 50000, N'Widget Guest row filter links were not applied: a filter row is missing. See V202608300201__v6.1.x__Line_Metadata_Sync_Widget_Guest_Run_Entity_Filters.', 1;

GO
