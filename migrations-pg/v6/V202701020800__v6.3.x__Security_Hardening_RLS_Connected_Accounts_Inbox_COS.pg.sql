-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202701020800__v6.3.x__Security_Hardening_RLS_Connected_Accounts_Inbox_COS.pg.sql
-- Paired PostgreSQL migration matching:
--   migrations/v6/V202701020800__v6.3.x__Security_Hardening_RLS_Connected_Accounts_Inbox_COS.sql
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- ============================================================================
-- 1. Row-Level Security Filters (5 New + 5 Hardened)
-- ============================================================================

-- 1a. Feedback Reviewer: Rated Conversation Detail Ratings (F-43)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'Feedback Reviewer: Rated Conversation Detail Ratings',
    "Description" = 'Restricts Feedback Reviewer reads of MJ: Conversation Detail Ratings to ratings belonging to non-anchored, non-channel conversations.',
    "FilterText" = 'EXISTS (SELECT 1 FROM [__mj].[ConversationDetail] [cd] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = [ConversationDetailID] AND [c].[__mj_DeletedAt] IS NULL AND (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetail\" cd INNER JOIN \"__mj\".\"Conversation\" c ON c.\"ID\" = cd.\"ConversationID\" WHERE cd.\"ID\" = \"ConversationDetailID\" AND c.\"__mj_DeletedAt\" IS NULL AND ((c.\"AnchorType\" IS NULL OR c.\"LinkedEntityID\" IS NULL OR c.\"LinkedRecordID\" IS NULL) AND (c.\"TypeID\" IS NULL OR c.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'DE40784D-30A5-439D-B96E-7C595AC5821F'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    'DE40784D-30A5-439D-B96E-7C595AC5821F'::uuid,
    'Feedback Reviewer: Rated Conversation Detail Ratings',
    'Restricts Feedback Reviewer reads of MJ: Conversation Detail Ratings to ratings belonging to non-anchored, non-channel conversations.',
    'EXISTS (SELECT 1 FROM [__mj].[ConversationDetail] [cd] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [cd].[ConversationID] WHERE [cd].[ID] = [ConversationDetailID] AND [c].[__mj_DeletedAt] IS NULL AND (([c].[AnchorType] IS NULL OR [c].[LinkedEntityID] IS NULL OR [c].[LinkedRecordID] IS NULL) AND ([c].[TypeID] IS NULL OR [c].[TypeID] <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))',
    '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetail\" cd INNER JOIN \"__mj\".\"Conversation\" c ON c.\"ID\" = cd.\"ConversationID\" WHERE cd.\"ID\" = \"ConversationDetailID\" AND c.\"__mj_DeletedAt\" IS NULL AND ((c.\"AnchorType\" IS NULL OR c.\"LinkedEntityID\" IS NULL OR c.\"LinkedRecordID\" IS NULL) AND (c.\"TypeID\" IS NULL OR c.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = 'DE40784D-30A5-439D-B96E-7C595AC5821F'::uuid
);

-- 1b. UI: Own Agent Channel Policy Rules (F-07)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Own Agent Channel Policy Rules',
    "Description" = 'Restricts MJ: AI Agent Channel Policy Rules strictly to policy rules belonging to the calling user''s own AI Agent User Policy.',
    "FilterText" = 'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicyCommunicationChannel] [ch] INNER JOIN [__mj].[AIAgentUserPolicy] [p] ON [p].[ID] = [ch].[AgentUserPolicyID] WHERE [ch].[ID] = [AgentUserPolicyCommunicationChannelID] AND [p].[UserID] = ''{{UserID}}'')',
    "PlatformVariants" = '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicyCommunicationChannel\" ch INNER JOIN \"__mj\".\"AIAgentUserPolicy\" p ON p.\"ID\" = ch.\"AgentUserPolicyID\" WHERE ch.\"ID\" = \"AgentUserPolicyCommunicationChannelID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
    'UI: Own Agent Channel Policy Rules',
    'Restricts MJ: AI Agent Channel Policy Rules strictly to policy rules belonging to the calling user''s own AI Agent User Policy.',
    'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicyCommunicationChannel] [ch] INNER JOIN [__mj].[AIAgentUserPolicy] [p] ON [p].[ID] = [ch].[AgentUserPolicyID] WHERE [ch].[ID] = [AgentUserPolicyCommunicationChannelID] AND [p].[UserID] = ''{{UserID}}'')',
    '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicyCommunicationChannel\" ch INNER JOIN \"__mj\".\"AIAgentUserPolicy\" p ON p.\"ID\" = ch.\"AgentUserPolicyID\" WHERE ch.\"ID\" = \"AgentUserPolicyCommunicationChannelID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid
);

-- 1c. UI: Own Agent Session Bridges (F-09)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Own Agent Session Bridges',
    "Description" = 'Restricts MJ: AI Agent Session Bridges strictly to bridges attached to an AI Agent Session owned by the calling user.',
    "FilterText" = 'EXISTS (SELECT 1 FROM [__mj].[AIAgentSession] [s] WHERE [s].[ID] = [AgentSessionID] AND [s].[UserID] = ''{{UserID}}'')',
    "PlatformVariants" = '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSession\" s WHERE s.\"ID\" = \"AgentSessionID\" AND s.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
    'UI: Own Agent Session Bridges',
    'Restricts MJ: AI Agent Session Bridges strictly to bridges attached to an AI Agent Session owned by the calling user.',
    'EXISTS (SELECT 1 FROM [__mj].[AIAgentSession] [s] WHERE [s].[ID] = [AgentSessionID] AND [s].[UserID] = ''{{UserID}}'')',
    '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSession\" s WHERE s.\"ID\" = \"AgentSessionID\" AND s.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid
);

-- 1d. UI: Own Calendar Availability Accounts (M1)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Own Calendar Availability Accounts',
    "Description" = 'Restricts Calendar Availability Accounts and Projections strictly to rows owned by the calling user.',
    "FilterText" = '[OwnerUserID] = ''{{UserID}}''',
    "PlatformVariants" = '{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
    'UI: Own Calendar Availability Accounts',
    'Restricts Calendar Availability Accounts and Projections strictly to rows owned by the calling user.',
    '[OwnerUserID] = ''{{UserID}}''',
    '{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid
);

-- 1e. UI: Accessible Resource Permissions (F-21)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Accessible Resource Permissions',
    "Description" = 'Restricts MJ: Resource Permissions reads to rows targeting the caller or their roles, rows shared by the caller, or rows for Conversations, Projects, Dashboards, User Views, Lists, Transcripts, or Notetaker Sessions owned by the caller.',
    "FilterText" = '([UserID] = ''{{UserID}}'' OR [SharedByUserID] = ''{{UserID}}'' OR ([Type] = N''Role'' AND [RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM [__mj].[Conversation] [c] WHERE LOWER(CAST([c].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [c].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM [__mj].[Project] [p] WHERE LOWER(CAST([p].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [p].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[Dashboard] [d] WHERE LOWER(CAST([d].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [d].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[UserView] [uv] WHERE LOWER(CAST([uv].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [uv].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM [__mj].[List] [l] WHERE LOWER(CAST([l].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [l].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM [__mj].[Transcript] [t] WHERE LOWER(CAST([t].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [t].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] [ns] WHERE LOWER(CAST([ns].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [ns].[OwnerUserID] = ''{{UserID}}'')))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR \"SharedByUserID\" = ''{{UserID}}'' OR (\"Type\" = ''Role'' AND \"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" c WHERE LOWER(c.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND c.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Project\" p WHERE LOWER(p.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND p.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Dashboard\" d WHERE LOWER(d.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND d.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"UserView\" uv WHERE LOWER(uv.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND uv.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"List\" l WHERE LOWER(l.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND l.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Transcript\" t WHERE LOWER(t.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND t.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" ns WHERE LOWER(ns.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND ns.\"OwnerUserID\" = ''{{UserID}}'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid,
    'UI: Accessible Resource Permissions',
    'Restricts MJ: Resource Permissions reads to rows targeting the caller or their roles, rows shared by the caller, or rows for Conversations, Projects, Dashboards, User Views, Lists, Transcripts, or Notetaker Sessions owned by the caller.',
    '([UserID] = ''{{UserID}}'' OR [SharedByUserID] = ''{{UserID}}'' OR ([Type] = N''Role'' AND [RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM [__mj].[Conversation] [c] WHERE LOWER(CAST([c].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [c].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM [__mj].[Project] [p] WHERE LOWER(CAST([p].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [p].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[Dashboard] [d] WHERE LOWER(CAST([d].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [d].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM [__mj].[UserView] [uv] WHERE LOWER(CAST([uv].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [uv].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM [__mj].[List] [l] WHERE LOWER(CAST([l].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [l].[UserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM [__mj].[Transcript] [t] WHERE LOWER(CAST([t].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [t].[OwnerUserID] = ''{{UserID}}'')) OR ([ResourceTypeID] = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] [ns] WHERE LOWER(CAST([ns].[ID] AS NVARCHAR(36))) = LOWER([ResourceRecordID]) AND [ns].[OwnerUserID] = ''{{UserID}}'')))',
    '{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR \"SharedByUserID\" = ''{{UserID}}'' OR (\"Type\" = ''Role'' AND \"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" c WHERE LOWER(c.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND c.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Project\" p WHERE LOWER(p.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND p.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''D8AFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Dashboard\" d WHERE LOWER(d.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND d.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''DDAFCCEC-6A37-EF11-86D4-000D3A4E707E'' AND EXISTS (SELECT 1 FROM \"__mj\".\"UserView\" uv WHERE LOWER(uv.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND uv.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''E64D433E-F36B-1410-8560-0041FA62858A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"List\" l WHERE LOWER(l.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND l.\"UserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''75118906-967B-49E3-9C6F-AC41DC675986'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Transcript\" t WHERE LOWER(t.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND t.\"OwnerUserID\" = ''{{UserID}}'')) OR (\"ResourceTypeID\" = ''349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" ns WHERE LOWER(ns.\"ID\"::text) = LOWER(\"ResourceRecordID\") AND ns.\"OwnerUserID\" = ''{{UserID}}'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid
);

