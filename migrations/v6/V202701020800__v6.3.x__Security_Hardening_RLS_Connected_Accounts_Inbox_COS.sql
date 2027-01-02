-- =============================================================================
-- MemberJunction Security Hardening — RLS, Connected Accounts, Inbox, COS & DB Grants
-- =============================================================================
-- Consolidated SQL Server migration paired with:
--   migrations-pg/v6/V202701020800__v6.3.x__Security_Hardening_RLS_Connected_Accounts_Inbox_COS.pg.sql
--
-- Scope:
--   1. Row-Level Security filters:
--      - F-01 / H2: Remove bare self-enrollment from UI: Agent Channel Participant Create.
--      - F-03: Restrict UI: Accessible AI Agent Notes shared branch to unscoped notes only.
--      - F-15 / M3 / M4: Harden Inbox non-shared row, account write, and entity-link filters.
--      - F-07 / F-09 / F-21 / F-43 / M1: Add missing RLS filters for Agent Channel Policy Rules,
--        Agent Session Bridges, Calendar Availability Accounts, Resource Permissions, and
--        Feedback Reviewer Conversation Detail Ratings.
--   2. EntityPermission hardening across COS, Calendar Availability, Inbox Messages,
--      Personal/Notification/Routine tables, Projects, Project Record Links, Artifacts/Files,
--      Conversation Skills, Conversation Compaction Runs, Resource Permissions, and Secret Store.
--   3. Entity & EntityField security flags + historical RecordChange purge on secrets/accounts.
--   4. Filtered unique index on InboxAccount(ChannelTypeID, AddressOrHandle) for agent mailboxes (M2).
--   5. Immutable ownership triggers: guard ID rekeying & drop db_owner bypass on Connected Account
--      triggers (F-36); guard CapabilityEnvelopeJSON on Conversation trigger (F-43).
--   6. Inbox stored procedure hardening (F-19): revoke cdp_UI EXECUTE on 10 server-internal
--      sync/reauth sprocs; enforce SESSION_CONTEXT(mj.user_id) ownership in outbox sprocs.
--   7. Least-privilege DB role grant cleanup (L4, F-41, M1, F-07, F-08, F-09).
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- =============================================================================
-- 1. Row-Level Security Filters (5 New + 5 Hardened)
-- =============================================================================

-- 1a. Feedback Reviewer: Rated Conversation Detail Ratings (F-43)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'Feedback Reviewer: Rated Conversation Detail Ratings',
    [Description] = N'Restricts Feedback Reviewer reads of MJ: Conversation Detail Ratings to ratings belonging to non-anchored, non-channel conversations.',
    [FilterText] = N'EXISTS (SELECT 1 FROM [__mj].[ConversationDetail] [cd] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = [ConversationDetailID] AND [c].[__mj_DeletedAt] IS NULL AND (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetail\" cd INNER JOIN \"__mj\".\"Conversation\" c ON c.\"ID\" = cd.\"ConversationID\" WHERE cd.\"ID\" = \"ConversationDetailID\" AND c.\"__mj_DeletedAt\" IS NULL AND ((c.\"AnchorType\" IS NULL OR c.\"LinkedEntityID\" IS NULL OR c.\"LinkedRecordID\" IS NULL) AND (c.\"TypeID\" IS NULL OR c.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'DE40784D-30A5-439D-B96E-7C595AC5821F';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'DE40784D-30A5-439D-B96E-7C595AC5821F',
    N'Feedback Reviewer: Rated Conversation Detail Ratings',
    N'Restricts Feedback Reviewer reads of MJ: Conversation Detail Ratings to ratings belonging to non-anchored, non-channel conversations.',
    N'EXISTS (SELECT 1 FROM [__mj].[ConversationDetail] [cd] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = [ConversationDetailID] AND [c].[__mj_DeletedAt] IS NULL AND (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))',
    N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetail\" cd INNER JOIN \"__mj\".\"Conversation\" c ON c.\"ID\" = cd.\"ConversationID\" WHERE cd.\"ID\" = \"ConversationDetailID\" AND c.\"__mj_DeletedAt\" IS NULL AND ((c.\"AnchorType\" IS NULL OR c.\"LinkedEntityID\" IS NULL OR c.\"LinkedRecordID\" IS NULL) AND (c.\"TypeID\" IS NULL OR c.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'DE40784D-30A5-439D-B96E-7C595AC5821F'
);
GO

-- 1b. UI: Own Agent Channel Policy Rules (F-07)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Own Agent Channel Policy Rules',
    [Description] = N'Restricts MJ: AI Agent Channel Policy Rules strictly to policy rules belonging to the calling user''s own AI Agent User Policy.',
    [FilterText] = N'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicyCommunicationChannel] [ch] INNER JOIN [__mj].[AIAgentUserPolicy] [p] ON [p].[ID] = [ch].[AgentUserPolicyID] WHERE [ch].[ID] = [AgentUserPolicyCommunicationChannelID] AND [p].[UserID] = ''{{UserID}}'')',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicyCommunicationChannel\" ch INNER JOIN \"__mj\".\"AIAgentUserPolicy\" p ON p.\"ID\" = ch.\"AgentUserPolicyID\" WHERE ch.\"ID\" = \"AgentUserPolicyCommunicationChannelID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '182F0828-4D2B-4361-8625-AA8772895B60';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '182F0828-4D2B-4361-8625-AA8772895B60',
    N'UI: Own Agent Channel Policy Rules',
    N'Restricts MJ: AI Agent Channel Policy Rules strictly to policy rules belonging to the calling user''s own AI Agent User Policy.',
    N'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicyCommunicationChannel] [ch] INNER JOIN [__mj].[AIAgentUserPolicy] [p] ON [p].[ID] = [ch].[AgentUserPolicyID] WHERE [ch].[ID] = [AgentUserPolicyCommunicationChannelID] AND [p].[UserID] = ''{{UserID}}'')',
    N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicyCommunicationChannel\" ch INNER JOIN \"__mj\".\"AIAgentUserPolicy\" p ON p.\"ID\" = ch.\"AgentUserPolicyID\" WHERE ch.\"ID\" = \"AgentUserPolicyCommunicationChannelID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = '182F0828-4D2B-4361-8625-AA8772895B60'
);
GO

-- 1c. UI: Own Agent Session Bridges (F-09)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Own Agent Session Bridges',
    [Description] = N'Restricts MJ: AI Agent Session Bridges strictly to bridges attached to an AI Agent Session owned by the calling user.',
    [FilterText] = N'EXISTS (SELECT 1 FROM [__mj].[AIAgentSession] [s] WHERE [s].[ID] = [AgentSessionID] AND [s].[UserID] = ''{{UserID}}'')',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSession\" s WHERE s.\"ID\" = \"AgentSessionID\" AND s.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
    N'UI: Own Agent Session Bridges',
    N'Restricts MJ: AI Agent Session Bridges strictly to bridges attached to an AI Agent Session owned by the calling user.',
    N'EXISTS (SELECT 1 FROM [__mj].[AIAgentSession] [s] WHERE [s].[ID] = [AgentSessionID] AND [s].[UserID] = ''{{UserID}}'')',
    N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSession\" s WHERE s.\"ID\" = \"AgentSessionID\" AND s.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'
);
GO

-- 1d. UI: Own Calendar Availability Accounts (M1)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Own Calendar Availability Accounts',
    [Description] = N'Restricts Calendar Availability Accounts and Projections strictly to rows owned by the calling user.',
    [FilterText] = N'[OwnerUserID] = ''{{UserID}}''',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
    N'UI: Own Calendar Availability Accounts',
    N'Restricts Calendar Availability Accounts and Projections strictly to rows owned by the calling user.',
    N'[OwnerUserID] = ''{{UserID}}''',
    N'{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'
);
GO

