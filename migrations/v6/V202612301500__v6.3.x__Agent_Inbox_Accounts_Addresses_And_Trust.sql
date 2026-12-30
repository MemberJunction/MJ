-- Slice 1B: Agent-owned Inbox accounts, canonical agent email/phone identity constraints,
-- message trust/sanitizer/agent-handled columns, SendGrid API Key AuthMode, and nullable
-- unlimited BodyRetentionDays on InboxGovernancePolicy.

-- 1. Allow 'API Key' AuthMode on InboxChannelType (used by SendGridMail)
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType]
    DROP CONSTRAINT [CK_InboxChannelType_AuthMode];
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType]
    ADD CONSTRAINT [CK_InboxChannelType_AuthMode]
        CHECK ([AuthMode] IN (N'OAuth Delegated', N'OAuth Org Scoped', N'Native MJ Auth', N'Socket App Token', N'API Key', N'Local Fixture', N'Custom'));
GO

-- 2. Agent-owned Inbox accounts partition (AgentID mutually exclusive with UserConnectedAccountID)
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
    ADD [AgentID] UNIQUEIDENTIFIER NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
    ADD CONSTRAINT [FK_InboxAccount_Agent]
        FOREIGN KEY ([AgentID]) REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID]);
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
    ADD CONSTRAINT [CK_InboxAccount_AgentOrConnectedAccount]
        CHECK ([AgentID] IS NULL OR [UserConnectedAccountID] IS NULL);
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional AI Agent that owns this dedicated mailbox (mutually exclusive with UserConnectedAccountID; accessible strictly to this agent and its owner).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'AgentID';
GO

-- 3. Canonical single-source-of-truth EmailAddress & PhoneNumber on AIAgent
--    Filtered unique indexes span ALL statuses so retired/disabled agents keep addresses reserved.
ALTER TABLE [${flyway:defaultSchema}].[AIAgent]
    ADD [EmailAddress] NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
        [PhoneNumber]  NVARCHAR(40)  COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[AIAgent]
    ADD CONSTRAINT [CK_AIAgent_EmailAddress_Normalized]
        CHECK (
            [EmailAddress] IS NULL
            OR (
                [EmailAddress] COLLATE Latin1_General_BIN2 = LOWER(LTRIM(RTRIM([EmailAddress]))) COLLATE Latin1_General_BIN2
                AND DATALENGTH([EmailAddress]) = DATALENGTH(LTRIM(RTRIM([EmailAddress])))
                AND LEN([EmailAddress]) > 0
                AND CHARINDEX(N'@', [EmailAddress]) > 1
                AND CHARINDEX(N' ', [EmailAddress]) = 0
            )
        );
GO

ALTER TABLE [${flyway:defaultSchema}].[AIAgent]
    ADD CONSTRAINT [CK_AIAgent_PhoneNumber_E164]
        CHECK (
            [PhoneNumber] IS NULL
            OR (
                [PhoneNumber] = LTRIM(RTRIM([PhoneNumber]))
                AND DATALENGTH([PhoneNumber]) = DATALENGTH(LTRIM(RTRIM([PhoneNumber])))
                AND CHARINDEX(N' ', [PhoneNumber]) = 0
                AND LEFT([PhoneNumber], 1) = N'+'
                AND LEN([PhoneNumber]) BETWEEN 8 AND 16
                AND LEN(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(SUBSTRING([PhoneNumber], 2, 40), N'0', N''), N'1', N''), N'2', N''), N'3', N''), N'4', N''), N'5', N''), N'6', N''), N'7', N''), N'8', N''), N'9', N'')) = 0
            )
        );
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_AIAgent_EmailAddress]
    ON [${flyway:defaultSchema}].[AIAgent] ([EmailAddress])
    WHERE [EmailAddress] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_AIAgent_PhoneNumber]
    ON [${flyway:defaultSchema}].[AIAgent] ([PhoneNumber])
    WHERE [PhoneNumber] IS NOT NULL;
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical lowercase email address assigned to this AI Agent (globally unique across all statuses, including retired/disabled agents).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgent',
    @level2type = N'COLUMN', @level2name = N'EmailAddress';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical E.164 phone number assigned to this AI Agent (globally unique across all statuses, including retired/disabled agents).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgent',
    @level2type = N'COLUMN', @level2name = N'PhoneNumber';
GO

-- 4. Canonicalize existing AIBridgeAgentIdentity Email & PhoneNumber rows, backfill AIAgent
--    single-source-of-truth columns, and enforce cross-provider DB uniqueness and format invariants.
UPDATE [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
   SET [IdentityValue] = LOWER(LTRIM(RTRIM([IdentityValue])))
 WHERE [IdentityType] = N'Email'
   AND (
       [IdentityValue] COLLATE Latin1_General_BIN2 <> LOWER(LTRIM(RTRIM([IdentityValue]))) COLLATE Latin1_General_BIN2
       OR DATALENGTH([IdentityValue]) <> DATALENGTH(LTRIM(RTRIM([IdentityValue])))
   );
GO

UPDATE [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
   SET [IdentityValue] = CASE
       WHEN LEFT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM([IdentityValue])), N' ', N''), N'-', N''), N'(', N''), N')', N''), N'.', N''), 1) = N'+'
           THEN REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM([IdentityValue])), N' ', N''), N'-', N''), N'(', N''), N')', N''), N'.', N'')
       WHEN LEN(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM([IdentityValue])), N' ', N''), N'-', N''), N'(', N''), N')', N''), N'.', N'')) = 10
           THEN N'+1' + REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM([IdentityValue])), N' ', N''), N'-', N''), N'(', N''), N')', N''), N'.', N'')
       ELSE N'+' + REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM([IdentityValue])), N' ', N''), N'-', N''), N'(', N''), N')', N''), N'.', N'')
   END
 WHERE [IdentityType] = N'PhoneNumber'
   AND (
       LEFT([IdentityValue], 1) <> N'+'
       OR CHARINDEX(N' ', [IdentityValue]) > 0
       OR CHARINDEX(N'-', [IdentityValue]) > 0
       OR CHARINDEX(N'(', [IdentityValue]) > 0
       OR CHARINDEX(N')', [IdentityValue]) > 0
       OR CHARINDEX(N'.', [IdentityValue]) > 0
   );
GO

-- Fail fast if any single agent has multiple distinct active Email or PhoneNumber bridge identities
-- so ambiguous pre-existing assignments are reconciled before backfilling AIAgent.
IF EXISTS (
    SELECT 1
      FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
     WHERE [IdentityType] = N'Email' AND [IsActive] = 1
     GROUP BY [AgentID]
    HAVING COUNT(DISTINCT [IdentityValue]) > 1
)
BEGIN
    RAISERROR(N'Migration halted: one or more AIAgent rows have multiple distinct active Email rows in AIBridgeAgentIdentity. Reconcile duplicates before re-running.', 16, 1);
END
GO

IF EXISTS (
    SELECT 1
      FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
     WHERE [IdentityType] = N'PhoneNumber' AND [IsActive] = 1
     GROUP BY [AgentID]
    HAVING COUNT(DISTINCT [IdentityValue]) > 1
)
BEGIN
    RAISERROR(N'Migration halted: one or more AIAgent rows have multiple distinct active PhoneNumber rows in AIBridgeAgentIdentity. Reconcile duplicates before re-running.', 16, 1);
END
GO

-- Backfill unambiguous active Email and PhoneNumber bridge identities into AIAgent
UPDATE a
   SET a.[EmailAddress] = b.[IdentityValue]
  FROM [${flyway:defaultSchema}].[AIAgent] a
 INNER JOIN (
    SELECT [AgentID], MIN([IdentityValue]) AS [IdentityValue]
      FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
     WHERE [IdentityType] = N'Email' AND [IsActive] = 1
     GROUP BY [AgentID]
 ) b ON b.[AgentID] = a.[ID]
 WHERE a.[EmailAddress] IS NULL;
GO

UPDATE a
   SET a.[PhoneNumber] = b.[IdentityValue]
  FROM [${flyway:defaultSchema}].[AIAgent] a
 INNER JOIN (
    SELECT [AgentID], MIN([IdentityValue]) AS [IdentityValue]
      FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
     WHERE [IdentityType] = N'PhoneNumber' AND [IsActive] = 1
     GROUP BY [AgentID]
 ) b ON b.[AgentID] = a.[ID]
 WHERE a.[PhoneNumber] IS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
    ADD CONSTRAINT [CK_AIBridgeAgentIdentity_NormalizedContactValue]
        CHECK (
            [IdentityType] NOT IN (N'Email', N'PhoneNumber')
            OR (
                [IdentityType] = N'Email'
                AND [IdentityValue] COLLATE Latin1_General_BIN2 = LOWER(LTRIM(RTRIM([IdentityValue]))) COLLATE Latin1_General_BIN2
                AND DATALENGTH([IdentityValue]) = DATALENGTH(LTRIM(RTRIM([IdentityValue])))
                AND LEN([IdentityValue]) > 0
                AND CHARINDEX(N'@', [IdentityValue]) > 1
                AND CHARINDEX(N' ', [IdentityValue]) = 0
            )
            OR (
                [IdentityType] = N'PhoneNumber'
                AND [IdentityValue] = LTRIM(RTRIM([IdentityValue]))
                AND DATALENGTH([IdentityValue]) = DATALENGTH(LTRIM(RTRIM([IdentityValue])))
                AND CHARINDEX(N' ', [IdentityValue]) = 0
                AND LEFT([IdentityValue], 1) = N'+'
                AND LEN([IdentityValue]) BETWEEN 8 AND 16
                AND LEN(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(SUBSTRING([IdentityValue], 2, 40), N'0', N''), N'1', N''), N'2', N''), N'3', N''), N'4', N''), N'5', N''), N'6', N''), N'7', N''), N'8', N''), N'9', N'')) = 0
            )
        );
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_AIBridgeAgentIdentity_ContactAddress]
    ON [${flyway:defaultSchema}].[AIBridgeAgentIdentity] ([IdentityType], [IdentityValue])
    WHERE [IdentityType] IN (N'Email', N'PhoneNumber');
GO

-- 5. Message trust state, Tier-0 sanitizer metadata, rule evaluation provenance, and separate agent-handled state
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage]
    ADD [TrustState]           NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
            CONSTRAINT [DF_InboxMessage_TrustState] DEFAULT (N'Trusted'),
        [SanitizerStatus]      NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
            CONSTRAINT [DF_InboxMessage_SanitizerStatus] DEFAULT (N'Clean'),
        [SanitizerSummaryJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
        [AgentHandledAt]       DATETIMEOFFSET NULL,
        [AgentHandledByRunID]  UNIQUEIDENTIFIER NULL,
        [RuleEvaluationJSON]   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxMessage]
    ADD CONSTRAINT [CK_InboxMessage_TrustState]
        CHECK ([TrustState] IN (N'Trusted', N'Untrusted', N'Quarantined'));
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxMessage]
    ADD CONSTRAINT [CK_InboxMessage_SanitizerStatus]
        CHECK ([SanitizerStatus] IN (N'Clean', N'Sanitized', N'Flagged', N'Held'));
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxMessage]
    ADD CONSTRAINT [FK_InboxMessage_AgentHandledByRun]
        FOREIGN KEY ([AgentHandledByRunID]) REFERENCES [${flyway:defaultSchema}].[AIAgentRun]([ID]);
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Server-controlled trust classification of this message for agent context isolation (Trusted, Untrusted, Quarantined).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'TrustState';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Deterministic sanitizer outcome applied to inbound message content (Clean, Sanitized, Flagged, Held).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SanitizerStatus';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Structured JSON summary of stripped hidden markup, Unicode control characters, or suspicious markers detected during sanitization.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SanitizerSummaryJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp when an AI Agent processed this message, kept strictly separate from human IsRead state.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'AgentHandledAt';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Structured JSON provenance recording which channel policy rules matched and what capability envelope governed handling.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'RuleEvaluationJSON';
GO

-- 6. Allow nullable BodyRetentionDays on InboxGovernancePolicy (NULL = unlimited/permanent retention)
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy]
    DROP CONSTRAINT [CK_InboxGovernancePolicy_BodyRetentionDays];
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy]
    ALTER COLUMN [BodyRetentionDays] INT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy]
    ADD CONSTRAINT [CK_InboxGovernancePolicy_BodyRetentionDays]
        CHECK ([BodyRetentionDays] IS NULL OR [BodyRetentionDays] >= 0);
GO























































/* SQL text to insert new entity fields and regenerate views/procedures for modified entities */
/* Generated by MemberJunction CodeGen — DO NOT EDIT BELOW THIS LINE */
/* SQL text to insert 9 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5f488a9f-d438-4d64-a8bd-5c44ef459a37' OR (EntityID = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND Name = 'EmailAddress')) BEGIN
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
            '5f488a9f-d438-4d64-a8bd-5c44ef459a37',
            'CDB135CC-6D3C-480B-90AE-25B7805F82C1', -- Entity: MJ: AI Agents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1'),
            'EmailAddress',
            'Email Address',
            'Canonical lowercase email address assigned to this AI Agent (globally unique across all statuses, including retired/disabled agents).',
            'nvarchar',
            640,
            0,
            0,
            1,
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2e565a47-c45c-43a4-a5bc-46e104f0b8c4' OR (EntityID = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND Name = 'PhoneNumber')) BEGIN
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
            '2e565a47-c45c-43a4-a5bc-46e104f0b8c4',
            'CDB135CC-6D3C-480B-90AE-25B7805F82C1', -- Entity: MJ: AI Agents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1'),
            'PhoneNumber',
            'Phone Number',
            'Canonical E.164 phone number assigned to this AI Agent (globally unique across all statuses, including retired/disabled agents).',
            'nvarchar',
            80,
            0,
            0,
            1,
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ecdbbbfd-a313-426b-9e79-4bebb87a7b70' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'AgentID')) BEGIN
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
            'ecdbbbfd-a313-426b-9e79-4bebb87a7b70',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'AgentID',
            'Agent ID',
            'Optional AI Agent that owns this dedicated mailbox (mutually exclusive with UserConnectedAccountID; accessible strictly to this agent and its owner).',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'CDB135CC-6D3C-480B-90AE-25B7805F82C1',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '854df3f1-ef1a-4231-a48a-9fb3531d383c' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'TrustState')) BEGIN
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
            '854df3f1-ef1a-4231-a48a-9fb3531d383c',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'TrustState',
            'Trust State',
            'Server-controlled trust classification of this message for agent context isolation (Trusted, Untrusted, Quarantined).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Trusted',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '68333dd8-9533-447b-97b1-7b349ee210ea' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SanitizerStatus')) BEGIN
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
            '68333dd8-9533-447b-97b1-7b349ee210ea',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SanitizerStatus',
            'Sanitizer Status',
            'Deterministic sanitizer outcome applied to inbound message content (Clean, Sanitized, Flagged, Held).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Clean',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd65e6d50-b02a-474a-9068-75f83290e3a5' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SanitizerSummaryJSON')) BEGIN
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
            'd65e6d50-b02a-474a-9068-75f83290e3a5',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SanitizerSummaryJSON',
            'Sanitizer Summary JSON',
            'Structured JSON summary of stripped hidden markup, Unicode control characters, or suspicious markers detected during sanitization.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0bb63d7a-3cb0-4333-aa20-39930bbbc1ae' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AgentHandledAt')) BEGIN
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
            '0bb63d7a-3cb0-4333-aa20-39930bbbc1ae',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AgentHandledAt',
            'Agent Handled At',
            'Timestamp when an AI Agent processed this message, kept strictly separate from human IsRead state.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e3decf21-01f1-403e-8756-97d2e5a38b33' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AgentHandledByRunID')) BEGIN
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
            'e3decf21-01f1-403e-8756-97d2e5a38b33',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AgentHandledByRunID',
            'Agent Handled By Run ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '5190AF93-4C39-4429-BDAA-0AEB492A0256',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0488bdd2-3388-41cc-825c-ba4a45ff41c4' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'RuleEvaluationJSON')) BEGIN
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
            '0488bdd2-3388-41cc-825c-ba4a45ff41c4',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'RuleEvaluationJSON',
            'Rule Evaluation JSON',
            'Structured JSON provenance recording which channel policy rules matched and what capability envelope governed handling.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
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

/* SQL text to sync entity unique keys (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('711cd013-37d3-4ec6-864f-9787adc71990', '7EFB8744-CF96-4C61-8A78-92FAC4FE1B77', 'UQ_AIBridgeAgentIdentity_ContactAddress', 'IdentityType,IdentityValue', '([IdentityType] IN (N''Email'', N''PhoneNumber''))');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('574676dd-a146-4381-a63d-e4647fc3beec', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'UQ_AIAgent_EmailAddress', 'EmailAddress', '([EmailAddress] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('fae013f0-5453-4d28-87af-d3f5a2307a1e', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'UQ_AIAgent_PhoneNumber', 'PhoneNumber', '([PhoneNumber] IS NOT NULL)');

/* SQL text to sync entity indexes (221 added, 17 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '142870bb-0a08-41ac-818d-0b82d9aa4317', '7EFB8744-CF96-4C61-8A78-92FAC4FE1B77', 'UQ_AIBridgeAgentIdentity_ContactAddress', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([IdentityType] IN (N''Email'', N''PhoneNumber''))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '7EFB8744-CF96-4C61-8A78-92FAC4FE1B77' AND existing.[Name] = 'UQ_AIBridgeAgentIdentity_ContactAddress');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ea328990-6714-43d8-8cb4-4fab67a9a87d', ei.[ID], 'F95225B4-9736-4048-9878-63A1E2027B19', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '7EFB8744-CF96-4C61-8A78-92FAC4FE1B77' AND ei.[Name] = 'UQ_AIBridgeAgentIdentity_ContactAddress' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '04dc1d2e-e87a-4e5a-807a-bf3ee88833fd', ei.[ID], '55DF4D22-4556-4067-80B2-BE5878FE3AD1', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '7EFB8744-CF96-4C61-8A78-92FAC4FE1B77' AND ei.[Name] = 'UQ_AIBridgeAgentIdentity_ContactAddress' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '40a98b47-8623-4077-be26-616d45918a1c', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'UQ_AIAgent_EmailAddress', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([EmailAddress] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND existing.[Name] = 'UQ_AIAgent_EmailAddress');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8f1664bb-7956-46f1-8bd7-15b24f7aa048', ei.[ID], '5F488A9F-D438-4D64-A8BD-5C44EF459A37', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND ei.[Name] = 'UQ_AIAgent_EmailAddress' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b39edd35-abcd-4a14-99b0-fcc5d6df4a72', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'UQ_AIAgent_PhoneNumber', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([PhoneNumber] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND existing.[Name] = 'UQ_AIAgent_PhoneNumber');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0c0245df-d921-435c-9c67-c2c3a292b4d8', ei.[ID], '2E565A47-C45C-43A4-A5BC-46E104F0B8C4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND ei.[Name] = 'UQ_AIAgent_PhoneNumber' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync 6 entity field value row(s) for entity field ID 29B5AE62-1358-441F-861E-7404F74D287A */
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=2 WHERE ID='DC302C06-EFA5-4F1E-B5BA-C6F355D5EC2A';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=3 WHERE ID='ED3C838D-8701-4C18-AA40-A55D10980A0D';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=4 WHERE ID='C2B2EF7B-75CA-493B-82ED-2A31C2D6906E';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=5 WHERE ID='87DF4741-2D79-4440-B82A-728F37B276F5';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=6 WHERE ID='44EDA573-8264-44CB-9C74-B3F15B75B5D1';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=7 WHERE ID='209E6F56-138E-4646-B0E2-74F1A031C952';

/* SQL text to sync 7 entity field value row(s) for entity field ID 426AC88B-C51A-40DF-B815-FEA2521DB0BE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4a2a852a-3a24-4350-b158-6e08637c3f66', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 1, 'API Key', 'API Key', 'Check', GETUTCDATE(), GETUTCDATE());
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=2 WHERE ID='5B71B335-4642-48A8-AF05-337D6DD1126D';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=3 WHERE ID='E5AE5404-C6B2-4AD1-BD43-F86679EEFB79';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=4 WHERE ID='966B9BE5-368C-45C0-844A-8EDEE7A489FE';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=5 WHERE ID='6AE73AF7-A975-4BD8-915E-660A7E2BBD2C';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=6 WHERE ID='DC933506-73BC-4B9A-9EF7-E2E1A13E3E5B';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=7 WHERE ID='2E7FC845-F1E8-424B-A198-353FB597A98A';

/* SQL text to sync 3 entity field value row(s) for entity field ID 854DF3F1-EF1A-4231-A48A-9FB3531D383C */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8b60bff4-f7b7-4c80-b009-b4bd043476de', '854DF3F1-EF1A-4231-A48A-9FB3531D383C', 1, 'Quarantined', 'Quarantined', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('220e4b9a-24df-424a-b948-8da659573e1b', '854DF3F1-EF1A-4231-A48A-9FB3531D383C', 2, 'Trusted', 'Trusted', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b064a2d5-ebc0-4293-abbb-13ac886f9483', '854DF3F1-EF1A-4231-A48A-9FB3531D383C', 3, 'Untrusted', 'Untrusted', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 854DF3F1-EF1A-4231-A48A-9FB3531D383C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='854DF3F1-EF1A-4231-A48A-9FB3531D383C';

/* SQL text to sync 4 entity field value row(s) for entity field ID 68333DD8-9533-447B-97B1-7B349EE210EA */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b89b8001-1997-4770-a6cc-6f1acf10b434', '68333DD8-9533-447B-97B1-7B349EE210EA', 1, 'Clean', 'Clean', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c2ae1d88-9c21-4dfd-a2be-c933458c4355', '68333DD8-9533-447B-97B1-7B349EE210EA', 2, 'Flagged', 'Flagged', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('049462fa-daec-482c-a483-87d727019f96', '68333DD8-9533-447B-97B1-7B349EE210EA', 3, 'Held', 'Held', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('58fcca12-1ed1-4383-a91c-a841fa58f6fa', '68333DD8-9533-447B-97B1-7B349EE210EA', 4, 'Sanitized', 'Sanitized', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 68333DD8-9533-447B-97B1-7B349EE210EA */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='68333DD8-9533-447B-97B1-7B349EE210EA';

/* SQL text to sync 3 entity field value row(s) for entity field ID 4F0115E7-7AF1-44F9-8804-AABA599135FF */
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=6 WHERE ID='1C16BB2F-3800-4129-830C-35818C710A76';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=7 WHERE ID='D3A3E236-F9CB-49A1-ABED-372E74BC42D8';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=8 WHERE ID='95C437A5-861B-4B4C-AB09-2BFA6C60FFDB';


/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Inbox Messages (One To Many via AgentHandledByRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1cba9926-f56b-413a-a28e-e0db6064bc19' OR ([EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'AgentHandledByRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1cba9926-f56b-413a-a28e-e0db6064bc19', '5190AF93-4C39-4429-BDAA-0AEB492A0256', '70907986-0493-4DF3-BB58-F475214FABE3', 'AgentHandledByRunID', 'One To Many', 1, 1, 27, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Agents -> MJ: Inbox Accounts (One To Many via AgentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ace3dbc2-e0cf-4924-bb48-6d473dec73ad' OR ([EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND [RelatedEntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityJoinField] = 'AgentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ace3dbc2-e0cf-4924-bb48-6d473dec73ad', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'AgentID', 'One To Many', 1, 1, 56, GETUTCDATE(), GETUTCDATE())
   END;

/* spCreate SQL for MJ: AI Actions */
-----------------------------------------------------------------
GO

-- SQL Code Generation
-- Entity: MJ: AI Bridge Agent Identities
-- Item: spCreateAIBridgeAgentIdentity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIBridgeAgentIdentity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIBridgeAgentIdentity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIBridgeAgentIdentity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIBridgeAgentIdentity]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @ProviderID uniqueidentifier,
    @IdentityType nvarchar(20),
    @IdentityValue nvarchar(500),
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @IsActive bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
            (
                [ID],
                [AgentID],
                [ProviderID],
                [IdentityType],
                [IdentityValue],
                [DisplayName],
                [IsActive],
                [Configuration],
                [UserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                @ProviderID,
                @IdentityType,
                @IdentityValue,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                ISNULL(@IsActive, 1),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
            (
                [AgentID],
                [ProviderID],
                [IdentityType],
                [IdentityValue],
                [DisplayName],
                [IsActive],
                [Configuration],
                [UserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                @ProviderID,
                @IdentityType,
                @IdentityValue,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                ISNULL(@IsActive, 1),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIBridgeAgentIdentities] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIBridgeAgentIdentity] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Bridge Agent Identities */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIBridgeAgentIdentity] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Bridge Provider Channels */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ChannelTypeID in table InboxAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAccount_ChannelTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ChannelTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAccount_ChannelTypeID ON [${flyway:defaultSchema}].[InboxAccount] ([ChannelTypeID]);

-- Index for foreign key OwnerUserID in table InboxAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAccount_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OwnerUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAccount_OwnerUserID ON [${flyway:defaultSchema}].[InboxAccount] ([OwnerUserID]);

-- Index for foreign key UserConnectedAccountID in table InboxAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAccount_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserConnectedAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAccount_UserConnectedAccountID ON [${flyway:defaultSchema}].[InboxAccount] ([UserConnectedAccountID]);

-- Index for foreign key CredentialID in table InboxAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAccount_CredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAccount_CredentialID ON [${flyway:defaultSchema}].[InboxAccount] ([CredentialID]);

-- Index for foreign key AgentID in table InboxAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAccount_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAccount]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAccount_AgentID ON [${flyway:defaultSchema}].[InboxAccount] ([AgentID]);

/* Base View SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: vwInboxAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxAccounts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxAccounts]
AS
SELECT
    i.*,
    MJInboxChannelType_ChannelTypeID.[Name] AS [ChannelType],
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJCredential_CredentialID.[Name] AS [Credential],
    MJAIAgent_AgentID.[Name] AS [Agent]
FROM
    [${flyway:defaultSchema}].[InboxAccount] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxChannelType] AS MJInboxChannelType_ChannelTypeID
  ON
    [i].[ChannelTypeID] = MJInboxChannelType_ChannelTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_CredentialID
  ON
    [i].[CredentialID] = MJCredential_CredentialID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [i].[AgentID] = MJAIAgent_AgentID.[ID]
GO

/* Base View Permissions SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: Permissions for vwInboxAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI];

/* spCreate SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: spCreateInboxAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAccount]
    @ID uniqueidentifier = NULL,
    @ChannelTypeID uniqueidentifier,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @AccountScope nvarchar(30) = NULL,
    @DisplayLabel nvarchar(200),
    @AddressOrHandle_Clear bit = 0,
    @AddressOrHandle nvarchar(320) = NULL,
    @SyncCursorJSON_Clear bit = 0,
    @SyncCursorJSON nvarchar(MAX) = NULL,
    @SyncPolicyJSON_Clear bit = 0,
    @SyncPolicyJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(30) = NULL,
    @LastSyncError_Clear bit = 0,
    @LastSyncError nvarchar(MAX) = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @IsActive bit = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxAccount]
            (
                [ID],
                [ChannelTypeID],
                [OwnerUserID],
                [UserConnectedAccountID],
                [CredentialID],
                [AccountScope],
                [DisplayLabel],
                [AddressOrHandle],
                [SyncCursorJSON],
                [SyncPolicyJSON],
                [HealthStatus],
                [LastSyncError],
                [LastSyncedAt],
                [IsActive],
                [AgentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ChannelTypeID,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                ISNULL(@AccountScope, 'Personal'),
                @DisplayLabel,
                CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, NULL) END,
                CASE WHEN @SyncCursorJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursorJSON, NULL) END,
                CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                CASE WHEN @LastSyncError_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncError, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                ISNULL(@IsActive, 1),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxAccount]
            (
                [ChannelTypeID],
                [OwnerUserID],
                [UserConnectedAccountID],
                [CredentialID],
                [AccountScope],
                [DisplayLabel],
                [AddressOrHandle],
                [SyncCursorJSON],
                [SyncPolicyJSON],
                [HealthStatus],
                [LastSyncError],
                [LastSyncedAt],
                [IsActive],
                [AgentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ChannelTypeID,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                ISNULL(@AccountScope, 'Personal'),
                @DisplayLabel,
                CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, NULL) END,
                CASE WHEN @SyncCursorJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursorJSON, NULL) END,
                CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                CASE WHEN @LastSyncError_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncError, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                ISNULL(@IsActive, 1),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE [ID] = @__mj_InsertedID
END
GO

/* spCreate Permissions for MJ: Inbox Accounts */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] TO [cdp_UI];
GO

/* spUpdate SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: spUpdateInboxAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAccount]
    @ID uniqueidentifier,
    @ChannelTypeID uniqueidentifier = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @AccountScope nvarchar(30) = NULL,
    @DisplayLabel nvarchar(200) = NULL,
    @AddressOrHandle_Clear bit = 0,
    @AddressOrHandle nvarchar(320) = NULL,
    @SyncCursorJSON_Clear bit = 0,
    @SyncCursorJSON nvarchar(MAX) = NULL,
    @SyncPolicyJSON_Clear bit = 0,
    @SyncPolicyJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(30) = NULL,
    @LastSyncError_Clear bit = 0,
    @LastSyncError nvarchar(MAX) = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @IsActive bit = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxAccount]
    SET
        [ChannelTypeID] = ISNULL(@ChannelTypeID, [ChannelTypeID]),
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [CredentialID] = CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, [CredentialID]) END,
        [AccountScope] = ISNULL(@AccountScope, [AccountScope]),
        [DisplayLabel] = ISNULL(@DisplayLabel, [DisplayLabel]),
        [AddressOrHandle] = CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, [AddressOrHandle]) END,
        [SyncCursorJSON] = CASE WHEN @SyncCursorJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursorJSON, [SyncCursorJSON]) END,
        [SyncPolicyJSON] = CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, [SyncPolicyJSON]) END,
        [HealthStatus] = ISNULL(@HealthStatus, [HealthStatus]),
        [LastSyncError] = CASE WHEN @LastSyncError_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncError, [LastSyncError]) END,
        [LastSyncedAt] = CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, [LastSyncedAt]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [AgentID] = CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, [AgentID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxAccounts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxAccount table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxAccount]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxAccount];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxAccount
ON [${flyway:defaultSchema}].[InboxAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxAccount]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxAccount] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Inbox Accounts */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] TO [cdp_UI];
GO

/* spDelete SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: spDeleteInboxAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxAccount]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxAccount]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Inbox Accounts */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] TO [cdp_UI];
GO

/* SQL text to update entity field related entity name field map for entity field ID E3DECF21-01F1-403E-8756-97D2E5A38B33 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='E3DECF21-01F1-403E-8756-97D2E5A38B33', @RelatedEntityNameFieldMap='AgentHandledByRun';

/* Index for Foreign Keys for InboxChannelType */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserConnectedAccountTypeID in table InboxChannelType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxChannelType_UserConnectedAccountTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxChannelType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxChannelType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserConnectedAccountTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxChannelType_UserConnectedAccountTypeID ON [${flyway:defaultSchema}].[InboxChannelType] ([UserConnectedAccountTypeID]);

/* Base View SQL for MJ: Inbox Channel Types */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: vwInboxChannelTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Channel Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxChannelType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxChannelTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxChannelTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxChannelTypes]
AS
SELECT
    i.*,
    MJUserConnectedAccountType_UserConnectedAccountTypeID.[Name] AS [UserConnectedAccountType]
FROM
    [${flyway:defaultSchema}].[InboxChannelType] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserConnectedAccountType] AS MJUserConnectedAccountType_UserConnectedAccountTypeID
  ON
    [i].[UserConnectedAccountTypeID] = MJUserConnectedAccountType_UserConnectedAccountTypeID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxChannelTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Inbox Channel Types */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: Permissions for vwInboxChannelTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxChannelTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Inbox Channel Types */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: spCreateInboxChannelType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxChannelType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxChannelType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxChannelType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxChannelType]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @DisplayName nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255),
    @Category nvarchar(30) = NULL,
    @AuthMode nvarchar(30) = NULL,
    @UserConnectedAccountTypeID_Clear bit = 0,
    @UserConnectedAccountTypeID uniqueidentifier = NULL,
    @CapabilitiesJSON nvarchar(MAX),
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @BrandToken_Clear bit = 0,
    @BrandToken nvarchar(100) = NULL,
    @DefaultRetentionDays int = NULL,
    @MaxCacheDays int = NULL,
    @ProviderDocsURL_Clear bit = 0,
    @ProviderDocsURL nvarchar(500) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxChannelType]
            (
                [ID],
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [Category],
                [AuthMode],
                [UserConnectedAccountTypeID],
                [CapabilitiesJSON],
                [Icon],
                [BrandToken],
                [DefaultRetentionDays],
                [MaxCacheDays],
                [ProviderDocsURL],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                ISNULL(@Category, 'First Party'),
                ISNULL(@AuthMode, 'OAuth Delegated'),
                CASE WHEN @UserConnectedAccountTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountTypeID, NULL) END,
                @CapabilitiesJSON,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @BrandToken_Clear = 1 THEN NULL ELSE ISNULL(@BrandToken, NULL) END,
                ISNULL(@DefaultRetentionDays, 90),
                ISNULL(@MaxCacheDays, 180),
                CASE WHEN @ProviderDocsURL_Clear = 1 THEN NULL ELSE ISNULL(@ProviderDocsURL, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxChannelType]
            (
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [Category],
                [AuthMode],
                [UserConnectedAccountTypeID],
                [CapabilitiesJSON],
                [Icon],
                [BrandToken],
                [DefaultRetentionDays],
                [MaxCacheDays],
                [ProviderDocsURL],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                ISNULL(@Category, 'First Party'),
                ISNULL(@AuthMode, 'OAuth Delegated'),
                CASE WHEN @UserConnectedAccountTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountTypeID, NULL) END,
                @CapabilitiesJSON,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @BrandToken_Clear = 1 THEN NULL ELSE ISNULL(@BrandToken, NULL) END,
                ISNULL(@DefaultRetentionDays, 90),
                ISNULL(@MaxCacheDays, 180),
                CASE WHEN @ProviderDocsURL_Clear = 1 THEN NULL ELSE ISNULL(@ProviderDocsURL, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxChannelTypes] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxChannelType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Inbox Channel Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxChannelType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Inbox Channel Types */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: spUpdateInboxChannelType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxChannelType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxChannelType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxChannelType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxChannelType]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @DisplayName nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255) = NULL,
    @Category nvarchar(30) = NULL,
    @AuthMode nvarchar(30) = NULL,
    @UserConnectedAccountTypeID_Clear bit = 0,
    @UserConnectedAccountTypeID uniqueidentifier = NULL,
    @CapabilitiesJSON nvarchar(MAX) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @BrandToken_Clear bit = 0,
    @BrandToken nvarchar(100) = NULL,
    @DefaultRetentionDays int = NULL,
    @MaxCacheDays int = NULL,
    @ProviderDocsURL_Clear bit = 0,
    @ProviderDocsURL nvarchar(500) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxChannelType]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [DisplayName] = ISNULL(@DisplayName, [DisplayName]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [DriverClass] = ISNULL(@DriverClass, [DriverClass]),
        [Category] = ISNULL(@Category, [Category]),
        [AuthMode] = ISNULL(@AuthMode, [AuthMode]),
        [UserConnectedAccountTypeID] = CASE WHEN @UserConnectedAccountTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountTypeID, [UserConnectedAccountTypeID]) END,
        [CapabilitiesJSON] = ISNULL(@CapabilitiesJSON, [CapabilitiesJSON]),
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [BrandToken] = CASE WHEN @BrandToken_Clear = 1 THEN NULL ELSE ISNULL(@BrandToken, [BrandToken]) END,
        [DefaultRetentionDays] = ISNULL(@DefaultRetentionDays, [DefaultRetentionDays]),
        [MaxCacheDays] = ISNULL(@MaxCacheDays, [MaxCacheDays]),
        [ProviderDocsURL] = CASE WHEN @ProviderDocsURL_Clear = 1 THEN NULL ELSE ISNULL(@ProviderDocsURL, [ProviderDocsURL]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxChannelTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxChannelTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxChannelType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxChannelType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxChannelType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxChannelType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxChannelType
ON [${flyway:defaultSchema}].[InboxChannelType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxChannelType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxChannelType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Inbox Channel Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxChannelType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Inbox Channel Types */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Channel Types
-- Item: spDeleteInboxChannelType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxChannelType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxChannelType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxChannelType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxChannelType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxChannelType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxChannelType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Inbox Channel Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxChannelType] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Inbox Governance Policies */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: spCreateInboxGovernancePolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxGovernancePolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxGovernancePolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @ScopeLevel nvarchar(20) = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @DepartmentKey_Clear bit = 0,
    @DepartmentKey nvarchar(150) = NULL,
    @Priority int = NULL,
    @AllowExternalAutoSend bit = NULL,
    @AllowInternalAutoSend bit = NULL,
    @AllowAgentDrafting bit = NULL,
    @RequireApprovalForExternal bit = NULL,
    @MaxAutoSendsPerHour int = NULL,
    @UndoWindowSeconds int = NULL,
    @ReadDwellMs int = NULL,
    @BusyChatCollapseThreshold int = NULL,
    @BodyRetentionDays_Clear bit = 0,
    @BodyRetentionDays int = NULL,
    @AllowedChannelTypeIDsJSON_Clear bit = 0,
    @AllowedChannelTypeIDsJSON nvarchar(MAX) = NULL,
    @EnableAITriage bit = NULL,
    @DefaultTriagePromptID_Clear bit = 0,
    @DefaultTriagePromptID uniqueidentifier = NULL,
    @DefaultDraftPromptID_Clear bit = 0,
    @DefaultDraftPromptID uniqueidentifier = NULL,
    @DefaultEntityLinkPromptID_Clear bit = 0,
    @DefaultEntityLinkPromptID uniqueidentifier = NULL,
    @ConfigJSON_Clear bit = 0,
    @ConfigJSON nvarchar(MAX) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxGovernancePolicy]
            (
                [ID],
                [Name],
                [Description],
                [ScopeLevel],
                [RoleID],
                [UserID],
                [DepartmentKey],
                [Priority],
                [AllowExternalAutoSend],
                [AllowInternalAutoSend],
                [AllowAgentDrafting],
                [RequireApprovalForExternal],
                [MaxAutoSendsPerHour],
                [UndoWindowSeconds],
                [ReadDwellMs],
                [BusyChatCollapseThreshold],
                [BodyRetentionDays],
                [AllowedChannelTypeIDsJSON],
                [EnableAITriage],
                [DefaultTriagePromptID],
                [DefaultDraftPromptID],
                [DefaultEntityLinkPromptID],
                [ConfigJSON],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@ScopeLevel, 'Organization'),
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @DepartmentKey_Clear = 1 THEN NULL ELSE ISNULL(@DepartmentKey, NULL) END,
                ISNULL(@Priority, 100),
                ISNULL(@AllowExternalAutoSend, 0),
                ISNULL(@AllowInternalAutoSend, 0),
                ISNULL(@AllowAgentDrafting, 1),
                ISNULL(@RequireApprovalForExternal, 1),
                ISNULL(@MaxAutoSendsPerHour, 0),
                ISNULL(@UndoWindowSeconds, 10),
                ISNULL(@ReadDwellMs, 1500),
                ISNULL(@BusyChatCollapseThreshold, 5),
                CASE WHEN @BodyRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@BodyRetentionDays, 90) END,
                CASE WHEN @AllowedChannelTypeIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedChannelTypeIDsJSON, NULL) END,
                ISNULL(@EnableAITriage, 0),
                CASE WHEN @DefaultTriagePromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultTriagePromptID, NULL) END,
                CASE WHEN @DefaultDraftPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultDraftPromptID, NULL) END,
                CASE WHEN @DefaultEntityLinkPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultEntityLinkPromptID, NULL) END,
                CASE WHEN @ConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigJSON, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxGovernancePolicy]
            (
                [Name],
                [Description],
                [ScopeLevel],
                [RoleID],
                [UserID],
                [DepartmentKey],
                [Priority],
                [AllowExternalAutoSend],
                [AllowInternalAutoSend],
                [AllowAgentDrafting],
                [RequireApprovalForExternal],
                [MaxAutoSendsPerHour],
                [UndoWindowSeconds],
                [ReadDwellMs],
                [BusyChatCollapseThreshold],
                [BodyRetentionDays],
                [AllowedChannelTypeIDsJSON],
                [EnableAITriage],
                [DefaultTriagePromptID],
                [DefaultDraftPromptID],
                [DefaultEntityLinkPromptID],
                [ConfigJSON],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@ScopeLevel, 'Organization'),
                CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @DepartmentKey_Clear = 1 THEN NULL ELSE ISNULL(@DepartmentKey, NULL) END,
                ISNULL(@Priority, 100),
                ISNULL(@AllowExternalAutoSend, 0),
                ISNULL(@AllowInternalAutoSend, 0),
                ISNULL(@AllowAgentDrafting, 1),
                ISNULL(@RequireApprovalForExternal, 1),
                ISNULL(@MaxAutoSendsPerHour, 0),
                ISNULL(@UndoWindowSeconds, 10),
                ISNULL(@ReadDwellMs, 1500),
                ISNULL(@BusyChatCollapseThreshold, 5),
                CASE WHEN @BodyRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@BodyRetentionDays, 90) END,
                CASE WHEN @AllowedChannelTypeIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedChannelTypeIDsJSON, NULL) END,
                ISNULL(@EnableAITriage, 0),
                CASE WHEN @DefaultTriagePromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultTriagePromptID, NULL) END,
                CASE WHEN @DefaultDraftPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultDraftPromptID, NULL) END,
                CASE WHEN @DefaultEntityLinkPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultEntityLinkPromptID, NULL) END,
                CASE WHEN @ConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigJSON, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxGovernancePolicies] WHERE [ID] = @__mj_InsertedID