-- 1f. Harden UI: Agent Channel Participant Create (F-01 / H2)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Description" = 'Restricts creating AgentChannelParticipant rows strictly to the owning channel creator or an existing Initiator participant (blocks arbitrary self-enrollment).',
    "FilterText" = '([AgentChannelID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[__mj_DeletedAt] IS NULL) AND ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' <> ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND ([AgentChannelID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[UserID] = ''{{UserID}}'' AND [c].[__mj_DeletedAt] IS NULL) OR [AgentChannelID] IN (SELECT [acp].[AgentChannelID] FROM [__mj].[AgentChannelParticipant] [acp] WHERE [acp].[UserID] = ''{{UserID}}'' AND [acp].[Role] = N''Initiator'')))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"AgentChannelID\" IN (SELECT c.\"ID\" FROM \"__mj\".\"Conversation\" c WHERE c.\"__mj_DeletedAt\" IS NULL) AND ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' <> ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (\"AgentChannelID\" IN (SELECT c.\"ID\" FROM \"__mj\".\"Conversation\" c WHERE c.\"UserID\" = ''{{UserID}}'' AND c.\"__mj_DeletedAt\" IS NULL) OR \"AgentChannelID\" IN (SELECT acp.\"AgentChannelID\" FROM \"__mj\".\"AgentChannelParticipant\" acp WHERE acp.\"UserID\" = ''{{UserID}}'' AND acp.\"Role\" = ''Initiator'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '77BDB024-9D7F-4F50-92D6-139BD7F14551'::uuid;

-- 1g. Harden UI: Accessible AI Agent Notes (F-03)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Description" = 'Restricts MJ: AI Agent Notes reads to the current user''s own personal notes (UserID = ''{{UserID}}''), truly global unscoped notes (UserID IS NULL AND PrimaryScopeRecordID IS NULL AND SourceConversationID IS NULL) with no AgentID or an AI Agent readable by the current user, Owner-type users, and the System user.',
    "FilterText" = '([UserID] = ''{{UserID}}'' OR ([UserID] IS NULL AND [PrimaryScopeRecordID] IS NULL AND [SourceConversationID] IS NULL AND ([AgentID] IS NULL OR EXISTS (SELECT 1 FROM [__mj].[AIAgent] [a] WHERE [a].[ID] = [AgentID] AND ([a].[OwnerUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] = [a].[ID] AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [u].[ID] = ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'')))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR (\"UserID\" IS NULL AND \"PrimaryScopeRecordID\" IS NULL AND \"SourceConversationID\" IS NULL AND (\"AgentID\" IS NULL OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" a WHERE a.\"ID\" = \"AgentID\" AND (a.\"OwnerUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" = a.\"ID\" AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND ''{{IsAnonymous}}'' <> ''1'' AND (BTRIM(u.\"Type\") = ''Owner'' OR u.\"ID\" = ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'')))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '49E3DE3F-6C49-41E5-8A42-E9F12B8C8655'::uuid;

-- 1h. Harden Unified Inbox RLS filters (F-15 / M3 / M4)
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Description" = 'Restricts raw UI reads, creates, updates, and deletes on Inbox threads and messages strictly to the owning user AND an owned non-shared InboxAccount (blocks cross-account spoofing and Org Shared access).',
    "FilterText" = '([OwnerUserID] = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM [__mj].[InboxAccount] [a] WHERE [a].[ID] = [AccountID] AND [a].[OwnerUserID] = ''{{UserID}}'' AND [a].[AccountScope] <> N''Org Shared''))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM \"__mj\".\"InboxAccount\" a WHERE a.\"ID\" = \"AccountID\" AND a.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"AccountScope\" <> ''Org Shared''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'::uuid;

UPDATE "__mj"."RowLevelSecurityFilter"
SET "Description" = 'Restricts UI Create/Update/Delete on Inbox accounts strictly to the caller''s own Personal scope rows without direct CredentialID or AgentID binding (prevents Org Shared/Native Virtual self-promotion, credential hijacking, and agent-mailbox hijacking).',
    "FilterText" = '([OwnerUserID] = ''{{UserID}}'' AND [AccountScope] = N''Personal'' AND [CredentialID] IS NULL AND [AgentID] IS NULL)',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' AND \"AccountScope\" = ''Personal'' AND \"CredentialID\" IS NULL AND \"AgentID\" IS NULL)"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'E29CEB13-049F-4A9C-AC16-D5DAAB4DEEF5'::uuid;

UPDATE "__mj"."RowLevelSecurityFilter"
SET "Description" = 'Restricts raw UI reads and writes of Inbox Entity Links strictly to ResolvedForUserID = ''{{UserID}}'' on an owned non-shared InboxThread/InboxAccount (Shared Snapshots are exposed through server operations after live target-record RLS/FLS verification).',
    "FilterText" = '([ResolvedForUserID] = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM [__mj].[InboxThread] [t] INNER JOIN [__mj].[InboxAccount] [a] ON [a].[ID] = [t].[AccountID] WHERE [t].[ID] = [ThreadID] AND [t].[OwnerUserID] = ''{{UserID}}'' AND [a].[OwnerUserID] = ''{{UserID}}'' AND [a].[AccountScope] <> N''Org Shared''))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"ResolvedForUserID\" = ''{{UserID}}'' AND EXISTS (SELECT 1 FROM \"__mj\".\"InboxThread\" t INNER JOIN \"__mj\".\"InboxAccount\" a ON a.\"ID\" = t.\"AccountID\" WHERE t.\"ID\" = \"ThreadID\" AND t.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"OwnerUserID\" = ''{{UserID}}'' AND a.\"AccountScope\" <> ''Org Shared''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '38C18DD1-A2C4-416C-92A8-91237263B8F4'::uuid;

-- 1i. Seed Cross-App Projects RLS filters so post-migrate RLS reconciliation compiles native policies immediately
UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Project Record Links - Readable Projects',
    "Description" = 'Allows reading MJ: Project Record Links for projects the current user owns, shares via RecordAccessGrant, or can read as Public/Everyone.',
    "FilterText" = '([ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ProjectID] IN (SELECT [rag_b].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}''))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ProjectID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'::uuid,
    'UI: Project Record Links - Readable Projects',
    'Allows reading MJ: Project Record Links for projects the current user owns, shares via RecordAccessGrant, or can read as Public/Everyone.',
    '([ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ProjectID] IN (SELECT [rag_b].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}''))',
    '{"FilterText":{"postgresql":"(\"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ProjectID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'::uuid
);

UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Project Record Links - Editable Projects',
    "Description" = 'Restricts creating, updating, or deleting MJ: Project Record Links to projects the current user owns or holds Edit/Owner RecordAccessGrant on.',
    "FilterText" = '(EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}'') OR [ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanUpdate] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}'') OR \"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanUpdate\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid,
    'UI: Project Record Links - Editable Projects',
    'Restricts creating, updating, or deleting MJ: Project Record Links to projects the current user owns or holds Edit/Owner RecordAccessGrant on.',
    '(EXISTS (SELECT 1 FROM [__mj].[Project] AS [p] WHERE [p].[ID] = [ProjectID] AND [p].[OwnerUserID] = ''{{UserID}}'') OR [ProjectID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanUpdate] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())))',
    '{"FilterText":{"postgresql":"(EXISTS (SELECT 1 FROM \"__mj\".\"Project\" AS p WHERE p.\"ID\" = \"ProjectID\" AND p.\"OwnerUserID\" = ''{{UserID}}'') OR \"ProjectID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanUpdate\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid
);