-- 1e. UI: Accessible Resource Permissions (F-21)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Accessible Resource Permissions',
    [Description] = N'Restricts MJ: Resource Permissions reads to rows targeting the caller or their roles, rows shared by the caller, or rows for Conversations, Projects, Dashboards, User Views, Lists, Transcripts, or Notetaker Sessions owned by the caller.',
    [FilterText] = N'([UserID] = ''{{UserID}}'' OR [SharedByUserID] = ''{{UserID}}'' OR ([Type] = N''Role'' AND [RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM [__mj].[Conversation] [c] WHERE LOWER(CAST([c].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [c].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM [__mj].[Project] [p] WHERE LOWER(CAST([p].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [p].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[Dashboard] [d] WHERE LOWER(CAST([d].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [d].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[UserView] [uv] WHERE LOWER(CAST([uv].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [uv].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM [__mj].[List] [l] WHERE LOWER(CAST([l].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [l].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM [__mj].[Transcript] [t] WHERE LOWER(CAST([t].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [t].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] [ns] WHERE LOWER(CAST([ns].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [ns].[OwnerUserID] = ''{{UserID}}'')))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR \"SharedByUserID\" = ''{{UserID}}'' OR (\"Type\" = ''Role'' AND \"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" c WHERE LOWER(c.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND c.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Project\" p WHERE LOWER(p.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND p.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Dashboard\" d WHERE LOWER(d.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND d.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"UserView\" uv WHERE LOWER(uv.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND uv.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"List\" l WHERE LOWER(l.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND l.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Transcript\" t WHERE LOWER(t.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND t.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" ns WHERE LOWER(ns.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND ns.\"OwnerUserID\" = ''{{UserID}}'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A',
    N'UI: Accessible Resource Permissions',
    N'Restricts MJ: Resource Permissions reads to rows targeting the caller or their roles, rows shared by the caller, or rows for Conversations, Projects, Dashboards, User Views, Lists, Transcripts, or Notetaker Sessions owned by the caller.',
    N'([UserID] = ''{{UserID}}'' OR [SharedByUserID] = ''{{UserID}}'' OR ([Type] = N''Role'' AND [RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM [__mj].[Conversation] [c] WHERE LOWER(CAST([c].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [c].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM [__mj].[Project] [p] WHERE LOWER(CAST([p].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [p].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[Dashboard] [d] WHERE LOWER(CAST([d].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [d].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[UserView] [uv] WHERE LOWER(CAST([uv].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [uv].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM [__mj].[List] [l] WHERE LOWER(CAST([l].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [l].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM [__mj].[Transcript] [t] WHERE LOWER(CAST([t].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [t].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] [ns] WHERE LOWER(CAST([ns].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [ns].[OwnerUserID] = ''{{UserID}}'')))',
    N'{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR \"SharedByUserID\" = ''{{UserID}}'' OR (\"Type\" = ''Role'' AND \"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" c WHERE LOWER(c.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND c.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Project\" p WHERE LOWER(p.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND p.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Dashboard\" d WHERE LOWER(d.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND d.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"UserView\" uv WHERE LOWER(uv.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND uv.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"List\" l WHERE LOWER(l.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND l.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Transcript\" t WHERE LOWER(t.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND t.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" ns WHERE LOWER(ns.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND ns.\"OwnerUserID\" = ''{{UserID}}'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'
);
GO

-- 1f. Harden UI: Agent Channel Participant Create (F-01 / H2)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Restricts creating AgentChannelParticipant rows strictly to the owning channel creator or an existing Initiator participant (blocks arbitrary self-enrollment).',
    [FilterText] = N'([AgentChannelID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[__mj_DeletedAt] IS NULL) AND ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' <> ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND ([AgentChannelID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[UserID] = ''{{UserID}}'' AND [c].[__mj_DeletedAt] IS NULL) OR [AgentChannelID] IN (SELECT [acp].[AgentChannelID] FROM [__mj].[AgentChannelParticipant] [acp] WHERE [acp].[UserID] = ''{{UserID}}'' AND [acp].[Role] = N''Initiator'')))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"AgentChannelID\" IN (SELECT c.\"ID\" FROM \"__mj\".\"Conversation\" c WHERE c.\"__mj_DeletedAt\" IS NULL) AND ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' <> ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (\"AgentChannelID\" IN (SELECT c.\"ID\" FROM \"__mj\".\"Conversation\" c WHERE c.\"UserID\" = ''{{UserID}}'' AND c.\"__mj_DeletedAt\" IS NULL) OR \"AgentChannelID\" IN (SELECT acp.\"AgentChannelID\" FROM \"__mj\".\"AgentChannelParticipant\" acp WHERE acp.\"UserID\" = ''{{UserID}}'' AND acp.\"Role\" = ''Initiator'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '77BDB024-9D7F-4F50-92D6-139BD7F14551';
GO

-- 1g. Harden UI: Accessible AI Agent Notes (F-03)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Restricts MJ: AI Agent Notes reads to the current user''s own personal notes (UserID = ''{{UserID}}''), truly global unscoped notes (UserID IS NULL AND PrimaryScopeRecordID IS NULL AND SourceConversationID IS NULL) with no AgentID or an AI Agent readable by the current user, Owner-type users, and the System user.',
    [FilterText] = N'([UserID] = ''{{UserID}}'' OR ([UserID] IS NULL AND [PrimaryScopeRecordID] IS NULL AND [SourceConversationID] IS NULL AND ([AgentID] IS NULL OR EXISTS (SELECT 1 FROM [__mj].[AIAgent] [a] WHERE [a].[ID] = [AgentID] AND ([a].[OwnerUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] = [a].[ID] AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [u].[ID] = ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'')))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR (\"UserID\" IS NULL AND \"PrimaryScopeRecordID\" IS NULL AND \"SourceConversationID\" IS NULL AND (\"AgentID\" IS NULL OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" a WHERE a.\"ID\" = \"AgentID\" AND (a.\"OwnerUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" = a.\"ID\" AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (BTRIM(u.\"Type\") = ''Owner'' OR u.\"ID\" = ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '49E3DE3F-6C49-41E5-8A42-E9F12B8C8655';
GO

-- 1h. Harden Unified Inbox RLS filters (F-15 / M3 / M4)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Restricts raw UI reads, creates, updates, and deletes on Inbox threads and messages strictly to the owning user AND an owned non-shared InboxAccount (blocks cross-account spoofing and Org Shared access).',
    [FilterText] = N'([OwnerUserID] = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM [__mj].[InboxAccount] [a] WHERE [a].[ID] = [AccountID] AND [a].[OwnerUserID] = ''{{UserID}}'' AND [a].[AccountScope] <> N''Org Shared''))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM \"__mj\".\"InboxAccount\" a WHERE a.\"ID\" = \"AccountID\" AND a.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"AccountScope\" <> ''Org Shared''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD';

UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Restricts UI Create/Update/Delete on Inbox accounts strictly to the caller''s own Personal scope rows without direct CredentialID or AgentID binding (prevents Org Shared/Native Virtual self-promotion, credential hijacking, and agent-mailbox hijacking).',
    [FilterText] = N'([OwnerUserID] = ''{{UserID}}'' AND [AccountScope] = N''Personal'' AND [CredentialID] IS NULL AND [AgentID] IS NULL)',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' AND \"AccountScope\" = ''Personal'' AND \"CredentialID\" IS NULL AND \"AgentID\" IS NULL)"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'E29CEB13-049F-4A9C-AC16-D5DAAB4DEEF5';

UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Restricts raw UI reads and writes of Inbox Entity Links strictly to ResolvedForUserID = ''{{UserID}}'' on an owned non-shared InboxThread/InboxAccount (Shared Snapshots are exposed through server operations after live target-record RLS/FLS verification).',
    [FilterText] = N'([ResolvedForUserID] = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM [__mj].[InboxThread] [t] INNER JOIN [__mj].[InboxAccount] [a] ON [a].[ID] = [t].[AccountID] WHERE [t].[ID] = [ThreadID] AND [t].[OwnerUserID] = ''{{UserID}}'' AND [a].[OwnerUserID] = ''{{UserID}}'' AND [a].[AccountScope] <> N''Org Shared''))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"ResolvedForUserID\" = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM \"__mj\".\"InboxThread\" t INNER JOIN \"__mj\".\"InboxAccount\" a ON a.\"ID\" = t.\"AccountID\" WHERE t.\"ID\" = \"ThreadID\" AND t.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"AccountScope\" <> ''Org Shared''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '38C18DD1-A2C4-416C-92A8-91237263B8F4';
