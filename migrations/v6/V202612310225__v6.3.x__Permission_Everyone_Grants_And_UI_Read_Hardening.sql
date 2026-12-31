-- ============================================================================
-- Migration: Permission Everyone Grants & Narrow 6.3 UI Read Hardening
-- ============================================================================
-- 1. Add Type ('Everyone' | 'Role' | 'User') + grantee CHECK constraints +
--    filtered unique Everyone indexes on AIAgentPermission, AISkillPermission,
--    and MCPServerConnectionPermission, plus filtered unique Everyone index on
--    FileStorageAccountPermission.
-- 2. Seed deterministic Everyone rows for shipped catalog agents (75) and
--    skills (19), then backfill Everyone rows for existing zero-row root agents
--    (BaseAgentID IS NULL), skills, MCP connections (CanExecute only), and
--    file storage accounts.
-- 3. Update UserAccessibleAIAgents & UI: Accessible AI Agent Notes RLS filters
--    for default-deny + Everyone (excluding Anonymous principal).
-- 4. Enable FLS on MJ: Actions (UI -> No Access on Code, System EntityPermission)
--    and add UI: Own API Key Usage Logs Read RLS + System EntityPermission on
--    MJ: API Key Usage Logs.
-- ============================================================================

-- 1a. FileStorageAccountPermission: prevent duplicate Everyone rows
CREATE UNIQUE INDEX [UX_FileStorageAccountPermission_Everyone]
    ON [${flyway:defaultSchema}].[FileStorageAccountPermission] ([FileStorageAccountID])
    WHERE [Type] = N'Everyone';
GO

-- 1b. AIAgentPermission: add Type, backfill existing User rows, update CHECK constraints, add Everyone unique index
ALTER TABLE [${flyway:defaultSchema}].[AIAgentPermission]
    ADD [Type] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_AIAgentPermission_Type] DEFAULT (N'Role');
GO

UPDATE [${flyway:defaultSchema}].[AIAgentPermission]
SET [Type] = N'User'
WHERE [UserID] IS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[AIAgentPermission]
    DROP CONSTRAINT [CK_AIAgentPermission_RoleOrUser];
GO

ALTER TABLE [${flyway:defaultSchema}].[AIAgentPermission]
    ADD CONSTRAINT [CK_AIAgentPermission_Type] CHECK ([Type] IN (N'Everyone', N'Role', N'User')),
        CONSTRAINT [CK_AIAgentPermission_GranteeMatch] CHECK (
            ([Type] = N'Role' AND [RoleID] IS NOT NULL AND [UserID] IS NULL)
            OR ([Type] = N'User' AND [UserID] IS NOT NULL AND [RoleID] IS NULL)
            OR ([Type] = N'Everyone' AND [RoleID] IS NULL AND [UserID] IS NULL)
        );
GO

CREATE UNIQUE INDEX [UX_AIAgentPermission_Everyone]
    ON [${flyway:defaultSchema}].[AIAgentPermission] ([AgentID])
    WHERE [Type] = N'Everyone';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'AIAgentPermission',
    @level2type = N'COLUMN', @level2name = N'Type';
GO

-- 1c. AISkillPermission: add Type, backfill existing User rows, add CHECK constraints, add Everyone unique index
ALTER TABLE [${flyway:defaultSchema}].[AISkillPermission]
    ADD [Type] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_AISkillPermission_Type] DEFAULT (N'Role');
GO

UPDATE [${flyway:defaultSchema}].[AISkillPermission]
SET [Type] = N'User'
WHERE [UserID] IS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[AISkillPermission]
    ADD CONSTRAINT [CK_AISkillPermission_Type] CHECK ([Type] IN (N'Everyone', N'Role', N'User')),
        CONSTRAINT [CK_AISkillPermission_GranteeMatch] CHECK (
            ([Type] = N'Role' AND [RoleID] IS NOT NULL AND [UserID] IS NULL)
            OR ([Type] = N'User' AND [UserID] IS NOT NULL AND [RoleID] IS NULL)
            OR ([Type] = N'Everyone' AND [RoleID] IS NULL AND [UserID] IS NULL)
        );
GO

CREATE UNIQUE INDEX [UX_AISkillPermission_Everyone]
    ON [${flyway:defaultSchema}].[AISkillPermission] ([SkillID])
    WHERE [Type] = N'Everyone';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'AISkillPermission',
    @level2type = N'COLUMN', @level2name = N'Type';
GO

-- 1d. MCPServerConnectionPermission: add Type, backfill existing User rows, update CHECK constraints, add Everyone unique index
ALTER TABLE [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    ADD [Type] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MCPServerConnectionPermission_Type] DEFAULT (N'Role');
GO

UPDATE [${flyway:defaultSchema}].[MCPServerConnectionPermission]
SET [Type] = N'User'
WHERE [UserID] IS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    DROP CONSTRAINT [CK_MCPServerConnectionPermission_UserOrRole];
GO