UPDATE "__mj"."RowLevelSecurityFilter"
SET "Name" = 'UI: Agent User Policy Projects - Own Policy Rows Only',
    "Description" = 'Inherits the parent MJ: AI Agent User Policies ownership rule so users can only view or modify project scope entries on their own agent user policies.',
    "FilterText" = 'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicy] [p] WHERE [p].[ID] = [AIAgentUserPolicyID] AND [p].[UserID] = ''{{UserID}}'')',
    "PlatformVariants" = '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicy\" p WHERE p.\"ID\" = \"AIAgentUserPolicyID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE "ID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid;

INSERT INTO "__mj"."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    'E8841EA6-E586-46C4-8482-382092078295'::uuid,
    'UI: Agent User Policy Projects - Own Policy Rows Only',
    'Inherits the parent MJ: AI Agent User Policies ownership rule so users can only view or modify project scope entries on their own agent user policies.',
    'EXISTS (SELECT 1 FROM [__mj].[AIAgentUserPolicy] [p] WHERE [p].[ID] = [AIAgentUserPolicyID] AND [p].[UserID] = ''{{UserID}}'')',
    '{"FilterText":{"postgresql":"EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentUserPolicy\" p WHERE p.\"ID\" = \"AIAgentUserPolicyID\" AND p.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM "__mj"."RowLevelSecurityFilter" WHERE "ID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid
);

-- ============================================================================
-- 2. EntityPermission Hardening
-- ============================================================================

-- 2a. M1: Lock down MJ: Calendar Availability Accounts & Projections
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE,
    "ReadRLSFilterID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
    "CreateRLSFilterID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
    "UpdateRLSFilterID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
    "DeleteRLSFilterID" = 'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" IN ('MJ: Calendar Availability Accounts', 'MJ: Calendar Availability Projections')
  AND ep."RoleID" IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", r."ID", 'Allow', FALSE, FALSE, FALSE, FALSE,
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid,
       'D7D5D8DF-4D64-4F6D-8326-CE6105FA72A2'::uuid
FROM "__mj"."Entity" AS e
INNER JOIN "__mj"."Role" AS r ON r."ID" IN (
    'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
)
WHERE e."Name" IN ('MJ: Calendar Availability Accounts', 'MJ: Calendar Availability Projections')
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

-- 2b. F-07: MJ: AI Agent Channel Policy Rules
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
    "CreateRLSFilterID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
    "UpdateRLSFilterID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
    "DeleteRLSFilterID" = '182F0828-4D2B-4361-8625-AA8772895B60'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: AI Agent Channel Policy Rules'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', TRUE, TRUE, TRUE, TRUE,
       '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
       '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
       '182F0828-4D2B-4361-8625-AA8772895B60'::uuid,
       '182F0828-4D2B-4361-8625-AA8772895B60'::uuid
FROM "__mj"."Entity" AS e
WHERE e."Name" = 'MJ: AI Agent Channel Policy Rules'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

-- 2c. F-08: MJ: AI Agent Channel Rate Ledgers
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: AI Agent Channel Rate Ledgers'
  AND ep."RoleID" IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT e."ID", r."ID", 'Allow', FALSE, FALSE, FALSE, FALSE
FROM "__mj"."Entity" AS e
INNER JOIN "__mj"."Role" AS r ON r."ID" IN (
    'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
)
WHERE e."Name" = 'MJ: AI Agent Channel Rate Ledgers'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

-- 2d. F-09: MJ: AI Agent Session Bridges
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
    "CreateRLSFilterID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
    "UpdateRLSFilterID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
    "DeleteRLSFilterID" = 'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: AI Agent Session Bridges'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', TRUE, TRUE, TRUE, TRUE,
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid,
       'EA73F6E6-1BB8-4133-A62E-FA55EFF4294D'::uuid
FROM "__mj"."Entity" AS e
WHERE e."Name" = 'MJ: AI Agent Session Bridges'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

-- 2e. F-07 / F-09 / F-10 / F-21 / F-41 / M5: Zero Developer & Integration on personal/COS/Projects/Compaction tables
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" IN (
    'MJ: AI Agent Channel Policy Rules',
    'MJ: AI Agent Session Bridges',
    'MJ: User Notifications',
    'MJ: User Notification Preferences',
    'MJ: User Routines',
    'MJ: User Routine Runs',
    'MJ: User Routine Recipients',
    'MJ: AI Agent Sessions',
    'MJ: AI Agent Session Channels',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: AI Agent Notes',
    'MJ: User Push Devices',
    'MJ: O Auth Authorization States',
    'MJ: Projects',
    'MJ: Project Record Links',
    'MJ: AI Agent User Policy Projects',
    'MJ: Conversation Compaction Runs'
  )
  AND ep."RoleID" IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT e."ID", r."ID", 'Allow', FALSE, FALSE, FALSE, FALSE
FROM "__mj"."Entity" AS e
INNER JOIN "__mj"."Role" AS r ON r."ID" IN (
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
)
WHERE e."Name" IN (
    'MJ: AI Agent Channel Policy Rules',
    'MJ: AI Agent Session Bridges',
    'MJ: User Notifications',
    'MJ: User Notification Preferences',
    'MJ: User Routines',
    'MJ: User Routine Runs',
    'MJ: User Routine Recipients',
    'MJ: AI Agent Sessions',
    'MJ: AI Agent Session Channels',
    'MJ: AI Agent Session Bridge Participants',
    'MJ: AI Agent Notes',
    'MJ: User Push Devices',
    'MJ: O Auth Authorization States',
    'MJ: Projects',
    'MJ: Project Record Links',
    'MJ: AI Agent User Policy Projects',
    'MJ: Conversation Compaction Runs'
)
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

-- 2e-bis. F-10: Scope Developer & Integration on MJ: AI Agent Requests with UI: Own AI Agent Requests (RCU-, no Delete)
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = FALSE,
    "ReadRLSFilterID" = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
    "CreateRLSFilterID" = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
    "UpdateRLSFilterID" = 'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
    "DeleteRLSFilterID" = NULL
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: AI Agent Requests'
  AND ep."RoleID" IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", r."ID", 'Allow', TRUE, TRUE, TRUE, FALSE,
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
       'E37CB99C-C0EB-453C-9A4F-3FAC186C295A'::uuid,
       NULL
FROM "__mj"."Entity" AS e
INNER JOIN "__mj"."Role" AS r ON r."ID" IN (
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
)
WHERE e."Name" = 'MJ: AI Agent Requests'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

-- Ensure System role has full CRUD on all newly hardened entities
INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT e."ID", 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'::uuid, 'Allow', TRUE, TRUE, TRUE, TRUE
FROM "__mj"."Entity" AS e
WHERE e."Name" IN (
    'MJ: Calendar Availability Accounts',
    'MJ: Calendar Availability Projections',
    'MJ: AI Agent Channel Policy Rules',
    'MJ: AI Agent Channel Rate Ledgers',
    'MJ: AI Agent Session Bridges',
    'MJ: Resource Permissions',
    'MJ: Conversation Compaction Runs',
    'MJ: Project Record Links',
    'MJ: AI Agent User Policy Projects'
)
  AND EXISTS (SELECT 1 FROM "__mj"."Role" WHERE "ID" = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'::uuid)
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'::uuid AND ep."Type" = 'Allow'
  );

-- 2e-ter. Seed UI RLS-scoped EntityPermissions for MJ: Project Record Links & MJ: AI Agent User Policy Projects
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'::uuid,
    "CreateRLSFilterID" = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid,
    "UpdateRLSFilterID" = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid,
    "DeleteRLSFilterID" = '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Project Record Links'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', TRUE, TRUE, TRUE, TRUE,
       '0FD335B5-533F-4F43-AA3C-2A2DE03D4777'::uuid,
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid,
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid,
       '2C6EFA2F-56D6-4CD5-8450-251041AD204F'::uuid
FROM "__mj"."Entity" AS e
WHERE e."Name" = 'MJ: Project Record Links'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid,
    "CreateRLSFilterID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid,
    "UpdateRLSFilterID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid,
    "DeleteRLSFilterID" = 'E8841EA6-E586-46C4-8482-382092078295'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: AI Agent User Policy Projects'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" (
    "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete",
    "ReadRLSFilterID", "CreateRLSFilterID", "UpdateRLSFilterID", "DeleteRLSFilterID"
)
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', TRUE, TRUE, TRUE, TRUE,
       'E8841EA6-E586-46C4-8482-382092078295'::uuid,
       'E8841EA6-E586-46C4-8482-382092078295'::uuid,
       'E8841EA6-E586-46C4-8482-382092078295'::uuid,
       'E8841EA6-E586-46C4-8482-382092078295'::uuid
FROM "__mj"."Entity" AS e
WHERE e."Name" = 'MJ: AI Agent User Policy Projects'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