GO

-- 1i. Seed Cross-App Projects RLS filters so post-migrate RLS reconciliation compiles native policies immediately
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Project Record Links - Readable Projects',
    [Description] = N'Allows reading MJ: Project Record Links for projects the current user owns, shares via RecordAccessGrant, or can read as Public/Everyone.',
    [FilterText] = N'([ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ProjectID] IN (SELECT [rag_b].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}''))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ProjectID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '0FD335B5-533F-4F43-AA3C-2A2DE03D4777',
    N'UI: Project Record Links - Readable Projects',
    N'Allows reading MJ: Project Record Links for projects the current user owns, shares via RecordAccessGrant, or can read as Public/Everyone.',
    N'([ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ProjectID] IN (SELECT [rag_b].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}''))',
    N'{"FilterText":{"postgresql":"(\"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ProjectID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'
);

UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Project Record Links - Editable Projects',
    [Description] = N'Restricts creating, updating, or deleting MJ: Project Record Links to projects the current user owns or holds Edit/Owner RecordAccessGrant on.',
    [FilterText] = N'(EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}'') OR [ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanUpdate] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}'') OR \"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanUpdate\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = '2C6EFA2F-56D6-4CD5-8450-251041AD204F';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '2C6EFA2F-56D6-4CD5-8450-251041AD204F',
    N'UI: Project Record Links - Editable Projects',
    N'Restricts creating, updating, or deleting MJ: Project Record Links to projects the current user owns or holds Edit/Owner RecordAccessGrant on.',
    N'(EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}'') OR [ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanUpdate] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())))',
    N'{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}'') OR \"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanUpdate\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'
);

UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Name] = N'UI: Agent User Policy Projects - Own Policy Rows Only',
    [Description] = N'Inherits the parent MJ: AI Agent User Policies ownership rule so users can only view or modify project scope entries on their own agent user policies.',
    [FilterText] = N'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicy] [p] WHERE [p].[ID] = [AIAgentUserPolicyID] AND [p].[UserID] = ''{{UserID}}'')',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicy\" p WHERE p.\"ID\" = \"AIAgentUserPolicyID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE [ID] = 'E8841EA6-E586-46C4-8482-382092078295';

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'E8841EA6-E586-46C4-8482-382092078295',
    N'UI: Agent User Policy Projects - Own Policy Rows Only',
    N'Inherits the parent MJ: AI Agent User Policies ownership rule so users can only view or modify project scope entries on their own agent user policies.',
    N'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicy] [p] WHERE [p].[ID] = [AIAgentUserPolicyID] AND [p].[UserID] = ''{{UserID}}'')',
    N'{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicy\" p WHERE p.\"ID\" = \"AIAgentUserPolicyID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'E8841EA6-E586-46C4-8482-382092078295'
);
GO

-- =============================================================================
-- 2. EntityPermission Hardening
-- =============================================================================
-- Role IDs (immutable baseline):
--   UI          = E0AFCCEC-6A37-EF11-86D4-000D3A4E707E
--   Developer   = DEAFCCEC-6A37-EF11-86D4-000D3A4E707E
--   Integration = DFAFCCEC-6A37-EF11-86D4-000D3A4E707E
--   System      = D372EE5D-E56D-472C-B2E7-3D26B81548C1
--   Support     = 9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02

-- 2a. M1: Lock down MJ: Calendar Availability Accounts & Projections (UI/Developer/Integration = 0/0/0/0 + owner RLS; System = 1/1/1/1)
UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0,
    ep.[ReadRLSFilterID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
    ep.[CreateRLSFilterID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
    ep.[UpdateRLSFilterID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
    ep.[DeleteRLSFilterID] = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] IN (N'MJ: Calendar Availability Accounts', N'MJ: Calendar Availability Projections')
  AND ep.[RoleID] IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], r.[ID], N'Allow', 0, 0, 0, 0,
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2',
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'
FROM [${flyway:defaultSchema}].[Entity] e
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] IN (
    'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
)
WHERE e.[Name] IN (N'MJ: Calendar Availability Accounts', N'MJ: Calendar Availability Projections')
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

-- 2b. F-07: MJ: AI Agent Channel Policy Rules (UI: owner-policy RLS R/C/U/D; Developer/Integration: 0/0/0/0)
UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = '182F0828-4D2B-4361-8625-AA8772895B60',
    ep.[CreateRLSFilterID] = '182F0828-4D2B-4361-8625-AA8772895B60',
    ep.[UpdateRLSFilterID] = '182F0828-4D2B-4361-8625-AA8772895B60',
    ep.[DeleteRLSFilterID] = '182F0828-4D2B-4361-8625-AA8772895B60'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: AI Agent Channel Policy Rules'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 1, 1, 1, 1,
       '182F0828-4D2B-4361-8625-AA8772895B60',
       '182F0828-4D2B-4361-8625-AA8772895B60',
       '182F0828-4D2B-4361-8625-AA8772895B60',
       '182F0828-4D2B-4361-8625-AA8772895B60'
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] = N'MJ: AI Agent Channel Policy Rules'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );
GO

-- 2c. F-08: MJ: AI Agent Channel Rate Ledgers (UI/Developer/Integration: 0/0/0/0)
UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: AI Agent Channel Rate Ledgers'
  AND ep.[RoleID] IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT e.[ID], r.[ID], N'Allow', 0, 0, 0, 0
FROM [${flyway:defaultSchema}].[Entity] e
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] IN (
    'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
)
WHERE e.[Name] = N'MJ: AI Agent Channel Rate Ledgers'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

-- 2d. F-09: MJ: AI Agent Session Bridges (UI: session-owner RLS R/C/U/D; Developer/Integration: 0/0/0/0)
UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
    ep.[CreateRLSFilterID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
    ep.[UpdateRLSFilterID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
    ep.[DeleteRLSFilterID] = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: AI Agent Session Bridges'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 1, 1, 1, 1,
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D',
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] = N'MJ: AI Agent Session Bridges'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );
GO

-- 2e. F-07 / F-09 / F-10 / F-21 / F-41 / M5: Zero Developer & Integration on personal/COS/Projects/Compaction tables
UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] IN (
    N'MJ: AI Agent Channel Policy Rules',
    N'MJ: AI Agent Session Bridges',
    N'MJ: User Notifications',
    N'MJ: User Notification Preferences',
    N'MJ: User Routines',
    N'MJ: User Routine Runs',
    N'MJ: User Routine Recipients',
    N'MJ: AI Agent Sessions',
    N'MJ: AI Agent Session Channels',
    N'MJ: AI Agent Session Bridge Participants',
    N'MJ: AI Agent Notes',
    N'MJ: User Push Devices',
    N'MJ: O Auth Authorization States',
    N'MJ: Projects',
    N'MJ: Project Record Links',
    N'MJ: AI Agent User Policy Projects',
    N'MJ: Conversation Compaction Runs'
)
  AND ep.[RoleID] IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT e.[ID], r.[ID], N'Allow', 0, 0, 0, 0
FROM [${flyway:defaultSchema}].[Entity] e
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] IN (
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
)
WHERE e.[Name] IN (
    N'MJ: AI Agent Channel Policy Rules',
    N'MJ: AI Agent Session Bridges',
    N'MJ: User Notifications',
    N'MJ: User Notification Preferences',
    N'MJ: User Routines',
    N'MJ: User Routine Runs',
    N'MJ: User Routine Recipients',
    N'MJ: AI Agent Sessions',
    N'MJ: AI Agent Session Channels',
    N'MJ: AI Agent Session Bridge Participants',
    N'MJ: AI Agent Notes',
    N'MJ: User Push Devices',
    N'MJ: O Auth Authorization States',
    N'MJ: Projects',
    N'MJ: Project Record Links',
    N'MJ: AI Agent User Policy Projects',
    N'MJ: Conversation Compaction Runs'
)
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

