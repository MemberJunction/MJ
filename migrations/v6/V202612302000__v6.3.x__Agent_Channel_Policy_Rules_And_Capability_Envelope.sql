-- Slice 1C: Agent Channel Policy Rules (CompositeFilter + strict intersection allowlists),
-- persisted CapabilityEnvelopeJSON on AIAgentRun, and durable multi-pod channel rate/spend ledgers.

-- 1. Persisted server-enforced CapabilityEnvelopeJSON on AIAgentRun
--    Enforced across prompt construction, skill activation, sub-agent spawn, resume, and action execution.
ALTER TABLE [${flyway:defaultSchema}].[AIAgentRun]
    ADD [CapabilityEnvelopeJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Server-persisted capability envelope JSON restricting allowed actions, sub-agents, skills, bound parameters, taint, and isolation mode across resume, skill activation, and sub-agent delegation.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentRun',
    @level2type = N'COLUMN', @level2name = N'CapabilityEnvelopeJSON';
GO

-- 2. Child policy rules table under AIAgentUserPolicyCommunicationChannel
CREATE TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] (
    [ID]                                    UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_ID] DEFAULT (NEWSEQUENTIALID()),
    [AgentUserPolicyCommunicationChannelID] UNIQUEIDENTIFIER NOT NULL,
    [Name]                                  NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS    NOT NULL,
    [Description]                           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NULL,
    [RuleOrder]                             INT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_RuleOrder] DEFAULT (100),
    [IsActive]                              BIT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_IsActive] DEFAULT (1),
    [FilterJSON]                            NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NOT NULL,
    [AllowedActionIDsJSON]                  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NULL,
    [AllowedSubAgentIDsJSON]                NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NULL,
    [AllowedSkillIDsJSON]                   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NULL,
    [BoundActionParamsJSON]                 NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS    NULL,
    [RequiresApproval]                      BIT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_RequiresApproval] DEFAULT (1),
    [AllowExternalSend]                     BIT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_AllowExternalSend] DEFAULT (0),
    [MaxAgentTurnsPerThread]                INT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_MaxAgentTurnsPerThread] DEFAULT (3),
    [MaxRepliesPerThreadPerHour]            INT              NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_MaxRepliesPerThreadPerHour] DEFAULT (5),
    [DailySpendCapUSD]                      DECIMAL(12, 4)   NULL,
    [PerSenderDailySpendCapUSD]             DECIMAL(12, 4)   NULL,
    [IsolationMode]                         NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS     NOT NULL CONSTRAINT [DF_AIAgentChannelPolicyRule_IsolationMode] DEFAULT (N'CleanContext'),
    [PresetKey]                             NVARCHAR(60) COLLATE SQL_Latin1_General_CP1_CI_AS     NULL,
    CONSTRAINT [PK_AIAgentChannelPolicyRule] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_AIAgentChannelPolicyRule_Channel]
        FOREIGN KEY ([AgentUserPolicyCommunicationChannelID])
        REFERENCES [${flyway:defaultSchema}].[AIAgentUserPolicyCommunicationChannel]([ID])
        ON DELETE CASCADE,
    CONSTRAINT [CK_AIAgentChannelPolicyRule_MaxAgentTurnsPerThread]
        CHECK ([MaxAgentTurnsPerThread] >= 0),
    CONSTRAINT [CK_AIAgentChannelPolicyRule_MaxRepliesPerThreadPerHour]
        CHECK ([MaxRepliesPerThreadPerHour] >= 0),
    CONSTRAINT [CK_AIAgentChannelPolicyRule_DailySpendCapUSD]
        CHECK ([DailySpendCapUSD] IS NULL OR [DailySpendCapUSD] >= 0),
    CONSTRAINT [CK_AIAgentChannelPolicyRule_PerSenderDailySpendCapUSD]
        CHECK ([PerSenderDailySpendCapUSD] IS NULL OR [PerSenderDailySpendCapUSD] >= 0),
    CONSTRAINT [CK_AIAgentChannelPolicyRule_IsolationMode]
        CHECK ([IsolationMode] IN (N'CleanContext', N'HomeThread'))
);
GO

CREATE NONCLUSTERED INDEX [IX_AIAgentChannelPolicyRule_Channel_Order]
    ON [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ([AgentUserPolicyCommunicationChannelID], [IsActive], [RuleOrder]);
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Explicit allowlist channel policy rules evaluated with strict intersection (weakest wins) to compute a run CapabilityEnvelope.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Allowlisted CompositeFilter JSON predicate evaluated against server-computed Sender.*, Thread.*, and Message.* attributes.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'FilterJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of permitted MJ: Actions UUIDs. Empty or NULL grants zero actions.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'AllowedActionIDsJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Context isolation mode enforced for matching runs (CleanContext omits Home Thread, memory notes, Canon, and data sources; HomeThread is permitted only for private owner runs).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'IsolationMode';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Unique identifier for the agent channel policy rule.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'ID';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Foreign key to the parent agent user policy communication channel.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'AgentUserPolicyCommunicationChannelID';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-readable name describing this channel policy rule.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'Name';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional plain-English explanation of when this rule matches and what it permits.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'Description';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Deterministic sort order used when displaying and evaluating channel policy rules.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'RuleOrder';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'When 1, this rule participates in channel policy evaluation; inactive rules are ignored.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of allowed Sub-Agent IDs for matching inbound turns; empty or NULL grants zero sub-agents.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'AllowedSubAgentIDsJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of allowed AI Skill IDs for matching inbound turns; empty or NULL grants zero skills.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'AllowedSkillIDsJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional JSON map of server-enforced parameter bindings pinned onto specific allowed actions.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'BoundActionParamsJSON';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'When 1, side-effect actions and external replies require explicit owner approval before executing.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'RequiresApproval';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'When 1, permits external outbound delivery without manual approval when also permitted by org policy.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'AllowExternalSend';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Maximum consecutive autonomous agent turns permitted on a single thread before loop-breaker halts.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'MaxAgentTurnsPerThread';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Maximum outbound replies permitted on a single thread within any rolling one-hour window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'MaxRepliesPerThreadPerHour';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional daily AI spend ceiling in USD for runs matched under this rule.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'DailySpendCapUSD';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional per-sender daily AI spend ceiling in USD to contain inbound floods.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'PerSenderDailySpendCapUSD';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional starter preset identifier linking this rule to a ready-made plain-English template.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelPolicyRule',
    @level2type = N'COLUMN', @level2name = N'PresetKey';
GO

-- 3. Durable multi-pod rate, loop-breaker, and daily spend ledger for agent channels
CREATE TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] (
    [ID]             UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_AIAgentChannelRateLedger_ID] DEFAULT (NEWSEQUENTIALID()),
    [AgentID]        UNIQUEIDENTIFIER NOT NULL,
    [OwnerUserID]    UNIQUEIDENTIFIER NOT NULL,
    [ChannelKey]     NVARCHAR(40) COLLATE SQL_Latin1_General_CP1_CI_AS     NOT NULL,
    [BucketType]     NVARCHAR(40) COLLATE SQL_Latin1_General_CP1_CI_AS     NOT NULL,
    [BucketKey]      NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS    NOT NULL,
    [WindowStart]    DATETIMEOFFSET   NOT NULL,
    [WindowEnd]      DATETIMEOFFSET   NOT NULL,
    [EventCount]     INT              NOT NULL CONSTRAINT [DF_AIAgentChannelRateLedger_EventCount] DEFAULT (0),
    [SpendUSD]       DECIMAL(12, 6)   NOT NULL CONSTRAINT [DF_AIAgentChannelRateLedger_SpendUSD] DEFAULT (0),
    [AlertSentAt]    DATETIMEOFFSET   NULL,
    CONSTRAINT [PK_AIAgentChannelRateLedger] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_AIAgentChannelRateLedger_Agent]
        FOREIGN KEY ([AgentID]) REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID]),
    CONSTRAINT [FK_AIAgentChannelRateLedger_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_AIAgentChannelRateLedger_BucketType]
        CHECK ([BucketType] IN (N'ThreadAgentTurns', N'ThreadHourlyReplies', N'SenderDailySpend', N'AgentDailySpend', N'OrgDailySpend', N'PoliteDeclineDaily')),
    CONSTRAINT [CK_AIAgentChannelRateLedger_EventCount]
        CHECK ([EventCount] >= 0),
    CONSTRAINT [CK_AIAgentChannelRateLedger_SpendUSD]
        CHECK ([SpendUSD] >= 0),
    CONSTRAINT [CK_AIAgentChannelRateLedger_WindowOrder]
        CHECK ([WindowEnd] > [WindowStart])
);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_AIAgentChannelRateLedger_Scope]
    ON [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ([AgentID], [OwnerUserID], [ChannelKey], [BucketType], [BucketKey], [WindowStart]);
GO

CREATE NONCLUSTERED INDEX [IX_AIAgentChannelRateLedger_WindowEnd]
    ON [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ([WindowEnd]);
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Durable multi-pod ledger tracking agent channel turn loops, hourly thread reply counts, per-sender/agent/org daily spend ceilings, and polite-decline rate limits.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Unique identifier for the channel rate ledger bucket row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'ID';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Foreign key to the AI Agent whose channel activity is metered in this ledger row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'AgentID';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Foreign key to the owning User for this agent channel ledger bucket.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'OwnerUserID';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Communication channel key (for example email or sms) scoped to this rate bucket.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'ChannelKey';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Ledger bucket category (ThreadAgentTurns, ThreadHourlyReplies, SenderDailySpend, AgentDailySpend, OrgDailySpend, or PoliteDeclineDaily).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'BucketType';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Normalized scope identifier within BucketType (such as thread ID, sender address, or agent ID).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'BucketKey';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Inclusive UTC start timestamp of this fixed rate or spend window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'WindowStart';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Exclusive UTC end timestamp of this fixed rate or spend window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'WindowEnd';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Cumulative count of metered turns, replies, or polite declines recorded in this window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'EventCount';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Cumulative AI spend in USD recorded in this window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'SpendUSD';
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'UTC timestamp when an owner cap-breach alert was sent for this bucket, preventing duplicate alerts.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentChannelRateLedger',
    @level2type = N'COLUMN', @level2name = N'AlertSentAt';
GO























































/* SQL text to create new entities, fields, views, and procedures for Slice 1C */
/* Generated by MemberJunction CodeGen — DO NOT EDIT BELOW THIS LINE */
/* SQL generated to create new entity MJ: AI Agent Channel Policy Rules */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '8ae982bd-7f52-4d36-8e65-3122bc1ab5ab',
         'MJ: AI Agent Channel Policy Rules',
         'AI Agent Channel Policy Rules',
         'Explicit allowlist channel policy rules evaluated with strict intersection (weakest wins) to compute a run CapabilityEnvelope.',
         NULL,
         'AIAgentChannelPolicyRule',
         'vwAIAgentChannelPolicyRules',
         '${flyway:defaultSchema}',
         1,
         1,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );


/* SQL generated to add entity MJ: AI Agent Channel Policy Rules to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '8ae982bd-7f52-4d36-8e65-3122bc1ab5ab', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: AI Agent Channel Policy Rules for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: AI Agent Channel Policy Rules for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: AI Agent Channel Policy Rules for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ae982bd-7f52-4d36-8e65-3122bc1ab5ab' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: AI Agent Channel Rate Ledgers */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '333e82c7-be34-4ff4-a51a-c71cfc79146a',
         'MJ: AI Agent Channel Rate Ledgers',
         'AI Agent Channel Rate Ledgers',
         'Durable multi-pod ledger tracking agent channel turn loops, hourly thread reply counts, per-sender/agent/org daily spend ceilings, and polite-decline rate limits.',
         NULL,
         'AIAgentChannelRateLedger',
         'vwAIAgentChannelRateLedgers',
         '${flyway:defaultSchema}',
         1,
         1,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );


/* SQL generated to add entity MJ: AI Agent Channel Rate Ledgers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '333e82c7-be34-4ff4-a51a-c71cfc79146a', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: AI Agent Channel Rate Ledgers for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: AI Agent Channel Rate Ledgers for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: AI Agent Channel Rate Ledgers for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('333e82c7-be34-4ff4-a51a-c71cfc79146a' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
UPDATE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ADD CONSTRAINT [DF___mj_AIAgentChannelPolicyRule___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
UPDATE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelPolicyRule */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ADD CONSTRAINT [DF___mj_AIAgentChannelPolicyRule___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
UPDATE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ADD CONSTRAINT [DF___mj_AIAgentChannelRateLedger___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
UPDATE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentChannelRateLedger */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ADD CONSTRAINT [DF___mj_AIAgentChannelRateLedger___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to insert 37 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '79e9b5ad-bda1-4255-8f40-14faed2c57ef' OR (EntityID = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND Name = 'CapabilityEnvelopeJSON')) BEGIN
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
            '79e9b5ad-bda1-4255-8f40-14faed2c57ef',
            '5190AF93-4C39-4429-BDAA-0AEB492A0256', -- Entity: MJ: AI Agent Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256'),
            'CapabilityEnvelopeJSON',
            'Capability Envelope JSON',
            'Server-persisted capability envelope JSON restricting allowed actions, sub-agents, skills, bound parameters, taint, and isolation mode across resume, skill activation, and sub-agent delegation.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5c04f9e7-830c-42c4-9b79-76ab4cbc6c7a' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'ID')) BEGIN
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
            '5c04f9e7-830c-42c4-9b79-76ab4cbc6c7a',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'ID',
            'ID',
            'Unique identifier for the agent channel policy rule.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f7a17c7a-6908-47cb-b72b-627a9d07731d' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'AgentUserPolicyCommunicationChannelID')) BEGIN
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
            'f7a17c7a-6908-47cb-b72b-627a9d07731d',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'AgentUserPolicyCommunicationChannelID',
            'Agent User Policy Communication Channel ID',
            'Foreign key to the parent agent user policy communication channel.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            '0BD74CB0-4984-4684-8D14-C396CB04C76D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c2fe1b48-3e84-4fcb-8e06-95c457bc60c2' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'Name')) BEGIN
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
            'c2fe1b48-3e84-4fcb-8e06-95c457bc60c2',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'Name',
            'Name',
            'Human-readable name describing this channel policy rule.',
            'nvarchar',
            400,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2d27618c-98b4-4d83-8367-78b1279312d2' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'Description')) BEGIN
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
            '2d27618c-98b4-4d83-8367-78b1279312d2',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'Description',
            'Description',
            'Optional plain-English explanation of when this rule matches and what it permits.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9d64a150-d931-4ed5-a97e-ad86320fe160' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'RuleOrder')) BEGIN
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
            '9d64a150-d931-4ed5-a97e-ad86320fe160',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'RuleOrder',
            'Rule Order',
            'Deterministic sort order used when displaying and evaluating channel policy rules.',
            'int',
            4,
            10,
            0,
            0,
            '(100)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5724677e-1483-48d0-bb98-d6b3ae0db911' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'IsActive')) BEGIN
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
            '5724677e-1483-48d0-bb98-d6b3ae0db911',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'IsActive',
            'Is Active',
            'When 1, this rule participates in channel policy evaluation; inactive rules are ignored.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7fc3f3dc-c815-43a8-8eb5-f8dbd463133a' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'FilterJSON')) BEGIN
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
            '7fc3f3dc-c815-43a8-8eb5-f8dbd463133a',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'FilterJSON',
            'Filter JSON',
            'Allowlisted CompositeFilter JSON predicate evaluated against server-computed Sender.*, Thread.*, and Message.* attributes.',
            'nvarchar',
            -1,
            0,
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '560bb7d6-fd2a-4573-8e8a-a1f444dcc18a' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'AllowedActionIDsJSON')) BEGIN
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
            '560bb7d6-fd2a-4573-8e8a-a1f444dcc18a',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'AllowedActionIDsJSON',
            'Allowed Action I Ds JSON',
            'JSON array of permitted MJ: Actions UUIDs. Empty or NULL grants zero actions.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a5d91c71-e5b6-44ab-aa60-bf6f388c5b76' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'AllowedSubAgentIDsJSON')) BEGIN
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
            'a5d91c71-e5b6-44ab-aa60-bf6f388c5b76',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'AllowedSubAgentIDsJSON',
            'Allowed Sub Agent I Ds JSON',
            'JSON array of allowed Sub-Agent IDs for matching inbound turns; empty or NULL grants zero sub-agents.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '053a3d4f-2a8b-47e4-9211-e3f37f34f71c' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'AllowedSkillIDsJSON')) BEGIN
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
            '053a3d4f-2a8b-47e4-9211-e3f37f34f71c',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'AllowedSkillIDsJSON',
            'Allowed Skill I Ds JSON',
            'JSON array of allowed AI Skill IDs for matching inbound turns; empty or NULL grants zero skills.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c55a921-1bc5-4dcf-8ef5-5e1fe0f27496' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'BoundActionParamsJSON')) BEGIN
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
            '7c55a921-1bc5-4dcf-8ef5-5e1fe0f27496',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'BoundActionParamsJSON',
            'Bound Action Params JSON',
            'Optional JSON map of server-enforced parameter bindings pinned onto specific allowed actions.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3ebbf972-01ac-4b56-8513-f4a78a6e8ae8' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'RequiresApproval')) BEGIN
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
            '3ebbf972-01ac-4b56-8513-f4a78a6e8ae8',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'RequiresApproval',
            'Requires Approval',
            'When 1, side-effect actions and external replies require explicit owner approval before executing.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '58b16013-ae96-4a1a-bd61-c0af00b976c0' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'AllowExternalSend')) BEGIN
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
            '58b16013-ae96-4a1a-bd61-c0af00b976c0',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'AllowExternalSend',
            'Allow External Send',
            'When 1, permits external outbound delivery without manual approval when also permitted by org policy.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '17666a86-d949-4770-980a-c037c7db3502' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'MaxAgentTurnsPerThread')) BEGIN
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
            '17666a86-d949-4770-980a-c037c7db3502',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'MaxAgentTurnsPerThread',
            'Max Agent Turns Per Thread',
            'Maximum consecutive autonomous agent turns permitted on a single thread before loop-breaker halts.',
            'int',
            4,
            10,
            0,
            0,
            '(3)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e3309edd-cc39-4e66-b92d-2f620ef7555d' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'MaxRepliesPerThreadPerHour')) BEGIN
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
            'e3309edd-cc39-4e66-b92d-2f620ef7555d',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'MaxRepliesPerThreadPerHour',
            'Max Replies Per Thread Per Hour',
            'Maximum outbound replies permitted on a single thread within any rolling one-hour window.',
            'int',
            4,
            10,
            0,
            0,
            '(5)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '07a63dc7-0e8b-4dd7-98a5-622966bb6374' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'DailySpendCapUSD')) BEGIN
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
            '07a63dc7-0e8b-4dd7-98a5-622966bb6374',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'DailySpendCapUSD',
            'Daily Spend Cap USD',
            'Optional daily AI spend ceiling in USD for runs matched under this rule.',
            'decimal',
            9,
            12,
            4,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e746de45-dee1-4b5d-a561-68c59f11d315' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'PerSenderDailySpendCapUSD')) BEGIN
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
            'e746de45-dee1-4b5d-a561-68c59f11d315',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'PerSenderDailySpendCapUSD',
            'Per Sender Daily Spend Cap USD',
            'Optional per-sender daily AI spend ceiling in USD to contain inbound floods.',
            'decimal',
            9,
            12,
            4,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0531dc9-7733-4010-a232-ef79ec1fb4ad' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'IsolationMode')) BEGIN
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
            'a0531dc9-7733-4010-a232-ef79ec1fb4ad',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'IsolationMode',
            'Isolation Mode',
            'Context isolation mode enforced for matching runs (CleanContext omits Home Thread, memory notes, Canon, and data sources; HomeThread is permitted only for private owner runs).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'CleanContext',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '848a5c63-085e-40b6-818c-95f219901d3c' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = 'PresetKey')) BEGIN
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
            '848a5c63-085e-40b6-818c-95f219901d3c',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            'PresetKey',
            'Preset Key',
            'Optional starter preset identifier linking this rule to a ready-made plain-English template.',
            'nvarchar',
            120,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c1409c2a-db71-4423-9125-37103480d419' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = '__mj_CreatedAt')) BEGIN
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
            'c1409c2a-db71-4423-9125-37103480d419',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '93a6aff9-f88d-4328-8f49-ed6492091771' OR (EntityID = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '93a6aff9-f88d-4328-8f49-ed6492091771',
            '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', -- Entity: MJ: AI Agent Channel Policy Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3410f9ee-56a0-4a1c-8f69-17c3ef04c471' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'ID')) BEGIN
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
            '3410f9ee-56a0-4a1c-8f69-17c3ef04c471',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'ID',
            'ID',
            'Unique identifier for the channel rate ledger bucket row.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0273e062-a40a-498d-a3ca-1a571e6775fb' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'AgentID')) BEGIN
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
            '0273e062-a40a-498d-a3ca-1a571e6775fb',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'AgentID',
            'Agent ID',
            'Foreign key to the AI Agent whose channel activity is metered in this ledger row.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e403691d-7664-4c0c-bcc0-0ba081ddf8ef' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'OwnerUserID')) BEGIN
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
            'e403691d-7664-4c0c-bcc0-0ba081ddf8ef',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'OwnerUserID',
            'Owner User ID',
            'Foreign key to the owning User for this agent channel ledger bucket.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E1238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fa9ecd43-4147-4e43-8a05-bf015c322214' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'ChannelKey')) BEGIN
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
            'fa9ecd43-4147-4e43-8a05-bf015c322214',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'ChannelKey',
            'Channel Key',
            'Communication channel key (for example email or sms) scoped to this rate bucket.',
            'nvarchar',
            80,
            0,
            0,
            0,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '902fa3d1-b757-4244-8a0f-16f08f798372' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'BucketType')) BEGIN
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
            '902fa3d1-b757-4244-8a0f-16f08f798372',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'BucketType',
            'Bucket Type',
            'Ledger bucket category (ThreadAgentTurns, ThreadHourlyReplies, SenderDailySpend, AgentDailySpend, OrgDailySpend, or PoliteDeclineDaily).',
            'nvarchar',
            80,
            0,
            0,
            0,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b1bcd909-614b-4f14-891a-219665eaa390' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'BucketKey')) BEGIN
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
            'b1bcd909-614b-4f14-891a-219665eaa390',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'BucketKey',
            'Bucket Key',
            'Normalized scope identifier within BucketType (such as thread ID, sender address, or agent ID).',
            'nvarchar',
            640,
            0,
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5be453f1-dd24-4f00-837c-f62aebb1e8cd' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'WindowStart')) BEGIN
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
            '5be453f1-dd24-4f00-837c-f62aebb1e8cd',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'WindowStart',
            'Window Start',
            'Inclusive UTC start timestamp of this fixed rate or spend window.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3aeecea5-13eb-4aef-b8d9-717340f8f0d9' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'WindowEnd')) BEGIN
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
            '3aeecea5-13eb-4aef-b8d9-717340f8f0d9',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'WindowEnd',
            'Window End',
            'Exclusive UTC end timestamp of this fixed rate or spend window.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd045b15c-059f-4eb4-bf3c-bf1bcdbd75b7' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'EventCount')) BEGIN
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
            'd045b15c-059f-4eb4-bf3c-bf1bcdbd75b7',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'EventCount',
            'Event Count',
            'Cumulative count of metered turns, replies, or polite declines recorded in this window.',
            'int',
            4,
            10,
            0,
            0,
            '(0)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '943cc453-16b2-4785-8042-b16dee8e4383' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'SpendUSD')) BEGIN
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
            '943cc453-16b2-4785-8042-b16dee8e4383',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'SpendUSD',
            'Spend USD',
            'Cumulative AI spend in USD recorded in this window.',
            'decimal',
            9,
            12,
            6,
            0,
            '(0)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a2d187da-eb0a-4f90-9efb-36246dccd3d3' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'AlertSentAt')) BEGIN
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
            'a2d187da-eb0a-4f90-9efb-36246dccd3d3',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'AlertSentAt',
            'Alert Sent At',
            'UTC timestamp when an owner cap-breach alert was sent for this bucket, preventing duplicate alerts.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bdfa19dd-b331-427e-8610-14e17bc645c8' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = '__mj_CreatedAt')) BEGIN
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
            'bdfa19dd-b331-427e-8610-14e17bc645c8',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '041cf304-4eb7-4215-a06c-8113d64c5626' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '041cf304-4eb7-4215-a06c-8113d64c5626',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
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