-- Align Widget Guest ReadRLSFilterID on the 4 user-owned tables with committed metadata
UPDATE "__mj"."EntityPermission" AS ep
SET "ReadRLSFilterID" = '5171E177-5260-48BF-AA97-E30E5A9E54E5'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" IN (
    'MJ: User Notifications',
    'MJ: User Notification Preferences',
    'MJ: User Record Logs',
    'MJ: User Settings'
  )
  AND ep."RoleID" = '4B790B85-FEBA-4AA2-ACE4-E4A70EB9C292'::uuid
  AND ep."Type" = 'Allow'
  AND EXISTS (
      SELECT 1 FROM "__mj"."RowLevelSecurityFilter"
      WHERE "ID" = '5171E177-5260-48BF-AA97-E30E5A9E54E5'::uuid
  );

-- 2f. F-15: Align MJ: Inbox Messages CreateRLSFilterID to UI: Own Non-Shared Inbox Rows
UPDATE "__mj"."EntityPermission" AS ep
SET "CreateRLSFilterID" = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Inbox Messages'
  AND ep."RoleID" IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

-- 2g. F-21: Attach Read/Update/Delete RLS to MJ: Resource Permissions & Read RLS to MJ: Conversation Compaction Runs
UPDATE "__mj"."EntityPermission" AS ep
SET "ReadRLSFilterID" = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid,
    "UpdateRLSFilterID" = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid,
    "DeleteRLSFilterID" = '984D4A9B-4A61-44D9-A45B-B32B7E8BFD9A'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Resource Permissions'
  AND ep."RoleID" IN (
      'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE,
    "ReadRLSFilterID" = '4F736A20-451F-4A2C-B8CE-56EDC63DDBA3'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Conversation Compaction Runs'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "ReadRLSFilterID")
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', TRUE, FALSE, FALSE, FALSE, '4F736A20-451F-4A2C-B8CE-56EDC63DDBA3'::uuid
FROM "__mj"."Entity" AS e
WHERE e."Name" = 'MJ: Conversation Compaction Runs'
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

-- 2h. F-33: Restrict UI CanRead on secret/credential/integration metadata tables
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" IN (
    'MJ: O Auth Tokens',
    'MJ: AI Agent Credentials',
    'MJ: AI Credential Bindings',
    'MJ: Company Integrations'
  )
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT e."ID", 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid, 'Allow', FALSE, FALSE, FALSE, FALSE
FROM "__mj"."Entity" AS e
WHERE e."Name" IN (
    'MJ: O Auth Tokens',
    'MJ: AI Agent Credentials',
    'MJ: AI Credential Bindings',
    'MJ: Company Integrations'
)
  AND NOT EXISTS (
      SELECT 1 FROM "__mj"."EntityPermission" AS ep
      WHERE ep."EntityID" = e."ID" AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid AND ep."Type" = 'Allow'
  );

-- 2i. F-40: Attach Conversation RLS filters to MJ: Conversation Skills
UPDATE "__mj"."EntityPermission" AS ep
SET "ReadRLSFilterID" = '1C886D5B-8C31-4B31-B428-5DCC1DE9463A'::uuid,
    "CreateRLSFilterID" = '32D51146-3C51-4AF2-86E2-1CD700B034D6'::uuid,
    "UpdateRLSFilterID" = '32D51146-3C51-4AF2-86E2-1CD700B034D6'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Conversation Skills'
  AND ep."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ep."Type" = 'Allow';

UPDATE "__mj"."EntityPermission" AS ep
SET "ReadRLSFilterID" = '69C8C429-4714-4028-8819-124F903D2393'::uuid
FROM "__mj"."Entity" AS e
WHERE e."ID" = ep."EntityID"
  AND e."Name" = 'MJ: Conversation Skills'
  AND ep."RoleID" = '9B3E6D14-2F7C-4A85-B1D9-4C7E2A915F02'::uuid
  AND ep."Type" = 'Allow';

-- 2j. F-42: Align Developer & Integration CRUD + RLS filters with UI across Artifact/Collection/File family
UPDATE "__mj"."EntityPermission" AS ep
SET "CanRead" = ui."CanRead",
    "CanCreate" = ui."CanCreate",
    "CanUpdate" = ui."CanUpdate",
    "CanDelete" = ui."CanDelete",
    "ReadRLSFilterID" = ui."ReadRLSFilterID",
    "CreateRLSFilterID" = ui."CreateRLSFilterID",
    "UpdateRLSFilterID" = ui."UpdateRLSFilterID",
    "DeleteRLSFilterID" = ui."DeleteRLSFilterID"
FROM "__mj"."Entity" AS e,
     "__mj"."EntityPermission" AS ui
WHERE e."ID" = ep."EntityID"
  AND ui."EntityID" = ep."EntityID"
  AND ui."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  AND ui."Type" = 'Allow'
  AND e."Name" IN (
    'MJ: Artifacts',
    'MJ: Collections',
    'MJ: Artifact Versions',
    'MJ: Artifact Version Attributes',
    'MJ: Artifact Permissions',
    'MJ: Collection Permissions',
    'MJ: Collection Artifacts',
    'MJ: Files',
    'MJ: File Entity Record Links',
    'MJ: Record Artifacts',
    'MJ: Artifact Renditions'
  )
  AND ep."RoleID" IN (
      'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid,
      'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E'::uuid
  )
  AND ep."Type" = 'Allow';

-- 2k. F-43: Attach Feedback Reviewer: Rated Conversation Detail Ratings filter
UPDATE "__mj"."EntityPermission" AS ep
SET "ReadRLSFilterID" = 'DE40784D-30A5-439D-B96E-7C595AC5821F'::uuid
FROM "__mj"."Entity" AS e,
     "__mj"."Role" AS r
WHERE e."ID" = ep."EntityID"
  AND r."ID" = ep."RoleID"
  AND e."Name" = 'MJ: Conversation Detail Ratings'
  AND r."Name" = 'Feedback Reviewer'
  AND ep."Type" = 'Allow';

-- ============================================================================
-- 3. Entity & EntityField Security Flags + RecordChange Purge (F-02, F-07..F-09, F-45, F-46, M1)
-- ============================================================================

UPDATE "__mj"."Entity"
SET "AllowCaching" = FALSE,
    "AllowUserSearchAPI" = FALSE
WHERE "Name" IN (
    'MJ: AI Agent Channel Policy Rules',
    'MJ: AI Agent Channel Rate Ledgers',
    'MJ: AI Agent Session Bridges',
    'MJ: Calendar Availability Accounts',
    'MJ: Calendar Availability Projections'
);

UPDATE "__mj"."Entity"
SET "TrackRecordChanges" = FALSE
WHERE "Name" IN (
    'MJ: Credentials',
    'MJ: User Connected Accounts'
);

UPDATE "__mj"."Entity"
SET "TrackRecordChanges" = FALSE,
    "AllowCaching" = FALSE
WHERE "Name" = 'MJ: Inbox Categories';

UPDATE "__mj"."EntityField" AS ef
SET "AllowUpdateAPI" = FALSE
FROM "__mj"."Entity" AS e
WHERE e."ID" = ef."EntityID"
  AND e."Name" = 'MJ: Conversations'
  AND ef."Name" = 'RecordingFileID';

-- F-45: Purge historical RecordChange snapshots containing encrypted credential blobs / disconnected account emails
-- Clear non-cascading FK references (RestoredFromID self-FK and VersionLabelItem.RecordChangeID) first.
UPDATE "__mj"."RecordChange"
SET "RestoredFromID" = NULL
WHERE "RestoredFromID" IN (
    SELECT rc."ID"
    FROM "__mj"."RecordChange" AS rc
    INNER JOIN "__mj"."Entity" AS e ON e."ID" = rc."EntityID"
    WHERE e."Name" IN ('MJ: Credentials', 'MJ: User Connected Accounts')
);

DELETE FROM "__mj"."VersionLabelItem"
WHERE "RecordChangeID" IN (
    SELECT rc."ID"
    FROM "__mj"."RecordChange" AS rc
    INNER JOIN "__mj"."Entity" AS e ON e."ID" = rc."EntityID"
    WHERE e."Name" IN ('MJ: Credentials', 'MJ: User Connected Accounts')
);

DELETE FROM "__mj"."RecordChange"
WHERE "EntityID" IN (
    SELECT "ID"
    FROM "__mj"."Entity"
    WHERE "Name" IN ('MJ: Credentials', 'MJ: User Connected Accounts')
);

-- ============================================================================
-- 4. Filtered Unique Index on Agent Inbox Mailboxes (M2)
-- ============================================================================

CREATE UNIQUE INDEX "UQ_InboxAccount_ChannelType_Address_Agent"
    ON "__mj"."InboxAccount" ("ChannelTypeID", LOWER("AddressOrHandle"))
    WHERE "AgentID" IS NOT NULL AND "AddressOrHandle" IS NOT NULL;