-- 2e-bis. F-10: Scope Developer & Integration on MJ: AI Agent Requests with UI: Own AI Agent Requests (RCU-, no Delete)
-- Eliminates cross-user reads/writes while preserving Developer-role Canon proposer & steward workflows.
UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 0,
    ep.[ReadRLSFilterID] = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
    ep.[CreateRLSFilterID] = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
    ep.[UpdateRLSFilterID] = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
    ep.[DeleteRLSFilterID] = NULL
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: AI Agent Requests'
  AND ep.[RoleID] IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], r.[ID], N'Allow', 1, 1, 1, 0,
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A',
       NULL
FROM [${flyway:defaultSchema}].[Entity] e
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] IN (
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
)
WHERE e.[Name] = N'MJ: AI Agent Requests'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

-- Ensure System role has full CRUD on all newly hardened entities
INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT e.[ID], 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] IN (
    N'MJ: Calendar Availability Accounts',
    N'MJ: Calendar Availability Projections',
    N'MJ: AI Agent Channel Policy Rules',
    N'MJ: AI Agent Channel Rate Ledgers',
    N'MJ: AI Agent Session Bridges',
    N'MJ: Resource Permissions',
    N'MJ: Conversation Compaction Runs',
    N'MJ: Project Record Links',
    N'MJ: AI Agent User Policy Projects'
)
  AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Role] WHERE [ID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1')
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1' AND ep.[Type] = N'Allow'
  );
GO

-- 2e-ter. Seed UI RLS-scoped EntityPermissions for MJ: Project Record Links & MJ: AI Agent User Policy Projects
-- (matching metadata/entity-permissions/.cross-app-projects-permissions.json so post-migrate RLS reconciliation creates policies immediately)
UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777',
    ep.[CreateRLSFilterID] = '2C6EFA2F-56D6-4CD5-8450-251041AD204F',
    ep.[UpdateRLSFilterID] = '2C6EFA2F-56D6-4CD5-8450-251041AD204F',
    ep.[DeleteRLSFilterID] = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Project Record Links'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 1, 1, 1, 1,
       '0FD335B5-533F-4F43-AA3C-2A2DE03D4777',
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F',
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F',
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F'
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] = N'MJ: Project Record Links'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = 'E8841EA6-E586-46C4-8482-382092078295',
    ep.[CreateRLSFilterID] = 'E8841EA6-E586-46C4-8482-382092078295',
    ep.[UpdateRLSFilterID] = 'E8841EA6-E586-46C4-8482-382092078295',
    ep.[DeleteRLSFilterID] = 'E8841EA6-E586-46C4-8482-382092078295'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: AI Agent User Policy Projects'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] (
    [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete],
    [ReadRLSFilterID], [CreateRLSFilterID], [UpdateRLSFilterID], [DeleteRLSFilterID]
)
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 1, 1, 1, 1,
       'E8841EA6-E586-46C4-8482-382092078295',
       'E8841EA6-E586-46C4-8482-382092078295',
       'E8841EA6-E586-46C4-8482-382092078295',
       'E8841EA6-E586-46C4-8482-382092078295'
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] = N'MJ: AI Agent User Policy Projects'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );

-- Align Widget Guest ReadRLSFilterID on the 4 user-owned tables with committed metadata
-- (Magic Link: Own Non-Anonymous Rows by UserID) so post-migrate RLS policies match metadata with zero drift.
UPDATE ep
SET ep.[ReadRLSFilterID] = '5171E177-5260-48BF-AA97-E30E5A9E54E5'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] IN (
    N'MJ: User Notifications',
    N'MJ: User Notification Preferences',
    N'MJ: User Record Logs',
    N'MJ: User Settings'
)
  AND ep.[RoleID] = '4B790B85-FEBA-4AA2-ACE4-E4A70EB9C292'
  AND ep.[Type] = N'Allow'
  AND EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
      WHERE [ID] = '5171E177-5260-48BF-AA97-E30E5A9E54E5'
  );
GO

-- 2f. F-15: Align MJ: Inbox Messages CreateRLSFilterID to UI: Own Non-Shared Inbox Rows
UPDATE ep
SET ep.[CreateRLSFilterID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Inbox Messages'
  AND ep.[RoleID] IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';
GO

-- 2g. F-21: Attach Read/Update/Delete RLS to MJ: Resource Permissions & Read RLS to MJ: Conversation Compaction Runs
UPDATE ep
SET ep.[ReadRLSFilterID] = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A',
    ep.[UpdateRLSFilterID] = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A',
    ep.[DeleteRLSFilterID] = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Resource Permissions'
  AND ep.[RoleID] IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0,
    ep.[ReadRLSFilterID] = '4F736A20-451F-4A2C-B8CE-56EDC63DDBA3'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Conversation Compaction Runs'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [ReadRLSFilterID])
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 1, 0, 0, 0, '4F736A20-451F-4A2C-B8CE-56EDC63DDBA3'
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] = N'MJ: Conversation Compaction Runs'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );
GO

-- 2h. F-33: Restrict UI CanRead on secret/credential/integration metadata tables
UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] IN (
    N'MJ: O Auth Tokens',
    N'MJ: AI Agent Credentials',
    N'MJ: AI Credential Bindings',
    N'MJ: Company Integrations'
)
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT e.[ID], 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E', N'Allow', 0, 0, 0, 0
FROM [${flyway:defaultSchema}].[Entity] e
WHERE e.[Name] IN (
    N'MJ: O Auth Tokens',
    N'MJ: AI Agent Credentials',
    N'MJ: AI Credential Bindings',
    N'MJ: Company Integrations'
)
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND ep.[Type] = N'Allow'
  );
GO

-- 2i. F-40: Attach Conversation RLS filters to MJ: Conversation Skills
UPDATE ep
SET ep.[ReadRLSFilterID] = '1C886D5B-8C31-4B31-B428-5DCC1DE9463A',
    ep.[CreateRLSFilterID] = '32D51146-3C51-4AF2-86E2-1CD700B034D6',
    ep.[UpdateRLSFilterID] = '32D51146-3C51-4AF2-86E2-1CD700B034D6'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Conversation Skills'
  AND ep.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
  AND ep.[Type] = N'Allow';

UPDATE ep
SET ep.[ReadRLSFilterID] = '69C8C429-4714-4028-8819-124F903D2393'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
WHERE e.[Name] = N'MJ: Conversation Skills'
  AND ep.[RoleID] = '9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02'
  AND ep.[Type] = N'Allow';
GO

-- 2j. F-42: Align Developer & Integration CRUD + RLS filters with UI across Artifact/Collection/File family
UPDATE ep
SET ep.[CanRead] = ui.[CanRead],
    ep.[CanCreate] = ui.[CanCreate],
    ep.[CanUpdate] = ui.[CanUpdate],
    ep.[CanDelete] = ui.[CanDelete],
    ep.[ReadRLSFilterID] = ui.[ReadRLSFilterID],
    ep.[CreateRLSFilterID] = ui.[CreateRLSFilterID],
    ep.[UpdateRLSFilterID] = ui.[UpdateRLSFilterID],
    ep.[DeleteRLSFilterID] = ui.[DeleteRLSFilterID]
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
INNER JOIN [${flyway:defaultSchema}].[EntityPermission] ui
    ON ui.[EntityID] = ep.[EntityID]
   AND ui.[RoleID] = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'
   AND ui.[Type] = N'Allow'
WHERE e.[Name] IN (
    N'MJ: Artifacts',
    N'MJ: Collections',
    N'MJ: Artifact Versions',
    N'MJ: Artifact Version Attributes',
    N'MJ: Artifact Permissions',
    N'MJ: Collection Permissions',
    N'MJ: Collection Artifacts',
    N'MJ: Files',
    N'MJ: File Entity Record Links',
    N'MJ: Record Artifacts',
    N'MJ: Artifact Renditions'
)
  AND ep.[RoleID] IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'
  )
  AND ep.[Type] = N'Allow';
