/*******************************************************************************
 * Row filters for the Magic Link Baseline role's grants on MJ: Workspace Items
 * and MJ: User Favorites (backport of #7607 to lts/6.1 and lts/6.2).
 *
 * Seeds two RowLevelSecurityFilter rows with next's IDs, names, descriptions and
 * SQL Server filter text (next ships them in
 * metadata/row-level-security-filters/.phase1-sensitive-rls-filters.json), with the
 * schema written as ${flyway:defaultSchema} like the line's other filter migrations:
 *   - C05BB9E8  Magic Link: Own Workspace Items
 *   - 5171E177  Magic Link: Own Non-Anonymous Rows by UserID
 * The line has no PlatformVariants column on RowLevelSecurityFilter, so the
 * PostgreSQL copy of this migration seeds next's PostgreSQL text as FilterText.
 *
 * {{IsAnonymous}} is not a filter token on this line, so the
 * '{{IsAnonymous}}' <> '1' clause in both filters is always true and changes nothing.
 * The UserID <> '273910DF-...' (Anonymous user) clause gives anonymous visitors no rows.
 *
 * The EntityPermission links ship in
 * metadata/entity-permissions/.entity-permissions.json via @lookup by Name, and
 * reach line databases through V202611161601__v6.3.x__Line_Metadata_Sync_Magic_Link_Workspace_Row_Filters.
 *
 * Re-runnable: MERGE on fixed UUIDs. Classified `metadata-migration` (§12): data
 * only, no DDL. LINE-ONLY: on next these rows arrive through the metadata push.
 ******************************************************************************/

MERGE ${flyway:defaultSchema}.RowLevelSecurityFilter AS tgt
USING (VALUES
    ('C05BB9E8-C2F5-4439-A741-CCCC8B3D2FFE', N'Magic Link: Own Workspace Items',
        N'Restricts Workspace Items to items in workspaces the current user owns. Workspace Items has no UserID column, so it scopes through the parent Workspace. Anonymous magic-link visitors all share one Anonymous user, so they get no rows rather than each other''s. On this line the IsAnonymous clause has no effect; the UserID clause gives anonymous visitors no rows.',
        N'[WorkspaceID] IN (SELECT [w].[ID] FROM [${flyway:defaultSchema}].[Workspace] [w] WHERE [w].[UserID] = ''{{UserID}}'' AND [w].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')'),

    ('5171E177-5260-48BF-AA97-E30E5A9E54E5', N'Magic Link: Own Non-Anonymous Rows by UserID',
        N'Restricts access to rows owned by the current user via UserID = ''{{UserID}}'', and gives anonymous magic-link visitors no rows: they all share one Anonymous user, so own-rows would let one visitor see and change another''s. On this line the IsAnonymous clause has no effect; the UserID clause gives anonymous visitors no rows.',
        N'[UserID] = ''{{UserID}}'' AND [UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''')
) AS src (ID, Name, Description, FilterText)
ON tgt.ID = src.ID
WHEN MATCHED THEN UPDATE
    SET Name = src.Name, Description = src.Description, FilterText = src.FilterText
WHEN NOT MATCHED THEN INSERT (ID, Name, Description, FilterText)
    VALUES (src.ID, src.Name, src.Description, src.FilterText);
GO