/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d913c4e1-09cb-49dc-9e5d-997fbec491a8', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'UQ_AIAgentChannelRateLedger_Scope', 'AgentID,OwnerUserID,ChannelKey,BucketType,BucketKey,WindowStart', NULL);


/* SQL text to sync entity indexes (171 added, 17 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '20df05ef-7726-4aee-8554-c5d4c8a196bd', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'IX_AIAgentChannelRateLedger_WindowEnd', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND existing.[Name] = 'IX_AIAgentChannelRateLedger_WindowEnd');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd4f1bed9-c94b-4825-a021-d248bb2a870a', ei.[ID], '3AEECEA5-13EB-4AEF-B8D9-717340F8F0D9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'IX_AIAgentChannelRateLedger_WindowEnd' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6716b326-f2f7-4f46-be1f-506583e9d902', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'PK_AIAgentChannelRateLedger', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND existing.[Name] = 'PK_AIAgentChannelRateLedger');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '27a358c2-7759-4f8b-8d8e-2932866249b6', ei.[ID], '3410F9EE-56A0-4A1C-8F69-17C3EF04C471', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'PK_AIAgentChannelRateLedger' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6a2b9452-0ce7-4db8-8b3b-ef80ff7807b2', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'UQ_AIAgentChannelRateLedger_Scope', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND existing.[Name] = 'UQ_AIAgentChannelRateLedger_Scope');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '82df45a6-4ca9-4649-94ad-e9f1b868a528', ei.[ID], '0273E062-A40A-498D-A3CA-1A571E6775FB', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2cf21ed6-fb4c-478f-96b0-00b95b471e42', ei.[ID], 'E403691D-7664-4C0C-BCC0-0BA081DDF8EF', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '59a11ed4-a0b1-4b09-915f-4e7c491c15a9', ei.[ID], 'FA9ECD43-4147-4E43-8A05-BF015C322214', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b7b204ff-ae60-4f5d-8e65-46b460c52680', ei.[ID], '902FA3D1-B757-4244-8A0F-16F08F798372', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '68e4070c-68a2-4129-ba37-4e53396e4e90', ei.[ID], 'B1BCD909-614B-4F14-891A-219665EAA390', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f85b5c9d-3431-4105-838e-a6dece302003', ei.[ID], '5BE453F1-DD24-4F00-837C-F62AEBB1E8CD', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'UQ_AIAgentChannelRateLedger_Scope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8c3ba420-a1c6-498b-a630-954d0af60a35', '5190AF93-4C39-4429-BDAA-0AEB492A0256', 'IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '56daea98-1aeb-4d9d-9c48-f86690475a99', ei.[ID], 'C6602391-0B0C-4ECB-8A16-3A8B019B5C3D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ca691325-b247-4159-a7ae-2eee2deae6da', '5190AF93-4C39-4429-BDAA-0AEB492A0256', 'IX_AIAgentRun_ActiveStatus_UpdatedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([Status] IN (''Running'', ''Pending''))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND existing.[Name] = 'IX_AIAgentRun_ActiveStatus_UpdatedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '470d7241-1254-4c55-a68d-96d4fef5bf87', ei.[ID], 'E1F5A7A4-9248-4C45-9D74-04E7B44A1DD5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND ei.[Name] = 'IX_AIAgentRun_ActiveStatus_UpdatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f3f7f2dc-004b-41d2-b9f8-c29eaa40858f', ei.[ID], 'B025CDE5-5300-46DA-BC49-7130D0689E81', NULL, 2, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND ei.[Name] = 'IX_AIAgentRun_ActiveStatus_UpdatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2a6a538f-ea5b-4ec0-a20b-9ba53ba539a9', '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', 'IX_AIAgentChannelPolicyRule_Channel_Order', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND existing.[Name] = 'IX_AIAgentChannelPolicyRule_Channel_Order');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '31dcf952-5712-4847-916d-e6b0034c8f6d', ei.[ID], 'F7A17C7A-6908-47CB-B72B-627A9D07731D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND ei.[Name] = 'IX_AIAgentChannelPolicyRule_Channel_Order' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5554fcf5-da8f-43a5-ad0d-4ce81e4aabde', ei.[ID], '5724677E-1483-48D0-BB98-D6B3AE0DB911', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND ei.[Name] = 'IX_AIAgentChannelPolicyRule_Channel_Order' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '157075ce-7063-4e35-9a4f-171cfc9f58e8', ei.[ID], '9D64A150-D931-4ED5-A97E-AD86320FE160', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND ei.[Name] = 'IX_AIAgentChannelPolicyRule_Channel_Order' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c3847b94-0e8f-40d3-bc56-d1d4e55087e0', '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', 'PK_AIAgentChannelPolicyRule', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND existing.[Name] = 'PK_AIAgentChannelPolicyRule');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '662072ca-d7f7-494f-adeb-f11fcc1338b7', ei.[ID], '5C04F9E7-830C-42C4-9B79-76AB4CBC6C7A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND ei.[Name] = 'PK_AIAgentChannelPolicyRule' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


/* SQL text to sync 2 entity field value row(s) for entity field ID A0531DC9-7733-4010-A232-EF79EC1FB4AD */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f31069bd-dca8-4b8b-89ec-8aa623dee66e', 'A0531DC9-7733-4010-A232-EF79EC1FB4AD', 1, 'CleanContext', 'CleanContext', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e2c8b686-9646-437f-9ef5-37e15c1afd9d', 'A0531DC9-7733-4010-A232-EF79EC1FB4AD', 2, 'HomeThread', 'HomeThread', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID A0531DC9-7733-4010-A232-EF79EC1FB4AD */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A0531DC9-7733-4010-A232-EF79EC1FB4AD';


/* SQL text to sync 6 entity field value row(s) for entity field ID 902FA3D1-B757-4244-8A0F-16F08F798372 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8ec02900-61eb-473b-903e-7da3ff31109e', '902FA3D1-B757-4244-8A0F-16F08F798372', 1, 'AgentDailySpend', 'AgentDailySpend', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c901f5ad-aa26-4794-a317-9ab78536143e', '902FA3D1-B757-4244-8A0F-16F08F798372', 2, 'OrgDailySpend', 'OrgDailySpend', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('764d51d5-3d37-4e60-9401-693c9a1cd2ed', '902FA3D1-B757-4244-8A0F-16F08F798372', 3, 'PoliteDeclineDaily', 'PoliteDeclineDaily', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('001ae455-f8a6-41bc-80d9-eda36be9085d', '902FA3D1-B757-4244-8A0F-16F08F798372', 4, 'SenderDailySpend', 'SenderDailySpend', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d1b6fc9f-52ed-46b4-af8b-fcb35c642878', '902FA3D1-B757-4244-8A0F-16F08F798372', 5, 'ThreadAgentTurns', 'ThreadAgentTurns', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9283a510-03b4-4b69-b8b8-0a2ebfe49792', '902FA3D1-B757-4244-8A0F-16F08F798372', 6, 'ThreadHourlyReplies', 'ThreadHourlyReplies', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 902FA3D1-B757-4244-8A0F-16F08F798372 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='902FA3D1-B757-4244-8A0F-16F08F798372';


/* Create Entity Relationship: MJ: AI Agents -> MJ: AI Agent Channel Rate Ledgers (One To Many via AgentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '85b270ae-db91-493c-9381-ad236b406113' OR ([EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND [RelatedEntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND [RelatedEntityJoinField] = 'AgentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('85b270ae-db91-493c-9381-ad236b406113', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'AgentID', 'One To Many', 1, 1, 57, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: AI Agent Channel Rate Ledgers (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '66b4c402-d096-4618-a376-f8aef6f04713' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('66b4c402-d096-4618-a376-f8aef6f04713', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'OwnerUserID', 'One To Many', 1, 1, 205, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: AI Agent User Policy Communication Channels -> MJ: AI Agent Channel Policy Rules (One To Many via AgentUserPolicyCommunicationChannelID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '853dec59-c6ee-4240-9407-cfb5a3e5a591' OR ([EntityID] = '0BD74CB0-4984-4684-8D14-C396CB04C76D' AND [RelatedEntityID] = '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB' AND [RelatedEntityJoinField] = 'AgentUserPolicyCommunicationChannelID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('853dec59-c6ee-4240-9407-cfb5a3e5a591', '0BD74CB0-4984-4684-8D14-C396CB04C76D', '8AE982BD-7F52-4D36-8E65-3122BC1AB5AB', 'AgentUserPolicyCommunicationChannelID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* SQL text to update entity field related entity name field map for entity field ID 0273E062-A40A-498D-A3CA-1A571E6775FB */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='0273E062-A40A-498D-A3CA-1A571E6775FB', @RelatedEntityNameFieldMap='Agent';


/* SQL text to update entity field related entity name field map for entity field ID E403691D-7664-4C0C-BCC0-0BA081DDF8EF */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='E403691D-7664-4C0C-BCC0-0BA081DDF8EF', @RelatedEntityNameFieldMap='OwnerUser';


/* Index for Foreign Keys for AIAgentChannelPolicyRule */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentUserPolicyCommunicationChannelID in table AIAgentChannelPolicyRule
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentChannelPolicyRule_AgentUserPolicyCommunicationChannelID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelPolicyRule]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelPolicyRule]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentUserPolicyCommunicationChannelID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentChannelPolicyRule_AgentUserPolicyCommunicationChannelID ON [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] ([AgentUserPolicyCommunicationChannelID]);


/* Base View SQL for MJ: AI Agent Channel Policy Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: vwAIAgentChannelPolicyRules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Channel Policy Rules
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentChannelPolicyRule
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules]
AS
SELECT
    a.*
FROM
    [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] AS a
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: AI Agent Channel Policy Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: Permissions for vwAIAgentChannelPolicyRules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: AI Agent Channel Policy Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: spCreateAIAgentChannelPolicyRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentChannelPolicyRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule]
    @ID uniqueidentifier = NULL,
    @AgentUserPolicyCommunicationChannelID uniqueidentifier,
    @Name nvarchar(200),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @RuleOrder int = NULL,
    @IsActive bit = NULL,
    @FilterJSON nvarchar(MAX),
    @AllowedActionIDsJSON_Clear bit = 0,
    @AllowedActionIDsJSON nvarchar(MAX) = NULL,
    @AllowedSubAgentIDsJSON_Clear bit = 0,
    @AllowedSubAgentIDsJSON nvarchar(MAX) = NULL,
    @AllowedSkillIDsJSON_Clear bit = 0,
    @AllowedSkillIDsJSON nvarchar(MAX) = NULL,
    @BoundActionParamsJSON_Clear bit = 0,
    @BoundActionParamsJSON nvarchar(MAX) = NULL,
    @RequiresApproval bit = NULL,
    @AllowExternalSend bit = NULL,
    @MaxAgentTurnsPerThread int = NULL,
    @MaxRepliesPerThreadPerHour int = NULL,
    @DailySpendCapUSD_Clear bit = 0,
    @DailySpendCapUSD decimal(12, 4) = NULL,
    @PerSenderDailySpendCapUSD_Clear bit = 0,
    @PerSenderDailySpendCapUSD decimal(12, 4) = NULL,
    @IsolationMode nvarchar(30) = NULL,
    @PresetKey_Clear bit = 0,
    @PresetKey nvarchar(60) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
            (
                [ID],
                [AgentUserPolicyCommunicationChannelID],
                [Name],
                [Description],
                [RuleOrder],
                [IsActive],
                [FilterJSON],
                [AllowedActionIDsJSON],
                [AllowedSubAgentIDsJSON],
                [AllowedSkillIDsJSON],
                [BoundActionParamsJSON],
                [RequiresApproval],
                [AllowExternalSend],
                [MaxAgentTurnsPerThread],
                [MaxRepliesPerThreadPerHour],
                [DailySpendCapUSD],
                [PerSenderDailySpendCapUSD],
                [IsolationMode],
                [PresetKey]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentUserPolicyCommunicationChannelID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@RuleOrder, 100),
                ISNULL(@IsActive, 1),
                @FilterJSON,
                CASE WHEN @AllowedActionIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedActionIDsJSON, NULL) END,
                CASE WHEN @AllowedSubAgentIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSubAgentIDsJSON, NULL) END,
                CASE WHEN @AllowedSkillIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSkillIDsJSON, NULL) END,
                CASE WHEN @BoundActionParamsJSON_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParamsJSON, NULL) END,
                ISNULL(@RequiresApproval, 1),
                ISNULL(@AllowExternalSend, 0),
                ISNULL(@MaxAgentTurnsPerThread, 3),
                ISNULL(@MaxRepliesPerThreadPerHour, 5),
                CASE WHEN @DailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendCapUSD, NULL) END,
                CASE WHEN @PerSenderDailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@PerSenderDailySpendCapUSD, NULL) END,
                ISNULL(@IsolationMode, 'CleanContext'),
                CASE WHEN @PresetKey_Clear = 1 THEN NULL ELSE ISNULL(@PresetKey, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
            (
                [AgentUserPolicyCommunicationChannelID],
                [Name],
                [Description],
                [RuleOrder],
                [IsActive],
                [FilterJSON],
                [AllowedActionIDsJSON],
                [AllowedSubAgentIDsJSON],
                [AllowedSkillIDsJSON],
                [BoundActionParamsJSON],
                [RequiresApproval],
                [AllowExternalSend],
                [MaxAgentTurnsPerThread],
                [MaxRepliesPerThreadPerHour],
                [DailySpendCapUSD],
                [PerSenderDailySpendCapUSD],
                [IsolationMode],
                [PresetKey]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentUserPolicyCommunicationChannelID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@RuleOrder, 100),
                ISNULL(@IsActive, 1),
                @FilterJSON,
                CASE WHEN @AllowedActionIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedActionIDsJSON, NULL) END,
                CASE WHEN @AllowedSubAgentIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSubAgentIDsJSON, NULL) END,
                CASE WHEN @AllowedSkillIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSkillIDsJSON, NULL) END,
                CASE WHEN @BoundActionParamsJSON_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParamsJSON, NULL) END,
                ISNULL(@RequiresApproval, 1),
                ISNULL(@AllowExternalSend, 0),
                ISNULL(@MaxAgentTurnsPerThread, 3),
                ISNULL(@MaxRepliesPerThreadPerHour, 5),
                CASE WHEN @DailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendCapUSD, NULL) END,
                CASE WHEN @PerSenderDailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@PerSenderDailySpendCapUSD, NULL) END,
                ISNULL(@IsolationMode, 'CleanContext'),
                CASE WHEN @PresetKey_Clear = 1 THEN NULL ELSE ISNULL(@PresetKey, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: AI Agent Channel Policy Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: AI Agent Channel Policy Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: spUpdateAIAgentChannelPolicyRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentChannelPolicyRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule]
    @ID uniqueidentifier,
    @AgentUserPolicyCommunicationChannelID uniqueidentifier = NULL,
    @Name nvarchar(200) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @RuleOrder int = NULL,
    @IsActive bit = NULL,
    @FilterJSON nvarchar(MAX) = NULL,
    @AllowedActionIDsJSON_Clear bit = 0,
    @AllowedActionIDsJSON nvarchar(MAX) = NULL,
    @AllowedSubAgentIDsJSON_Clear bit = 0,
    @AllowedSubAgentIDsJSON nvarchar(MAX) = NULL,
    @AllowedSkillIDsJSON_Clear bit = 0,
    @AllowedSkillIDsJSON nvarchar(MAX) = NULL,
    @BoundActionParamsJSON_Clear bit = 0,
    @BoundActionParamsJSON nvarchar(MAX) = NULL,
    @RequiresApproval bit = NULL,
    @AllowExternalSend bit = NULL,
    @MaxAgentTurnsPerThread int = NULL,
    @MaxRepliesPerThreadPerHour int = NULL,
    @DailySpendCapUSD_Clear bit = 0,
    @DailySpendCapUSD decimal(12, 4) = NULL,
    @PerSenderDailySpendCapUSD_Clear bit = 0,
    @PerSenderDailySpendCapUSD decimal(12, 4) = NULL,
    @IsolationMode nvarchar(30) = NULL,
    @PresetKey_Clear bit = 0,
    @PresetKey nvarchar(60) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
    SET
        [AgentUserPolicyCommunicationChannelID] = ISNULL(@AgentUserPolicyCommunicationChannelID, [AgentUserPolicyCommunicationChannelID]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [RuleOrder] = ISNULL(@RuleOrder, [RuleOrder]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [FilterJSON] = ISNULL(@FilterJSON, [FilterJSON]),
        [AllowedActionIDsJSON] = CASE WHEN @AllowedActionIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedActionIDsJSON, [AllowedActionIDsJSON]) END,
        [AllowedSubAgentIDsJSON] = CASE WHEN @AllowedSubAgentIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSubAgentIDsJSON, [AllowedSubAgentIDsJSON]) END,
        [AllowedSkillIDsJSON] = CASE WHEN @AllowedSkillIDsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedSkillIDsJSON, [AllowedSkillIDsJSON]) END,
        [BoundActionParamsJSON] = CASE WHEN @BoundActionParamsJSON_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParamsJSON, [BoundActionParamsJSON]) END,
        [RequiresApproval] = ISNULL(@RequiresApproval, [RequiresApproval]),
        [AllowExternalSend] = ISNULL(@AllowExternalSend, [AllowExternalSend]),
        [MaxAgentTurnsPerThread] = ISNULL(@MaxAgentTurnsPerThread, [MaxAgentTurnsPerThread]),
        [MaxRepliesPerThreadPerHour] = ISNULL(@MaxRepliesPerThreadPerHour, [MaxRepliesPerThreadPerHour]),
        [DailySpendCapUSD] = CASE WHEN @DailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendCapUSD, [DailySpendCapUSD]) END,
        [PerSenderDailySpendCapUSD] = CASE WHEN @PerSenderDailySpendCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@PerSenderDailySpendCapUSD, [PerSenderDailySpendCapUSD]) END,
        [IsolationMode] = ISNULL(@IsolationMode, [IsolationMode]),
        [PresetKey] = CASE WHEN @PresetKey_Clear = 1 THEN NULL ELSE ISNULL(@PresetKey, [PresetKey]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentChannelPolicyRules]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentChannelPolicyRule table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentChannelPolicyRule]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentChannelPolicyRule];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentChannelPolicyRule
ON [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentChannelPolicyRule] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: AI Agent Channel Policy Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Agent Channel Policy Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Policy Rules
-- Item: spDeleteAIAgentChannelPolicyRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentChannelPolicyRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentChannelPolicyRule]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: AI Agent Channel Policy Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelPolicyRule] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for AIAgentChannelRateLedger */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentChannelRateLedger
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelRateLedger]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelRateLedger]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_AgentID ON [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ([AgentID]);

-- Index for foreign key OwnerUserID in table AIAgentChannelRateLedger
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelRateLedger]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentChannelRateLedger]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_OwnerUserID ON [${flyway:defaultSchema}].[AIAgentChannelRateLedger] ([OwnerUserID]);


/* Base View SQL for MJ: AI Agent Channel Rate Ledgers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: vwAIAgentChannelRateLedgers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Channel Rate Ledgers
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentChannelRateLedger
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[AIAgentChannelRateLedger] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [a].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: AI Agent Channel Rate Ledgers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: Permissions for vwAIAgentChannelRateLedgers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: AI Agent Channel Rate Ledgers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: spCreateAIAgentChannelRateLedger
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentChannelRateLedger
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @OwnerUserID uniqueidentifier,
    @ChannelKey nvarchar(40),
    @BucketType nvarchar(40),
    @BucketKey nvarchar(320),
    @WindowStart datetimeoffset,
    @WindowEnd datetimeoffset,
    @EventCount int = NULL,
    @SpendUSD decimal(12, 6) = NULL,
    @AlertSentAt_Clear bit = 0,
    @AlertSentAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
            (
                [ID],
                [AgentID],
                [OwnerUserID],
                [ChannelKey],
                [BucketType],
                [BucketKey],
                [WindowStart],
                [WindowEnd],
                [EventCount],
                [SpendUSD],
                [AlertSentAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                @OwnerUserID,
                @ChannelKey,
                @BucketType,
                @BucketKey,
                @WindowStart,
                @WindowEnd,
                ISNULL(@EventCount, 0),
                ISNULL(@SpendUSD, 0),
                CASE WHEN @AlertSentAt_Clear = 1 THEN NULL ELSE ISNULL(@AlertSentAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
            (
                [AgentID],
                [OwnerUserID],
                [ChannelKey],
                [BucketType],
                [BucketKey],
                [WindowStart],
                [WindowEnd],
                [EventCount],
                [SpendUSD],
                [AlertSentAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                @OwnerUserID,
                @ChannelKey,
                @BucketType,
                @BucketKey,
                @WindowStart,
                @WindowEnd,
                ISNULL(@EventCount, 0),
                ISNULL(@SpendUSD, 0),
                CASE WHEN @AlertSentAt_Clear = 1 THEN NULL ELSE ISNULL(@AlertSentAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: AI Agent Channel Rate Ledgers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: AI Agent Channel Rate Ledgers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: spUpdateAIAgentChannelRateLedger
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentChannelRateLedger
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @ChannelKey nvarchar(40) = NULL,
    @BucketType nvarchar(40) = NULL,
    @BucketKey nvarchar(320) = NULL,
    @WindowStart datetimeoffset = NULL,
    @WindowEnd datetimeoffset = NULL,
    @EventCount int = NULL,
    @SpendUSD decimal(12, 6) = NULL,
    @AlertSentAt_Clear bit = 0,
    @AlertSentAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [ChannelKey] = ISNULL(@ChannelKey, [ChannelKey]),
        [BucketType] = ISNULL(@BucketType, [BucketType]),
        [BucketKey] = ISNULL(@BucketKey, [BucketKey]),
        [WindowStart] = ISNULL(@WindowStart, [WindowStart]),
        [WindowEnd] = ISNULL(@WindowEnd, [WindowEnd]),
        [EventCount] = ISNULL(@EventCount, [EventCount]),
        [SpendUSD] = ISNULL(@SpendUSD, [SpendUSD]),
        [AlertSentAt] = CASE WHEN @AlertSentAt_Clear = 1 THEN NULL ELSE ISNULL(@AlertSentAt, [AlertSentAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentChannelRateLedgers]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentChannelRateLedger table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentChannelRateLedger]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentChannelRateLedger];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentChannelRateLedger
ON [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentChannelRateLedger] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: AI Agent Channel Rate Ledgers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Agent Channel Rate Ledgers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Channel Rate Ledgers
-- Item: spDeleteAIAgentChannelRateLedger
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentChannelRateLedger
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentChannelRateLedger]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: AI Agent Channel Rate Ledgers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentChannelRateLedger] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for AIAgentRun */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_AgentID ON [${flyway:defaultSchema}].[AIAgentRun] ([AgentID]);