-- ============================================================================
-- 5. Immutable Ownership & CapabilityEnvelope Triggers (F-36, F-43)
-- ============================================================================

CREATE OR REPLACE FUNCTION "__mj"."trgUserConnectedAccount_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND NEW."TypeID" IS NOT DISTINCT FROM OLD."TypeID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on UserConnectedAccount cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or account type columns (UserID, TypeID) on UserConnectedAccount cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ImmutableOwnership" ON "__mj"."UserConnectedAccount";
CREATE TRIGGER "trgUserConnectedAccount_ImmutableOwnership"
BEFORE UPDATE ON "__mj"."UserConnectedAccount"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."trgUserConnectedAccount_ImmutableOwnership_func"();

CREATE OR REPLACE FUNCTION "__mj"."trgUserConnectedAccountToken_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."UserConnectedAccountID" IS NOT DISTINCT FROM OLD."UserConnectedAccountID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on UserConnectedAccountToken cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable parent column UserConnectedAccountID on UserConnectedAccountToken cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccountToken_ImmutableOwnership" ON "__mj"."UserConnectedAccountToken";
CREATE TRIGGER "trgUserConnectedAccountToken_ImmutableOwnership"
BEFORE UPDATE ON "__mj"."UserConnectedAccountToken"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."trgUserConnectedAccountToken_ImmutableOwnership_func"();

CREATE OR REPLACE FUNCTION "__mj"."trgUserConnectedAccountBinding_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."ID" IS NOT DISTINCT FROM OLD."ID"
       AND NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND NEW."UserConnectedAccountID" IS NOT DISTINCT FROM OLD."UserConnectedAccountID"
       AND NEW."TargetEntityID" IS NOT DISTINCT FROM OLD."TargetEntityID"
       AND NEW."TargetRecordID" IS NOT DISTINCT FROM OLD."TargetRecordID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on UserConnectedAccountBinding cannot be modified.'
            USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'Immutable ownership or binding target columns on UserConnectedAccountBinding cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccountBinding_ImmutableOwnership" ON "__mj"."UserConnectedAccountBinding";
CREATE TRIGGER "trgUserConnectedAccountBinding_ImmutableOwnership"
BEFORE UPDATE ON "__mj"."UserConnectedAccountBinding"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."trgUserConnectedAccountBinding_ImmutableOwnership_func"();

CREATE OR REPLACE FUNCTION "__mj"."trgConversation_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_caller_uid TEXT;
BEGIN
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    IF NOT __mj."fn_mj_rls_is_table_enforced"('Conversation') THEN
        RETURN NEW;
    END IF;

    IF NEW."ID" IS DISTINCT FROM OLD."ID" THEN
        RAISE EXCEPTION 'Primary key column ID on Conversation cannot be modified.'
            USING ERRCODE = '42501';
    END IF;

    IF NEW."UserID" IS DISTINCT FROM OLD."UserID"
       OR NEW."TypeID" IS DISTINCT FROM OLD."TypeID"
       OR NEW."AnchorType" IS DISTINCT FROM OLD."AnchorType"
       OR NEW."LinkedEntityID" IS DISTINCT FROM OLD."LinkedEntityID"
       OR NEW."LinkedRecordID" IS DISTINCT FROM OLD."LinkedRecordID"
    THEN
        RAISE EXCEPTION 'Immutable ownership or anchor columns on Conversation cannot be modified.'
            USING ERRCODE = '42501';
    END IF;

    -- F-43 / F-02: CapabilityEnvelopeJSON and RecordingFileID are server-managed; block non-System/non-bypass mutations
    IF NEW."CapabilityEnvelopeJSON" IS DISTINCT FROM OLD."CapabilityEnvelopeJSON"
       OR NEW."RecordingFileID" IS DISTINCT FROM OLD."RecordingFileID" THEN
        RAISE EXCEPTION 'Server-managed columns CapabilityEnvelopeJSON and RecordingFileID on Conversation cannot be modified by non-System callers.'
            USING ERRCODE = '42501';
    END IF;

    v_caller_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));

    IF NEW."__mj_DeletedAt" IS DISTINCT FROM OLD."__mj_DeletedAt"
       AND LOWER(COALESCE(OLD."UserID"::text, '')) <> v_caller_uid THEN
        RAISE EXCEPTION 'Only the conversation owner may soft-delete or restore a Conversation.'
            USING ERRCODE = '42501';
    END IF;

    IF OLD."__mj_DeletedAt" IS NOT NULL AND NEW."__mj_DeletedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'Soft-deleted Conversation rows cannot be modified unless being restored by the owner.'
            USING ERRCODE = '42501';
    END IF;

    IF OLD."AnchorType" = 'Field' THEN
        IF LOWER(COALESCE(OLD."UserID"::text, '')) <> v_caller_uid THEN
            IF NEW."Name" IS DISTINCT FROM OLD."Name"
               OR NEW."Description" IS DISTINCT FROM OLD."Description"
               OR NEW."ExternalID" IS DISTINCT FROM OLD."ExternalID"
               OR NEW."IsArchived" IS DISTINCT FROM OLD."IsArchived"
               OR NEW."IsPinned" IS DISTINCT FROM OLD."IsPinned"
               OR NEW."ProjectID" IS DISTINCT FROM OLD."ProjectID"
               OR NEW."ParentID" IS DISTINCT FROM OLD."ParentID"
               OR NEW."EnvironmentID" IS DISTINCT FROM OLD."EnvironmentID"
               OR NEW."DataContextID" IS DISTINCT FROM OLD."DataContextID"
               OR NEW."ApplicationScope" IS DISTINCT FROM OLD."ApplicationScope"
               OR NEW."ApplicationID" IS DISTINCT FROM OLD."ApplicationID"
               OR NEW."DefaultAgentID" IS DISTINCT FROM OLD."DefaultAgentID"
               OR NEW."AdditionalData" IS DISTINCT FROM OLD."AdditionalData"
               OR NEW."RecordingFileID" IS DISTINCT FROM OLD."RecordingFileID"
               OR NEW."EgressID" IS DISTINCT FROM OLD."EgressID"
               OR NEW."VisitorKey" IS DISTINCT FROM OLD."VisitorKey"
               OR NEW."LastConversationID" IS DISTINCT FROM OLD."LastConversationID"
               OR NEW."AnchorKey" IS DISTINCT FROM OLD."AnchorKey"
               OR NEW."AnchorMetadata" IS DISTINCT FROM OLD."AnchorMetadata"
               OR NEW."TestRunID" IS DISTINCT FROM OLD."TestRunID"
            THEN
                RAISE EXCEPTION 'Non-owner updates on field-anchored conversations may only modify resolution or status fields.'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversation_ImmutableOwnership" ON "__mj"."Conversation";
CREATE TRIGGER "trgConversation_ImmutableOwnership"
BEFORE UPDATE ON "__mj"."Conversation"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."trgConversation_ImmutableOwnership_func"();

-- ============================================================================
-- 6. Inbox Stored Procedure Hardening (F-19)
-- ============================================================================

-- 6a. Revoke EXECUTE on all 10 server-internal Inbox sync/reauth functions from PUBLIC/cdp_UI/cdp_Developer/cdp_Integration
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxAcquireAccountSyncLease' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxRenewAccountSyncLease' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxReleaseAccountSyncLease' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxAssertAccountSyncLeaseHeld' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxCommitAccountSyncBookkeeping' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxClaimReauthNotificationDelivery' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxAssertReauthClaimHeld' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxMarkReauthNotificationDelivered' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxResetAccountAfterReconnect' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxUpdateAccountSyncConfig' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
    END LOOP;
END $$;

-- 6b. Enforce current_setting('mj.user_id', true) ownership check in cdp_UI-callable outbox functions
CREATE OR REPLACE FUNCTION "__mj"."spInboxClaimMessageForSend"(
    IN p_ID            UUID,
    IN p_OwnerUserID   UUID,
    IN p_ExpectedState VARCHAR(20)
)
RETURNS TABLE("AffectedRows" INTEGER) AS
$mjfn$
DECLARE
    _v_row_count INTEGER;
    _v_session_uid TEXT;
BEGIN
    IF NOT __mj."fn_mj_rls_is_bypass_or_system"() THEN
        _v_session_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));
        IF _v_session_uid = '' OR _v_session_uid <> LOWER(p_OwnerUserID::text) THEN
            RAISE EXCEPTION 'Caller session identity does not match OwnerUserID for spInboxClaimMessageForSend.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE "__mj"."InboxMessage" AS "m"
       SET "OutboxState"     = 'Sending',
           "IsDraft"         = FALSE,
           "OutboxClaimedAt" = NOW(),
           "OutboxError"     = NULL
     WHERE "m"."ID" = p_ID
       AND "m"."OwnerUserID" = p_OwnerUserID
       AND "m"."OutboxState" = p_ExpectedState
       AND "m"."OutboxState" IN ('Queued Undo', 'Pending Approval');
    GET DIAGNOSTICS _v_row_count = ROW_COUNT;
    RETURN QUERY SELECT _v_row_count;