GO

-- 2k. F-43: Attach Feedback Reviewer: Rated Conversation Detail Ratings filter
UPDATE ep
SET ep.[ReadRLSFilterID] = 'DE40784D-30A5-439D-B96E-7C595AC5821F'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE e.[Name] = N'MJ: Conversation Detail Ratings'
  AND r.[Name] = N'Feedback Reviewer'
  AND ep.[Type] = N'Allow';
GO

-- =============================================================================
-- 3. Entity & EntityField Security Flags + RecordChange Purge (F-02, F-07..F-09, F-45, F-46, M1)
-- =============================================================================

UPDATE [${flyway:defaultSchema}].[Entity]
SET [AllowCaching] = 0,
    [AllowUserSearchAPI] = 0
WHERE [Name] IN (
    N'MJ: AI Agent Channel Policy Rules',
    N'MJ: AI Agent Channel Rate Ledgers',
    N'MJ: AI Agent Session Bridges',
    N'MJ: Calendar Availability Accounts',
    N'MJ: Calendar Availability Projections'
);

UPDATE [${flyway:defaultSchema}].[Entity]
SET [TrackRecordChanges] = 0
WHERE [Name] IN (
    N'MJ: Credentials',
    N'MJ: User Connected Accounts'
);

UPDATE [${flyway:defaultSchema}].[Entity]
SET [TrackRecordChanges] = 0,
    [AllowCaching] = 0
WHERE [Name] = N'MJ: Inbox Categories';

UPDATE ef
SET ef.[AllowUpdateAPI] = 0
FROM [${flyway:defaultSchema}].[EntityField] ef
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ef.[EntityID]
WHERE e.[Name] = N'MJ: Conversations'
  AND ef.[Name] = N'RecordingFileID';

-- F-45: Purge historical RecordChange snapshots containing encrypted credential blobs / disconnected account emails
-- Clear non-cascading FK references (RestoredFromID self-FK and VersionLabelItem.RecordChangeID) first.
UPDATE [${flyway:defaultSchema}].[RecordChange]
SET [RestoredFromID] = NULL
WHERE [RestoredFromID] IN (
    SELECT rc.[ID]
    FROM [${flyway:defaultSchema}].[RecordChange] rc
    INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = rc.[EntityID]
    WHERE e.[Name] IN (N'MJ: Credentials', N'MJ: User Connected Accounts')
);

DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem]
WHERE [RecordChangeID] IN (
    SELECT rc.[ID]
    FROM [${flyway:defaultSchema}].[RecordChange] rc
    INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = rc.[EntityID]
    WHERE e.[Name] IN (N'MJ: Credentials', N'MJ: User Connected Accounts')
);

DELETE FROM [${flyway:defaultSchema}].[RecordChange]
WHERE [EntityID] IN (
    SELECT [ID]
    FROM [${flyway:defaultSchema}].[Entity]
    WHERE [Name] IN (N'MJ: Credentials', N'MJ: User Connected Accounts')
);
GO

-- =============================================================================
-- 4. Filtered Unique Index on Agent Inbox Mailboxes (M2)
-- =============================================================================

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxAccount_ChannelType_Address_Agent]
    ON [${flyway:defaultSchema}].[InboxAccount] ([ChannelTypeID], [AddressOrHandle])
    WHERE [AgentID] IS NOT NULL AND [AddressOrHandle] IS NOT NULL;
GO

-- =============================================================================
-- 5. Immutable Ownership & CapabilityEnvelope Triggers (F-36, F-43)
-- =============================================================================