ALTER TABLE [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    ADD CONSTRAINT [CK_MCPServerConnectionPermission_Type] CHECK ([Type] IN (N'Everyone', N'Role', N'User')),
        CONSTRAINT [CK_MCPServerConnectionPermission_GranteeMatch] CHECK (
            ([Type] = N'Role' AND [RoleID] IS NOT NULL AND [UserID] IS NULL)
            OR ([Type] = N'User' AND [UserID] IS NOT NULL AND [RoleID] IS NULL)
            OR ([Type] = N'Everyone' AND [RoleID] IS NULL AND [UserID] IS NULL)
        );
GO

CREATE UNIQUE INDEX [UX_MCPServerConnectionPermission_Everyone]
    ON [${flyway:defaultSchema}].[MCPServerConnectionPermission] ([MCPServerConnectionID])
    WHERE [Type] = N'Everyone';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MCPServerConnectionPermission',
    @level2type = N'COLUMN', @level2name = N'Type';
GO

-- 2a. Deterministic Everyone grants for 75 shipped catalog agents (BaseAgentID IS NULL)
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'A472BBA2-FBE9-406D-9918-0B2B65BEEA31', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'AF804075-E543-46E5-8D8F-2A0B8094628C' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '461ACEBB-549E-43CC-875F-45D057018903', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '6BD09614-BA97-4E1D-B6CE-4C110195A4AE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '5845FB56-D66F-4A31-8594-CAA2C9350845', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'E1691AE0-00BB-4414-A74D-F7F36D348A06' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '0C302CB1-7193-45F9-B4AA-96D9176427DD', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A15E6AC3-CE68-4D08-A52A-505019BB2099' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '51231219-30F7-424D-BAAF-78DFFE917857', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '644674DB-7791-44C4-8360-3914111C0E10' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E0AF62DF-C81A-4EFC-B3F2-CE39429DBFDB', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'F80CB55D-7C89-41B4-9E99-73A53EF3D92A' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '578F541D-7CBA-421A-B282-48E7F56494AD', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'F3686377-DD93-480D-89AB-8427A36A5C2E' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '20F7CF5E-C4D8-4461-934B-5F826E7BB943', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '09D7E6EE-A3DC-4DBD-BA72-349FC68FE8C0' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '01E3EA6A-922A-49A8-A958-0C783EA9549E', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '55399C30-C59B-47D2-A856-640DA89C46E4' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'BDDC8227-8D83-4CA5-86E6-B347731CFEE9', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '2E081955-B2FD-4E13-81DF-5DC7C59126BE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '4F0A5306-FA23-43B3-AE4E-CFD82F616E94', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '9B89A9E8-2BBB-46DE-A51A-A548FA9796C3' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '65EC60F4-42FA-4E04-8EA6-78FE0B28D3F3', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '4A7B4F1D-C536-409F-9206-F36FDEE64EDF' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E9811286-E51F-4142-812D-818199BCC7FF', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '8A322A1B-27EE-4A89-A6C4-A47C856E5842' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '66ADC8B1-F8E0-4B4B-AD2D-0D157BBCC873', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '62CF643B-18E5-4C3B-BD0A-B3206E87BCE8' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '59D8B4A7-DB02-40B9-A49B-049890813380', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '383FA7A1-E654-4D65-BC88-6CFE1C90086E' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '28E46847-A1B7-4652-AE3D-9355F86E2DF1', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '414901EA-0BAE-43C1-9B9F-0A6B48B6B768' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'D787D765-B125-4A50-B7A4-5A6FC84995F5', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '6AD5B39D-CC3B-45E3-90F2-A00E2BC42E6D' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '62BD36D0-1A81-4A5C-BBCE-E5E01B83CA72', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '265E1D42-966E-41CD-BEA6-748C73482C20' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '193BA3BA-2E2C-4DCC-9720-5ACF1177B016', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '6C350E8D-5005-43C5-968C-D535202192CC' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '827FE119-241C-4673-A25F-3956B9E8BEB2', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '8F501E3F-8427-49FF-AC6B-7D8AC46B0BFC', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'C05A8E01-4C11-4E8A-9B01-1A2B3C4D5E00' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '32821C06-3450-469F-AF3C-EADFF40DF636', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '03E3675E-E8C7-41B3-92C6-99520FF35FAB' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '0BA7CE50-2F43-4DC5-BBE8-AF6ABD1B489D', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '8B22C644-B55C-4E0F-A119-34E7654266CC' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '2AD4A20F-705A-4DFB-B77E-C0F5D91F49E9', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '264C9C35-2B80-40D9-A641-66F67345E7AB' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '72D96409-47C5-4411-A279-23EEEDF93D86', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A3C9C16A-90C7-4DC5-AFA0-9922251A1756' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '083540A5-3906-4BEA-B445-229AAD53B73C', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '2554A2BE-5147-43D7-8BEB-B2C15C02FAC7' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E30E008F-D708-43DC-967F-42C976E6F333', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'FD11FB0D-A0CA-4EDA-A725-0933AB1BCC42' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E9A995F2-71D1-457C-B8CD-1B7540B2A030', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'C041DFDD-28C8-4A6D-83A5-BFF399764B23' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'CD616241-803F-417C-A0BC-43D4679258FB', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '07D3C950-E4A2-47EE-A485-03A4972BF1D9' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '1EC47820-0830-4667-BFEA-0815D1424C2E', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '17204EB4-1D6E-4DB6-8348-0B21D7E8FC09' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '4FEE6257-54F3-4C54-B414-73B961D0941A', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '63B46B48-46B4-4C77-A9A8-90858281DCFC' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'D16E8551-4CF2-4681-ACD3-826D23E769C7', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '94BC04D2-9A3D-4461-AD8D-7D4030520EFE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'F2C566EE-5C5D-4C0F-8A71-1187E0835E7B', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'CE329B5C-ACCC-401C-A036-C7F6AE2C5C8E' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'EA9CA9AB-B3F9-4961-A80E-4BF793FE47FA', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '09447C84-499C-447E-811A-FE50EE6179CF' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '9A4DDC6E-F0AB-462D-9E3E-2B87DBB523F2', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '06F07CDD-5021-4737-A5CB-019204ADE8A8' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'D81AE3BF-6724-40B9-9E2C-14EAC9BE0EF6', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '0388084B-97A8-4C3D-A38B-B6CE60471A87' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '65CA125A-A49F-4DC1-97AC-E5EF17253F46', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '3755AD2D-B267-4356-BA18-279840EF4B2F' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'F1B3B132-012F-4BB6-B0CE-9D8491BBBE16', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'D4C41F93-62DE-4786-97B3-7160F63ABBEF' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '26EE691E-6D49-43C7-B135-D677FEA0F80C', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A4998A55-C023-47B4-9A20-1FC965F4B5D3' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E95610B8-35FF-477C-B813-477C9F9409CF', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A1575099-1576-45E9-A6FD-88102FB7E510' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '130E9963-BC6F-4013-A8EA-D80CC9456882', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '12F06453-2DAE-402A-91EE-ED851C4739D6' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '43838B81-5E3D-4182-BBBC-F185100C3286', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A0D87D05-4F80-44CB-A4DC-7E73E0C70EDA' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '154A9F59-CFC1-4817-A8B5-9983B35F2808', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A053D1CB-B7DE-4094-ADE1-ABC3A13CCD7B' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '34CDD3AA-65E3-4015-9217-24D1F5B79FCD', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '58A39329-BA57-4F1B-A93A-65596E552C1C' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '9894964F-E550-4F91-9EAC-8CE91BF50AD2', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '3EF80176-DEEF-492B-97BF-B889DD404B64' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '5E4E9128-2E42-465B-B9A2-EE9238A68C41', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '204FF1D6-A807-4278-B71A-9D692F19E808' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '7E15A08C-61F8-4617-87A9-AE74D69EF734', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '17E1C958-909C-41B2-8B52-138AED224108' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '237E796C-F4B6-467F-AC52-58AC70AD7F80', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '746CD1E8-CB8D-49A4-BE69-D0F208A0B462' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'D36CEFBF-8E33-47BE-B5E0-8FE6642303E6', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '63070640-7E8E-4953-B13C-9F840D6BDD81' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '1B01A8C3-3BE2-4BD9-A4D6-772ED677E00A', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '5DDF4F5D-B977-42B0-BED5-4A2F0021BC58' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '441AAB76-E557-4985-8FE4-FCA1A1178C8C', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'E614D2BF-7C52-4A71-B90A-8C8DBB55BCFB' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '932D4FDF-1F7F-4204-A8CE-C410D52DFF66', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'B0753715-8CE2-4218-B021-6F19E5B4F6F7' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '4690DF0F-29F4-47B4-89D2-C9AC6C78A75C', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '0ABCE54F-B821-4193-93BA-E22BC3FCAC3E' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '3B56FD52-2466-47C1-B981-17B95E182F58', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '60A0951C-2F9D-4304-864C-4892ED1BF008' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '37CB4375-9CC9-455E-AC39-E6D192A33CC3', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '3AB78346-897F-4238-AA6A-F10A131CC691' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'D8BC2C4E-3C18-40D2-8272-E6AE56D03B08', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'D0F2CF26-32F1-4AE2-B1F8-B27747C962BE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '8A93CD91-061B-4EFF-961D-5A887D2EDABF', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '7270273A-5FFE-4C85-811C-C9189E2B134F' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '5864161D-C1B8-4210-9C5E-B83506245B41', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'E2C44DC4-5DEA-471E-9B03-490FF11B7DB9' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'B518CC9A-3B58-4F38-A91C-B519B37B91F4', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'F23DCFE6-1AC5-4955-A943-C85E45E3383D' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '56C7CFC1-BB41-4628-AF98-31A1867A6DE1', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '3268D65E-7082-4B85-8D75-D90A4EBE5A29' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E53BEB76-8D84-4F40-8B89-DB2513722396', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'BB5654A1-2F1F-49B3-8278-1C414E72A6D5' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '30A66BCA-55F5-49EB-8D9C-076E615D7475', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A829FAAC-9E64-440C-B650-83F92A37E990' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'ED71E4D2-0715-4CE5-951F-743752664493', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '3CF3AE08-1B17-4D07-B235-885EED030CB8' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '83843939-D445-4ED7-A1D3-D8E1B270AB66', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '9083EF00-FB83-49AB-B80B-9C7D9F459BD7' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '3E1D3652-F38F-4E60-8217-10DA1EB63FF7', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '00151C2D-3284-4F43-973E-947A7222DC24' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '2B9B9F53-79BF-4AAF-8C78-3B822D46A6D5', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'E059E029-FFEB-4985-A191-D8F9142F99B2' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '6B139ADD-B753-46A5-BBEC-640351068446', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '24C1C97D-6D00-466F-972B-412A0A8B4D59' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'E1DC4479-527A-4E8E-ADB2-02D549804631', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '50404E11-B1A2-4924-BED6-BBC04724449D' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '4D936C45-4C48-45E3-B2D0-C2274CBA8563', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'A6903EBE-25E5-4700-9240-7BFEB0F1D058' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '853626AF-6D80-460D-94A4-71D1B0E572BF', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '2A996CC8-F84F-41A8-A2F5-78EC7788A15A' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'A16900A1-CA99-4FCC-A02C-0A1F08627037', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'F07DA96A-5F46-4B9A-A995-FE2E9E74C3EE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'F9696724-23EB-4C51-9A1E-6E194E245A9B', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = '70D0F8BE-1AC3-4800-9786-B2809CC22884' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'EBA8393F-A478-4D1F-998C-774BF9AA5150', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'C277FEE8-D450-4B50-9167-2F3396072123' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT 'EF159DB5-0B5E-41F5-BE90-A99A884694FC', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'E359CA7B-EDC3-45B8-8E8D-25C84B08ABA8' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission] ([ID], [AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT '9F994BF4-E41E-4507-8AAE-B4C6A2206587', a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog agent'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[ID] = 'C36FA358-CDFD-4443-9CF3-19E194C994EE' AND a.[BaseAgentID] IS NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
GO

-- 2b. Deterministic Everyone grants for 19 shipped catalog skills
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'A5887F37-C9D2-460A-A82F-1B4F13202E3A', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'D0DD8A0E-D899-4445-839D-B6F605313F3A' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'DCD02037-7D71-4EFB-9335-2D7167F4AACF', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '72D2ED7F-F5BC-4602-96CA-D21C05913BC5' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '5CD0CB92-0B20-4536-B859-7555C5EDC68F', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'BF7CEB7C-EA24-4FEE-AC2E-EC423B5CEB4A' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '61D74EC1-4880-4632-A994-95BA31CDC84D', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'FA69543B-83BF-4923-AD82-392F71AD8789' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '10862E70-264C-486B-81BE-4C142246AB9B', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '1994CFD7-CB3F-4359-BDB4-126FD33BAB52' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '4385C144-62DD-4E4A-81C8-4BA9F982C362', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'BF6E02D4-C940-4F43-B8F2-4A49F7655E68' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '5841DCFA-A6C9-4A43-845B-7B7BFD6ECA42', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '4380A27F-1218-4A81-94F4-A9902A92080C' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '408185C6-FD05-4AE8-B2AE-C5879F098B8D', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '6FBC5823-3418-4788-A75F-5AC6E0654DB1' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '6EFDB3BE-6838-4D4E-9C12-328A2CEE1487', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '1D34B15B-D65D-46FE-8DF1-5921D58BB292' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '5CC823DA-B43D-46F9-BD10-264994458756', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '9C6B8B20-6083-414C-BC08-820BD1CE1DC2' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'CA714180-8B98-4811-B7AB-49CB8026B302', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '68CDA7DB-FEFA-4652-AACC-FA1B3DD13B14' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'A079C221-0037-413F-927F-2DFFB968E303', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '65B995F8-3097-4A0F-89CB-8415208C3DF9' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '30300DA1-5D16-44D3-B85B-970DFAE428E2', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'BB81AE61-9815-4972-8137-F506FDDDF4E0' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '2FA52DB7-AF36-4E93-82AB-42FA4876C42F', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '2197EB38-86D4-4846-A2E9-336E87E20ABA' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '9642F54C-3B84-466C-ACC4-B9DA0860A40E', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'E6FA8D3D-2A57-4AD5-B91A-63BA1A0BACA2' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '8951E45D-D428-4A4F-9F8D-ADA9F8F5F5C6', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'F0700F7D-4268-4A27-8895-47EC24EC143F' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'F7E6D512-073E-4DE7-A539-68A8D549EEDF', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = '981B586E-FE4A-49B3-A4F4-529AF61FFF7E' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT 'EAE8BF00-2534-40AF-B4A7-8B2337DE717F', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'E6E7309B-A8E0-42FD-B6EA-B57EA406D7AB' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
INSERT INTO [${flyway:defaultSchema}].[AISkillPermission] ([ID], [SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT '5F809E15-10B6-4D64-A2EB-1B3AF3547197', s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Default Everyone grant for shipped MemberJunction catalog skill'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE s.[ID] = 'FF4FB342-E2AB-471E-85FD-B8669B543A5F' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
GO

-- 3. Generic set-based backfill for existing zero-row customer/host records
--    NOTE: Derived agents (BaseAgentID IS NOT NULL) are intentionally skipped.
INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission]
    ([AgentID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanInstantiate], [CanEdit], [CanDelete], [Comments])
SELECT a.[ID], N'Everyone', NULL, NULL, 1, 1, 1, 0, 0, N'Backfilled Everyone grant during 6.3 default-deny upgrade'
FROM [${flyway:defaultSchema}].[AIAgent] a
WHERE a.[BaseAgentID] IS NULL
  AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentPermission] ap WHERE ap.[AgentID] = a.[ID]);
GO

INSERT INTO [${flyway:defaultSchema}].[AISkillPermission]
    ([SkillID], [Type], [RoleID], [UserID], [CanView], [CanRun], [CanEdit], [CanDelete], [Comments])
SELECT s.[ID], N'Everyone', NULL, NULL, 1, 1, 0, 0, N'Backfilled Everyone grant during 6.3 default-deny upgrade'
FROM [${flyway:defaultSchema}].[AISkill] s
WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AISkillPermission] sp WHERE sp.[SkillID] = s.[ID]);
GO