END;
$mjfn$ LANGUAGE plpgsql SET search_path = pg_catalog, __mj, pg_temp;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxClaimMessageForSend' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); END IF;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION "__mj"."spInboxCancelMessageByState"(
    IN p_ID            UUID,
    IN p_OwnerUserID   UUID,
    IN p_ExpectedState VARCHAR(20),
    IN p_Reason        TEXT DEFAULT NULL
)
RETURNS TABLE("AffectedRows" INTEGER) AS
$mjfn$
DECLARE
    _v_row_count INTEGER;
    _v_session_uid TEXT;
BEGIN
    IF NOT __mj."fn_mj_rls_is_bypass_or_system"() THEN
        _v_session_uid := LOWER(COALESCE(current_setting('mj.user_id', true), ''));
        IF _v_session_uid = '' OR _v_session_uid <> LOWER(p_OwnerUserID::text) THEN
            RAISE EXCEPTION 'Caller session identity does not match OwnerUserID for spInboxCancelMessageByState.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE "__mj"."InboxMessage" AS "m"
       SET "OutboxState" = 'Cancelled',
           "IsDraft"     = TRUE,
           "OutboxError" = CASE WHEN p_Reason IS NOT NULL THEN p_Reason ELSE "m"."OutboxError" END
     WHERE "m"."ID" = p_ID
       AND "m"."OwnerUserID" = p_OwnerUserID
       AND "m"."OutboxState" = p_ExpectedState
       AND "m"."OutboxState" IN ('Queued Undo', 'Pending Approval');
    GET DIAGNOSTICS _v_row_count = ROW_COUNT;
    RETURN QUERY SELECT _v_row_count;
END;
$mjfn$ LANGUAGE plpgsql SET search_path = pg_catalog, __mj, pg_temp;

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spInboxCancelMessageByState' AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration'); END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig); END IF;
    END LOOP;
END $$;

-- ============================================================================
-- 7. Least-Privilege DB Role Grant Cleanup (L4, F-41, M1, F-07..F-09)
-- ============================================================================

DO $$
DECLARE
    v_rel TEXT;
    v_role TEXT;
    r RECORD;
BEGIN
    -- L4: Revoke stale SELECT/DML on secret-store views/tables from cdp_UI & PUBLIC
    FOREACH v_rel IN ARRAY ARRAY[
        'vwCredentials',
        'vwOAuthTokens', 'OAuthToken',
        'vwAIAgentCredentials',
        'vwAICredentialBindings',
        'vwCompanyIntegrations'
    ]
    LOOP
        IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON "__mj".%I FROM PUBLIC', v_rel);
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
                EXECUTE format('REVOKE ALL ON "__mj".%I FROM "cdp_UI"', v_rel);
            END IF;
        END IF;
    END LOOP;

    -- Revoke excess Developer/Integration privileges on locked views & tables
    FOREACH v_rel IN ARRAY ARRAY[
        'vwProjects', 'Project',
        'vwProjectRecordLinks', 'ProjectRecordLink',
        'vwAIAgentUserPolicyProjects', 'AIAgentUserPolicyProject',
        'vwAIAgentChannelPolicyRules', 'AIAgentChannelPolicyRule',
        'vwAIAgentSessionBridges', 'AIAgentSessionBridge',
        'vwAIAgentSessionBridgeParticipants', 'AIAgentSessionBridgeParticipant',
        'vwAIAgentSessionChannels', 'AIAgentSessionChannel',
        'vwAIAgentSessions', 'AIAgentSession',
        'vwAIAgentNotes', 'AIAgentNote',
        'vwConversationCompactionRuns', 'ConversationCompactionRun',
        'vwOAuthAuthorizationStates', 'OAuthAuthorizationState',
        'vwUserNotificationPreferences', 'UserNotificationPreference',
        'vwUserNotifications', 'UserNotification',
        'vwUserPushDevices', 'UserPushDevice',
        'vwUserRoutineRecipients', 'UserRoutineRecipient',
        'vwUserRoutineRuns', 'UserRoutineRun',
        'vwUserRoutines', 'UserRoutine'
    ]
    LOOP
        IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON "__mj".%I FROM PUBLIC', v_rel);
            FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                    EXECUTE format('REVOKE ALL ON "__mj".%I FROM %I', v_rel, v_role);
                END IF;
            END LOOP;
        END IF;
    END LOOP;

    -- Revoke INSERT/UPDATE/DELETE on read-only base tables from Developer & Integration (and UI on ConversationCompactionRun)
    FOREACH v_rel IN ARRAY ARRAY[
        'ArtifactRendition',
        'FileEntityRecordLink',
        'File',
        'RecordArtifact'
    ]
    LOOP
        IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
            EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON "__mj".%I FROM PUBLIC', v_rel);
            FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                    EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON "__mj".%I FROM %I', v_rel, v_role);
                END IF;
            END LOOP;
        END IF;
    END LOOP;

    IF to_regclass('__mj."ConversationCompactionRun"') IS NOT NULL THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."ConversationCompactionRun" FROM PUBLIC';
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."ConversationCompactionRun" FROM "cdp_UI"';
        END IF;
    END IF;

    -- Revoke DELETE on no-delete base tables from Developer & Integration
    FOREACH v_rel IN ARRAY ARRAY[
        'AIAgentRequest',
        'ArtifactVersion',
        'ArtifactVersionAttribute'
    ]
    LOOP
        IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
            EXECUTE format('REVOKE DELETE ON "__mj".%I FROM PUBLIC', v_rel);
            FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                    EXECUTE format('REVOKE DELETE ON "__mj".%I FROM %I', v_rel, v_role);
                END IF;
            END LOOP;
        END IF;
    END LOOP;

    -- Revoke UI/Developer/Integration privileges on Calendar Availability & Rate Ledgers
    FOREACH v_rel IN ARRAY ARRAY[
        'vwCalendarAvailabilityAccounts', 'CalendarAvailabilityAccount',
        'vwCalendarAvailabilityProjections', 'CalendarAvailabilityProjection',
        'vwAIAgentChannelRateLedgers', 'AIAgentChannelRateLedger'
    ]
    LOOP
        IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON "__mj".%I FROM PUBLIC', v_rel);
            FOREACH v_role IN ARRAY ARRAY['cdp_UI', 'cdp_Developer', 'cdp_Integration']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                    EXECUTE format('REVOKE ALL ON "__mj".%I FROM %I', v_rel, v_role);
                END IF;
            END LOOP;
        END IF;
    END LOOP;

    -- Revoke CRUD routine EXECUTE grants matching locked entities
    FOR r IN
        SELECT p.oid::regprocedure AS sig, p.proname
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN (
              'spCreateCalendarAvailabilityAccount', 'spUpdateCalendarAvailabilityAccount', 'spDeleteCalendarAvailabilityAccount',
              'spCreateCalendarAvailabilityProjection', 'spUpdateCalendarAvailabilityProjection', 'spDeleteCalendarAvailabilityProjection',
              'spCreateAIAgentChannelRateLedger', 'spUpdateAIAgentChannelRateLedger', 'spDeleteAIAgentChannelRateLedger',
              'spCreateAIAgentChannelPolicyRule', 'spUpdateAIAgentChannelPolicyRule', 'spDeleteAIAgentChannelPolicyRule',
              'spCreateAIAgentSessionBridge', 'spUpdateAIAgentSessionBridge', 'spDeleteAIAgentSessionBridge',
              'spCreateAIAgentSessionBridgeParticipant', 'spUpdateAIAgentSessionBridgeParticipant', 'spDeleteAIAgentSessionBridgeParticipant',
              'spCreateAIAgentSessionChannel', 'spUpdateAIAgentSessionChannel', 'spDeleteAIAgentSessionChannel',
              'spCreateAIAgentSession', 'spUpdateAIAgentSession', 'spDeleteAIAgentSession',
              'spCreateAIAgentNote', 'spUpdateAIAgentNote', 'spDeleteAIAgentNote',
              'spDeleteAIAgentRequest',
              'spCreateConversationCompactionRun', 'spUpdateConversationCompactionRun', 'spDeleteConversationCompactionRun',
              'spCreateOAuthAuthorizationState', 'spUpdateOAuthAuthorizationState', 'spDeleteOAuthAuthorizationState',
              'spCreateProject', 'spUpdateProject', 'spDeleteProject',
              'spCreateProjectRecordLink', 'spUpdateProjectRecordLink', 'spDeleteProjectRecordLink',
              'spCreateAIAgentUserPolicyProject', 'spUpdateAIAgentUserPolicyProject', 'spDeleteAIAgentUserPolicyProject',
              'spCreateUserNotificationPreference', 'spUpdateUserNotificationPreference', 'spDeleteUserNotificationPreference',
              'spCreateUserNotification', 'spUpdateUserNotification', 'spDeleteUserNotification',
              'spCreateUserPushDevice', 'spUpdateUserPushDevice', 'spDeleteUserPushDevice',
              'spCreateUserRoutineRecipient', 'spUpdateUserRoutineRecipient', 'spDeleteUserRoutineRecipient',
              'spCreateUserRoutineRun', 'spUpdateUserRoutineRun', 'spDeleteUserRoutineRun',
              'spCreateUserRoutine', 'spUpdateUserRoutine', 'spDeleteUserRoutine',
              'spCreateArtifactRendition', 'spUpdateArtifactRendition', 'spDeleteArtifactRendition',
              'spDeleteArtifactVersionAttribute',
              'spDeleteArtifactVersion',
              'spCreateFileEntityRecordLink', 'spUpdateFileEntityRecordLink', 'spDeleteFileEntityRecordLink',
              'spCreateFile', 'spUpdateFile', 'spDeleteFile',
              'spCreateRecordArtifact', 'spUpdateRecordArtifact', 'spDeleteRecordArtifact'
          )
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration']
        LOOP
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, v_role);
            END IF;
        END LOOP;
        IF r.proname LIKE '%CalendarAvailability%'
           OR r.proname LIKE '%AIAgentChannelRateLedger%'
           OR r.proname LIKE '%ConversationCompactionRun%' THEN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
                EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI"', r.sig);
            END IF;
        END IF;
    END LOOP;

    -- Revoke OAuthToken write/delete routines from cdp_UI & PUBLIC
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN ('spCreateOAuthToken', 'spUpdateOAuthToken', 'spDeleteOAuthToken')
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM "cdp_UI"', r.sig);
        END IF;
    END LOOP;

    -- WS4 (PG): Revoke default PUBLIC EXECUTE on sensitive Artifact CRUD routines
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN (
              'spCreateArtifactGuestShareLink', 'spUpdateArtifactGuestShareLink', 'spDeleteArtifactGuestShareLink',
              'spCreateArtifactUse', 'spUpdateArtifactUse', 'spDeleteArtifactUse',
              'spCreateArtifactWorkingState', 'spUpdateArtifactWorkingState', 'spDeleteArtifactWorkingState'
          )
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;

    -- Align cdp_UI view/table/routine grants with UI EntityPermission on Cross-App Projects entities
    -- (V202701011345 revoked cdp_UI before UI permissions were applied; revoking Developer/Integration
    -- above left runtime logins without SELECT on vwAIAgentUserPolicyProjects / vwProjectRecordLinks).
    -- Unlike SQL Server (which relies on same-schema ownership chaining and grants only views/SPs to
    -- cdp_UI), PG views use security_invoker = true and CRUD routines are SECURITY INVOKER, so PG
    -- requires explicit base-table SELECT/DML grants to deliver the exact same effective UI access.
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        FOREACH v_rel IN ARRAY ARRAY[
            'vwAIAgentUserPolicyProjects',
            'vwProjectRecordLinks',
            'vwProjectLinkTypes',
            'ProjectLinkType'
        ]
        LOOP
            IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT ON "__mj".%I TO "cdp_UI"', v_rel);
            END IF;
        END LOOP;

        FOREACH v_rel IN ARRAY ARRAY[
            'AIAgentUserPolicyProject',
            'ProjectRecordLink'
        ]
        LOOP
            IF to_regclass(format('__mj.%I', v_rel)) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "__mj".%I TO "cdp_UI"', v_rel);
            END IF;
        END LOOP;

        FOR r IN
            SELECT p.oid::regprocedure AS sig
            FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = '__mj'
              AND p.proname IN (
                  'spCreateAIAgentUserPolicyProject', 'spUpdateAIAgentUserPolicyProject', 'spDeleteAIAgentUserPolicyProject',
                  'spCreateProjectRecordLink', 'spUpdateProjectRecordLink', 'spDeleteProjectRecordLink'
              )
              AND p.prokind IN ('f', 'p')
        LOOP
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"', r.sig);
        END LOOP;
    END IF;