-- F-36: Guard ID rekeying and remove broad db_owner bypass on all 3 Connected Account ownership triggers
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccount_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([UserID]) OR UPDATE([TypeID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on UserConnectedAccount cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (i.[TypeID] <> d.[TypeID] OR (i.[TypeID] IS NULL AND d.[TypeID] IS NOT NULL) OR (i.[TypeID] IS NOT NULL AND d.[TypeID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or account type columns on UserConnectedAccount cannot be modified.', 1;
    END
END
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccountToken_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccountToken]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([UserConnectedAccountID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on UserConnectedAccountToken cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserConnectedAccountID] <> d.[UserConnectedAccountID] OR (i.[UserConnectedAccountID] IS NULL AND d.[UserConnectedAccountID] IS NOT NULL) OR (i.[UserConnectedAccountID] IS NOT NULL AND d.[UserConnectedAccountID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column UserConnectedAccountID on UserConnectedAccountToken cannot be modified.', 1;
    END
END
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccountBinding_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccountBinding]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([UserID]) OR UPDATE([UserConnectedAccountID]) OR UPDATE([TargetEntityID]) OR UPDATE([TargetRecordID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on UserConnectedAccountBinding cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (i.[UserConnectedAccountID] <> d.[UserConnectedAccountID] OR (i.[UserConnectedAccountID] IS NULL AND d.[UserConnectedAccountID] IS NOT NULL) OR (i.[UserConnectedAccountID] IS NOT NULL AND d.[UserConnectedAccountID] IS NULL))
           OR (i.[TargetEntityID] <> d.[TargetEntityID] OR (i.[TargetEntityID] IS NULL AND d.[TargetEntityID] IS NOT NULL) OR (i.[TargetEntityID] IS NOT NULL AND d.[TargetEntityID] IS NULL))
           OR (i.[TargetRecordID] <> d.[TargetRecordID] OR (i.[TargetRecordID] IS NULL AND d.[TargetRecordID] IS NOT NULL) OR (i.[TargetRecordID] IS NOT NULL AND d.[TargetRecordID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or binding target columns on UserConnectedAccountBinding cannot be modified.', 1;
    END
END
GO

-- F-43: Guard CapabilityEnvelopeJSON & RecordingFileID against non-System/non-bypass mutation in trgConversation_ImmutableOwnership
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversation_ImmutableOwnership]
ON [${flyway:defaultSchema}].[Conversation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    DECLARE @tsTrigId INT = [${flyway:defaultSchema}].[fn_mj_rls_trigger_object_id](N'trgUpdateConversation');
    IF @tsTrigId IS NOT NULL AND TRIGGER_NESTLEVEL(@tsTrigId) > 0
        RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR CHARINDEX(
            N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,',
            N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N','
          ) > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'Conversation') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on Conversation cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (i.[TypeID] <> d.[TypeID] OR (i.[TypeID] IS NULL AND d.[TypeID] IS NOT NULL) OR (i.[TypeID] IS NOT NULL AND d.[TypeID] IS NULL))
           OR (i.[AnchorType] <> d.[AnchorType] OR (i.[AnchorType] IS NULL AND d.[AnchorType] IS NOT NULL) OR (i.[AnchorType] IS NOT NULL AND d.[AnchorType] IS NULL))
           OR (i.[LinkedEntityID] <> d.[LinkedEntityID] OR (i.[LinkedEntityID] IS NULL AND d.[LinkedEntityID] IS NOT NULL) OR (i.[LinkedEntityID] IS NOT NULL AND d.[LinkedEntityID] IS NULL))
           OR (i.[LinkedRecordID] <> d.[LinkedRecordID] OR (i.[LinkedRecordID] IS NULL AND d.[LinkedRecordID] IS NOT NULL) OR (i.[LinkedRecordID] IS NOT NULL AND d.[LinkedRecordID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or anchor columns on Conversation cannot be modified.', 1;
    END

    -- F-43 / F-02: CapabilityEnvelopeJSON and RecordingFileID are server-managed; block non-System/non-bypass mutations
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[CapabilityEnvelopeJSON] <> d.[CapabilityEnvelopeJSON]
               OR (i.[CapabilityEnvelopeJSON] IS NULL AND d.[CapabilityEnvelopeJSON] IS NOT NULL)
               OR (i.[CapabilityEnvelopeJSON] IS NOT NULL AND d.[CapabilityEnvelopeJSON] IS NULL))
           OR (i.[RecordingFileID] <> d.[RecordingFileID]
               OR (i.[RecordingFileID] IS NULL AND d.[RecordingFileID] IS NOT NULL)
               OR (i.[RecordingFileID] IS NOT NULL AND d.[RecordingFileID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Server-managed columns CapabilityEnvelopeJSON and RecordingFileID on Conversation cannot be modified by non-System callers.', 1;
    END

    DECLARE @callerUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[__mj_DeletedAt] <> d.[__mj_DeletedAt]
               OR (i.[__mj_DeletedAt] IS NULL AND d.[__mj_DeletedAt] IS NOT NULL)
               OR (i.[__mj_DeletedAt] IS NOT NULL AND d.[__mj_DeletedAt] IS NULL))
          AND LOWER(CONVERT(NVARCHAR(36), d.[UserID])) <> @callerUserId
    )
    BEGIN
        THROW 51002, N'Only the conversation owner may soft-delete or restore a Conversation.', 1;
    END

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[__mj_DeletedAt] IS NOT NULL
          AND i.[__mj_DeletedAt] IS NOT NULL
    )
    BEGIN
        THROW 51002, N'Soft-deleted Conversation rows cannot be modified unless being restored by the owner.', 1;
    END

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[AnchorType] = N'Field'
          AND LOWER(CONVERT(NVARCHAR(36), d.[UserID])) <> @callerUserId
          AND (
              (i.[Name] <> d.[Name] OR (i.[Name] IS NULL AND d.[Name] IS NOT NULL) OR (i.[Name] IS NOT NULL AND d.[Name] IS NULL))
              OR (i.[Description] <> d.[Description] OR (i.[Description] IS NULL AND d.[Description] IS NOT NULL) OR (i.[Description] IS NOT NULL AND d.[Description] IS NULL))
              OR (i.[ExternalID] <> d.[ExternalID] OR (i.[ExternalID] IS NULL AND d.[ExternalID] IS NOT NULL) OR (i.[ExternalID] IS NOT NULL AND d.[ExternalID] IS NULL))
              OR (i.[IsArchived] <> d.[IsArchived] OR (i.[IsArchived] IS NULL AND d.[IsArchived] IS NOT NULL) OR (i.[IsArchived] IS NOT NULL AND d.[IsArchived] IS NULL))
              OR (i.[IsPinned] <> d.[IsPinned] OR (i.[IsPinned] IS NULL AND d.[IsPinned] IS NOT NULL) OR (i.[IsPinned] IS NOT NULL AND d.[IsPinned] IS NULL))
              OR (i.[ProjectID] <> d.[ProjectID] OR (i.[ProjectID] IS NULL AND d.[ProjectID] IS NOT NULL) OR (i.[ProjectID] IS NOT NULL AND d.[ProjectID] IS NULL))
              OR (i.[ParentID] <> d.[ParentID] OR (i.[ParentID] IS NULL AND d.[ParentID] IS NOT NULL) OR (i.[ParentID] IS NOT NULL AND d.[ParentID] IS NULL))
              OR (i.[EnvironmentID] <> d.[EnvironmentID] OR (i.[EnvironmentID] IS NULL AND d.[EnvironmentID] IS NOT NULL) OR (i.[EnvironmentID] IS NOT NULL AND d.[EnvironmentID] IS NULL))
              OR (i.[DataContextID] <> d.[DataContextID] OR (i.[DataContextID] IS NULL AND d.[DataContextID] IS NOT NULL) OR (i.[DataContextID] IS NOT NULL AND d.[DataContextID] IS NULL))
              OR (i.[ApplicationScope] <> d.[ApplicationScope] OR (i.[ApplicationScope] IS NULL AND d.[ApplicationScope] IS NOT NULL) OR (i.[ApplicationScope] IS NOT NULL AND d.[ApplicationScope] IS NULL))
              OR (i.[ApplicationID] <> d.[ApplicationID] OR (i.[ApplicationID] IS NULL AND d.[ApplicationID] IS NOT NULL) OR (i.[ApplicationID] IS NOT NULL AND d.[ApplicationID] IS NULL))
              OR (i.[DefaultAgentID] <> d.[DefaultAgentID] OR (i.[DefaultAgentID] IS NULL AND d.[DefaultAgentID] IS NOT NULL) OR (i.[DefaultAgentID] IS NOT NULL AND d.[DefaultAgentID] IS NULL))
              OR (i.[AdditionalData] <> d.[AdditionalData] OR (i.[AdditionalData] IS NULL AND d.[AdditionalData] IS NOT NULL) OR (i.[AdditionalData] IS NOT NULL AND d.[AdditionalData] IS NULL))
              OR (i.[RecordingFileID] <> d.[RecordingFileID] OR (i.[RecordingFileID] IS NULL AND d.[RecordingFileID] IS NOT NULL) OR (i.[RecordingFileID] IS NOT NULL AND d.[RecordingFileID] IS NULL))
              OR (i.[EgressID] <> d.[EgressID] OR (i.[EgressID] IS NULL AND d.[EgressID] IS NOT NULL) OR (i.[EgressID] IS NOT NULL AND d.[EgressID] IS NULL))
              OR (i.[VisitorKey] <> d.[VisitorKey] OR (i.[VisitorKey] IS NULL AND d.[VisitorKey] IS NOT NULL) OR (i.[VisitorKey] IS NOT NULL AND d.[VisitorKey] IS NULL))
              OR (i.[LastConversationID] <> d.[LastConversationID] OR (i.[LastConversationID] IS NULL AND d.[LastConversationID] IS NOT NULL) OR (i.[LastConversationID] IS NOT NULL AND d.[LastConversationID] IS NULL))
              OR (i.[AnchorKey] <> d.[AnchorKey] OR (i.[AnchorKey] IS NULL AND d.[AnchorKey] IS NOT NULL) OR (i.[AnchorKey] IS NOT NULL AND d.[AnchorKey] IS NULL))
              OR (i.[AnchorMetadata] <> d.[AnchorMetadata] OR (i.[AnchorMetadata] IS NULL AND d.[AnchorMetadata] IS NOT NULL) OR (i.[AnchorMetadata] IS NOT NULL AND d.[AnchorMetadata] IS NULL))
              OR (i.[TestRunID] <> d.[TestRunID] OR (i.[TestRunID] IS NULL AND d.[TestRunID] IS NOT NULL) OR (i.[TestRunID] IS NOT NULL AND d.[TestRunID] IS NULL))
          )
    )
    BEGIN
        THROW 51002, N'Non-owner updates on field-anchored conversations may only modify resolution or status fields.', 1;
    END
END
GO

-- =============================================================================
-- 6. Inbox Stored Procedure Hardening (F-19)
-- =============================================================================

-- 6a. Revoke EXECUTE on all 10 server-internal Inbox sync/reauth sprocs from cdp_UI / Developer / Integration / PUBLIC
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAcquireAccountSyncLease] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxRenewAccountSyncLease] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertAccountSyncLeaseHeld] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimReauthNotificationDelivery] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertReauthClaimHeld] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
GO

-- 6b. Enforce SESSION_CONTEXT(mj.user_id) ownership check in cdp_UI-callable outbox sprocs
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxClaimMessageForSend]
    @ID UNIQUEIDENTIFIER,
    @OwnerUserID UNIQUEIDENTIFIER,
    @ExpectedState NVARCHAR(20)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @isBypassOrSystem BIT = CASE
        WHEN IS_MEMBER(N'mj_rls_bypass') = 1
          OR CHARINDEX(
                N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,',
                N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N','
             ) > 0
        THEN 1 ELSE 0 END;

    IF @isBypassOrSystem = 0
    BEGIN
        DECLARE @sessionUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));
        IF @sessionUserId = N'' OR @sessionUserId <> LOWER(CONVERT(NVARCHAR(36), @OwnerUserID))
        BEGIN
            THROW 51002, N'Caller session identity does not match OwnerUserID for spInboxClaimMessageForSend.', 1;
        END
    END

    UPDATE [${flyway:defaultSchema}].[InboxMessage]
    SET [OutboxState] = N'Sending',
        [IsDraft] = 0,
        [OutboxClaimedAt] = SYSDATETIMEOFFSET(),
        [OutboxError] = NULL
    WHERE [ID] = @ID
      AND [OwnerUserID] = @OwnerUserID
      AND [OutboxState] = @ExpectedState
      AND [OutboxState] IN (N'Queued Undo', N'Pending Approval');
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimMessageForSend] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimMessageForSend] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxCancelMessageByState]
    @ID UNIQUEIDENTIFIER,
    @OwnerUserID UNIQUEIDENTIFIER,
    @ExpectedState NVARCHAR(20),
    @Reason NVARCHAR(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @isBypassOrSystem BIT = CASE
        WHEN IS_MEMBER(N'mj_rls_bypass') = 1
          OR CHARINDEX(
                N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,',
                N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N','
             ) > 0
        THEN 1 ELSE 0 END;

    IF @isBypassOrSystem = 0
    BEGIN
        DECLARE @sessionUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));
        IF @sessionUserId = N'' OR @sessionUserId <> LOWER(CONVERT(NVARCHAR(36), @OwnerUserID))
        BEGIN
            THROW 51002, N'Caller session identity does not match OwnerUserID for spInboxCancelMessageByState.', 1;
        END
    END

    UPDATE [${flyway:defaultSchema}].[InboxMessage]
    SET [OutboxState] = N'Cancelled',
        [IsDraft] = 1,
        [OutboxError] = CASE WHEN @Reason IS NOT NULL THEN @Reason ELSE [OutboxError] END
    WHERE [ID] = @ID
      AND [OwnerUserID] = @OwnerUserID
      AND [OutboxState] = @ExpectedState
      AND [OutboxState] IN (N'Queued Undo', N'Pending Approval');
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCancelMessageByState] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxCancelMessageByState] TO [cdp_UI];
GO