END
GO

/* spCreate Permissions for MJ: Inbox Governance Policies */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] TO [cdp_UI];
GO

/* spUpdate SQL for MJ: Inbox Governance Policies */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: spUpdateInboxGovernancePolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxGovernancePolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy]
    @ID uniqueidentifier,
    @Name nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @ScopeLevel nvarchar(20) = NULL,
    @RoleID_Clear bit = 0,
    @RoleID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @DepartmentKey_Clear bit = 0,
    @DepartmentKey nvarchar(150) = NULL,
    @Priority int = NULL,
    @AllowExternalAutoSend bit = NULL,
    @AllowInternalAutoSend bit = NULL,
    @AllowAgentDrafting bit = NULL,
    @RequireApprovalForExternal bit = NULL,
    @MaxAutoSendsPerHour int = NULL,
    @UndoWindowSeconds int = NULL,
    @ReadDwellMs int = NULL,
    @BusyChatCollapseThreshold int = NULL,
    @BodyRetentionDays_Clear bit = 0,
    @BodyRetentionDays int = NULL,
    @AllowedChannelTypeIDsJSON_Clear bit = 0,
    @AllowedChannelTypeIDsJSON nvarchar(MAX) = NULL,
    @EnableAITriage bit = NULL,
    @DefaultTriagePromptID_Clear bit = 0,
    @DefaultTriagePromptID uniqueidentifier = NULL,
    @DefaultDraftPromptID_Clear bit = 0,
    @DefaultDraftPromptID uniqueidentifier = NULL,
    @DefaultEntityLinkPromptID_Clear bit = 0,
    @DefaultEntityLinkPromptID uniqueidentifier = NULL,
    @ConfigJSON_Clear bit = 0,
    @ConfigJSON nvarchar(MAX) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxGovernancePolicy]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [ScopeLevel] = ISNULL(@ScopeLevel, [ScopeLevel]),
        [RoleID] = CASE WHEN @RoleID_Clear = 1 THEN NULL ELSE ISNULL(@RoleID, [RoleID]) END,
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [DepartmentKey] = CASE WHEN @DepartmentKey_Clear = 1 THEN NULL ELSE ISNULL(@DepartmentKey, [DepartmentKey]) END,
        [Priority] = ISNULL(@Priority, [Priority]),
        [AllowExternalAutoSend] = ISNULL(@AllowExternalAutoSend, [AllowExternalAutoSend]),
        [AllowInternalAutoSend] = ISNULL(@AllowInternalAutoSend, [AllowInternalAutoSend]),
        [AllowAgentDrafting] = ISNULL(@AllowAgentDrafting, [AllowAgentDrafting]),
        [RequireApprovalForExternal] = ISNULL(@RequireApprovalForExternal, [RequireApprovalForExternal]),
        [MaxAutoSendsPerHour] = ISNULL(@MaxAutoSendsPerHour, [MaxAutoSendsPerHour]),
        [UndoWindowSeconds] = ISNULL(@UndoWindowSeconds, [UndoWindowSeconds]),
        [ReadDwellMs] = ISNULL(@ReadDwellMs, [ReadDwellMs]),
        [BusyChatCollapseThreshold] = ISNULL(@BusyChatCollapseThreshold, [BusyChatCollapseThreshold]),
        [BodyRetentionDays] = CASE WHEN @BodyRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@BodyRetentionDays, [BodyRetentionDays]) END,
        [AllowedChannelTypeIDsJSON] = CASE WHEN @AllowedChannelTypeIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedChannelTypeIDsJSON, [AllowedChannelTypeIDsJSON]) END,
        [EnableAITriage] = ISNULL(@EnableAITriage, [EnableAITriage]),
        [DefaultTriagePromptID] = CASE WHEN @DefaultTriagePromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultTriagePromptID, [DefaultTriagePromptID]) END,
        [DefaultDraftPromptID] = CASE WHEN @DefaultDraftPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultDraftPromptID, [DefaultDraftPromptID]) END,
        [DefaultEntityLinkPromptID] = CASE WHEN @DefaultEntityLinkPromptID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultEntityLinkPromptID, [DefaultEntityLinkPromptID]) END,
        [ConfigJSON] = CASE WHEN @ConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigJSON, [ConfigJSON]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxGovernancePolicies] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxGovernancePolicies]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxGovernancePolicy table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxGovernancePolicy]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxGovernancePolicy];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxGovernancePolicy
ON [${flyway:defaultSchema}].[InboxGovernancePolicy]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxGovernancePolicy]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxGovernancePolicy] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Inbox Governance Policies */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] TO [cdp_UI];
GO

/* Index for Foreign Keys for InboxMessage */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ThreadID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_ThreadID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ThreadID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_ThreadID ON [${flyway:defaultSchema}].[InboxMessage] ([ThreadID]);

-- Index for foreign key AccountID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_AccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_AccountID ON [${flyway:defaultSchema}].[InboxMessage] ([AccountID]);

-- Index for foreign key OwnerUserID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OwnerUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_OwnerUserID ON [${flyway:defaultSchema}].[InboxMessage] ([OwnerUserID]);

-- Index for foreign key InitiatedByAgentRunID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_InitiatedByAgentRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'InitiatedByAgentRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_InitiatedByAgentRunID ON [${flyway:defaultSchema}].[InboxMessage] ([InitiatedByAgentRunID]);

-- Index for foreign key ActionExecutionLogID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_ActionExecutionLogID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionExecutionLogID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_ActionExecutionLogID ON [${flyway:defaultSchema}].[InboxMessage] ([ActionExecutionLogID]);

-- Index for foreign key ApprovalRequestID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_ApprovalRequestID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ApprovalRequestID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_ApprovalRequestID ON [${flyway:defaultSchema}].[InboxMessage] ([ApprovalRequestID]);

-- Index for foreign key SendAuthorizedByUserID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_SendAuthorizedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SendAuthorizedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_SendAuthorizedByUserID ON [${flyway:defaultSchema}].[InboxMessage] ([SendAuthorizedByUserID]);

-- Index for foreign key AgentHandledByRunID in table InboxMessage
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxMessage_AgentHandledByRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxMessage]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentHandledByRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxMessage_AgentHandledByRunID ON [${flyway:defaultSchema}].[InboxMessage] ([AgentHandledByRunID]);

/* Base View SQL for MJ: Inbox Messages */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: vwInboxMessages
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Messages
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxMessage
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxMessages]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxMessages];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxMessages]
AS
SELECT
    i.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJAIAgentRun_InitiatedByAgentRunID.[RunName] AS [InitiatedByAgentRun],
    MJActionExecutionLog_ActionExecutionLogID.[Action] AS [ActionExecutionLog],
    MJUser_SendAuthorizedByUserID.[Name] AS [SendAuthorizedByUser],
    MJAIAgentRun_AgentHandledByRunID.[RunName] AS [AgentHandledByRun]
FROM
    [${flyway:defaultSchema}].[InboxMessage] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_InitiatedByAgentRunID
  ON
    [i].[InitiatedByAgentRunID] = MJAIAgentRun_InitiatedByAgentRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwActionExecutionLogs] AS MJActionExecutionLog_ActionExecutionLogID
  ON
    [i].[ActionExecutionLogID] = MJActionExecutionLog_ActionExecutionLogID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_SendAuthorizedByUserID
  ON
    [i].[SendAuthorizedByUserID] = MJUser_SendAuthorizedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_AgentHandledByRunID
  ON
    [i].[AgentHandledByRunID] = MJAIAgentRun_AgentHandledByRunID.[ID]
GO

/* Base View Permissions SQL for MJ: Inbox Messages */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: Permissions for vwInboxMessages
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxMessages] TO [cdp_UI];

/* spCreate SQL for MJ: Inbox Messages */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: spCreateInboxMessage
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxMessage
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxMessage]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxMessage];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxMessage]
    @ID uniqueidentifier = NULL,
    @ThreadID uniqueidentifier,
    @AccountID uniqueidentifier,
    @OwnerUserID uniqueidentifier,
    @ProviderMessageID nvarchar(450),
    @Direction nvarchar(20) = NULL,
    @MessageKind nvarchar(20) = NULL,
    @AuthoredBy nvarchar(30) = NULL,
    @SourceChannelKind nvarchar(30) = NULL,
    @SenderName_Clear bit = 0,
    @SenderName nvarchar(255) = NULL,
    @SenderAddress_Clear bit = 0,
    @SenderAddress nvarchar(320) = NULL,
    @RecipientsJSON_Clear bit = 0,
    @RecipientsJSON nvarchar(MAX) = NULL,
    @Subject_Clear bit = 0,
    @Subject nvarchar(500) = NULL,
    @BodyPlainText_Clear bit = 0,
    @BodyPlainText nvarchar(MAX) = NULL,
    @BodyHTML_Clear bit = 0,
    @BodyHTML nvarchar(MAX) = NULL,
    @CanonicalDigest_Clear bit = 0,
    @CanonicalDigest nvarchar(128) = NULL,
    @AttachmentsJSON_Clear bit = 0,
    @AttachmentsJSON nvarchar(MAX) = NULL,
    @SentAt_Clear bit = 0,
    @SentAt datetimeoffset = NULL,
    @ReceivedAt_Clear bit = 0,
    @ReceivedAt datetimeoffset = NULL,
    @IsRead bit = NULL,
    @IsDraft bit = NULL,
    @OutboxState nvarchar(20) = NULL,
    @OutboxSendsAt_Clear bit = 0,
    @OutboxSendsAt datetimeoffset = NULL,
    @AudienceHash_Clear bit = 0,
    @AudienceHash nvarchar(128) = NULL,
    @ExternalAcknowledged bit = NULL,
    @InitiatedByAgentRunID_Clear bit = 0,
    @InitiatedByAgentRunID uniqueidentifier = NULL,
    @ActionExecutionLogID_Clear bit = 0,
    @ActionExecutionLogID uniqueidentifier = NULL,
    @ApprovalRequestID_Clear bit = 0,
    @ApprovalRequestID uniqueidentifier = NULL,
    @GovernanceDecisionJSON_Clear bit = 0,
    @GovernanceDecisionJSON nvarchar(MAX) = NULL,
    @MetadataJSON_Clear bit = 0,
    @MetadataJSON nvarchar(MAX) = NULL,
    @OutboxClaimedAt_Clear bit = 0,
    @OutboxClaimedAt datetimeoffset = NULL,
    @OutboxError_Clear bit = 0,
    @OutboxError nvarchar(MAX) = NULL,
    @SendAuthorizedByUserID_Clear bit = 0,
    @SendAuthorizedByUserID uniqueidentifier = NULL,
    @TrustState nvarchar(30) = NULL,
    @SanitizerStatus nvarchar(30) = NULL,
    @SanitizerSummaryJSON_Clear bit = 0,
    @SanitizerSummaryJSON nvarchar(MAX) = NULL,
    @AgentHandledAt_Clear bit = 0,
    @AgentHandledAt datetimeoffset = NULL,
    @AgentHandledByRunID_Clear bit = 0,
    @AgentHandledByRunID uniqueidentifier = NULL,
    @RuleEvaluationJSON_Clear bit = 0,
    @RuleEvaluationJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxMessage]
            (
                [ID],
                [ThreadID],
                [AccountID],
                [OwnerUserID],
                [ProviderMessageID],
                [Direction],
                [MessageKind],
                [AuthoredBy],
                [SourceChannelKind],
                [SenderName],
                [SenderAddress],
                [RecipientsJSON],
                [Subject],
                [BodyPlainText],
                [BodyHTML],
                [CanonicalDigest],
                [AttachmentsJSON],
                [SentAt],
                [ReceivedAt],
                [IsRead],
                [IsDraft],
                [OutboxState],
                [OutboxSendsAt],
                [AudienceHash],
                [ExternalAcknowledged],
                [InitiatedByAgentRunID],
                [ActionExecutionLogID],
                [ApprovalRequestID],
                [GovernanceDecisionJSON],
                [MetadataJSON],
                [OutboxClaimedAt],
                [OutboxError],
                [SendAuthorizedByUserID],
                [TrustState],
                [SanitizerStatus],
                [SanitizerSummaryJSON],
                [AgentHandledAt],
                [AgentHandledByRunID],
                [RuleEvaluationJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ThreadID,
                @AccountID,
                @OwnerUserID,
                @ProviderMessageID,
                ISNULL(@Direction, 'Inbound'),
                ISNULL(@MessageKind, 'Original'),
                ISNULL(@AuthoredBy, 'External Sender'),
                ISNULL(@SourceChannelKind, 'Email'),
                CASE WHEN @SenderName_Clear = 1 THEN NULL ELSE ISNULL(@SenderName, NULL) END,
                CASE WHEN @SenderAddress_Clear = 1 THEN NULL ELSE ISNULL(@SenderAddress, NULL) END,
                CASE WHEN @RecipientsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RecipientsJSON, NULL) END,
                CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, NULL) END,
                CASE WHEN @BodyPlainText_Clear = 1 THEN NULL ELSE ISNULL(@BodyPlainText, NULL) END,
                CASE WHEN @BodyHTML_Clear = 1 THEN NULL ELSE ISNULL(@BodyHTML, NULL) END,
                CASE WHEN @CanonicalDigest_Clear = 1 THEN NULL ELSE ISNULL(@CanonicalDigest, NULL) END,
                CASE WHEN @AttachmentsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentsJSON, NULL) END,
                CASE WHEN @SentAt_Clear = 1 THEN NULL ELSE ISNULL(@SentAt, NULL) END,
                CASE WHEN @ReceivedAt_Clear = 1 THEN NULL ELSE ISNULL(@ReceivedAt, NULL) END,
                ISNULL(@IsRead, 0),
                ISNULL(@IsDraft, 0),
                ISNULL(@OutboxState, 'None'),
                CASE WHEN @OutboxSendsAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxSendsAt, NULL) END,
                CASE WHEN @AudienceHash_Clear = 1 THEN NULL ELSE ISNULL(@AudienceHash, NULL) END,
                ISNULL(@ExternalAcknowledged, 0),
                CASE WHEN @InitiatedByAgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@InitiatedByAgentRunID, NULL) END,
                CASE WHEN @ActionExecutionLogID_Clear = 1 THEN NULL ELSE ISNULL(@ActionExecutionLogID, NULL) END,
                CASE WHEN @ApprovalRequestID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalRequestID, NULL) END,
                CASE WHEN @GovernanceDecisionJSON_Clear = 1 THEN NULL ELSE ISNULL(@GovernanceDecisionJSON, NULL) END,
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END,
                CASE WHEN @OutboxClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxClaimedAt, NULL) END,
                CASE WHEN @OutboxError_Clear = 1 THEN NULL ELSE ISNULL(@OutboxError, NULL) END,
                CASE WHEN @SendAuthorizedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@SendAuthorizedByUserID, NULL) END,
                ISNULL(@TrustState, 'Trusted'),
                ISNULL(@SanitizerStatus, 'Clean'),
                CASE WHEN @SanitizerSummaryJSON_Clear = 1 THEN NULL ELSE ISNULL(@SanitizerSummaryJSON, NULL) END,
                CASE WHEN @AgentHandledAt_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledAt, NULL) END,
                CASE WHEN @AgentHandledByRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledByRunID, NULL) END,
                CASE WHEN @RuleEvaluationJSON_Clear = 1 THEN NULL ELSE ISNULL(@RuleEvaluationJSON, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxMessage]
            (
                [ThreadID],
                [AccountID],
                [OwnerUserID],
                [ProviderMessageID],
                [Direction],
                [MessageKind],
                [AuthoredBy],
                [SourceChannelKind],
                [SenderName],
                [SenderAddress],
                [RecipientsJSON],
                [Subject],
                [BodyPlainText],
                [BodyHTML],
                [CanonicalDigest],
                [AttachmentsJSON],
                [SentAt],
                [ReceivedAt],
                [IsRead],
                [IsDraft],
                [OutboxState],
                [OutboxSendsAt],
                [AudienceHash],
                [ExternalAcknowledged],
                [InitiatedByAgentRunID],
                [ActionExecutionLogID],
                [ApprovalRequestID],
                [GovernanceDecisionJSON],
                [MetadataJSON],
                [OutboxClaimedAt],
                [OutboxError],
                [SendAuthorizedByUserID],
                [TrustState],
                [SanitizerStatus],
                [SanitizerSummaryJSON],
                [AgentHandledAt],
                [AgentHandledByRunID],
                [RuleEvaluationJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ThreadID,
                @AccountID,
                @OwnerUserID,
                @ProviderMessageID,
                ISNULL(@Direction, 'Inbound'),
                ISNULL(@MessageKind, 'Original'),
                ISNULL(@AuthoredBy, 'External Sender'),
                ISNULL(@SourceChannelKind, 'Email'),
                CASE WHEN @SenderName_Clear = 1 THEN NULL ELSE ISNULL(@SenderName, NULL) END,
                CASE WHEN @SenderAddress_Clear = 1 THEN NULL ELSE ISNULL(@SenderAddress, NULL) END,
                CASE WHEN @RecipientsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RecipientsJSON, NULL) END,
                CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, NULL) END,
                CASE WHEN @BodyPlainText_Clear = 1 THEN NULL ELSE ISNULL(@BodyPlainText, NULL) END,
                CASE WHEN @BodyHTML_Clear = 1 THEN NULL ELSE ISNULL(@BodyHTML, NULL) END,
                CASE WHEN @CanonicalDigest_Clear = 1 THEN NULL ELSE ISNULL(@CanonicalDigest, NULL) END,
                CASE WHEN @AttachmentsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentsJSON, NULL) END,
                CASE WHEN @SentAt_Clear = 1 THEN NULL ELSE ISNULL(@SentAt, NULL) END,
                CASE WHEN @ReceivedAt_Clear = 1 THEN NULL ELSE ISNULL(@ReceivedAt, NULL) END,
                ISNULL(@IsRead, 0),
                ISNULL(@IsDraft, 0),
                ISNULL(@OutboxState, 'None'),
                CASE WHEN @OutboxSendsAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxSendsAt, NULL) END,
                CASE WHEN @AudienceHash_Clear = 1 THEN NULL ELSE ISNULL(@AudienceHash, NULL) END,
                ISNULL(@ExternalAcknowledged, 0),
                CASE WHEN @InitiatedByAgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@InitiatedByAgentRunID, NULL) END,
                CASE WHEN @ActionExecutionLogID_Clear = 1 THEN NULL ELSE ISNULL(@ActionExecutionLogID, NULL) END,
                CASE WHEN @ApprovalRequestID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalRequestID, NULL) END,
                CASE WHEN @GovernanceDecisionJSON_Clear = 1 THEN NULL ELSE ISNULL(@GovernanceDecisionJSON, NULL) END,
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END,
                CASE WHEN @OutboxClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxClaimedAt, NULL) END,
                CASE WHEN @OutboxError_Clear = 1 THEN NULL ELSE ISNULL(@OutboxError, NULL) END,
                CASE WHEN @SendAuthorizedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@SendAuthorizedByUserID, NULL) END,
                ISNULL(@TrustState, 'Trusted'),
                ISNULL(@SanitizerStatus, 'Clean'),
                CASE WHEN @SanitizerSummaryJSON_Clear = 1 THEN NULL ELSE ISNULL(@SanitizerSummaryJSON, NULL) END,
                CASE WHEN @AgentHandledAt_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledAt, NULL) END,
                CASE WHEN @AgentHandledByRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledByRunID, NULL) END,
                CASE WHEN @RuleEvaluationJSON_Clear = 1 THEN NULL ELSE ISNULL(@RuleEvaluationJSON, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxMessages] WHERE [ID] = @__mj_InsertedID
END
GO

/* spCreate Permissions for MJ: Inbox Messages */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxMessage] TO [cdp_UI];
GO

/* spUpdate SQL for MJ: Inbox Messages */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: spUpdateInboxMessage
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxMessage
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxMessage]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxMessage];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxMessage]
    @ID uniqueidentifier,
    @ThreadID uniqueidentifier = NULL,
    @AccountID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @ProviderMessageID nvarchar(450) = NULL,
    @Direction nvarchar(20) = NULL,
    @MessageKind nvarchar(20) = NULL,
    @AuthoredBy nvarchar(30) = NULL,
    @SourceChannelKind nvarchar(30) = NULL,
    @SenderName_Clear bit = 0,
    @SenderName nvarchar(255) = NULL,
    @SenderAddress_Clear bit = 0,
    @SenderAddress nvarchar(320) = NULL,
    @RecipientsJSON_Clear bit = 0,
    @RecipientsJSON nvarchar(MAX) = NULL,
    @Subject_Clear bit = 0,
    @Subject nvarchar(500) = NULL,
    @BodyPlainText_Clear bit = 0,
    @BodyPlainText nvarchar(MAX) = NULL,
    @BodyHTML_Clear bit = 0,
    @BodyHTML nvarchar(MAX) = NULL,
    @CanonicalDigest_Clear bit = 0,
    @CanonicalDigest nvarchar(128) = NULL,
    @AttachmentsJSON_Clear bit = 0,
    @AttachmentsJSON nvarchar(MAX) = NULL,
    @SentAt_Clear bit = 0,
    @SentAt datetimeoffset = NULL,
    @ReceivedAt_Clear bit = 0,
    @ReceivedAt datetimeoffset = NULL,
    @IsRead bit = NULL,
    @IsDraft bit = NULL,
    @OutboxState nvarchar(20) = NULL,
    @OutboxSendsAt_Clear bit = 0,
    @OutboxSendsAt datetimeoffset = NULL,
    @AudienceHash_Clear bit = 0,
    @AudienceHash nvarchar(128) = NULL,
    @ExternalAcknowledged bit = NULL,
    @InitiatedByAgentRunID_Clear bit = 0,
    @InitiatedByAgentRunID uniqueidentifier = NULL,
    @ActionExecutionLogID_Clear bit = 0,
    @ActionExecutionLogID uniqueidentifier = NULL,
    @ApprovalRequestID_Clear bit = 0,
    @ApprovalRequestID uniqueidentifier = NULL,
    @GovernanceDecisionJSON_Clear bit = 0,
    @GovernanceDecisionJSON nvarchar(MAX) = NULL,
    @MetadataJSON_Clear bit = 0,
    @MetadataJSON nvarchar(MAX) = NULL,
    @OutboxClaimedAt_Clear bit = 0,
    @OutboxClaimedAt datetimeoffset = NULL,
    @OutboxError_Clear bit = 0,
    @OutboxError nvarchar(MAX) = NULL,
    @SendAuthorizedByUserID_Clear bit = 0,
    @SendAuthorizedByUserID uniqueidentifier = NULL,
    @TrustState nvarchar(30) = NULL,
    @SanitizerStatus nvarchar(30) = NULL,
    @SanitizerSummaryJSON_Clear bit = 0,
    @SanitizerSummaryJSON nvarchar(MAX) = NULL,
    @AgentHandledAt_Clear bit = 0,
    @AgentHandledAt datetimeoffset = NULL,
    @AgentHandledByRunID_Clear bit = 0,
    @AgentHandledByRunID uniqueidentifier = NULL,
    @RuleEvaluationJSON_Clear bit = 0,
    @RuleEvaluationJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxMessage]
    SET
        [ThreadID] = ISNULL(@ThreadID, [ThreadID]),
        [AccountID] = ISNULL(@AccountID, [AccountID]),
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [ProviderMessageID] = ISNULL(@ProviderMessageID, [ProviderMessageID]),
        [Direction] = ISNULL(@Direction, [Direction]),
        [MessageKind] = ISNULL(@MessageKind, [MessageKind]),
        [AuthoredBy] = ISNULL(@AuthoredBy, [AuthoredBy]),
        [SourceChannelKind] = ISNULL(@SourceChannelKind, [SourceChannelKind]),
        [SenderName] = CASE WHEN @SenderName_Clear = 1 THEN NULL ELSE ISNULL(@SenderName, [SenderName]) END,
        [SenderAddress] = CASE WHEN @SenderAddress_Clear = 1 THEN NULL ELSE ISNULL(@SenderAddress, [SenderAddress]) END,
        [RecipientsJSON] = CASE WHEN @RecipientsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RecipientsJSON, [RecipientsJSON]) END,
        [Subject] = CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, [Subject]) END,
        [BodyPlainText] = CASE WHEN @BodyPlainText_Clear = 1 THEN NULL ELSE ISNULL(@BodyPlainText, [BodyPlainText]) END,
        [BodyHTML] = CASE WHEN @BodyHTML_Clear = 1 THEN NULL ELSE ISNULL(@BodyHTML, [BodyHTML]) END,
        [CanonicalDigest] = CASE WHEN @CanonicalDigest_Clear = 1 THEN NULL ELSE ISNULL(@CanonicalDigest, [CanonicalDigest]) END,
        [AttachmentsJSON] = CASE WHEN @AttachmentsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentsJSON, [AttachmentsJSON]) END,
        [SentAt] = CASE WHEN @SentAt_Clear = 1 THEN NULL ELSE ISNULL(@SentAt, [SentAt]) END,
        [ReceivedAt] = CASE WHEN @ReceivedAt_Clear = 1 THEN NULL ELSE ISNULL(@ReceivedAt, [ReceivedAt]) END,
        [IsRead] = ISNULL(@IsRead, [IsRead]),
        [IsDraft] = ISNULL(@IsDraft, [IsDraft]),
        [OutboxState] = ISNULL(@OutboxState, [OutboxState]),
        [OutboxSendsAt] = CASE WHEN @OutboxSendsAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxSendsAt, [OutboxSendsAt]) END,
        [AudienceHash] = CASE WHEN @AudienceHash_Clear = 1 THEN NULL ELSE ISNULL(@AudienceHash, [AudienceHash]) END,
        [ExternalAcknowledged] = ISNULL(@ExternalAcknowledged, [ExternalAcknowledged]),
        [InitiatedByAgentRunID] = CASE WHEN @InitiatedByAgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@InitiatedByAgentRunID, [InitiatedByAgentRunID]) END,
        [ActionExecutionLogID] = CASE WHEN @ActionExecutionLogID_Clear = 1 THEN NULL ELSE ISNULL(@ActionExecutionLogID, [ActionExecutionLogID]) END,
        [ApprovalRequestID] = CASE WHEN @ApprovalRequestID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalRequestID, [ApprovalRequestID]) END,
        [GovernanceDecisionJSON] = CASE WHEN @GovernanceDecisionJSON_Clear = 1 THEN NULL ELSE ISNULL(@GovernanceDecisionJSON, [GovernanceDecisionJSON]) END,
        [MetadataJSON] = CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, [MetadataJSON]) END,
        [OutboxClaimedAt] = CASE WHEN @OutboxClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@OutboxClaimedAt, [OutboxClaimedAt]) END,
        [OutboxError] = CASE WHEN @OutboxError_Clear = 1 THEN NULL ELSE ISNULL(@OutboxError, [OutboxError]) END,
        [SendAuthorizedByUserID] = CASE WHEN @SendAuthorizedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@SendAuthorizedByUserID, [SendAuthorizedByUserID]) END,
        [TrustState] = ISNULL(@TrustState, [TrustState]),
        [SanitizerStatus] = ISNULL(@SanitizerStatus, [SanitizerStatus]),
        [SanitizerSummaryJSON] = CASE WHEN @SanitizerSummaryJSON_Clear = 1 THEN NULL ELSE ISNULL(@SanitizerSummaryJSON, [SanitizerSummaryJSON]) END,
        [AgentHandledAt] = CASE WHEN @AgentHandledAt_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledAt, [AgentHandledAt]) END,
        [AgentHandledByRunID] = CASE WHEN @AgentHandledByRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentHandledByRunID, [AgentHandledByRunID]) END,
        [RuleEvaluationJSON] = CASE WHEN @RuleEvaluationJSON_Clear = 1 THEN NULL ELSE ISNULL(@RuleEvaluationJSON, [RuleEvaluationJSON]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxMessages] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxMessages]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxMessage table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxMessage]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxMessage];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxMessage
ON [${flyway:defaultSchema}].[InboxMessage]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxMessage]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxMessage] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Inbox Messages */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxMessage] TO [cdp_UI];
GO

/* spDelete SQL for MJ: Inbox Messages */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: spDeleteInboxMessage
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxMessage
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxMessage]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxMessage];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxMessage]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxMessage]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Inbox Messages */;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxMessage] TO [cdp_UI];
GO

/* spCreate SQL for MJ: Instance Configurations */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ParentID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_ParentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ParentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_ParentID ON [${flyway:defaultSchema}].[AIAgent] ([ParentID]);

-- Index for foreign key ContextCompressionPromptID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_ContextCompressionPromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ContextCompressionPromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_ContextCompressionPromptID ON [${flyway:defaultSchema}].[AIAgent] ([ContextCompressionPromptID]);

-- Index for foreign key TypeID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_TypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_TypeID ON [${flyway:defaultSchema}].[AIAgent] ([TypeID]);

-- Index for foreign key DefaultArtifactTypeID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_DefaultArtifactTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultArtifactTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_DefaultArtifactTypeID ON [${flyway:defaultSchema}].[AIAgent] ([DefaultArtifactTypeID]);

-- Index for foreign key OwnerUserID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OwnerUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_OwnerUserID ON [${flyway:defaultSchema}].[AIAgent] ([OwnerUserID]);

-- Index for foreign key AttachmentStorageProviderID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_AttachmentStorageProviderID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AttachmentStorageProviderID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_AttachmentStorageProviderID ON [${flyway:defaultSchema}].[AIAgent] ([AttachmentStorageProviderID]);

-- Index for foreign key CategoryID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_CategoryID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CategoryID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_CategoryID ON [${flyway:defaultSchema}].[AIAgent] ([CategoryID]);

-- Index for foreign key DefaultStorageAccountID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_DefaultStorageAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultStorageAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_DefaultStorageAccountID ON [${flyway:defaultSchema}].[AIAgent] ([DefaultStorageAccountID]);

-- Index for foreign key DefaultCoAgentID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_DefaultCoAgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultCoAgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_DefaultCoAgentID ON [${flyway:defaultSchema}].[AIAgent] ([DefaultCoAgentID]);

-- Index for foreign key RecordingStorageProviderID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_RecordingStorageProviderID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordingStorageProviderID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_RecordingStorageProviderID ON [${flyway:defaultSchema}].[AIAgent] ([RecordingStorageProviderID]);

-- Index for foreign key DefaultMediaCollectionID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_DefaultMediaCollectionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultMediaCollectionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_DefaultMediaCollectionID ON [${flyway:defaultSchema}].[AIAgent] ([DefaultMediaCollectionID]);

-- Index for foreign key ConversationSummaryPromptID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_ConversationSummaryPromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationSummaryPromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_ConversationSummaryPromptID ON [${flyway:defaultSchema}].[AIAgent] ([ConversationSummaryPromptID]);

-- Index for foreign key BaseAgentID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_BaseAgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'BaseAgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_BaseAgentID ON [${flyway:defaultSchema}].[AIAgent] ([BaseAgentID]);

-- Index for foreign key RedactionModeID in table AIAgent
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgent_RedactionModeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgent]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RedactionModeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgent_RedactionModeID ON [${flyway:defaultSchema}].[AIAgent] ([RedactionModeID]);

/* Hierarchy Metadata Function SQL for MJ: AI Agents.ParentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentParentID_GetHierarchyMeta
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [AIAgent].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentParentID_GetHierarchyMeta]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetHierarchyMeta];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetHierarchyMeta]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [Depth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[Depth] < 100
    )
    SELECT TOP 1
        a.[ID] AS [RootID],
        a.[Depth] AS [Depth],
        a.[Path] AS [Path],
        CAST(CASE WHEN ch.[ChildCount] > 0 THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        ch.[ChildCount] AS [ChildCount]
    FROM
        CTE_Ancestors a
    OUTER APPLY (
        SELECT COUNT(1) AS [ChildCount]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [ParentID] = @RecordID
    ) ch
    WHERE
        a.[ParentID] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO

/* Descendants Traversal Function SQL for MJ: AI Agents.ParentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentParentID_GetDescendants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [AIAgent].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentParentID_GetDescendants]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetDescendants];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetDescendants]
(
    @RootID uniqueidentifier,
    @MaxDepth INT = NULL
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Descendants AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [RelativeDepth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RootID

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] c
        INNER JOIN
            CTE_Descendants p ON c.[ParentID] = p.[ID]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[ID] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgent] WHERE [ParentID] = d.[ID]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${flyway:defaultSchema}].[AIAgent] WHERE [ParentID] = d.[ID]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO

/* Ancestors Traversal Function SQL for MJ: AI Agents.ParentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentParentID_GetAncestors
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [AIAgent].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentParentID_GetAncestors]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetAncestors];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetAncestors]
(
    @RecordID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [LevelUp],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[LevelUp] < 100
    )
    SELECT
        a.[ID] AS [ID],
        a.[LevelUp],
        a.[Path]
    FROM
        CTE_Ancestors a
);
GO

/* Root ID Function SQL for MJ: AI Agents.ParentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentParentID_GetRootID
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [AIAgent].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentParentID_GetRootID]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetRootID];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentParentID_GetRootID]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_RootParent AS (
        SELECT
            [ID],
            [ParentID],
            [ID] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            c.[ID] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgent] c
        INNER JOIN
            CTE_RootParent p ON c.[ID] = p.[ParentID]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [ParentID] IS NULL
    ORDER BY
        [RootParentID]
);
GO

/* Hierarchy Metadata Function SQL for MJ: AI Agents.BaseAgentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentBaseAgentID_GetHierarchyMeta
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [AIAgent].[BaseAgentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetHierarchyMeta]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetHierarchyMeta];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetHierarchyMeta]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [BaseAgentID],
            0 AS [Depth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[BaseAgentID],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[BaseAgentID]
        WHERE
            c.[Depth] < 100
    )
    SELECT TOP 1
        a.[ID] AS [RootID],
        a.[Depth] AS [Depth],
        a.[Path] AS [Path],
        CAST(CASE WHEN ch.[ChildCount] > 0 THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        ch.[ChildCount] AS [ChildCount]
    FROM
        CTE_Ancestors a
    OUTER APPLY (
        SELECT COUNT(1) AS [ChildCount]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [BaseAgentID] = @RecordID
    ) ch
    WHERE
        a.[BaseAgentID] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO

/* Descendants Traversal Function SQL for MJ: AI Agents.BaseAgentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentBaseAgentID_GetDescendants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [AIAgent].[BaseAgentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetDescendants]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetDescendants];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetDescendants]
(
    @RootID uniqueidentifier,
    @MaxDepth INT = NULL
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Descendants AS (
        SELECT
            [ID],
            [BaseAgentID],
            0 AS [RelativeDepth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RootID

        UNION ALL

        SELECT
            c.[ID],
            c.[BaseAgentID],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] c
        INNER JOIN
            CTE_Descendants p ON c.[BaseAgentID] = p.[ID]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[ID] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgent] WHERE [BaseAgentID] = d.[ID]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${flyway:defaultSchema}].[AIAgent] WHERE [BaseAgentID] = d.[ID]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO

/* Ancestors Traversal Function SQL for MJ: AI Agents.BaseAgentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentBaseAgentID_GetAncestors
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [AIAgent].[BaseAgentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetAncestors]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetAncestors];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetAncestors]
(
    @RecordID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [BaseAgentID],
            0 AS [LevelUp],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[BaseAgentID],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgent] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[BaseAgentID]
        WHERE
            c.[LevelUp] < 100
    )
    SELECT
        a.[ID] AS [ID],
        a.[LevelUp],
        a.[Path]
    FROM
        CTE_Ancestors a
);
GO

/* Root ID Function SQL for MJ: AI Agents.BaseAgentID */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: fnAIAgentBaseAgentID_GetRootID
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [AIAgent].[BaseAgentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetRootID]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetRootID];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetRootID]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_RootParent AS (
        SELECT
            [ID],
            [BaseAgentID],
            [ID] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgent]
        WHERE
            [ID] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[ID],
            c.[BaseAgentID],
            c.[ID] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgent] c
        INNER JOIN
            CTE_RootParent p ON c.[ID] = p.[BaseAgentID]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [BaseAgentID] IS NULL
    ORDER BY
        [RootParentID]
);
GO