END $$;

-- ============================================================================
-- 8. PostgreSQL SECURITY DEFINER Trigger Function Hardening (F-47)
-- ============================================================================

CREATE OR REPLACE FUNCTION "__mj"."trgConversationDetail_AssignSequence_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(1296126789, hashtext(NEW."ConversationID"::text));

    SELECT COALESCE(MAX("Sequence"), 0) + 1
      INTO NEW."Sequence"
      FROM "__mj"."ConversationDetail"
     WHERE "ConversationID" = NEW."ConversationID";

    RETURN NEW;
END;
$$;

DO $$
DECLARE
    v_fn TEXT;
    v_role TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass')
       AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
        ALTER FUNCTION "__mj"."trgConversationDetail_AssignSequence_func"() OWNER TO "mj_rls_bypass";
    END IF;

    FOREACH v_fn IN ARRAY ARRAY[
        'trgConversationDetail_AssignSequence_func',
        'trgUser_SyncUserEffectivePrincipal_func',
        'trgUserRole_SyncUserEffectivePrincipal_func',
        'trgEmployee_SyncUserEffectivePrincipal_func',
        'trgPrincipalGroupMember_SyncUserEffectivePrincipal_func',
        'trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func'
    ]
    LOOP
        IF EXISTS (
            SELECT 1 FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = '__mj' AND p.proname = v_fn
        ) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION "__mj".%I() FROM PUBLIC', v_fn);
            FOREACH v_role IN ARRAY ARRAY['cdp_UI', 'cdp_Developer', 'cdp_Integration']
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
                    EXECUTE format('REVOKE ALL ON FUNCTION "__mj".%I() FROM %I', v_fn, v_role);
                END IF;
            END LOOP;
        END IF;
    END LOOP;
END $$;