-- =============================================================================
-- 7. Least-Privilege DB Role Grant Cleanup (L4, F-41, M1, F-07..F-09)
-- =============================================================================

-- L4: Revoke stale SELECT on vwCredentials and secret-store views/procs from cdp_UI
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCredentials] FROM PUBLIC, [cdp_UI];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwOAuthTokens] FROM PUBLIC, [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateOAuthToken] FROM PUBLIC, [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateOAuthToken] FROM PUBLIC, [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteOAuthToken] FROM PUBLIC, [cdp_UI];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentCredentials] FROM PUBLIC, [cdp_UI];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAICredentialBindings] FROM PUBLIC, [cdp_UI];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCompanyIntegrations] FROM PUBLIC, [cdp_UI];

-- F-07 / F-08 / F-09 / F-10 / M1 / F-41 / F-42 / M5: Revoke excess Developer/Integration/UI grants on locked views & procs
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjectRecordLinks] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSessionBridges] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSessionBridgeParticipants] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSessionChannels] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSessions] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentNotes] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationCompactionRuns] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwOAuthAuthorizationStates] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoutineRecipients] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoutineRuns] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoutines] FROM PUBLIC, [cdp_Developer], [cdp_Integration];

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSessionBridge] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSessionBridge] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSessionBridge] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSessionBridgeParticipant] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSessionBridgeParticipant] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSessionBridgeParticipant] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSessionChannel] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSessionChannel] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSessionChannel] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSession] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSession] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSession] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentNote] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentNote] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentNote] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRequest] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationCompactionRun] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationCompactionRun] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationCompactionRun] FROM PUBLIC, [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateOAuthAuthorizationState] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateOAuthAuthorizationState] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteOAuthAuthorizationState] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotification] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRoutineRecipient] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRoutineRecipient] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRoutineRecipient] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRoutineRun] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRoutineRun] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRoutineRun] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRoutine] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRoutine] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRoutine] FROM PUBLIC, [cdp_Developer], [cdp_Integration];

-- F-42: Revoke write/delete CRUD procs from Developer & Integration on read-only / no-delete Artifact & File tables
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactRendition] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactRendition] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactRendition] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersionAttribute] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersion] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFile] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFile] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFile] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM PUBLIC, [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM PUBLIC, [cdp_Developer], [cdp_Integration];

-- Revoke PUBLIC EXECUTE on sensitive Artifact CRUD procs (parity with PG WS4 hardening)
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactGuestShareLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactGuestShareLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactGuestShareLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactUse] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactUse] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactUse] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactWorkingState] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactWorkingState] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactWorkingState] FROM PUBLIC;

-- Align cdp_UI grants with UI EntityPermission on Cross-App Projects entities.
-- SQL Server enforces least-privilege via same-schema ownership chaining on views and stored
-- procedures (base tables are never granted directly to cdp_UI on SQL Server; the PG counterpart
-- adds matching base-table grants because PG views/routines run with security_invoker = true).
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] TO [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectRecordLinks] TO [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectLinkTypes] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectRecordLink] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectRecordLink] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectRecordLink] TO [cdp_UI];
GO

-- =============================================================================
-- 8. Update Deployed DB-Layer Native RLS Policy Functions (F-43)
-- =============================================================================
-- Removes Feedback Reviewer from exempt roles in fn_rls_ConversationDetailRating_read
-- and enforces Feedback Reviewer: Rated Conversation Detail Ratings directly in SQL Server RLS.
-- Guarded for `--mode off` deployments where `mj rls reconcile --mode off` legitimately dropped
-- sp_rls_ConversationDetailRating and sibling TVFs prior to upgrade.

-- mj-standards-allow: existence-guard
IF EXISTS (
    SELECT 1 FROM sys.security_policies sp
    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
    WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_ConversationDetailRating'
)
AND OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_create]', N'IF') IS NOT NULL
AND OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_update]', N'IF') IS NOT NULL
AND OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_delete]', N'IF') IS NOT NULL
BEGIN
    DROP SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_ConversationDetailRating];