INSERT INTO [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    ([MCPServerConnectionID], [Type], [RoleID], [UserID], [CanExecute], [CanModify], [CanViewCredentials])
SELECT c.[ID], N'Everyone', NULL, NULL, 1, 0, 0
FROM [${flyway:defaultSchema}].[MCPServerConnection] c
WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[MCPServerConnectionPermission] cp WHERE cp.[MCPServerConnectionID] = c.[ID]);
GO

INSERT INTO [${flyway:defaultSchema}].[FileStorageAccountPermission]
    ([FileStorageAccountID], [Type], [RoleID], [UserID], [CanRead], [CanWrite])
SELECT f.[ID], N'Everyone', NULL, NULL, 1, 1
FROM [${flyway:defaultSchema}].[FileStorageAccount] f
WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[FileStorageAccountPermission] fp WHERE fp.[FileStorageAccountID] = f.[ID]);
GO

-- 4a. Update UserAccessibleAIAgents & UI: Accessible AI Agent Notes RLS filters
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Enforces default-deny AI Agent visibility parity with AIAgentPermissionHelper: allows Owner/Admin roles, the agent''s OwnerUserID, or any agent where an explicit AIAgentPermission grant matches Everyone (excluding anonymous principals), the user, or one of their roles.',
    [FilterText] = N'([OwnerUserID] = ''{{UserID}}'' OR [ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND ''{{UserID}}'' <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' OR \"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND LOWER(''{{UserID}}'') <> ''273910df-28f1-45c1-a8f8-6e9ad8e5f008'' AND ''{{IsAnonymous}}'' <> ''1'') OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '6FCE5955-49D9-4AD8-98E1-595EFEC85133';