-- Index for foreign key ParentRunID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_ParentRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ParentRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_ParentRunID ON [${flyway:defaultSchema}].[AIAgentRun] ([ParentRunID]);

-- Index for foreign key ConversationID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_ConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_ConversationID ON [${flyway:defaultSchema}].[AIAgentRun] ([ConversationID]);

-- Index for foreign key UserID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_UserID ON [${flyway:defaultSchema}].[AIAgentRun] ([UserID]);

-- Index for foreign key ConversationDetailID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_ConversationDetailID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationDetailID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_ConversationDetailID ON [${flyway:defaultSchema}].[AIAgentRun] ([ConversationDetailID]);

-- Index for foreign key LastRunID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_LastRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LastRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_LastRunID ON [${flyway:defaultSchema}].[AIAgentRun] ([LastRunID]);

-- Index for foreign key ConfigurationID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_ConfigurationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConfigurationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_ConfigurationID ON [${flyway:defaultSchema}].[AIAgentRun] ([ConfigurationID]);

-- Index for foreign key OverrideModelID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_OverrideModelID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OverrideModelID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_OverrideModelID ON [${flyway:defaultSchema}].[AIAgentRun] ([OverrideModelID]);

-- Index for foreign key OverrideVendorID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_OverrideVendorID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OverrideVendorID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_OverrideVendorID ON [${flyway:defaultSchema}].[AIAgentRun] ([OverrideVendorID]);

-- Index for foreign key ScheduledJobRunID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_ScheduledJobRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScheduledJobRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_ScheduledJobRunID ON [${flyway:defaultSchema}].[AIAgentRun] ([ScheduledJobRunID]);

-- Index for foreign key TestRunID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_TestRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TestRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_TestRunID ON [${flyway:defaultSchema}].[AIAgentRun] ([TestRunID]);

-- Index for foreign key PrimaryScopeEntityID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PrimaryScopeEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeEntityID ON [${flyway:defaultSchema}].[AIAgentRun] ([PrimaryScopeEntityID]);

-- Index for foreign key PrimaryScopeRecordID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PrimaryScopeRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_PrimaryScopeRecordID ON [${flyway:defaultSchema}].[AIAgentRun] ([PrimaryScopeRecordID]);

-- Index for foreign key AgentSessionID in table AIAgentRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentRun_AgentSessionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentSessionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentRun_AgentSessionID ON [${flyway:defaultSchema}].[AIAgentRun] ([AgentSessionID]);