END
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_read](@ConversationDetailID uniqueidentifier, @UserID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: b5b1b5f10eb1501e86892dec9425e850ad600c8495f3375e5168ba3e2853df1b
-- Entity: MJ: Conversation Detail Ratings | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1: Feedback Reviewer: Rated Conversation Detail Ratings; 9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02: Support Compliance: Scoped Conversation Detail Ratings; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Accessible Conversation Detail Ratings]
RETURN (
    SELECT 1 AS [fn_rls_result]
    WHERE
    (
        IS_MEMBER(N'mj_rls_bypass') = 1 /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                )
                OR (
                    /* Role: 7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1 | Filter: Feedback Reviewer: Rated Conversation Detail Ratings */
                    CHARINDEX(N',7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                    AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ConversationDetail] [cd] INNER JOIN [${flyway:defaultSchema}].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = @ConversationDetailID AND [c].[__mj_DeletedAt] IS NULL AND (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94'))))
                )
                OR (
                    /* Role: 9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02 | Filter: Support Compliance: Scoped Conversation Detail Ratings */
                    CHARINDEX(N',9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                    AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ConversationDetail] [cd] INNER JOIN [${flyway:defaultSchema}].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = @ConversationDetailID AND [c].[__mj_DeletedAt] IS NULL AND ((([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.support_scope_user_id')) OR [c].[ID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.support_scope_conversation_id')))))))
                )
                OR (
                    /* Role: e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Accessible Conversation Detail Ratings */
                    CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                    AND (((@UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ConversationDetail] [cd] INNER JOIN [${flyway:defaultSchema}].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = @ConversationDetailID AND [c].[__mj_DeletedAt] IS NULL AND (1 = 1))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ConversationDetail] [cd] INNER JOIN [${flyway:defaultSchema}].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = @ConversationDetailID AND [c].[__mj_DeletedAt] IS NULL AND (((([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND [c].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))) OR (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND [c].[ID] IN (SELECT TRY_CONVERT(UNIQUEIDENTIFIER, [rp].[ResourceRecordID]) FROM [${flyway:defaultSchema}].[ResourcePermission] [rp] WHERE [rp].[ResourceTypeID] = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND [rp].[Status] = N'Approved' AND ([rp].[StartSharingAt] IS NULL OR [rp].[StartSharingAt] <= GETUTCDATE()) AND ([rp].[EndSharingAt] IS NULL OR [rp].[EndSharingAt] > GETUTCDATE()) AND (([rp].[Type] = N'User' AND [rp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))) OR ([rp].[Type] = N'Role' AND [rp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))))))) OR (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND [c].[TypeID] = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND [c].[ID] IN (SELECT [acp].[AgentChannelID] FROM [${flyway:defaultSchema}].[AgentChannelParticipant] [acp] WHERE [acp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND [c].[ParentID] IS NULL AND [c].[ProjectID] IS NOT NULL AND (LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess":true%' OR LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess": true%' OR LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess":"true"%' OR LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess": "true"%' OR LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess":1%' OR LOWER([c].[AdditionalData]) LIKE N'%"inheritfolderaccess": 1%') AND [c].[ProjectID] IN (SELECT [p].[ID] FROM [${flyway:defaultSchema}].[Project] [p] WHERE [p].[OwnerUserID] IS NULL OR [p].[OwnerUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) OR [p].[ID] IN (SELECT TRY_CONVERT(UNIQUEIDENTIFIER, [rp].[ResourceRecordID]) FROM [${flyway:defaultSchema}].[ResourcePermission] [rp] WHERE [rp].[ResourceTypeID] = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND [rp].[Status] = N'Approved' AND ([rp].[StartSharingAt] IS NULL OR [rp].[StartSharingAt] <= GETUTCDATE()) AND ([rp].[EndSharingAt] IS NULL OR [rp].[EndSharingAt] > GETUTCDATE()) AND (([rp].[Type] = N'User' AND [rp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))) OR ([rp].[Type] = N'Role' AND [rp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))))))) OR ([c].[AnchorType] IS NOT NULL AND [c].[LinkedEntityID] IS NOT NULL AND [c].[LinkedRecordID] IS NOT NULL AND [c].[LinkedEntityID] IN (SELECT [ep].[EntityID] FROM [${flyway:defaultSchema}].[EntityPermission] [ep] INNER JOIN [${flyway:defaultSchema}].[UserRole] [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [ur].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N'Deny')) AND [c].[LinkedEntityID] NOT IN (SELECT [epd].[EntityID] FROM [${flyway:defaultSchema}].[EntityPermission] [epd] INNER JOIN [${flyway:defaultSchema}].[UserRole] [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [urd].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [epd].[CanRead] = 1 AND [epd].[Type] = N'Deny')))))))
                )
            )
        )
    )
);
GO
-- Only re-attach sp_rls_ConversationDetailRating and refresh MJ_RLS_IntegrityDigest when sibling
-- TVFs exist (skips cleanly on `--mode off` databases that dropped the policy & TVFs).
-- mj-standards-allow: existence-guard
IF OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_create]', N'IF') IS NOT NULL
AND OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_update]', N'IF') IS NOT NULL
AND OBJECT_ID(N'[${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_delete]', N'IF') IS NOT NULL
BEGIN
    EXEC sp_executesql N'
CREATE SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_ConversationDetailRating]
    ADD FILTER PREDICATE [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_read]([ConversationDetailID], [UserID]) ON [${flyway:defaultSchema}].[ConversationDetailRating],
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_create]([ConversationDetailID], [UserID]) ON [${flyway:defaultSchema}].[ConversationDetailRating] AFTER INSERT,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_update]([ConversationDetailID], [UserID]) ON [${flyway:defaultSchema}].[ConversationDetailRating] BEFORE UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_update]([ConversationDetailID], [UserID]) ON [${flyway:defaultSchema}].[ConversationDetailRating] AFTER UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_ConversationDetailRating_delete]([ConversationDetailID], [UserID]) ON [${flyway:defaultSchema}].[ConversationDetailRating] BEFORE DELETE
WITH (STATE = ON, SCHEMABINDING = ON);';

    DECLARE @mj_rls_payload NVARCHAR(MAX) = (
        SELECT
            CAST(sp.is_enabled AS NVARCHAR(10)) + N'|' + CAST(sp.is_schema_bound AS NVARCHAR(10)) + N'|' +
            ISNULL((
                SELECT STRING_AGG(CAST(pred.predicate_type_desc COLLATE DATABASE_DEFAULT + N':' + ISNULL(pred.operation_desc COLLATE DATABASE_DEFAULT, N'') + N':' + pred.predicate_definition COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)), N'|')
                       WITHIN GROUP (ORDER BY pred.predicate_type_desc COLLATE DATABASE_DEFAULT, pred.operation_desc COLLATE DATABASE_DEFAULT, pred.predicate_definition COLLATE DATABASE_DEFAULT)
                FROM sys.security_predicates pred
                WHERE pred.object_id = sp.object_id
            ), N'') + N'|' +
            ISNULL((
                SELECT STRING_AGG(CAST(o.name COLLATE DATABASE_DEFAULT + N'=' + ISNULL(m.definition COLLATE DATABASE_DEFAULT, N'') AS NVARCHAR(MAX)), N'|')
                       WITHIN GROUP (ORDER BY o.name COLLATE DATABASE_DEFAULT)
                FROM sys.objects o
                INNER JOIN sys.sql_modules m ON m.object_id = o.object_id
                WHERE o.schema_id = sp.schema_id
                  AND o.name IN (N'fn_rls_ConversationDetailRating_read', N'fn_rls_ConversationDetailRating_create', N'fn_rls_ConversationDetailRating_update', N'fn_rls_ConversationDetailRating_delete')
            ), N'')
        FROM sys.security_policies sp
        INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
        WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_ConversationDetailRating'
    );
    DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));
    -- mj-standards-allow: existence-guard
    IF EXISTS (
        SELECT 1 FROM sys.extended_properties ep
        INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id
        INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id
        WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'
          AND sch.name = N'${flyway:defaultSchema}' AND tbl.name = N'ConversationDetailRating'
    )
        EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ConversationDetailRating';
    ELSE
        EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ConversationDetailRating';
END
GO

-- =============================================================================
-- 9. Update MCP OAuth Token CredentialType FieldSchema (F-11 / P1-9)
-- =============================================================================
-- Allows per-user ownerUserId and token metadata fields (expiresAt, tokenType, scope,
-- principalEmail, providerName, tenantId, issuedAt) inside encrypted MCP OAuth Token
-- credential Values immediately upon migration (matching metadata/credential-types/schemas/mcp-oauth-token.schema.json)
-- so Ajv validation succeeds on upgraded databases prior to metadata sync.
UPDATE [${flyway:defaultSchema}].[CredentialType]
SET [FieldSchema] = N'{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","title":"MCP OAuth Token","description":"OAuth2 tokens for MCP server connections","properties":{"accessToken":{"type":"string","description":"OAuth2 access token for authenticating MCP API requests","minLength":1},"refreshToken":{"type":"string","description":"OAuth2 refresh token for obtaining new access tokens when the current one expires"},"ownerUserId":{"type":"string","description":"Owning MJ User ID for user-delegated MCP OAuth tokens"},"expiresAt":{"type":"string","description":"Access-token expiration timestamp (Unix epoch seconds or ISO-8601) stored inside encrypted Values so multi-user cold loads retain accurate expiry without blocking refresh_token reads"},"tokenType":{"type":"string","description":"OAuth2 token type (e.g., Bearer)"},"scope":{"type":"string","description":"Space-delimited OAuth2 scopes granted for this user token"},"principalEmail":{"type":"string","description":"Email address of the owning principal for user-delegated OAuth tokens"},"providerName":{"type":"string","description":"Logical OAuth provider identifier for user-delegated tokens"},"tenantId":{"type":"string","description":"Optional upstream OAuth tenant identifier"},"issuedAt":{"type":"string","description":"ISO-8601 timestamp when the delegated token payload was stored"}},"required":["accessToken"],"additionalProperties":false}'
WHERE [ID] = '257F4DDB-385E-47A4-A1A4-316BAAE044D4';
GO