-- ============================================================================
-- 9. Update Deployed DB-Layer Native RLS Policy Functions (F-01 / H2, F-43)
-- ============================================================================
-- 9a. F-01 / H2: Remove bare self-enrollment (p_userid = current_user) from fn_rls_agentchannelparticipant_insert_check.

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(p_agentchannelid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 4f9744bc4d2c8152064338f1f1ecbb58240abff8613156223b106f85e592ebd4
    -- Entity: MJ: Agent Channel Participants | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create]
    SELECT
    COALESCE((
        NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
        AND (
            (
                /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
            )
            OR (
                /* Role: deafccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Agent Channel Participant Create */
                'deafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND ((p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."__mj_DeletedAt" IS NULL) AND '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid <> (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND COALESCE(current_setting('mj.is_anonymous', true), '') <> '1' AND (p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND c."__mj_DeletedAt" IS NULL) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND acp."Role" = 'Initiator'))))
            )
            OR (
                /* Role: dfafccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Agent Channel Participant Create */
                'dfafccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND ((p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."__mj_DeletedAt" IS NULL) AND '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid <> (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND COALESCE(current_setting('mj.is_anonymous', true), '') <> '1' AND (p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND c."__mj_DeletedAt" IS NULL) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND acp."Role" = 'Initiator'))))
            )
            OR (
                /* Role: e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Agent Channel Participant Create */
                'e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND ((p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."__mj_DeletedAt" IS NULL) AND '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid <> (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND COALESCE(current_setting('mj.is_anonymous', true), '') <> '1' AND (p_agentchannelid IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND c."__mj_DeletedAt" IS NULL) OR p_agentchannelid IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND acp."Role" = 'Initiator'))))
            )
        )
    ), FALSE);
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        BEGIN
            EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXCEPTION
            WHEN insufficient_privilege THEN
                RAISE NOTICE 'Skipping ALTER FUNCTION OWNER TO mj_rls_bypass (insufficient_privilege on managed host).';
        END;
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."AgentChannelParticipant"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."AgentChannelParticipant"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."AgentChannelParticipant"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."AgentChannelParticipant"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_agentchannelparticipant_insert_check"(uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
    v_search_path TEXT := pg_catalog.current_setting('search_path');
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_policy p
        JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = '__mj' AND c.relname = 'AgentChannelParticipant' AND p.polname = 'pol_rls_agentchannelparticipant_insert'
    ) THEN
        PERFORM pg_catalog.set_config('search_path', 'public', true);
        SELECT md5(
            COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
            COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
            p.polcmd::text || E'\x1f' ||
            p.polpermissive::text || E'\x1f' ||
            COALESCE(
                (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
                 FROM pg_catalog.pg_proc fn
                 WHERE fn.pronamespace = c.relnamespace
                   AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                       CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
                ''
            )
        )
        INTO v_expr_md5
        FROM pg_catalog.pg_policy p
        JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = '__mj' AND c.relname = 'AgentChannelParticipant' AND p.polname = 'pol_rls_agentchannelparticipant_insert';
        PERFORM pg_catalog.set_config('search_path', v_search_path, true);
        EXECUTE format(
            'COMMENT ON POLICY %I ON %I.%I IS %L',
            'pol_rls_agentchannelparticipant_insert', '__mj', 'AgentChannelParticipant',
            '@mj-rls-rule-hash: 4f9744bc4d2c8152064338f1f1ecbb58240abff8613156223b106f85e592ebd4 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Agent Channel Participant Create]'
        );
    END IF;
END $mj_rls_comment$;

-- 9b. F-43: Remove Feedback Reviewer from exempt roles in fn_rls_conversationdetailrating_select_check.

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(p_conversationdetailid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 39f033913df9e3afe2fce745302360209a86e418f858ee389602652af45a6741
    -- Entity: MJ: Conversation Detail Ratings | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1: Feedback Reviewer: Rated Conversation Detail Ratings; 9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02: Support Compliance: Scoped Conversation Detail Ratings; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Accessible Conversation Detail Ratings]
    SELECT
    COALESCE((
        NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
        AND (
            (
                /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
            )
            OR (
                /* Role: 7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1 | Filter: Feedback Reviewer: Rated Conversation Detail Ratings */
                '7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND (EXISTS (SELECT 1 FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE cd."ID" = p_conversationdetailid AND c."__mj_DeletedAt" IS NULL AND ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94'))))
            )
            OR (
                /* Role: 9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02 | Filter: Support Compliance: Scoped Conversation Detail Ratings */
                '9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND (EXISTS (SELECT 1 FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE cd."ID" = p_conversationdetailid AND c."__mj_DeletedAt" IS NULL AND (((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."UserID" = (CASE WHEN NULLIF(current_setting('mj.support_scope_user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.support_scope_user_id', true), ''))::uuid ELSE NULL END) OR c."ID" = (CASE WHEN NULLIF(current_setting('mj.support_scope_conversation_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.support_scope_conversation_id', true), ''))::uuid ELSE NULL END))))))
            )
            OR (
                /* Role: e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Accessible Conversation Detail Ratings */
                'e0afccec-6a37-ef11-86d4-000d3a4e707e' = ANY(string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ','))
                AND (((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND EXISTS (SELECT 1 FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE cd."ID" = p_conversationdetailid AND c."__mj_DeletedAt" IS NULL AND (1 = 1))) OR EXISTS (SELECT 1 FROM "__mj"."ConversationDetail" cd INNER JOIN "__mj"."Conversation" c ON c."ID" = cd."ConversationID" WHERE cd."ID" = p_conversationdetailid AND c."__mj_DeletedAt" IS NULL AND ((((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ID" IN (SELECT CASE WHEN rp."ResourceRecordID" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN rp."ResourceRecordID"::uuid ELSE NULL END FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)))))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94' AND c."ID" IN (SELECT acp."AgentChannelID" FROM "__mj"."AgentChannelParticipant" acp WHERE acp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))) OR ((c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL) AND (c."TypeID" IS NULL OR c."TypeID" <> '09E7A069-DB29-4329-BB29-4DF8CB998D94') AND c."ParentID" IS NULL AND c."ProjectID" IS NOT NULL AND (LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": true%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":"true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": "true"%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess":1%' OR LOWER(c."AdditionalData") LIKE '%"inheritfolderaccess": 1%') AND c."ProjectID" IN (SELECT p."ID" FROM "__mj"."Project" p WHERE p."OwnerUserID" IS NULL OR p."OwnerUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) OR p."ID" IN (SELECT CASE WHEN rp."ResourceRecordID" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN rp."ResourceRecordID"::uuid ELSE NULL END FROM "__mj"."ResourcePermission" rp WHERE rp."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355' AND rp."Status" = 'Approved' AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= NOW()) AND (rp."EndSharingAt" IS NULL OR rp."EndSharingAt" > NOW()) AND ((rp."Type" = 'User' AND rp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR (rp."Type" = 'Role' AND rp."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))))))) OR (c."AnchorType" IS NOT NULL AND c."LinkedEntityID" IS NOT NULL AND c."LinkedRecordID" IS NOT NULL AND c."LinkedEntityID" IN (SELECT ep."EntityID" FROM "__mj"."EntityPermission" ep INNER JOIN "__mj"."UserRole" ur ON ur."RoleID" = ep."RoleID" WHERE ur."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND ep."CanRead" = TRUE AND (ep."Type" IS NULL OR ep."Type" <> 'Deny')) AND c."LinkedEntityID" NOT IN (SELECT epd."EntityID" FROM "__mj"."EntityPermission" epd INNER JOIN "__mj"."UserRole" urd ON urd."RoleID" = epd."RoleID" WHERE urd."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND epd."CanRead" = TRUE AND epd."Type" = 'Deny')))))))
            )
        )
    ), FALSE);
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        BEGIN
            EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXCEPTION
            WHEN insufficient_privilege THEN
                RAISE NOTICE 'Skipping ALTER FUNCTION OWNER TO mj_rls_bypass (insufficient_privilege on managed host).';
        END;
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."ConversationDetailRating"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."ConversationDetailRating"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."ConversationDetailRating"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."ConversationDetailRating"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_conversationdetailrating_select_check"(uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
    v_search_path TEXT := pg_catalog.current_setting('search_path');
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_policy p
        JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = '__mj' AND c.relname = 'ConversationDetailRating' AND p.polname = 'pol_rls_conversationdetailrating_select'
    ) THEN
        PERFORM pg_catalog.set_config('search_path', 'public', true);
        SELECT md5(
            COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
            COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
            p.polcmd::text || E'\x1f' ||
            p.polpermissive::text || E'\x1f' ||
            COALESCE(
                (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
                 FROM pg_catalog.pg_proc fn
                 WHERE fn.pronamespace = c.relnamespace
                   AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                       CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
                ''
            )
        )
        INTO v_expr_md5
        FROM pg_catalog.pg_policy p
        JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = '__mj' AND c.relname = 'ConversationDetailRating' AND p.polname = 'pol_rls_conversationdetailrating_select';
        PERFORM pg_catalog.set_config('search_path', v_search_path, true);
        EXECUTE format(
            'COMMENT ON POLICY %I ON %I.%I IS %L',
            'pol_rls_conversationdetailrating_select', '__mj', 'ConversationDetailRating',
            '@mj-rls-rule-hash: 39f033913df9e3afe2fce745302360209a86e418f858ee389602652af45a6741 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1: Feedback Reviewer: Rated Conversation Detail Ratings; 9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02: Support Compliance: Scoped Conversation Detail Ratings; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Accessible Conversation Detail Ratings]'
        );
    END IF;
END $mj_rls_comment$;

-- ============================================================================
-- 10. Update MCP OAuth Token CredentialType FieldSchema (F-11 / P1-9)
-- ============================================================================
-- Allows per-user ownerUserId and token metadata fields (expiresAt, tokenType, scope,
-- principalEmail, providerName, tenantId, issuedAt) inside encrypted MCP OAuth Token
-- credential Values immediately upon migration (matching metadata/credential-types/schemas/mcp-oauth-token.schema.json)
-- so Ajv validation succeeds on upgraded databases prior to metadata sync.
UPDATE "__mj"."CredentialType"
SET "FieldSchema" = '{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","title":"MCP OAuth Token","description":"OAuth2 tokens for MCP server connections","properties":{"accessToken":{"type":"string","description":"OAuth2 access token for authenticating MCP API requests","minLength":1},"refreshToken":{"type":"string","description":"OAuth2 refresh token for obtaining new access tokens when the current one expires"},"ownerUserId":{"type":"string","description":"Owning MJ User ID for user-delegated MCP OAuth tokens"},"expiresAt":{"type":"string","description":"Access-token expiration timestamp (Unix epoch seconds or ISO-8601) stored inside encrypted Values so multi-user cold loads retain accurate expiry without blocking refresh_token reads"},"tokenType":{"type":"string","description":"OAuth2 token type (e.g., Bearer)"},"scope":{"type":"string","description":"Space-delimited OAuth2 scopes granted for this user token"},"principalEmail":{"type":"string","description":"Email address of the owning principal for user-delegated OAuth tokens"},"providerName":{"type":"string","description":"Logical OAuth provider identifier for user-delegated tokens"},"tenantId":{"type":"string","description":"Optional upstream OAuth tenant identifier"},"issuedAt":{"type":"string","description":"ISO-8601 timestamp when the delegated token payload was stored"}},"required":["accessToken"],"additionalProperties":false}'
WHERE "ID" = '257F4DDB-385E-47A4-A1A4-316BAAE044D4';