GO

UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [FilterText] = N'([UserID] = ''{{UserID}}'' OR ([UserID] IS NULL AND ([AgentID] IS NULL OR EXISTS (SELECT 1 FROM [__mj].[AIAgent] [a] WHERE [a].[ID] = [AgentID] AND ([a].[OwnerUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] = [a].[ID] AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND ''{{UserID}}'' <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR (\"UserID\" IS NULL AND (\"AgentID\" IS NULL OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" a WHERE a.\"ID\" = \"AgentID\" AND (a.\"OwnerUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" = a.\"ID\" AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND LOWER(''{{UserID}}'') <> ''273910df-28f1-45c1-a8f8-6e9ad8e5f008'' AND ''{{IsAnonymous}}'' <> ''1'') OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '49E3DE3F-6C49-41E5-8A42-E9F12B8C8655';
GO

-- 4b. MJ: Actions.Code FLS (EnableFieldLevelSecurity = 1, System EntityPermission, UI No Access on Code)
UPDATE [${flyway:defaultSchema}].[Entity]
SET [EnableFieldLevelSecurity] = 1
WHERE [ID] = '38248F34-2837-EF11-86D4-6045BDEE16E6';
GO

INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
    ([ID], [EntityID], [RoleID], [CanCreate], [CanRead], [CanUpdate], [CanDelete], [Type])
