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
DECLARE @ReadRLSFilterID_b767ab5f62b5 UNIQUEIDENTIFIER,
@CreateRLSFilterID_b767ab5f62b5 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_b767ab5f62b5 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_b767ab5f62b5 UNIQUEIDENTIFIER,
@ID_b767ab5f62b5 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_b767ab5f62b5 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @CreateRLSFilterID_b767ab5f62b5 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @UpdateRLSFilterID_b767ab5f62b5 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @DeleteRLSFilterID_b767ab5f62b5 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Rows by UserID')
  )
SET
  @ID_b767ab5f62b5 = '677F4E7E-9EB6-4335-A2D6-01D759AD79DD' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_b767ab5f62b5,
  @CreateRLSFilterID = @CreateRLSFilterID_b767ab5f62b5,
  @UpdateRLSFilterID = @UpdateRLSFilterID_b767ab5f62b5,
  @DeleteRLSFilterID = @DeleteRLSFilterID_b767ab5f62b5,
  @ID = @ID_b767ab5f62b5;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_685075bafde0 UNIQUEIDENTIFIER,
@CreateRLSFilterID_685075bafde0 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_685075bafde0 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_685075bafde0 UNIQUEIDENTIFIER,
@ID_685075bafde0 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_685075bafde0 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Workspace Items')
  )
SET
  @CreateRLSFilterID_685075bafde0 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Workspace Items')
  )
SET
  @UpdateRLSFilterID_685075bafde0 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Workspace Items')
  )
SET
  @DeleteRLSFilterID_685075bafde0 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Workspace Items')
  )
SET
  @ID_685075bafde0 = '68F43C79-53AF-43D5-9434-47CBE82C2276' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_685075bafde0,
  @CreateRLSFilterID = @CreateRLSFilterID_685075bafde0,
  @UpdateRLSFilterID = @UpdateRLSFilterID_685075bafde0,
  @DeleteRLSFilterID = @DeleteRLSFilterID_685075bafde0,
  @ID = @ID_685075bafde0;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_37d69122717f UNIQUEIDENTIFIER,
@CreateRLSFilterID_37d69122717f UNIQUEIDENTIFIER,
@UpdateRLSFilterID_37d69122717f UNIQUEIDENTIFIER,
@DeleteRLSFilterID_37d69122717f UNIQUEIDENTIFIER,
@ID_37d69122717f UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_37d69122717f = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Non-Anonymous Rows by UserID')
  )
SET
  @CreateRLSFilterID_37d69122717f = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Non-Anonymous Rows by UserID')
  )
SET
  @UpdateRLSFilterID_37d69122717f = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Non-Anonymous Rows by UserID')
  )
SET
  @DeleteRLSFilterID_37d69122717f = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'Magic Link: Own Non-Anonymous Rows by UserID')
  )
SET
  @ID_37d69122717f = 'BFD5321D-B170-432F-945B-223A92EA35E2' EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_37d69122717f,
  @CreateRLSFilterID = @CreateRLSFilterID_37d69122717f,
  @UpdateRLSFilterID = @UpdateRLSFilterID_37d69122717f,
  @DeleteRLSFilterID = @DeleteRLSFilterID_37d69122717f,
  @ID = @ID_37d69122717f;

GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_b2eadf473ca5 BIT,
@ID_b2eadf473ca5 UNIQUEIDENTIFIER
SET
  @AllowCaching_b2eadf473ca5 = 0
SET
  @ID_b2eadf473ca5 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Workspace Items')
  ) EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_b2eadf473ca5,
  @ID = @ID_b2eadf473ca5;

GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_9f9aec2774f7 BIT,
@ID_9f9aec2774f7 UNIQUEIDENTIFIER
SET
  @AllowCaching_9f9aec2774f7 = 0
SET
  @ID_9f9aec2774f7 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: User Favorites')
  ) EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_9f9aec2774f7,
  @ID = @ID_9f9aec2774f7;

GO