/* Hierarchy Metadata Function SQL for MJ: AI Agent Runs.ParentRunID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: fnAIAgentRunParentRunID_GetHierarchyMeta
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [AIAgentRun].[ParentRunID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetHierarchyMeta]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetHierarchyMeta];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetHierarchyMeta]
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
            [ParentRunID],
            0 AS [Depth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentRunID],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentRunID]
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
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ParentRunID] = @RecordID
    ) ch
    WHERE
        a.[ParentRunID] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO


/* Descendants Traversal Function SQL for MJ: AI Agent Runs.ParentRunID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: fnAIAgentRunParentRunID_GetDescendants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [AIAgentRun].[ParentRunID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetDescendants]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetDescendants];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetDescendants]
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
            [ParentRunID],
            0 AS [RelativeDepth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun]
        WHERE
            [ID] = @RootID

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentRunID],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun] c
        INNER JOIN
            CTE_Descendants p ON c.[ParentRunID] = p.[ID]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[ID] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentRun] WHERE [ParentRunID] = d.[ID]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${flyway:defaultSchema}].[AIAgentRun] WHERE [ParentRunID] = d.[ID]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO


/* Ancestors Traversal Function SQL for MJ: AI Agent Runs.ParentRunID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: fnAIAgentRunParentRunID_GetAncestors
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [AIAgentRun].[ParentRunID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetAncestors]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetAncestors];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetAncestors]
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
            [ParentRunID],
            0 AS [LevelUp],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentRunID],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentRunID]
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


/* Root ID Function SQL for MJ: AI Agent Runs.ParentRunID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: fnAIAgentRunParentRunID_GetRootID
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [AIAgentRun].[ParentRunID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetRootID]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetRootID];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetRootID]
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
            [ParentRunID],
            [ID] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun]
        WHERE
            [ID] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentRunID],
            c.[ID] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[AIAgentRun] c
        INNER JOIN
            CTE_RootParent p ON c.[ID] = p.[ParentRunID]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [ParentRunID] IS NULL
    ORDER BY
        [RootParentID]
);
GO


/* Base View SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: vwAIAgentRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Runs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentRuns]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentRuns];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentRuns]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJAIAgentRun_ParentRunID.[RunName] AS [ParentRun],
    MJConversation_ConversationID.[Name] AS [Conversation],
    MJUser_UserID.[Name] AS [User],
    MJConversationDetail_ConversationDetailID.[ExternalID] AS [ConversationDetail],
    MJAIAgentRun_LastRunID.[RunName] AS [LastRun],
    MJAIConfiguration_ConfigurationID.[Name] AS [Configuration],
    MJAIModel_OverrideModelID.[Name] AS [OverrideModel],
    MJAIVendor_OverrideVendorID.[Name] AS [OverrideVendor],
    MJScheduledJobRun_ScheduledJobRunID.[ScheduledJob] AS [ScheduledJobRun],
    MJTestRun_TestRunID.[Test] AS [TestRun],
    MJEntity_PrimaryScopeEntityID.[Name] AS [PrimaryScopeEntity],
    hier_ParentRunID.RootID AS [RootParentRunID],
    hier_ParentRunID.Depth AS [ParentRunIDDepth],
    hier_ParentRunID.Path AS [ParentRunIDPath],
    hier_ParentRunID.IsLeaf AS [ParentRunIDIsLeaf],
    hier_ParentRunID.ChildCount AS [ParentRunIDChildCount]
FROM
    [${flyway:defaultSchema}].[AIAgentRun] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_ParentRunID
  ON
    [a].[ParentRunID] = MJAIAgentRun_ParentRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_ConversationID
  ON
    [a].[ConversationID] = MJConversation_ConversationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ConversationDetail] AS MJConversationDetail_ConversationDetailID
  ON
    [a].[ConversationDetailID] = MJConversationDetail_ConversationDetailID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_LastRunID
  ON
    [a].[LastRunID] = MJAIAgentRun_LastRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIConfiguration] AS MJAIConfiguration_ConfigurationID
  ON
    [a].[ConfigurationID] = MJAIConfiguration_ConfigurationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIModel] AS MJAIModel_OverrideModelID
  ON
    [a].[OverrideModelID] = MJAIModel_OverrideModelID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIVendor] AS MJAIVendor_OverrideVendorID
  ON
    [a].[OverrideVendorID] = MJAIVendor_OverrideVendorID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwScheduledJobRuns] AS MJScheduledJobRun_ScheduledJobRunID
  ON
    [a].[ScheduledJobRunID] = MJScheduledJobRun_ScheduledJobRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwTestRuns] AS MJTestRun_TestRunID
  ON
    [a].[TestRunID] = MJTestRun_TestRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_PrimaryScopeEntityID
  ON
    [a].[PrimaryScopeEntityID] = MJEntity_PrimaryScopeEntityID.[ID]
OUTER APPLY
    [${flyway:defaultSchema}].[fnAIAgentRunParentRunID_GetHierarchyMeta]([a].[ID], [a].[ParentRunID]) AS hier_ParentRunID
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: Permissions for vwAIAgentRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: spCreateAIAgentRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentRun]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @ParentRunID_Clear bit = 0,
    @ParentRunID uniqueidentifier = NULL,
    @Status nvarchar(50) = NULL,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @Success_Clear bit = 0,
    @Success bit = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @Result_Clear bit = 0,
    @Result nvarchar(MAX) = NULL,
    @AgentState_Clear bit = 0,
    @AgentState nvarchar(MAX) = NULL,
    @TotalTokensUsed_Clear bit = 0,
    @TotalTokensUsed int = NULL,
    @TotalCost_Clear bit = 0,
    @TotalCost decimal(19, 8) = NULL,
    @TotalPromptTokensUsed_Clear bit = 0,
    @TotalPromptTokensUsed int = NULL,
    @TotalCompletionTokensUsed_Clear bit = 0,
    @TotalCompletionTokensUsed int = NULL,
    @TotalTokensUsedRollup_Clear bit = 0,
    @TotalTokensUsedRollup int = NULL,
    @TotalPromptTokensUsedRollup_Clear bit = 0,
    @TotalPromptTokensUsedRollup int = NULL,
    @TotalCompletionTokensUsedRollup_Clear bit = 0,
    @TotalCompletionTokensUsedRollup int = NULL,
    @TotalCostRollup_Clear bit = 0,
    @TotalCostRollup decimal(19, 8) = NULL,
    @ConversationDetailID_Clear bit = 0,
    @ConversationDetailID uniqueidentifier = NULL,
    @ConversationDetailSequence_Clear bit = 0,
    @ConversationDetailSequence int = NULL,
    @CancellationReason_Clear bit = 0,
    @CancellationReason nvarchar(30) = NULL,
    @FinalStep_Clear bit = 0,
    @FinalStep nvarchar(30) = NULL,
    @FinalPayload_Clear bit = 0,
    @FinalPayload nvarchar(MAX) = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @LastRunID_Clear bit = 0,
    @LastRunID uniqueidentifier = NULL,
    @StartingPayload_Clear bit = 0,
    @StartingPayload nvarchar(MAX) = NULL,
    @TotalPromptIterations int = NULL,
    @ConfigurationID_Clear bit = 0,
    @ConfigurationID uniqueidentifier = NULL,
    @OverrideModelID_Clear bit = 0,
    @OverrideModelID uniqueidentifier = NULL,
    @OverrideVendorID_Clear bit = 0,
    @OverrideVendorID uniqueidentifier = NULL,
    @Data_Clear bit = 0,
    @Data nvarchar(MAX) = NULL,
    @Verbose_Clear bit = 0,
    @Verbose bit = NULL,
    @EffortLevel_Clear bit = 0,
    @EffortLevel int = NULL,
    @RunName_Clear bit = 0,
    @RunName nvarchar(255) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @ScheduledJobRunID_Clear bit = 0,
    @ScheduledJobRunID uniqueidentifier = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @PrimaryScopeEntityID_Clear bit = 0,
    @PrimaryScopeEntityID uniqueidentifier = NULL,
    @PrimaryScopeRecordID_Clear bit = 0,
    @PrimaryScopeRecordID nvarchar(100) = NULL,
    @SecondaryScopes_Clear bit = 0,
    @SecondaryScopes nvarchar(MAX) = NULL,
    @ExternalReferenceID_Clear bit = 0,
    @ExternalReferenceID nvarchar(200) = NULL,
    @CompanyID_Clear bit = 0,
    @CompanyID uniqueidentifier = NULL,
    @TotalCacheReadTokensUsed_Clear bit = 0,
    @TotalCacheReadTokensUsed int = NULL,
    @TotalCacheWriteTokensUsed_Clear bit = 0,
    @TotalCacheWriteTokensUsed int = NULL,
    @LastHeartbeatAt_Clear bit = 0,
    @LastHeartbeatAt datetimeoffset = NULL,
    @AgentSessionID_Clear bit = 0,
    @AgentSessionID uniqueidentifier = NULL,
    @PlanMode bit = NULL,
    @ExternalSessionID_Clear bit = 0,
    @ExternalSessionID nvarchar(255) = NULL,
    @ContinuationDepth int = NULL,
    @BoundActionParams_Clear bit = 0,
    @BoundActionParams nvarchar(MAX) = NULL,
    @TotalThinkingTokensUsed_Clear bit = 0,
    @TotalThinkingTokensUsed int = NULL,
    @CapabilityEnvelopeJSON_Clear bit = 0,
    @CapabilityEnvelopeJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentRun]
            (
                [ID],
                [AgentID],
                [ParentRunID],
                [Status],
                [StartedAt],
                [CompletedAt],
                [Success],
                [ErrorMessage],
                [ConversationID],
                [UserID],
                [Result],
                [AgentState],
                [TotalTokensUsed],
                [TotalCost],
                [TotalPromptTokensUsed],
                [TotalCompletionTokensUsed],
                [TotalTokensUsedRollup],
                [TotalPromptTokensUsedRollup],
                [TotalCompletionTokensUsedRollup],
                [TotalCostRollup],
                [ConversationDetailID],
                [ConversationDetailSequence],
                [CancellationReason],
                [FinalStep],
                [FinalPayload],
                [Message],
                [LastRunID],
                [StartingPayload],
                [TotalPromptIterations],
                [ConfigurationID],
                [OverrideModelID],
                [OverrideVendorID],
                [Data],
                [Verbose],
                [EffortLevel],
                [RunName],
                [Comments],
                [ScheduledJobRunID],
                [TestRunID],
                [PrimaryScopeEntityID],
                [PrimaryScopeRecordID],
                [SecondaryScopes],
                [ExternalReferenceID],
                [CompanyID],
                [TotalCacheReadTokensUsed],
                [TotalCacheWriteTokensUsed],
                [LastHeartbeatAt],
                [AgentSessionID],
                [PlanMode],
                [ExternalSessionID],
                [ContinuationDepth],
                [BoundActionParams],
                [TotalThinkingTokensUsed],
                [CapabilityEnvelopeJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                CASE WHEN @ParentRunID_Clear = 1 THEN NULL ELSE ISNULL(@ParentRunID, NULL) END,
                ISNULL(@Status, 'Running'),
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @Success_Clear = 1 THEN NULL ELSE ISNULL(@Success, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @Result_Clear = 1 THEN NULL ELSE ISNULL(@Result, NULL) END,
                CASE WHEN @AgentState_Clear = 1 THEN NULL ELSE ISNULL(@AgentState, NULL) END,
                CASE WHEN @TotalTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsed, 0) END,
                CASE WHEN @TotalCost_Clear = 1 THEN NULL ELSE ISNULL(@TotalCost, 0.00000000) END,
                CASE WHEN @TotalPromptTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsed, NULL) END,
                CASE WHEN @TotalCompletionTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsed, NULL) END,
                CASE WHEN @TotalTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsedRollup, NULL) END,
                CASE WHEN @TotalPromptTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsedRollup, NULL) END,
                CASE WHEN @TotalCompletionTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsedRollup, NULL) END,
                CASE WHEN @TotalCostRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCostRollup, NULL) END,
                CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, NULL) END,
                CASE WHEN @ConversationDetailSequence_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailSequence, NULL) END,
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                CASE WHEN @FinalStep_Clear = 1 THEN NULL ELSE ISNULL(@FinalStep, NULL) END,
                CASE WHEN @FinalPayload_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayload, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @LastRunID_Clear = 1 THEN NULL ELSE ISNULL(@LastRunID, NULL) END,
                CASE WHEN @StartingPayload_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayload, NULL) END,
                ISNULL(@TotalPromptIterations, 0),
                CASE WHEN @ConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationID, NULL) END,
                CASE WHEN @OverrideModelID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideModelID, NULL) END,
                CASE WHEN @OverrideVendorID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideVendorID, NULL) END,
                CASE WHEN @Data_Clear = 1 THEN NULL ELSE ISNULL(@Data, NULL) END,
                CASE WHEN @Verbose_Clear = 1 THEN NULL ELSE ISNULL(@Verbose, 0) END,
                CASE WHEN @EffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@EffortLevel, NULL) END,
                CASE WHEN @RunName_Clear = 1 THEN NULL ELSE ISNULL(@RunName, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, NULL) END,
                CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, NULL) END,
                CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, NULL) END,
                CASE WHEN @ExternalReferenceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalReferenceID, NULL) END,
                CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, NULL) END,
                CASE WHEN @TotalCacheReadTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheReadTokensUsed, NULL) END,
                CASE WHEN @TotalCacheWriteTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheWriteTokensUsed, NULL) END,
                CASE WHEN @LastHeartbeatAt_Clear = 1 THEN NULL ELSE ISNULL(@LastHeartbeatAt, NULL) END,
                CASE WHEN @AgentSessionID_Clear = 1 THEN NULL ELSE ISNULL(@AgentSessionID, NULL) END,
                ISNULL(@PlanMode, 0),
                CASE WHEN @ExternalSessionID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalSessionID, NULL) END,
                ISNULL(@ContinuationDepth, 0),
                CASE WHEN @BoundActionParams_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParams, NULL) END,
                CASE WHEN @TotalThinkingTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalThinkingTokensUsed, NULL) END,
                CASE WHEN @CapabilityEnvelopeJSON_Clear = 1 THEN NULL ELSE ISNULL(@CapabilityEnvelopeJSON, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentRun]
            (
                [AgentID],
                [ParentRunID],
                [Status],
                [StartedAt],
                [CompletedAt],
                [Success],
                [ErrorMessage],
                [ConversationID],
                [UserID],
                [Result],
                [AgentState],
                [TotalTokensUsed],
                [TotalCost],
                [TotalPromptTokensUsed],
                [TotalCompletionTokensUsed],
                [TotalTokensUsedRollup],
                [TotalPromptTokensUsedRollup],
                [TotalCompletionTokensUsedRollup],
                [TotalCostRollup],
                [ConversationDetailID],
                [ConversationDetailSequence],
                [CancellationReason],
                [FinalStep],
                [FinalPayload],
                [Message],
                [LastRunID],
                [StartingPayload],
                [TotalPromptIterations],
                [ConfigurationID],
                [OverrideModelID],
                [OverrideVendorID],
                [Data],
                [Verbose],
                [EffortLevel],
                [RunName],
                [Comments],
                [ScheduledJobRunID],
                [TestRunID],
                [PrimaryScopeEntityID],
                [PrimaryScopeRecordID],
                [SecondaryScopes],
                [ExternalReferenceID],
                [CompanyID],
                [TotalCacheReadTokensUsed],
                [TotalCacheWriteTokensUsed],
                [LastHeartbeatAt],
                [AgentSessionID],
                [PlanMode],
                [ExternalSessionID],
                [ContinuationDepth],
                [BoundActionParams],
                [TotalThinkingTokensUsed],
                [CapabilityEnvelopeJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                CASE WHEN @ParentRunID_Clear = 1 THEN NULL ELSE ISNULL(@ParentRunID, NULL) END,
                ISNULL(@Status, 'Running'),
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @Success_Clear = 1 THEN NULL ELSE ISNULL(@Success, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @Result_Clear = 1 THEN NULL ELSE ISNULL(@Result, NULL) END,
                CASE WHEN @AgentState_Clear = 1 THEN NULL ELSE ISNULL(@AgentState, NULL) END,
                CASE WHEN @TotalTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsed, 0) END,
                CASE WHEN @TotalCost_Clear = 1 THEN NULL ELSE ISNULL(@TotalCost, 0.00000000) END,
                CASE WHEN @TotalPromptTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsed, NULL) END,
                CASE WHEN @TotalCompletionTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsed, NULL) END,
                CASE WHEN @TotalTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsedRollup, NULL) END,
                CASE WHEN @TotalPromptTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsedRollup, NULL) END,
                CASE WHEN @TotalCompletionTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsedRollup, NULL) END,
                CASE WHEN @TotalCostRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCostRollup, NULL) END,
                CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, NULL) END,
                CASE WHEN @ConversationDetailSequence_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailSequence, NULL) END,
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                CASE WHEN @FinalStep_Clear = 1 THEN NULL ELSE ISNULL(@FinalStep, NULL) END,
                CASE WHEN @FinalPayload_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayload, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @LastRunID_Clear = 1 THEN NULL ELSE ISNULL(@LastRunID, NULL) END,
                CASE WHEN @StartingPayload_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayload, NULL) END,
                ISNULL(@TotalPromptIterations, 0),
                CASE WHEN @ConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationID, NULL) END,
                CASE WHEN @OverrideModelID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideModelID, NULL) END,
                CASE WHEN @OverrideVendorID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideVendorID, NULL) END,
                CASE WHEN @Data_Clear = 1 THEN NULL ELSE ISNULL(@Data, NULL) END,
                CASE WHEN @Verbose_Clear = 1 THEN NULL ELSE ISNULL(@Verbose, 0) END,
                CASE WHEN @EffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@EffortLevel, NULL) END,
                CASE WHEN @RunName_Clear = 1 THEN NULL ELSE ISNULL(@RunName, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, NULL) END,
                CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, NULL) END,
                CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, NULL) END,
                CASE WHEN @ExternalReferenceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalReferenceID, NULL) END,
                CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, NULL) END,
                CASE WHEN @TotalCacheReadTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheReadTokensUsed, NULL) END,
                CASE WHEN @TotalCacheWriteTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheWriteTokensUsed, NULL) END,
                CASE WHEN @LastHeartbeatAt_Clear = 1 THEN NULL ELSE ISNULL(@LastHeartbeatAt, NULL) END,
                CASE WHEN @AgentSessionID_Clear = 1 THEN NULL ELSE ISNULL(@AgentSessionID, NULL) END,
                ISNULL(@PlanMode, 0),
                CASE WHEN @ExternalSessionID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalSessionID, NULL) END,
                ISNULL(@ContinuationDepth, 0),
                CASE WHEN @BoundActionParams_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParams, NULL) END,
                CASE WHEN @TotalThinkingTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalThinkingTokensUsed, NULL) END,
                CASE WHEN @CapabilityEnvelopeJSON_Clear = 1 THEN NULL ELSE ISNULL(@CapabilityEnvelopeJSON, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[AIAgentRun] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: AI Agent Runs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: spUpdateAIAgentRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentRun]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @ParentRunID_Clear bit = 0,
    @ParentRunID uniqueidentifier = NULL,
    @Status nvarchar(50) = NULL,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @Success_Clear bit = 0,
    @Success bit = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @Result_Clear bit = 0,
    @Result nvarchar(MAX) = NULL,
    @AgentState_Clear bit = 0,
    @AgentState nvarchar(MAX) = NULL,
    @TotalTokensUsed_Clear bit = 0,
    @TotalTokensUsed int = NULL,
    @TotalCost_Clear bit = 0,
    @TotalCost decimal(19, 8) = NULL,
    @TotalPromptTokensUsed_Clear bit = 0,
    @TotalPromptTokensUsed int = NULL,
    @TotalCompletionTokensUsed_Clear bit = 0,
    @TotalCompletionTokensUsed int = NULL,
    @TotalTokensUsedRollup_Clear bit = 0,
    @TotalTokensUsedRollup int = NULL,
    @TotalPromptTokensUsedRollup_Clear bit = 0,
    @TotalPromptTokensUsedRollup int = NULL,
    @TotalCompletionTokensUsedRollup_Clear bit = 0,
    @TotalCompletionTokensUsedRollup int = NULL,
    @TotalCostRollup_Clear bit = 0,
    @TotalCostRollup decimal(19, 8) = NULL,
    @ConversationDetailID_Clear bit = 0,
    @ConversationDetailID uniqueidentifier = NULL,
    @ConversationDetailSequence_Clear bit = 0,
    @ConversationDetailSequence int = NULL,
    @CancellationReason_Clear bit = 0,
    @CancellationReason nvarchar(30) = NULL,
    @FinalStep_Clear bit = 0,
    @FinalStep nvarchar(30) = NULL,
    @FinalPayload_Clear bit = 0,
    @FinalPayload nvarchar(MAX) = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @LastRunID_Clear bit = 0,
    @LastRunID uniqueidentifier = NULL,
    @StartingPayload_Clear bit = 0,
    @StartingPayload nvarchar(MAX) = NULL,
    @TotalPromptIterations int = NULL,
    @ConfigurationID_Clear bit = 0,
    @ConfigurationID uniqueidentifier = NULL,
    @OverrideModelID_Clear bit = 0,
    @OverrideModelID uniqueidentifier = NULL,
    @OverrideVendorID_Clear bit = 0,
    @OverrideVendorID uniqueidentifier = NULL,
    @Data_Clear bit = 0,
    @Data nvarchar(MAX) = NULL,
    @Verbose_Clear bit = 0,
    @Verbose bit = NULL,
    @EffortLevel_Clear bit = 0,
    @EffortLevel int = NULL,
    @RunName_Clear bit = 0,
    @RunName nvarchar(255) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @ScheduledJobRunID_Clear bit = 0,
    @ScheduledJobRunID uniqueidentifier = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @PrimaryScopeEntityID_Clear bit = 0,
    @PrimaryScopeEntityID uniqueidentifier = NULL,
    @PrimaryScopeRecordID_Clear bit = 0,
    @PrimaryScopeRecordID nvarchar(100) = NULL,
    @SecondaryScopes_Clear bit = 0,
    @SecondaryScopes nvarchar(MAX) = NULL,
    @ExternalReferenceID_Clear bit = 0,
    @ExternalReferenceID nvarchar(200) = NULL,
    @CompanyID_Clear bit = 0,
    @CompanyID uniqueidentifier = NULL,
    @TotalCacheReadTokensUsed_Clear bit = 0,
    @TotalCacheReadTokensUsed int = NULL,
    @TotalCacheWriteTokensUsed_Clear bit = 0,
    @TotalCacheWriteTokensUsed int = NULL,
    @LastHeartbeatAt_Clear bit = 0,
    @LastHeartbeatAt datetimeoffset = NULL,
    @AgentSessionID_Clear bit = 0,
    @AgentSessionID uniqueidentifier = NULL,
    @PlanMode bit = NULL,
    @ExternalSessionID_Clear bit = 0,
    @ExternalSessionID nvarchar(255) = NULL,
    @ContinuationDepth int = NULL,
    @BoundActionParams_Clear bit = 0,
    @BoundActionParams nvarchar(MAX) = NULL,
    @TotalThinkingTokensUsed_Clear bit = 0,
    @TotalThinkingTokensUsed int = NULL,
    @CapabilityEnvelopeJSON_Clear bit = 0,
    @CapabilityEnvelopeJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentRun]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [ParentRunID] = CASE WHEN @ParentRunID_Clear = 1 THEN NULL ELSE ISNULL(@ParentRunID, [ParentRunID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [StartedAt] = ISNULL(@StartedAt, [StartedAt]),
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [Success] = CASE WHEN @Success_Clear = 1 THEN NULL ELSE ISNULL(@Success, [Success]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [ConversationID] = CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, [ConversationID]) END,
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [Result] = CASE WHEN @Result_Clear = 1 THEN NULL ELSE ISNULL(@Result, [Result]) END,
        [AgentState] = CASE WHEN @AgentState_Clear = 1 THEN NULL ELSE ISNULL(@AgentState, [AgentState]) END,
        [TotalTokensUsed] = CASE WHEN @TotalTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsed, [TotalTokensUsed]) END,
        [TotalCost] = CASE WHEN @TotalCost_Clear = 1 THEN NULL ELSE ISNULL(@TotalCost, [TotalCost]) END,
        [TotalPromptTokensUsed] = CASE WHEN @TotalPromptTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsed, [TotalPromptTokensUsed]) END,
        [TotalCompletionTokensUsed] = CASE WHEN @TotalCompletionTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsed, [TotalCompletionTokensUsed]) END,
        [TotalTokensUsedRollup] = CASE WHEN @TotalTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalTokensUsedRollup, [TotalTokensUsedRollup]) END,
        [TotalPromptTokensUsedRollup] = CASE WHEN @TotalPromptTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalPromptTokensUsedRollup, [TotalPromptTokensUsedRollup]) END,
        [TotalCompletionTokensUsedRollup] = CASE WHEN @TotalCompletionTokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCompletionTokensUsedRollup, [TotalCompletionTokensUsedRollup]) END,
        [TotalCostRollup] = CASE WHEN @TotalCostRollup_Clear = 1 THEN NULL ELSE ISNULL(@TotalCostRollup, [TotalCostRollup]) END,
        [ConversationDetailID] = CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, [ConversationDetailID]) END,
        [ConversationDetailSequence] = CASE WHEN @ConversationDetailSequence_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailSequence, [ConversationDetailSequence]) END,
        [CancellationReason] = CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, [CancellationReason]) END,
        [FinalStep] = CASE WHEN @FinalStep_Clear = 1 THEN NULL ELSE ISNULL(@FinalStep, [FinalStep]) END,
        [FinalPayload] = CASE WHEN @FinalPayload_Clear = 1 THEN NULL ELSE ISNULL(@FinalPayload, [FinalPayload]) END,
        [Message] = CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, [Message]) END,
        [LastRunID] = CASE WHEN @LastRunID_Clear = 1 THEN NULL ELSE ISNULL(@LastRunID, [LastRunID]) END,
        [StartingPayload] = CASE WHEN @StartingPayload_Clear = 1 THEN NULL ELSE ISNULL(@StartingPayload, [StartingPayload]) END,
        [TotalPromptIterations] = ISNULL(@TotalPromptIterations, [TotalPromptIterations]),
        [ConfigurationID] = CASE WHEN @ConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationID, [ConfigurationID]) END,
        [OverrideModelID] = CASE WHEN @OverrideModelID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideModelID, [OverrideModelID]) END,
        [OverrideVendorID] = CASE WHEN @OverrideVendorID_Clear = 1 THEN NULL ELSE ISNULL(@OverrideVendorID, [OverrideVendorID]) END,
        [Data] = CASE WHEN @Data_Clear = 1 THEN NULL ELSE ISNULL(@Data, [Data]) END,
        [Verbose] = CASE WHEN @Verbose_Clear = 1 THEN NULL ELSE ISNULL(@Verbose, [Verbose]) END,
        [EffortLevel] = CASE WHEN @EffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@EffortLevel, [EffortLevel]) END,
        [RunName] = CASE WHEN @RunName_Clear = 1 THEN NULL ELSE ISNULL(@RunName, [RunName]) END,
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [ScheduledJobRunID] = CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, [ScheduledJobRunID]) END,
        [TestRunID] = CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, [TestRunID]) END,
        [PrimaryScopeEntityID] = CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, [PrimaryScopeEntityID]) END,
        [PrimaryScopeRecordID] = CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, [PrimaryScopeRecordID]) END,
        [SecondaryScopes] = CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, [SecondaryScopes]) END,
        [ExternalReferenceID] = CASE WHEN @ExternalReferenceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalReferenceID, [ExternalReferenceID]) END,
        [CompanyID] = CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, [CompanyID]) END,
        [TotalCacheReadTokensUsed] = CASE WHEN @TotalCacheReadTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheReadTokensUsed, [TotalCacheReadTokensUsed]) END,
        [TotalCacheWriteTokensUsed] = CASE WHEN @TotalCacheWriteTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalCacheWriteTokensUsed, [TotalCacheWriteTokensUsed]) END,
        [LastHeartbeatAt] = CASE WHEN @LastHeartbeatAt_Clear = 1 THEN NULL ELSE ISNULL(@LastHeartbeatAt, [LastHeartbeatAt]) END,
        [AgentSessionID] = CASE WHEN @AgentSessionID_Clear = 1 THEN NULL ELSE ISNULL(@AgentSessionID, [AgentSessionID]) END,
        [PlanMode] = ISNULL(@PlanMode, [PlanMode]),
        [ExternalSessionID] = CASE WHEN @ExternalSessionID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalSessionID, [ExternalSessionID]) END,
        [ContinuationDepth] = ISNULL(@ContinuationDepth, [ContinuationDepth]),
        [BoundActionParams] = CASE WHEN @BoundActionParams_Clear = 1 THEN NULL ELSE ISNULL(@BoundActionParams, [BoundActionParams]) END,
        [TotalThinkingTokensUsed] = CASE WHEN @TotalThinkingTokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TotalThinkingTokensUsed, [TotalThinkingTokensUsed]) END,
        [CapabilityEnvelopeJSON] = CASE WHEN @CapabilityEnvelopeJSON_Clear = 1 THEN NULL ELSE ISNULL(@CapabilityEnvelopeJSON, [CapabilityEnvelopeJSON]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[AIAgentRun] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[AIAgentRun] WHERE [ID] = @ID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentRun table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentRun]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentRun];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentRun
ON [${flyway:defaultSchema}].[AIAgentRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentRun]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentRun] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: AI Agent Runs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: spDeleteAIAgentRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentContextItem using cursor to call spUpdateAIAgentContextItem
    DECLARE @MJAIAgentContextItems_AgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_EventType nvarchar(20)
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemType nvarchar(30)
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentNoteID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentExampleID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_SkillID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_GraphConceptID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemEntityID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemRecordID nvarchar(450)
    DECLARE @MJAIAgentContextItems_AgentRunID_ShortID nvarchar(10)
    DECLARE @MJAIAgentContextItems_AgentRunID_Rank int
    DECLARE @MJAIAgentContextItems_AgentRunID_Similarity decimal(5, 4)
    DECLARE @MJAIAgentContextItems_AgentRunID_Details nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentContextItems_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentRunID], [AgentRunStepID], [AgentSessionID], [ConversationDetailID], [EventType], [ItemType], [AgentNoteID], [AgentExampleID], [SkillID], [GraphConceptID], [ScopedPromptPartID], [ItemEntityID], [ItemRecordID], [ShortID], [Rank], [Similarity], [Details]
        FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentContextItems_AgentRunID_cursor INTO @MJAIAgentContextItems_AgentRunIDID, @MJAIAgentContextItems_AgentRunID_AgentRunID, @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @MJAIAgentContextItems_AgentRunID_AgentSessionID, @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @MJAIAgentContextItems_AgentRunID_EventType, @MJAIAgentContextItems_AgentRunID_ItemType, @MJAIAgentContextItems_AgentRunID_AgentNoteID, @MJAIAgentContextItems_AgentRunID_AgentExampleID, @MJAIAgentContextItems_AgentRunID_SkillID, @MJAIAgentContextItems_AgentRunID_GraphConceptID, @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @MJAIAgentContextItems_AgentRunID_ItemEntityID, @MJAIAgentContextItems_AgentRunID_ItemRecordID, @MJAIAgentContextItems_AgentRunID_ShortID, @MJAIAgentContextItems_AgentRunID_Rank, @MJAIAgentContextItems_AgentRunID_Similarity, @MJAIAgentContextItems_AgentRunID_Details

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentContextItems_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentContextItem] @ID = @MJAIAgentContextItems_AgentRunIDID, @AgentRunID_Clear = 1, @AgentRunID = @MJAIAgentContextItems_AgentRunID_AgentRunID, @AgentRunStepID = @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @AgentSessionID = @MJAIAgentContextItems_AgentRunID_AgentSessionID, @ConversationDetailID = @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @EventType = @MJAIAgentContextItems_AgentRunID_EventType, @ItemType = @MJAIAgentContextItems_AgentRunID_ItemType, @AgentNoteID = @MJAIAgentContextItems_AgentRunID_AgentNoteID, @AgentExampleID = @MJAIAgentContextItems_AgentRunID_AgentExampleID, @SkillID = @MJAIAgentContextItems_AgentRunID_SkillID, @GraphConceptID = @MJAIAgentContextItems_AgentRunID_GraphConceptID, @ScopedPromptPartID = @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @ItemEntityID = @MJAIAgentContextItems_AgentRunID_ItemEntityID, @ItemRecordID = @MJAIAgentContextItems_AgentRunID_ItemRecordID, @ShortID = @MJAIAgentContextItems_AgentRunID_ShortID, @Rank = @MJAIAgentContextItems_AgentRunID_Rank, @Similarity = @MJAIAgentContextItems_AgentRunID_Similarity, @Details = @MJAIAgentContextItems_AgentRunID_Details

        FETCH NEXT FROM cascade_update_MJAIAgentContextItems_AgentRunID_cursor INTO @MJAIAgentContextItems_AgentRunIDID, @MJAIAgentContextItems_AgentRunID_AgentRunID, @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @MJAIAgentContextItems_AgentRunID_AgentSessionID, @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @MJAIAgentContextItems_AgentRunID_EventType, @MJAIAgentContextItems_AgentRunID_ItemType, @MJAIAgentContextItems_AgentRunID_AgentNoteID, @MJAIAgentContextItems_AgentRunID_AgentExampleID, @MJAIAgentContextItems_AgentRunID_SkillID, @MJAIAgentContextItems_AgentRunID_GraphConceptID, @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @MJAIAgentContextItems_AgentRunID_ItemEntityID, @MJAIAgentContextItems_AgentRunID_ItemRecordID, @MJAIAgentContextItems_AgentRunID_ShortID, @MJAIAgentContextItems_AgentRunID_Rank, @MJAIAgentContextItems_AgentRunID_Similarity, @MJAIAgentContextItems_AgentRunID_Details
    END

    CLOSE cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    
    -- Cascade update on AIAgentExample using cursor to call spUpdateAIAgentExample
    DECLARE @MJAIAgentExamples_SourceAIAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Type nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated bit
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore decimal(5, 2)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_AccessCount int
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [UserID], [CompanyID], [Type], [ExampleInput], [ExampleOutput], [IsAutoGenerated], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [SuccessScore], [Comments], [Status], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [EmbeddingVectorBinary]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [SourceAIAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor INTO @MJAIAgentExamples_SourceAIAgentRunIDID, @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @MJAIAgentExamples_SourceAIAgentRunID_UserID, @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @MJAIAgentExamples_SourceAIAgentRunID_Type, @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @MJAIAgentExamples_SourceAIAgentRunID_Comments, @MJAIAgentExamples_SourceAIAgentRunID_Status, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentExample] @ID = @MJAIAgentExamples_SourceAIAgentRunIDID, @AgentID = @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @UserID = @MJAIAgentExamples_SourceAIAgentRunID_UserID, @CompanyID = @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @Type = @MJAIAgentExamples_SourceAIAgentRunID_Type, @ExampleInput = @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @ExampleOutput = @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @IsAutoGenerated = @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @SourceConversationID = @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @SourceAIAgentRunID_Clear = 1, @SourceAIAgentRunID = @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @SuccessScore = @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @Comments = @MJAIAgentExamples_SourceAIAgentRunID_Comments, @Status = @MJAIAgentExamples_SourceAIAgentRunID_Status, @EmbeddingVector = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @LastAccessedAt = @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @AccessCount = @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @ExpiresAt = @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @EmbeddingVectorBinary = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary

        FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor INTO @MJAIAgentExamples_SourceAIAgentRunIDID, @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @MJAIAgentExamples_SourceAIAgentRunID_UserID, @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @MJAIAgentExamples_SourceAIAgentRunID_Type, @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @MJAIAgentExamples_SourceAIAgentRunID_Comments, @MJAIAgentExamples_SourceAIAgentRunID_Status, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary
    END

    CLOSE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    
    -- Cascade update on AIAgentLearningCycleProposalSource using cursor to call spUpdateAIAgentLearningCycleProposalSource
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ProposalID], [Role], [TrustTierAtSnapshot], [SourceNoteID], [SourceAgentRunID], [SourceConversationDetailID], [SourceGraphConceptID], [SourceGraphEdgeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycleProposalSource] @ID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @ProposalID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @Role = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @TrustTierAtSnapshot = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @SourceNoteID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @SourceAgentRunID_Clear = 1, @SourceAgentRunID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @SourceConversationDetailID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @SourceGraphConceptID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @SourceGraphEdgeID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @SourceEntityID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @SourceRecordID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID
    END

    CLOSE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    
    -- Cascade update on AIAgentLearningCycle using cursor to call spUpdateAIAgentLearningCycle
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType nvarchar(30)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD decimal(10, 4)
    DECLARE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [StartedAt], [EndedAt], [Status], [AgentSummary], [CycleType], [CompanyID], [ExecutedByAgentRunID], [ProposalsGenerated], [ProposalsVerified], [ProposalsApplied], [TotalCostUSD]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycle]
        WHERE [ExecutedByAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor INTO @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycle] @ID = @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @AgentID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @StartedAt = @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @EndedAt = @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @Status = @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @AgentSummary = @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @CycleType = @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @CompanyID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @ExecutedByAgentRunID_Clear = 1, @ExecutedByAgentRunID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @ProposalsGenerated = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @ProposalsVerified = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @ProposalsApplied = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @TotalCostUSD = @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor INTO @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD
    END

    CLOSE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_SourceAIAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AccessCount int
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical bit
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [SourceAIAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor INTO @MJAIAgentNotes_SourceAIAgentRunIDID, @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @MJAIAgentNotes_SourceAIAgentRunID_Note, @MJAIAgentNotes_SourceAIAgentRunID_UserID, @MJAIAgentNotes_SourceAIAgentRunID_Type, @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentNotes_SourceAIAgentRunID_Comments, @MJAIAgentNotes_SourceAIAgentRunID_Status, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_SourceAIAgentRunIDID, @AgentID = @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @Note = @MJAIAgentNotes_SourceAIAgentRunID_Note, @UserID = @MJAIAgentNotes_SourceAIAgentRunID_UserID, @Type = @MJAIAgentNotes_SourceAIAgentRunID_Type, @IsAutoGenerated = @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @Comments = @MJAIAgentNotes_SourceAIAgentRunID_Comments, @Status = @MJAIAgentNotes_SourceAIAgentRunID_Status, @SourceConversationID = @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @SourceAIAgentRunID_Clear = 1, @SourceAIAgentRunID = @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @ExpiresAt = @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @AuthorType = @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor INTO @MJAIAgentNotes_SourceAIAgentRunIDID, @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @MJAIAgentNotes_SourceAIAgentRunID_Note, @MJAIAgentNotes_SourceAIAgentRunID_UserID, @MJAIAgentNotes_SourceAIAgentRunID_Type, @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentNotes_SourceAIAgentRunID_Comments, @MJAIAgentNotes_SourceAIAgentRunID_Status, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    
    -- Cascade update on AIAgentRequest using cursor to call spUpdateAIAgentRequest
    DECLARE @MJAIAgentRequests_OriginatingAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Request nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Response nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseData nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Priority int
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource nvarchar(20)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider nvarchar(100)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference nvarchar(500)
    DECLARE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [RequestedAt], [RequestForUserID], [Status], [Request], [Response], [ResponseByUserID], [RespondedAt], [Comments], [RequestTypeID], [ResponseSchema], [ResponseData], [Priority], [ExpiresAt], [OriginatingAgentRunID], [OriginatingAgentRunStepID], [ResumingAgentRunID], [ResponseSource], [OriginatingTaskID], [HumanTaskProvider], [HumanTaskExternalReference]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [OriginatingAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor INTO @MJAIAgentRequests_OriginatingAgentRunIDID, @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @MJAIAgentRequests_OriginatingAgentRunID_Status, @MJAIAgentRequests_OriginatingAgentRunID_Request, @MJAIAgentRequests_OriginatingAgentRunID_Response, @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @MJAIAgentRequests_OriginatingAgentRunID_Comments, @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @MJAIAgentRequests_OriginatingAgentRunID_Priority, @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRequest] @ID = @MJAIAgentRequests_OriginatingAgentRunIDID, @AgentID = @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @RequestedAt = @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @RequestForUserID = @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @Status = @MJAIAgentRequests_OriginatingAgentRunID_Status, @Request = @MJAIAgentRequests_OriginatingAgentRunID_Request, @Response = @MJAIAgentRequests_OriginatingAgentRunID_Response, @ResponseByUserID = @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @RespondedAt = @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @Comments = @MJAIAgentRequests_OriginatingAgentRunID_Comments, @RequestTypeID = @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @ResponseSchema = @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @ResponseData = @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @Priority = @MJAIAgentRequests_OriginatingAgentRunID_Priority, @ExpiresAt = @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @OriginatingAgentRunID_Clear = 1, @OriginatingAgentRunID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @OriginatingAgentRunStepID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @ResumingAgentRunID = @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @ResponseSource = @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @OriginatingTaskID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @HumanTaskProvider = @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @HumanTaskExternalReference = @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference

        FETCH NEXT FROM cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor INTO @MJAIAgentRequests_OriginatingAgentRunIDID, @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @MJAIAgentRequests_OriginatingAgentRunID_Status, @MJAIAgentRequests_OriginatingAgentRunID_Request, @MJAIAgentRequests_OriginatingAgentRunID_Response, @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @MJAIAgentRequests_OriginatingAgentRunID_Comments, @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @MJAIAgentRequests_OriginatingAgentRunID_Priority, @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference
    END

    CLOSE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    
    -- Cascade update on AIAgentRequest using cursor to call spUpdateAIAgentRequest
    DECLARE @MJAIAgentRequests_ResumingAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestedAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Request nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Response nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RespondedAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseData nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Priority int
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseSource nvarchar(20)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider nvarchar(100)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference nvarchar(500)
    DECLARE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [RequestedAt], [RequestForUserID], [Status], [Request], [Response], [ResponseByUserID], [RespondedAt], [Comments], [RequestTypeID], [ResponseSchema], [ResponseData], [Priority], [ExpiresAt], [OriginatingAgentRunID], [OriginatingAgentRunStepID], [ResumingAgentRunID], [ResponseSource], [OriginatingTaskID], [HumanTaskProvider], [HumanTaskExternalReference]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [ResumingAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor INTO @MJAIAgentRequests_ResumingAgentRunIDID, @MJAIAgentRequests_ResumingAgentRunID_AgentID, @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @MJAIAgentRequests_ResumingAgentRunID_Status, @MJAIAgentRequests_ResumingAgentRunID_Request, @MJAIAgentRequests_ResumingAgentRunID_Response, @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @MJAIAgentRequests_ResumingAgentRunID_Comments, @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @MJAIAgentRequests_ResumingAgentRunID_Priority, @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRequest] @ID = @MJAIAgentRequests_ResumingAgentRunIDID, @AgentID = @MJAIAgentRequests_ResumingAgentRunID_AgentID, @RequestedAt = @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @RequestForUserID = @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @Status = @MJAIAgentRequests_ResumingAgentRunID_Status, @Request = @MJAIAgentRequests_ResumingAgentRunID_Request, @Response = @MJAIAgentRequests_ResumingAgentRunID_Response, @ResponseByUserID = @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @RespondedAt = @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @Comments = @MJAIAgentRequests_ResumingAgentRunID_Comments, @RequestTypeID = @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @ResponseSchema = @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @ResponseData = @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @Priority = @MJAIAgentRequests_ResumingAgentRunID_Priority, @ExpiresAt = @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @OriginatingAgentRunID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @OriginatingAgentRunStepID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @ResumingAgentRunID_Clear = 1, @ResumingAgentRunID = @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @ResponseSource = @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @OriginatingTaskID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @HumanTaskProvider = @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @HumanTaskExternalReference = @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference

        FETCH NEXT FROM cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor INTO @MJAIAgentRequests_ResumingAgentRunIDID, @MJAIAgentRequests_ResumingAgentRunID_AgentID, @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @MJAIAgentRequests_ResumingAgentRunID_Status, @MJAIAgentRequests_ResumingAgentRunID_Request, @MJAIAgentRequests_ResumingAgentRunID_Response, @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @MJAIAgentRequests_ResumingAgentRunID_Comments, @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @MJAIAgentRequests_ResumingAgentRunID_Priority, @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference
    END

    CLOSE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    
    -- Cascade delete from AIAgentRunMedia using cursor to call spDeleteAIAgentRunMedia
    DECLARE @MJAIAgentRunMedias_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRunMedia]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor INTO @MJAIAgentRunMedias_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRunMedia] @ID = @MJAIAgentRunMedias_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor INTO @MJAIAgentRunMedias_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    
    -- Cascade delete from AIAgentRunStep using cursor to call spDeleteAIAgentRunStep
    DECLARE @MJAIAgentRunSteps_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRunStep]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor INTO @MJAIAgentRunSteps_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] @ID = @MJAIAgentRunSteps_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor INTO @MJAIAgentRunSteps_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_ParentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_ParentRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_Success bit
    DECLARE @MJAIAgentRuns_ParentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_ParentRunID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_ParentRunID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_ParentRunID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_ParentRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_Verbose bit
    DECLARE @MJAIAgentRuns_ParentRunID_EffortLevel int
    DECLARE @MJAIAgentRuns_ParentRunID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_ParentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_ParentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_ParentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PlanMode bit
    DECLARE @MJAIAgentRuns_ParentRunID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_ParentRunID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_ParentRunID_BoundActionParams nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_CapabilityEnvelopeJSON nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentRuns_ParentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams], [TotalThinkingTokensUsed], [CapabilityEnvelopeJSON]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ParentRunID] = @ID

    OPEN cascade_update_MJAIAgentRuns_ParentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_ParentRunID_cursor INTO @MJAIAgentRuns_ParentRunIDID, @MJAIAgentRuns_ParentRunID_AgentID, @MJAIAgentRuns_ParentRunID_ParentRunID, @MJAIAgentRuns_ParentRunID_Status, @MJAIAgentRuns_ParentRunID_StartedAt, @MJAIAgentRuns_ParentRunID_CompletedAt, @MJAIAgentRuns_ParentRunID_Success, @MJAIAgentRuns_ParentRunID_ErrorMessage, @MJAIAgentRuns_ParentRunID_ConversationID, @MJAIAgentRuns_ParentRunID_UserID, @MJAIAgentRuns_ParentRunID_Result, @MJAIAgentRuns_ParentRunID_AgentState, @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCost, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCostRollup, @MJAIAgentRuns_ParentRunID_ConversationDetailID, @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @MJAIAgentRuns_ParentRunID_CancellationReason, @MJAIAgentRuns_ParentRunID_FinalStep, @MJAIAgentRuns_ParentRunID_FinalPayload, @MJAIAgentRuns_ParentRunID_Message, @MJAIAgentRuns_ParentRunID_LastRunID, @MJAIAgentRuns_ParentRunID_StartingPayload, @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @MJAIAgentRuns_ParentRunID_ConfigurationID, @MJAIAgentRuns_ParentRunID_OverrideModelID, @MJAIAgentRuns_ParentRunID_OverrideVendorID, @MJAIAgentRuns_ParentRunID_Data, @MJAIAgentRuns_ParentRunID_Verbose, @MJAIAgentRuns_ParentRunID_EffortLevel, @MJAIAgentRuns_ParentRunID_RunName, @MJAIAgentRuns_ParentRunID_Comments, @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @MJAIAgentRuns_ParentRunID_TestRunID, @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @MJAIAgentRuns_ParentRunID_SecondaryScopes, @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @MJAIAgentRuns_ParentRunID_CompanyID, @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @MJAIAgentRuns_ParentRunID_AgentSessionID, @MJAIAgentRuns_ParentRunID_PlanMode, @MJAIAgentRuns_ParentRunID_ExternalSessionID, @MJAIAgentRuns_ParentRunID_ContinuationDepth, @MJAIAgentRuns_ParentRunID_BoundActionParams, @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed, @MJAIAgentRuns_ParentRunID_CapabilityEnvelopeJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_ParentRunID_ParentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_ParentRunIDID, @AgentID = @MJAIAgentRuns_ParentRunID_AgentID, @ParentRunID_Clear = 1, @ParentRunID = @MJAIAgentRuns_ParentRunID_ParentRunID, @Status = @MJAIAgentRuns_ParentRunID_Status, @StartedAt = @MJAIAgentRuns_ParentRunID_StartedAt, @CompletedAt = @MJAIAgentRuns_ParentRunID_CompletedAt, @Success = @MJAIAgentRuns_ParentRunID_Success, @ErrorMessage = @MJAIAgentRuns_ParentRunID_ErrorMessage, @ConversationID = @MJAIAgentRuns_ParentRunID_ConversationID, @UserID = @MJAIAgentRuns_ParentRunID_UserID, @Result = @MJAIAgentRuns_ParentRunID_Result, @AgentState = @MJAIAgentRuns_ParentRunID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_ParentRunID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_ParentRunID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_ParentRunID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_ParentRunID_CancellationReason, @FinalStep = @MJAIAgentRuns_ParentRunID_FinalStep, @FinalPayload = @MJAIAgentRuns_ParentRunID_FinalPayload, @Message = @MJAIAgentRuns_ParentRunID_Message, @LastRunID = @MJAIAgentRuns_ParentRunID_LastRunID, @StartingPayload = @MJAIAgentRuns_ParentRunID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_ParentRunID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_ParentRunID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_ParentRunID_OverrideVendorID, @Data = @MJAIAgentRuns_ParentRunID_Data, @Verbose = @MJAIAgentRuns_ParentRunID_Verbose, @EffortLevel = @MJAIAgentRuns_ParentRunID_EffortLevel, @RunName = @MJAIAgentRuns_ParentRunID_RunName, @Comments = @MJAIAgentRuns_ParentRunID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_ParentRunID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_ParentRunID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_ParentRunID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_ParentRunID_AgentSessionID, @PlanMode = @MJAIAgentRuns_ParentRunID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_ParentRunID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_ParentRunID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_ParentRunID_BoundActionParams, @TotalThinkingTokensUsed = @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed, @CapabilityEnvelopeJSON = @MJAIAgentRuns_ParentRunID_CapabilityEnvelopeJSON

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_ParentRunID_cursor INTO @MJAIAgentRuns_ParentRunIDID, @MJAIAgentRuns_ParentRunID_AgentID, @MJAIAgentRuns_ParentRunID_ParentRunID, @MJAIAgentRuns_ParentRunID_Status, @MJAIAgentRuns_ParentRunID_StartedAt, @MJAIAgentRuns_ParentRunID_CompletedAt, @MJAIAgentRuns_ParentRunID_Success, @MJAIAgentRuns_ParentRunID_ErrorMessage, @MJAIAgentRuns_ParentRunID_ConversationID, @MJAIAgentRuns_ParentRunID_UserID, @MJAIAgentRuns_ParentRunID_Result, @MJAIAgentRuns_ParentRunID_AgentState, @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCost, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCostRollup, @MJAIAgentRuns_ParentRunID_ConversationDetailID, @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @MJAIAgentRuns_ParentRunID_CancellationReason, @MJAIAgentRuns_ParentRunID_FinalStep, @MJAIAgentRuns_ParentRunID_FinalPayload, @MJAIAgentRuns_ParentRunID_Message, @MJAIAgentRuns_ParentRunID_LastRunID, @MJAIAgentRuns_ParentRunID_StartingPayload, @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @MJAIAgentRuns_ParentRunID_ConfigurationID, @MJAIAgentRuns_ParentRunID_OverrideModelID, @MJAIAgentRuns_ParentRunID_OverrideVendorID, @MJAIAgentRuns_ParentRunID_Data, @MJAIAgentRuns_ParentRunID_Verbose, @MJAIAgentRuns_ParentRunID_EffortLevel, @MJAIAgentRuns_ParentRunID_RunName, @MJAIAgentRuns_ParentRunID_Comments, @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @MJAIAgentRuns_ParentRunID_TestRunID, @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @MJAIAgentRuns_ParentRunID_SecondaryScopes, @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @MJAIAgentRuns_ParentRunID_CompanyID, @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @MJAIAgentRuns_ParentRunID_AgentSessionID, @MJAIAgentRuns_ParentRunID_PlanMode, @MJAIAgentRuns_ParentRunID_ExternalSessionID, @MJAIAgentRuns_ParentRunID_ContinuationDepth, @MJAIAgentRuns_ParentRunID_BoundActionParams, @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed, @MJAIAgentRuns_ParentRunID_CapabilityEnvelopeJSON
    END

    CLOSE cascade_update_MJAIAgentRuns_ParentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_ParentRunID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_LastRunIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_LastRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_Success bit
    DECLARE @MJAIAgentRuns_LastRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_LastRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_LastRunID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_LastRunID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_LastRunID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_LastRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_Verbose bit
    DECLARE @MJAIAgentRuns_LastRunID_EffortLevel int
    DECLARE @MJAIAgentRuns_LastRunID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_LastRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_LastRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_LastRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PlanMode bit
    DECLARE @MJAIAgentRuns_LastRunID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_LastRunID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_LastRunID_BoundActionParams nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_CapabilityEnvelopeJSON nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentRuns_LastRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams], [TotalThinkingTokensUsed], [CapabilityEnvelopeJSON]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [LastRunID] = @ID

    OPEN cascade_update_MJAIAgentRuns_LastRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_LastRunID_cursor INTO @MJAIAgentRuns_LastRunIDID, @MJAIAgentRuns_LastRunID_AgentID, @MJAIAgentRuns_LastRunID_ParentRunID, @MJAIAgentRuns_LastRunID_Status, @MJAIAgentRuns_LastRunID_StartedAt, @MJAIAgentRuns_LastRunID_CompletedAt, @MJAIAgentRuns_LastRunID_Success, @MJAIAgentRuns_LastRunID_ErrorMessage, @MJAIAgentRuns_LastRunID_ConversationID, @MJAIAgentRuns_LastRunID_UserID, @MJAIAgentRuns_LastRunID_Result, @MJAIAgentRuns_LastRunID_AgentState, @MJAIAgentRuns_LastRunID_TotalTokensUsed, @MJAIAgentRuns_LastRunID_TotalCost, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCostRollup, @MJAIAgentRuns_LastRunID_ConversationDetailID, @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @MJAIAgentRuns_LastRunID_CancellationReason, @MJAIAgentRuns_LastRunID_FinalStep, @MJAIAgentRuns_LastRunID_FinalPayload, @MJAIAgentRuns_LastRunID_Message, @MJAIAgentRuns_LastRunID_LastRunID, @MJAIAgentRuns_LastRunID_StartingPayload, @MJAIAgentRuns_LastRunID_TotalPromptIterations, @MJAIAgentRuns_LastRunID_ConfigurationID, @MJAIAgentRuns_LastRunID_OverrideModelID, @MJAIAgentRuns_LastRunID_OverrideVendorID, @MJAIAgentRuns_LastRunID_Data, @MJAIAgentRuns_LastRunID_Verbose, @MJAIAgentRuns_LastRunID_EffortLevel, @MJAIAgentRuns_LastRunID_RunName, @MJAIAgentRuns_LastRunID_Comments, @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @MJAIAgentRuns_LastRunID_TestRunID, @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @MJAIAgentRuns_LastRunID_SecondaryScopes, @MJAIAgentRuns_LastRunID_ExternalReferenceID, @MJAIAgentRuns_LastRunID_CompanyID, @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @MJAIAgentRuns_LastRunID_AgentSessionID, @MJAIAgentRuns_LastRunID_PlanMode, @MJAIAgentRuns_LastRunID_ExternalSessionID, @MJAIAgentRuns_LastRunID_ContinuationDepth, @MJAIAgentRuns_LastRunID_BoundActionParams, @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed, @MJAIAgentRuns_LastRunID_CapabilityEnvelopeJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_LastRunID_LastRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_LastRunIDID, @AgentID = @MJAIAgentRuns_LastRunID_AgentID, @ParentRunID = @MJAIAgentRuns_LastRunID_ParentRunID, @Status = @MJAIAgentRuns_LastRunID_Status, @StartedAt = @MJAIAgentRuns_LastRunID_StartedAt, @CompletedAt = @MJAIAgentRuns_LastRunID_CompletedAt, @Success = @MJAIAgentRuns_LastRunID_Success, @ErrorMessage = @MJAIAgentRuns_LastRunID_ErrorMessage, @ConversationID = @MJAIAgentRuns_LastRunID_ConversationID, @UserID = @MJAIAgentRuns_LastRunID_UserID, @Result = @MJAIAgentRuns_LastRunID_Result, @AgentState = @MJAIAgentRuns_LastRunID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_LastRunID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_LastRunID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_LastRunID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_LastRunID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_LastRunID_CancellationReason, @FinalStep = @MJAIAgentRuns_LastRunID_FinalStep, @FinalPayload = @MJAIAgentRuns_LastRunID_FinalPayload, @Message = @MJAIAgentRuns_LastRunID_Message, @LastRunID_Clear = 1, @LastRunID = @MJAIAgentRuns_LastRunID_LastRunID, @StartingPayload = @MJAIAgentRuns_LastRunID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_LastRunID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_LastRunID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_LastRunID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_LastRunID_OverrideVendorID, @Data = @MJAIAgentRuns_LastRunID_Data, @Verbose = @MJAIAgentRuns_LastRunID_Verbose, @EffortLevel = @MJAIAgentRuns_LastRunID_EffortLevel, @RunName = @MJAIAgentRuns_LastRunID_RunName, @Comments = @MJAIAgentRuns_LastRunID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_LastRunID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_LastRunID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_LastRunID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_LastRunID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_LastRunID_AgentSessionID, @PlanMode = @MJAIAgentRuns_LastRunID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_LastRunID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_LastRunID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_LastRunID_BoundActionParams, @TotalThinkingTokensUsed = @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed, @CapabilityEnvelopeJSON = @MJAIAgentRuns_LastRunID_CapabilityEnvelopeJSON

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_LastRunID_cursor INTO @MJAIAgentRuns_LastRunIDID, @MJAIAgentRuns_LastRunID_AgentID, @MJAIAgentRuns_LastRunID_ParentRunID, @MJAIAgentRuns_LastRunID_Status, @MJAIAgentRuns_LastRunID_StartedAt, @MJAIAgentRuns_LastRunID_CompletedAt, @MJAIAgentRuns_LastRunID_Success, @MJAIAgentRuns_LastRunID_ErrorMessage, @MJAIAgentRuns_LastRunID_ConversationID, @MJAIAgentRuns_LastRunID_UserID, @MJAIAgentRuns_LastRunID_Result, @MJAIAgentRuns_LastRunID_AgentState, @MJAIAgentRuns_LastRunID_TotalTokensUsed, @MJAIAgentRuns_LastRunID_TotalCost, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCostRollup, @MJAIAgentRuns_LastRunID_ConversationDetailID, @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @MJAIAgentRuns_LastRunID_CancellationReason, @MJAIAgentRuns_LastRunID_FinalStep, @MJAIAgentRuns_LastRunID_FinalPayload, @MJAIAgentRuns_LastRunID_Message, @MJAIAgentRuns_LastRunID_LastRunID, @MJAIAgentRuns_LastRunID_StartingPayload, @MJAIAgentRuns_LastRunID_TotalPromptIterations, @MJAIAgentRuns_LastRunID_ConfigurationID, @MJAIAgentRuns_LastRunID_OverrideModelID, @MJAIAgentRuns_LastRunID_OverrideVendorID, @MJAIAgentRuns_LastRunID_Data, @MJAIAgentRuns_LastRunID_Verbose, @MJAIAgentRuns_LastRunID_EffortLevel, @MJAIAgentRuns_LastRunID_RunName, @MJAIAgentRuns_LastRunID_Comments, @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @MJAIAgentRuns_LastRunID_TestRunID, @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @MJAIAgentRuns_LastRunID_SecondaryScopes, @MJAIAgentRuns_LastRunID_ExternalReferenceID, @MJAIAgentRuns_LastRunID_CompanyID, @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @MJAIAgentRuns_LastRunID_AgentSessionID, @MJAIAgentRuns_LastRunID_PlanMode, @MJAIAgentRuns_LastRunID_ExternalSessionID, @MJAIAgentRuns_LastRunID_ContinuationDepth, @MJAIAgentRuns_LastRunID_BoundActionParams, @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed, @MJAIAgentRuns_LastRunID_CapabilityEnvelopeJSON
    END

    CLOSE cascade_update_MJAIAgentRuns_LastRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_LastRunID_cursor
    
    -- Cascade delete from AgentDecisionLog using cursor to call spDeleteAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_SessionRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [SessionRunID] = @ID
    
    OPEN cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor INTO @MJAgentDecisionLogs_SessionRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentDecisionLog] @ID = @MJAgentDecisionLogs_SessionRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor INTO @MJAgentDecisionLogs_SessionRunIDID
    END
    
    CLOSE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    DEALLOCATE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    
    -- Cascade delete from AgentDecisionLog using cursor to call spDeleteAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor INTO @MJAgentDecisionLogs_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentDecisionLog] @ID = @MJAgentDecisionLogs_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor INTO @MJAgentDecisionLogs_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    
    -- Cascade update on ConversationSkill using cursor to call spUpdateConversationSkill
    DECLARE @MJConversationSkills_ActivatedByRunIDID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_ConversationID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_SkillID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_Status nvarchar(20)
    DECLARE @MJConversationSkills_ActivatedByRunID_ActivatedByRunID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_EndedAt datetimeoffset
    DECLARE cascade_update_MJConversationSkills_ActivatedByRunID_cursor CURSOR FOR
        SELECT [ID], [ConversationID], [SkillID], [Status], [ActivatedByRunID], [EndedAt]
        FROM [${flyway:defaultSchema}].[ConversationSkill]
        WHERE [ActivatedByRunID] = @ID

    OPEN cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    FETCH NEXT FROM cascade_update_MJConversationSkills_ActivatedByRunID_cursor INTO @MJConversationSkills_ActivatedByRunIDID, @MJConversationSkills_ActivatedByRunID_ConversationID, @MJConversationSkills_ActivatedByRunID_SkillID, @MJConversationSkills_ActivatedByRunID_Status, @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @MJConversationSkills_ActivatedByRunID_EndedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversationSkills_ActivatedByRunID_ActivatedByRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversationSkill] @ID = @MJConversationSkills_ActivatedByRunIDID, @ConversationID = @MJConversationSkills_ActivatedByRunID_ConversationID, @SkillID = @MJConversationSkills_ActivatedByRunID_SkillID, @Status = @MJConversationSkills_ActivatedByRunID_Status, @ActivatedByRunID_Clear = 1, @ActivatedByRunID = @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @EndedAt = @MJConversationSkills_ActivatedByRunID_EndedAt

        FETCH NEXT FROM cascade_update_MJConversationSkills_ActivatedByRunID_cursor INTO @MJConversationSkills_ActivatedByRunIDID, @MJConversationSkills_ActivatedByRunID_ConversationID, @MJConversationSkills_ActivatedByRunID_SkillID, @MJConversationSkills_ActivatedByRunID_Status, @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @MJConversationSkills_ActivatedByRunID_EndedAt
    END

    CLOSE cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    DEALLOCATE cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    
    -- Cascade update on DuplicateRunDetailMatch using cursor to call spUpdateDuplicateRunDetailMatch
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunIDID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_Action nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap nvarchar(MAX)
    DECLARE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [DuplicateRunDetailID], [MatchSource], [MatchRecordID], [MatchProbability], [MatchedAt], [Action], [ApprovalStatus], [RecordMergeLogID], [MergeStatus], [MergedAt], [RecordMetadata], [AIAgentRunID], [AIPromptRunID], [LLMRecommendation], [LLMConfidence], [LLMReasoning], [LLMProposedSurvivorRecordID], [LLMProposedFieldMap]
        FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor INTO @MJDuplicateRunDetailMatches_AIAgentRunIDID, @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDuplicateRunDetailMatch] @ID = @MJDuplicateRunDetailMatches_AIAgentRunIDID, @DuplicateRunDetailID = @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MatchSource = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MatchRecordID = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MatchProbability = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MatchedAt = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @Action = @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @ApprovalStatus = @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @RecordMergeLogID = @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MergeStatus = @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MergedAt = @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @RecordMetadata = @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @AIPromptRunID = @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @LLMRecommendation = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @LLMConfidence = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @LLMReasoning = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @LLMProposedSurvivorRecordID = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @LLMProposedFieldMap = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap

        FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor INTO @MJDuplicateRunDetailMatches_AIAgentRunIDID, @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap
    END

    CLOSE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    
    -- Cascade update on ExperimentSessionIteration using cursor to call spUpdateExperimentSessionIteration
    DECLARE @MJExperimentSessionIterations_AIAgentRunIDID uniqueidentifier
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID uniqueidentifier
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Sequence int
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Label nvarchar(255)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Score decimal(18, 6)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_ComputeCost decimal(18, 6)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_TokensUsed int
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Rationale nvarchar(MAX)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ExperimentSessionID], [Sequence], [Label], [Status], [Score], [ComputeCost], [TokensUsed], [Rationale], [AIAgentRunID]
        FROM [${flyway:defaultSchema}].[ExperimentSessionIteration]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor INTO @MJExperimentSessionIterations_AIAgentRunIDID, @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @MJExperimentSessionIterations_AIAgentRunID_Sequence, @MJExperimentSessionIterations_AIAgentRunID_Label, @MJExperimentSessionIterations_AIAgentRunID_Status, @MJExperimentSessionIterations_AIAgentRunID_Score, @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @MJExperimentSessionIterations_AIAgentRunID_Rationale, @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateExperimentSessionIteration] @ID = @MJExperimentSessionIterations_AIAgentRunIDID, @ExperimentSessionID = @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @Sequence = @MJExperimentSessionIterations_AIAgentRunID_Sequence, @Label = @MJExperimentSessionIterations_AIAgentRunID_Label, @Status = @MJExperimentSessionIterations_AIAgentRunID_Status, @Score = @MJExperimentSessionIterations_AIAgentRunID_Score, @ComputeCost = @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @TokensUsed = @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @Rationale = @MJExperimentSessionIterations_AIAgentRunID_Rationale, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID

        FETCH NEXT FROM cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor INTO @MJExperimentSessionIterations_AIAgentRunIDID, @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @MJExperimentSessionIterations_AIAgentRunID_Sequence, @MJExperimentSessionIterations_AIAgentRunID_Label, @MJExperimentSessionIterations_AIAgentRunID_Status, @MJExperimentSessionIterations_AIAgentRunID_Score, @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @MJExperimentSessionIterations_AIAgentRunID_Rationale, @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID
    END

    CLOSE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    
    -- Cascade update on ExperimentSession using cursor to call spUpdateExperimentSession
    DECLARE @MJExperimentSessions_AgentRunIDID uniqueidentifier
    DECLARE @MJExperimentSessions_AgentRunID_ExperimentID uniqueidentifier
    DECLARE @MJExperimentSessions_AgentRunID_Name nvarchar(255)
    DECLARE @MJExperimentSessions_AgentRunID_Goal nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Budget nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Status nvarchar(20)
    DECLARE @MJExperimentSessions_AgentRunID_PlanSpec nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Leaderboard nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_AgentRunID uniqueidentifier
    DECLARE cascade_update_MJExperimentSessions_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [ExperimentID], [Name], [Goal], [Budget], [Status], [PlanSpec], [Leaderboard], [AgentRunID]
        FROM [${flyway:defaultSchema}].[ExperimentSession]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJExperimentSessions_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJExperimentSessions_AgentRunID_cursor INTO @MJExperimentSessions_AgentRunIDID, @MJExperimentSessions_AgentRunID_ExperimentID, @MJExperimentSessions_AgentRunID_Name, @MJExperimentSessions_AgentRunID_Goal, @MJExperimentSessions_AgentRunID_Budget, @MJExperimentSessions_AgentRunID_Status, @MJExperimentSessions_AgentRunID_PlanSpec, @MJExperimentSessions_AgentRunID_Leaderboard, @MJExperimentSessions_AgentRunID_AgentRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJExperimentSessions_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateExperimentSession] @ID = @MJExperimentSessions_AgentRunIDID, @ExperimentID = @MJExperimentSessions_AgentRunID_ExperimentID, @Name = @MJExperimentSessions_AgentRunID_Name, @Goal = @MJExperimentSessions_AgentRunID_Goal, @Budget = @MJExperimentSessions_AgentRunID_Budget, @Status = @MJExperimentSessions_AgentRunID_Status, @PlanSpec = @MJExperimentSessions_AgentRunID_PlanSpec, @Leaderboard = @MJExperimentSessions_AgentRunID_Leaderboard, @AgentRunID_Clear = 1, @AgentRunID = @MJExperimentSessions_AgentRunID_AgentRunID

        FETCH NEXT FROM cascade_update_MJExperimentSessions_AgentRunID_cursor INTO @MJExperimentSessions_AgentRunIDID, @MJExperimentSessions_AgentRunID_ExperimentID, @MJExperimentSessions_AgentRunID_Name, @MJExperimentSessions_AgentRunID_Goal, @MJExperimentSessions_AgentRunID_Budget, @MJExperimentSessions_AgentRunID_Status, @MJExperimentSessions_AgentRunID_PlanSpec, @MJExperimentSessions_AgentRunID_Leaderboard, @MJExperimentSessions_AgentRunID_AgentRunID
    END

    CLOSE cascade_update_MJExperimentSessions_AgentRunID_cursor
    DEALLOCATE cascade_update_MJExperimentSessions_AgentRunID_cursor
    
    -- Cascade update on InboxMessage using cursor to call spUpdateInboxMessage
    DECLARE @MJInboxMessages_InitiatedByAgentRunIDID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ThreadID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AccountID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_OwnerUserID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ProviderMessageID nvarchar(450)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_Direction nvarchar(20)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_MessageKind nvarchar(20)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AuthoredBy nvarchar(30)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SourceChannelKind nvarchar(30)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SenderName nvarchar(255)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SenderAddress nvarchar(320)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_RecipientsJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_Subject nvarchar(500)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_BodyPlainText nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_BodyHTML nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_CanonicalDigest nvarchar(128)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AttachmentsJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SentAt datetimeoffset
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ReceivedAt datetimeoffset
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_IsRead bit
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_IsDraft bit
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_OutboxState nvarchar(20)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_OutboxSendsAt datetimeoffset
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AudienceHash nvarchar(128)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ExternalAcknowledged bit
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_InitiatedByAgentRunID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_ApprovalRequestID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_GovernanceDecisionJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_MetadataJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_OutboxClaimedAt datetimeoffset
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_OutboxError nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SendAuthorizedByUserID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_TrustState nvarchar(30)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SanitizerStatus nvarchar(30)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_SanitizerSummaryJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AgentHandledAt datetimeoffset
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_AgentHandledByRunID uniqueidentifier
    DECLARE @MJInboxMessages_InitiatedByAgentRunID_RuleEvaluationJSON nvarchar(MAX)
    DECLARE cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ThreadID], [AccountID], [OwnerUserID], [ProviderMessageID], [Direction], [MessageKind], [AuthoredBy], [SourceChannelKind], [SenderName], [SenderAddress], [RecipientsJSON], [Subject], [BodyPlainText], [BodyHTML], [CanonicalDigest], [AttachmentsJSON], [SentAt], [ReceivedAt], [IsRead], [IsDraft], [OutboxState], [OutboxSendsAt], [AudienceHash], [ExternalAcknowledged], [InitiatedByAgentRunID], [ActionExecutionLogID], [ApprovalRequestID], [GovernanceDecisionJSON], [MetadataJSON], [OutboxClaimedAt], [OutboxError], [SendAuthorizedByUserID], [TrustState], [SanitizerStatus], [SanitizerSummaryJSON], [AgentHandledAt], [AgentHandledByRunID], [RuleEvaluationJSON]
        FROM [${flyway:defaultSchema}].[InboxMessage]
        WHERE [InitiatedByAgentRunID] = @ID

    OPEN cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor INTO @MJInboxMessages_InitiatedByAgentRunIDID, @MJInboxMessages_InitiatedByAgentRunID_ThreadID, @MJInboxMessages_InitiatedByAgentRunID_AccountID, @MJInboxMessages_InitiatedByAgentRunID_OwnerUserID, @MJInboxMessages_InitiatedByAgentRunID_ProviderMessageID, @MJInboxMessages_InitiatedByAgentRunID_Direction, @MJInboxMessages_InitiatedByAgentRunID_MessageKind, @MJInboxMessages_InitiatedByAgentRunID_AuthoredBy, @MJInboxMessages_InitiatedByAgentRunID_SourceChannelKind, @MJInboxMessages_InitiatedByAgentRunID_SenderName, @MJInboxMessages_InitiatedByAgentRunID_SenderAddress, @MJInboxMessages_InitiatedByAgentRunID_RecipientsJSON, @MJInboxMessages_InitiatedByAgentRunID_Subject, @MJInboxMessages_InitiatedByAgentRunID_BodyPlainText, @MJInboxMessages_InitiatedByAgentRunID_BodyHTML, @MJInboxMessages_InitiatedByAgentRunID_CanonicalDigest, @MJInboxMessages_InitiatedByAgentRunID_AttachmentsJSON, @MJInboxMessages_InitiatedByAgentRunID_SentAt, @MJInboxMessages_InitiatedByAgentRunID_ReceivedAt, @MJInboxMessages_InitiatedByAgentRunID_IsRead, @MJInboxMessages_InitiatedByAgentRunID_IsDraft, @MJInboxMessages_InitiatedByAgentRunID_OutboxState, @MJInboxMessages_InitiatedByAgentRunID_OutboxSendsAt, @MJInboxMessages_InitiatedByAgentRunID_AudienceHash, @MJInboxMessages_InitiatedByAgentRunID_ExternalAcknowledged, @MJInboxMessages_InitiatedByAgentRunID_InitiatedByAgentRunID, @MJInboxMessages_InitiatedByAgentRunID_ActionExecutionLogID, @MJInboxMessages_InitiatedByAgentRunID_ApprovalRequestID, @MJInboxMessages_InitiatedByAgentRunID_GovernanceDecisionJSON, @MJInboxMessages_InitiatedByAgentRunID_MetadataJSON, @MJInboxMessages_InitiatedByAgentRunID_OutboxClaimedAt, @MJInboxMessages_InitiatedByAgentRunID_OutboxError, @MJInboxMessages_InitiatedByAgentRunID_SendAuthorizedByUserID, @MJInboxMessages_InitiatedByAgentRunID_TrustState, @MJInboxMessages_InitiatedByAgentRunID_SanitizerStatus, @MJInboxMessages_InitiatedByAgentRunID_SanitizerSummaryJSON, @MJInboxMessages_InitiatedByAgentRunID_AgentHandledAt, @MJInboxMessages_InitiatedByAgentRunID_AgentHandledByRunID, @MJInboxMessages_InitiatedByAgentRunID_RuleEvaluationJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInboxMessages_InitiatedByAgentRunID_InitiatedByAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInboxMessage] @ID = @MJInboxMessages_InitiatedByAgentRunIDID, @ThreadID = @MJInboxMessages_InitiatedByAgentRunID_ThreadID, @AccountID = @MJInboxMessages_InitiatedByAgentRunID_AccountID, @OwnerUserID = @MJInboxMessages_InitiatedByAgentRunID_OwnerUserID, @ProviderMessageID = @MJInboxMessages_InitiatedByAgentRunID_ProviderMessageID, @Direction = @MJInboxMessages_InitiatedByAgentRunID_Direction, @MessageKind = @MJInboxMessages_InitiatedByAgentRunID_MessageKind, @AuthoredBy = @MJInboxMessages_InitiatedByAgentRunID_AuthoredBy, @SourceChannelKind = @MJInboxMessages_InitiatedByAgentRunID_SourceChannelKind, @SenderName = @MJInboxMessages_InitiatedByAgentRunID_SenderName, @SenderAddress = @MJInboxMessages_InitiatedByAgentRunID_SenderAddress, @RecipientsJSON = @MJInboxMessages_InitiatedByAgentRunID_RecipientsJSON, @Subject = @MJInboxMessages_InitiatedByAgentRunID_Subject, @BodyPlainText = @MJInboxMessages_InitiatedByAgentRunID_BodyPlainText, @BodyHTML = @MJInboxMessages_InitiatedByAgentRunID_BodyHTML, @CanonicalDigest = @MJInboxMessages_InitiatedByAgentRunID_CanonicalDigest, @AttachmentsJSON = @MJInboxMessages_InitiatedByAgentRunID_AttachmentsJSON, @SentAt = @MJInboxMessages_InitiatedByAgentRunID_SentAt, @ReceivedAt = @MJInboxMessages_InitiatedByAgentRunID_ReceivedAt, @IsRead = @MJInboxMessages_InitiatedByAgentRunID_IsRead, @IsDraft = @MJInboxMessages_InitiatedByAgentRunID_IsDraft, @OutboxState = @MJInboxMessages_InitiatedByAgentRunID_OutboxState, @OutboxSendsAt = @MJInboxMessages_InitiatedByAgentRunID_OutboxSendsAt, @AudienceHash = @MJInboxMessages_InitiatedByAgentRunID_AudienceHash, @ExternalAcknowledged = @MJInboxMessages_InitiatedByAgentRunID_ExternalAcknowledged, @InitiatedByAgentRunID_Clear = 1, @InitiatedByAgentRunID = @MJInboxMessages_InitiatedByAgentRunID_InitiatedByAgentRunID, @ActionExecutionLogID = @MJInboxMessages_InitiatedByAgentRunID_ActionExecutionLogID, @ApprovalRequestID = @MJInboxMessages_InitiatedByAgentRunID_ApprovalRequestID, @GovernanceDecisionJSON = @MJInboxMessages_InitiatedByAgentRunID_GovernanceDecisionJSON, @MetadataJSON = @MJInboxMessages_InitiatedByAgentRunID_MetadataJSON, @OutboxClaimedAt = @MJInboxMessages_InitiatedByAgentRunID_OutboxClaimedAt, @OutboxError = @MJInboxMessages_InitiatedByAgentRunID_OutboxError, @SendAuthorizedByUserID = @MJInboxMessages_InitiatedByAgentRunID_SendAuthorizedByUserID, @TrustState = @MJInboxMessages_InitiatedByAgentRunID_TrustState, @SanitizerStatus = @MJInboxMessages_InitiatedByAgentRunID_SanitizerStatus, @SanitizerSummaryJSON = @MJInboxMessages_InitiatedByAgentRunID_SanitizerSummaryJSON, @AgentHandledAt = @MJInboxMessages_InitiatedByAgentRunID_AgentHandledAt, @AgentHandledByRunID = @MJInboxMessages_InitiatedByAgentRunID_AgentHandledByRunID, @RuleEvaluationJSON = @MJInboxMessages_InitiatedByAgentRunID_RuleEvaluationJSON

        FETCH NEXT FROM cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor INTO @MJInboxMessages_InitiatedByAgentRunIDID, @MJInboxMessages_InitiatedByAgentRunID_ThreadID, @MJInboxMessages_InitiatedByAgentRunID_AccountID, @MJInboxMessages_InitiatedByAgentRunID_OwnerUserID, @MJInboxMessages_InitiatedByAgentRunID_ProviderMessageID, @MJInboxMessages_InitiatedByAgentRunID_Direction, @MJInboxMessages_InitiatedByAgentRunID_MessageKind, @MJInboxMessages_InitiatedByAgentRunID_AuthoredBy, @MJInboxMessages_InitiatedByAgentRunID_SourceChannelKind, @MJInboxMessages_InitiatedByAgentRunID_SenderName, @MJInboxMessages_InitiatedByAgentRunID_SenderAddress, @MJInboxMessages_InitiatedByAgentRunID_RecipientsJSON, @MJInboxMessages_InitiatedByAgentRunID_Subject, @MJInboxMessages_InitiatedByAgentRunID_BodyPlainText, @MJInboxMessages_InitiatedByAgentRunID_BodyHTML, @MJInboxMessages_InitiatedByAgentRunID_CanonicalDigest, @MJInboxMessages_InitiatedByAgentRunID_AttachmentsJSON, @MJInboxMessages_InitiatedByAgentRunID_SentAt, @MJInboxMessages_InitiatedByAgentRunID_ReceivedAt, @MJInboxMessages_InitiatedByAgentRunID_IsRead, @MJInboxMessages_InitiatedByAgentRunID_IsDraft, @MJInboxMessages_InitiatedByAgentRunID_OutboxState, @MJInboxMessages_InitiatedByAgentRunID_OutboxSendsAt, @MJInboxMessages_InitiatedByAgentRunID_AudienceHash, @MJInboxMessages_InitiatedByAgentRunID_ExternalAcknowledged, @MJInboxMessages_InitiatedByAgentRunID_InitiatedByAgentRunID, @MJInboxMessages_InitiatedByAgentRunID_ActionExecutionLogID, @MJInboxMessages_InitiatedByAgentRunID_ApprovalRequestID, @MJInboxMessages_InitiatedByAgentRunID_GovernanceDecisionJSON, @MJInboxMessages_InitiatedByAgentRunID_MetadataJSON, @MJInboxMessages_InitiatedByAgentRunID_OutboxClaimedAt, @MJInboxMessages_InitiatedByAgentRunID_OutboxError, @MJInboxMessages_InitiatedByAgentRunID_SendAuthorizedByUserID, @MJInboxMessages_InitiatedByAgentRunID_TrustState, @MJInboxMessages_InitiatedByAgentRunID_SanitizerStatus, @MJInboxMessages_InitiatedByAgentRunID_SanitizerSummaryJSON, @MJInboxMessages_InitiatedByAgentRunID_AgentHandledAt, @MJInboxMessages_InitiatedByAgentRunID_AgentHandledByRunID, @MJInboxMessages_InitiatedByAgentRunID_RuleEvaluationJSON
    END

    CLOSE cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor
    DEALLOCATE cascade_update_MJInboxMessages_InitiatedByAgentRunID_cursor
    
    -- Cascade update on InboxMessage using cursor to call spUpdateInboxMessage
    DECLARE @MJInboxMessages_AgentHandledByRunIDID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_ThreadID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_AccountID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_OwnerUserID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_ProviderMessageID nvarchar(450)
    DECLARE @MJInboxMessages_AgentHandledByRunID_Direction nvarchar(20)
    DECLARE @MJInboxMessages_AgentHandledByRunID_MessageKind nvarchar(20)
    DECLARE @MJInboxMessages_AgentHandledByRunID_AuthoredBy nvarchar(30)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SourceChannelKind nvarchar(30)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SenderName nvarchar(255)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SenderAddress nvarchar(320)
    DECLARE @MJInboxMessages_AgentHandledByRunID_RecipientsJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_Subject nvarchar(500)
    DECLARE @MJInboxMessages_AgentHandledByRunID_BodyPlainText nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_BodyHTML nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_CanonicalDigest nvarchar(128)
    DECLARE @MJInboxMessages_AgentHandledByRunID_AttachmentsJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SentAt datetimeoffset
    DECLARE @MJInboxMessages_AgentHandledByRunID_ReceivedAt datetimeoffset
    DECLARE @MJInboxMessages_AgentHandledByRunID_IsRead bit
    DECLARE @MJInboxMessages_AgentHandledByRunID_IsDraft bit
    DECLARE @MJInboxMessages_AgentHandledByRunID_OutboxState nvarchar(20)
    DECLARE @MJInboxMessages_AgentHandledByRunID_OutboxSendsAt datetimeoffset
    DECLARE @MJInboxMessages_AgentHandledByRunID_AudienceHash nvarchar(128)
    DECLARE @MJInboxMessages_AgentHandledByRunID_ExternalAcknowledged bit
    DECLARE @MJInboxMessages_AgentHandledByRunID_InitiatedByAgentRunID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_ApprovalRequestID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_GovernanceDecisionJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_MetadataJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_OutboxClaimedAt datetimeoffset
    DECLARE @MJInboxMessages_AgentHandledByRunID_OutboxError nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SendAuthorizedByUserID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_TrustState nvarchar(30)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SanitizerStatus nvarchar(30)
    DECLARE @MJInboxMessages_AgentHandledByRunID_SanitizerSummaryJSON nvarchar(MAX)
    DECLARE @MJInboxMessages_AgentHandledByRunID_AgentHandledAt datetimeoffset
    DECLARE @MJInboxMessages_AgentHandledByRunID_AgentHandledByRunID uniqueidentifier
    DECLARE @MJInboxMessages_AgentHandledByRunID_RuleEvaluationJSON nvarchar(MAX)
    DECLARE cascade_update_MJInboxMessages_AgentHandledByRunID_cursor CURSOR FOR
        SELECT [ID], [ThreadID], [AccountID], [OwnerUserID], [ProviderMessageID], [Direction], [MessageKind], [AuthoredBy], [SourceChannelKind], [SenderName], [SenderAddress], [RecipientsJSON], [Subject], [BodyPlainText], [BodyHTML], [CanonicalDigest], [AttachmentsJSON], [SentAt], [ReceivedAt], [IsRead], [IsDraft], [OutboxState], [OutboxSendsAt], [AudienceHash], [ExternalAcknowledged], [InitiatedByAgentRunID], [ActionExecutionLogID], [ApprovalRequestID], [GovernanceDecisionJSON], [MetadataJSON], [OutboxClaimedAt], [OutboxError], [SendAuthorizedByUserID], [TrustState], [SanitizerStatus], [SanitizerSummaryJSON], [AgentHandledAt], [AgentHandledByRunID], [RuleEvaluationJSON]
        FROM [${flyway:defaultSchema}].[InboxMessage]
        WHERE [AgentHandledByRunID] = @ID

    OPEN cascade_update_MJInboxMessages_AgentHandledByRunID_cursor
    FETCH NEXT FROM cascade_update_MJInboxMessages_AgentHandledByRunID_cursor INTO @MJInboxMessages_AgentHandledByRunIDID, @MJInboxMessages_AgentHandledByRunID_ThreadID, @MJInboxMessages_AgentHandledByRunID_AccountID, @MJInboxMessages_AgentHandledByRunID_OwnerUserID, @MJInboxMessages_AgentHandledByRunID_ProviderMessageID, @MJInboxMessages_AgentHandledByRunID_Direction, @MJInboxMessages_AgentHandledByRunID_MessageKind, @MJInboxMessages_AgentHandledByRunID_AuthoredBy, @MJInboxMessages_AgentHandledByRunID_SourceChannelKind, @MJInboxMessages_AgentHandledByRunID_SenderName, @MJInboxMessages_AgentHandledByRunID_SenderAddress, @MJInboxMessages_AgentHandledByRunID_RecipientsJSON, @MJInboxMessages_AgentHandledByRunID_Subject, @MJInboxMessages_AgentHandledByRunID_BodyPlainText, @MJInboxMessages_AgentHandledByRunID_BodyHTML, @MJInboxMessages_AgentHandledByRunID_CanonicalDigest, @MJInboxMessages_AgentHandledByRunID_AttachmentsJSON, @MJInboxMessages_AgentHandledByRunID_SentAt, @MJInboxMessages_AgentHandledByRunID_ReceivedAt, @MJInboxMessages_AgentHandledByRunID_IsRead, @MJInboxMessages_AgentHandledByRunID_IsDraft, @MJInboxMessages_AgentHandledByRunID_OutboxState, @MJInboxMessages_AgentHandledByRunID_OutboxSendsAt, @MJInboxMessages_AgentHandledByRunID_AudienceHash, @MJInboxMessages_AgentHandledByRunID_ExternalAcknowledged, @MJInboxMessages_AgentHandledByRunID_InitiatedByAgentRunID, @MJInboxMessages_AgentHandledByRunID_ActionExecutionLogID, @MJInboxMessages_AgentHandledByRunID_ApprovalRequestID, @MJInboxMessages_AgentHandledByRunID_GovernanceDecisionJSON, @MJInboxMessages_AgentHandledByRunID_MetadataJSON, @MJInboxMessages_AgentHandledByRunID_OutboxClaimedAt, @MJInboxMessages_AgentHandledByRunID_OutboxError, @MJInboxMessages_AgentHandledByRunID_SendAuthorizedByUserID, @MJInboxMessages_AgentHandledByRunID_TrustState, @MJInboxMessages_AgentHandledByRunID_SanitizerStatus, @MJInboxMessages_AgentHandledByRunID_SanitizerSummaryJSON, @MJInboxMessages_AgentHandledByRunID_AgentHandledAt, @MJInboxMessages_AgentHandledByRunID_AgentHandledByRunID, @MJInboxMessages_AgentHandledByRunID_RuleEvaluationJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInboxMessages_AgentHandledByRunID_AgentHandledByRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInboxMessage] @ID = @MJInboxMessages_AgentHandledByRunIDID, @ThreadID = @MJInboxMessages_AgentHandledByRunID_ThreadID, @AccountID = @MJInboxMessages_AgentHandledByRunID_AccountID, @OwnerUserID = @MJInboxMessages_AgentHandledByRunID_OwnerUserID, @ProviderMessageID = @MJInboxMessages_AgentHandledByRunID_ProviderMessageID, @Direction = @MJInboxMessages_AgentHandledByRunID_Direction, @MessageKind = @MJInboxMessages_AgentHandledByRunID_MessageKind, @AuthoredBy = @MJInboxMessages_AgentHandledByRunID_AuthoredBy, @SourceChannelKind = @MJInboxMessages_AgentHandledByRunID_SourceChannelKind, @SenderName = @MJInboxMessages_AgentHandledByRunID_SenderName, @SenderAddress = @MJInboxMessages_AgentHandledByRunID_SenderAddress, @RecipientsJSON = @MJInboxMessages_AgentHandledByRunID_RecipientsJSON, @Subject = @MJInboxMessages_AgentHandledByRunID_Subject, @BodyPlainText = @MJInboxMessages_AgentHandledByRunID_BodyPlainText, @BodyHTML = @MJInboxMessages_AgentHandledByRunID_BodyHTML, @CanonicalDigest = @MJInboxMessages_AgentHandledByRunID_CanonicalDigest, @AttachmentsJSON = @MJInboxMessages_AgentHandledByRunID_AttachmentsJSON, @SentAt = @MJInboxMessages_AgentHandledByRunID_SentAt, @ReceivedAt = @MJInboxMessages_AgentHandledByRunID_ReceivedAt, @IsRead = @MJInboxMessages_AgentHandledByRunID_IsRead, @IsDraft = @MJInboxMessages_AgentHandledByRunID_IsDraft, @OutboxState = @MJInboxMessages_AgentHandledByRunID_OutboxState, @OutboxSendsAt = @MJInboxMessages_AgentHandledByRunID_OutboxSendsAt, @AudienceHash = @MJInboxMessages_AgentHandledByRunID_AudienceHash, @ExternalAcknowledged = @MJInboxMessages_AgentHandledByRunID_ExternalAcknowledged, @InitiatedByAgentRunID = @MJInboxMessages_AgentHandledByRunID_InitiatedByAgentRunID, @ActionExecutionLogID = @MJInboxMessages_AgentHandledByRunID_ActionExecutionLogID, @ApprovalRequestID = @MJInboxMessages_AgentHandledByRunID_ApprovalRequestID, @GovernanceDecisionJSON = @MJInboxMessages_AgentHandledByRunID_GovernanceDecisionJSON, @MetadataJSON = @MJInboxMessages_AgentHandledByRunID_MetadataJSON, @OutboxClaimedAt = @MJInboxMessages_AgentHandledByRunID_OutboxClaimedAt, @OutboxError = @MJInboxMessages_AgentHandledByRunID_OutboxError, @SendAuthorizedByUserID = @MJInboxMessages_AgentHandledByRunID_SendAuthorizedByUserID, @TrustState = @MJInboxMessages_AgentHandledByRunID_TrustState, @SanitizerStatus = @MJInboxMessages_AgentHandledByRunID_SanitizerStatus, @SanitizerSummaryJSON = @MJInboxMessages_AgentHandledByRunID_SanitizerSummaryJSON, @AgentHandledAt = @MJInboxMessages_AgentHandledByRunID_AgentHandledAt, @AgentHandledByRunID_Clear = 1, @AgentHandledByRunID = @MJInboxMessages_AgentHandledByRunID_AgentHandledByRunID, @RuleEvaluationJSON = @MJInboxMessages_AgentHandledByRunID_RuleEvaluationJSON

        FETCH NEXT FROM cascade_update_MJInboxMessages_AgentHandledByRunID_cursor INTO @MJInboxMessages_AgentHandledByRunIDID, @MJInboxMessages_AgentHandledByRunID_ThreadID, @MJInboxMessages_AgentHandledByRunID_AccountID, @MJInboxMessages_AgentHandledByRunID_OwnerUserID, @MJInboxMessages_AgentHandledByRunID_ProviderMessageID, @MJInboxMessages_AgentHandledByRunID_Direction, @MJInboxMessages_AgentHandledByRunID_MessageKind, @MJInboxMessages_AgentHandledByRunID_AuthoredBy, @MJInboxMessages_AgentHandledByRunID_SourceChannelKind, @MJInboxMessages_AgentHandledByRunID_SenderName, @MJInboxMessages_AgentHandledByRunID_SenderAddress, @MJInboxMessages_AgentHandledByRunID_RecipientsJSON, @MJInboxMessages_AgentHandledByRunID_Subject, @MJInboxMessages_AgentHandledByRunID_BodyPlainText, @MJInboxMessages_AgentHandledByRunID_BodyHTML, @MJInboxMessages_AgentHandledByRunID_CanonicalDigest, @MJInboxMessages_AgentHandledByRunID_AttachmentsJSON, @MJInboxMessages_AgentHandledByRunID_SentAt, @MJInboxMessages_AgentHandledByRunID_ReceivedAt, @MJInboxMessages_AgentHandledByRunID_IsRead, @MJInboxMessages_AgentHandledByRunID_IsDraft, @MJInboxMessages_AgentHandledByRunID_OutboxState, @MJInboxMessages_AgentHandledByRunID_OutboxSendsAt, @MJInboxMessages_AgentHandledByRunID_AudienceHash, @MJInboxMessages_AgentHandledByRunID_ExternalAcknowledged, @MJInboxMessages_AgentHandledByRunID_InitiatedByAgentRunID, @MJInboxMessages_AgentHandledByRunID_ActionExecutionLogID, @MJInboxMessages_AgentHandledByRunID_ApprovalRequestID, @MJInboxMessages_AgentHandledByRunID_GovernanceDecisionJSON, @MJInboxMessages_AgentHandledByRunID_MetadataJSON, @MJInboxMessages_AgentHandledByRunID_OutboxClaimedAt, @MJInboxMessages_AgentHandledByRunID_OutboxError, @MJInboxMessages_AgentHandledByRunID_SendAuthorizedByUserID, @MJInboxMessages_AgentHandledByRunID_TrustState, @MJInboxMessages_AgentHandledByRunID_SanitizerStatus, @MJInboxMessages_AgentHandledByRunID_SanitizerSummaryJSON, @MJInboxMessages_AgentHandledByRunID_AgentHandledAt, @MJInboxMessages_AgentHandledByRunID_AgentHandledByRunID, @MJInboxMessages_AgentHandledByRunID_RuleEvaluationJSON
    END

    CLOSE cascade_update_MJInboxMessages_AgentHandledByRunID_cursor
    DEALLOCATE cascade_update_MJInboxMessages_AgentHandledByRunID_cursor
    
    -- Cascade delete from MLBuildApprovalClaim using cursor to call spDeleteMLBuildApprovalClaim
    DECLARE @MJMLBuildApprovalClaims_ClaimingAgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MLBuildApprovalClaim]
        WHERE [ClaimingAgentRunID] = @ID
    
    OPEN cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor INTO @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMLBuildApprovalClaim] @ID = @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor INTO @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
    END
    
    CLOSE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    DEALLOCATE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    
    -- Cascade update on ProcessRunDetail using cursor to call spUpdateProcessRunDetail
    DECLARE @MJProcessRunDetails_AIAgentRunIDID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_ProcessRunID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_EntityID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_RecordID nvarchar(450)
    DECLARE @MJProcessRunDetails_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJProcessRunDetails_AIAgentRunID_StartedAt datetimeoffset
    DECLARE @MJProcessRunDetails_AIAgentRunID_CompletedAt datetimeoffset
    DECLARE @MJProcessRunDetails_AIAgentRunID_DurationMs int
    DECLARE @MJProcessRunDetails_AIAgentRunID_AttemptCount int
    DECLARE @MJProcessRunDetails_AIAgentRunID_ResultPayload nvarchar(MAX)
    DECLARE @MJProcessRunDetails_AIAgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_Warnings nvarchar(MAX)
    DECLARE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ProcessRunID], [EntityID], [RecordID], [Status], [StartedAt], [CompletedAt], [DurationMs], [AttemptCount], [ResultPayload], [ErrorMessage], [ActionExecutionLogID], [AIAgentRunID], [Warnings]
        FROM [${flyway:defaultSchema}].[ProcessRunDetail]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJProcessRunDetails_AIAgentRunID_cursor INTO @MJProcessRunDetails_AIAgentRunIDID, @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @MJProcessRunDetails_AIAgentRunID_EntityID, @MJProcessRunDetails_AIAgentRunID_RecordID, @MJProcessRunDetails_AIAgentRunID_Status, @MJProcessRunDetails_AIAgentRunID_StartedAt, @MJProcessRunDetails_AIAgentRunID_CompletedAt, @MJProcessRunDetails_AIAgentRunID_DurationMs, @MJProcessRunDetails_AIAgentRunID_AttemptCount, @MJProcessRunDetails_AIAgentRunID_ResultPayload, @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @MJProcessRunDetails_AIAgentRunID_Warnings

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJProcessRunDetails_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateProcessRunDetail] @ID = @MJProcessRunDetails_AIAgentRunIDID, @ProcessRunID = @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @EntityID = @MJProcessRunDetails_AIAgentRunID_EntityID, @RecordID = @MJProcessRunDetails_AIAgentRunID_RecordID, @Status = @MJProcessRunDetails_AIAgentRunID_Status, @StartedAt = @MJProcessRunDetails_AIAgentRunID_StartedAt, @CompletedAt = @MJProcessRunDetails_AIAgentRunID_CompletedAt, @DurationMs = @MJProcessRunDetails_AIAgentRunID_DurationMs, @AttemptCount = @MJProcessRunDetails_AIAgentRunID_AttemptCount, @ResultPayload = @MJProcessRunDetails_AIAgentRunID_ResultPayload, @ErrorMessage = @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @ActionExecutionLogID = @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @Warnings = @MJProcessRunDetails_AIAgentRunID_Warnings

        FETCH NEXT FROM cascade_update_MJProcessRunDetails_AIAgentRunID_cursor INTO @MJProcessRunDetails_AIAgentRunIDID, @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @MJProcessRunDetails_AIAgentRunID_EntityID, @MJProcessRunDetails_AIAgentRunID_RecordID, @MJProcessRunDetails_AIAgentRunID_Status, @MJProcessRunDetails_AIAgentRunID_StartedAt, @MJProcessRunDetails_AIAgentRunID_CompletedAt, @MJProcessRunDetails_AIAgentRunID_DurationMs, @MJProcessRunDetails_AIAgentRunID_AttemptCount, @MJProcessRunDetails_AIAgentRunID_ResultPayload, @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @MJProcessRunDetails_AIAgentRunID_Warnings
    END

    CLOSE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    
    -- Cascade update on RecordDigest using cursor to call spUpdateRecordDigest
    DECLARE @MJRecordDigests_AgentRunIDID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_DocumentID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_RecordDigestTypeID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_EntityID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_RecordID nvarchar(450)
    DECLARE @MJRecordDigests_AgentRunID_Generation bigint
    DECLARE @MJRecordDigests_AgentRunID_VersionNumber int
    DECLARE @MJRecordDigests_AgentRunID_RequestedByUserID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_BuiltAsUserID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_ProcessRunID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_ArtifactVersionID uniqueidentifier
    DECLARE @MJRecordDigests_AgentRunID_SourceHash nvarchar(64)
    DECLARE @MJRecordDigests_AgentRunID_RecipeHash nvarchar(64)
    DECLARE @MJRecordDigests_AgentRunID_PolicyHash nvarchar(64)
    DECLARE @MJRecordDigests_AgentRunID_EpochVectorJSON nvarchar(MAX)
    DECLARE @MJRecordDigests_AgentRunID_InputManifestJSON nvarchar(MAX)
    DECLARE @MJRecordDigests_AgentRunID_PendingDisambiguationsJSON nvarchar(MAX)
    DECLARE @MJRecordDigests_AgentRunID_CheckpointJSON nvarchar(MAX)
    DECLARE @MJRecordDigests_AgentRunID_Status nvarchar(30)
    DECLARE @MJRecordDigests_AgentRunID_LimitReason nvarchar(30)
    DECLARE @MJRecordDigests_AgentRunID_EstimatedCostUSD decimal(18, 6)
    DECLARE @MJRecordDigests_AgentRunID_ActualCostUSD decimal(18, 6)
    DECLARE @MJRecordDigests_AgentRunID_RecordsExamined int
    DECLARE @MJRecordDigests_AgentRunID_SourceCount int
    DECLARE @MJRecordDigests_AgentRunID_StartedAt datetimeoffset
    DECLARE @MJRecordDigests_AgentRunID_CompletedAt datetimeoffset
    DECLARE @MJRecordDigests_AgentRunID_AsOfAt datetimeoffset
    DECLARE @MJRecordDigests_AgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE cascade_update_MJRecordDigests_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [DocumentID], [RecordDigestTypeID], [EntityID], [RecordID], [Generation], [VersionNumber], [RequestedByUserID], [BuiltAsUserID], [ProcessRunID], [AgentRunID], [ArtifactVersionID], [SourceHash], [RecipeHash], [PolicyHash], [EpochVectorJSON], [InputManifestJSON], [PendingDisambiguationsJSON], [CheckpointJSON], [Status], [LimitReason], [EstimatedCostUSD], [ActualCostUSD], [RecordsExamined], [SourceCount], [StartedAt], [CompletedAt], [AsOfAt], [ErrorMessage]
        FROM [${flyway:defaultSchema}].[RecordDigest]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJRecordDigests_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJRecordDigests_AgentRunID_cursor INTO @MJRecordDigests_AgentRunIDID, @MJRecordDigests_AgentRunID_DocumentID, @MJRecordDigests_AgentRunID_RecordDigestTypeID, @MJRecordDigests_AgentRunID_EntityID, @MJRecordDigests_AgentRunID_RecordID, @MJRecordDigests_AgentRunID_Generation, @MJRecordDigests_AgentRunID_VersionNumber, @MJRecordDigests_AgentRunID_RequestedByUserID, @MJRecordDigests_AgentRunID_BuiltAsUserID, @MJRecordDigests_AgentRunID_ProcessRunID, @MJRecordDigests_AgentRunID_AgentRunID, @MJRecordDigests_AgentRunID_ArtifactVersionID, @MJRecordDigests_AgentRunID_SourceHash, @MJRecordDigests_AgentRunID_RecipeHash, @MJRecordDigests_AgentRunID_PolicyHash, @MJRecordDigests_AgentRunID_EpochVectorJSON, @MJRecordDigests_AgentRunID_InputManifestJSON, @MJRecordDigests_AgentRunID_PendingDisambiguationsJSON, @MJRecordDigests_AgentRunID_CheckpointJSON, @MJRecordDigests_AgentRunID_Status, @MJRecordDigests_AgentRunID_LimitReason, @MJRecordDigests_AgentRunID_EstimatedCostUSD, @MJRecordDigests_AgentRunID_ActualCostUSD, @MJRecordDigests_AgentRunID_RecordsExamined, @MJRecordDigests_AgentRunID_SourceCount, @MJRecordDigests_AgentRunID_StartedAt, @MJRecordDigests_AgentRunID_CompletedAt, @MJRecordDigests_AgentRunID_AsOfAt, @MJRecordDigests_AgentRunID_ErrorMessage

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRecordDigests_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRecordDigest] @ID = @MJRecordDigests_AgentRunIDID, @DocumentID = @MJRecordDigests_AgentRunID_DocumentID, @RecordDigestTypeID = @MJRecordDigests_AgentRunID_RecordDigestTypeID, @EntityID = @MJRecordDigests_AgentRunID_EntityID, @RecordID = @MJRecordDigests_AgentRunID_RecordID, @Generation = @MJRecordDigests_AgentRunID_Generation, @VersionNumber = @MJRecordDigests_AgentRunID_VersionNumber, @RequestedByUserID = @MJRecordDigests_AgentRunID_RequestedByUserID, @BuiltAsUserID = @MJRecordDigests_AgentRunID_BuiltAsUserID, @ProcessRunID = @MJRecordDigests_AgentRunID_ProcessRunID, @AgentRunID_Clear = 1, @AgentRunID = @MJRecordDigests_AgentRunID_AgentRunID, @ArtifactVersionID = @MJRecordDigests_AgentRunID_ArtifactVersionID, @SourceHash = @MJRecordDigests_AgentRunID_SourceHash, @RecipeHash = @MJRecordDigests_AgentRunID_RecipeHash, @PolicyHash = @MJRecordDigests_AgentRunID_PolicyHash, @EpochVectorJSON = @MJRecordDigests_AgentRunID_EpochVectorJSON, @InputManifestJSON = @MJRecordDigests_AgentRunID_InputManifestJSON, @PendingDisambiguationsJSON = @MJRecordDigests_AgentRunID_PendingDisambiguationsJSON, @CheckpointJSON = @MJRecordDigests_AgentRunID_CheckpointJSON, @Status = @MJRecordDigests_AgentRunID_Status, @LimitReason = @MJRecordDigests_AgentRunID_LimitReason, @EstimatedCostUSD = @MJRecordDigests_AgentRunID_EstimatedCostUSD, @ActualCostUSD = @MJRecordDigests_AgentRunID_ActualCostUSD, @RecordsExamined = @MJRecordDigests_AgentRunID_RecordsExamined, @SourceCount = @MJRecordDigests_AgentRunID_SourceCount, @StartedAt = @MJRecordDigests_AgentRunID_StartedAt, @CompletedAt = @MJRecordDigests_AgentRunID_CompletedAt, @AsOfAt = @MJRecordDigests_AgentRunID_AsOfAt, @ErrorMessage = @MJRecordDigests_AgentRunID_ErrorMessage

        FETCH NEXT FROM cascade_update_MJRecordDigests_AgentRunID_cursor INTO @MJRecordDigests_AgentRunIDID, @MJRecordDigests_AgentRunID_DocumentID, @MJRecordDigests_AgentRunID_RecordDigestTypeID, @MJRecordDigests_AgentRunID_EntityID, @MJRecordDigests_AgentRunID_RecordID, @MJRecordDigests_AgentRunID_Generation, @MJRecordDigests_AgentRunID_VersionNumber, @MJRecordDigests_AgentRunID_RequestedByUserID, @MJRecordDigests_AgentRunID_BuiltAsUserID, @MJRecordDigests_AgentRunID_ProcessRunID, @MJRecordDigests_AgentRunID_AgentRunID, @MJRecordDigests_AgentRunID_ArtifactVersionID, @MJRecordDigests_AgentRunID_SourceHash, @MJRecordDigests_AgentRunID_RecipeHash, @MJRecordDigests_AgentRunID_PolicyHash, @MJRecordDigests_AgentRunID_EpochVectorJSON, @MJRecordDigests_AgentRunID_InputManifestJSON, @MJRecordDigests_AgentRunID_PendingDisambiguationsJSON, @MJRecordDigests_AgentRunID_CheckpointJSON, @MJRecordDigests_AgentRunID_Status, @MJRecordDigests_AgentRunID_LimitReason, @MJRecordDigests_AgentRunID_EstimatedCostUSD, @MJRecordDigests_AgentRunID_ActualCostUSD, @MJRecordDigests_AgentRunID_RecordsExamined, @MJRecordDigests_AgentRunID_SourceCount, @MJRecordDigests_AgentRunID_StartedAt, @MJRecordDigests_AgentRunID_CompletedAt, @MJRecordDigests_AgentRunID_AsOfAt, @MJRecordDigests_AgentRunID_ErrorMessage
    END

    CLOSE cascade_update_MJRecordDigests_AgentRunID_cursor
    DEALLOCATE cascade_update_MJRecordDigests_AgentRunID_cursor
    
    -- Cascade update on RubricEvaluation using cursor to call spUpdateRubricEvaluation
    DECLARE @MJRubricEvaluations_AIAgentRunIDID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_RubricVersionID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubjectEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubjectRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ContextEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_ContextRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorType nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorName nvarchar(255)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubmittedAt datetimeoffset
    DECLARE @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_NormalizedScore decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Passed bit
    DECLARE @MJRubricEvaluations_AIAgentRunID_Outcome nvarchar(30)
    DECLARE @MJRubricEvaluations_AIAgentRunID_BandID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_GateFailed bit
    DECLARE @MJRubricEvaluations_AIAgentRunID_Completeness decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_Confidence decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Narrative nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Metadata nvarchar(MAX)
    DECLARE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [ContextEntityID], [ContextRecordID], [EvaluatorType], [EvaluatorUserID], [AIPromptRunID], [AIAgentRunID], [EvaluatorName], [Status], [SupersedesEvaluationID], [SubmittedAt], [PassThresholdApplied], [NormalizedScore], [Passed], [Outcome], [BandID], [GateFailed], [Completeness], [ScoredCriteriaCount], [ApplicableCriteriaCount], [TotalCriteriaCount], [Confidence], [Narrative], [ErrorMessage], [ScoringEngineVersion], [Metadata]
        FROM [${flyway:defaultSchema}].[RubricEvaluation]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIAgentRunID_cursor INTO @MJRubricEvaluations_AIAgentRunIDID, @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @MJRubricEvaluations_AIAgentRunID_Status, @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @MJRubricEvaluations_AIAgentRunID_Passed, @MJRubricEvaluations_AIAgentRunID_Outcome, @MJRubricEvaluations_AIAgentRunID_BandID, @MJRubricEvaluations_AIAgentRunID_GateFailed, @MJRubricEvaluations_AIAgentRunID_Completeness, @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @MJRubricEvaluations_AIAgentRunID_Confidence, @MJRubricEvaluations_AIAgentRunID_Narrative, @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @MJRubricEvaluations_AIAgentRunID_Metadata

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRubricEvaluations_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRubricEvaluation] @ID = @MJRubricEvaluations_AIAgentRunIDID, @RubricVersionID = @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @SubjectEntityID = @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @SubjectRecordID = @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @ContextEntityID = @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @ContextRecordID = @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @EvaluatorType = @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @EvaluatorUserID = @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @AIPromptRunID = @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @EvaluatorName = @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @Status = @MJRubricEvaluations_AIAgentRunID_Status, @SupersedesEvaluationID = @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @SubmittedAt = @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @PassThresholdApplied = @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @NormalizedScore = @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @Passed = @MJRubricEvaluations_AIAgentRunID_Passed, @Outcome = @MJRubricEvaluations_AIAgentRunID_Outcome, @BandID = @MJRubricEvaluations_AIAgentRunID_BandID, @GateFailed = @MJRubricEvaluations_AIAgentRunID_GateFailed, @Completeness = @MJRubricEvaluations_AIAgentRunID_Completeness, @ScoredCriteriaCount = @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @ApplicableCriteriaCount = @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @TotalCriteriaCount = @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @Confidence = @MJRubricEvaluations_AIAgentRunID_Confidence, @Narrative = @MJRubricEvaluations_AIAgentRunID_Narrative, @ErrorMessage = @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @ScoringEngineVersion = @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @Metadata = @MJRubricEvaluations_AIAgentRunID_Metadata

        FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIAgentRunID_cursor INTO @MJRubricEvaluations_AIAgentRunIDID, @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @MJRubricEvaluations_AIAgentRunID_Status, @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @MJRubricEvaluations_AIAgentRunID_Passed, @MJRubricEvaluations_AIAgentRunID_Outcome, @MJRubricEvaluations_AIAgentRunID_BandID, @MJRubricEvaluations_AIAgentRunID_GateFailed, @MJRubricEvaluations_AIAgentRunID_Completeness, @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @MJRubricEvaluations_AIAgentRunID_Confidence, @MJRubricEvaluations_AIAgentRunID_Narrative, @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @MJRubricEvaluations_AIAgentRunID_Metadata
    END

    CLOSE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    
    -- WARNING: MJ: Split Test Run Observations.AgentRunID is part of composite unique constraint but entity doesn't allow delete API - cascade operation may fail due to unique constraint violation
    
    -- Cascade update on Task using cursor to call spUpdateTask
    DECLARE @MJTasks_AgentRunIDID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ParentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Name nvarchar(255)
    DECLARE @MJTasks_AgentRunID_Description nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_TypeID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_EnvironmentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ProjectID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_UserID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_AgentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Status nvarchar(50)
    DECLARE @MJTasks_AgentRunID_PercentComplete int
    DECLARE @MJTasks_AgentRunID_DueAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_StartedAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_CompletedAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_InputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_OutputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ClaimedBy nvarchar(100)
    DECLARE @MJTasks_AgentRunID_ClaimExpiresAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_ActionID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_StepType nvarchar(20)
    DECLARE @MJTasks_AgentRunID_PromptID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Configuration nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_SecurityEnvelope nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_CompensatesTaskID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_CorrelationKey nvarchar(400)
    DECLARE @MJTasks_AgentRunID_AttemptCount int
    DECLARE @MJTasks_AgentRunID_NextAttemptAt datetimeoffset
    DECLARE cascade_update_MJTasks_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [ParentID], [Name], [Description], [TypeID], [EnvironmentID], [ProjectID], [ConversationDetailID], [UserID], [AgentID], [Status], [PercentComplete], [DueAt], [StartedAt], [CompletedAt], [InputPayload], [OutputPayload], [ErrorMessage], [AgentRunID], [ClaimedBy], [ClaimExpiresAt], [ActionID], [StepType], [PromptID], [Configuration], [SecurityEnvelope], [CompensatesTaskID], [CorrelationKey], [AttemptCount], [NextAttemptAt]
        FROM [${flyway:defaultSchema}].[Task]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJTasks_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJTasks_AgentRunID_cursor INTO @MJTasks_AgentRunIDID, @MJTasks_AgentRunID_ParentID, @MJTasks_AgentRunID_Name, @MJTasks_AgentRunID_Description, @MJTasks_AgentRunID_TypeID, @MJTasks_AgentRunID_EnvironmentID, @MJTasks_AgentRunID_ProjectID, @MJTasks_AgentRunID_ConversationDetailID, @MJTasks_AgentRunID_UserID, @MJTasks_AgentRunID_AgentID, @MJTasks_AgentRunID_Status, @MJTasks_AgentRunID_PercentComplete, @MJTasks_AgentRunID_DueAt, @MJTasks_AgentRunID_StartedAt, @MJTasks_AgentRunID_CompletedAt, @MJTasks_AgentRunID_InputPayload, @MJTasks_AgentRunID_OutputPayload, @MJTasks_AgentRunID_ErrorMessage, @MJTasks_AgentRunID_AgentRunID, @MJTasks_AgentRunID_ClaimedBy, @MJTasks_AgentRunID_ClaimExpiresAt, @MJTasks_AgentRunID_ActionID, @MJTasks_AgentRunID_StepType, @MJTasks_AgentRunID_PromptID, @MJTasks_AgentRunID_Configuration, @MJTasks_AgentRunID_SecurityEnvelope, @MJTasks_AgentRunID_CompensatesTaskID, @MJTasks_AgentRunID_CorrelationKey, @MJTasks_AgentRunID_AttemptCount, @MJTasks_AgentRunID_NextAttemptAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTasks_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTask] @ID = @MJTasks_AgentRunIDID, @ParentID = @MJTasks_AgentRunID_ParentID, @Name = @MJTasks_AgentRunID_Name, @Description = @MJTasks_AgentRunID_Description, @TypeID = @MJTasks_AgentRunID_TypeID, @EnvironmentID = @MJTasks_AgentRunID_EnvironmentID, @ProjectID = @MJTasks_AgentRunID_ProjectID, @ConversationDetailID = @MJTasks_AgentRunID_ConversationDetailID, @UserID = @MJTasks_AgentRunID_UserID, @AgentID = @MJTasks_AgentRunID_AgentID, @Status = @MJTasks_AgentRunID_Status, @PercentComplete = @MJTasks_AgentRunID_PercentComplete, @DueAt = @MJTasks_AgentRunID_DueAt, @StartedAt = @MJTasks_AgentRunID_StartedAt, @CompletedAt = @MJTasks_AgentRunID_CompletedAt, @InputPayload = @MJTasks_AgentRunID_InputPayload, @OutputPayload = @MJTasks_AgentRunID_OutputPayload, @ErrorMessage = @MJTasks_AgentRunID_ErrorMessage, @AgentRunID_Clear = 1, @AgentRunID = @MJTasks_AgentRunID_AgentRunID, @ClaimedBy = @MJTasks_AgentRunID_ClaimedBy, @ClaimExpiresAt = @MJTasks_AgentRunID_ClaimExpiresAt, @ActionID = @MJTasks_AgentRunID_ActionID, @StepType = @MJTasks_AgentRunID_StepType, @PromptID = @MJTasks_AgentRunID_PromptID, @Configuration = @MJTasks_AgentRunID_Configuration, @SecurityEnvelope = @MJTasks_AgentRunID_SecurityEnvelope, @CompensatesTaskID = @MJTasks_AgentRunID_CompensatesTaskID, @CorrelationKey = @MJTasks_AgentRunID_CorrelationKey, @AttemptCount = @MJTasks_AgentRunID_AttemptCount, @NextAttemptAt = @MJTasks_AgentRunID_NextAttemptAt

        FETCH NEXT FROM cascade_update_MJTasks_AgentRunID_cursor INTO @MJTasks_AgentRunIDID, @MJTasks_AgentRunID_ParentID, @MJTasks_AgentRunID_Name, @MJTasks_AgentRunID_Description, @MJTasks_AgentRunID_TypeID, @MJTasks_AgentRunID_EnvironmentID, @MJTasks_AgentRunID_ProjectID, @MJTasks_AgentRunID_ConversationDetailID, @MJTasks_AgentRunID_UserID, @MJTasks_AgentRunID_AgentID, @MJTasks_AgentRunID_Status, @MJTasks_AgentRunID_PercentComplete, @MJTasks_AgentRunID_DueAt, @MJTasks_AgentRunID_StartedAt, @MJTasks_AgentRunID_CompletedAt, @MJTasks_AgentRunID_InputPayload, @MJTasks_AgentRunID_OutputPayload, @MJTasks_AgentRunID_ErrorMessage, @MJTasks_AgentRunID_AgentRunID, @MJTasks_AgentRunID_ClaimedBy, @MJTasks_AgentRunID_ClaimExpiresAt, @MJTasks_AgentRunID_ActionID, @MJTasks_AgentRunID_StepType, @MJTasks_AgentRunID_PromptID, @MJTasks_AgentRunID_Configuration, @MJTasks_AgentRunID_SecurityEnvelope, @MJTasks_AgentRunID_CompensatesTaskID, @MJTasks_AgentRunID_CorrelationKey, @MJTasks_AgentRunID_AttemptCount, @MJTasks_AgentRunID_NextAttemptAt
    END

    CLOSE cascade_update_MJTasks_AgentRunID_cursor
    DEALLOCATE cascade_update_MJTasks_AgentRunID_cursor
    
    -- Cascade update on TourRun using cursor to call spUpdateTourRun
    DECLARE @MJTourRuns_LaunchedByAgentRunIDID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_UserID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_VisitorKey nvarchar(100)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_SurfaceID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_TourID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_TourVersionID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_Status nvarchar(20)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_GuideMode nvarchar(20)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_DirectorType nvarchar(100)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_CurrentStepKey nvarchar(100)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_PathTaken nvarchar(MAX)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_LaunchSource nvarchar(30)
    DECLARE @MJTourRuns_LaunchedByAgentRunID_LaunchedByAgentRunID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_StartedAt datetimeoffset
    DECLARE @MJTourRuns_LaunchedByAgentRunID_CompletedAt datetimeoffset
    DECLARE @MJTourRuns_LaunchedByAgentRunID_GoalMetAt datetimeoffset
    DECLARE @MJTourRuns_LaunchedByAgentRunID_SnoozedUntil datetimeoffset
    DECLARE @MJTourRuns_LaunchedByAgentRunID_ConversationID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_AgentSessionID uniqueidentifier
    DECLARE @MJTourRuns_LaunchedByAgentRunID_IsHoldout bit
    DECLARE cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor CURSOR FOR
        SELECT [ID], [UserID], [VisitorKey], [SurfaceID], [TourID], [TourVersionID], [Status], [GuideMode], [DirectorType], [CurrentStepKey], [PathTaken], [LaunchSource], [LaunchedByAgentRunID], [StartedAt], [CompletedAt], [GoalMetAt], [SnoozedUntil], [ConversationID], [AgentSessionID], [IsHoldout]
        FROM [${flyway:defaultSchema}].[TourRun]
        WHERE [LaunchedByAgentRunID] = @ID

    OPEN cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor INTO @MJTourRuns_LaunchedByAgentRunIDID, @MJTourRuns_LaunchedByAgentRunID_UserID, @MJTourRuns_LaunchedByAgentRunID_VisitorKey, @MJTourRuns_LaunchedByAgentRunID_SurfaceID, @MJTourRuns_LaunchedByAgentRunID_TourID, @MJTourRuns_LaunchedByAgentRunID_TourVersionID, @MJTourRuns_LaunchedByAgentRunID_Status, @MJTourRuns_LaunchedByAgentRunID_GuideMode, @MJTourRuns_LaunchedByAgentRunID_DirectorType, @MJTourRuns_LaunchedByAgentRunID_CurrentStepKey, @MJTourRuns_LaunchedByAgentRunID_PathTaken, @MJTourRuns_LaunchedByAgentRunID_LaunchSource, @MJTourRuns_LaunchedByAgentRunID_LaunchedByAgentRunID, @MJTourRuns_LaunchedByAgentRunID_StartedAt, @MJTourRuns_LaunchedByAgentRunID_CompletedAt, @MJTourRuns_LaunchedByAgentRunID_GoalMetAt, @MJTourRuns_LaunchedByAgentRunID_SnoozedUntil, @MJTourRuns_LaunchedByAgentRunID_ConversationID, @MJTourRuns_LaunchedByAgentRunID_AgentSessionID, @MJTourRuns_LaunchedByAgentRunID_IsHoldout

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTourRuns_LaunchedByAgentRunID_LaunchedByAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTourRun] @ID = @MJTourRuns_LaunchedByAgentRunIDID, @UserID = @MJTourRuns_LaunchedByAgentRunID_UserID, @VisitorKey = @MJTourRuns_LaunchedByAgentRunID_VisitorKey, @SurfaceID = @MJTourRuns_LaunchedByAgentRunID_SurfaceID, @TourID = @MJTourRuns_LaunchedByAgentRunID_TourID, @TourVersionID = @MJTourRuns_LaunchedByAgentRunID_TourVersionID, @Status = @MJTourRuns_LaunchedByAgentRunID_Status, @GuideMode = @MJTourRuns_LaunchedByAgentRunID_GuideMode, @DirectorType = @MJTourRuns_LaunchedByAgentRunID_DirectorType, @CurrentStepKey = @MJTourRuns_LaunchedByAgentRunID_CurrentStepKey, @PathTaken = @MJTourRuns_LaunchedByAgentRunID_PathTaken, @LaunchSource = @MJTourRuns_LaunchedByAgentRunID_LaunchSource, @LaunchedByAgentRunID_Clear = 1, @LaunchedByAgentRunID = @MJTourRuns_LaunchedByAgentRunID_LaunchedByAgentRunID, @StartedAt = @MJTourRuns_LaunchedByAgentRunID_StartedAt, @CompletedAt = @MJTourRuns_LaunchedByAgentRunID_CompletedAt, @GoalMetAt = @MJTourRuns_LaunchedByAgentRunID_GoalMetAt, @SnoozedUntil = @MJTourRuns_LaunchedByAgentRunID_SnoozedUntil, @ConversationID = @MJTourRuns_LaunchedByAgentRunID_ConversationID, @AgentSessionID = @MJTourRuns_LaunchedByAgentRunID_AgentSessionID, @IsHoldout = @MJTourRuns_LaunchedByAgentRunID_IsHoldout

        FETCH NEXT FROM cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor INTO @MJTourRuns_LaunchedByAgentRunIDID, @MJTourRuns_LaunchedByAgentRunID_UserID, @MJTourRuns_LaunchedByAgentRunID_VisitorKey, @MJTourRuns_LaunchedByAgentRunID_SurfaceID, @MJTourRuns_LaunchedByAgentRunID_TourID, @MJTourRuns_LaunchedByAgentRunID_TourVersionID, @MJTourRuns_LaunchedByAgentRunID_Status, @MJTourRuns_LaunchedByAgentRunID_GuideMode, @MJTourRuns_LaunchedByAgentRunID_DirectorType, @MJTourRuns_LaunchedByAgentRunID_CurrentStepKey, @MJTourRuns_LaunchedByAgentRunID_PathTaken, @MJTourRuns_LaunchedByAgentRunID_LaunchSource, @MJTourRuns_LaunchedByAgentRunID_LaunchedByAgentRunID, @MJTourRuns_LaunchedByAgentRunID_StartedAt, @MJTourRuns_LaunchedByAgentRunID_CompletedAt, @MJTourRuns_LaunchedByAgentRunID_GoalMetAt, @MJTourRuns_LaunchedByAgentRunID_SnoozedUntil, @MJTourRuns_LaunchedByAgentRunID_ConversationID, @MJTourRuns_LaunchedByAgentRunID_AgentSessionID, @MJTourRuns_LaunchedByAgentRunID_IsHoldout
    END

    CLOSE cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor
    DEALLOCATE cascade_update_MJTourRuns_LaunchedByAgentRunID_cursor
    
    -- Cascade update on UserRoutineRun using cursor to call spUpdateUserRoutineRun
    DECLARE @MJUserRoutineRuns_AgentRunIDID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_RoutineID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_StartedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_AgentRunID_CompletedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_AgentRunID_Status nvarchar(20)
    DECLARE @MJUserRoutineRuns_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_PromptRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_ResultSummary nvarchar(MAX)
    DECLARE @MJUserRoutineRuns_AgentRunID_ResultHash nvarchar(100)
    DECLARE @MJUserRoutineRuns_AgentRunID_NotificationSent bit
    DECLARE @MJUserRoutineRuns_AgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE cascade_update_MJUserRoutineRuns_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [RoutineID], [StartedAt], [CompletedAt], [Status], [AgentRunID], [PromptRunID], [ActionExecutionLogID], [ResultSummary], [ResultHash], [NotificationSent], [ErrorMessage]
        FROM [${flyway:defaultSchema}].[UserRoutineRun]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutineRuns_AgentRunID_cursor INTO @MJUserRoutineRuns_AgentRunIDID, @MJUserRoutineRuns_AgentRunID_RoutineID, @MJUserRoutineRuns_AgentRunID_StartedAt, @MJUserRoutineRuns_AgentRunID_CompletedAt, @MJUserRoutineRuns_AgentRunID_Status, @MJUserRoutineRuns_AgentRunID_AgentRunID, @MJUserRoutineRuns_AgentRunID_PromptRunID, @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @MJUserRoutineRuns_AgentRunID_ResultSummary, @MJUserRoutineRuns_AgentRunID_ResultHash, @MJUserRoutineRuns_AgentRunID_NotificationSent, @MJUserRoutineRuns_AgentRunID_ErrorMessage

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutineRuns_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutineRun] @ID = @MJUserRoutineRuns_AgentRunIDID, @RoutineID = @MJUserRoutineRuns_AgentRunID_RoutineID, @StartedAt = @MJUserRoutineRuns_AgentRunID_StartedAt, @CompletedAt = @MJUserRoutineRuns_AgentRunID_CompletedAt, @Status = @MJUserRoutineRuns_AgentRunID_Status, @AgentRunID_Clear = 1, @AgentRunID = @MJUserRoutineRuns_AgentRunID_AgentRunID, @PromptRunID = @MJUserRoutineRuns_AgentRunID_PromptRunID, @ActionExecutionLogID = @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @ResultSummary = @MJUserRoutineRuns_AgentRunID_ResultSummary, @ResultHash = @MJUserRoutineRuns_AgentRunID_ResultHash, @NotificationSent = @MJUserRoutineRuns_AgentRunID_NotificationSent, @ErrorMessage = @MJUserRoutineRuns_AgentRunID_ErrorMessage

        FETCH NEXT FROM cascade_update_MJUserRoutineRuns_AgentRunID_cursor INTO @MJUserRoutineRuns_AgentRunIDID, @MJUserRoutineRuns_AgentRunID_RoutineID, @MJUserRoutineRuns_AgentRunID_StartedAt, @MJUserRoutineRuns_AgentRunID_CompletedAt, @MJUserRoutineRuns_AgentRunID_Status, @MJUserRoutineRuns_AgentRunID_AgentRunID, @MJUserRoutineRuns_AgentRunID_PromptRunID, @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @MJUserRoutineRuns_AgentRunID_ResultSummary, @MJUserRoutineRuns_AgentRunID_ResultHash, @MJUserRoutineRuns_AgentRunID_NotificationSent, @MJUserRoutineRuns_AgentRunID_ErrorMessage
    END

    CLOSE cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    DEALLOCATE cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: AI Agent Runs */;