SELECT '5B252557-ADEF-4440-8269-E919BC3BF3FB', '38248F34-2837-EF11-86D4-6045BDEE16E6', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1, N'Allow'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
    WHERE [EntityID] = '38248F34-2837-EF11-86D4-6045BDEE16E6'
      AND [RoleID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
);
GO

INSERT INTO [${flyway:defaultSchema}].[EntityFieldPermission]
    ([EntityFieldID], [RoleID], [ReadAccess], [UpdateAccess], [CreateAccess])
SELECT
    ef.[ID],
    ep.[RoleID],
    CASE WHEN ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ef.[Name] = N'Code' THEN N'No Access'
         WHEN ep.[CanRead] = 1 THEN N'Allow' ELSE N'No Access' END,
    CASE WHEN ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ef.[Name] = N'Code' THEN N'No Access'
         WHEN ep.[CanUpdate] = 1 THEN N'Allow' ELSE N'No Access' END,
    CASE WHEN ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ef.[Name] = N'Code' THEN N'No Access'
         WHEN ep.[CanCreate] = 1 THEN N'Allow' ELSE N'No Access' END
FROM [${flyway:defaultSchema}].[EntityField] ef
INNER JOIN [${flyway:defaultSchema}].[EntityPermission] ep
    ON ep.[EntityID] = ef.[EntityID]
WHERE ef.[EntityID] = '38248F34-2837-EF11-86D4-6045BDEE16E6'
  AND ef.[IsPrimaryKey] = 0
  AND ef.[Name] NOT LIKE N'__mj_%'
  AND ep.[RoleID] IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
  )
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityFieldPermission] efp
      WHERE efp.[EntityFieldID] = ef.[ID] AND efp.[RoleID] = ep.[RoleID]
  );
GO

-- 4c. MJ: API Key Usage Logs Read RLS for UI + unfiltered System EntityPermission
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC',
    N'UI: Own API Key Usage Logs',
    N'Restricts MJ: API Key Usage Logs reads for the UI role to logs belonging to the current user''s own API keys.',
    N'[APIKeyID] IN (SELECT [ak].[ID] FROM [__mj].[APIKey] [ak] WHERE [ak].[UserID] = ''{{UserID}}'')',
    N'{"FilterText":{"postgresql":"\"APIKeyID\" IN (SELECT ak.\"ID\" FROM \"__mj\".\"APIKey\" ak WHERE ak.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC'
);
GO

UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [ReadRLSFilterID] = '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC'
WHERE [EntityID] = 'C49BBAB8-6944-44AF-871B-01F599272E6E'
  AND [RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
GO

INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
    ([ID], [EntityID], [RoleID], [CanCreate], [CanRead], [CanUpdate], [CanDelete], [Type])
SELECT '9CFE84AB-C482-45EF-BB4D-9899B66C672F', 'C49BBAB8-6944-44AF-871B-01F599272E6E', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1, N'Allow'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
    WHERE [EntityID] = 'C49BBAB8-6944-44AF-871B-01F599272E6E'
      AND [RoleID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
);
GO























































-- ============================================================================
-- GENERATED BY MEMBERJUNCTION CODEGEN — DO NOT EDIT BELOW THIS LINE
-- ============================================================================
-- Everything below was generated by `mj codegen` for the three modified
-- permission entities (MJ: AI Agent Permissions, MJ: AI Skill Permissions,
-- MJ: MCP Server Connection Permissions) and the four UX_*_Everyone unique
-- keys: EntityField inserts (with apply-time MAX(Sequence)+1), EntityFieldValue
-- + ValueListType sync, regenerated base views, spCreate/spUpdate/spDelete
-- procedures, and role permission grants.
-- Unrelated baseline-only regenerations for untouched entities were excluded.
-- If the hand-written DDL above changes, re-run CodeGen and replace this
-- entire generated section.
-- ============================================================================
/* SQL text to insert 3 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9196cdbc-d257-4a44-8e53-ff4344490544' OR (EntityID = 'B931BF66-BB79-4E82-8324-5BE7C1D65E12' AND Name = 'Type')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9196cdbc-d257-4a44-8e53-ff4344490544',
            'B931BF66-BB79-4E82-8324-5BE7C1D65E12', -- Entity: MJ: MCP Server Connection Permissions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B931BF66-BB79-4E82-8324-5BE7C1D65E12'),
            'Type',
            'Type',
            'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Role',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '802e1900-e83d-4cad-a3db-c594b04080b7' OR (EntityID = '9155A299-81A7-4D55-903D-B273509F5013' AND Name = 'Type')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '802e1900-e83d-4cad-a3db-c594b04080b7',
            '9155A299-81A7-4D55-903D-B273509F5013', -- Entity: MJ: AI Agent Permissions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9155A299-81A7-4D55-903D-B273509F5013'),
            'Type',
            'Type',
            'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Role',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8caa7f8d-63a9-4313-9b62-151b2f2d2274' OR (EntityID = '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A' AND Name = 'Type')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8caa7f8d-63a9-4313-9b62-151b2f2d2274',
            '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A', -- Entity: MJ: AI Skill Permissions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A'),
            'Type',
            'Type',
            'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Role',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;


/* SQL text to sync entity unique keys (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('73051914-2b2b-46cb-b4f8-683a4da0779c', '14B62084-D683-487E-A939-D63AF61AD31F', 'UX_FileStorageAccountPermission_Everyone', 'FileStorageAccountID', '([Type]=N''Everyone'')');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('2459b3af-643b-4f21-9e80-0f1f3d4334c7', '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A', 'UX_AISkillPermission_Everyone', 'SkillID', '([Type]=N''Everyone'')');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('9af48ad4-43f1-4c2f-9b55-a4f08268aaa5', '9155A299-81A7-4D55-903D-B273509F5013', 'UX_AIAgentPermission_Everyone', 'AgentID', '([Type]=N''Everyone'')');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('07c514d7-683c-4258-aac5-877f1b24e317', 'B931BF66-BB79-4E82-8324-5BE7C1D65E12', 'UX_MCPServerConnectionPermission_Everyone', 'MCPServerConnectionID', '([Type]=N''Everyone'')');


/* SQL text to sync 3 entity field value row(s) for entity field ID 802E1900-E83D-4CAD-A3DB-C594B04080B7 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4de583ca-486d-40f2-910e-3e908445de1c', '802E1900-E83D-4CAD-A3DB-C594B04080B7', 1, 'Everyone', 'Everyone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cc08967c-5fe9-473c-a705-6ead728c05ff', '802E1900-E83D-4CAD-A3DB-C594B04080B7', 2, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('07cab85c-71ae-4101-8826-614918b99730', '802E1900-E83D-4CAD-A3DB-C594B04080B7', 3, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 802E1900-E83D-4CAD-A3DB-C594B04080B7 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='802E1900-E83D-4CAD-A3DB-C594B04080B7';


/* SQL text to sync 3 entity field value row(s) for entity field ID 8CAA7F8D-63A9-4313-9B62-151B2F2D2274 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2467a3db-1cd6-4a34-9a0e-47c5ef4196bb', '8CAA7F8D-63A9-4313-9B62-151B2F2D2274', 1, 'Everyone', 'Everyone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3cb5e753-888d-4ea0-803a-2817e2c2ec2d', '8CAA7F8D-63A9-4313-9B62-151B2F2D2274', 2, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8bb481f4-081a-4581-b240-7e21bf6dbffe', '8CAA7F8D-63A9-4313-9B62-151B2F2D2274', 3, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 8CAA7F8D-63A9-4313-9B62-151B2F2D2274 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='8CAA7F8D-63A9-4313-9B62-151B2F2D2274';


/* SQL text to sync 3 entity field value row(s) for entity field ID 9196CDBC-D257-4A44-8E53-FF4344490544 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c3263b2c-9c51-485b-863c-9eedfbba7472', '9196CDBC-D257-4A44-8E53-FF4344490544', 1, 'Everyone', 'Everyone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('58cdaaae-86d2-43cc-a6ef-2f944f7187c3', '9196CDBC-D257-4A44-8E53-FF4344490544', 2, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9ae74135-a2fa-46e4-a2c5-7b0002f99a86', '9196CDBC-D257-4A44-8E53-FF4344490544', 3, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 9196CDBC-D257-4A44-8E53-FF4344490544 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9196CDBC-D257-4A44-8E53-FF4344490544';


/* Index for Foreign Keys for AIAgentPermission */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentPermission_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentPermission_AgentID ON [${flyway:defaultSchema}].[AIAgentPermission] ([AgentID]);

-- Index for foreign key RoleID in table AIAgentPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentPermission_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentPermission_RoleID ON [${flyway:defaultSchema}].[AIAgentPermission] ([RoleID]);

-- Index for foreign key UserID in table AIAgentPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentPermission_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentPermission_UserID ON [${flyway:defaultSchema}].[AIAgentPermission] ([UserID]);


/* Base View SQL for MJ: AI Agent Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: vwAIAgentPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Permissions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentPermissions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentPermissions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentPermissions]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJRole_RoleID.[Name] AS [Role],
    MJUser_UserID.[Name] AS [User]
FROM
    [${flyway:defaultSchema}].[AIAgentPermission] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [a].[RoleID] = MJRole_RoleID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: AI Agent Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: Permissions for vwAIAgentPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: AI Agent Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: spCreateAIAgentPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentPermission]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CanView bit = NULL,
    @CanRun bit = NULL,
    @CanEdit bit = NULL,
    @CanDelete bit = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @CanInstantiate bit = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission]
            (
                [ID],
                [AgentID],
                [RoleID],
                [UserID],
                [CanView],
                [CanRun],
                [CanEdit],
                [CanDelete],
                [Comments],
                [CanInstantiate],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                ISNULL(@CanView, 0),
                ISNULL(@CanRun, 0),
                ISNULL(@CanEdit, 0),
                ISNULL(@CanDelete, 0),
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@CanInstantiate, 0),
                ISNULL(@Type, 'Role')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentPermission]
            (
                [AgentID],
                [RoleID],
                [UserID],
                [CanView],
                [CanRun],
                [CanEdit],
                [CanDelete],
                [Comments],
                [CanInstantiate],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                ISNULL(@CanView, 0),
                ISNULL(@CanRun, 0),
                ISNULL(@CanEdit, 0),
                ISNULL(@CanDelete, 0),
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@CanInstantiate, 0),
                ISNULL(@Type, 'Role')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentPermissions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: AI Agent Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPermission] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: AI Agent Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: spUpdateAIAgentPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentPermission]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CanView bit = NULL,
    @CanRun bit = NULL,
    @CanEdit bit = NULL,
    @CanDelete bit = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @CanInstantiate bit = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentPermission]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [RoleID] = CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, [RoleID]) END,
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [CanView] = ISNULL(@CanView, [CanView]),
        [CanRun] = ISNULL(@CanRun, [CanRun]),
        [CanEdit] = ISNULL(@CanEdit, [CanEdit]),
        [CanDelete] = ISNULL(@CanDelete, [CanDelete]),
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [CanInstantiate] = ISNULL(@CanInstantiate, [CanInstantiate]),
        [Type] = ISNULL(@Type, [Type]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentPermissions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentPermissions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentPermission table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentPermission]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentPermission];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentPermission
ON [${flyway:defaultSchema}].[AIAgentPermission]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentPermission]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentPermission] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: AI Agent Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Agent Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Permissions
-- Item: spDeleteAIAgentPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentPermission]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentPermission]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: AI Agent Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPermission] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for AISkillPermission */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SkillID in table AISkillPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AISkillPermission_SkillID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SkillID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AISkillPermission_SkillID ON [${flyway:defaultSchema}].[AISkillPermission] ([SkillID]);

-- Index for foreign key RoleID in table AISkillPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AISkillPermission_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AISkillPermission_RoleID ON [${flyway:defaultSchema}].[AISkillPermission] ([RoleID]);

-- Index for foreign key UserID in table AISkillPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AISkillPermission_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AISkillPermission_UserID ON [${flyway:defaultSchema}].[AISkillPermission] ([UserID]);


/* Base View SQL for MJ: AI Skill Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: vwAISkillPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Skill Permissions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AISkillPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAISkillPermissions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAISkillPermissions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAISkillPermissions]
AS
SELECT
    a.*,
    MJAISkill_SkillID.[Name] AS [Skill],
    MJRole_RoleID.[Name] AS [Role],
    MJUser_UserID.[Name] AS [User]
FROM
    [${flyway:defaultSchema}].[AISkillPermission] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AISkill] AS MJAISkill_SkillID
  ON
    [a].[SkillID] = MJAISkill_SkillID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [a].[RoleID] = MJRole_RoleID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: AI Skill Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: Permissions for vwAISkillPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAISkillPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: AI Skill Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: spCreateAISkillPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AISkillPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAISkillPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAISkillPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAISkillPermission]
    @ID uniqueidentifier = NULL,
    @SkillID uniqueidentifier,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CanView bit = NULL,
    @CanRun bit = NULL,
    @CanEdit bit = NULL,
    @CanDelete bit = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AISkillPermission]
            (
                [ID],
                [SkillID],
                [RoleID],
                [UserID],
                [CanView],
                [CanRun],
                [CanEdit],
                [CanDelete],
                [Comments],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SkillID,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                ISNULL(@CanView, 0),
                ISNULL(@CanRun, 0),
                ISNULL(@CanEdit, 0),
                ISNULL(@CanDelete, 0),
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@Type, 'Role')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AISkillPermission]
            (
                [SkillID],
                [RoleID],
                [UserID],
                [CanView],
                [CanRun],
                [CanEdit],
                [CanDelete],
                [Comments],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SkillID,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                ISNULL(@CanView, 0),
                ISNULL(@CanRun, 0),
                ISNULL(@CanEdit, 0),
                ISNULL(@CanDelete, 0),
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@Type, 'Role')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAISkillPermissions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: AI Skill Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillPermission] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: AI Skill Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: spUpdateAISkillPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AISkillPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAISkillPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAISkillPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAISkillPermission]
    @ID uniqueidentifier,
    @SkillID uniqueidentifier = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CanView bit = NULL,
    @CanRun bit = NULL,
    @CanEdit bit = NULL,
    @CanDelete bit = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AISkillPermission]
    SET
        [SkillID] = ISNULL(@SkillID, [SkillID]),
        [RoleID] = CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, [RoleID]) END,
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [CanView] = ISNULL(@CanView, [CanView]),
        [CanRun] = ISNULL(@CanRun, [CanRun]),
        [CanEdit] = ISNULL(@CanEdit, [CanEdit]),
        [CanDelete] = ISNULL(@CanDelete, [CanDelete]),
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [Type] = ISNULL(@Type, [Type]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAISkillPermissions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAISkillPermissions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AISkillPermission table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAISkillPermission]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAISkillPermission];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAISkillPermission
ON [${flyway:defaultSchema}].[AISkillPermission]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AISkillPermission]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AISkillPermission] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: AI Skill Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Skill Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Permissions
-- Item: spDeleteAISkillPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AISkillPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAISkillPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAISkillPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAISkillPermission]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AISkillPermission]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: AI Skill Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillPermission] TO [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: File Storage Account Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Storage Account Permissions
-- Item: spCreateFileStorageAccountPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR FileStorageAccountPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateFileStorageAccountPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission]
    @ID uniqueidentifier = NULL,
    @FileStorageAccountID uniqueidentifier,
    @Type nvarchar(20) = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @CanRead bit = NULL,
    @CanWrite bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[FileStorageAccountPermission]
            (
                [ID],
                [FileStorageAccountID],
                [Type],
                [UserID],
                [RoleID],
                [CanRead],
                [CanWrite]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @FileStorageAccountID,
                ISNULL(@Type, 'Role'),
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                ISNULL(@CanRead, 1),
                ISNULL(@CanWrite, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[FileStorageAccountPermission]
            (
                [FileStorageAccountID],
                [Type],
                [UserID],
                [RoleID],
                [CanRead],
                [CanWrite]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @FileStorageAccountID,
                ISNULL(@Type, 'Role'),
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                ISNULL(@CanRead, 1),
                ISNULL(@CanWrite, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwFileStorageAccountPermissions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: File Storage Account Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFileStorageAccountPermission] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for MCPServerConnectionPermission */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key MCPServerConnectionID in table MCPServerConnectionPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_MCPServerConnectionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MCPServerConnectionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_MCPServerConnectionID ON [${flyway:defaultSchema}].[MCPServerConnectionPermission] ([MCPServerConnectionID]);

-- Index for foreign key UserID in table MCPServerConnectionPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_UserID ON [${flyway:defaultSchema}].[MCPServerConnectionPermission] ([UserID]);

-- Index for foreign key RoleID in table MCPServerConnectionPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MCPServerConnectionPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MCPServerConnectionPermission_RoleID ON [${flyway:defaultSchema}].[MCPServerConnectionPermission] ([RoleID]);


/* Base View SQL for MJ: MCP Server Connection Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: vwMCPServerConnectionPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: MCP Server Connection Permissions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MCPServerConnectionPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMCPServerConnectionPermissions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions]
AS
SELECT
    m.*,
    MJMCPServerConnection_MCPServerConnectionID.[Name] AS [MCPServerConnection],
    MJUser_UserID.[Name] AS [User],
    MJRole_RoleID.[Name] AS [Role]
FROM
    [${flyway:defaultSchema}].[MCPServerConnectionPermission] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[MCPServerConnection] AS MJMCPServerConnection_MCPServerConnectionID
  ON
    [m].[MCPServerConnectionID] = MJMCPServerConnection_MCPServerConnectionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [m].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [m].[RoleID] = MJRole_RoleID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: MCP Server Connection Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: Permissions for vwMCPServerConnectionPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: MCP Server Connection Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: spCreateMCPServerConnectionPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MCPServerConnectionPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission]
    @ID uniqueidentifier = NULL,
    @MCPServerConnectionID uniqueidentifier,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @CanExecute bit = NULL,
    @CanModify bit = NULL,
    @CanViewCredentials bit = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MCPServerConnectionPermission]
            (
                [ID],
                [MCPServerConnectionID],
                [UserID],
                [RoleID],
                [CanExecute],
                [CanModify],
                [CanViewCredentials],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @MCPServerConnectionID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                ISNULL(@CanExecute, 1),
                ISNULL(@CanModify, 0),
                ISNULL(@CanViewCredentials, 0),
                ISNULL(@Type, 'Role')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MCPServerConnectionPermission]
            (
                [MCPServerConnectionID],
                [UserID],
                [RoleID],
                [CanExecute],
                [CanModify],
                [CanViewCredentials],
                [Type]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @MCPServerConnectionID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                ISNULL(@CanExecute, 1),
                ISNULL(@CanModify, 0),
                ISNULL(@CanViewCredentials, 0),
                ISNULL(@Type, 'Role')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: MCP Server Connection Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: MCP Server Connection Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: spUpdateMCPServerConnectionPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MCPServerConnectionPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission]
    @ID uniqueidentifier,
    @MCPServerConnectionID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @CanExecute bit = NULL,
    @CanModify bit = NULL,
    @CanViewCredentials bit = NULL,
    @Type nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    SET
        [MCPServerConnectionID] = ISNULL(@MCPServerConnectionID, [MCPServerConnectionID]),
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [RoleID] = CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, [RoleID]) END,
        [CanExecute] = ISNULL(@CanExecute, [CanExecute]),
        [CanModify] = ISNULL(@CanModify, [CanModify]),
        [CanViewCredentials] = ISNULL(@CanViewCredentials, [CanViewCredentials]),
        [Type] = ISNULL(@Type, [Type]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMCPServerConnectionPermissions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MCPServerConnectionPermission table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMCPServerConnectionPermission]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMCPServerConnectionPermission];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMCPServerConnectionPermission
ON [${flyway:defaultSchema}].[MCPServerConnectionPermission]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MCPServerConnectionPermission]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MCPServerConnectionPermission] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: MCP Server Connection Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: MCP Server Connection Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: MCP Server Connection Permissions
-- Item: spDeleteMCPServerConnectionPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MCPServerConnectionPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MCPServerConnectionPermission]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: MCP Server Connection Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMCPServerConnectionPermission] TO [cdp_Developer], [cdp_Integration];

