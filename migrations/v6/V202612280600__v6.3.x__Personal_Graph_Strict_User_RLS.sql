-- =============================================================================
-- MemberJunction — Strict User-Scoped RLS for Personal Graphs (Phase 2)
-- =============================================================================
-- Enforces strict owner-only isolation (ScopeRecordID = {{UserID}}) on every
-- MJ: Graphs row scoped to ScopeEntityID = 'MJ: Users' and on all child rows
-- in MJ: Graph Edges, MJ: Graph Concepts, MJ: Graph Links, MJ: Graph Permissions,
-- and MJ: Graph Contradiction Sweep Verdicts.
--
-- Owner, Administrator, and GraphPermission sharing NEVER grant cross-user
-- visibility into another user's Personal Graph. Non-personal graphs retain
-- their exact existing Wave 3 / A26 per-graph permission semantics unchanged.
-- =============================================================================

-- Update RLS filter: UI: Accessible Graphs
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(([ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [ScopeRecordID] = ''{{UserID}}'') OR (([ScopeEntityID] IS NULL OR [ScopeEntityID] <> (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND ((([ID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([ID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"((\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR ((\"ScopeEntityID\" IS NULL OR \"ScopeEntityID\" <> (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND (((\"ID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"ID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '462D8750-FF1F-4FEC-BF4B-074F1B451481';
GO

-- Update RLS filter: UI: Accessible Graph Links
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'') OR (NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND ((([GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([GraphID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR (NOT EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND (((\"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"GraphID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '0BAC8673-B673-43D3-A1F1-3F5911A36626';
GO

-- Update RLS filter: Graph: Accessible Concepts
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'') OR (NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND ((([GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([GraphID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR (NOT EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND (((\"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"GraphID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '9C3E7A14-5B28-4D9F-8E11-2F6A0C4D8B52';
GO

-- Update RLS filter: Graph: Accessible Edges
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'') OR (NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND ((([GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([GraphID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR (NOT EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND (((\"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"GraphID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '7F2A9D41-3E85-4C12-9A6B-5D0E8F1C3A74';
GO

-- Update RLS filter: Graph: Accessible Permissions
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'') OR (NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND (([UserID] = ''{{UserID}}'' OR ([RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'') AND [PermissionLevel] <> ''None'' AND [GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'')) OR ([GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([GraphID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] = ''Approve'' AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')) OR (''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[AuthorizationRole] [ar] ON [ar].[RoleID] = [ur].[RoleID] INNER JOIN [${flyway:defaultSchema}].[Authorization] [a] ON [a].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [a].[Name] = ''Graph: Approve Edges'' AND [a].[IsActive] = 1 AND [ar].[Type] = ''Allow'') AND ''{{UserID}}'' NOT IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[AuthorizationRole] [ar] ON [ar].[RoleID] = [ur].[RoleID] INNER JOIN [${flyway:defaultSchema}].[Authorization] [a] ON [a].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [a].[Name] = ''Graph: Approve Edges'' AND [a].[IsActive] = 1 AND [ar].[Type] <> ''Allow'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR (NOT EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND ((\"UserID\" = ''{{UserID}}'' OR (\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'') AND \"PermissionLevel\" <> ''None'' AND \"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'')) OR (\"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"GraphID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" = ''Approve'' AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')) OR (''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"AuthorizationRole\" ar ON ar.\"RoleID\" = ur.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" a ON a.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND a.\"Name\" = ''Graph: Approve Edges'' AND a.\"IsActive\" = true AND LOWER(BTRIM(ar.\"Type\")) = ''allow'') AND ''{{UserID}}'' NOT IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"AuthorizationRole\" ar ON ar.\"RoleID\" = ur.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" a ON a.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND a.\"Name\" = ''Graph: Approve Edges'' AND a.\"IsActive\" = true AND LOWER(BTRIM(ar.\"Type\")) <> ''allow'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '6A4F2C81-9E15-4B3D-8C72-1D5E9A3F0B64';
GO

-- Update RLS filter: Graph: Accessible Contradiction Sweep Verdicts
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET
    [FilterText] = N'(EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'') OR (NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'')) AND ((([GraphID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([GraphID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner'')))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}'')) OR (NOT EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'')) AND (((\"GraphID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (\"GraphID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner'')))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '9BAAE736-9CA5-4170-BC8D-41AEABC95D1A';
GO

-- Insert strict Personal-only write RLS filter for UI role on MJ: Graphs
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] (
    [ID],
    [Name],
    [Description],
    [FilterText],
    [PlatformVariants]
)
SELECT
    'B4E149A6-50EF-4651-BD7A-069DC856C1CE',
    N'UI: Own Personal Graphs Only',
    N'Restricts UI Create/Update/Delete on MJ: Graphs strictly to the caller''s own User-scoped Personal Graph (ScopeEntityID = ''MJ: Users'' AND ScopeRecordID = {{UserID}}).',
    N'([ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [ScopeRecordID] = ''{{UserID}}'')',
    N'{"FilterText": {"postgresql": "(\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(\"ScopeRecordID\") = LOWER(''{{UserID}}''))"}, "_meta": {"translatedBy": "manual", "sourceDialect": "sqlserver", "verified": true}}'
WHERE NOT EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'B4E149A6-50EF-4651-BD7A-069DC856C1CE'
       OR [Name] = N'UI: Own Personal Graphs Only'
);
GO

-- Insert strict Personal-only write RLS filter for UI role on MJ: Graph Edges
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] (
    [ID],
    [Name],
    [Description],
    [FilterText],
    [PlatformVariants]
)
SELECT
    '59F47462-B47C-4E93-9EC1-A93D84D4E3F7',
    N'UI: Own Personal Graph Edges Only',
    N'Restricts UI Create/Update/Delete on MJ: Graph Edges strictly to edges inside the caller''s own User-scoped Personal Graph.',
    N'EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'')',
    N'{"FilterText": {"postgresql": "EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}''))"}, "_meta": {"translatedBy": "manual", "sourceDialect": "sqlserver", "verified": true}}'
WHERE NOT EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = '59F47462-B47C-4E93-9EC1-A93D84D4E3F7'
       OR [Name] = N'UI: Own Personal Graph Edges Only'
);
GO

-- Allow UI role to create/update/delete strictly their own Personal Graph rows (guarded by UI: Own Personal Graphs Only RLS)
UPDATE [ep]
SET
    [ep].[CanCreate]         = 1,
    [ep].[CanUpdate]         = 1,
    [ep].[CanDelete]         = 1,
    [ep].[CreateRLSFilterID] = 'B4E149A6-50EF-4651-BD7A-069DC856C1CE',
    [ep].[UpdateRLSFilterID] = 'B4E149A6-50EF-4651-BD7A-069DC856C1CE',
    [ep].[DeleteRLSFilterID] = 'B4E149A6-50EF-4651-BD7A-069DC856C1CE'
FROM [${flyway:defaultSchema}].[EntityPermission] [ep]
INNER JOIN [${flyway:defaultSchema}].[Entity] [e]
    ON [e].[ID] = [ep].[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] [r]
    ON [r].[ID] = [ep].[RoleID]
WHERE [e].[Name] = N'MJ: Graphs'
  AND [r].[Name] = N'UI'
  AND [ep].[Type] = N'Allow';
GO

-- Allow UI role to create/update/delete edges strictly inside their own Personal Graph (guarded by UI: Own Personal Graph Edges Only RLS)
UPDATE [ep]
SET
    [ep].[CanCreate]         = 1,
    [ep].[CanUpdate]         = 1,
    [ep].[CanDelete]         = 1,
    [ep].[CreateRLSFilterID] = '59F47462-B47C-4E93-9EC1-A93D84D4E3F7',
    [ep].[UpdateRLSFilterID] = '59F47462-B47C-4E93-9EC1-A93D84D4E3F7',
    [ep].[DeleteRLSFilterID] = '59F47462-B47C-4E93-9EC1-A93D84D4E3F7'
FROM [${flyway:defaultSchema}].[EntityPermission] [ep]
INNER JOIN [${flyway:defaultSchema}].[Entity] [e]
    ON [e].[ID] = [ep].[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] [r]
    ON [r].[ID] = [ep].[RoleID]
WHERE [e].[Name] = N'MJ: Graph Edges'
  AND [r].[Name] = N'UI'
  AND [ep].[Type] = N'Allow';
GO

-- Insert strict Personal-only write RLS filter for UI role on MJ: Graph Concepts
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] (
    [ID],
    [Name],
    [Description],
    [FilterText],
    [PlatformVariants]
)
SELECT
    '53D34886-9854-4720-B732-04E4C311B48A',
    N'UI: Own Personal Graph Concepts Only',
    N'Restricts UI Create/Update/Delete on MJ: Graph Concepts strictly to concepts inside the caller''s own User-scoped Personal Graph.',
    N'EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] [pg] WHERE [pg].[ID] = [GraphID] AND [pg].[ScopeEntityID] = (SELECT [e].[ID] FROM [${flyway:defaultSchema}].[Entity] [e] WHERE [e].[Name] = N''MJ: Users'') AND [pg].[ScopeRecordID] = ''{{UserID}}'')',
    N'{"FilterText": {"postgresql": "EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" pg WHERE pg.\"ID\" = \"GraphID\" AND pg.\"ScopeEntityID\" = (SELECT e.\"ID\" FROM \"__mj\".\"Entity\" e WHERE e.\"Name\" = ''MJ: Users'') AND LOWER(pg.\"ScopeRecordID\") = LOWER(''{{UserID}}''))"}, "_meta": {"translatedBy": "manual", "sourceDialect": "sqlserver", "verified": true}}'
WHERE NOT EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = '53D34886-9854-4720-B732-04E4C311B48A'
       OR [Name] = N'UI: Own Personal Graph Concepts Only'
);
GO

-- Allow UI role to create/update/delete concepts strictly inside their own Personal Graph (guarded by UI: Own Personal Graph Concepts Only RLS)
UPDATE [ep]
SET
    [ep].[CanCreate]         = 1,
    [ep].[CanUpdate]         = 1,
    [ep].[CanDelete]         = 1,
    [ep].[CreateRLSFilterID] = '53D34886-9854-4720-B732-04E4C311B48A',
    [ep].[UpdateRLSFilterID] = '53D34886-9854-4720-B732-04E4C311B48A',
    [ep].[DeleteRLSFilterID] = '53D34886-9854-4720-B732-04E4C311B48A'
FROM [${flyway:defaultSchema}].[EntityPermission] [ep]
INNER JOIN [${flyway:defaultSchema}].[Entity] [e]
    ON [e].[ID] = [ep].[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] [r]
    ON [r].[ID] = [ep].[RoleID]
WHERE [e].[Name] = N'MJ: Graph Concepts'
  AND [r].[Name] = N'UI'
  AND [ep].[Type] = N'Allow';
GO