/* SQL text to sync entity indexes (10 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'daf42656-89da-466a-a60b-4579fa45702e', '333E82C7-BE34-4FF4-A51A-C71CFC79146A', 'IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_OwnerUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bfb7003a-a4d6-48a6-bde3-eb00891f0d79', ei.[ID], 'E403691D-7664-4C0C-BCC0-0BA081DDF8EF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentChannelRateLedger_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* Register virtual RelatedEntityNameFieldMap EntityFields projected by vwAIAgentChannelRateLedgers */
      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7a2b5d09-c3f2-4a8e-9b7d-3f62c1e80a11' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'Agent')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale],
            [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed],
            [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique],
            [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt]
         )
         VALUES
         (
            '7a2b5d09-c3f2-4a8e-9b7d-3f62c1e80a11',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'Agent', 'Agent', NULL, 'nvarchar', 510, 0, 0,
            1, NULL, 0, 0, 1, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c4e1b2f-9a67-4d5e-b2c1-7d83a9f45e22' OR (EntityID = '333E82C7-BE34-4FF4-A51A-C71CFC79146A' AND Name = 'OwnerUser')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale],
            [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed],
            [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique],
            [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt]
         )
         VALUES
         (
            '8c4e1b2f-9a67-4d5e-b2c1-7d83a9f45e22',
            '333E82C7-BE34-4FF4-A51A-C71CFC79146A', -- Entity: MJ: AI Agent Channel Rate Ledgers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '333E82C7-BE34-4FF4-A51A-C71CFC79146A'),
            'OwnerUser', 'Owner User', NULL, 'nvarchar', 510, 0, 0,
            1, NULL, 0, 0, 1, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE()
         )
      END;
GO