/* Base View SQL for MJ: AI Agents */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: vwAIAgents
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agents
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgent
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgents]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgents];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgents]
AS
SELECT
    a.*,
    MJAIAgent_ParentID.[Name] AS [Parent],
    MJAIPrompt_ContextCompressionPromptID.[Name] AS [ContextCompressionPrompt],
    MJAIAgentType_TypeID.[Name] AS [Type],
    MJArtifactType_DefaultArtifactTypeID.[Name] AS [DefaultArtifactType],
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJFileStorageProvider_AttachmentStorageProviderID.[Name] AS [AttachmentStorageProvider],
    MJAIAgentCategory_CategoryID.[Name] AS [Category],
    MJFileStorageAccount_DefaultStorageAccountID.[Name] AS [DefaultStorageAccount],
    MJAIAgent_DefaultCoAgentID.[Name] AS [DefaultCoAgent],
    MJFileStorageProvider_RecordingStorageProviderID.[Name] AS [RecordingStorageProvider],
    MJCollection_DefaultMediaCollectionID.[Name] AS [DefaultMediaCollection],
    MJAIPrompt_ConversationSummaryPromptID.[Name] AS [ConversationSummaryPrompt],
    MJAIAgent_BaseAgentID.[Name] AS [BaseAgent],
    MJRedactionMode_RedactionModeID.[Name] AS [RedactionMode],
    hier_ParentID.RootID AS [RootParentID],
    hier_ParentID.Depth AS [ParentIDDepth],
    hier_ParentID.Path AS [ParentIDPath],
    hier_ParentID.IsLeaf AS [ParentIDIsLeaf],
    hier_ParentID.ChildCount AS [ParentIDChildCount],
    hier_BaseAgentID.RootID AS [RootBaseAgentID],
    hier_BaseAgentID.Depth AS [BaseAgentIDDepth],
    hier_BaseAgentID.Path AS [BaseAgentIDPath],
    hier_BaseAgentID.IsLeaf AS [BaseAgentIDIsLeaf],
    hier_BaseAgentID.ChildCount AS [BaseAgentIDChildCount]
FROM
    [${flyway:defaultSchema}].[AIAgent] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_ParentID
  ON
    [a].[ParentID] = MJAIAgent_ParentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_ContextCompressionPromptID
  ON
    [a].[ContextCompressionPromptID] = MJAIPrompt_ContextCompressionPromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentType] AS MJAIAgentType_TypeID
  ON
    [a].[TypeID] = MJAIAgentType_TypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactType] AS MJArtifactType_DefaultArtifactTypeID
  ON
    [a].[DefaultArtifactTypeID] = MJArtifactType_DefaultArtifactTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [a].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[FileStorageProvider] AS MJFileStorageProvider_AttachmentStorageProviderID
  ON
    [a].[AttachmentStorageProviderID] = MJFileStorageProvider_AttachmentStorageProviderID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentCategory] AS MJAIAgentCategory_CategoryID
  ON
    [a].[CategoryID] = MJAIAgentCategory_CategoryID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[FileStorageAccount] AS MJFileStorageAccount_DefaultStorageAccountID
  ON
    [a].[DefaultStorageAccountID] = MJFileStorageAccount_DefaultStorageAccountID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_DefaultCoAgentID
  ON
    [a].[DefaultCoAgentID] = MJAIAgent_DefaultCoAgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[FileStorageProvider] AS MJFileStorageProvider_RecordingStorageProviderID
  ON
    [a].[RecordingStorageProviderID] = MJFileStorageProvider_RecordingStorageProviderID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Collection] AS MJCollection_DefaultMediaCollectionID
  ON
    [a].[DefaultMediaCollectionID] = MJCollection_DefaultMediaCollectionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_ConversationSummaryPromptID
  ON
    [a].[ConversationSummaryPromptID] = MJAIPrompt_ConversationSummaryPromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_BaseAgentID
  ON
    [a].[BaseAgentID] = MJAIAgent_BaseAgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RedactionMode] AS MJRedactionMode_RedactionModeID
  ON
    [a].[RedactionModeID] = MJRedactionMode_RedactionModeID.[ID]
OUTER APPLY
    [${flyway:defaultSchema}].[fnAIAgentParentID_GetHierarchyMeta]([a].[ID], [a].[ParentID]) AS hier_ParentID
OUTER APPLY
    [${flyway:defaultSchema}].[fnAIAgentBaseAgentID_GetHierarchyMeta]([a].[ID], [a].[BaseAgentID]) AS hier_BaseAgentID
GO
GO
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentsActive]', 'V') IS NOT NULL
BEGIN
    EXEC sp_executesql N'EXEC sp_refreshview ''${flyway:defaultSchema}.vwAIAgentsActive'';';
END

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgents] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentsActive]', 'V') IS NOT NULL
BEGIN
    EXEC sp_executesql N'GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentsActive] TO [cdp_UI], [cdp_Developer], [cdp_Integration]';
END;

/* Base View Permissions SQL for MJ: AI Agents */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: Permissions for vwAIAgents
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgents] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentsActive]', 'V') IS NOT NULL
BEGIN
    EXEC sp_executesql N'GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentsActive] TO [cdp_UI], [cdp_Developer], [cdp_Integration]';
END;

/* spCreate SQL for MJ: AI Agents */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: spCreateAIAgent
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgent
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgent]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgent];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgent]
    @ID uniqueidentifier = NULL,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @LogoURL_Clear bit = 0,
    @LogoURL nvarchar(MAX) = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @ExposeAsAction bit = NULL,
    @ExecutionOrder int = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @EnableContextCompression bit = NULL,
    @ContextCompressionMessageThreshold_Clear bit = 0,
    @ContextCompressionMessageThreshold int = NULL,
    @ContextCompressionPromptID_Clear bit = 0,
    @ContextCompressionPromptID uniqueidentifier = NULL,
    @ContextCompressionMessageRetentionCount_Clear bit = 0,
    @ContextCompressionMessageRetentionCount int = NULL,
    @TypeID_Clear bit = 0,
    @TypeID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @DriverClass_Clear bit = 0,
    @DriverClass nvarchar(255) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ModelSelectionMode nvarchar(50) = NULL,
    @PayloadDownstreamPaths nvarchar(MAX) = NULL,
    @PayloadUpstreamPaths nvarchar(MAX) = NULL,
    @PayloadSelfReadPaths_Clear bit = 0,
    @PayloadSelfReadPaths nvarchar(MAX) = NULL,
    @PayloadSelfWritePaths_Clear bit = 0,
    @PayloadSelfWritePaths nvarchar(MAX) = NULL,
    @PayloadScope_Clear bit = 0,
    @PayloadScope nvarchar(MAX) = NULL,
    @FinalPayloadValidation_Clear bit = 0,
    @FinalPayloadValidation nvarchar(MAX) = NULL,
    @FinalPayloadValidationMode nvarchar(25) = NULL,
    @FinalPayloadValidationMaxRetries int = NULL,
    @MaxCostPerRun_Clear bit = 0,
    @MaxCostPerRun decimal(10, 4) = NULL,
    @MaxTokensPerRun_Clear bit = 0,
    @MaxTokensPerRun int = NULL,
    @MaxIterationsPerRun_Clear bit = 0,
    @MaxIterationsPerRun int = NULL,
    @MaxTimePerRun_Clear bit = 0,
    @MaxTimePerRun int = NULL,
    @MinExecutionsPerRun_Clear bit = 0,
    @MinExecutionsPerRun int = NULL,
    @MaxExecutionsPerRun_Clear bit = 0,
    @MaxExecutionsPerRun int = NULL,
    @StartingPayloadValidation_Clear bit = 0,
    @StartingPayloadValidation nvarchar(MAX) = NULL,
    @StartingPayloadValidationMode nvarchar(25) = NULL,
    @DefaultPromptEffortLevel_Clear bit = 0,
    @DefaultPromptEffortLevel int = NULL,
    @ChatHandlingOption_Clear bit = 0,
    @ChatHandlingOption nvarchar(30) = NULL,
    @DefaultArtifactTypeID_Clear bit = 0,
    @DefaultArtifactTypeID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @InvocationMode nvarchar(20) = NULL,
    @ArtifactCreationMode nvarchar(20) = NULL,
    @FunctionalRequirements_Clear bit = 0,
    @FunctionalRequirements nvarchar(MAX) = NULL,
    @TechnicalDesign_Clear bit = 0,
    @TechnicalDesign nvarchar(MAX) = NULL,
    @InjectNotes bit = NULL,
    @MaxNotesToInject int = NULL,
    @NoteInjectionStrategy nvarchar(20) = NULL,
    @InjectExamples bit = NULL,
    @MaxExamplesToInject int = NULL,
    @ExampleInjectionStrategy nvarchar(20) = NULL,
    @IsRestricted bit = NULL,
    @MessageMode nvarchar(50) = NULL,
    @MaxMessages_Clear bit = 0,
    @MaxMessages int = NULL,
    @AttachmentStorageProviderID_Clear bit = 0,
    @AttachmentStorageProviderID uniqueidentifier = NULL,
    @AttachmentRootPath_Clear bit = 0,
    @AttachmentRootPath nvarchar(500) = NULL,
    @InlineStorageThresholdBytes_Clear bit = 0,
    @InlineStorageThresholdBytes int = NULL,
    @AgentTypePromptParams_Clear bit = 0,
    @AgentTypePromptParams nvarchar(MAX) = NULL,
    @ScopeConfig_Clear bit = 0,
    @ScopeConfig nvarchar(MAX) = NULL,
    @NoteRetentionDays_Clear bit = 0,
    @NoteRetentionDays int = NULL,
    @ExampleRetentionDays_Clear bit = 0,
    @ExampleRetentionDays int = NULL,
    @AutoArchiveEnabled bit = NULL,
    @RerankerConfiguration_Clear bit = 0,
    @RerankerConfiguration nvarchar(MAX) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @AllowEphemeralClientTools bit = NULL,
    @DefaultStorageAccountID_Clear bit = 0,
    @DefaultStorageAccountID uniqueidentifier = NULL,
    @SearchScopeAccess nvarchar(20) = NULL,
    @AcceptUnregisteredFiles bit = NULL,
    @DefaultCoAgentID_Clear bit = 0,
    @DefaultCoAgentID uniqueidentifier = NULL,
    @TypeConfiguration_Clear bit = 0,
    @TypeConfiguration nvarchar(MAX) = NULL,
    @AllowMemoryWrite bit = NULL,
    @RecordingDefault_Clear bit = 0,
    @RecordingDefault nvarchar(20) = NULL,
    @RecordingStorageProviderID_Clear bit = 0,
    @RecordingStorageProviderID uniqueidentifier = NULL,
    @DefaultMediaCollectionID_Clear bit = 0,
    @DefaultMediaCollectionID uniqueidentifier = NULL,
    @SupportsPlanMode bit = NULL,
    @AcceptsSkills nvarchar(20) = NULL,
    @SkillActivationMode nvarchar(20) = NULL,
    @RequirePlanMode bit = NULL,
    @ContextWindowMaxTokens_Clear bit = 0,
    @ContextWindowMaxTokens int = NULL,
    @CompactionTriggerPercent_Clear bit = 0,
    @CompactionTriggerPercent int = NULL,
    @CompactionTargetPercent_Clear bit = 0,
    @CompactionTargetPercent int = NULL,
    @ConversationSummaryPromptID_Clear bit = 0,
    @ConversationSummaryPromptID uniqueidentifier = NULL,
    @DeclareActionsAsNativeTools bit = NULL,
    @MaxSubAgentConsultRounds_Clear bit = 0,
    @MaxSubAgentConsultRounds int = NULL,
    @Isolation nvarchar(20) = NULL,
    @BaseAgentID_Clear bit = 0,
    @BaseAgentID uniqueidentifier = NULL,
    @InstantiationMode nvarchar(20) = NULL,
    @AdditionalInstructions_Clear bit = 0,
    @AdditionalInstructions nvarchar(MAX) = NULL,
    @IsPrimaryInstance bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @AllowInFlightMemorySearch bit = NULL,
    @RedactionModeID_Clear bit = 0,
    @RedactionModeID uniqueidentifier = NULL,
    @EmailAddress_Clear bit = 0,
    @EmailAddress nvarchar(320) = NULL,
    @PhoneNumber_Clear bit = 0,
    @PhoneNumber nvarchar(40) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgent]
            (
                [ID],
                [Name],
                [Description],
                [LogoURL],
                [ParentID],
                [ExposeAsAction],
                [ExecutionOrder],
                [ExecutionMode],
                [EnableContextCompression],
                [ContextCompressionMessageThreshold],
                [ContextCompressionPromptID],
                [ContextCompressionMessageRetentionCount],
                [TypeID],
                [Status],
                [DriverClass],
                [IconClass],
                [ModelSelectionMode],
                [PayloadDownstreamPaths],
                [PayloadUpstreamPaths],
                [PayloadSelfReadPaths],
                [PayloadSelfWritePaths],
                [PayloadScope],
                [FinalPayloadValidation],
                [FinalPayloadValidationMode],
                [FinalPayloadValidationMaxRetries],
                [MaxCostPerRun],
                [MaxTokensPerRun],
                [MaxIterationsPerRun],
                [MaxTimePerRun],
                [MinExecutionsPerRun],
                [MaxExecutionsPerRun],
                [StartingPayloadValidation],
                [StartingPayloadValidationMode],
                [DefaultPromptEffortLevel],
                [ChatHandlingOption],
                [DefaultArtifactTypeID],
                [OwnerUserID],
                [InvocationMode],
                [ArtifactCreationMode],
                [FunctionalRequirements],
                [TechnicalDesign],
                [InjectNotes],
                [MaxNotesToInject],
                [NoteInjectionStrategy],
                [InjectExamples],
                [MaxExamplesToInject],
                [ExampleInjectionStrategy],
                [IsRestricted],
                [MessageMode],
                [MaxMessages],
                [AttachmentStorageProviderID],
                [AttachmentRootPath],
                [InlineStorageThresholdBytes],
                [AgentTypePromptParams],
                [ScopeConfig],
                [NoteRetentionDays],
                [ExampleRetentionDays],
                [AutoArchiveEnabled],
                [RerankerConfiguration],
                [CategoryID],
                [AllowEphemeralClientTools],
                [DefaultStorageAccountID],
                [SearchScopeAccess],
                [AcceptUnregisteredFiles],
                [DefaultCoAgentID],
                [TypeConfiguration],
                [AllowMemoryWrite],
                [RecordingDefault],
                [RecordingStorageProviderID],
                [DefaultMediaCollectionID],
                [SupportsPlanMode],
                [AcceptsSkills],
                [SkillActivationMode],
                [RequirePlanMode],
                [ContextWindowMaxTokens],
                [CompactionTriggerPercent],
                [CompactionTargetPercent],
                [ConversationSummaryPromptID],
                [DeclareActionsAsNativeTools],
                [MaxSubAgentConsultRounds],
                [Isolation],
                [BaseAgentID],
                [InstantiationMode],
                [AdditionalInstructions],
                [IsPrimaryInstance],
                [Configuration],
                [AllowInFlightMemorySearch],
                [RedactionModeID],
                [EmailAddress],
                [PhoneNumber]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                ISNULL(@ExposeAsAction, 0),
                ISNULL(@ExecutionOrder, 0),
                ISNULL(@ExecutionMode, 'Sequential'),
                ISNULL(@EnableContextCompression, 0),
                CASE WHEN @ContextCompressionMessageThreshold_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageThreshold, NULL) END,
                CASE WHEN @ContextCompressionPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionPromptID, NULL) END,
                CASE WHEN @ContextCompressionMessageRetentionCount_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageRetentionCount, NULL) END,
                CASE WHEN @TypeID_Clear = 1 THEN NULL ELSE ISNULL(@TypeID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                ISNULL(@ModelSelectionMode, 'Agent Type'),
                ISNULL(@PayloadDownstreamPaths, '["*"]'),
                ISNULL(@PayloadUpstreamPaths, '["*"]'),
                CASE WHEN @PayloadSelfReadPaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfReadPaths, NULL) END,
                CASE WHEN @PayloadSelfWritePaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfWritePaths, NULL) END,
                CASE WHEN @PayloadScope_Clear = 1 THEN NULL ELSE ISNULL(@PayloadScope, NULL) END,
                CASE WHEN @FinalPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayloadValidation, NULL) END,
                ISNULL(@FinalPayloadValidationMode, 'Retry'),
                ISNULL(@FinalPayloadValidationMaxRetries, 3),
                CASE WHEN @MaxCostPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostPerRun, NULL) END,
                CASE WHEN @MaxTokensPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTokensPerRun, NULL) END,
                CASE WHEN @MaxIterationsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxIterationsPerRun, NULL) END,
                CASE WHEN @MaxTimePerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTimePerRun, NULL) END,
                CASE WHEN @MinExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MinExecutionsPerRun, NULL) END,
                CASE WHEN @MaxExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxExecutionsPerRun, NULL) END,
                CASE WHEN @StartingPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayloadValidation, NULL) END,
                ISNULL(@StartingPayloadValidationMode, 'Fail'),
                CASE WHEN @DefaultPromptEffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPromptEffortLevel, NULL) END,
                CASE WHEN @ChatHandlingOption_Clear = 1 THEN NULL ELSE ISNULL(@ChatHandlingOption, NULL) END,
                CASE WHEN @DefaultArtifactTypeID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultArtifactTypeID, NULL) END,
                CASE WHEN @OwnerUserID = '00000000-0000-0000-0000-000000000000' THEN 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' ELSE ISNULL(@OwnerUserID, 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E') END,
                ISNULL(@InvocationMode, 'Any'),
                ISNULL(@ArtifactCreationMode, 'Always'),
                CASE WHEN @FunctionalRequirements_Clear = 1 THEN NULL ELSE ISNULL(@FunctionalRequirements, NULL) END,
                CASE WHEN @TechnicalDesign_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDesign, NULL) END,
                ISNULL(@InjectNotes, 1),
                ISNULL(@MaxNotesToInject, 5),
                ISNULL(@NoteInjectionStrategy, 'Relevant'),
                ISNULL(@InjectExamples, 0),
                ISNULL(@MaxExamplesToInject, 3),
                ISNULL(@ExampleInjectionStrategy, 'Semantic'),
                ISNULL(@IsRestricted, 0),
                ISNULL(@MessageMode, 'None'),
                CASE WHEN @MaxMessages_Clear = 1 THEN NULL ELSE ISNULL(@MaxMessages, NULL) END,
                CASE WHEN @AttachmentStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentStorageProviderID, NULL) END,
                CASE WHEN @AttachmentRootPath_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentRootPath, NULL) END,
                CASE WHEN @InlineStorageThresholdBytes_Clear = 1 THEN NULL ELSE ISNULL(@InlineStorageThresholdBytes, NULL) END,
                CASE WHEN @AgentTypePromptParams_Clear = 1 THEN NULL ELSE ISNULL(@AgentTypePromptParams, NULL) END,
                CASE WHEN @ScopeConfig_Clear = 1 THEN NULL ELSE ISNULL(@ScopeConfig, NULL) END,
                CASE WHEN @NoteRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@NoteRetentionDays, 90) END,
                CASE WHEN @ExampleRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@ExampleRetentionDays, 180) END,
                ISNULL(@AutoArchiveEnabled, 1),
                CASE WHEN @RerankerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@RerankerConfiguration, NULL) END,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                ISNULL(@AllowEphemeralClientTools, 1),
                CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, NULL) END,
                ISNULL(@SearchScopeAccess, 'None'),
                ISNULL(@AcceptUnregisteredFiles, 0),
                CASE WHEN @DefaultCoAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultCoAgentID, NULL) END,
                CASE WHEN @TypeConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@TypeConfiguration, NULL) END,
                ISNULL(@AllowMemoryWrite, 1),
                CASE WHEN @RecordingDefault_Clear = 1 THEN NULL ELSE ISNULL(@RecordingDefault, NULL) END,
                CASE WHEN @RecordingStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingStorageProviderID, NULL) END,
                CASE WHEN @DefaultMediaCollectionID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultMediaCollectionID, NULL) END,
                ISNULL(@SupportsPlanMode, 1),
                ISNULL(@AcceptsSkills, 'None'),
                ISNULL(@SkillActivationMode, 'RequestedOnly'),
                ISNULL(@RequirePlanMode, 0),
                CASE WHEN @ContextWindowMaxTokens_Clear = 1 THEN NULL ELSE ISNULL(@ContextWindowMaxTokens, NULL) END,
                CASE WHEN @CompactionTriggerPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTriggerPercent, NULL) END,
                CASE WHEN @CompactionTargetPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTargetPercent, NULL) END,
                CASE WHEN @ConversationSummaryPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationSummaryPromptID, NULL) END,
                ISNULL(@DeclareActionsAsNativeTools, 1),
                CASE WHEN @MaxSubAgentConsultRounds_Clear = 1 THEN NULL ELSE ISNULL(@MaxSubAgentConsultRounds, NULL) END,
                ISNULL(@Isolation, 'InProcess'),
                CASE WHEN @BaseAgentID_Clear = 1 THEN NULL ELSE ISNULL(@BaseAgentID, NULL) END,
                ISNULL(@InstantiationMode, 'None'),
                CASE WHEN @AdditionalInstructions_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalInstructions, NULL) END,
                ISNULL(@IsPrimaryInstance, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                ISNULL(@AllowInFlightMemorySearch, 0),
                CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, NULL) END,
                CASE WHEN @EmailAddress_Clear = 1 THEN NULL ELSE ISNULL(@EmailAddress, NULL) END,
                CASE WHEN @PhoneNumber_Clear = 1 THEN NULL ELSE ISNULL(@PhoneNumber, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgent]
            (
                [Name],
                [Description],
                [LogoURL],
                [ParentID],
                [ExposeAsAction],
                [ExecutionOrder],
                [ExecutionMode],
                [EnableContextCompression],
                [ContextCompressionMessageThreshold],
                [ContextCompressionPromptID],
                [ContextCompressionMessageRetentionCount],
                [TypeID],
                [Status],
                [DriverClass],
                [IconClass],
                [ModelSelectionMode],
                [PayloadDownstreamPaths],
                [PayloadUpstreamPaths],
                [PayloadSelfReadPaths],
                [PayloadSelfWritePaths],
                [PayloadScope],
                [FinalPayloadValidation],
                [FinalPayloadValidationMode],
                [FinalPayloadValidationMaxRetries],
                [MaxCostPerRun],
                [MaxTokensPerRun],
                [MaxIterationsPerRun],
                [MaxTimePerRun],
                [MinExecutionsPerRun],
                [MaxExecutionsPerRun],
                [StartingPayloadValidation],
                [StartingPayloadValidationMode],
                [DefaultPromptEffortLevel],
                [ChatHandlingOption],
                [DefaultArtifactTypeID],
                [OwnerUserID],
                [InvocationMode],
                [ArtifactCreationMode],
                [FunctionalRequirements],
                [TechnicalDesign],
                [InjectNotes],
                [MaxNotesToInject],
                [NoteInjectionStrategy],
                [InjectExamples],
                [MaxExamplesToInject],
                [ExampleInjectionStrategy],
                [IsRestricted],
                [MessageMode],
                [MaxMessages],
                [AttachmentStorageProviderID],
                [AttachmentRootPath],
                [InlineStorageThresholdBytes],
                [AgentTypePromptParams],
                [ScopeConfig],
                [NoteRetentionDays],
                [ExampleRetentionDays],
                [AutoArchiveEnabled],
                [RerankerConfiguration],
                [CategoryID],
                [AllowEphemeralClientTools],
                [DefaultStorageAccountID],
                [SearchScopeAccess],
                [AcceptUnregisteredFiles],
                [DefaultCoAgentID],
                [TypeConfiguration],
                [AllowMemoryWrite],
                [RecordingDefault],
                [RecordingStorageProviderID],
                [DefaultMediaCollectionID],
                [SupportsPlanMode],
                [AcceptsSkills],
                [SkillActivationMode],
                [RequirePlanMode],
                [ContextWindowMaxTokens],
                [CompactionTriggerPercent],
                [CompactionTargetPercent],
                [ConversationSummaryPromptID],
                [DeclareActionsAsNativeTools],
                [MaxSubAgentConsultRounds],
                [Isolation],
                [BaseAgentID],
                [InstantiationMode],
                [AdditionalInstructions],
                [IsPrimaryInstance],
                [Configuration],
                [AllowInFlightMemorySearch],
                [RedactionModeID],
                [EmailAddress],
                [PhoneNumber]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                ISNULL(@ExposeAsAction, 0),
                ISNULL(@ExecutionOrder, 0),
                ISNULL(@ExecutionMode, 'Sequential'),
                ISNULL(@EnableContextCompression, 0),
                CASE WHEN @ContextCompressionMessageThreshold_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageThreshold, NULL) END,
                CASE WHEN @ContextCompressionPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionPromptID, NULL) END,
                CASE WHEN @ContextCompressionMessageRetentionCount_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageRetentionCount, NULL) END,
                CASE WHEN @TypeID_Clear = 1 THEN NULL ELSE ISNULL(@TypeID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                ISNULL(@ModelSelectionMode, 'Agent Type'),
                ISNULL(@PayloadDownstreamPaths, '["*"]'),
                ISNULL(@PayloadUpstreamPaths, '["*"]'),
                CASE WHEN @PayloadSelfReadPaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfReadPaths, NULL) END,
                CASE WHEN @PayloadSelfWritePaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfWritePaths, NULL) END,
                CASE WHEN @PayloadScope_Clear = 1 THEN NULL ELSE ISNULL(@PayloadScope, NULL) END,
                CASE WHEN @FinalPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayloadValidation, NULL) END,
                ISNULL(@FinalPayloadValidationMode, 'Retry'),
                ISNULL(@FinalPayloadValidationMaxRetries, 3),
                CASE WHEN @MaxCostPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostPerRun, NULL) END,
                CASE WHEN @MaxTokensPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTokensPerRun, NULL) END,
                CASE WHEN @MaxIterationsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxIterationsPerRun, NULL) END,
                CASE WHEN @MaxTimePerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTimePerRun, NULL) END,
                CASE WHEN @MinExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MinExecutionsPerRun, NULL) END,
                CASE WHEN @MaxExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxExecutionsPerRun, NULL) END,
                CASE WHEN @StartingPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayloadValidation, NULL) END,
                ISNULL(@StartingPayloadValidationMode, 'Fail'),
                CASE WHEN @DefaultPromptEffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPromptEffortLevel, NULL) END,
                CASE WHEN @ChatHandlingOption_Clear = 1 THEN NULL ELSE ISNULL(@ChatHandlingOption, NULL) END,
                CASE WHEN @DefaultArtifactTypeID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultArtifactTypeID, NULL) END,
                CASE WHEN @OwnerUserID = '00000000-0000-0000-0000-000000000000' THEN 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' ELSE ISNULL(@OwnerUserID, 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E') END,
                ISNULL(@InvocationMode, 'Any'),
                ISNULL(@ArtifactCreationMode, 'Always'),
                CASE WHEN @FunctionalRequirements_Clear = 1 THEN NULL ELSE ISNULL(@FunctionalRequirements, NULL) END,
                CASE WHEN @TechnicalDesign_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDesign, NULL) END,
                ISNULL(@InjectNotes, 1),
                ISNULL(@MaxNotesToInject, 5),
                ISNULL(@NoteInjectionStrategy, 'Relevant'),
                ISNULL(@InjectExamples, 0),
                ISNULL(@MaxExamplesToInject, 3),
                ISNULL(@ExampleInjectionStrategy, 'Semantic'),
                ISNULL(@IsRestricted, 0),
                ISNULL(@MessageMode, 'None'),
                CASE WHEN @MaxMessages_Clear = 1 THEN NULL ELSE ISNULL(@MaxMessages, NULL) END,
                CASE WHEN @AttachmentStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentStorageProviderID, NULL) END,
                CASE WHEN @AttachmentRootPath_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentRootPath, NULL) END,
                CASE WHEN @InlineStorageThresholdBytes_Clear = 1 THEN NULL ELSE ISNULL(@InlineStorageThresholdBytes, NULL) END,
                CASE WHEN @AgentTypePromptParams_Clear = 1 THEN NULL ELSE ISNULL(@AgentTypePromptParams, NULL) END,
                CASE WHEN @ScopeConfig_Clear = 1 THEN NULL ELSE ISNULL(@ScopeConfig, NULL) END,
                CASE WHEN @NoteRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@NoteRetentionDays, 90) END,
                CASE WHEN @ExampleRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@ExampleRetentionDays, 180) END,
                ISNULL(@AutoArchiveEnabled, 1),
                CASE WHEN @RerankerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@RerankerConfiguration, NULL) END,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                ISNULL(@AllowEphemeralClientTools, 1),
                CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, NULL) END,
                ISNULL(@SearchScopeAccess, 'None'),
                ISNULL(@AcceptUnregisteredFiles, 0),
                CASE WHEN @DefaultCoAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultCoAgentID, NULL) END,
                CASE WHEN @TypeConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@TypeConfiguration, NULL) END,
                ISNULL(@AllowMemoryWrite, 1),
                CASE WHEN @RecordingDefault_Clear = 1 THEN NULL ELSE ISNULL(@RecordingDefault, NULL) END,
                CASE WHEN @RecordingStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingStorageProviderID, NULL) END,
                CASE WHEN @DefaultMediaCollectionID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultMediaCollectionID, NULL) END,
                ISNULL(@SupportsPlanMode, 1),
                ISNULL(@AcceptsSkills, 'None'),
                ISNULL(@SkillActivationMode, 'RequestedOnly'),
                ISNULL(@RequirePlanMode, 0),
                CASE WHEN @ContextWindowMaxTokens_Clear = 1 THEN NULL ELSE ISNULL(@ContextWindowMaxTokens, NULL) END,
                CASE WHEN @CompactionTriggerPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTriggerPercent, NULL) END,
                CASE WHEN @CompactionTargetPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTargetPercent, NULL) END,
                CASE WHEN @ConversationSummaryPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationSummaryPromptID, NULL) END,
                ISNULL(@DeclareActionsAsNativeTools, 1),
                CASE WHEN @MaxSubAgentConsultRounds_Clear = 1 THEN NULL ELSE ISNULL(@MaxSubAgentConsultRounds, NULL) END,
                ISNULL(@Isolation, 'InProcess'),
                CASE WHEN @BaseAgentID_Clear = 1 THEN NULL ELSE ISNULL(@BaseAgentID, NULL) END,
                ISNULL(@InstantiationMode, 'None'),
                CASE WHEN @AdditionalInstructions_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalInstructions, NULL) END,
                ISNULL(@IsPrimaryInstance, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                ISNULL(@AllowInFlightMemorySearch, 0),
                CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, NULL) END,
                CASE WHEN @EmailAddress_Clear = 1 THEN NULL ELSE ISNULL(@EmailAddress, NULL) END,
                CASE WHEN @PhoneNumber_Clear = 1 THEN NULL ELSE ISNULL(@PhoneNumber, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgents] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Agents */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Agents */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: spUpdateAIAgent
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgent
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgent]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgent];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgent]
    @ID uniqueidentifier,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @LogoURL_Clear bit = 0,
    @LogoURL nvarchar(MAX) = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @ExposeAsAction bit = NULL,
    @ExecutionOrder int = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @EnableContextCompression bit = NULL,
    @ContextCompressionMessageThreshold_Clear bit = 0,
    @ContextCompressionMessageThreshold int = NULL,
    @ContextCompressionPromptID_Clear bit = 0,
    @ContextCompressionPromptID uniqueidentifier = NULL,
    @ContextCompressionMessageRetentionCount_Clear bit = 0,
    @ContextCompressionMessageRetentionCount int = NULL,
    @TypeID_Clear bit = 0,
    @TypeID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @DriverClass_Clear bit = 0,
    @DriverClass nvarchar(255) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ModelSelectionMode nvarchar(50) = NULL,
    @PayloadDownstreamPaths nvarchar(MAX) = NULL,
    @PayloadUpstreamPaths nvarchar(MAX) = NULL,
    @PayloadSelfReadPaths_Clear bit = 0,
    @PayloadSelfReadPaths nvarchar(MAX) = NULL,
    @PayloadSelfWritePaths_Clear bit = 0,
    @PayloadSelfWritePaths nvarchar(MAX) = NULL,
    @PayloadScope_Clear bit = 0,
    @PayloadScope nvarchar(MAX) = NULL,
    @FinalPayloadValidation_Clear bit = 0,
    @FinalPayloadValidation nvarchar(MAX) = NULL,
    @FinalPayloadValidationMode nvarchar(25) = NULL,
    @FinalPayloadValidationMaxRetries int = NULL,
    @MaxCostPerRun_Clear bit = 0,
    @MaxCostPerRun decimal(10, 4) = NULL,
    @MaxTokensPerRun_Clear bit = 0,
    @MaxTokensPerRun int = NULL,
    @MaxIterationsPerRun_Clear bit = 0,
    @MaxIterationsPerRun int = NULL,
    @MaxTimePerRun_Clear bit = 0,
    @MaxTimePerRun int = NULL,
    @MinExecutionsPerRun_Clear bit = 0,
    @MinExecutionsPerRun int = NULL,
    @MaxExecutionsPerRun_Clear bit = 0,
    @MaxExecutionsPerRun int = NULL,
    @StartingPayloadValidation_Clear bit = 0,
    @StartingPayloadValidation nvarchar(MAX) = NULL,
    @StartingPayloadValidationMode nvarchar(25) = NULL,
    @DefaultPromptEffortLevel_Clear bit = 0,
    @DefaultPromptEffortLevel int = NULL,
    @ChatHandlingOption_Clear bit = 0,
    @ChatHandlingOption nvarchar(30) = NULL,
    @DefaultArtifactTypeID_Clear bit = 0,
    @DefaultArtifactTypeID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @InvocationMode nvarchar(20) = NULL,
    @ArtifactCreationMode nvarchar(20) = NULL,
    @FunctionalRequirements_Clear bit = 0,
    @FunctionalRequirements nvarchar(MAX) = NULL,
    @TechnicalDesign_Clear bit = 0,
    @TechnicalDesign nvarchar(MAX) = NULL,
    @InjectNotes bit = NULL,
    @MaxNotesToInject int = NULL,
    @NoteInjectionStrategy nvarchar(20) = NULL,
    @InjectExamples bit = NULL,
    @MaxExamplesToInject int = NULL,
    @ExampleInjectionStrategy nvarchar(20) = NULL,
    @IsRestricted bit = NULL,
    @MessageMode nvarchar(50) = NULL,
    @MaxMessages_Clear bit = 0,
    @MaxMessages int = NULL,
    @AttachmentStorageProviderID_Clear bit = 0,
    @AttachmentStorageProviderID uniqueidentifier = NULL,
    @AttachmentRootPath_Clear bit = 0,
    @AttachmentRootPath nvarchar(500) = NULL,
    @InlineStorageThresholdBytes_Clear bit = 0,
    @InlineStorageThresholdBytes int = NULL,
    @AgentTypePromptParams_Clear bit = 0,
    @AgentTypePromptParams nvarchar(MAX) = NULL,
    @ScopeConfig_Clear bit = 0,
    @ScopeConfig nvarchar(MAX) = NULL,
    @NoteRetentionDays_Clear bit = 0,
    @NoteRetentionDays int = NULL,
    @ExampleRetentionDays_Clear bit = 0,
    @ExampleRetentionDays int = NULL,
    @AutoArchiveEnabled bit = NULL,
    @RerankerConfiguration_Clear bit = 0,
    @RerankerConfiguration nvarchar(MAX) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @AllowEphemeralClientTools bit = NULL,
    @DefaultStorageAccountID_Clear bit = 0,
    @DefaultStorageAccountID uniqueidentifier = NULL,
    @SearchScopeAccess nvarchar(20) = NULL,
    @AcceptUnregisteredFiles bit = NULL,
    @DefaultCoAgentID_Clear bit = 0,
    @DefaultCoAgentID uniqueidentifier = NULL,
    @TypeConfiguration_Clear bit = 0,
    @TypeConfiguration nvarchar(MAX) = NULL,
    @AllowMemoryWrite bit = NULL,
    @RecordingDefault_Clear bit = 0,
    @RecordingDefault nvarchar(20) = NULL,
    @RecordingStorageProviderID_Clear bit = 0,
    @RecordingStorageProviderID uniqueidentifier = NULL,
    @DefaultMediaCollectionID_Clear bit = 0,
    @DefaultMediaCollectionID uniqueidentifier = NULL,
    @SupportsPlanMode bit = NULL,
    @AcceptsSkills nvarchar(20) = NULL,
    @SkillActivationMode nvarchar(20) = NULL,
    @RequirePlanMode bit = NULL,
    @ContextWindowMaxTokens_Clear bit = 0,
    @ContextWindowMaxTokens int = NULL,
    @CompactionTriggerPercent_Clear bit = 0,
    @CompactionTriggerPercent int = NULL,
    @CompactionTargetPercent_Clear bit = 0,
    @CompactionTargetPercent int = NULL,
    @ConversationSummaryPromptID_Clear bit = 0,
    @ConversationSummaryPromptID uniqueidentifier = NULL,
    @DeclareActionsAsNativeTools bit = NULL,
    @MaxSubAgentConsultRounds_Clear bit = 0,
    @MaxSubAgentConsultRounds int = NULL,
    @Isolation nvarchar(20) = NULL,
    @BaseAgentID_Clear bit = 0,
    @BaseAgentID uniqueidentifier = NULL,
    @InstantiationMode nvarchar(20) = NULL,
    @AdditionalInstructions_Clear bit = 0,
    @AdditionalInstructions nvarchar(MAX) = NULL,
    @IsPrimaryInstance bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @AllowInFlightMemorySearch bit = NULL,
    @RedactionModeID_Clear bit = 0,
    @RedactionModeID uniqueidentifier = NULL,
    @EmailAddress_Clear bit = 0,
    @EmailAddress nvarchar(320) = NULL,
    @PhoneNumber_Clear bit = 0,
    @PhoneNumber nvarchar(40) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgent]
    SET
        [Name] = CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, [Name]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [LogoURL] = CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, [LogoURL]) END,
        [ParentID] = CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, [ParentID]) END,
        [ExposeAsAction] = ISNULL(@ExposeAsAction, [ExposeAsAction]),
        [ExecutionOrder] = ISNULL(@ExecutionOrder, [ExecutionOrder]),
        [ExecutionMode] = ISNULL(@ExecutionMode, [ExecutionMode]),
        [EnableContextCompression] = ISNULL(@EnableContextCompression, [EnableContextCompression]),
        [ContextCompressionMessageThreshold] = CASE WHEN @ContextCompressionMessageThreshold_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageThreshold, [ContextCompressionMessageThreshold]) END,
        [ContextCompressionPromptID] = CASE WHEN @ContextCompressionPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionPromptID, [ContextCompressionPromptID]) END,
        [ContextCompressionMessageRetentionCount] = CASE WHEN @ContextCompressionMessageRetentionCount_Clear = 1 THEN NULL ELSE ISNULL(@ContextCompressionMessageRetentionCount, [ContextCompressionMessageRetentionCount]) END,
        [TypeID] = CASE WHEN @TypeID_Clear = 1 THEN NULL ELSE ISNULL(@TypeID, [TypeID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [DriverClass] = CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, [DriverClass]) END,
        [IconClass] = CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, [IconClass]) END,
        [ModelSelectionMode] = ISNULL(@ModelSelectionMode, [ModelSelectionMode]),
        [PayloadDownstreamPaths] = ISNULL(@PayloadDownstreamPaths, [PayloadDownstreamPaths]),
        [PayloadUpstreamPaths] = ISNULL(@PayloadUpstreamPaths, [PayloadUpstreamPaths]),
        [PayloadSelfReadPaths] = CASE WHEN @PayloadSelfReadPaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfReadPaths, [PayloadSelfReadPaths]) END,
        [PayloadSelfWritePaths] = CASE WHEN @PayloadSelfWritePaths_Clear = 1 THEN NULL ELSE ISNULL(@PayloadSelfWritePaths, [PayloadSelfWritePaths]) END,
        [PayloadScope] = CASE WHEN @PayloadScope_Clear = 1 THEN NULL ELSE ISNULL(@PayloadScope, [PayloadScope]) END,
        [FinalPayloadValidation] = CASE WHEN @FinalPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayloadValidation, [FinalPayloadValidation]) END,
        [FinalPayloadValidationMode] = ISNULL(@FinalPayloadValidationMode, [FinalPayloadValidationMode]),
        [FinalPayloadValidationMaxRetries] = ISNULL(@FinalPayloadValidationMaxRetries, [FinalPayloadValidationMaxRetries]),
        [MaxCostPerRun] = CASE WHEN @MaxCostPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostPerRun, [MaxCostPerRun]) END,
        [MaxTokensPerRun] = CASE WHEN @MaxTokensPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTokensPerRun, [MaxTokensPerRun]) END,
        [MaxIterationsPerRun] = CASE WHEN @MaxIterationsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxIterationsPerRun, [MaxIterationsPerRun]) END,
        [MaxTimePerRun] = CASE WHEN @MaxTimePerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxTimePerRun, [MaxTimePerRun]) END,
        [MinExecutionsPerRun] = CASE WHEN @MinExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MinExecutionsPerRun, [MinExecutionsPerRun]) END,
        [MaxExecutionsPerRun] = CASE WHEN @MaxExecutionsPerRun_Clear = 1 THEN NULL ELSE ISNULL(@MaxExecutionsPerRun, [MaxExecutionsPerRun]) END,
        [StartingPayloadValidation] = CASE WHEN @StartingPayloadValidation_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayloadValidation, [StartingPayloadValidation]) END,
        [StartingPayloadValidationMode] = ISNULL(@StartingPayloadValidationMode, [StartingPayloadValidationMode]),
        [DefaultPromptEffortLevel] = CASE WHEN @DefaultPromptEffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPromptEffortLevel, [DefaultPromptEffortLevel]) END,
        [ChatHandlingOption] = CASE WHEN @ChatHandlingOption_Clear = 1 THEN NULL ELSE ISNULL(@ChatHandlingOption, [ChatHandlingOption]) END,
        [DefaultArtifactTypeID] = CASE WHEN @DefaultArtifactTypeID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultArtifactTypeID, [DefaultArtifactTypeID]) END,
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [InvocationMode] = ISNULL(@InvocationMode, [InvocationMode]),
        [ArtifactCreationMode] = ISNULL(@ArtifactCreationMode, [ArtifactCreationMode]),
        [FunctionalRequirements] = CASE WHEN @FunctionalRequirements_Clear = 1 THEN NULL ELSE ISNULL(@FunctionalRequirements, [FunctionalRequirements]) END,
        [TechnicalDesign] = CASE WHEN @TechnicalDesign_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDesign, [TechnicalDesign]) END,
        [InjectNotes] = ISNULL(@InjectNotes, [InjectNotes]),
        [MaxNotesToInject] = ISNULL(@MaxNotesToInject, [MaxNotesToInject]),
        [NoteInjectionStrategy] = ISNULL(@NoteInjectionStrategy, [NoteInjectionStrategy]),
        [InjectExamples] = ISNULL(@InjectExamples, [InjectExamples]),
        [MaxExamplesToInject] = ISNULL(@MaxExamplesToInject, [MaxExamplesToInject]),
        [ExampleInjectionStrategy] = ISNULL(@ExampleInjectionStrategy, [ExampleInjectionStrategy]),
        [IsRestricted] = ISNULL(@IsRestricted, [IsRestricted]),
        [MessageMode] = ISNULL(@MessageMode, [MessageMode]),
        [MaxMessages] = CASE WHEN @MaxMessages_Clear = 1 THEN NULL ELSE ISNULL(@MaxMessages, [MaxMessages]) END,
        [AttachmentStorageProviderID] = CASE WHEN @AttachmentStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentStorageProviderID, [AttachmentStorageProviderID]) END,
        [AttachmentRootPath] = CASE WHEN @AttachmentRootPath_Clear = 1 THEN NULL ELSE ISNULL(@AttachmentRootPath, [AttachmentRootPath]) END,
        [InlineStorageThresholdBytes] = CASE WHEN @InlineStorageThresholdBytes_Clear = 1 THEN NULL ELSE ISNULL(@InlineStorageThresholdBytes, [InlineStorageThresholdBytes]) END,
        [AgentTypePromptParams] = CASE WHEN @AgentTypePromptParams_Clear = 1 THEN NULL ELSE ISNULL(@AgentTypePromptParams, [AgentTypePromptParams]) END,
        [ScopeConfig] = CASE WHEN @ScopeConfig_Clear = 1 THEN NULL ELSE ISNULL(@ScopeConfig, [ScopeConfig]) END,
        [NoteRetentionDays] = CASE WHEN @NoteRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@NoteRetentionDays, [NoteRetentionDays]) END,
        [ExampleRetentionDays] = CASE WHEN @ExampleRetentionDays_Clear = 1 THEN NULL ELSE ISNULL(@ExampleRetentionDays, [ExampleRetentionDays]) END,
        [AutoArchiveEnabled] = ISNULL(@AutoArchiveEnabled, [AutoArchiveEnabled]),
        [RerankerConfiguration] = CASE WHEN @RerankerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@RerankerConfiguration, [RerankerConfiguration]) END,
        [CategoryID] = CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, [CategoryID]) END,
        [AllowEphemeralClientTools] = ISNULL(@AllowEphemeralClientTools, [AllowEphemeralClientTools]),
        [DefaultStorageAccountID] = CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, [DefaultStorageAccountID]) END,
        [SearchScopeAccess] = ISNULL(@SearchScopeAccess, [SearchScopeAccess]),
        [AcceptUnregisteredFiles] = ISNULL(@AcceptUnregisteredFiles, [AcceptUnregisteredFiles]),
        [DefaultCoAgentID] = CASE WHEN @DefaultCoAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultCoAgentID, [DefaultCoAgentID]) END,
        [TypeConfiguration] = CASE WHEN @TypeConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@TypeConfiguration, [TypeConfiguration]) END,
        [AllowMemoryWrite] = ISNULL(@AllowMemoryWrite, [AllowMemoryWrite]),
        [RecordingDefault] = CASE WHEN @RecordingDefault_Clear = 1 THEN NULL ELSE ISNULL(@RecordingDefault, [RecordingDefault]) END,
        [RecordingStorageProviderID] = CASE WHEN @RecordingStorageProviderID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingStorageProviderID, [RecordingStorageProviderID]) END,
        [DefaultMediaCollectionID] = CASE WHEN @DefaultMediaCollectionID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultMediaCollectionID, [DefaultMediaCollectionID]) END,
        [SupportsPlanMode] = ISNULL(@SupportsPlanMode, [SupportsPlanMode]),
        [AcceptsSkills] = ISNULL(@AcceptsSkills, [AcceptsSkills]),
        [SkillActivationMode] = ISNULL(@SkillActivationMode, [SkillActivationMode]),
        [RequirePlanMode] = ISNULL(@RequirePlanMode, [RequirePlanMode]),
        [ContextWindowMaxTokens] = CASE WHEN @ContextWindowMaxTokens_Clear = 1 THEN NULL ELSE ISNULL(@ContextWindowMaxTokens, [ContextWindowMaxTokens]) END,
        [CompactionTriggerPercent] = CASE WHEN @CompactionTriggerPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTriggerPercent, [CompactionTriggerPercent]) END,
        [CompactionTargetPercent] = CASE WHEN @CompactionTargetPercent_Clear = 1 THEN NULL ELSE ISNULL(@CompactionTargetPercent, [CompactionTargetPercent]) END,
        [ConversationSummaryPromptID] = CASE WHEN @ConversationSummaryPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationSummaryPromptID, [ConversationSummaryPromptID]) END,
        [DeclareActionsAsNativeTools] = ISNULL(@DeclareActionsAsNativeTools, [DeclareActionsAsNativeTools]),
        [MaxSubAgentConsultRounds] = CASE WHEN @MaxSubAgentConsultRounds_Clear = 1 THEN NULL ELSE ISNULL(@MaxSubAgentConsultRounds, [MaxSubAgentConsultRounds]) END,
        [Isolation] = ISNULL(@Isolation, [Isolation]),
        [BaseAgentID] = CASE WHEN @BaseAgentID_Clear = 1 THEN NULL ELSE ISNULL(@BaseAgentID, [BaseAgentID]) END,
        [InstantiationMode] = ISNULL(@InstantiationMode, [InstantiationMode]),
        [AdditionalInstructions] = CASE WHEN @AdditionalInstructions_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalInstructions, [AdditionalInstructions]) END,
        [IsPrimaryInstance] = ISNULL(@IsPrimaryInstance, [IsPrimaryInstance]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [AllowInFlightMemorySearch] = ISNULL(@AllowInFlightMemorySearch, [AllowInFlightMemorySearch]),
        [RedactionModeID] = CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, [RedactionModeID]) END,
        [EmailAddress] = CASE WHEN @EmailAddress_Clear = 1 THEN NULL ELSE ISNULL(@EmailAddress, [EmailAddress]) END,
        [PhoneNumber] = CASE WHEN @PhoneNumber_Clear = 1 THEN NULL ELSE ISNULL(@PhoneNumber, [PhoneNumber]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgents] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgents]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgent table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgent]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgent];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgent
ON [${flyway:defaultSchema}].[AIAgent]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgent]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgent] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Agents */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Agents */
-----------------------------------------------------------------

-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: spDeleteAIAgent
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgent
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgent]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgent];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgent]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentAction using cursor to call spUpdateAIAgentAction
    DECLARE @MJAIAgentActions_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_ActionID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_Status nvarchar(15)
    DECLARE @MJAIAgentActions_AgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgentActions_AgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgentActions_AgentID_ResultExpirationTurns int
    DECLARE @MJAIAgentActions_AgentID_ResultExpirationMode nvarchar(20)
    DECLARE @MJAIAgentActions_AgentID_CompactMode nvarchar(20)
    DECLARE @MJAIAgentActions_AgentID_CompactLength int
    DECLARE @MJAIAgentActions_AgentID_CompactPromptID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_DeclareAsNativeTool bit
    DECLARE cascade_update_MJAIAgentActions_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ActionID], [Status], [MinExecutionsPerRun], [MaxExecutionsPerRun], [ResultExpirationTurns], [ResultExpirationMode], [CompactMode], [CompactLength], [CompactPromptID], [DeclareAsNativeTool]
        FROM [${flyway:defaultSchema}].[AIAgentAction]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentActions_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentActions_AgentID_cursor INTO @MJAIAgentActions_AgentIDID, @MJAIAgentActions_AgentID_AgentID, @MJAIAgentActions_AgentID_ActionID, @MJAIAgentActions_AgentID_Status, @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @MJAIAgentActions_AgentID_ResultExpirationTurns, @MJAIAgentActions_AgentID_ResultExpirationMode, @MJAIAgentActions_AgentID_CompactMode, @MJAIAgentActions_AgentID_CompactLength, @MJAIAgentActions_AgentID_CompactPromptID, @MJAIAgentActions_AgentID_DeclareAsNativeTool

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentActions_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentAction] @ID = @MJAIAgentActions_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentActions_AgentID_AgentID, @ActionID = @MJAIAgentActions_AgentID_ActionID, @Status = @MJAIAgentActions_AgentID_Status, @MinExecutionsPerRun = @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @ResultExpirationTurns = @MJAIAgentActions_AgentID_ResultExpirationTurns, @ResultExpirationMode = @MJAIAgentActions_AgentID_ResultExpirationMode, @CompactMode = @MJAIAgentActions_AgentID_CompactMode, @CompactLength = @MJAIAgentActions_AgentID_CompactLength, @CompactPromptID = @MJAIAgentActions_AgentID_CompactPromptID, @DeclareAsNativeTool = @MJAIAgentActions_AgentID_DeclareAsNativeTool

        FETCH NEXT FROM cascade_update_MJAIAgentActions_AgentID_cursor INTO @MJAIAgentActions_AgentIDID, @MJAIAgentActions_AgentID_AgentID, @MJAIAgentActions_AgentID_ActionID, @MJAIAgentActions_AgentID_Status, @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @MJAIAgentActions_AgentID_ResultExpirationTurns, @MJAIAgentActions_AgentID_ResultExpirationMode, @MJAIAgentActions_AgentID_CompactMode, @MJAIAgentActions_AgentID_CompactLength, @MJAIAgentActions_AgentID_CompactPromptID, @MJAIAgentActions_AgentID_DeclareAsNativeTool
    END

    CLOSE cascade_update_MJAIAgentActions_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentActions_AgentID_cursor
    
    -- Cascade delete from AIAgentArtifactType using cursor to call spDeleteAIAgentArtifactType
    DECLARE @MJAIAgentArtifactTypes_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentArtifactType]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor INTO @MJAIAgentArtifactTypes_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentArtifactType] @ID = @MJAIAgentArtifactTypes_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor INTO @MJAIAgentArtifactTypes_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    
    -- Cascade delete from AIAgentClientTool using cursor to call spDeleteAIAgentClientTool
    DECLARE @MJAIAgentClientTools_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentClientTools_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentClientTool]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentClientTools_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentClientTools_AgentID_cursor INTO @MJAIAgentClientTools_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentClientTool] @ID = @MJAIAgentClientTools_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentClientTools_AgentID_cursor INTO @MJAIAgentClientTools_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentClientTools_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentClientTools_AgentID_cursor
    
    -- Cascade delete from AIAgentCoAgent using cursor to call spDeleteAIAgentCoAgent
    DECLARE @MJAIAgentCoAgents_CoAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentCoAgent]
        WHERE [CoAgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor INTO @MJAIAgentCoAgents_CoAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentCoAgent] @ID = @MJAIAgentCoAgents_CoAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor INTO @MJAIAgentCoAgents_CoAgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    
    -- Cascade update on AIAgentCoAgent using cursor to call spUpdateAIAgentCoAgent
    DECLARE @MJAIAgentCoAgents_TargetAgentIDID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_CoAgentID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_TargetAgentID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Type nvarchar(30)
    DECLARE @MJAIAgentCoAgents_TargetAgentID_IsDefault bit
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Sequence int
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Status nvarchar(20)
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Configuration nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor CURSOR FOR
        SELECT [ID], [CoAgentID], [TargetAgentID], [TargetAgentTypeID], [Type], [IsDefault], [Sequence], [Status], [Configuration]
        FROM [${flyway:defaultSchema}].[AIAgentCoAgent]
        WHERE [TargetAgentID] = @ID

    OPEN cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor INTO @MJAIAgentCoAgents_TargetAgentIDID, @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @MJAIAgentCoAgents_TargetAgentID_Type, @MJAIAgentCoAgents_TargetAgentID_IsDefault, @MJAIAgentCoAgents_TargetAgentID_Sequence, @MJAIAgentCoAgents_TargetAgentID_Status, @MJAIAgentCoAgents_TargetAgentID_Configuration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentCoAgents_TargetAgentID_TargetAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentCoAgent] @ID = @MJAIAgentCoAgents_TargetAgentIDID, @CoAgentID = @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @TargetAgentID_Clear = 1, @TargetAgentID = @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @TargetAgentTypeID = @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @Type = @MJAIAgentCoAgents_TargetAgentID_Type, @IsDefault = @MJAIAgentCoAgents_TargetAgentID_IsDefault, @Sequence = @MJAIAgentCoAgents_TargetAgentID_Sequence, @Status = @MJAIAgentCoAgents_TargetAgentID_Status, @Configuration = @MJAIAgentCoAgents_TargetAgentID_Configuration

        FETCH NEXT FROM cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor INTO @MJAIAgentCoAgents_TargetAgentIDID, @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @MJAIAgentCoAgents_TargetAgentID_Type, @MJAIAgentCoAgents_TargetAgentID_IsDefault, @MJAIAgentCoAgents_TargetAgentID_Sequence, @MJAIAgentCoAgents_TargetAgentID_Status, @MJAIAgentCoAgents_TargetAgentID_Configuration
    END

    CLOSE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    
    -- Cascade delete from AIAgentConfiguration using cursor to call spDeleteAIAgentConfiguration
    DECLARE @MJAIAgentConfigurations_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentConfigurations_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentConfiguration]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentConfigurations_AgentID_cursor INTO @MJAIAgentConfigurations_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentConfiguration] @ID = @MJAIAgentConfigurations_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentConfigurations_AgentID_cursor INTO @MJAIAgentConfigurations_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    
    -- Cascade delete from AIAgentCredential using cursor to call spDeleteAIAgentCredential
    DECLARE @MJAIAgentCredentials_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentCredentials_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentCredential]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentCredentials_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentCredentials_AgentID_cursor INTO @MJAIAgentCredentials_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentCredential] @ID = @MJAIAgentCredentials_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentCredentials_AgentID_cursor INTO @MJAIAgentCredentials_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentCredentials_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentCredentials_AgentID_cursor
    
    -- Cascade delete from AIAgentDataSource using cursor to call spDeleteAIAgentDataSource
    DECLARE @MJAIAgentDataSources_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentDataSources_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentDataSource]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentDataSources_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentDataSources_AgentID_cursor INTO @MJAIAgentDataSources_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentDataSource] @ID = @MJAIAgentDataSources_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentDataSources_AgentID_cursor INTO @MJAIAgentDataSources_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentDataSources_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentDataSources_AgentID_cursor
    
    -- Cascade delete from AIAgentExample using cursor to call spDeleteAIAgentExample
    DECLARE @MJAIAgentExamples_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentExamples_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentExamples_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentExamples_AgentID_cursor INTO @MJAIAgentExamples_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentExample] @ID = @MJAIAgentExamples_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentExamples_AgentID_cursor INTO @MJAIAgentExamples_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentExamples_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentExamples_AgentID_cursor
    
    -- Cascade update on AIAgentLearningCycleProposal using cursor to call spUpdateAIAgentLearningCycleProposal
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_UserID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID nvarchar(450)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Title nvarchar(255)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Claim nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash nvarchar(64)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier bit
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed bit
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey nvarchar(200)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric nvarchar(100)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Status nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID nvarchar(450)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor CURSOR FOR
        SELECT [ID], [LearningCycleID], [TargetAgentID], [CompanyID], [UserID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ProposalType], [SamplerStrategy], [Title], [Claim], [TestablePrediction], [ProposedPayload], [ClaimHash], [SourceTrustCeiling], [DistinctUserCount], [GeneratorMetadata], [CrossModelAgreementCount], [IsSingleModelOutlier], [GateProbability], [FalsifierVerdict], [FalsifierCritique], [VerificationMethod], [ReplayTrialsCount], [ReplayWinsCount], [ReplayLossesCount], [ReplayWinDelta], [QueryCheckPassed], [VerificationEvidence], [ProblemKey], [ProblemSummary], [Rationale], [PredictedEffect], [ObservedEffect], [EffectMetric], [EvaluationContext], [SupersedesProposalID], [ImpactLevel], [ImpactInputs], [ConfidenceScore], [ConfidenceInputs], [PromotionRoute], [ReviewByDate], [ReviewBrief], [ProposingModelID], [AIReviewerModelID], [AIReviewerDecision], [AIReviewerRationale], [AIReviewerConfidence], [AIReviewedAt], [HumanOverruleReason], [Status], [ApprovalRequestID], [AppliedNoteID], [AppliedSkillID], [AppliedGraphConceptID], [AppliedGraphEdgeID], [AppliedEntityID], [AppliedRecordID], [AppliedAt], [AIReviewAttemptCount], [AIReviewState], [AIReviewLastError]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [TargetAgentID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor INTO @MJAIAgentLearningCycleProposals_TargetAgentIDID, @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycleProposal] @ID = @MJAIAgentLearningCycleProposals_TargetAgentIDID, @LearningCycleID = @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @TargetAgentID_Clear = 1, @TargetAgentID = @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @CompanyID = @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @UserID = @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @PrimaryScopeEntityID = @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @ProposalType = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @SamplerStrategy = @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @Title = @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @Claim = @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @TestablePrediction = @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @ProposedPayload = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @ClaimHash = @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @SourceTrustCeiling = @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @DistinctUserCount = @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @GeneratorMetadata = @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @CrossModelAgreementCount = @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @IsSingleModelOutlier = @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @GateProbability = @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @FalsifierVerdict = @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @FalsifierCritique = @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @VerificationMethod = @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @ReplayTrialsCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @ReplayWinsCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @ReplayLossesCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @ReplayWinDelta = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @QueryCheckPassed = @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @VerificationEvidence = @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @ProblemKey = @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @ProblemSummary = @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @Rationale = @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @PredictedEffect = @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @ObservedEffect = @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @EffectMetric = @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @EvaluationContext = @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @SupersedesProposalID = @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @ImpactLevel = @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @ImpactInputs = @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @ConfidenceScore = @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @ConfidenceInputs = @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @PromotionRoute = @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @ReviewByDate = @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @ReviewBrief = @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @ProposingModelID = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @AIReviewerModelID = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @AIReviewerDecision = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @AIReviewerRationale = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @AIReviewerConfidence = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @AIReviewedAt = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @HumanOverruleReason = @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @Status = @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @ApprovalRequestID = @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @AppliedNoteID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @AppliedSkillID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @AppliedGraphConceptID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @AppliedGraphEdgeID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @AppliedEntityID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @AppliedRecordID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @AppliedAt = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @AIReviewAttemptCount = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @AIReviewState = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @AIReviewLastError = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor INTO @MJAIAgentLearningCycleProposals_TargetAgentIDID, @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError
    END

    CLOSE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    
    -- Cascade delete from AIAgentLearningCycle using cursor to call spDeleteAIAgentLearningCycle
    DECLARE @MJAIAgentLearningCycles_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycle]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentLearningCycles_AgentID_cursor INTO @MJAIAgentLearningCycles_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentLearningCycle] @ID = @MJAIAgentLearningCycles_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentLearningCycles_AgentID_cursor INTO @MJAIAgentLearningCycles_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    
    -- Cascade delete from AIAgentModality using cursor to call spDeleteAIAgentModality
    DECLARE @MJAIAgentModalities_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentModalities_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentModality]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentModalities_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentModalities_AgentID_cursor INTO @MJAIAgentModalities_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentModality] @ID = @MJAIAgentModalities_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentModalities_AgentID_cursor INTO @MJAIAgentModalities_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentModalities_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentModalities_AgentID_cursor
    
    -- Cascade update on AIAgentModel using cursor to call spUpdateAIAgentModel
    DECLARE @MJAIAgentModels_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_ModelID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_Active bit
    DECLARE @MJAIAgentModels_AgentID_Priority int
    DECLARE cascade_update_MJAIAgentModels_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ModelID], [Active], [Priority]
        FROM [${flyway:defaultSchema}].[AIAgentModel]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentModels_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentModels_AgentID_cursor INTO @MJAIAgentModels_AgentIDID, @MJAIAgentModels_AgentID_AgentID, @MJAIAgentModels_AgentID_ModelID, @MJAIAgentModels_AgentID_Active, @MJAIAgentModels_AgentID_Priority

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentModels_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentModel] @ID = @MJAIAgentModels_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentModels_AgentID_AgentID, @ModelID = @MJAIAgentModels_AgentID_ModelID, @Active = @MJAIAgentModels_AgentID_Active, @Priority = @MJAIAgentModels_AgentID_Priority

        FETCH NEXT FROM cascade_update_MJAIAgentModels_AgentID_cursor INTO @MJAIAgentModels_AgentIDID, @MJAIAgentModels_AgentID_AgentID, @MJAIAgentModels_AgentID_ModelID, @MJAIAgentModels_AgentID_Active, @MJAIAgentModels_AgentID_Priority
    END

    CLOSE cascade_update_MJAIAgentModels_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentModels_AgentID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_AgentID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_AgentID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_AccessCount int
    DECLARE @MJAIAgentNotes_AgentID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_AgentID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_AgentID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_AgentID_IsCanonical bit
    DECLARE @MJAIAgentNotes_AgentID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentNotes_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_AgentID_cursor INTO @MJAIAgentNotes_AgentIDID, @MJAIAgentNotes_AgentID_AgentID, @MJAIAgentNotes_AgentID_AgentNoteTypeID, @MJAIAgentNotes_AgentID_Note, @MJAIAgentNotes_AgentID_UserID, @MJAIAgentNotes_AgentID_Type, @MJAIAgentNotes_AgentID_IsAutoGenerated, @MJAIAgentNotes_AgentID_Comments, @MJAIAgentNotes_AgentID_Status, @MJAIAgentNotes_AgentID_SourceConversationID, @MJAIAgentNotes_AgentID_SourceConversationDetailID, @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @MJAIAgentNotes_AgentID_CompanyID, @MJAIAgentNotes_AgentID_EmbeddingVector, @MJAIAgentNotes_AgentID_EmbeddingModelID, @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @MJAIAgentNotes_AgentID_SecondaryScopes, @MJAIAgentNotes_AgentID_LastAccessedAt, @MJAIAgentNotes_AgentID_AccessCount, @MJAIAgentNotes_AgentID_ExpiresAt, @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @MJAIAgentNotes_AgentID_ConsolidationCount, @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @MJAIAgentNotes_AgentID_ProtectionTier, @MJAIAgentNotes_AgentID_ImportanceScore, @MJAIAgentNotes_AgentID_AuthorType, @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @MJAIAgentNotes_AgentID_IsCanonical, @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @MJAIAgentNotes_AgentID_CanonApprovedAt, @MJAIAgentNotes_AgentID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentNotes_AgentID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_AgentID_AgentNoteTypeID, @Note = @MJAIAgentNotes_AgentID_Note, @UserID = @MJAIAgentNotes_AgentID_UserID, @Type = @MJAIAgentNotes_AgentID_Type, @IsAutoGenerated = @MJAIAgentNotes_AgentID_IsAutoGenerated, @Comments = @MJAIAgentNotes_AgentID_Comments, @Status = @MJAIAgentNotes_AgentID_Status, @SourceConversationID = @MJAIAgentNotes_AgentID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentNotes_AgentID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_AgentID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_AgentID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_AgentID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_AgentID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_AgentID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_AgentID_AccessCount, @ExpiresAt = @MJAIAgentNotes_AgentID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_AgentID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_AgentID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_AgentID_ImportanceScore, @AuthorType = @MJAIAgentNotes_AgentID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_AgentID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_AgentID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_AgentID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_AgentID_cursor INTO @MJAIAgentNotes_AgentIDID, @MJAIAgentNotes_AgentID_AgentID, @MJAIAgentNotes_AgentID_AgentNoteTypeID, @MJAIAgentNotes_AgentID_Note, @MJAIAgentNotes_AgentID_UserID, @MJAIAgentNotes_AgentID_Type, @MJAIAgentNotes_AgentID_IsAutoGenerated, @MJAIAgentNotes_AgentID_Comments, @MJAIAgentNotes_AgentID_Status, @MJAIAgentNotes_AgentID_SourceConversationID, @MJAIAgentNotes_AgentID_SourceConversationDetailID, @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @MJAIAgentNotes_AgentID_CompanyID, @MJAIAgentNotes_AgentID_EmbeddingVector, @MJAIAgentNotes_AgentID_EmbeddingModelID, @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @MJAIAgentNotes_AgentID_SecondaryScopes, @MJAIAgentNotes_AgentID_LastAccessedAt, @MJAIAgentNotes_AgentID_AccessCount, @MJAIAgentNotes_AgentID_ExpiresAt, @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @MJAIAgentNotes_AgentID_ConsolidationCount, @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @MJAIAgentNotes_AgentID_ProtectionTier, @MJAIAgentNotes_AgentID_ImportanceScore, @MJAIAgentNotes_AgentID_AuthorType, @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @MJAIAgentNotes_AgentID_IsCanonical, @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @MJAIAgentNotes_AgentID_CanonApprovedAt, @MJAIAgentNotes_AgentID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_AgentID_cursor
    
    -- Cascade delete from AIAgentPermission using cursor to call spDeleteAIAgentPermission
    DECLARE @MJAIAgentPermissions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPermissions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPermission]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPermissions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPermissions_AgentID_cursor INTO @MJAIAgentPermissions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPermission] @ID = @MJAIAgentPermissions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPermissions_AgentID_cursor INTO @MJAIAgentPermissions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPermissions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPermissions_AgentID_cursor
    
    -- Cascade delete from AIAgentPersona using cursor to call spDeleteAIAgentPersona
    DECLARE @MJAIAgentPersonas_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPersonas_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPersona]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPersonas_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPersonas_AgentID_cursor INTO @MJAIAgentPersonas_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPersona] @ID = @MJAIAgentPersonas_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPersonas_AgentID_cursor INTO @MJAIAgentPersonas_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPersonas_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPersonas_AgentID_cursor
    
    -- Cascade delete from AIAgentPrompt using cursor to call spDeleteAIAgentPrompt
    DECLARE @MJAIAgentPrompts_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPrompts_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPrompt]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPrompts_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_AgentID_cursor INTO @MJAIAgentPrompts_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPrompt] @ID = @MJAIAgentPrompts_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_AgentID_cursor INTO @MJAIAgentPrompts_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPrompts_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPrompts_AgentID_cursor
    
    -- Cascade delete from AIAgentRelationship using cursor to call spDeleteAIAgentRelationship
    DECLARE @MJAIAgentRelationships_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRelationships_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRelationship]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRelationships_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_AgentID_cursor INTO @MJAIAgentRelationships_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRelationship] @ID = @MJAIAgentRelationships_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_AgentID_cursor INTO @MJAIAgentRelationships_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRelationships_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRelationships_AgentID_cursor
    
    -- Cascade delete from AIAgentRelationship using cursor to call spDeleteAIAgentRelationship
    DECLARE @MJAIAgentRelationships_SubAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRelationship]
        WHERE [SubAgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_SubAgentID_cursor INTO @MJAIAgentRelationships_SubAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRelationship] @ID = @MJAIAgentRelationships_SubAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_SubAgentID_cursor INTO @MJAIAgentRelationships_SubAgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    
    -- Cascade delete from AIAgentRequest using cursor to call spDeleteAIAgentRequest
    DECLARE @MJAIAgentRequests_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRequests_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRequests_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRequests_AgentID_cursor INTO @MJAIAgentRequests_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRequest] @ID = @MJAIAgentRequests_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRequests_AgentID_cursor INTO @MJAIAgentRequests_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRequests_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRequests_AgentID_cursor
    
    -- Cascade delete from AIAgentRhythmTemplate using cursor to call spDeleteAIAgentRhythmTemplate
    DECLARE @MJAIAgentRhythmTemplates_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRhythmTemplate]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor INTO @MJAIAgentRhythmTemplates_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRhythmTemplate] @ID = @MJAIAgentRhythmTemplates_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor INTO @MJAIAgentRhythmTemplates_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    
    -- Cascade delete from AIAgentRubric using cursor to call spDeleteAIAgentRubric
    DECLARE @MJAIAgentRubrics_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRubrics_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRubric]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRubrics_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRubrics_AgentID_cursor INTO @MJAIAgentRubrics_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRubric] @ID = @MJAIAgentRubrics_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRubrics_AgentID_cursor INTO @MJAIAgentRubrics_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRubrics_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRubrics_AgentID_cursor
    
    -- Cascade delete from AIAgentRun using cursor to call spDeleteAIAgentRun
    DECLARE @MJAIAgentRuns_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRuns_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRuns_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRuns_AgentID_cursor INTO @MJAIAgentRuns_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRun] @ID = @MJAIAgentRuns_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRuns_AgentID_cursor INTO @MJAIAgentRuns_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRuns_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRuns_AgentID_cursor
    
    -- Cascade delete from AIAgentSearchScope using cursor to call spDeleteAIAgentSearchScope
    DECLARE @MJAIAgentSearchScopes_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSearchScope]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSearchScopes_AgentID_cursor INTO @MJAIAgentSearchScopes_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSearchScope] @ID = @MJAIAgentSearchScopes_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSearchScopes_AgentID_cursor INTO @MJAIAgentSearchScopes_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    
    -- Cascade delete from AIAgentSession using cursor to call spDeleteAIAgentSession
    DECLARE @MJAIAgentSessions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSessions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSession]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSessions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSessions_AgentID_cursor INTO @MJAIAgentSessions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSession] @ID = @MJAIAgentSessions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSessions_AgentID_cursor INTO @MJAIAgentSessions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSessions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSessions_AgentID_cursor
    
    -- Cascade delete from AIAgentSkill using cursor to call spDeleteAIAgentSkill
    DECLARE @MJAIAgentSkills_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSkills_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSkill]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSkills_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSkills_AgentID_cursor INTO @MJAIAgentSkills_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSkill] @ID = @MJAIAgentSkills_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSkills_AgentID_cursor INTO @MJAIAgentSkills_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSkills_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSkills_AgentID_cursor
    
    -- Cascade delete from AIAgentStep using cursor to call spDeleteAIAgentStep
    DECLARE @MJAIAgentSteps_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSteps_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentStep]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSteps_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSteps_AgentID_cursor INTO @MJAIAgentSteps_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentStep] @ID = @MJAIAgentSteps_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSteps_AgentID_cursor INTO @MJAIAgentSteps_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSteps_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSteps_AgentID_cursor
    
    -- Cascade update on AIAgentStep using cursor to call spUpdateAIAgentStep
    DECLARE @MJAIAgentSteps_SubAgentIDID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_Name nvarchar(255)
    DECLARE @MJAIAgentSteps_SubAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_StepType nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_StartingStep bit
    DECLARE @MJAIAgentSteps_SubAgentID_TimeoutSeconds int
    DECLARE @MJAIAgentSteps_SubAgentID_RetryCount int
    DECLARE @MJAIAgentSteps_SubAgentID_OnErrorBehavior nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_ActionID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_SubAgentID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_PromptID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_ActionOutputMapping nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_PositionX int
    DECLARE @MJAIAgentSteps_SubAgentID_PositionY int
    DECLARE @MJAIAgentSteps_SubAgentID_Width int
    DECLARE @MJAIAgentSteps_SubAgentID_Height int
    DECLARE @MJAIAgentSteps_SubAgentID_Status nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_ActionInputMapping nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_LoopBodyType nvarchar(50)
    DECLARE @MJAIAgentSteps_SubAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_StepTypeID uniqueidentifier
    DECLARE cascade_update_MJAIAgentSteps_SubAgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [Name], [Description], [StepType], [StartingStep], [TimeoutSeconds], [RetryCount], [OnErrorBehavior], [ActionID], [SubAgentID], [PromptID], [ActionOutputMapping], [PositionX], [PositionY], [Width], [Height], [Status], [ActionInputMapping], [LoopBodyType], [Configuration], [StepTypeID]
        FROM [${flyway:defaultSchema}].[AIAgentStep]
        WHERE [SubAgentID] = @ID

    OPEN cascade_update_MJAIAgentSteps_SubAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentSteps_SubAgentID_cursor INTO @MJAIAgentSteps_SubAgentIDID, @MJAIAgentSteps_SubAgentID_AgentID, @MJAIAgentSteps_SubAgentID_Name, @MJAIAgentSteps_SubAgentID_Description, @MJAIAgentSteps_SubAgentID_StepType, @MJAIAgentSteps_SubAgentID_StartingStep, @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @MJAIAgentSteps_SubAgentID_RetryCount, @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @MJAIAgentSteps_SubAgentID_ActionID, @MJAIAgentSteps_SubAgentID_SubAgentID, @MJAIAgentSteps_SubAgentID_PromptID, @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @MJAIAgentSteps_SubAgentID_PositionX, @MJAIAgentSteps_SubAgentID_PositionY, @MJAIAgentSteps_SubAgentID_Width, @MJAIAgentSteps_SubAgentID_Height, @MJAIAgentSteps_SubAgentID_Status, @MJAIAgentSteps_SubAgentID_ActionInputMapping, @MJAIAgentSteps_SubAgentID_LoopBodyType, @MJAIAgentSteps_SubAgentID_Configuration, @MJAIAgentSteps_SubAgentID_StepTypeID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentSteps_SubAgentID_SubAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentStep] @ID = @MJAIAgentSteps_SubAgentIDID, @AgentID = @MJAIAgentSteps_SubAgentID_AgentID, @Name = @MJAIAgentSteps_SubAgentID_Name, @Description = @MJAIAgentSteps_SubAgentID_Description, @StepType = @MJAIAgentSteps_SubAgentID_StepType, @StartingStep = @MJAIAgentSteps_SubAgentID_StartingStep, @TimeoutSeconds = @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @RetryCount = @MJAIAgentSteps_SubAgentID_RetryCount, @OnErrorBehavior = @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @ActionID = @MJAIAgentSteps_SubAgentID_ActionID, @SubAgentID_Clear = 1, @SubAgentID = @MJAIAgentSteps_SubAgentID_SubAgentID, @PromptID = @MJAIAgentSteps_SubAgentID_PromptID, @ActionOutputMapping = @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @PositionX = @MJAIAgentSteps_SubAgentID_PositionX, @PositionY = @MJAIAgentSteps_SubAgentID_PositionY, @Width = @MJAIAgentSteps_SubAgentID_Width, @Height = @MJAIAgentSteps_SubAgentID_Height, @Status = @MJAIAgentSteps_SubAgentID_Status, @ActionInputMapping = @MJAIAgentSteps_SubAgentID_ActionInputMapping, @LoopBodyType = @MJAIAgentSteps_SubAgentID_LoopBodyType, @Configuration = @MJAIAgentSteps_SubAgentID_Configuration, @StepTypeID = @MJAIAgentSteps_SubAgentID_StepTypeID

        FETCH NEXT FROM cascade_update_MJAIAgentSteps_SubAgentID_cursor INTO @MJAIAgentSteps_SubAgentIDID, @MJAIAgentSteps_SubAgentID_AgentID, @MJAIAgentSteps_SubAgentID_Name, @MJAIAgentSteps_SubAgentID_Description, @MJAIAgentSteps_SubAgentID_StepType, @MJAIAgentSteps_SubAgentID_StartingStep, @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @MJAIAgentSteps_SubAgentID_RetryCount, @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @MJAIAgentSteps_SubAgentID_ActionID, @MJAIAgentSteps_SubAgentID_SubAgentID, @MJAIAgentSteps_SubAgentID_PromptID, @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @MJAIAgentSteps_SubAgentID_PositionX, @MJAIAgentSteps_SubAgentID_PositionY, @MJAIAgentSteps_SubAgentID_Width, @MJAIAgentSteps_SubAgentID_Height, @MJAIAgentSteps_SubAgentID_Status, @MJAIAgentSteps_SubAgentID_ActionInputMapping, @MJAIAgentSteps_SubAgentID_LoopBodyType, @MJAIAgentSteps_SubAgentID_Configuration, @MJAIAgentSteps_SubAgentID_StepTypeID
    END

    CLOSE cascade_update_MJAIAgentSteps_SubAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentSteps_SubAgentID_cursor
    
    -- Cascade delete from AIAgentSuggestion using cursor to call spDeleteAIAgentSuggestion
    DECLARE @MJAIAgentSuggestions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSuggestions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSuggestion]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSuggestions_AgentID_cursor INTO @MJAIAgentSuggestions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] @ID = @MJAIAgentSuggestions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSuggestions_AgentID_cursor INTO @MJAIAgentSuggestions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    
    -- Cascade delete from AIAgentUserPolicy using cursor to call spDeleteAIAgentUserPolicy
    DECLARE @MJAIAgentUserPolicies_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentUserPolicy]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentUserPolicies_AgentID_cursor INTO @MJAIAgentUserPolicies_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] @ID = @MJAIAgentUserPolicies_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentUserPolicies_AgentID_cursor INTO @MJAIAgentUserPolicies_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_ParentIDID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_Name nvarchar(255)
    DECLARE @MJAIAgents_ParentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_ExposeAsAction bit
    DECLARE @MJAIAgents_ParentID_ExecutionOrder int
    DECLARE @MJAIAgents_ParentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_EnableContextCompression bit
    DECLARE @MJAIAgents_ParentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_ParentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_ParentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_Status nvarchar(20)
    DECLARE @MJAIAgents_ParentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_ParentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_ParentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_ParentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_ParentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_ParentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_ParentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_ParentID_MaxTimePerRun int
    DECLARE @MJAIAgents_ParentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_ParentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_ParentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_ParentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_ParentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_ParentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_InjectNotes bit
    DECLARE @MJAIAgents_ParentID_MaxNotesToInject int
    DECLARE @MJAIAgents_ParentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_ParentID_InjectExamples bit
    DECLARE @MJAIAgents_ParentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_ParentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_ParentID_IsRestricted bit
    DECLARE @MJAIAgents_ParentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_ParentID_MaxMessages int
    DECLARE @MJAIAgents_ParentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_ParentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_ParentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_NoteRetentionDays int
    DECLARE @MJAIAgents_ParentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_ParentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_ParentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_ParentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_ParentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_ParentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_ParentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_ParentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_ParentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_ParentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_RequirePlanMode bit
    DECLARE @MJAIAgents_ParentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_ParentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_ParentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_ParentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_ParentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_ParentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_ParentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_ParentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_AllowInFlightMemorySearch bit
    DECLARE @MJAIAgents_ParentID_RedactionModeID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_EmailAddress nvarchar(320)
    DECLARE @MJAIAgents_ParentID_PhoneNumber nvarchar(40)
    DECLARE cascade_update_MJAIAgents_ParentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch], [RedactionModeID], [EmailAddress], [PhoneNumber]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJAIAgents_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_ParentID_cursor INTO @MJAIAgents_ParentIDID, @MJAIAgents_ParentID_Name, @MJAIAgents_ParentID_Description, @MJAIAgents_ParentID_LogoURL, @MJAIAgents_ParentID_ParentID, @MJAIAgents_ParentID_ExposeAsAction, @MJAIAgents_ParentID_ExecutionOrder, @MJAIAgents_ParentID_ExecutionMode, @MJAIAgents_ParentID_EnableContextCompression, @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @MJAIAgents_ParentID_ContextCompressionPromptID, @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @MJAIAgents_ParentID_TypeID, @MJAIAgents_ParentID_Status, @MJAIAgents_ParentID_DriverClass, @MJAIAgents_ParentID_IconClass, @MJAIAgents_ParentID_ModelSelectionMode, @MJAIAgents_ParentID_PayloadDownstreamPaths, @MJAIAgents_ParentID_PayloadUpstreamPaths, @MJAIAgents_ParentID_PayloadSelfReadPaths, @MJAIAgents_ParentID_PayloadSelfWritePaths, @MJAIAgents_ParentID_PayloadScope, @MJAIAgents_ParentID_FinalPayloadValidation, @MJAIAgents_ParentID_FinalPayloadValidationMode, @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MJAIAgents_ParentID_MaxCostPerRun, @MJAIAgents_ParentID_MaxTokensPerRun, @MJAIAgents_ParentID_MaxIterationsPerRun, @MJAIAgents_ParentID_MaxTimePerRun, @MJAIAgents_ParentID_MinExecutionsPerRun, @MJAIAgents_ParentID_MaxExecutionsPerRun, @MJAIAgents_ParentID_StartingPayloadValidation, @MJAIAgents_ParentID_StartingPayloadValidationMode, @MJAIAgents_ParentID_DefaultPromptEffortLevel, @MJAIAgents_ParentID_ChatHandlingOption, @MJAIAgents_ParentID_DefaultArtifactTypeID, @MJAIAgents_ParentID_OwnerUserID, @MJAIAgents_ParentID_InvocationMode, @MJAIAgents_ParentID_ArtifactCreationMode, @MJAIAgents_ParentID_FunctionalRequirements, @MJAIAgents_ParentID_TechnicalDesign, @MJAIAgents_ParentID_InjectNotes, @MJAIAgents_ParentID_MaxNotesToInject, @MJAIAgents_ParentID_NoteInjectionStrategy, @MJAIAgents_ParentID_InjectExamples, @MJAIAgents_ParentID_MaxExamplesToInject, @MJAIAgents_ParentID_ExampleInjectionStrategy, @MJAIAgents_ParentID_IsRestricted, @MJAIAgents_ParentID_MessageMode, @MJAIAgents_ParentID_MaxMessages, @MJAIAgents_ParentID_AttachmentStorageProviderID, @MJAIAgents_ParentID_AttachmentRootPath, @MJAIAgents_ParentID_InlineStorageThresholdBytes, @MJAIAgents_ParentID_AgentTypePromptParams, @MJAIAgents_ParentID_ScopeConfig, @MJAIAgents_ParentID_NoteRetentionDays, @MJAIAgents_ParentID_ExampleRetentionDays, @MJAIAgents_ParentID_AutoArchiveEnabled, @MJAIAgents_ParentID_RerankerConfiguration, @MJAIAgents_ParentID_CategoryID, @MJAIAgents_ParentID_AllowEphemeralClientTools, @MJAIAgents_ParentID_DefaultStorageAccountID, @MJAIAgents_ParentID_SearchScopeAccess, @MJAIAgents_ParentID_AcceptUnregisteredFiles, @MJAIAgents_ParentID_DefaultCoAgentID, @MJAIAgents_ParentID_TypeConfiguration, @MJAIAgents_ParentID_AllowMemoryWrite, @MJAIAgents_ParentID_RecordingDefault, @MJAIAgents_ParentID_RecordingStorageProviderID, @MJAIAgents_ParentID_DefaultMediaCollectionID, @MJAIAgents_ParentID_SupportsPlanMode, @MJAIAgents_ParentID_AcceptsSkills, @MJAIAgents_ParentID_SkillActivationMode, @MJAIAgents_ParentID_RequirePlanMode, @MJAIAgents_ParentID_ContextWindowMaxTokens, @MJAIAgents_ParentID_CompactionTriggerPercent, @MJAIAgents_ParentID_CompactionTargetPercent, @MJAIAgents_ParentID_ConversationSummaryPromptID, @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @MJAIAgents_ParentID_Isolation, @MJAIAgents_ParentID_BaseAgentID, @MJAIAgents_ParentID_InstantiationMode, @MJAIAgents_ParentID_AdditionalInstructions, @MJAIAgents_ParentID_IsPrimaryInstance, @MJAIAgents_ParentID_Configuration, @MJAIAgents_ParentID_AllowInFlightMemorySearch, @MJAIAgents_ParentID_RedactionModeID, @MJAIAgents_ParentID_EmailAddress, @MJAIAgents_ParentID_PhoneNumber

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_ParentIDID, @Name = @MJAIAgents_ParentID_Name, @Description = @MJAIAgents_ParentID_Description, @LogoURL = @MJAIAgents_ParentID_LogoURL, @ParentID_Clear = 1, @ParentID = @MJAIAgents_ParentID_ParentID, @ExposeAsAction = @MJAIAgents_ParentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_ParentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_ParentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_ParentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_ParentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_ParentID_TypeID, @Status = @MJAIAgents_ParentID_Status, @DriverClass = @MJAIAgents_ParentID_DriverClass, @IconClass = @MJAIAgents_ParentID_IconClass, @ModelSelectionMode = @MJAIAgents_ParentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_ParentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_ParentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_ParentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_ParentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_ParentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_ParentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_ParentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_ParentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_ParentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_ParentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_ParentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_ParentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_ParentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_ParentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_ParentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_ParentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_ParentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_ParentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_ParentID_OwnerUserID, @InvocationMode = @MJAIAgents_ParentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_ParentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_ParentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_ParentID_TechnicalDesign, @InjectNotes = @MJAIAgents_ParentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_ParentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_ParentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_ParentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_ParentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_ParentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_ParentID_IsRestricted, @MessageMode = @MJAIAgents_ParentID_MessageMode, @MaxMessages = @MJAIAgents_ParentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_ParentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_ParentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_ParentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_ParentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_ParentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_ParentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_ParentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_ParentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_ParentID_RerankerConfiguration, @CategoryID = @MJAIAgents_ParentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_ParentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_ParentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_ParentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_ParentID_AcceptUnregisteredFiles, @DefaultCoAgentID = @MJAIAgents_ParentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_ParentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_ParentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_ParentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_ParentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_ParentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_ParentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_ParentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_ParentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_ParentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_ParentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_ParentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_ParentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_ParentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_ParentID_Isolation, @BaseAgentID = @MJAIAgents_ParentID_BaseAgentID, @InstantiationMode = @MJAIAgents_ParentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_ParentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_ParentID_IsPrimaryInstance, @Configuration = @MJAIAgents_ParentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_ParentID_AllowInFlightMemorySearch, @RedactionModeID = @MJAIAgents_ParentID_RedactionModeID, @EmailAddress = @MJAIAgents_ParentID_EmailAddress, @PhoneNumber = @MJAIAgents_ParentID_PhoneNumber

        FETCH NEXT FROM cascade_update_MJAIAgents_ParentID_cursor INTO @MJAIAgents_ParentIDID, @MJAIAgents_ParentID_Name, @MJAIAgents_ParentID_Description, @MJAIAgents_ParentID_LogoURL, @MJAIAgents_ParentID_ParentID, @MJAIAgents_ParentID_ExposeAsAction, @MJAIAgents_ParentID_ExecutionOrder, @MJAIAgents_ParentID_ExecutionMode, @MJAIAgents_ParentID_EnableContextCompression, @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @MJAIAgents_ParentID_ContextCompressionPromptID, @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @MJAIAgents_ParentID_TypeID, @MJAIAgents_ParentID_Status, @MJAIAgents_ParentID_DriverClass, @MJAIAgents_ParentID_IconClass, @MJAIAgents_ParentID_ModelSelectionMode, @MJAIAgents_ParentID_PayloadDownstreamPaths, @MJAIAgents_ParentID_PayloadUpstreamPaths, @MJAIAgents_ParentID_PayloadSelfReadPaths, @MJAIAgents_ParentID_PayloadSelfWritePaths, @MJAIAgents_ParentID_PayloadScope, @MJAIAgents_ParentID_FinalPayloadValidation, @MJAIAgents_ParentID_FinalPayloadValidationMode, @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MJAIAgents_ParentID_MaxCostPerRun, @MJAIAgents_ParentID_MaxTokensPerRun, @MJAIAgents_ParentID_MaxIterationsPerRun, @MJAIAgents_ParentID_MaxTimePerRun, @MJAIAgents_ParentID_MinExecutionsPerRun, @MJAIAgents_ParentID_MaxExecutionsPerRun, @MJAIAgents_ParentID_StartingPayloadValidation, @MJAIAgents_ParentID_StartingPayloadValidationMode, @MJAIAgents_ParentID_DefaultPromptEffortLevel, @MJAIAgents_ParentID_ChatHandlingOption, @MJAIAgents_ParentID_DefaultArtifactTypeID, @MJAIAgents_ParentID_OwnerUserID, @MJAIAgents_ParentID_InvocationMode, @MJAIAgents_ParentID_ArtifactCreationMode, @MJAIAgents_ParentID_FunctionalRequirements, @MJAIAgents_ParentID_TechnicalDesign, @MJAIAgents_ParentID_InjectNotes, @MJAIAgents_ParentID_MaxNotesToInject, @MJAIAgents_ParentID_NoteInjectionStrategy, @MJAIAgents_ParentID_InjectExamples, @MJAIAgents_ParentID_MaxExamplesToInject, @MJAIAgents_ParentID_ExampleInjectionStrategy, @MJAIAgents_ParentID_IsRestricted, @MJAIAgents_ParentID_MessageMode, @MJAIAgents_ParentID_MaxMessages, @MJAIAgents_ParentID_AttachmentStorageProviderID, @MJAIAgents_ParentID_AttachmentRootPath, @MJAIAgents_ParentID_InlineStorageThresholdBytes, @MJAIAgents_ParentID_AgentTypePromptParams, @MJAIAgents_ParentID_ScopeConfig, @MJAIAgents_ParentID_NoteRetentionDays, @MJAIAgents_ParentID_ExampleRetentionDays, @MJAIAgents_ParentID_AutoArchiveEnabled, @MJAIAgents_ParentID_RerankerConfiguration, @MJAIAgents_ParentID_CategoryID, @MJAIAgents_ParentID_AllowEphemeralClientTools, @MJAIAgents_ParentID_DefaultStorageAccountID, @MJAIAgents_ParentID_SearchScopeAccess, @MJAIAgents_ParentID_AcceptUnregisteredFiles, @MJAIAgents_ParentID_DefaultCoAgentID, @MJAIAgents_ParentID_TypeConfiguration, @MJAIAgents_ParentID_AllowMemoryWrite, @MJAIAgents_ParentID_RecordingDefault, @MJAIAgents_ParentID_RecordingStorageProviderID, @MJAIAgents_ParentID_DefaultMediaCollectionID, @MJAIAgents_ParentID_SupportsPlanMode, @MJAIAgents_ParentID_AcceptsSkills, @MJAIAgents_ParentID_SkillActivationMode, @MJAIAgents_ParentID_RequirePlanMode, @MJAIAgents_ParentID_ContextWindowMaxTokens, @MJAIAgents_ParentID_CompactionTriggerPercent, @MJAIAgents_ParentID_CompactionTargetPercent, @MJAIAgents_ParentID_ConversationSummaryPromptID, @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @MJAIAgents_ParentID_Isolation, @MJAIAgents_ParentID_BaseAgentID, @MJAIAgents_ParentID_InstantiationMode, @MJAIAgents_ParentID_AdditionalInstructions, @MJAIAgents_ParentID_IsPrimaryInstance, @MJAIAgents_ParentID_Configuration, @MJAIAgents_ParentID_AllowInFlightMemorySearch, @MJAIAgents_ParentID_RedactionModeID, @MJAIAgents_ParentID_EmailAddress, @MJAIAgents_ParentID_PhoneNumber
    END

    CLOSE cascade_update_MJAIAgents_ParentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_ParentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_DefaultCoAgentIDID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_Name nvarchar(255)
    DECLARE @MJAIAgents_DefaultCoAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_ExposeAsAction bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ExecutionOrder int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_EnableContextCompression bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_DefaultCoAgentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_Status nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_DefaultCoAgentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_DefaultCoAgentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxTimePerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_DefaultCoAgentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_InjectNotes bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxNotesToInject int
    DECLARE @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_InjectExamples bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_IsRestricted bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxMessages int
    DECLARE @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_NoteRetentionDays int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_DefaultCoAgentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_DefaultCoAgentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_DefaultCoAgentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_RequirePlanMode bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_DefaultCoAgentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_DefaultCoAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch bit
    DECLARE @MJAIAgents_DefaultCoAgentID_RedactionModeID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_EmailAddress nvarchar(320)
    DECLARE @MJAIAgents_DefaultCoAgentID_PhoneNumber nvarchar(40)
    DECLARE cascade_update_MJAIAgents_DefaultCoAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch], [RedactionModeID], [EmailAddress], [PhoneNumber]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [DefaultCoAgentID] = @ID

    OPEN cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_DefaultCoAgentID_cursor INTO @MJAIAgents_DefaultCoAgentIDID, @MJAIAgents_DefaultCoAgentID_Name, @MJAIAgents_DefaultCoAgentID_Description, @MJAIAgents_DefaultCoAgentID_LogoURL, @MJAIAgents_DefaultCoAgentID_ParentID, @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @MJAIAgents_DefaultCoAgentID_ExecutionMode, @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_DefaultCoAgentID_TypeID, @MJAIAgents_DefaultCoAgentID_Status, @MJAIAgents_DefaultCoAgentID_DriverClass, @MJAIAgents_DefaultCoAgentID_IconClass, @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @MJAIAgents_DefaultCoAgentID_PayloadScope, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @MJAIAgents_DefaultCoAgentID_OwnerUserID, @MJAIAgents_DefaultCoAgentID_InvocationMode, @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @MJAIAgents_DefaultCoAgentID_InjectNotes, @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @MJAIAgents_DefaultCoAgentID_InjectExamples, @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @MJAIAgents_DefaultCoAgentID_IsRestricted, @MJAIAgents_DefaultCoAgentID_MessageMode, @MJAIAgents_DefaultCoAgentID_MaxMessages, @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @MJAIAgents_DefaultCoAgentID_ScopeConfig, @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @MJAIAgents_DefaultCoAgentID_CategoryID, @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @MJAIAgents_DefaultCoAgentID_RecordingDefault, @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @MJAIAgents_DefaultCoAgentID_Isolation, @MJAIAgents_DefaultCoAgentID_BaseAgentID, @MJAIAgents_DefaultCoAgentID_InstantiationMode, @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @MJAIAgents_DefaultCoAgentID_Configuration, @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch, @MJAIAgents_DefaultCoAgentID_RedactionModeID, @MJAIAgents_DefaultCoAgentID_EmailAddress, @MJAIAgents_DefaultCoAgentID_PhoneNumber

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_DefaultCoAgentIDID, @Name = @MJAIAgents_DefaultCoAgentID_Name, @Description = @MJAIAgents_DefaultCoAgentID_Description, @LogoURL = @MJAIAgents_DefaultCoAgentID_LogoURL, @ParentID = @MJAIAgents_DefaultCoAgentID_ParentID, @ExposeAsAction = @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_DefaultCoAgentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_DefaultCoAgentID_TypeID, @Status = @MJAIAgents_DefaultCoAgentID_Status, @DriverClass = @MJAIAgents_DefaultCoAgentID_DriverClass, @IconClass = @MJAIAgents_DefaultCoAgentID_IconClass, @ModelSelectionMode = @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_DefaultCoAgentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_DefaultCoAgentID_OwnerUserID, @InvocationMode = @MJAIAgents_DefaultCoAgentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @InjectNotes = @MJAIAgents_DefaultCoAgentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_DefaultCoAgentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_DefaultCoAgentID_IsRestricted, @MessageMode = @MJAIAgents_DefaultCoAgentID_MessageMode, @MaxMessages = @MJAIAgents_DefaultCoAgentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_DefaultCoAgentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @CategoryID = @MJAIAgents_DefaultCoAgentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @DefaultCoAgentID_Clear = 1, @DefaultCoAgentID = @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_DefaultCoAgentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_DefaultCoAgentID_Isolation, @BaseAgentID = @MJAIAgents_DefaultCoAgentID_BaseAgentID, @InstantiationMode = @MJAIAgents_DefaultCoAgentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @Configuration = @MJAIAgents_DefaultCoAgentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch, @RedactionModeID = @MJAIAgents_DefaultCoAgentID_RedactionModeID, @EmailAddress = @MJAIAgents_DefaultCoAgentID_EmailAddress, @PhoneNumber = @MJAIAgents_DefaultCoAgentID_PhoneNumber

        FETCH NEXT FROM cascade_update_MJAIAgents_DefaultCoAgentID_cursor INTO @MJAIAgents_DefaultCoAgentIDID, @MJAIAgents_DefaultCoAgentID_Name, @MJAIAgents_DefaultCoAgentID_Description, @MJAIAgents_DefaultCoAgentID_LogoURL, @MJAIAgents_DefaultCoAgentID_ParentID, @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @MJAIAgents_DefaultCoAgentID_ExecutionMode, @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_DefaultCoAgentID_TypeID, @MJAIAgents_DefaultCoAgentID_Status, @MJAIAgents_DefaultCoAgentID_DriverClass, @MJAIAgents_DefaultCoAgentID_IconClass, @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @MJAIAgents_DefaultCoAgentID_PayloadScope, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @MJAIAgents_DefaultCoAgentID_OwnerUserID, @MJAIAgents_DefaultCoAgentID_InvocationMode, @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @MJAIAgents_DefaultCoAgentID_InjectNotes, @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @MJAIAgents_DefaultCoAgentID_InjectExamples, @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @MJAIAgents_DefaultCoAgentID_IsRestricted, @MJAIAgents_DefaultCoAgentID_MessageMode, @MJAIAgents_DefaultCoAgentID_MaxMessages, @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @MJAIAgents_DefaultCoAgentID_ScopeConfig, @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @MJAIAgents_DefaultCoAgentID_CategoryID, @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @MJAIAgents_DefaultCoAgentID_RecordingDefault, @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @MJAIAgents_DefaultCoAgentID_Isolation, @MJAIAgents_DefaultCoAgentID_BaseAgentID, @MJAIAgents_DefaultCoAgentID_InstantiationMode, @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @MJAIAgents_DefaultCoAgentID_Configuration, @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch, @MJAIAgents_DefaultCoAgentID_RedactionModeID, @MJAIAgents_DefaultCoAgentID_EmailAddress, @MJAIAgents_DefaultCoAgentID_PhoneNumber
    END

    CLOSE cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_BaseAgentIDID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_Name nvarchar(255)
    DECLARE @MJAIAgents_BaseAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_ExposeAsAction bit
    DECLARE @MJAIAgents_BaseAgentID_ExecutionOrder int
    DECLARE @MJAIAgents_BaseAgentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_EnableContextCompression bit
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_BaseAgentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_Status nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_BaseAgentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_BaseAgentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_BaseAgentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_BaseAgentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_BaseAgentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxTimePerRun int
    DECLARE @MJAIAgents_BaseAgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_BaseAgentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_BaseAgentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_InjectNotes bit
    DECLARE @MJAIAgents_BaseAgentID_MaxNotesToInject int
    DECLARE @MJAIAgents_BaseAgentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_InjectExamples bit
    DECLARE @MJAIAgents_BaseAgentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_BaseAgentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_IsRestricted bit
    DECLARE @MJAIAgents_BaseAgentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_BaseAgentID_MaxMessages int
    DECLARE @MJAIAgents_BaseAgentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_BaseAgentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_NoteRetentionDays int
    DECLARE @MJAIAgents_BaseAgentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_BaseAgentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_BaseAgentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_BaseAgentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_BaseAgentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_BaseAgentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_BaseAgentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_RequirePlanMode bit
    DECLARE @MJAIAgents_BaseAgentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_BaseAgentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_BaseAgentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_BaseAgentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_BaseAgentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_BaseAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch bit
    DECLARE @MJAIAgents_BaseAgentID_RedactionModeID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_EmailAddress nvarchar(320)
    DECLARE @MJAIAgents_BaseAgentID_PhoneNumber nvarchar(40)
    DECLARE cascade_update_MJAIAgents_BaseAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch], [RedactionModeID], [EmailAddress], [PhoneNumber]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [BaseAgentID] = @ID

    OPEN cascade_update_MJAIAgents_BaseAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_BaseAgentID_cursor INTO @MJAIAgents_BaseAgentIDID, @MJAIAgents_BaseAgentID_Name, @MJAIAgents_BaseAgentID_Description, @MJAIAgents_BaseAgentID_LogoURL, @MJAIAgents_BaseAgentID_ParentID, @MJAIAgents_BaseAgentID_ExposeAsAction, @MJAIAgents_BaseAgentID_ExecutionOrder, @MJAIAgents_BaseAgentID_ExecutionMode, @MJAIAgents_BaseAgentID_EnableContextCompression, @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_BaseAgentID_TypeID, @MJAIAgents_BaseAgentID_Status, @MJAIAgents_BaseAgentID_DriverClass, @MJAIAgents_BaseAgentID_IconClass, @MJAIAgents_BaseAgentID_ModelSelectionMode, @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @MJAIAgents_BaseAgentID_PayloadScope, @MJAIAgents_BaseAgentID_FinalPayloadValidation, @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_BaseAgentID_MaxCostPerRun, @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MJAIAgents_BaseAgentID_MaxTimePerRun, @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @MJAIAgents_BaseAgentID_StartingPayloadValidation, @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @MJAIAgents_BaseAgentID_ChatHandlingOption, @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @MJAIAgents_BaseAgentID_OwnerUserID, @MJAIAgents_BaseAgentID_InvocationMode, @MJAIAgents_BaseAgentID_ArtifactCreationMode, @MJAIAgents_BaseAgentID_FunctionalRequirements, @MJAIAgents_BaseAgentID_TechnicalDesign, @MJAIAgents_BaseAgentID_InjectNotes, @MJAIAgents_BaseAgentID_MaxNotesToInject, @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @MJAIAgents_BaseAgentID_InjectExamples, @MJAIAgents_BaseAgentID_MaxExamplesToInject, @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @MJAIAgents_BaseAgentID_IsRestricted, @MJAIAgents_BaseAgentID_MessageMode, @MJAIAgents_BaseAgentID_MaxMessages, @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @MJAIAgents_BaseAgentID_AttachmentRootPath, @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @MJAIAgents_BaseAgentID_AgentTypePromptParams, @MJAIAgents_BaseAgentID_ScopeConfig, @MJAIAgents_BaseAgentID_NoteRetentionDays, @MJAIAgents_BaseAgentID_ExampleRetentionDays, @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @MJAIAgents_BaseAgentID_RerankerConfiguration, @MJAIAgents_BaseAgentID_CategoryID, @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @MJAIAgents_BaseAgentID_SearchScopeAccess, @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @MJAIAgents_BaseAgentID_DefaultCoAgentID, @MJAIAgents_BaseAgentID_TypeConfiguration, @MJAIAgents_BaseAgentID_AllowMemoryWrite, @MJAIAgents_BaseAgentID_RecordingDefault, @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @MJAIAgents_BaseAgentID_SupportsPlanMode, @MJAIAgents_BaseAgentID_AcceptsSkills, @MJAIAgents_BaseAgentID_SkillActivationMode, @MJAIAgents_BaseAgentID_RequirePlanMode, @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @MJAIAgents_BaseAgentID_CompactionTargetPercent, @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @MJAIAgents_BaseAgentID_Isolation, @MJAIAgents_BaseAgentID_BaseAgentID, @MJAIAgents_BaseAgentID_InstantiationMode, @MJAIAgents_BaseAgentID_AdditionalInstructions, @MJAIAgents_BaseAgentID_IsPrimaryInstance, @MJAIAgents_BaseAgentID_Configuration, @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch, @MJAIAgents_BaseAgentID_RedactionModeID, @MJAIAgents_BaseAgentID_EmailAddress, @MJAIAgents_BaseAgentID_PhoneNumber

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_BaseAgentID_BaseAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_BaseAgentIDID, @Name = @MJAIAgents_BaseAgentID_Name, @Description = @MJAIAgents_BaseAgentID_Description, @LogoURL = @MJAIAgents_BaseAgentID_LogoURL, @ParentID = @MJAIAgents_BaseAgentID_ParentID, @ExposeAsAction = @MJAIAgents_BaseAgentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_BaseAgentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_BaseAgentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_BaseAgentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_BaseAgentID_TypeID, @Status = @MJAIAgents_BaseAgentID_Status, @DriverClass = @MJAIAgents_BaseAgentID_DriverClass, @IconClass = @MJAIAgents_BaseAgentID_IconClass, @ModelSelectionMode = @MJAIAgents_BaseAgentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_BaseAgentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_BaseAgentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_BaseAgentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_BaseAgentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_BaseAgentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_BaseAgentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_BaseAgentID_OwnerUserID, @InvocationMode = @MJAIAgents_BaseAgentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_BaseAgentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_BaseAgentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_BaseAgentID_TechnicalDesign, @InjectNotes = @MJAIAgents_BaseAgentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_BaseAgentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_BaseAgentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_BaseAgentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_BaseAgentID_IsRestricted, @MessageMode = @MJAIAgents_BaseAgentID_MessageMode, @MaxMessages = @MJAIAgents_BaseAgentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_BaseAgentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_BaseAgentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_BaseAgentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_BaseAgentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_BaseAgentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_BaseAgentID_RerankerConfiguration, @CategoryID = @MJAIAgents_BaseAgentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_BaseAgentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @DefaultCoAgentID = @MJAIAgents_BaseAgentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_BaseAgentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_BaseAgentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_BaseAgentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_BaseAgentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_BaseAgentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_BaseAgentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_BaseAgentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_BaseAgentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_BaseAgentID_Isolation, @BaseAgentID_Clear = 1, @BaseAgentID = @MJAIAgents_BaseAgentID_BaseAgentID, @InstantiationMode = @MJAIAgents_BaseAgentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_BaseAgentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_BaseAgentID_IsPrimaryInstance, @Configuration = @MJAIAgents_BaseAgentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch, @RedactionModeID = @MJAIAgents_BaseAgentID_RedactionModeID, @EmailAddress = @MJAIAgents_BaseAgentID_EmailAddress, @PhoneNumber = @MJAIAgents_BaseAgentID_PhoneNumber

        FETCH NEXT FROM cascade_update_MJAIAgents_BaseAgentID_cursor INTO @MJAIAgents_BaseAgentIDID, @MJAIAgents_BaseAgentID_Name, @MJAIAgents_BaseAgentID_Description, @MJAIAgents_BaseAgentID_LogoURL, @MJAIAgents_BaseAgentID_ParentID, @MJAIAgents_BaseAgentID_ExposeAsAction, @MJAIAgents_BaseAgentID_ExecutionOrder, @MJAIAgents_BaseAgentID_ExecutionMode, @MJAIAgents_BaseAgentID_EnableContextCompression, @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_BaseAgentID_TypeID, @MJAIAgents_BaseAgentID_Status, @MJAIAgents_BaseAgentID_DriverClass, @MJAIAgents_BaseAgentID_IconClass, @MJAIAgents_BaseAgentID_ModelSelectionMode, @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @MJAIAgents_BaseAgentID_PayloadScope, @MJAIAgents_BaseAgentID_FinalPayloadValidation, @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_BaseAgentID_MaxCostPerRun, @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MJAIAgents_BaseAgentID_MaxTimePerRun, @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @MJAIAgents_BaseAgentID_StartingPayloadValidation, @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @MJAIAgents_BaseAgentID_ChatHandlingOption, @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @MJAIAgents_BaseAgentID_OwnerUserID, @MJAIAgents_BaseAgentID_InvocationMode, @MJAIAgents_BaseAgentID_ArtifactCreationMode, @MJAIAgents_BaseAgentID_FunctionalRequirements, @MJAIAgents_BaseAgentID_TechnicalDesign, @MJAIAgents_BaseAgentID_InjectNotes, @MJAIAgents_BaseAgentID_MaxNotesToInject, @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @MJAIAgents_BaseAgentID_InjectExamples, @MJAIAgents_BaseAgentID_MaxExamplesToInject, @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @MJAIAgents_BaseAgentID_IsRestricted, @MJAIAgents_BaseAgentID_MessageMode, @MJAIAgents_BaseAgentID_MaxMessages, @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @MJAIAgents_BaseAgentID_AttachmentRootPath, @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @MJAIAgents_BaseAgentID_AgentTypePromptParams, @MJAIAgents_BaseAgentID_ScopeConfig, @MJAIAgents_BaseAgentID_NoteRetentionDays, @MJAIAgents_BaseAgentID_ExampleRetentionDays, @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @MJAIAgents_BaseAgentID_RerankerConfiguration, @MJAIAgents_BaseAgentID_CategoryID, @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @MJAIAgents_BaseAgentID_SearchScopeAccess, @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @MJAIAgents_BaseAgentID_DefaultCoAgentID, @MJAIAgents_BaseAgentID_TypeConfiguration, @MJAIAgents_BaseAgentID_AllowMemoryWrite, @MJAIAgents_BaseAgentID_RecordingDefault, @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @MJAIAgents_BaseAgentID_SupportsPlanMode, @MJAIAgents_BaseAgentID_AcceptsSkills, @MJAIAgents_BaseAgentID_SkillActivationMode, @MJAIAgents_BaseAgentID_RequirePlanMode, @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @MJAIAgents_BaseAgentID_CompactionTargetPercent, @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @MJAIAgents_BaseAgentID_Isolation, @MJAIAgents_BaseAgentID_BaseAgentID, @MJAIAgents_BaseAgentID_InstantiationMode, @MJAIAgents_BaseAgentID_AdditionalInstructions, @MJAIAgents_BaseAgentID_IsPrimaryInstance, @MJAIAgents_BaseAgentID_Configuration, @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch, @MJAIAgents_BaseAgentID_RedactionModeID, @MJAIAgents_BaseAgentID_EmailAddress, @MJAIAgents_BaseAgentID_PhoneNumber
    END

    CLOSE cascade_update_MJAIAgents_BaseAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_BaseAgentID_cursor
    
    -- Cascade delete from AIBridgeAgentIdentity using cursor to call spDeleteAIBridgeAgentIdentity
    DECLARE @MJAIBridgeAgentIdentities_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor INTO @MJAIBridgeAgentIdentities_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIBridgeAgentIdentity] @ID = @MJAIBridgeAgentIdentities_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor INTO @MJAIBridgeAgentIdentities_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_AgentIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_AgentID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TokensUsed int
    DECLARE @MJAIPromptRuns_AgentID_TokensPrompt int
    DECLARE @MJAIPromptRuns_AgentID_TokensCompletion int
    DECLARE @MJAIPromptRuns_AgentID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_Success bit
    DECLARE @MJAIPromptRuns_AgentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_AgentID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_AgentID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_AgentID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_AgentID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_TopK int
    DECLARE @MJAIPromptRuns_AgentID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_Seed int
    DECLARE @MJAIPromptRuns_AgentID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_LogProbs bit
    DECLARE @MJAIPromptRuns_AgentID_TopLogProbs int
    DECLARE @MJAIPromptRuns_AgentID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_AgentID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_AgentID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_AgentID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_AgentID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_AgentID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_AgentID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_AgentID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_AgentID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_AgentID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_AgentID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_Cancelled bit
    DECLARE @MJAIPromptRuns_AgentID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_AgentID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_CacheHit bit
    DECLARE @MJAIPromptRuns_AgentID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_AgentID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_AgentID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_AgentID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_AgentID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_AgentID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_QueueTime int
    DECLARE @MJAIPromptRuns_AgentID_PromptTime int
    DECLARE @MJAIPromptRuns_AgentID_CompletionTime int
    DECLARE @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_EffortLevel int
    DECLARE @MJAIPromptRuns_AgentID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_AgentID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_AgentID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_AgentID_UserID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_TokensThinking int
    DECLARE @MJAIPromptRuns_AgentID_TokensThinkingRollup int
    DECLARE cascade_update_MJAIPromptRuns_AgentID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID], [TokensThinking], [TokensThinkingRollup]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIPromptRuns_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_AgentID_cursor INTO @MJAIPromptRuns_AgentIDID, @MJAIPromptRuns_AgentID_PromptID, @MJAIPromptRuns_AgentID_ModelID, @MJAIPromptRuns_AgentID_VendorID, @MJAIPromptRuns_AgentID_AgentID, @MJAIPromptRuns_AgentID_ConfigurationID, @MJAIPromptRuns_AgentID_RunAt, @MJAIPromptRuns_AgentID_CompletedAt, @MJAIPromptRuns_AgentID_ExecutionTimeMS, @MJAIPromptRuns_AgentID_Messages, @MJAIPromptRuns_AgentID_Result, @MJAIPromptRuns_AgentID_TokensUsed, @MJAIPromptRuns_AgentID_TokensPrompt, @MJAIPromptRuns_AgentID_TokensCompletion, @MJAIPromptRuns_AgentID_TotalCost, @MJAIPromptRuns_AgentID_Success, @MJAIPromptRuns_AgentID_ErrorMessage, @MJAIPromptRuns_AgentID_ParentID, @MJAIPromptRuns_AgentID_RunType, @MJAIPromptRuns_AgentID_ExecutionOrder, @MJAIPromptRuns_AgentID_Cost, @MJAIPromptRuns_AgentID_CostCurrency, @MJAIPromptRuns_AgentID_TokensUsedRollup, @MJAIPromptRuns_AgentID_TokensPromptRollup, @MJAIPromptRuns_AgentID_TokensCompletionRollup, @MJAIPromptRuns_AgentID_Temperature, @MJAIPromptRuns_AgentID_TopP, @MJAIPromptRuns_AgentID_TopK, @MJAIPromptRuns_AgentID_MinP, @MJAIPromptRuns_AgentID_FrequencyPenalty, @MJAIPromptRuns_AgentID_PresencePenalty, @MJAIPromptRuns_AgentID_Seed, @MJAIPromptRuns_AgentID_StopSequences, @MJAIPromptRuns_AgentID_ResponseFormat, @MJAIPromptRuns_AgentID_LogProbs, @MJAIPromptRuns_AgentID_TopLogProbs, @MJAIPromptRuns_AgentID_DescendantCost, @MJAIPromptRuns_AgentID_ValidationAttemptCount, @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @MJAIPromptRuns_AgentID_FinalValidationPassed, @MJAIPromptRuns_AgentID_ValidationBehavior, @MJAIPromptRuns_AgentID_RetryStrategy, @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @MJAIPromptRuns_AgentID_FinalValidationError, @MJAIPromptRuns_AgentID_ValidationErrorCount, @MJAIPromptRuns_AgentID_CommonValidationError, @MJAIPromptRuns_AgentID_FirstAttemptAt, @MJAIPromptRuns_AgentID_LastAttemptAt, @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @MJAIPromptRuns_AgentID_ValidationAttempts, @MJAIPromptRuns_AgentID_ValidationSummary, @MJAIPromptRuns_AgentID_FailoverAttempts, @MJAIPromptRuns_AgentID_FailoverErrors, @MJAIPromptRuns_AgentID_FailoverDurations, @MJAIPromptRuns_AgentID_OriginalModelID, @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @MJAIPromptRuns_AgentID_TotalFailoverDuration, @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @MJAIPromptRuns_AgentID_ModelSelection, @MJAIPromptRuns_AgentID_Status, @MJAIPromptRuns_AgentID_Cancelled, @MJAIPromptRuns_AgentID_CancellationReason, @MJAIPromptRuns_AgentID_ModelPowerRank, @MJAIPromptRuns_AgentID_SelectionStrategy, @MJAIPromptRuns_AgentID_CacheHit, @MJAIPromptRuns_AgentID_CacheKey, @MJAIPromptRuns_AgentID_JudgeID, @MJAIPromptRuns_AgentID_JudgeScore, @MJAIPromptRuns_AgentID_WasSelectedResult, @MJAIPromptRuns_AgentID_StreamingEnabled, @MJAIPromptRuns_AgentID_FirstTokenTime, @MJAIPromptRuns_AgentID_ErrorDetails, @MJAIPromptRuns_AgentID_ChildPromptID, @MJAIPromptRuns_AgentID_QueueTime, @MJAIPromptRuns_AgentID_PromptTime, @MJAIPromptRuns_AgentID_CompletionTime, @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @MJAIPromptRuns_AgentID_EffortLevel, @MJAIPromptRuns_AgentID_RunName, @MJAIPromptRuns_AgentID_Comments, @MJAIPromptRuns_AgentID_TestRunID, @MJAIPromptRuns_AgentID_AssistantPrefill, @MJAIPromptRuns_AgentID_TokensCacheRead, @MJAIPromptRuns_AgentID_TokensCacheWrite, @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @MJAIPromptRuns_AgentID_InputUnitsUsed, @MJAIPromptRuns_AgentID_OutputUnitsUsed, @MJAIPromptRuns_AgentID_UsageTypeID, @MJAIPromptRuns_AgentID_ToolCallingMode, @MJAIPromptRuns_AgentID_UserID, @MJAIPromptRuns_AgentID_TokensThinking, @MJAIPromptRuns_AgentID_TokensThinkingRollup

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_AgentIDID, @PromptID = @MJAIPromptRuns_AgentID_PromptID, @ModelID = @MJAIPromptRuns_AgentID_ModelID, @VendorID = @MJAIPromptRuns_AgentID_VendorID, @AgentID_Clear = 1, @AgentID = @MJAIPromptRuns_AgentID_AgentID, @ConfigurationID = @MJAIPromptRuns_AgentID_ConfigurationID, @RunAt = @MJAIPromptRuns_AgentID_RunAt, @CompletedAt = @MJAIPromptRuns_AgentID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_AgentID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_AgentID_Messages, @Result = @MJAIPromptRuns_AgentID_Result, @TokensUsed = @MJAIPromptRuns_AgentID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_AgentID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_AgentID_TokensCompletion, @TotalCost = @MJAIPromptRuns_AgentID_TotalCost, @Success = @MJAIPromptRuns_AgentID_Success, @ErrorMessage = @MJAIPromptRuns_AgentID_ErrorMessage, @ParentID = @MJAIPromptRuns_AgentID_ParentID, @RunType = @MJAIPromptRuns_AgentID_RunType, @ExecutionOrder = @MJAIPromptRuns_AgentID_ExecutionOrder, @Cost = @MJAIPromptRuns_AgentID_Cost, @CostCurrency = @MJAIPromptRuns_AgentID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_AgentID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_AgentID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_AgentID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_AgentID_Temperature, @TopP = @MJAIPromptRuns_AgentID_TopP, @TopK = @MJAIPromptRuns_AgentID_TopK, @MinP = @MJAIPromptRuns_AgentID_MinP, @FrequencyPenalty = @MJAIPromptRuns_AgentID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_AgentID_PresencePenalty, @Seed = @MJAIPromptRuns_AgentID_Seed, @StopSequences = @MJAIPromptRuns_AgentID_StopSequences, @ResponseFormat = @MJAIPromptRuns_AgentID_ResponseFormat, @LogProbs = @MJAIPromptRuns_AgentID_LogProbs, @TopLogProbs = @MJAIPromptRuns_AgentID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_AgentID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_AgentID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_AgentID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_AgentID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_AgentID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_AgentID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_AgentID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_AgentID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_AgentID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_AgentID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_AgentID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_AgentID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_AgentID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_AgentID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_AgentID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_AgentID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_AgentID_TotalFailoverDuration, @RerunFromPromptRunID = @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_AgentID_ModelSelection, @Status = @MJAIPromptRuns_AgentID_Status, @Cancelled = @MJAIPromptRuns_AgentID_Cancelled, @CancellationReason = @MJAIPromptRuns_AgentID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_AgentID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_AgentID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_AgentID_CacheHit, @CacheKey = @MJAIPromptRuns_AgentID_CacheKey, @JudgeID = @MJAIPromptRuns_AgentID_JudgeID, @JudgeScore = @MJAIPromptRuns_AgentID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_AgentID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_AgentID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_AgentID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_AgentID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_AgentID_ChildPromptID, @QueueTime = @MJAIPromptRuns_AgentID_QueueTime, @PromptTime = @MJAIPromptRuns_AgentID_PromptTime, @CompletionTime = @MJAIPromptRuns_AgentID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_AgentID_EffortLevel, @RunName = @MJAIPromptRuns_AgentID_RunName, @Comments = @MJAIPromptRuns_AgentID_Comments, @TestRunID = @MJAIPromptRuns_AgentID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_AgentID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_AgentID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_AgentID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_AgentID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_AgentID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_AgentID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_AgentID_ToolCallingMode, @UserID = @MJAIPromptRuns_AgentID_UserID, @TokensThinking = @MJAIPromptRuns_AgentID_TokensThinking, @TokensThinkingRollup = @MJAIPromptRuns_AgentID_TokensThinkingRollup

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_AgentID_cursor INTO @MJAIPromptRuns_AgentIDID, @MJAIPromptRuns_AgentID_PromptID, @MJAIPromptRuns_AgentID_ModelID, @MJAIPromptRuns_AgentID_VendorID, @MJAIPromptRuns_AgentID_AgentID, @MJAIPromptRuns_AgentID_ConfigurationID, @MJAIPromptRuns_AgentID_RunAt, @MJAIPromptRuns_AgentID_CompletedAt, @MJAIPromptRuns_AgentID_ExecutionTimeMS, @MJAIPromptRuns_AgentID_Messages, @MJAIPromptRuns_AgentID_Result, @MJAIPromptRuns_AgentID_TokensUsed, @MJAIPromptRuns_AgentID_TokensPrompt, @MJAIPromptRuns_AgentID_TokensCompletion, @MJAIPromptRuns_AgentID_TotalCost, @MJAIPromptRuns_AgentID_Success, @MJAIPromptRuns_AgentID_ErrorMessage, @MJAIPromptRuns_AgentID_ParentID, @MJAIPromptRuns_AgentID_RunType, @MJAIPromptRuns_AgentID_ExecutionOrder, @MJAIPromptRuns_AgentID_Cost, @MJAIPromptRuns_AgentID_CostCurrency, @MJAIPromptRuns_AgentID_TokensUsedRollup, @MJAIPromptRuns_AgentID_TokensPromptRollup, @MJAIPromptRuns_AgentID_TokensCompletionRollup, @MJAIPromptRuns_AgentID_Temperature, @MJAIPromptRuns_AgentID_TopP, @MJAIPromptRuns_AgentID_TopK, @MJAIPromptRuns_AgentID_MinP, @MJAIPromptRuns_AgentID_FrequencyPenalty, @MJAIPromptRuns_AgentID_PresencePenalty, @MJAIPromptRuns_AgentID_Seed, @MJAIPromptRuns_AgentID_StopSequences, @MJAIPromptRuns_AgentID_ResponseFormat, @MJAIPromptRuns_AgentID_LogProbs, @MJAIPromptRuns_AgentID_TopLogProbs, @MJAIPromptRuns_AgentID_DescendantCost, @MJAIPromptRuns_AgentID_ValidationAttemptCount, @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @MJAIPromptRuns_AgentID_FinalValidationPassed, @MJAIPromptRuns_AgentID_ValidationBehavior, @MJAIPromptRuns_AgentID_RetryStrategy, @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @MJAIPromptRuns_AgentID_FinalValidationError, @MJAIPromptRuns_AgentID_ValidationErrorCount, @MJAIPromptRuns_AgentID_CommonValidationError, @MJAIPromptRuns_AgentID_FirstAttemptAt, @MJAIPromptRuns_AgentID_LastAttemptAt, @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @MJAIPromptRuns_AgentID_ValidationAttempts, @MJAIPromptRuns_AgentID_ValidationSummary, @MJAIPromptRuns_AgentID_FailoverAttempts, @MJAIPromptRuns_AgentID_FailoverErrors, @MJAIPromptRuns_AgentID_FailoverDurations, @MJAIPromptRuns_AgentID_OriginalModelID, @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @MJAIPromptRuns_AgentID_TotalFailoverDuration, @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @MJAIPromptRuns_AgentID_ModelSelection, @MJAIPromptRuns_AgentID_Status, @MJAIPromptRuns_AgentID_Cancelled, @MJAIPromptRuns_AgentID_CancellationReason, @MJAIPromptRuns_AgentID_ModelPowerRank, @MJAIPromptRuns_AgentID_SelectionStrategy, @MJAIPromptRuns_AgentID_CacheHit, @MJAIPromptRuns_AgentID_CacheKey, @MJAIPromptRuns_AgentID_JudgeID, @MJAIPromptRuns_AgentID_JudgeScore, @MJAIPromptRuns_AgentID_WasSelectedResult, @MJAIPromptRuns_AgentID_StreamingEnabled, @MJAIPromptRuns_AgentID_FirstTokenTime, @MJAIPromptRuns_AgentID_ErrorDetails, @MJAIPromptRuns_AgentID_ChildPromptID, @MJAIPromptRuns_AgentID_QueueTime, @MJAIPromptRuns_AgentID_PromptTime, @MJAIPromptRuns_AgentID_CompletionTime, @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @MJAIPromptRuns_AgentID_EffortLevel, @MJAIPromptRuns_AgentID_RunName, @MJAIPromptRuns_AgentID_Comments, @MJAIPromptRuns_AgentID_TestRunID, @MJAIPromptRuns_AgentID_AssistantPrefill, @MJAIPromptRuns_AgentID_TokensCacheRead, @MJAIPromptRuns_AgentID_TokensCacheWrite, @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @MJAIPromptRuns_AgentID_InputUnitsUsed, @MJAIPromptRuns_AgentID_OutputUnitsUsed, @MJAIPromptRuns_AgentID_UsageTypeID, @MJAIPromptRuns_AgentID_ToolCallingMode, @MJAIPromptRuns_AgentID_UserID, @MJAIPromptRuns_AgentID_TokensThinking, @MJAIPromptRuns_AgentID_TokensThinkingRollup
    END

    CLOSE cascade_update_MJAIPromptRuns_AgentID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_AgentID_cursor
    
    -- Cascade update on AIResultCache using cursor to call spUpdateAIResultCache
    DECLARE @MJAIResultCache_AgentIDID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AIPromptID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AIModelID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_RunAt datetimeoffset
    DECLARE @MJAIResultCache_AgentID_PromptText nvarchar(MAX)
    DECLARE @MJAIResultCache_AgentID_ResultText nvarchar(MAX)
    DECLARE @MJAIResultCache_AgentID_Status nvarchar(50)
    DECLARE @MJAIResultCache_AgentID_ExpiredOn datetimeoffset
    DECLARE @MJAIResultCache_AgentID_VendorID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_PromptEmbedding varbinary(MAX)
    DECLARE @MJAIResultCache_AgentID_PromptRunID uniqueidentifier
    DECLARE cascade_update_MJAIResultCache_AgentID_cursor CURSOR FOR
        SELECT [ID], [AIPromptID], [AIModelID], [RunAt], [PromptText], [ResultText], [Status], [ExpiredOn], [VendorID], [AgentID], [ConfigurationID], [PromptEmbedding], [PromptRunID]
        FROM [${flyway:defaultSchema}].[AIResultCache]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIResultCache_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIResultCache_AgentID_cursor INTO @MJAIResultCache_AgentIDID, @MJAIResultCache_AgentID_AIPromptID, @MJAIResultCache_AgentID_AIModelID, @MJAIResultCache_AgentID_RunAt, @MJAIResultCache_AgentID_PromptText, @MJAIResultCache_AgentID_ResultText, @MJAIResultCache_AgentID_Status, @MJAIResultCache_AgentID_ExpiredOn, @MJAIResultCache_AgentID_VendorID, @MJAIResultCache_AgentID_AgentID, @MJAIResultCache_AgentID_ConfigurationID, @MJAIResultCache_AgentID_PromptEmbedding, @MJAIResultCache_AgentID_PromptRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIResultCache_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIResultCache] @ID = @MJAIResultCache_AgentIDID, @AIPromptID = @MJAIResultCache_AgentID_AIPromptID, @AIModelID = @MJAIResultCache_AgentID_AIModelID, @RunAt = @MJAIResultCache_AgentID_RunAt, @PromptText = @MJAIResultCache_AgentID_PromptText, @ResultText = @MJAIResultCache_AgentID_ResultText, @Status = @MJAIResultCache_AgentID_Status, @ExpiredOn = @MJAIResultCache_AgentID_ExpiredOn, @VendorID = @MJAIResultCache_AgentID_VendorID, @AgentID_Clear = 1, @AgentID = @MJAIResultCache_AgentID_AgentID, @ConfigurationID = @MJAIResultCache_AgentID_ConfigurationID, @PromptEmbedding = @MJAIResultCache_AgentID_PromptEmbedding, @PromptRunID = @MJAIResultCache_AgentID_PromptRunID

        FETCH NEXT FROM cascade_update_MJAIResultCache_AgentID_cursor INTO @MJAIResultCache_AgentIDID, @MJAIResultCache_AgentID_AIPromptID, @MJAIResultCache_AgentID_AIModelID, @MJAIResultCache_AgentID_RunAt, @MJAIResultCache_AgentID_PromptText, @MJAIResultCache_AgentID_ResultText, @MJAIResultCache_AgentID_Status, @MJAIResultCache_AgentID_ExpiredOn, @MJAIResultCache_AgentID_VendorID, @MJAIResultCache_AgentID_AgentID, @MJAIResultCache_AgentID_ConfigurationID, @MJAIResultCache_AgentID_PromptEmbedding, @MJAIResultCache_AgentID_PromptRunID
    END

    CLOSE cascade_update_MJAIResultCache_AgentID_cursor
    DEALLOCATE cascade_update_MJAIResultCache_AgentID_cursor
    
    -- Cascade delete from AISkillSubAgent using cursor to call spDeleteAISkillSubAgent
    DECLARE @MJAISkillSubAgents_SubAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AISkillSubAgent]
        WHERE [SubAgentID] = @ID
    
    OPEN cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAISkillSubAgents_SubAgentID_cursor INTO @MJAISkillSubAgents_SubAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAISkillSubAgent] @ID = @MJAISkillSubAgents_SubAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAISkillSubAgents_SubAgentID_cursor INTO @MJAISkillSubAgents_SubAgentIDID
    END
    
    CLOSE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    DEALLOCATE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    
    -- Cascade update on Action using cursor to call spUpdateAction
    DECLARE @MJActions_CreatedByAgentIDID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CategoryID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_Name nvarchar(425)
    DECLARE @MJActions_CreatedByAgentID_Description nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_Type nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_UserPrompt nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_UserComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_Code nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovalStatus nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovalComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovedByUserID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CodeApprovedAt datetimeoffset
    DECLARE @MJActions_CreatedByAgentID_CodeLocked bit
    DECLARE @MJActions_CreatedByAgentID_ForceCodeGeneration bit
    DECLARE @MJActions_CreatedByAgentID_RetentionPeriod int
    DECLARE @MJActions_CreatedByAgentID_Status nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_DriverClass nvarchar(255)
    DECLARE @MJActions_CreatedByAgentID_ParentID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_IconClass nvarchar(100)
    DECLARE @MJActions_CreatedByAgentID_DefaultCompactPromptID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_Config nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_RuntimeActionConfiguration nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_MaxExecutionTimeMS int
    DECLARE @MJActions_CreatedByAgentID_CreatedByAgentID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CompensationActionID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CompensationInputMapping nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_IsIdempotent bit
    DECLARE cascade_update_MJActions_CreatedByAgentID_cursor CURSOR FOR
        SELECT [ID], [CategoryID], [Name], [Description], [Type], [UserPrompt], [UserComments], [Code], [CodeComments], [CodeApprovalStatus], [CodeApprovalComments], [CodeApprovedByUserID], [CodeApprovedAt], [CodeLocked], [ForceCodeGeneration], [RetentionPeriod], [Status], [DriverClass], [ParentID], [IconClass], [DefaultCompactPromptID], [Config], [RuntimeActionConfiguration], [MaxExecutionTimeMS], [CreatedByAgentID], [CompensationActionID], [CompensationInputMapping], [IsIdempotent]
        FROM [${flyway:defaultSchema}].[Action]
        WHERE [CreatedByAgentID] = @ID

    OPEN cascade_update_MJActions_CreatedByAgentID_cursor
    FETCH NEXT FROM cascade_update_MJActions_CreatedByAgentID_cursor INTO @MJActions_CreatedByAgentIDID, @MJActions_CreatedByAgentID_CategoryID, @MJActions_CreatedByAgentID_Name, @MJActions_CreatedByAgentID_Description, @MJActions_CreatedByAgentID_Type, @MJActions_CreatedByAgentID_UserPrompt, @MJActions_CreatedByAgentID_UserComments, @MJActions_CreatedByAgentID_Code, @MJActions_CreatedByAgentID_CodeComments, @MJActions_CreatedByAgentID_CodeApprovalStatus, @MJActions_CreatedByAgentID_CodeApprovalComments, @MJActions_CreatedByAgentID_CodeApprovedByUserID, @MJActions_CreatedByAgentID_CodeApprovedAt, @MJActions_CreatedByAgentID_CodeLocked, @MJActions_CreatedByAgentID_ForceCodeGeneration, @MJActions_CreatedByAgentID_RetentionPeriod, @MJActions_CreatedByAgentID_Status, @MJActions_CreatedByAgentID_DriverClass, @MJActions_CreatedByAgentID_ParentID, @MJActions_CreatedByAgentID_IconClass, @MJActions_CreatedByAgentID_DefaultCompactPromptID, @MJActions_CreatedByAgentID_Config, @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @MJActions_CreatedByAgentID_CreatedByAgentID, @MJActions_CreatedByAgentID_CompensationActionID, @MJActions_CreatedByAgentID_CompensationInputMapping, @MJActions_CreatedByAgentID_IsIdempotent

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJActions_CreatedByAgentID_CreatedByAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAction] @ID = @MJActions_CreatedByAgentIDID, @CategoryID = @MJActions_CreatedByAgentID_CategoryID, @Name = @MJActions_CreatedByAgentID_Name, @Description = @MJActions_CreatedByAgentID_Description, @Type = @MJActions_CreatedByAgentID_Type, @UserPrompt = @MJActions_CreatedByAgentID_UserPrompt, @UserComments = @MJActions_CreatedByAgentID_UserComments, @Code = @MJActions_CreatedByAgentID_Code, @CodeComments = @MJActions_CreatedByAgentID_CodeComments, @CodeApprovalStatus = @MJActions_CreatedByAgentID_CodeApprovalStatus, @CodeApprovalComments = @MJActions_CreatedByAgentID_CodeApprovalComments, @CodeApprovedByUserID = @MJActions_CreatedByAgentID_CodeApprovedByUserID, @CodeApprovedAt = @MJActions_CreatedByAgentID_CodeApprovedAt, @CodeLocked = @MJActions_CreatedByAgentID_CodeLocked, @ForceCodeGeneration = @MJActions_CreatedByAgentID_ForceCodeGeneration, @RetentionPeriod = @MJActions_CreatedByAgentID_RetentionPeriod, @Status = @MJActions_CreatedByAgentID_Status, @DriverClass = @MJActions_CreatedByAgentID_DriverClass, @ParentID = @MJActions_CreatedByAgentID_ParentID, @IconClass = @MJActions_CreatedByAgentID_IconClass, @DefaultCompactPromptID = @MJActions_CreatedByAgentID_DefaultCompactPromptID, @Config = @MJActions_CreatedByAgentID_Config, @RuntimeActionConfiguration = @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MaxExecutionTimeMS = @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @CreatedByAgentID_Clear = 1, @CreatedByAgentID = @MJActions_CreatedByAgentID_CreatedByAgentID, @CompensationActionID = @MJActions_CreatedByAgentID_CompensationActionID, @CompensationInputMapping = @MJActions_CreatedByAgentID_CompensationInputMapping, @IsIdempotent = @MJActions_CreatedByAgentID_IsIdempotent

        FETCH NEXT FROM cascade_update_MJActions_CreatedByAgentID_cursor INTO @MJActions_CreatedByAgentIDID, @MJActions_CreatedByAgentID_CategoryID, @MJActions_CreatedByAgentID_Name, @MJActions_CreatedByAgentID_Description, @MJActions_CreatedByAgentID_Type, @MJActions_CreatedByAgentID_UserPrompt, @MJActions_CreatedByAgentID_UserComments, @MJActions_CreatedByAgentID_Code, @MJActions_CreatedByAgentID_CodeComments, @MJActions_CreatedByAgentID_CodeApprovalStatus, @MJActions_CreatedByAgentID_CodeApprovalComments, @MJActions_CreatedByAgentID_CodeApprovedByUserID, @MJActions_CreatedByAgentID_CodeApprovedAt, @MJActions_CreatedByAgentID_CodeLocked, @MJActions_CreatedByAgentID_ForceCodeGeneration, @MJActions_CreatedByAgentID_RetentionPeriod, @MJActions_CreatedByAgentID_Status, @MJActions_CreatedByAgentID_DriverClass, @MJActions_CreatedByAgentID_ParentID, @MJActions_CreatedByAgentID_IconClass, @MJActions_CreatedByAgentID_DefaultCompactPromptID, @MJActions_CreatedByAgentID_Config, @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @MJActions_CreatedByAgentID_CreatedByAgentID, @MJActions_CreatedByAgentID_CompensationActionID, @MJActions_CreatedByAgentID_CompensationInputMapping, @MJActions_CreatedByAgentID_IsIdempotent
    END

    CLOSE cascade_update_MJActions_CreatedByAgentID_cursor
    DEALLOCATE cascade_update_MJActions_CreatedByAgentID_cursor
    
    -- Cascade delete from AgentChannelParticipant using cursor to call spDeleteAgentChannelParticipant
    DECLARE @MJAgentChannelParticipants_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentChannelParticipants_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentChannelParticipant]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentChannelParticipants_AgentID_cursor INTO @MJAgentChannelParticipants_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] @ID = @MJAgentChannelParticipants_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentChannelParticipants_AgentID_cursor INTO @MJAgentChannelParticipants_AgentIDID
    END
    
    CLOSE cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    DEALLOCATE cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    
    -- Cascade update on ConversationDetail using cursor to call spUpdateConversationDetail
    DECLARE @MJConversationDetails_AgentIDID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ConversationID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ExternalID nvarchar(100)
    DECLARE @MJConversationDetails_AgentID_Role nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_Message nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_Error nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_HiddenToUser bit
    DECLARE @MJConversationDetails_AgentID_UserRating int
    DECLARE @MJConversationDetails_AgentID_UserFeedback nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_ReflectionInsights nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_SummaryOfEarlierConversation nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_UserID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ArtifactID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ArtifactVersionID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_CompletionTime bigint
    DECLARE @MJConversationDetails_AgentID_IsPinned bit
    DECLARE @MJConversationDetails_AgentID_ParentID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_AgentID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_Status nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_SuggestedResponses nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_TestRunID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ResponseForm nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_ActionableCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_AutomaticCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_OriginalMessageChanged bit
    DECLARE @MJConversationDetails_AgentID_AgentSessionID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_TurnEndedAt datetimeoffset
    DECLARE @MJConversationDetails_AgentID_UtteranceStartMs int
    DECLARE @MJConversationDetails_AgentID_UtteranceEndMs int
    DECLARE @MJConversationDetails_AgentID_MediaType nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_BranchID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ReplacedAt datetimeoffset
    DECLARE @MJConversationDetails_AgentID_SourceTypeID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_SourceEntityID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJConversationDetails_AgentID_cursor CURSOR FOR
        SELECT [ID], [ConversationID], [ExternalID], [Role], [Message], [Error], [HiddenToUser], [UserRating], [UserFeedback], [ReflectionInsights], [SummaryOfEarlierConversation], [UserID], [ArtifactID], [ArtifactVersionID], [CompletionTime], [IsPinned], [ParentID], [AgentID], [Status], [SuggestedResponses], [TestRunID], [ResponseForm], [ActionableCommands], [AutomaticCommands], [OriginalMessageChanged], [AgentSessionID], [TurnEndedAt], [UtteranceStartMs], [UtteranceEndMs], [MediaType], [BranchID], [ReplacedAt], [SourceTypeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[ConversationDetail]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJConversationDetails_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJConversationDetails_AgentID_cursor INTO @MJConversationDetails_AgentIDID, @MJConversationDetails_AgentID_ConversationID, @MJConversationDetails_AgentID_ExternalID, @MJConversationDetails_AgentID_Role, @MJConversationDetails_AgentID_Message, @MJConversationDetails_AgentID_Error, @MJConversationDetails_AgentID_HiddenToUser, @MJConversationDetails_AgentID_UserRating, @MJConversationDetails_AgentID_UserFeedback, @MJConversationDetails_AgentID_ReflectionInsights, @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @MJConversationDetails_AgentID_UserID, @MJConversationDetails_AgentID_ArtifactID, @MJConversationDetails_AgentID_ArtifactVersionID, @MJConversationDetails_AgentID_CompletionTime, @MJConversationDetails_AgentID_IsPinned, @MJConversationDetails_AgentID_ParentID, @MJConversationDetails_AgentID_AgentID, @MJConversationDetails_AgentID_Status, @MJConversationDetails_AgentID_SuggestedResponses, @MJConversationDetails_AgentID_TestRunID, @MJConversationDetails_AgentID_ResponseForm, @MJConversationDetails_AgentID_ActionableCommands, @MJConversationDetails_AgentID_AutomaticCommands, @MJConversationDetails_AgentID_OriginalMessageChanged, @MJConversationDetails_AgentID_AgentSessionID, @MJConversationDetails_AgentID_TurnEndedAt, @MJConversationDetails_AgentID_UtteranceStartMs, @MJConversationDetails_AgentID_UtteranceEndMs, @MJConversationDetails_AgentID_MediaType, @MJConversationDetails_AgentID_BranchID, @MJConversationDetails_AgentID_ReplacedAt, @MJConversationDetails_AgentID_SourceTypeID, @MJConversationDetails_AgentID_SourceEntityID, @MJConversationDetails_AgentID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversationDetails_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversationDetail] @ID = @MJConversationDetails_AgentIDID, @ConversationID = @MJConversationDetails_AgentID_ConversationID, @ExternalID = @MJConversationDetails_AgentID_ExternalID, @Role = @MJConversationDetails_AgentID_Role, @Message = @MJConversationDetails_AgentID_Message, @Error = @MJConversationDetails_AgentID_Error, @HiddenToUser = @MJConversationDetails_AgentID_HiddenToUser, @UserRating = @MJConversationDetails_AgentID_UserRating, @UserFeedback = @MJConversationDetails_AgentID_UserFeedback, @ReflectionInsights = @MJConversationDetails_AgentID_ReflectionInsights, @SummaryOfEarlierConversation = @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @UserID = @MJConversationDetails_AgentID_UserID, @ArtifactID = @MJConversationDetails_AgentID_ArtifactID, @ArtifactVersionID = @MJConversationDetails_AgentID_ArtifactVersionID, @CompletionTime = @MJConversationDetails_AgentID_CompletionTime, @IsPinned = @MJConversationDetails_AgentID_IsPinned, @ParentID = @MJConversationDetails_AgentID_ParentID, @AgentID_Clear = 1, @AgentID = @MJConversationDetails_AgentID_AgentID, @Status = @MJConversationDetails_AgentID_Status, @SuggestedResponses = @MJConversationDetails_AgentID_SuggestedResponses, @TestRunID = @MJConversationDetails_AgentID_TestRunID, @ResponseForm = @MJConversationDetails_AgentID_ResponseForm, @ActionableCommands = @MJConversationDetails_AgentID_ActionableCommands, @AutomaticCommands = @MJConversationDetails_AgentID_AutomaticCommands, @OriginalMessageChanged = @MJConversationDetails_AgentID_OriginalMessageChanged, @AgentSessionID = @MJConversationDetails_AgentID_AgentSessionID, @TurnEndedAt = @MJConversationDetails_AgentID_TurnEndedAt, @UtteranceStartMs = @MJConversationDetails_AgentID_UtteranceStartMs, @UtteranceEndMs = @MJConversationDetails_AgentID_UtteranceEndMs, @MediaType = @MJConversationDetails_AgentID_MediaType, @BranchID = @MJConversationDetails_AgentID_BranchID, @ReplacedAt = @MJConversationDetails_AgentID_ReplacedAt, @SourceTypeID = @MJConversationDetails_AgentID_SourceTypeID, @SourceEntityID = @MJConversationDetails_AgentID_SourceEntityID, @SourceRecordID = @MJConversationDetails_AgentID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJConversationDetails_AgentID_cursor INTO @MJConversationDetails_AgentIDID, @MJConversationDetails_AgentID_ConversationID, @MJConversationDetails_AgentID_ExternalID, @MJConversationDetails_AgentID_Role, @MJConversationDetails_AgentID_Message, @MJConversationDetails_AgentID_Error, @MJConversationDetails_AgentID_HiddenToUser, @MJConversationDetails_AgentID_UserRating, @MJConversationDetails_AgentID_UserFeedback, @MJConversationDetails_AgentID_ReflectionInsights, @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @MJConversationDetails_AgentID_UserID, @MJConversationDetails_AgentID_ArtifactID, @MJConversationDetails_AgentID_ArtifactVersionID, @MJConversationDetails_AgentID_CompletionTime, @MJConversationDetails_AgentID_IsPinned, @MJConversationDetails_AgentID_ParentID, @MJConversationDetails_AgentID_AgentID, @MJConversationDetails_AgentID_Status, @MJConversationDetails_AgentID_SuggestedResponses, @MJConversationDetails_AgentID_TestRunID, @MJConversationDetails_AgentID_ResponseForm, @MJConversationDetails_AgentID_ActionableCommands, @MJConversationDetails_AgentID_AutomaticCommands, @MJConversationDetails_AgentID_OriginalMessageChanged, @MJConversationDetails_AgentID_AgentSessionID, @MJConversationDetails_AgentID_TurnEndedAt, @MJConversationDetails_AgentID_UtteranceStartMs, @MJConversationDetails_AgentID_UtteranceEndMs, @MJConversationDetails_AgentID_MediaType, @MJConversationDetails_AgentID_BranchID, @MJConversationDetails_AgentID_ReplacedAt, @MJConversationDetails_AgentID_SourceTypeID, @MJConversationDetails_AgentID_SourceEntityID, @MJConversationDetails_AgentID_SourceRecordID
    END

    CLOSE cascade_update_MJConversationDetails_AgentID_cursor
    DEALLOCATE cascade_update_MJConversationDetails_AgentID_cursor
    
    -- Cascade delete from ConversationWidgetInstance using cursor to call spDeleteConversationWidgetInstance
    DECLARE @MJConversationWidgetInstances_PinnedAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [PinnedAgentID] = @ID
    
    OPEN cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor INTO @MJConversationWidgetInstances_PinnedAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationWidgetInstance] @ID = @MJConversationWidgetInstances_PinnedAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor INTO @MJConversationWidgetInstances_PinnedAgentIDID
    END
    
    CLOSE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    DEALLOCATE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_DefaultAgentIDID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_UserID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ExternalID nvarchar(500)
    DECLARE @MJConversations_DefaultAgentID_Name nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_Description nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_IsArchived bit
    DECLARE @MJConversations_DefaultAgentID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_DefaultAgentID_DataContextID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_Status nvarchar(20)
    DECLARE @MJConversations_DefaultAgentID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ProjectID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_IsPinned bit
    DECLARE @MJConversations_DefaultAgentID_TestRunID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_DefaultAgentID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_EgressID nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_AnchorType nvarchar(30)
    DECLARE @MJConversations_DefaultAgentID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_IsResolved bit
    DECLARE @MJConversations_DefaultAgentID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_DefaultAgentID_TypeID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_DefaultAgentID_cursor CURSOR FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [DefaultAgentID] = @ID

    OPEN cascade_update_MJConversations_DefaultAgentID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_DefaultAgentID_cursor INTO @MJConversations_DefaultAgentIDID, @MJConversations_DefaultAgentID_UserID, @MJConversations_DefaultAgentID_ExternalID, @MJConversations_DefaultAgentID_Name, @MJConversations_DefaultAgentID_Description, @MJConversations_DefaultAgentID_IsArchived, @MJConversations_DefaultAgentID_LinkedEntityID, @MJConversations_DefaultAgentID_LinkedRecordID, @MJConversations_DefaultAgentID_DataContextID, @MJConversations_DefaultAgentID_Status, @MJConversations_DefaultAgentID_EnvironmentID, @MJConversations_DefaultAgentID_ProjectID, @MJConversations_DefaultAgentID_IsPinned, @MJConversations_DefaultAgentID_TestRunID, @MJConversations_DefaultAgentID_ApplicationScope, @MJConversations_DefaultAgentID_ApplicationID, @MJConversations_DefaultAgentID_DefaultAgentID, @MJConversations_DefaultAgentID_AdditionalData, @MJConversations_DefaultAgentID_RecordingFileID, @MJConversations_DefaultAgentID_EgressID, @MJConversations_DefaultAgentID_VisitorKey, @MJConversations_DefaultAgentID_LastConversationID, @MJConversations_DefaultAgentID_AnchorType, @MJConversations_DefaultAgentID_AnchorKey, @MJConversations_DefaultAgentID_AnchorMetadata, @MJConversations_DefaultAgentID_IsResolved, @MJConversations_DefaultAgentID_ResolvedByUserID, @MJConversations_DefaultAgentID_ResolvedAt, @MJConversations_DefaultAgentID_TypeID, @MJConversations_DefaultAgentID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_DefaultAgentID_DefaultAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_DefaultAgentIDID, @UserID = @MJConversations_DefaultAgentID_UserID, @ExternalID = @MJConversations_DefaultAgentID_ExternalID, @Name = @MJConversations_DefaultAgentID_Name, @Description = @MJConversations_DefaultAgentID_Description, @IsArchived = @MJConversations_DefaultAgentID_IsArchived, @LinkedEntityID = @MJConversations_DefaultAgentID_LinkedEntityID, @LinkedRecordID = @MJConversations_DefaultAgentID_LinkedRecordID, @DataContextID = @MJConversations_DefaultAgentID_DataContextID, @Status = @MJConversations_DefaultAgentID_Status, @EnvironmentID = @MJConversations_DefaultAgentID_EnvironmentID, @ProjectID = @MJConversations_DefaultAgentID_ProjectID, @IsPinned = @MJConversations_DefaultAgentID_IsPinned, @TestRunID = @MJConversations_DefaultAgentID_TestRunID, @ApplicationScope = @MJConversations_DefaultAgentID_ApplicationScope, @ApplicationID = @MJConversations_DefaultAgentID_ApplicationID, @DefaultAgentID_Clear = 1, @DefaultAgentID = @MJConversations_DefaultAgentID_DefaultAgentID, @AdditionalData = @MJConversations_DefaultAgentID_AdditionalData, @RecordingFileID = @MJConversations_DefaultAgentID_RecordingFileID, @EgressID = @MJConversations_DefaultAgentID_EgressID, @VisitorKey = @MJConversations_DefaultAgentID_VisitorKey, @LastConversationID = @MJConversations_DefaultAgentID_LastConversationID, @AnchorType = @MJConversations_DefaultAgentID_AnchorType, @AnchorKey = @MJConversations_DefaultAgentID_AnchorKey, @AnchorMetadata = @MJConversations_DefaultAgentID_AnchorMetadata, @IsResolved = @MJConversations_DefaultAgentID_IsResolved, @ResolvedByUserID = @MJConversations_DefaultAgentID_ResolvedByUserID, @ResolvedAt = @MJConversations_DefaultAgentID_ResolvedAt, @TypeID = @MJConversations_DefaultAgentID_TypeID, @ParentID = @MJConversations_DefaultAgentID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_DefaultAgentID_cursor INTO @MJConversations_DefaultAgentIDID, @MJConversations_DefaultAgentID_UserID, @MJConversations_DefaultAgentID_ExternalID, @MJConversations_DefaultAgentID_Name, @MJConversations_DefaultAgentID_Description, @MJConversations_DefaultAgentID_IsArchived, @MJConversations_DefaultAgentID_LinkedEntityID, @MJConversations_DefaultAgentID_LinkedRecordID, @MJConversations_DefaultAgentID_DataContextID, @MJConversations_DefaultAgentID_Status, @MJConversations_DefaultAgentID_EnvironmentID, @MJConversations_DefaultAgentID_ProjectID, @MJConversations_DefaultAgentID_IsPinned, @MJConversations_DefaultAgentID_TestRunID, @MJConversations_DefaultAgentID_ApplicationScope, @MJConversations_DefaultAgentID_ApplicationID, @MJConversations_DefaultAgentID_DefaultAgentID, @MJConversations_DefaultAgentID_AdditionalData, @MJConversations_DefaultAgentID_RecordingFileID, @MJConversations_DefaultAgentID_EgressID, @MJConversations_DefaultAgentID_VisitorKey, @MJConversations_DefaultAgentID_LastConversationID, @MJConversations_DefaultAgentID_AnchorType, @MJConversations_DefaultAgentID_AnchorKey, @MJConversations_DefaultAgentID_AnchorMetadata, @MJConversations_DefaultAgentID_IsResolved, @MJConversations_DefaultAgentID_ResolvedByUserID, @MJConversations_DefaultAgentID_ResolvedAt, @MJConversations_DefaultAgentID_TypeID, @MJConversations_DefaultAgentID_ParentID
    END

    CLOSE cascade_update_MJConversations_DefaultAgentID_cursor
    DEALLOCATE cascade_update_MJConversations_DefaultAgentID_cursor
    
    -- Cascade update on EntityDocument using cursor to call spUpdateEntityDocument
    DECLARE @MJEntityDocuments_ReasoningAgentIDID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Name nvarchar(250)
    DECLARE @MJEntityDocuments_ReasoningAgentID_TypeID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_EntityID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Status nvarchar(15)
    DECLARE @MJEntityDocuments_ReasoningAgentID_TemplateID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_AIModelID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_VectorIndexID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Configuration nvarchar(MAX)
    DECLARE @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning bit
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningMode nvarchar(20)
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_AutomationLevel nvarchar(30)
    DECLARE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [TypeID], [EntityID], [VectorDatabaseID], [Status], [TemplateID], [AIModelID], [PotentialMatchThreshold], [AbsoluteMatchThreshold], [VectorIndexID], [Configuration], [EnableLLMReasoning], [ReasoningMode], [ReasoningThreshold], [ReasoningPromptID], [ReasoningAgentID], [AutomationLevel]
        FROM [${flyway:defaultSchema}].[EntityDocument]
        WHERE [ReasoningAgentID] = @ID

    OPEN cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    FETCH NEXT FROM cascade_update_MJEntityDocuments_ReasoningAgentID_cursor INTO @MJEntityDocuments_ReasoningAgentIDID, @MJEntityDocuments_ReasoningAgentID_Name, @MJEntityDocuments_ReasoningAgentID_TypeID, @MJEntityDocuments_ReasoningAgentID_EntityID, @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @MJEntityDocuments_ReasoningAgentID_Status, @MJEntityDocuments_ReasoningAgentID_TemplateID, @MJEntityDocuments_ReasoningAgentID_AIModelID, @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @MJEntityDocuments_ReasoningAgentID_Configuration, @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @MJEntityDocuments_ReasoningAgentID_AutomationLevel

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateEntityDocument] @ID = @MJEntityDocuments_ReasoningAgentIDID, @Name = @MJEntityDocuments_ReasoningAgentID_Name, @TypeID = @MJEntityDocuments_ReasoningAgentID_TypeID, @EntityID = @MJEntityDocuments_ReasoningAgentID_EntityID, @VectorDatabaseID = @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @Status = @MJEntityDocuments_ReasoningAgentID_Status, @TemplateID = @MJEntityDocuments_ReasoningAgentID_TemplateID, @AIModelID = @MJEntityDocuments_ReasoningAgentID_AIModelID, @PotentialMatchThreshold = @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @AbsoluteMatchThreshold = @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @VectorIndexID = @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @Configuration = @MJEntityDocuments_ReasoningAgentID_Configuration, @EnableLLMReasoning = @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @ReasoningMode = @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @ReasoningThreshold = @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @ReasoningPromptID = @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @ReasoningAgentID_Clear = 1, @ReasoningAgentID = @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @AutomationLevel = @MJEntityDocuments_ReasoningAgentID_AutomationLevel

        FETCH NEXT FROM cascade_update_MJEntityDocuments_ReasoningAgentID_cursor INTO @MJEntityDocuments_ReasoningAgentIDID, @MJEntityDocuments_ReasoningAgentID_Name, @MJEntityDocuments_ReasoningAgentID_TypeID, @MJEntityDocuments_ReasoningAgentID_EntityID, @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @MJEntityDocuments_ReasoningAgentID_Status, @MJEntityDocuments_ReasoningAgentID_TemplateID, @MJEntityDocuments_ReasoningAgentID_AIModelID, @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @MJEntityDocuments_ReasoningAgentID_Configuration, @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @MJEntityDocuments_ReasoningAgentID_AutomationLevel
    END

    CLOSE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    DEALLOCATE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    
    -- Cascade update on InboxAccount using cursor to call spUpdateInboxAccount
    DECLARE @MJInboxAccounts_AgentIDID uniqueidentifier
    DECLARE @MJInboxAccounts_AgentID_ChannelTypeID uniqueidentifier
    DECLARE @MJInboxAccounts_AgentID_OwnerUserID uniqueidentifier
    DECLARE @MJInboxAccounts_AgentID_UserConnectedAccountID uniqueidentifier
    DECLARE @MJInboxAccounts_AgentID_CredentialID uniqueidentifier
    DECLARE @MJInboxAccounts_AgentID_AccountScope nvarchar(30)
    DECLARE @MJInboxAccounts_AgentID_DisplayLabel nvarchar(200)
    DECLARE @MJInboxAccounts_AgentID_AddressOrHandle nvarchar(320)
    DECLARE @MJInboxAccounts_AgentID_SyncCursorJSON nvarchar(MAX)
    DECLARE @MJInboxAccounts_AgentID_SyncPolicyJSON nvarchar(MAX)
    DECLARE @MJInboxAccounts_AgentID_HealthStatus nvarchar(30)
    DECLARE @MJInboxAccounts_AgentID_LastSyncError nvarchar(MAX)
    DECLARE @MJInboxAccounts_AgentID_LastSyncedAt datetimeoffset
    DECLARE @MJInboxAccounts_AgentID_IsActive bit
    DECLARE @MJInboxAccounts_AgentID_AgentID uniqueidentifier
    DECLARE cascade_update_MJInboxAccounts_AgentID_cursor CURSOR FOR
        SELECT [ID], [ChannelTypeID], [OwnerUserID], [UserConnectedAccountID], [CredentialID], [AccountScope], [DisplayLabel], [AddressOrHandle], [SyncCursorJSON], [SyncPolicyJSON], [HealthStatus], [LastSyncError], [LastSyncedAt], [IsActive], [AgentID]
        FROM [${flyway:defaultSchema}].[InboxAccount]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJInboxAccounts_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJInboxAccounts_AgentID_cursor INTO @MJInboxAccounts_AgentIDID, @MJInboxAccounts_AgentID_ChannelTypeID, @MJInboxAccounts_AgentID_OwnerUserID, @MJInboxAccounts_AgentID_UserConnectedAccountID, @MJInboxAccounts_AgentID_CredentialID, @MJInboxAccounts_AgentID_AccountScope, @MJInboxAccounts_AgentID_DisplayLabel, @MJInboxAccounts_AgentID_AddressOrHandle, @MJInboxAccounts_AgentID_SyncCursorJSON, @MJInboxAccounts_AgentID_SyncPolicyJSON, @MJInboxAccounts_AgentID_HealthStatus, @MJInboxAccounts_AgentID_LastSyncError, @MJInboxAccounts_AgentID_LastSyncedAt, @MJInboxAccounts_AgentID_IsActive, @MJInboxAccounts_AgentID_AgentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInboxAccounts_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInboxAccount] @ID = @MJInboxAccounts_AgentIDID, @ChannelTypeID = @MJInboxAccounts_AgentID_ChannelTypeID, @OwnerUserID = @MJInboxAccounts_AgentID_OwnerUserID, @UserConnectedAccountID = @MJInboxAccounts_AgentID_UserConnectedAccountID, @CredentialID = @MJInboxAccounts_AgentID_CredentialID, @AccountScope = @MJInboxAccounts_AgentID_AccountScope, @DisplayLabel = @MJInboxAccounts_AgentID_DisplayLabel, @AddressOrHandle = @MJInboxAccounts_AgentID_AddressOrHandle, @SyncCursorJSON = @MJInboxAccounts_AgentID_SyncCursorJSON, @SyncPolicyJSON = @MJInboxAccounts_AgentID_SyncPolicyJSON, @HealthStatus = @MJInboxAccounts_AgentID_HealthStatus, @LastSyncError = @MJInboxAccounts_AgentID_LastSyncError, @LastSyncedAt = @MJInboxAccounts_AgentID_LastSyncedAt, @IsActive = @MJInboxAccounts_AgentID_IsActive, @AgentID_Clear = 1, @AgentID = @MJInboxAccounts_AgentID_AgentID

        FETCH NEXT FROM cascade_update_MJInboxAccounts_AgentID_cursor INTO @MJInboxAccounts_AgentIDID, @MJInboxAccounts_AgentID_ChannelTypeID, @MJInboxAccounts_AgentID_OwnerUserID, @MJInboxAccounts_AgentID_UserConnectedAccountID, @MJInboxAccounts_AgentID_CredentialID, @MJInboxAccounts_AgentID_AccountScope, @MJInboxAccounts_AgentID_DisplayLabel, @MJInboxAccounts_AgentID_AddressOrHandle, @MJInboxAccounts_AgentID_SyncCursorJSON, @MJInboxAccounts_AgentID_SyncPolicyJSON, @MJInboxAccounts_AgentID_HealthStatus, @MJInboxAccounts_AgentID_LastSyncError, @MJInboxAccounts_AgentID_LastSyncedAt, @MJInboxAccounts_AgentID_IsActive, @MJInboxAccounts_AgentID_AgentID
    END

    CLOSE cascade_update_MJInboxAccounts_AgentID_cursor
    DEALLOCATE cascade_update_MJInboxAccounts_AgentID_cursor
    
    -- Cascade update on InboxAgentExtension using cursor to call spUpdateInboxAgentExtension
    DECLARE @MJInboxAgentExtensions_AIAgentIDID uniqueidentifier
    DECLARE @MJInboxAgentExtensions_AIAgentID_Name nvarchar(100)
    DECLARE @MJInboxAgentExtensions_AIAgentID_DisplayName nvarchar(150)
    DECLARE @MJInboxAgentExtensions_AIAgentID_Description nvarchar(MAX)
    DECLARE @MJInboxAgentExtensions_AIAgentID_DriverClass nvarchar(255)
    DECLARE @MJInboxAgentExtensions_AIAgentID_AIAgentID uniqueidentifier
    DECLARE @MJInboxAgentExtensions_AIAgentID_UISlotsJSON nvarchar(MAX)
    DECLARE @MJInboxAgentExtensions_AIAgentID_SubscribedEventsJSON nvarchar(MAX)
    DECLARE @MJInboxAgentExtensions_AIAgentID_RequiredScopesJSON nvarchar(MAX)
    DECLARE @MJInboxAgentExtensions_AIAgentID_Priority int
    DECLARE @MJInboxAgentExtensions_AIAgentID_IsEnabled bit
    DECLARE cascade_update_MJInboxAgentExtensions_AIAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [DisplayName], [Description], [DriverClass], [AIAgentID], [UISlotsJSON], [SubscribedEventsJSON], [RequiredScopesJSON], [Priority], [IsEnabled]
        FROM [${flyway:defaultSchema}].[InboxAgentExtension]
        WHERE [AIAgentID] = @ID

    OPEN cascade_update_MJInboxAgentExtensions_AIAgentID_cursor
    FETCH NEXT FROM cascade_update_MJInboxAgentExtensions_AIAgentID_cursor INTO @MJInboxAgentExtensions_AIAgentIDID, @MJInboxAgentExtensions_AIAgentID_Name, @MJInboxAgentExtensions_AIAgentID_DisplayName, @MJInboxAgentExtensions_AIAgentID_Description, @MJInboxAgentExtensions_AIAgentID_DriverClass, @MJInboxAgentExtensions_AIAgentID_AIAgentID, @MJInboxAgentExtensions_AIAgentID_UISlotsJSON, @MJInboxAgentExtensions_AIAgentID_SubscribedEventsJSON, @MJInboxAgentExtensions_AIAgentID_RequiredScopesJSON, @MJInboxAgentExtensions_AIAgentID_Priority, @MJInboxAgentExtensions_AIAgentID_IsEnabled

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInboxAgentExtensions_AIAgentID_AIAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInboxAgentExtension] @ID = @MJInboxAgentExtensions_AIAgentIDID, @Name = @MJInboxAgentExtensions_AIAgentID_Name, @DisplayName = @MJInboxAgentExtensions_AIAgentID_DisplayName, @Description = @MJInboxAgentExtensions_AIAgentID_Description, @DriverClass = @MJInboxAgentExtensions_AIAgentID_DriverClass, @AIAgentID_Clear = 1, @AIAgentID = @MJInboxAgentExtensions_AIAgentID_AIAgentID, @UISlotsJSON = @MJInboxAgentExtensions_AIAgentID_UISlotsJSON, @SubscribedEventsJSON = @MJInboxAgentExtensions_AIAgentID_SubscribedEventsJSON, @RequiredScopesJSON = @MJInboxAgentExtensions_AIAgentID_RequiredScopesJSON, @Priority = @MJInboxAgentExtensions_AIAgentID_Priority, @IsEnabled = @MJInboxAgentExtensions_AIAgentID_IsEnabled

        FETCH NEXT FROM cascade_update_MJInboxAgentExtensions_AIAgentID_cursor INTO @MJInboxAgentExtensions_AIAgentIDID, @MJInboxAgentExtensions_AIAgentID_Name, @MJInboxAgentExtensions_AIAgentID_DisplayName, @MJInboxAgentExtensions_AIAgentID_Description, @MJInboxAgentExtensions_AIAgentID_DriverClass, @MJInboxAgentExtensions_AIAgentID_AIAgentID, @MJInboxAgentExtensions_AIAgentID_UISlotsJSON, @MJInboxAgentExtensions_AIAgentID_SubscribedEventsJSON, @MJInboxAgentExtensions_AIAgentID_RequiredScopesJSON, @MJInboxAgentExtensions_AIAgentID_Priority, @MJInboxAgentExtensions_AIAgentID_IsEnabled
    END

    CLOSE cascade_update_MJInboxAgentExtensions_AIAgentID_cursor
    DEALLOCATE cascade_update_MJInboxAgentExtensions_AIAgentID_cursor
    
    -- Cascade update on InteractionEvent using cursor to call spUpdateInteractionEvent
    DECLARE @MJInteractionEvents_ActorAgentIDID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_InteractionID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_EventType nvarchar(20)
    DECLARE @MJInteractionEvents_ActorAgentID_OccurredAt datetimeoffset
    DECLARE @MJInteractionEvents_ActorAgentID_ActorUserID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_ActorAgentID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_Details nvarchar(MAX)
    DECLARE cascade_update_MJInteractionEvents_ActorAgentID_cursor CURSOR FOR
        SELECT [ID], [InteractionID], [EventType], [OccurredAt], [ActorUserID], [ActorAgentID], [Details]
        FROM [${flyway:defaultSchema}].[InteractionEvent]
        WHERE [ActorAgentID] = @ID

    OPEN cascade_update_MJInteractionEvents_ActorAgentID_cursor
    FETCH NEXT FROM cascade_update_MJInteractionEvents_ActorAgentID_cursor INTO @MJInteractionEvents_ActorAgentIDID, @MJInteractionEvents_ActorAgentID_InteractionID, @MJInteractionEvents_ActorAgentID_EventType, @MJInteractionEvents_ActorAgentID_OccurredAt, @MJInteractionEvents_ActorAgentID_ActorUserID, @MJInteractionEvents_ActorAgentID_ActorAgentID, @MJInteractionEvents_ActorAgentID_Details

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInteractionEvents_ActorAgentID_ActorAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInteractionEvent] @ID = @MJInteractionEvents_ActorAgentIDID, @InteractionID = @MJInteractionEvents_ActorAgentID_InteractionID, @EventType = @MJInteractionEvents_ActorAgentID_EventType, @OccurredAt = @MJInteractionEvents_ActorAgentID_OccurredAt, @ActorUserID = @MJInteractionEvents_ActorAgentID_ActorUserID, @ActorAgentID_Clear = 1, @ActorAgentID = @MJInteractionEvents_ActorAgentID_ActorAgentID, @Details = @MJInteractionEvents_ActorAgentID_Details

        FETCH NEXT FROM cascade_update_MJInteractionEvents_ActorAgentID_cursor INTO @MJInteractionEvents_ActorAgentIDID, @MJInteractionEvents_ActorAgentID_InteractionID, @MJInteractionEvents_ActorAgentID_EventType, @MJInteractionEvents_ActorAgentID_OccurredAt, @MJInteractionEvents_ActorAgentID_ActorUserID, @MJInteractionEvents_ActorAgentID_ActorAgentID, @MJInteractionEvents_ActorAgentID_Details
    END

    CLOSE cascade_update_MJInteractionEvents_ActorAgentID_cursor
    DEALLOCATE cascade_update_MJInteractionEvents_ActorAgentID_cursor
    
    -- Cascade update on InteractionOffer using cursor to call spUpdateInteractionOffer
    DECLARE @MJInteractionOffers_OfferedByAgentIDID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_InteractionID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_TargetUserID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_Mode nvarchar(20)
    DECLARE @MJInteractionOffers_OfferedByAgentID_Status nvarchar(20)
    DECLARE @MJInteractionOffers_OfferedByAgentID_RoomName nvarchar(255)
    DECLARE @MJInteractionOffers_OfferedByAgentID_CallerLabel nvarchar(255)
    DECLARE @MJInteractionOffers_OfferedByAgentID_Summary nvarchar(MAX)
    DECLARE @MJInteractionOffers_OfferedByAgentID_OfferedAt datetimeoffset
    DECLARE @MJInteractionOffers_OfferedByAgentID_ExpiresAt datetimeoffset
    DECLARE @MJInteractionOffers_OfferedByAgentID_RespondedAt datetimeoffset
    DECLARE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor CURSOR FOR
        SELECT [ID], [InteractionID], [TargetUserID], [OfferedByAgentID], [Mode], [Status], [RoomName], [CallerLabel], [Summary], [OfferedAt], [ExpiresAt], [RespondedAt]
        FROM [${flyway:defaultSchema}].[InteractionOffer]
        WHERE [OfferedByAgentID] = @ID

    OPEN cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    FETCH NEXT FROM cascade_update_MJInteractionOffers_OfferedByAgentID_cursor INTO @MJInteractionOffers_OfferedByAgentIDID, @MJInteractionOffers_OfferedByAgentID_InteractionID, @MJInteractionOffers_OfferedByAgentID_TargetUserID, @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @MJInteractionOffers_OfferedByAgentID_Mode, @MJInteractionOffers_OfferedByAgentID_Status, @MJInteractionOffers_OfferedByAgentID_RoomName, @MJInteractionOffers_OfferedByAgentID_CallerLabel, @MJInteractionOffers_OfferedByAgentID_Summary, @MJInteractionOffers_OfferedByAgentID_OfferedAt, @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @MJInteractionOffers_OfferedByAgentID_RespondedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInteractionOffer] @ID = @MJInteractionOffers_OfferedByAgentIDID, @InteractionID = @MJInteractionOffers_OfferedByAgentID_InteractionID, @TargetUserID = @MJInteractionOffers_OfferedByAgentID_TargetUserID, @OfferedByAgentID_Clear = 1, @OfferedByAgentID = @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @Mode = @MJInteractionOffers_OfferedByAgentID_Mode, @Status = @MJInteractionOffers_OfferedByAgentID_Status, @RoomName = @MJInteractionOffers_OfferedByAgentID_RoomName, @CallerLabel = @MJInteractionOffers_OfferedByAgentID_CallerLabel, @Summary = @MJInteractionOffers_OfferedByAgentID_Summary, @OfferedAt = @MJInteractionOffers_OfferedByAgentID_OfferedAt, @ExpiresAt = @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @RespondedAt = @MJInteractionOffers_OfferedByAgentID_RespondedAt

        FETCH NEXT FROM cascade_update_MJInteractionOffers_OfferedByAgentID_cursor INTO @MJInteractionOffers_OfferedByAgentIDID, @MJInteractionOffers_OfferedByAgentID_InteractionID, @MJInteractionOffers_OfferedByAgentID_TargetUserID, @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @MJInteractionOffers_OfferedByAgentID_Mode, @MJInteractionOffers_OfferedByAgentID_Status, @MJInteractionOffers_OfferedByAgentID_RoomName, @MJInteractionOffers_OfferedByAgentID_CallerLabel, @MJInteractionOffers_OfferedByAgentID_Summary, @MJInteractionOffers_OfferedByAgentID_OfferedAt, @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @MJInteractionOffers_OfferedByAgentID_RespondedAt
    END

    CLOSE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    DEALLOCATE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    
    -- Cascade update on MeetingChatMessage using cursor to call spUpdateMeetingChatMessage
    DECLARE @MJMeetingChatMessages_SenderAgentIDID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_MeetingID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_SenderUserID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_SenderAgentID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_SenderIdentity nvarchar(255)
    DECLARE @MJMeetingChatMessages_SenderAgentID_SenderDisplayName nvarchar(255)
    DECLARE @MJMeetingChatMessages_SenderAgentID_Scope nvarchar(20)
    DECLARE @MJMeetingChatMessages_SenderAgentID_RecipientUserID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_RecipientIdentity nvarchar(255)
    DECLARE @MJMeetingChatMessages_SenderAgentID_ParentMessageID uniqueidentifier
    DECLARE @MJMeetingChatMessages_SenderAgentID_Body nvarchar(MAX)
    DECLARE @MJMeetingChatMessages_SenderAgentID_AttachmentsJSON nvarchar(MAX)
    DECLARE @MJMeetingChatMessages_SenderAgentID_ReactionsJSON nvarchar(MAX)
    DECLARE @MJMeetingChatMessages_SenderAgentID_SentAt datetimeoffset
    DECLARE @MJMeetingChatMessages_SenderAgentID_EditedAt datetimeoffset
    DECLARE @MJMeetingChatMessages_SenderAgentID_IsDeleted bit
    DECLARE cascade_update_MJMeetingChatMessages_SenderAgentID_cursor CURSOR FOR
        SELECT [ID], [MeetingID], [SenderUserID], [SenderAgentID], [SenderIdentity], [SenderDisplayName], [Scope], [RecipientUserID], [RecipientIdentity], [ParentMessageID], [Body], [AttachmentsJSON], [ReactionsJSON], [SentAt], [EditedAt], [IsDeleted]
        FROM [${flyway:defaultSchema}].[MeetingChatMessage]
        WHERE [SenderAgentID] = @ID

    OPEN cascade_update_MJMeetingChatMessages_SenderAgentID_cursor
    FETCH NEXT FROM cascade_update_MJMeetingChatMessages_SenderAgentID_cursor INTO @MJMeetingChatMessages_SenderAgentIDID, @MJMeetingChatMessages_SenderAgentID_MeetingID, @MJMeetingChatMessages_SenderAgentID_SenderUserID, @MJMeetingChatMessages_SenderAgentID_SenderAgentID, @MJMeetingChatMessages_SenderAgentID_SenderIdentity, @MJMeetingChatMessages_SenderAgentID_SenderDisplayName, @MJMeetingChatMessages_SenderAgentID_Scope, @MJMeetingChatMessages_SenderAgentID_RecipientUserID, @MJMeetingChatMessages_SenderAgentID_RecipientIdentity, @MJMeetingChatMessages_SenderAgentID_ParentMessageID, @MJMeetingChatMessages_SenderAgentID_Body, @MJMeetingChatMessages_SenderAgentID_AttachmentsJSON, @MJMeetingChatMessages_SenderAgentID_ReactionsJSON, @MJMeetingChatMessages_SenderAgentID_SentAt, @MJMeetingChatMessages_SenderAgentID_EditedAt, @MJMeetingChatMessages_SenderAgentID_IsDeleted

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJMeetingChatMessages_SenderAgentID_SenderAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateMeetingChatMessage] @ID = @MJMeetingChatMessages_SenderAgentIDID, @MeetingID = @MJMeetingChatMessages_SenderAgentID_MeetingID, @SenderUserID = @MJMeetingChatMessages_SenderAgentID_SenderUserID, @SenderAgentID_Clear = 1, @SenderAgentID = @MJMeetingChatMessages_SenderAgentID_SenderAgentID, @SenderIdentity = @MJMeetingChatMessages_SenderAgentID_SenderIdentity, @SenderDisplayName = @MJMeetingChatMessages_SenderAgentID_SenderDisplayName, @Scope = @MJMeetingChatMessages_SenderAgentID_Scope, @RecipientUserID = @MJMeetingChatMessages_SenderAgentID_RecipientUserID, @RecipientIdentity = @MJMeetingChatMessages_SenderAgentID_RecipientIdentity, @ParentMessageID = @MJMeetingChatMessages_SenderAgentID_ParentMessageID, @Body = @MJMeetingChatMessages_SenderAgentID_Body, @AttachmentsJSON = @MJMeetingChatMessages_SenderAgentID_AttachmentsJSON, @ReactionsJSON = @MJMeetingChatMessages_SenderAgentID_ReactionsJSON, @SentAt = @MJMeetingChatMessages_SenderAgentID_SentAt, @EditedAt = @MJMeetingChatMessages_SenderAgentID_EditedAt, @IsDeleted = @MJMeetingChatMessages_SenderAgentID_IsDeleted

        FETCH NEXT FROM cascade_update_MJMeetingChatMessages_SenderAgentID_cursor INTO @MJMeetingChatMessages_SenderAgentIDID, @MJMeetingChatMessages_SenderAgentID_MeetingID, @MJMeetingChatMessages_SenderAgentID_SenderUserID, @MJMeetingChatMessages_SenderAgentID_SenderAgentID, @MJMeetingChatMessages_SenderAgentID_SenderIdentity, @MJMeetingChatMessages_SenderAgentID_SenderDisplayName, @MJMeetingChatMessages_SenderAgentID_Scope, @MJMeetingChatMessages_SenderAgentID_RecipientUserID, @MJMeetingChatMessages_SenderAgentID_RecipientIdentity, @MJMeetingChatMessages_SenderAgentID_ParentMessageID, @MJMeetingChatMessages_SenderAgentID_Body, @MJMeetingChatMessages_SenderAgentID_AttachmentsJSON, @MJMeetingChatMessages_SenderAgentID_ReactionsJSON, @MJMeetingChatMessages_SenderAgentID_SentAt, @MJMeetingChatMessages_SenderAgentID_EditedAt, @MJMeetingChatMessages_SenderAgentID_IsDeleted
    END

    CLOSE cascade_update_MJMeetingChatMessages_SenderAgentID_cursor
    DEALLOCATE cascade_update_MJMeetingChatMessages_SenderAgentID_cursor
    
    -- Cascade update on MeetingParticipant using cursor to call spUpdateMeetingParticipant
    DECLARE @MJMeetingParticipants_AgentIDID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_MeetingID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_UserID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_AgentID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_ExternalName nvarchar(255)
    DECLARE @MJMeetingParticipants_AgentID_ExternalEmail nvarchar(255)
    DECLARE @MJMeetingParticipants_AgentID_ExternalPhone nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_Role nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_InviteStatus nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_JoinedAt datetimeoffset
    DECLARE @MJMeetingParticipants_AgentID_LeftAt datetimeoffset
    DECLARE @MJMeetingParticipants_AgentID_CanShareScreen bit
    DECLARE @MJMeetingParticipants_AgentID_PromotedToCoHostAt datetimeoffset
    DECLARE @MJMeetingParticipants_AgentID_BannedAt datetimeoffset
    DECLARE cascade_update_MJMeetingParticipants_AgentID_cursor CURSOR FOR
        SELECT [ID], [MeetingID], [UserID], [AgentID], [ExternalName], [ExternalEmail], [ExternalPhone], [Role], [InviteStatus], [JoinedAt], [LeftAt], [CanShareScreen], [PromotedToCoHostAt], [BannedAt]
        FROM [${flyway:defaultSchema}].[MeetingParticipant]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJMeetingParticipants_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJMeetingParticipants_AgentID_cursor INTO @MJMeetingParticipants_AgentIDID, @MJMeetingParticipants_AgentID_MeetingID, @MJMeetingParticipants_AgentID_UserID, @MJMeetingParticipants_AgentID_AgentID, @MJMeetingParticipants_AgentID_ExternalName, @MJMeetingParticipants_AgentID_ExternalEmail, @MJMeetingParticipants_AgentID_ExternalPhone, @MJMeetingParticipants_AgentID_Role, @MJMeetingParticipants_AgentID_InviteStatus, @MJMeetingParticipants_AgentID_JoinedAt, @MJMeetingParticipants_AgentID_LeftAt, @MJMeetingParticipants_AgentID_CanShareScreen, @MJMeetingParticipants_AgentID_PromotedToCoHostAt, @MJMeetingParticipants_AgentID_BannedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJMeetingParticipants_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateMeetingParticipant] @ID = @MJMeetingParticipants_AgentIDID, @MeetingID = @MJMeetingParticipants_AgentID_MeetingID, @UserID = @MJMeetingParticipants_AgentID_UserID, @AgentID_Clear = 1, @AgentID = @MJMeetingParticipants_AgentID_AgentID, @ExternalName = @MJMeetingParticipants_AgentID_ExternalName, @ExternalEmail = @MJMeetingParticipants_AgentID_ExternalEmail, @ExternalPhone = @MJMeetingParticipants_AgentID_ExternalPhone, @Role = @MJMeetingParticipants_AgentID_Role, @InviteStatus = @MJMeetingParticipants_AgentID_InviteStatus, @JoinedAt = @MJMeetingParticipants_AgentID_JoinedAt, @LeftAt = @MJMeetingParticipants_AgentID_LeftAt, @CanShareScreen = @MJMeetingParticipants_AgentID_CanShareScreen, @PromotedToCoHostAt = @MJMeetingParticipants_AgentID_PromotedToCoHostAt, @BannedAt = @MJMeetingParticipants_AgentID_BannedAt

        FETCH NEXT FROM cascade_update_MJMeetingParticipants_AgentID_cursor INTO @MJMeetingParticipants_AgentIDID, @MJMeetingParticipants_AgentID_MeetingID, @MJMeetingParticipants_AgentID_UserID, @MJMeetingParticipants_AgentID_AgentID, @MJMeetingParticipants_AgentID_ExternalName, @MJMeetingParticipants_AgentID_ExternalEmail, @MJMeetingParticipants_AgentID_ExternalPhone, @MJMeetingParticipants_AgentID_Role, @MJMeetingParticipants_AgentID_InviteStatus, @MJMeetingParticipants_AgentID_JoinedAt, @MJMeetingParticipants_AgentID_LeftAt, @MJMeetingParticipants_AgentID_CanShareScreen, @MJMeetingParticipants_AgentID_PromotedToCoHostAt, @MJMeetingParticipants_AgentID_BannedAt
    END

    CLOSE cascade_update_MJMeetingParticipants_AgentID_cursor
    DEALLOCATE cascade_update_MJMeetingParticipants_AgentID_cursor
    
    -- Cascade delete from MessagingAppAgent using cursor to call spDeleteMessagingAppAgent
    DECLARE @MJMessagingAppAgents_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJMessagingAppAgents_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MessagingAppAgent]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJMessagingAppAgents_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJMessagingAppAgents_AgentID_cursor INTO @MJMessagingAppAgents_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMessagingAppAgent] @ID = @MJMessagingAppAgents_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJMessagingAppAgents_AgentID_cursor INTO @MJMessagingAppAgents_AgentIDID
    END
    
    CLOSE cascade_delete_MJMessagingAppAgents_AgentID_cursor
    DEALLOCATE cascade_delete_MJMessagingAppAgents_AgentID_cursor
    
    -- Cascade update on RecordDigestType using cursor to call spUpdateRecordDigestType
    DECLARE @MJRecordDigestTypes_AgentIDID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_EntityID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_TypeKey nvarchar(150)
    DECLARE @MJRecordDigestTypes_AgentID_Name nvarchar(255)
    DECLARE @MJRecordDigestTypes_AgentID_Description nvarchar(MAX)
    DECLARE @MJRecordDigestTypes_AgentID_Purpose nvarchar(1000)
    DECLARE @MJRecordDigestTypes_AgentID_Instructions nvarchar(MAX)
    DECLARE @MJRecordDigestTypes_AgentID_TargetWords int
    DECLARE @MJRecordDigestTypes_AgentID_AgentID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_PromptID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_RunAsUserID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_ReaderRoleID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_BuilderRoleID uniqueidentifier
    DECLARE @MJRecordDigestTypes_AgentID_OwnerApp nvarchar(150)
    DECLARE @MJRecordDigestTypes_AgentID_MaxCostUSD decimal(18, 6)
    DECLARE @MJRecordDigestTypes_AgentID_MaxDurationSeconds int
    DECLARE @MJRecordDigestTypes_AgentID_MaxDepth int
    DECLARE @MJRecordDigestTypes_AgentID_MaxRecords int
    DECLARE @MJRecordDigestTypes_AgentID_IdentityMatchThreshold decimal(5, 4)
    DECLARE @MJRecordDigestTypes_AgentID_AllowPartialResults bit
    DECLARE @MJRecordDigestTypes_AgentID_PolicyJSON nvarchar(MAX)
    DECLARE @MJRecordDigestTypes_AgentID_Revision int
    DECLARE @MJRecordDigestTypes_AgentID_Status nvarchar(20)
    DECLARE cascade_update_MJRecordDigestTypes_AgentID_cursor CURSOR FOR
        SELECT [ID], [EntityID], [TypeKey], [Name], [Description], [Purpose], [Instructions], [TargetWords], [AgentID], [PromptID], [RunAsUserID], [ReaderRoleID], [BuilderRoleID], [OwnerApp], [MaxCostUSD], [MaxDurationSeconds], [MaxDepth], [MaxRecords], [IdentityMatchThreshold], [AllowPartialResults], [PolicyJSON], [Revision], [Status]
        FROM [${flyway:defaultSchema}].[RecordDigestType]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJRecordDigestTypes_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJRecordDigestTypes_AgentID_cursor INTO @MJRecordDigestTypes_AgentIDID, @MJRecordDigestTypes_AgentID_EntityID, @MJRecordDigestTypes_AgentID_TypeKey, @MJRecordDigestTypes_AgentID_Name, @MJRecordDigestTypes_AgentID_Description, @MJRecordDigestTypes_AgentID_Purpose, @MJRecordDigestTypes_AgentID_Instructions, @MJRecordDigestTypes_AgentID_TargetWords, @MJRecordDigestTypes_AgentID_AgentID, @MJRecordDigestTypes_AgentID_PromptID, @MJRecordDigestTypes_AgentID_RunAsUserID, @MJRecordDigestTypes_AgentID_ReaderRoleID, @MJRecordDigestTypes_AgentID_BuilderRoleID, @MJRecordDigestTypes_AgentID_OwnerApp, @MJRecordDigestTypes_AgentID_MaxCostUSD, @MJRecordDigestTypes_AgentID_MaxDurationSeconds, @MJRecordDigestTypes_AgentID_MaxDepth, @MJRecordDigestTypes_AgentID_MaxRecords, @MJRecordDigestTypes_AgentID_IdentityMatchThreshold, @MJRecordDigestTypes_AgentID_AllowPartialResults, @MJRecordDigestTypes_AgentID_PolicyJSON, @MJRecordDigestTypes_AgentID_Revision, @MJRecordDigestTypes_AgentID_Status

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRecordDigestTypes_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRecordDigestType] @ID = @MJRecordDigestTypes_AgentIDID, @EntityID = @MJRecordDigestTypes_AgentID_EntityID, @TypeKey = @MJRecordDigestTypes_AgentID_TypeKey, @Name = @MJRecordDigestTypes_AgentID_Name, @Description = @MJRecordDigestTypes_AgentID_Description, @Purpose = @MJRecordDigestTypes_AgentID_Purpose, @Instructions = @MJRecordDigestTypes_AgentID_Instructions, @TargetWords = @MJRecordDigestTypes_AgentID_TargetWords, @AgentID_Clear = 1, @AgentID = @MJRecordDigestTypes_AgentID_AgentID, @PromptID = @MJRecordDigestTypes_AgentID_PromptID, @RunAsUserID = @MJRecordDigestTypes_AgentID_RunAsUserID, @ReaderRoleID = @MJRecordDigestTypes_AgentID_ReaderRoleID, @BuilderRoleID = @MJRecordDigestTypes_AgentID_BuilderRoleID, @OwnerApp = @MJRecordDigestTypes_AgentID_OwnerApp, @MaxCostUSD = @MJRecordDigestTypes_AgentID_MaxCostUSD, @MaxDurationSeconds = @MJRecordDigestTypes_AgentID_MaxDurationSeconds, @MaxDepth = @MJRecordDigestTypes_AgentID_MaxDepth, @MaxRecords = @MJRecordDigestTypes_AgentID_MaxRecords, @IdentityMatchThreshold = @MJRecordDigestTypes_AgentID_IdentityMatchThreshold, @AllowPartialResults = @MJRecordDigestTypes_AgentID_AllowPartialResults, @PolicyJSON = @MJRecordDigestTypes_AgentID_PolicyJSON, @Revision = @MJRecordDigestTypes_AgentID_Revision, @Status = @MJRecordDigestTypes_AgentID_Status

        FETCH NEXT FROM cascade_update_MJRecordDigestTypes_AgentID_cursor INTO @MJRecordDigestTypes_AgentIDID, @MJRecordDigestTypes_AgentID_EntityID, @MJRecordDigestTypes_AgentID_TypeKey, @MJRecordDigestTypes_AgentID_Name, @MJRecordDigestTypes_AgentID_Description, @MJRecordDigestTypes_AgentID_Purpose, @MJRecordDigestTypes_AgentID_Instructions, @MJRecordDigestTypes_AgentID_TargetWords, @MJRecordDigestTypes_AgentID_AgentID, @MJRecordDigestTypes_AgentID_PromptID, @MJRecordDigestTypes_AgentID_RunAsUserID, @MJRecordDigestTypes_AgentID_ReaderRoleID, @MJRecordDigestTypes_AgentID_BuilderRoleID, @MJRecordDigestTypes_AgentID_OwnerApp, @MJRecordDigestTypes_AgentID_MaxCostUSD, @MJRecordDigestTypes_AgentID_MaxDurationSeconds, @MJRecordDigestTypes_AgentID_MaxDepth, @MJRecordDigestTypes_AgentID_MaxRecords, @MJRecordDigestTypes_AgentID_IdentityMatchThreshold, @MJRecordDigestTypes_AgentID_AllowPartialResults, @MJRecordDigestTypes_AgentID_PolicyJSON, @MJRecordDigestTypes_AgentID_Revision, @MJRecordDigestTypes_AgentID_Status
    END

    CLOSE cascade_update_MJRecordDigestTypes_AgentID_cursor
    DEALLOCATE cascade_update_MJRecordDigestTypes_AgentID_cursor
    
    -- Cascade update on RecordProcess using cursor to call spUpdateRecordProcess
    DECLARE @MJRecordProcesses_AgentIDID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_Name nvarchar(255)
    DECLARE @MJRecordProcesses_AgentID_Description nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_CategoryID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_EntityID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_Status nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_WorkType nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_ActionID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_AgentID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_PromptID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeType nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_ScopeViewID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeListID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeFilter nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_OnChangeEnabled bit
    DECLARE @MJRecordProcesses_AgentID_OnChangeInvocationType nvarchar(30)
    DECLARE @MJRecordProcesses_AgentID_OnChangeFilter nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_ScheduleEnabled bit
    DECLARE @MJRecordProcesses_AgentID_CronExpression nvarchar(120)
    DECLARE @MJRecordProcesses_AgentID_Timezone nvarchar(100)
    DECLARE @MJRecordProcesses_AgentID_OnDemandEnabled bit
    DECLARE @MJRecordProcesses_AgentID_InputMapping nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_OutputMapping nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_SkipUnchanged bit
    DECLARE @MJRecordProcesses_AgentID_WatermarkStrategy nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_BatchSize int
    DECLARE @MJRecordProcesses_AgentID_MaxConcurrency int
    DECLARE @MJRecordProcesses_AgentID_Configuration nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_ChallengerConfiguration nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_RedactionModeID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ExecutionMode nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_WorkQueueTopicID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_WorkQueueSubscriptionID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_RunAsUserID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_RunCostCapUSD decimal(18, 6)
    DECLARE @MJRecordProcesses_AgentID_CostCurrency nvarchar(10)
    DECLARE @MJRecordProcesses_AgentID_ScheduleMode nvarchar(30)
    DECLARE @MJRecordProcesses_AgentID_SpreadSlotSeed nvarchar(128)
    DECLARE @MJRecordProcesses_AgentID_MissedRunPolicy nvarchar(20)
    DECLARE cascade_update_MJRecordProcesses_AgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [CategoryID], [EntityID], [Status], [WorkType], [ActionID], [AgentID], [PromptID], [ScopeType], [ScopeViewID], [ScopeListID], [ScopeFilter], [OnChangeEnabled], [OnChangeInvocationType], [OnChangeFilter], [ScheduleEnabled], [CronExpression], [Timezone], [OnDemandEnabled], [InputMapping], [OutputMapping], [SkipUnchanged], [WatermarkStrategy], [BatchSize], [MaxConcurrency], [Configuration], [ChallengerConfiguration], [RedactionModeID], [ExecutionMode], [WorkQueueTopicID], [WorkQueueSubscriptionID], [RunAsUserID], [RunCostCapUSD], [CostCurrency], [ScheduleMode], [SpreadSlotSeed], [MissedRunPolicy]
        FROM [${flyway:defaultSchema}].[RecordProcess]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJRecordProcesses_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJRecordProcesses_AgentID_cursor INTO @MJRecordProcesses_AgentIDID, @MJRecordProcesses_AgentID_Name, @MJRecordProcesses_AgentID_Description, @MJRecordProcesses_AgentID_CategoryID, @MJRecordProcesses_AgentID_EntityID, @MJRecordProcesses_AgentID_Status, @MJRecordProcesses_AgentID_WorkType, @MJRecordProcesses_AgentID_ActionID, @MJRecordProcesses_AgentID_AgentID, @MJRecordProcesses_AgentID_PromptID, @MJRecordProcesses_AgentID_ScopeType, @MJRecordProcesses_AgentID_ScopeViewID, @MJRecordProcesses_AgentID_ScopeListID, @MJRecordProcesses_AgentID_ScopeFilter, @MJRecordProcesses_AgentID_OnChangeEnabled, @MJRecordProcesses_AgentID_OnChangeInvocationType, @MJRecordProcesses_AgentID_OnChangeFilter, @MJRecordProcesses_AgentID_ScheduleEnabled, @MJRecordProcesses_AgentID_CronExpression, @MJRecordProcesses_AgentID_Timezone, @MJRecordProcesses_AgentID_OnDemandEnabled, @MJRecordProcesses_AgentID_InputMapping, @MJRecordProcesses_AgentID_OutputMapping, @MJRecordProcesses_AgentID_SkipUnchanged, @MJRecordProcesses_AgentID_WatermarkStrategy, @MJRecordProcesses_AgentID_BatchSize, @MJRecordProcesses_AgentID_MaxConcurrency, @MJRecordProcesses_AgentID_Configuration, @MJRecordProcesses_AgentID_ChallengerConfiguration, @MJRecordProcesses_AgentID_RedactionModeID, @MJRecordProcesses_AgentID_ExecutionMode, @MJRecordProcesses_AgentID_WorkQueueTopicID, @MJRecordProcesses_AgentID_WorkQueueSubscriptionID, @MJRecordProcesses_AgentID_RunAsUserID, @MJRecordProcesses_AgentID_RunCostCapUSD, @MJRecordProcesses_AgentID_CostCurrency, @MJRecordProcesses_AgentID_ScheduleMode, @MJRecordProcesses_AgentID_SpreadSlotSeed, @MJRecordProcesses_AgentID_MissedRunPolicy

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRecordProcesses_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRecordProcess] @ID = @MJRecordProcesses_AgentIDID, @Name = @MJRecordProcesses_AgentID_Name, @Description = @MJRecordProcesses_AgentID_Description, @CategoryID = @MJRecordProcesses_AgentID_CategoryID, @EntityID = @MJRecordProcesses_AgentID_EntityID, @Status = @MJRecordProcesses_AgentID_Status, @WorkType = @MJRecordProcesses_AgentID_WorkType, @ActionID = @MJRecordProcesses_AgentID_ActionID, @AgentID_Clear = 1, @AgentID = @MJRecordProcesses_AgentID_AgentID, @PromptID = @MJRecordProcesses_AgentID_PromptID, @ScopeType = @MJRecordProcesses_AgentID_ScopeType, @ScopeViewID = @MJRecordProcesses_AgentID_ScopeViewID, @ScopeListID = @MJRecordProcesses_AgentID_ScopeListID, @ScopeFilter = @MJRecordProcesses_AgentID_ScopeFilter, @OnChangeEnabled = @MJRecordProcesses_AgentID_OnChangeEnabled, @OnChangeInvocationType = @MJRecordProcesses_AgentID_OnChangeInvocationType, @OnChangeFilter = @MJRecordProcesses_AgentID_OnChangeFilter, @ScheduleEnabled = @MJRecordProcesses_AgentID_ScheduleEnabled, @CronExpression = @MJRecordProcesses_AgentID_CronExpression, @Timezone = @MJRecordProcesses_AgentID_Timezone, @OnDemandEnabled = @MJRecordProcesses_AgentID_OnDemandEnabled, @InputMapping = @MJRecordProcesses_AgentID_InputMapping, @OutputMapping = @MJRecordProcesses_AgentID_OutputMapping, @SkipUnchanged = @MJRecordProcesses_AgentID_SkipUnchanged, @WatermarkStrategy = @MJRecordProcesses_AgentID_WatermarkStrategy, @BatchSize = @MJRecordProcesses_AgentID_BatchSize, @MaxConcurrency = @MJRecordProcesses_AgentID_MaxConcurrency, @Configuration = @MJRecordProcesses_AgentID_Configuration, @ChallengerConfiguration = @MJRecordProcesses_AgentID_ChallengerConfiguration, @RedactionModeID = @MJRecordProcesses_AgentID_RedactionModeID, @ExecutionMode = @MJRecordProcesses_AgentID_ExecutionMode, @WorkQueueTopicID = @MJRecordProcesses_AgentID_WorkQueueTopicID, @WorkQueueSubscriptionID = @MJRecordProcesses_AgentID_WorkQueueSubscriptionID, @RunAsUserID = @MJRecordProcesses_AgentID_RunAsUserID, @RunCostCapUSD = @MJRecordProcesses_AgentID_RunCostCapUSD, @CostCurrency = @MJRecordProcesses_AgentID_CostCurrency, @ScheduleMode = @MJRecordProcesses_AgentID_ScheduleMode, @SpreadSlotSeed = @MJRecordProcesses_AgentID_SpreadSlotSeed, @MissedRunPolicy = @MJRecordProcesses_AgentID_MissedRunPolicy

        FETCH NEXT FROM cascade_update_MJRecordProcesses_AgentID_cursor INTO @MJRecordProcesses_AgentIDID, @MJRecordProcesses_AgentID_Name, @MJRecordProcesses_AgentID_Description, @MJRecordProcesses_AgentID_CategoryID, @MJRecordProcesses_AgentID_EntityID, @MJRecordProcesses_AgentID_Status, @MJRecordProcesses_AgentID_WorkType, @MJRecordProcesses_AgentID_ActionID, @MJRecordProcesses_AgentID_AgentID, @MJRecordProcesses_AgentID_PromptID, @MJRecordProcesses_AgentID_ScopeType, @MJRecordProcesses_AgentID_ScopeViewID, @MJRecordProcesses_AgentID_ScopeListID, @MJRecordProcesses_AgentID_ScopeFilter, @MJRecordProcesses_AgentID_OnChangeEnabled, @MJRecordProcesses_AgentID_OnChangeInvocationType, @MJRecordProcesses_AgentID_OnChangeFilter, @MJRecordProcesses_AgentID_ScheduleEnabled, @MJRecordProcesses_AgentID_CronExpression, @MJRecordProcesses_AgentID_Timezone, @MJRecordProcesses_AgentID_OnDemandEnabled, @MJRecordProcesses_AgentID_InputMapping, @MJRecordProcesses_AgentID_OutputMapping, @MJRecordProcesses_AgentID_SkipUnchanged, @MJRecordProcesses_AgentID_WatermarkStrategy, @MJRecordProcesses_AgentID_BatchSize, @MJRecordProcesses_AgentID_MaxConcurrency, @MJRecordProcesses_AgentID_Configuration, @MJRecordProcesses_AgentID_ChallengerConfiguration, @MJRecordProcesses_AgentID_RedactionModeID, @MJRecordProcesses_AgentID_ExecutionMode, @MJRecordProcesses_AgentID_WorkQueueTopicID, @MJRecordProcesses_AgentID_WorkQueueSubscriptionID, @MJRecordProcesses_AgentID_RunAsUserID, @MJRecordProcesses_AgentID_RunCostCapUSD, @MJRecordProcesses_AgentID_CostCurrency, @MJRecordProcesses_AgentID_ScheduleMode, @MJRecordProcesses_AgentID_SpreadSlotSeed, @MJRecordProcesses_AgentID_MissedRunPolicy
    END

    CLOSE cascade_update_MJRecordProcesses_AgentID_cursor
    DEALLOCATE cascade_update_MJRecordProcesses_AgentID_cursor
    
    -- Cascade update on SearchExecutionLog using cursor to call spUpdateSearchExecutionLog
    DECLARE @MJSearchExecutionLogs_AIAgentIDID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_SearchScopeID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_UserID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_AIAgentID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_Query nvarchar(MAX)
    DECLARE @MJSearchExecutionLogs_AIAgentID_TotalDurationMs int
    DECLARE @MJSearchExecutionLogs_AIAgentID_ResultCount int
    DECLARE @MJSearchExecutionLogs_AIAgentID_RerankerName nvarchar(100)
    DECLARE @MJSearchExecutionLogs_AIAgentID_RerankerCostCents decimal(10, 4)
    DECLARE @MJSearchExecutionLogs_AIAgentID_Status nvarchar(20)
    DECLARE @MJSearchExecutionLogs_AIAgentID_FailureReason nvarchar(500)
    DECLARE @MJSearchExecutionLogs_AIAgentID_ProvidersJSON nvarchar(MAX)
    DECLARE @MJSearchExecutionLogs_AIAgentID_AISkillID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON nvarchar(MAX)
    DECLARE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor CURSOR FOR
        SELECT [ID], [SearchScopeID], [UserID], [AIAgentID], [Query], [TotalDurationMs], [ResultCount], [RerankerName], [RerankerCostCents], [Status], [FailureReason], [ProvidersJSON], [AISkillID], [PrimaryScopeRecordID], [ScopeDecisionJSON]
        FROM [${flyway:defaultSchema}].[SearchExecutionLog]
        WHERE [AIAgentID] = @ID

    OPEN cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    FETCH NEXT FROM cascade_update_MJSearchExecutionLogs_AIAgentID_cursor INTO @MJSearchExecutionLogs_AIAgentIDID, @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @MJSearchExecutionLogs_AIAgentID_UserID, @MJSearchExecutionLogs_AIAgentID_AIAgentID, @MJSearchExecutionLogs_AIAgentID_Query, @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @MJSearchExecutionLogs_AIAgentID_ResultCount, @MJSearchExecutionLogs_AIAgentID_RerankerName, @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @MJSearchExecutionLogs_AIAgentID_Status, @MJSearchExecutionLogs_AIAgentID_FailureReason, @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @MJSearchExecutionLogs_AIAgentID_AISkillID, @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJSearchExecutionLogs_AIAgentID_AIAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateSearchExecutionLog] @ID = @MJSearchExecutionLogs_AIAgentIDID, @SearchScopeID = @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @UserID = @MJSearchExecutionLogs_AIAgentID_UserID, @AIAgentID_Clear = 1, @AIAgentID = @MJSearchExecutionLogs_AIAgentID_AIAgentID, @Query = @MJSearchExecutionLogs_AIAgentID_Query, @TotalDurationMs = @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @ResultCount = @MJSearchExecutionLogs_AIAgentID_ResultCount, @RerankerName = @MJSearchExecutionLogs_AIAgentID_RerankerName, @RerankerCostCents = @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @Status = @MJSearchExecutionLogs_AIAgentID_Status, @FailureReason = @MJSearchExecutionLogs_AIAgentID_FailureReason, @ProvidersJSON = @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @AISkillID = @MJSearchExecutionLogs_AIAgentID_AISkillID, @PrimaryScopeRecordID = @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @ScopeDecisionJSON = @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON

        FETCH NEXT FROM cascade_update_MJSearchExecutionLogs_AIAgentID_cursor INTO @MJSearchExecutionLogs_AIAgentIDID, @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @MJSearchExecutionLogs_AIAgentID_UserID, @MJSearchExecutionLogs_AIAgentID_AIAgentID, @MJSearchExecutionLogs_AIAgentID_Query, @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @MJSearchExecutionLogs_AIAgentID_ResultCount, @MJSearchExecutionLogs_AIAgentID_RerankerName, @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @MJSearchExecutionLogs_AIAgentID_Status, @MJSearchExecutionLogs_AIAgentID_FailureReason, @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @MJSearchExecutionLogs_AIAgentID_AISkillID, @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON
    END

    CLOSE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    DEALLOCATE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    
    -- Cascade update on Task using cursor to call spUpdateTask
    DECLARE @MJTasks_AgentIDID uniqueidentifier
    DECLARE @MJTasks_AgentID_ParentID uniqueidentifier
    DECLARE @MJTasks_AgentID_Name nvarchar(255)
    DECLARE @MJTasks_AgentID_Description nvarchar(MAX)
    DECLARE @MJTasks_AgentID_TypeID uniqueidentifier
    DECLARE @MJTasks_AgentID_EnvironmentID uniqueidentifier
    DECLARE @MJTasks_AgentID_ProjectID uniqueidentifier
    DECLARE @MJTasks_AgentID_ConversationDetailID uniqueidentifier
    DECLARE @MJTasks_AgentID_UserID uniqueidentifier
    DECLARE @MJTasks_AgentID_AgentID uniqueidentifier
    DECLARE @MJTasks_AgentID_Status nvarchar(50)
    DECLARE @MJTasks_AgentID_PercentComplete int
    DECLARE @MJTasks_AgentID_DueAt datetimeoffset
    DECLARE @MJTasks_AgentID_StartedAt datetimeoffset
    DECLARE @MJTasks_AgentID_CompletedAt datetimeoffset
    DECLARE @MJTasks_AgentID_InputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentID_OutputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTasks_AgentID_AgentRunID uniqueidentifier
    DECLARE @MJTasks_AgentID_ClaimedBy nvarchar(100)
    DECLARE @MJTasks_AgentID_ClaimExpiresAt datetimeoffset
    DECLARE @MJTasks_AgentID_ActionID uniqueidentifier
    DECLARE @MJTasks_AgentID_StepType nvarchar(20)
    DECLARE @MJTasks_AgentID_PromptID uniqueidentifier
    DECLARE @MJTasks_AgentID_Configuration nvarchar(MAX)
    DECLARE @MJTasks_AgentID_SecurityEnvelope nvarchar(MAX)
    DECLARE @MJTasks_AgentID_CompensatesTaskID uniqueidentifier
    DECLARE @MJTasks_AgentID_CorrelationKey nvarchar(400)
    DECLARE @MJTasks_AgentID_AttemptCount int
    DECLARE @MJTasks_AgentID_NextAttemptAt datetimeoffset
    DECLARE cascade_update_MJTasks_AgentID_cursor CURSOR FOR
        SELECT [ID], [ParentID], [Name], [Description], [TypeID], [EnvironmentID], [ProjectID], [ConversationDetailID], [UserID], [AgentID], [Status], [PercentComplete], [DueAt], [StartedAt], [CompletedAt], [InputPayload], [OutputPayload], [ErrorMessage], [AgentRunID], [ClaimedBy], [ClaimExpiresAt], [ActionID], [StepType], [PromptID], [Configuration], [SecurityEnvelope], [CompensatesTaskID], [CorrelationKey], [AttemptCount], [NextAttemptAt]
        FROM [${flyway:defaultSchema}].[Task]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJTasks_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJTasks_AgentID_cursor INTO @MJTasks_AgentIDID, @MJTasks_AgentID_ParentID, @MJTasks_AgentID_Name, @MJTasks_AgentID_Description, @MJTasks_AgentID_TypeID, @MJTasks_AgentID_EnvironmentID, @MJTasks_AgentID_ProjectID, @MJTasks_AgentID_ConversationDetailID, @MJTasks_AgentID_UserID, @MJTasks_AgentID_AgentID, @MJTasks_AgentID_Status, @MJTasks_AgentID_PercentComplete, @MJTasks_AgentID_DueAt, @MJTasks_AgentID_StartedAt, @MJTasks_AgentID_CompletedAt, @MJTasks_AgentID_InputPayload, @MJTasks_AgentID_OutputPayload, @MJTasks_AgentID_ErrorMessage, @MJTasks_AgentID_AgentRunID, @MJTasks_AgentID_ClaimedBy, @MJTasks_AgentID_ClaimExpiresAt, @MJTasks_AgentID_ActionID, @MJTasks_AgentID_StepType, @MJTasks_AgentID_PromptID, @MJTasks_AgentID_Configuration, @MJTasks_AgentID_SecurityEnvelope, @MJTasks_AgentID_CompensatesTaskID, @MJTasks_AgentID_CorrelationKey, @MJTasks_AgentID_AttemptCount, @MJTasks_AgentID_NextAttemptAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTasks_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTask] @ID = @MJTasks_AgentIDID, @ParentID = @MJTasks_AgentID_ParentID, @Name = @MJTasks_AgentID_Name, @Description = @MJTasks_AgentID_Description, @TypeID = @MJTasks_AgentID_TypeID, @EnvironmentID = @MJTasks_AgentID_EnvironmentID, @ProjectID = @MJTasks_AgentID_ProjectID, @ConversationDetailID = @MJTasks_AgentID_ConversationDetailID, @UserID = @MJTasks_AgentID_UserID, @AgentID_Clear = 1, @AgentID = @MJTasks_AgentID_AgentID, @Status = @MJTasks_AgentID_Status, @PercentComplete = @MJTasks_AgentID_PercentComplete, @DueAt = @MJTasks_AgentID_DueAt, @StartedAt = @MJTasks_AgentID_StartedAt, @CompletedAt = @MJTasks_AgentID_CompletedAt, @InputPayload = @MJTasks_AgentID_InputPayload, @OutputPayload = @MJTasks_AgentID_OutputPayload, @ErrorMessage = @MJTasks_AgentID_ErrorMessage, @AgentRunID = @MJTasks_AgentID_AgentRunID, @ClaimedBy = @MJTasks_AgentID_ClaimedBy, @ClaimExpiresAt = @MJTasks_AgentID_ClaimExpiresAt, @ActionID = @MJTasks_AgentID_ActionID, @StepType = @MJTasks_AgentID_StepType, @PromptID = @MJTasks_AgentID_PromptID, @Configuration = @MJTasks_AgentID_Configuration, @SecurityEnvelope = @MJTasks_AgentID_SecurityEnvelope, @CompensatesTaskID = @MJTasks_AgentID_CompensatesTaskID, @CorrelationKey = @MJTasks_AgentID_CorrelationKey, @AttemptCount = @MJTasks_AgentID_AttemptCount, @NextAttemptAt = @MJTasks_AgentID_NextAttemptAt

        FETCH NEXT FROM cascade_update_MJTasks_AgentID_cursor INTO @MJTasks_AgentIDID, @MJTasks_AgentID_ParentID, @MJTasks_AgentID_Name, @MJTasks_AgentID_Description, @MJTasks_AgentID_TypeID, @MJTasks_AgentID_EnvironmentID, @MJTasks_AgentID_ProjectID, @MJTasks_AgentID_ConversationDetailID, @MJTasks_AgentID_UserID, @MJTasks_AgentID_AgentID, @MJTasks_AgentID_Status, @MJTasks_AgentID_PercentComplete, @MJTasks_AgentID_DueAt, @MJTasks_AgentID_StartedAt, @MJTasks_AgentID_CompletedAt, @MJTasks_AgentID_InputPayload, @MJTasks_AgentID_OutputPayload, @MJTasks_AgentID_ErrorMessage, @MJTasks_AgentID_AgentRunID, @MJTasks_AgentID_ClaimedBy, @MJTasks_AgentID_ClaimExpiresAt, @MJTasks_AgentID_ActionID, @MJTasks_AgentID_StepType, @MJTasks_AgentID_PromptID, @MJTasks_AgentID_Configuration, @MJTasks_AgentID_SecurityEnvelope, @MJTasks_AgentID_CompensatesTaskID, @MJTasks_AgentID_CorrelationKey, @MJTasks_AgentID_AttemptCount, @MJTasks_AgentID_NextAttemptAt
    END

    CLOSE cascade_update_MJTasks_AgentID_cursor
    DEALLOCATE cascade_update_MJTasks_AgentID_cursor
    
    -- Cascade update on Tour using cursor to call spUpdateTour
    DECLARE @MJTours_GuideAgentIDID uniqueidentifier
    DECLARE @MJTours_GuideAgentID_Name nvarchar(255)
    DECLARE @MJTours_GuideAgentID_TourKey nvarchar(150)
    DECLARE @MJTours_GuideAgentID_Description nvarchar(MAX)
    DECLARE @MJTours_GuideAgentID_ApplicationID uniqueidentifier
    DECLARE @MJTours_GuideAgentID_RunInAuthenticatedHosts bit
    DECLARE @MJTours_GuideAgentID_Status nvarchar(20)
    DECLARE @MJTours_GuideAgentID_CurrentVersionID uniqueidentifier
    DECLARE @MJTours_GuideAgentID_EstimatedMinutes int
    DECLARE @MJTours_GuideAgentID_AudienceFilter nvarchar(MAX)
    DECLARE @MJTours_GuideAgentID_LaunchPolicy nvarchar(MAX)
    DECLARE @MJTours_GuideAgentID_Priority int
    DECLARE @MJTours_GuideAgentID_ThrottleTags nvarchar(500)
    DECLARE @MJTours_GuideAgentID_DefaultGuideMode nvarchar(20)
    DECLARE @MJTours_GuideAgentID_AllowAgentActions bit
    DECLARE @MJTours_GuideAgentID_GuideAgentID uniqueidentifier
    DECLARE @MJTours_GuideAgentID_DriverClass nvarchar(255)
    DECLARE @MJTours_GuideAgentID_PresenterClass nvarchar(255)
    DECLARE @MJTours_GuideAgentID_Goal nvarchar(MAX)
    DECLARE @MJTours_GuideAgentID_StartLocation nvarchar(MAX)
    DECLARE @MJTours_GuideAgentID_VersionTag nvarchar(50)
    DECLARE @MJTours_GuideAgentID_Configuration nvarchar(MAX)
    DECLARE cascade_update_MJTours_GuideAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [TourKey], [Description], [ApplicationID], [RunInAuthenticatedHosts], [Status], [CurrentVersionID], [EstimatedMinutes], [AudienceFilter], [LaunchPolicy], [Priority], [ThrottleTags], [DefaultGuideMode], [AllowAgentActions], [GuideAgentID], [DriverClass], [PresenterClass], [Goal], [StartLocation], [VersionTag], [Configuration]
        FROM [${flyway:defaultSchema}].[Tour]
        WHERE [GuideAgentID] = @ID

    OPEN cascade_update_MJTours_GuideAgentID_cursor
    FETCH NEXT FROM cascade_update_MJTours_GuideAgentID_cursor INTO @MJTours_GuideAgentIDID, @MJTours_GuideAgentID_Name, @MJTours_GuideAgentID_TourKey, @MJTours_GuideAgentID_Description, @MJTours_GuideAgentID_ApplicationID, @MJTours_GuideAgentID_RunInAuthenticatedHosts, @MJTours_GuideAgentID_Status, @MJTours_GuideAgentID_CurrentVersionID, @MJTours_GuideAgentID_EstimatedMinutes, @MJTours_GuideAgentID_AudienceFilter, @MJTours_GuideAgentID_LaunchPolicy, @MJTours_GuideAgentID_Priority, @MJTours_GuideAgentID_ThrottleTags, @MJTours_GuideAgentID_DefaultGuideMode, @MJTours_GuideAgentID_AllowAgentActions, @MJTours_GuideAgentID_GuideAgentID, @MJTours_GuideAgentID_DriverClass, @MJTours_GuideAgentID_PresenterClass, @MJTours_GuideAgentID_Goal, @MJTours_GuideAgentID_StartLocation, @MJTours_GuideAgentID_VersionTag, @MJTours_GuideAgentID_Configuration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTours_GuideAgentID_GuideAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTour] @ID = @MJTours_GuideAgentIDID, @Name = @MJTours_GuideAgentID_Name, @TourKey = @MJTours_GuideAgentID_TourKey, @Description = @MJTours_GuideAgentID_Description, @ApplicationID = @MJTours_GuideAgentID_ApplicationID, @RunInAuthenticatedHosts = @MJTours_GuideAgentID_RunInAuthenticatedHosts, @Status = @MJTours_GuideAgentID_Status, @CurrentVersionID = @MJTours_GuideAgentID_CurrentVersionID, @EstimatedMinutes = @MJTours_GuideAgentID_EstimatedMinutes, @AudienceFilter = @MJTours_GuideAgentID_AudienceFilter, @LaunchPolicy = @MJTours_GuideAgentID_LaunchPolicy, @Priority = @MJTours_GuideAgentID_Priority, @ThrottleTags = @MJTours_GuideAgentID_ThrottleTags, @DefaultGuideMode = @MJTours_GuideAgentID_DefaultGuideMode, @AllowAgentActions = @MJTours_GuideAgentID_AllowAgentActions, @GuideAgentID_Clear = 1, @GuideAgentID = @MJTours_GuideAgentID_GuideAgentID, @DriverClass = @MJTours_GuideAgentID_DriverClass, @PresenterClass = @MJTours_GuideAgentID_PresenterClass, @Goal = @MJTours_GuideAgentID_Goal, @StartLocation = @MJTours_GuideAgentID_StartLocation, @VersionTag = @MJTours_GuideAgentID_VersionTag, @Configuration = @MJTours_GuideAgentID_Configuration

        FETCH NEXT FROM cascade_update_MJTours_GuideAgentID_cursor INTO @MJTours_GuideAgentIDID, @MJTours_GuideAgentID_Name, @MJTours_GuideAgentID_TourKey, @MJTours_GuideAgentID_Description, @MJTours_GuideAgentID_ApplicationID, @MJTours_GuideAgentID_RunInAuthenticatedHosts, @MJTours_GuideAgentID_Status, @MJTours_GuideAgentID_CurrentVersionID, @MJTours_GuideAgentID_EstimatedMinutes, @MJTours_GuideAgentID_AudienceFilter, @MJTours_GuideAgentID_LaunchPolicy, @MJTours_GuideAgentID_Priority, @MJTours_GuideAgentID_ThrottleTags, @MJTours_GuideAgentID_DefaultGuideMode, @MJTours_GuideAgentID_AllowAgentActions, @MJTours_GuideAgentID_GuideAgentID, @MJTours_GuideAgentID_DriverClass, @MJTours_GuideAgentID_PresenterClass, @MJTours_GuideAgentID_Goal, @MJTours_GuideAgentID_StartLocation, @MJTours_GuideAgentID_VersionTag, @MJTours_GuideAgentID_Configuration
    END

    CLOSE cascade_update_MJTours_GuideAgentID_cursor
    DEALLOCATE cascade_update_MJTours_GuideAgentID_cursor
    
    -- Cascade delete from WorkflowEnrollment using cursor to call spDeleteWorkflowEnrollment
    DECLARE @MJWorkflowEnrollments_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJWorkflowEnrollments_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[WorkflowEnrollment]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJWorkflowEnrollments_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJWorkflowEnrollments_AgentID_cursor INTO @MJWorkflowEnrollments_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteWorkflowEnrollment] @ID = @MJWorkflowEnrollments_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJWorkflowEnrollments_AgentID_cursor INTO @MJWorkflowEnrollments_AgentIDID
    END
    
    CLOSE cascade_delete_MJWorkflowEnrollments_AgentID_cursor
    DEALLOCATE cascade_delete_MJWorkflowEnrollments_AgentID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgent]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Agents */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Prompts */
-----------------------------------------------------------------

/* Register virtual RelatedEntityNameFieldMap EntityFields projected by vwInboxAccounts and vwInboxMessages */
      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '16e9516f-1068-45a4-b168-9003fd4d9c67' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'Agent')) BEGIN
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
            '16e9516f-1068-45a4-b168-9003fd4d9c67',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'Agent',
            'Agent',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b4b6bd5-9ae3-4edb-b568-1dba8958c85e' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AgentHandledByRun')) BEGIN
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
            '1b4b6bd5-9ae3-4edb-b568-1dba8958c85e',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AgentHandledByRun',
            'Agent Handled By Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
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
GO
