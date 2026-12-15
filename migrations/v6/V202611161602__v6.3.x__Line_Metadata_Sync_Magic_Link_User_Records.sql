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

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_3f1c9a7d2b6e UNIQUEIDENTIFIER,
@CreateRLSFilterID_3f1c9a7d2b6e UNIQUEIDENTIFIER,
@UpdateRLSFilterID_3f1c9a7d2b6e UNIQUEIDENTIFIER,
@DeleteRLSFilterID_3f1c9a7d2b6e UNIQUEIDENTIFIER,
@ID_3f1c9a7d2b6e UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_3f1c9a7d2b6e = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @CreateRLSFilterID_3f1c9a7d2b6e = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @UpdateRLSFilterID_3f1c9a7d2b6e = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @DeleteRLSFilterID_3f1c9a7d2b6e = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @ID_3f1c9a7d2b6e = 'E658EA96-64F8-473E-9EBC-0EE92672237A' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_3f1c9a7d2b6e,
  @CreateRLSFilterID = @CreateRLSFilterID_3f1c9a7d2b6e,
  @UpdateRLSFilterID = @UpdateRLSFilterID_3f1c9a7d2b6e,
  @DeleteRLSFilterID = @DeleteRLSFilterID_3f1c9a7d2b6e,
  @ID = @ID_3f1c9a7d2b6e;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_8d24e05b71ca UNIQUEIDENTIFIER,
@CreateRLSFilterID_8d24e05b71ca UNIQUEIDENTIFIER,
@UpdateRLSFilterID_8d24e05b71ca UNIQUEIDENTIFIER,
@DeleteRLSFilterID_8d24e05b71ca UNIQUEIDENTIFIER,
@ID_8d24e05b71ca UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_8d24e05b71ca = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @CreateRLSFilterID_8d24e05b71ca = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @UpdateRLSFilterID_8d24e05b71ca = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @DeleteRLSFilterID_8d24e05b71ca = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @ID_8d24e05b71ca = 'B48D8799-C03E-43CA-ADD6-BB77C160B31A' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_8d24e05b71ca,
  @CreateRLSFilterID = @CreateRLSFilterID_8d24e05b71ca,
  @UpdateRLSFilterID = @UpdateRLSFilterID_8d24e05b71ca,
  @DeleteRLSFilterID = @DeleteRLSFilterID_8d24e05b71ca,
  @ID = @ID_8d24e05b71ca;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_c6a91f3e4d08 UNIQUEIDENTIFIER,
@CreateRLSFilterID_c6a91f3e4d08 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_c6a91f3e4d08 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_c6a91f3e4d08 UNIQUEIDENTIFIER,
@ID_c6a91f3e4d08 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_c6a91f3e4d08 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @CreateRLSFilterID_c6a91f3e4d08 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @UpdateRLSFilterID_c6a91f3e4d08 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @DeleteRLSFilterID_c6a91f3e4d08 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @ID_c6a91f3e4d08 = 'F8388976-E46E-4710-95AA-28C63D66B16E' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_c6a91f3e4d08,
  @CreateRLSFilterID = @CreateRLSFilterID_c6a91f3e4d08,
  @UpdateRLSFilterID = @UpdateRLSFilterID_c6a91f3e4d08,
  @DeleteRLSFilterID = @DeleteRLSFilterID_c6a91f3e4d08,
  @ID = @ID_c6a91f3e4d08;

GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_5e0b7c2a19d4 BIT,
@ID_5e0b7c2a19d4 UNIQUEIDENTIFIER
SET
  @AllowCaching_5e0b7c2a19d4 = 0
SET
  @ID_5e0b7c2a19d4 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: User Settings')
  ) EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_5e0b7c2a19d4,
  @ID = @ID_5e0b7c2a19d4;

GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_a47d3e8f60b1 BIT,
@ID_a47d3e8f60b1 UNIQUEIDENTIFIER
SET
  @AllowCaching_a47d3e8f60b1 = 0
SET
  @ID_a47d3e8f60b1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: User Notification Preferences')
  ) EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_a47d3e8f60b1,
  @ID = @ID_a47d3e8f60b1;

GO

-- Check: every link above is in place.
IF EXISTS (
  SELECT 1
  FROM (VALUES
    ('E658EA96-64F8-473E-9EBC-0EE92672237A', N'ReadRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('E658EA96-64F8-473E-9EBC-0EE92672237A', N'CreateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('E658EA96-64F8-473E-9EBC-0EE92672237A', N'UpdateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('E658EA96-64F8-473E-9EBC-0EE92672237A', N'DeleteRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('B48D8799-C03E-43CA-ADD6-BB77C160B31A', N'ReadRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('B48D8799-C03E-43CA-ADD6-BB77C160B31A', N'CreateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('B48D8799-C03E-43CA-ADD6-BB77C160B31A', N'UpdateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('B48D8799-C03E-43CA-ADD6-BB77C160B31A', N'DeleteRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('F8388976-E46E-4710-95AA-28C63D66B16E', N'ReadRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('F8388976-E46E-4710-95AA-28C63D66B16E', N'CreateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('F8388976-E46E-4710-95AA-28C63D66B16E', N'UpdateRLSFilterID', N'Magic Link: Own Rows by UserID'),
    ('F8388976-E46E-4710-95AA-28C63D66B16E', N'DeleteRLSFilterID', N'Magic Link: Own Rows by UserID')
  ) AS x (PermissionID, ColumnName, FilterName)
  INNER JOIN [${flyway:defaultSchema}].[EntityPermission] ep ON ep.[ID] = x.PermissionID
  LEFT JOIN [${flyway:defaultSchema}].[RowLevelSecurityFilter] f
    ON f.[ID] = CASE x.ColumnName WHEN N'ReadRLSFilterID' THEN ep.[ReadRLSFilterID] WHEN N'CreateRLSFilterID' THEN ep.[CreateRLSFilterID] WHEN N'UpdateRLSFilterID' THEN ep.[UpdateRLSFilterID] ELSE ep.[DeleteRLSFilterID] END
  WHERE f.[ID] IS NULL OR LOWER(f.[Name]) <> LOWER(x.FilterName)
)
  THROW 50000, N'Magic Link Baseline row filter links were not applied: a filter row is missing. See V202611161602__v6.3.x__Line_Metadata_Sync_Magic_Link_User_Records.', 1;

GO

-- Check: caching is off for both entities.
IF EXISTS (
  SELECT 1 FROM [${flyway:defaultSchema}].[Entity]
  WHERE [Name] IN (N'MJ: User Settings', N'MJ: User Notification Preferences') AND [AllowCaching] <> 0
)
  THROW 50000, N'Magic Link Baseline caching settings were not applied. See V202611161602__v6.3.x__Line_Metadata_Sync_Magic_Link_User_Records.', 1;

GO
